// OpenAI-compatible chat completions. A connection supplies a trusted endpoint
// and an environment variable name; provider responses never appear in errors.
import https from "node:https";
import tls from "node:tls";
import { Readable, pipeline } from "node:stream";
import zlib from "node:zlib";
import { readProviderUsage } from "./accounting.js";
import { replyTextReader } from "./visible-reply.js";
import { toolHistoryForModel, toolHistoryWithoutTools } from "./tool-history.js";
import { contextOverflow, providerErrorDetails, safeFinishReason, safeTransportDiagnostics } from "./provider-details.js";

class ProviderError extends Error {
  constructor(message, retryable = false, status, providerError) {
    super(message);
    this.name = "ProviderError";
    this.retryable = retryable;
    this.requestStarted = false;
    if (status !== undefined) this.status = status;
    const details = providerErrorDetails(providerError);
    if (details) this.providerDetails = details;
  }
}

function transportError(transportReason, message, retryable = false) {
  return Object.assign(new ProviderError(message, retryable), {transportReason});
}

function requestTarget(connection) {
  try {
    const url = new URL(connection.baseURL);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error();
    if (url.username || url.password || url.hash) throw new Error();
    const basePath = url.pathname.replace(/\/+$/, "");
    const alreadyComplete = connection.chatPath === "chat/completions" && basePath.endsWith("/chat/completions");
    if (connection.chatPath !== undefined && !alreadyComplete) {
      if (typeof connection.chatPath !== "string" || !connection.chatPath) throw new Error();
      const base = new URL(url);
      base.pathname = base.pathname.replace(/\/?$/, "/");
      const target = new URL(connection.chatPath, base);
      if (target.origin !== url.origin || target.username || target.password || target.hash) throw new Error();
      return target;
    }
    url.pathname = basePath.endsWith("/chat/completions") ? basePath : basePath + "/chat/completions";
    return url;
  } catch {
    throw new ProviderError("Invalid provider endpoint. Use HTTPS or a local loopback HTTP endpoint.");
  }
}

export function requestHeaders(connection, streaming) {
  try {
    const headers = new Headers(connection.headers);
    headers.set("Content-Type", "application/json");
    if (!headers.has("Accept")) headers.set("Accept", streaming ? "text/event-stream, application/json" : "application/json");
    if (connection.apiKeyEnv !== undefined) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(connection.apiKeyEnv)) throw new Error();
      const key = process.env[connection.apiKeyEnv];
      if (!key) throw new ProviderError("The configured provider credential environment variable is empty.");
      const scheme = connection.authScheme ?? "Bearer";
      headers.set(connection.authHeader ?? "Authorization", scheme ? scheme + " " + key : key);
    }
    return headers;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError("Invalid provider request headers or credential configuration.");
  }
}

function statusError(status, error) {
  const retryable = [408, 425, 429].includes(status) || (status >= 500 && status < 600);
  const failure = Object.assign(new ProviderError("The model provider returned HTTP " + status + ".", retryable, status, error), {transportReason:"http_error"});
  return applyProviderRejection(failure);
}

// Gate recovery on structured provider codes even when a proxy rewrites the status.
function applyProviderRejection(failure) {
  const codes = [failure.providerDetails?.code, failure.providerDetails?.type];
  if ([401,403].includes(failure.status) || codes.some(code =>
    ["authentication_error","invalid_api_key","permission_error","permission_denied","access_denied"].includes(code)))
    failure.credentialRejected = true;
  if (codes.some(code => ["content_policy_violation","content_filter","content_filtered","refusal"].includes(code)))
    failure.receivedRefusal = true;
  if (failure.credentialRejected || failure.receivedRefusal) failure.retryable = false;
  return failure;
}

function responseError(packet) {
  const error = packet.error;
  const status = Number(error?.status ?? error?.code);
  if (contextOverflow(error) || contextOverflow(packet)) {
    const failure = statusError(Number.isInteger(status) && status >= 400 ? status : 400, packet);
    failure.contextOverflow = !failure.credentialRejected && !failure.receivedRefusal;
    return failure;
  }
  if (Number.isInteger(status) && status >= 400 && status < 600) return statusError(status, packet);
  const retryable = [error?.type, error?.code].some(value =>
    ["rate_limit_exceeded", "rate_limit_error", "server_error", "overloaded_error", "service_unavailable", "timeout"].includes(value)
  );
  return applyProviderRejection(new ProviderError("The model provider returned an error in the response.", retryable, undefined, packet));
}

// Bound a recovery allowance by the destination and current input. The provider
// measured the previous request, so account for any newly appended tool results.
export function estimatedProviderInput(usage, estimatedInputTokens, previousInputEstimate = estimatedInputTokens) {
  const addedInput = Math.max(0, estimatedInputTokens - previousInputEstimate);
  return Math.max(estimatedInputTokens, (usage?.inputTokens ?? 0) + addedInput);
}

export function boundedOutputTokens(model, desired, usage, estimatedInputTokens, previousInputEstimate = estimatedInputTokens) {
  if (!Number.isSafeInteger(desired) || desired < 1 || !Number.isSafeInteger(estimatedInputTokens) || estimatedInputTokens < 0) return undefined;
  const input = estimatedProviderInput(usage,estimatedInputTokens,previousInputEstimate);
  const headroom = (model?.contextWindow ?? Infinity) - input;
  const limit = Math.floor(Math.min(desired, model?.maxOutputTokens ?? Infinity, headroom));
  return Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
}

export function retryOutputTokens(model, usage, estimatedInputTokens, previousInputEstimate = estimatedInputTokens, minimum = 0) {
  const previous = usage?.outputTokens;
  const growth = Number.isSafeInteger(previous) && previous > 0 ? previous + Math.min(previous,8192) : 0;
  return boundedOutputTokens(model, Math.max(minimum,growth), usage, estimatedInputTokens, previousInputEstimate);
}

function addModelOptions(body, options) {
  if (!options) return;
  if (Object.hasOwn(options, "reasoning_effort")) {
    const effort = options.reasoning_effort;
    if (typeof effort !== "string" || !effort.trim() || /\p{Cc}/u.test(effort)) {
      throw new ProviderError("Invalid reasoning_effort model option.");
    }
    body.reasoning_effort = effort;
  }
  const template = options.chat_template_kwargs;
  if (template && Object.hasOwn(template, "enable_thinking")) {
    if (typeof template.enable_thinking !== "boolean") {
      throw new ProviderError("The enable_thinking model option must be a boolean.");
    }
    body.chat_template_kwargs = { enable_thinking: template.enable_thinking };
  }
}

function providerResponse(message) {
  const status = message.statusCode;
  if ([204, 205, 304].includes(status)) {
    message.resume();
    return new Response(null, { status });
  }
  let body = message;
  // Most providers send identity. Decode common Content-Encoding values if the
  // provider or a forwarding proxy compresses the response.
  const decoders = new Map([
    ["gzip", zlib.createGunzip], ["deflate", zlib.createInflate],
    ["br", zlib.createBrotliDecompress], ["zstd", zlib.createZstdDecompress]
  ]);
  const encodings = (message.headers["content-encoding"] ?? "").split(",").map(x => x.trim().toLowerCase()).filter(x => x && x !== "identity");
  if (encodings.length && encodings.every(encoding => decoders.get(encoding))) {
    const transforms = encodings.reverse().map(encoding => decoders.get(encoding)());
    body = pipeline(message, ...transforms, () => {}); // The web reader receives stream errors.
  } else if (encodings.length && status >= 200 && status < 300) {
    throw new ProviderError("Unsupported model provider response compression.");
  }
  return new Response(Readable.toWeb(body), { status, headers: { "content-type": message.headers["content-type"] ?? "",
    ...(message.headers["retry-after"] && {"retry-after":message.headers["retry-after"]}) } });
}

export function fetchWithSystemCertificates(url, {method, headers, body, signal}) {
  const defaultRequest = () => fetch(url, { method, headers, body, signal, redirect: "error", credentials:"omit" });
  if (url.protocol !== "https:" || typeof tls.getCACertificates !== "function") {
    return defaultRequest();
  }
  // The host may have added its own roots, including NODE_EXTRA_CA_CERTS.
  // Pass both stores to this request only; never change the editor's TLS state.
  let ca;
  try { ca = [...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")])]; }
  catch { return defaultRequest(); } // Some embedded runtimes expose only part of Node's TLS API.
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method, headers: Object.fromEntries(new Headers(headers)), rejectUnauthorized: true, ca, signal
    }, message => {
      try { resolve(providerResponse(message)); }
      catch (error) { message.destroy(); reject(error); }
    });
    request.on("error", reject);
    request.end(body);
  });
}

export function untrustedCertificate(error) {
  const code = error?.cause?.code ?? error?.code;
  return ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
       "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_UNTRUSTED"].includes(code);
}

function networkError(error, transportReason = "connection_failed") {
  const code = error?.cause?.code ?? error?.code;
  if (untrustedCertificate(error)) {
    return transportError("tls_error", "The provider certificate chain is untrusted. Consult your administrator about the approved system CA or NODE_EXTRA_CA_CERTS.");
  }
  if (["ERR_TLS_CERT_ALTNAME_INVALID", "CERT_REVOKED", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID"].includes(code)) {
    return transportError("tls_error", "The provider TLS certificate failed verification. Contact your administrator.");
  }
  return transportError(transportReason, "Could not read the model provider response. Check the connection.", true);
}

// EventSource framing works on decoded lines, independent of fetch chunk boundaries.
// A field can span arbitrary TCP chunks, including the two bytes of a CRLF.
async function* eventData(stream, hasFinishedChoice) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let line = "", fields = [], lastWasCR = false;
  function* consume(text, atEOF = false) {
    for (let i = 0; i < text.length; ) {
      if (lastWasCR && text[i] === "\n") i++;
      lastWasCR = false;
      if (i === text.length) break;
      const start = i;
      while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
      line += text.slice(start, i);
      if (i === text.length) break;
      lastWasCR = text[i++] === "\r";
      if (!line && fields.length) {
        yield {data:fields.join("\n"), atEOF};
        fields = [];
      } else if (line === "data") {
        fields.push("");
      } else if (line.startsWith("data:")) {
        fields.push(line.slice(5).replace(/^ /, ""));
      }
      line = "";
    }
  }
  try {
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (error) {
        // A peer can reset after its terminal choice but before optional usage
        // and [DONE]. At that point a socket close has the same meaning as EOF.
        const code = error?.cause?.code ?? error?.code;
        if (hasFinishedChoice() && ["UND_ERR_SOCKET","ECONNRESET","ERR_STREAM_PREMATURE_CLOSE"].includes(code)) break;
        throw error;
      }
      const { value, done } = chunk;
      if (done) break;
      yield* consume(decoder.decode(value, { stream: true }));
    }
    yield* consume(decoder.decode() + "\n\n", true);
  } finally {
    try { await reader.cancel(); } catch { /* The peer may have already closed. */ }
    reader.releaseLock();
  }
}

function parseJSON(raw, atEOF = false) {
  try { return JSON.parse(raw); }
  catch {
    // EOF can cut a packet before the provider sends its event separator.
    if (atEOF) return undefined;
    throw transportError("invalid_json", "The model provider returned invalid JSON.");
  }
}

async function boundedProviderResponse(response) {
  const body = response.body;
  if (!body) return undefined;
  const contentType = response.headers.get("content-type") ?? "";
  const plainError = !response.ok && /^text\/plain(?:\s*;|$)/i.test(contentType);
  if (!plainError && !/\bjson\b/i.test(contentType)) {
    await body.cancel().catch(() => {});
    return undefined;
  }
  const reader = body.getReader(), chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65536) return undefined;
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return plainError ? {message:text} : JSON.parse(text);
  } catch { return undefined; }
  finally {
    try { await reader.cancel(); } catch { /* Response may already be closed. */ }
    reader.releaseLock();
  }
}

// Decision questions use the same trusted origin, credentials and certificate
// store as completions. Their answers never become part of the chat history.
export async function decisionCompletion({connection,path,body,signal,timeoutMs,onRequest}) {
  const url = requestTarget({...connection,chatPath:path});
  const headers = requestHeaders(connection,false);
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal,timeout]) : timeout;
  signal?.throwIfAborted();
  const encoded = JSON.stringify(body);
  onRequest?.(body);
  try {
    const response = await fetchWithSystemCertificates(url,{method:"POST",headers,body:encoded,signal:requestSignal});
    const data = await boundedProviderResponse(response);
    const usage = readProviderUsage(data?.usage ?? data?.error?.usage,connection.usageCurrency);
    if (!response.ok || !Array.isArray(data?.answers)) {
      const error = response.ok ? new ProviderError("Invalid decision response.") : statusError(response.status, data);
      error.usage = usage;
      if (response.status === 429) {
        const retryAfter = response.headers.get("retry-after")?.trim();
        const delay = /^\d+$/.test(retryAfter ?? "") ? Number(retryAfter)*1000 : Date.parse(retryAfter)-Date.now();
        if (Number.isFinite(delay) && delay > 0) error.retryAfterMs = delay;
      }
      throw error;
    }
    return {data,usage};
  } catch (error) {
    const failure = error instanceof ProviderError ? error : networkError(error);
    failure.requestStarted = true;
    throw failure;
  }
}

function contentText(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(part => {
    if (part?.type === "refusal" && typeof part.refusal === "string") return part.refusal;
    if (["text", "output_text"].includes(part?.type) && typeof part.text === "string") return part.text;
    return "";
  }).join("");
  throw transportError("invalid_response", "The model provider returned invalid message content.");
}

// Some gateways stream reasoning separately from the visible answer. Observe its
// presence for the idle timeout without retaining it or passing it to callbacks.
function hasReasoningText(part) {
  const hasText = value => typeof value === "string" && value.length > 0;
  if (hasText(part.reasoning_content) || hasText(part.reasoning) || hasText(part.reasoning_text)) return true;
  return Array.isArray(part.reasoning_details) && part.reasoning_details.some(detail =>
    (detail?.type === "reasoning.text" && hasText(detail.text)) ||
    (detail?.type === "reasoning.summary" && hasText(detail.summary)));
}

function cachePrefix(messages, cacheHistory, systemSuffix) {
  const result = messages.slice();
  const system = messages.findLastIndex(message => message.role === "system");
  const positions = new Set([system]);
  if (cacheHistory) {
    // Repeat the previous request's breakpoint even after a batch of tool
    // results has pushed that prefix beyond the provider's short lookback.
    const lastReply = messages.findLastIndex(message => message.role === "assistant");
    positions.add(lastReply - 1);
    positions.add(messages.length - 1);
  }
  for (const index of positions) {
    const message = messages[index];
    if (!message) continue;
    if (index === system && systemSuffix && message.content === systemSuffix) continue;
    if (index === system && systemSuffix && typeof message.content === "string" && message.content.endsWith("\n\n"+systemSuffix)) {
      // The changing output requirements must keep their system authority. Mark
      // the stable block, keeping the complete instruction in one leading message.
      const end = message.content.length - systemSuffix.length - 2;
      result[index] = {...message,content:[
        {type:"text",text:message.content.slice(0,end),cache_control:{type:"ephemeral"}},
        {type:"text",text:message.content.slice(end)},
      ]};
      continue;
    }
    const parts = typeof message.content === "string" ? [{type:"text", text:message.content}] : message.content;
    if (!Array.isArray(parts)) continue;
    const lastText = parts.findLastIndex(part => part?.type === "text" && part.text?.trim());
    if (lastText < 0) continue;
    const content = parts.slice();
    content[lastText] = { ...parts[lastText], cache_control: { type:"ephemeral" } };
    result[index] = { ...message, content };
  }
  return result;
}

export async function complete({ connection, model, messages, tools, options, outputTokenLimit, promptCache, cacheHistory = true, systemSuffix, signal, onText, onRequest }) {
  if (!connection || typeof model !== "string" || !model || !Array.isArray(messages)) {
    throw new ProviderError("A provider connection, model name and message list are required.");
  }
  const streaming = connection.stream !== false;
  const url = requestTarget(connection);
  const headers = requestHeaders(connection, streaming);
  const timeoutMs = connection.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new ProviderError("The provider timeout must be a positive number of milliseconds.");
  }
  const history = tools?.length ? toolHistoryForModel(messages, model) : toolHistoryWithoutTools(messages);
  const body = { model, messages:promptCache === "content-blocks" ? cachePrefix(history, cacheHistory, systemSuffix) : history, stream: streaming };
  if (outputTokenLimit !== undefined) {
    if (!Number.isSafeInteger(outputTokenLimit) || outputTokenLimit < 1) throw new ProviderError("Invalid completion token limit.");
    body.max_completion_tokens = outputTokenLimit;
  }
  if (streaming && connection.includeUsage !== false) body.stream_options = { include_usage: true };
  if (tools?.length) body.tools = tools;
  addModelOptions(body, options);
  let encoded;
  try { encoded = JSON.stringify(body); }
  catch { throw new ProviderError("The model request could not be encoded as JSON."); }

  // The initial deadline covers the connection and response body. Only actual
  // model deltas extend it, and only for a requested streaming completion.
  const timeout = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const deadline = setTimeout(() => timeout.abort(), timeoutMs);
  deadline.unref();
  const pieces = [], calls = new Map();
  const visible = replyTextReader();
  let finishReason, sawChoice = false, delivered = false, receivedToolCalls = false, requestStarted = false, responseHttpStatus, usage;
  let receivedRefusal = false;
  const outputLimitCounts = () => safeTransportDiagnostics({requestedOutputTokens:outputTokenLimit, observedOutputTokens:usage?.outputTokens});
  async function emit(text, pendingToolDecision = false) {
    if (!text) return;
    pieces.push(text);
    if (onText) {
      delivered = true;
      try { await onText(text, pendingToolDecision); }
      catch { throw transportError("response_callback", "The response text callback failed."); }
      signal?.throwIfAborted();
    }
  }
  async function accept(packet, streamingPacket) {
    requestSignal.throwIfAborted();
    const snapshot = readProviderUsage(packet?.usage ?? packet?.error?.usage, connection.usageCurrency);
    if (snapshot) {
      // Counters on repeated stream frames are cumulative, never additive.
      usage = { ...usage, ...snapshot };
      if (snapshot.actualCost !== undefined && !snapshot.currency) delete usage.currency;
    }
    if (packet?.error) throw Object.assign(responseError(packet), {transportReason:"provider_error"});
    if (!Array.isArray(packet?.choices)) throw transportError("invalid_response", "The model provider returned no choices.");
    const choice = packet.choices.find(item => (item?.index ?? 0) === 0);
    if (!choice) return; // Usage-only packets have no choices.
    sawChoice = true;
    if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
    if (choice.finish_reason === "refusal") receivedRefusal = true;
    const part = streamingPacket ? choice.delta : choice.message;
    if (!part) {
      if (streamingPacket && finishReason) return;
      throw transportError("invalid_response", "The provider returned an invalid completion choice.");
    }
    if (part.tool_calls != null && (!Array.isArray(part.tool_calls) || part.tool_calls.length)) receivedToolCalls = true;
    if ((typeof part.refusal === "string" && part.refusal.length) ||
        (Array.isArray(part.content) && part.content.some(item => item?.type === "refusal"))) receivedRefusal = true;
    const text = contentText(part.content) || (typeof part.refusal === "string" ? part.refusal : "");
    if (streaming && streamingPacket && (text || hasReasoningText(part))) deadline.refresh();
    // A provider can stream public commentary before announcing its tool call.
    // A complete message without calls, or a request without tools, is an answer.
    const pendingToolDecision = Boolean(calls.size || part.tool_calls?.length || (tools?.length && streamingPacket && !finishReason));
    if (text) await emit(visible(text),pendingToolDecision);
    if (part.tool_calls == null) return;
    if (!Array.isArray(part.tool_calls)) throw transportError("invalid_response", "The provider returned an invalid tool call.");
    for (const [position, fragment] of part.tool_calls.entries()) {
      const index = fragment?.index ?? position;
      if (!Number.isSafeInteger(index) || index < 0 || !fragment || typeof fragment !== "object" || Array.isArray(fragment) ||
          (fragment.type != null && fragment.type !== "function")) {
        throw transportError("invalid_response", "The provider returned an unsupported tool call.");
      }
      if (fragment.function != null && (typeof fragment.function !== "object" || Array.isArray(fragment.function))) {
        throw transportError("invalid_response", "The provider returned an invalid tool call fragment.");
      }
      const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
      for (const [field, value] of [["id", fragment.id], ["name", fragment.function?.name], ["arguments", fragment.function?.arguments]]) {
        if (value == null) continue;
        if (typeof value !== "string") throw transportError("invalid_response", "The provider returned an invalid tool call fragment.");
        call[field] += value;
        if (streaming && streamingPacket && value) deadline.refresh();
      }
      calls.set(index, call);
    }
  }

  try {
    signal?.throwIfAborted();
    try { onRequest?.(body); }
    catch { throw transportError("request_callback", "The request inspection callback failed.", true); }
    requestStarted = true;
    const response = await fetchWithSystemCertificates(url,{method:"POST", headers, body:encoded, signal:requestSignal});
    responseHttpStatus = response.status;
    if (!response.ok) {
      const data = await boundedProviderResponse(response);
      usage = readProviderUsage(data?.usage ?? data?.error?.usage, connection.usageCurrency);
      const error = statusError(response.status, data);
      error.contextOverflow = !error.credentialRejected && !error.receivedRefusal &&
        (response.status === 413 || contextOverflow(data?.error) || contextOverflow(data));
      throw error;
    }
    if (!response.body) throw transportError("invalid_response", "The model provider returned an empty response.", true);
    if ((response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
      let done = false;
      for await (const {data, atEOF} of eventData(response.body, () => Boolean(finishReason))) {
        if (!data.trim()) continue;
        if (data.trim() === "[DONE]") { done = true; break; }
        const packet = parseJSON(data, atEOF);
        if (packet === undefined) break;
        await accept(packet, true);
      }
      if (!done && !finishReason) throw transportError("stream_ended", "The model response stream ended early.", true);
    } else {
      await accept(parseJSON(await response.text()), false);
    }
    if (!sawChoice) throw transportError("invalid_response", "The model provider returned no completion.");
    await emit(visible("", true),calls.size > 0);
    const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    // Some compatible gateways pass the underlying model's stop labels through.
    // Normalize control flow while retaining the provider's label for diagnostics.
    const text = pieces.join("");
    let completionReason = finishReason;
    if (finishReason === "max_tokens") completionReason = "length";
    if (finishReason === "end_turn" || finishReason === "stop_sequence") completionReason = "stop";
    if (receivedRefusal) {
      if (toolCalls.length || !text.trim()) throw transportError("invalid_response", "The model provider declined the request.");
      if (completionReason !== "content_filter") completionReason = "stop";
    }
    if (completionReason === "length" && toolCalls.length && toolCalls.every(call => call.id || call.name || call.arguments)) {
      // No part of this batch has been returned to the caller, even if an earlier call looks complete.
      throw transportError("tool_output_truncated", "The provider reached its output limit before finishing its tool calls.",
        Boolean(tools?.length) && !delivered);
    }
    if (toolCalls.some(call => !call.id || !call.name) || (toolCalls.length && completionReason === "content_filter")) {
      throw transportError("invalid_response", "The provider did not finish its tool call.");
    }
    requestSignal.throwIfAborted();
    return { text, toolCalls, finishReason: completionReason ?? (toolCalls.length ? "tool_calls" : "stop"),
      ...(receivedRefusal && {receivedRefusal:true}),
      ...(completionReason === "length" && !toolCalls.length && !text.trim() && {responseHttpStatus,...outputLimitCounts()}),
      ...(finishReason !== undefined && {providerFinishReason:safeFinishReason(finishReason)}),
      ...(usage && { usage }) };
  } catch (error) {
    const counts = finishReason === "length" || finishReason === "max_tokens" ? outputLimitCounts() : {};
    if (signal?.aborted) {
      const cancelled = new ProviderError("The model request was cancelled.");
      cancelled.name = "AbortError";
      cancelled.requestStarted = requestStarted;
      cancelled.visibleTextEmitted = delivered;
      if (responseHttpStatus !== undefined) cancelled.responseHttpStatus = responseHttpStatus;
      if (receivedToolCalls) cancelled.receivedToolCalls = true;
      if (receivedRefusal) cancelled.receivedRefusal = true;
      if (finishReason !== undefined) cancelled.providerFinishReason = safeFinishReason(finishReason);
      if (usage) cancelled.usage = usage;
      throw Object.assign(cancelled, counts);
    }
    const callbackFailed = error instanceof ProviderError && error.transportReason === "response_callback";
    const safe = timeout.signal.aborted && !callbackFailed ? transportError("timeout", "The model provider timed out.", true)
      : error instanceof ProviderError ? error : networkError(error, responseHttpStatus !== undefined ? "connection_lost" : "connection_failed");
    safe.visibleTextEmitted = delivered;
    if (responseHttpStatus !== undefined) safe.responseHttpStatus = responseHttpStatus;
    if (receivedToolCalls) safe.receivedToolCalls = true;
    if (receivedRefusal) safe.receivedRefusal = true;
    // A replay on another model would duplicate text already shown to the user.
    if (delivered || receivedRefusal) safe.retryable = false;
    safe.requestStarted = requestStarted;
    if (finishReason !== undefined) safe.providerFinishReason = safeFinishReason(finishReason);
    if (usage) safe.usage = usage;
    throw Object.assign(safe, counts);
  } finally {
    clearTimeout(deadline);
  }
}
