// Provider validation errors often quote the rejected value, which may be an
// entire message, a credential or tool output. Only copy known protocol terms.
const finishReasons = new Set(["stop","length","tool_calls","content_filter","function_call",
  "end_turn","max_tokens","stop_sequence","tool_use","pause_turn","refusal","model_context_window_exceeded"]);

export function safeFinishReason(value) {
  if (typeof value !== "string") return undefined;
  return finishReasons.has(value) ? value : "other";
}

export const maxReportedFinishReasons = 128;

const transportReasons = new Set([
  "timeout", "connection_failed", "connection_lost", "stream_ended", "invalid_json", "invalid_response",
  "tool_output_truncated", "provider_error", "http_error", "tls_error", "request_callback", "response_callback",
]);

// A report can be created from imported data. Never copy provider messages,
// exception strings, or arbitrary fields into transport diagnostics.
export function safeTransportDiagnostics(value) {
  return {
    ...(transportReasons.has(value?.transportReason) && {transportReason:value.transportReason}),
    ...(typeof value?.visibleTextEmitted === "boolean" && {visibleTextEmitted:value.visibleTextEmitted}),
    ...(value?.receivedRefusal === true && {receivedRefusal:true}),
    ...(Number.isInteger(value?.responseHttpStatus) && value.responseHttpStatus >= 100 && value.responseHttpStatus <= 599 && {responseHttpStatus:value.responseHttpStatus}),
    ...(Number.isSafeInteger(value?.requestedOutputTokens) && value.requestedOutputTokens > 0 && {requestedOutputTokens:value.requestedOutputTokens}),
    ...(Number.isSafeInteger(value?.observedOutputTokens) && value.observedOutputTokens >= 0 && {observedOutputTokens:value.observedOutputTokens}),
  };
}

const errorNames = new Set([
  "invalid_request_error", "invalid_request", "invalid_value", "invalid_parameter", "unsupported_parameter",
  "invalid_type", "missing_required_parameter", "validation_error", "ValidationException", "BadRequestError", "APIError",
  "context_length_exceeded", "context_window_exceeded", "input_too_long", "model_not_found",
  "authentication_error", "invalid_api_key", "permission_error", "rate_limit_error", "rate_limit_exceeded",
  "permission_denied", "access_denied", "content_policy_violation", "content_filter", "content_filtered", "refusal",
  "insufficient_quota", "api_error", "server_error", "overloaded_error", "service_unavailable", "timeout",
]);
const fieldNames = new Set([
  "messages", "role", "content", "type", "text", "tool_calls", "function", "name", "arguments", "id",
  "tool_use", "tool_result", "tool_use_id", "tool_call_id", "toolUse", "toolResult", "toolUseId",
  "input", "tools", "parameters", "input_schema", "model", "max_tokens", "max_completion_tokens", "temperature", "reasoning_effort",
  "thinking", "cache_control", "stream", "stream_options", "tool_choice",
]);
const reasons = {
  idFormat:"The tool call ID does not match the provider's required format.",
  idCharacters:"The tool call ID must contain only letters, digits, underscores or hyphens.",
  idPair:"A tool result does not match its tool call in the conversation.",
  idDuplicate:"The provider requires unique tool call IDs.",
  pattern:"The value does not match the provider's required format.",
  missing:"A required field is missing.",
  unsupported:"The provider does not support this parameter.",
  context:"The request exceeds the provider's context limit.",
};
const allowedReasons = new Set(Object.values(reasons));

export function contextOverflow(error) {
  const code = error?.code ?? error?.type;
  return ["context_length_exceeded", "context_window_exceeded", "input_too_long"].includes(code) ||
    typeof error?.message === "string" && /maximum context length|context (?:window|length).{0,30}exceed|exceed.{0,30}context (?:window|length)/i.test(error.message);
}

function fieldPath(value) {
  if (typeof value !== "string" || value.length > 128) return undefined;
  const path = value.replace(/\[(\d{1,5})\]/g, ".$1");
  const parts = path.split(".");
  if (fieldNames.has(parts[0]) && parts.every(part => fieldNames.has(part) || /^\d{1,5}$/.test(part))) return path;
}

// Reports can be generated from imported sessions. Validate even diagnostics
// that look as though they came from this transport.
export function safeProviderDetails(value) {
  const result = {};
  if (errorNames.has(value?.type)) result.type = value.type;
  if (errorNames.has(value?.code)) result.code = value.code;
  else if (typeof value?.code === "string" && /^[45]\d{2}$/.test(value.code)) result.code = value.code;
  else if (Number.isInteger(value?.code) && value.code >= 400 && value.code < 600) result.code = String(value.code);
  const param = fieldPath(value?.param);
  if (param) result.param = param;
  if (allowedReasons.has(value?.reason)) result.reason = value.reason;
  return Object.keys(result).length ? result : undefined;
}

function rejectionReason(message, param) {
  const toolId = /tool(?:[ _-]?(?:use|call|result))[ _.-]?id|tool_calls[.\[\]0-9]+id/i.test((param ?? "") + " " + message);
  if (toolId && /unique|duplicate/i.test(message)) return reasons.idDuplicate;
  if (toolId && /without.{0,40}tool.result|missing.{0,30}tool.result|tool.result.{0,30}(?:missing|not found)|must (?:follow|be followed)|no matching/i.test(message)) return reasons.idPair;
  if (toolId && /\[(?:a-zA-Z|A-Za-z)0-9_-\]\+/.test(message)) return reasons.idCharacters;
  if (/match.{0,20}(?:pattern|regex|format)|regular expression/i.test(message)) return toolId ? reasons.idFormat : reasons.pattern;
  if (/required (?:field|parameter).{0,30}missing|missing (?:a )?required|field required/i.test(message)) return reasons.missing;
  if (/unsupported (?:parameter|option)|parameter.{0,40}not supported/i.test(message)) return reasons.unsupported;
}

export function providerErrorDetails(error) {
  // OpenAI-compatible gateways may wrap a second provider's error. Accept
  // only error envelopes, never traverse arbitrary provider metadata or input.
  const result = {};
  for (let depth = 0; error && depth < 3; depth++, error = error.error) {
    const raw = typeof error === "string" ? error : typeof error.detail === "string" ? error.detail : error.message;
    const message = typeof raw === "string" ? raw.slice(0, 8192) : "";
    const path = message.match(/\b(?:messages|tools)(?:[.\[][\w]+\]?)+/);
    const param = fieldPath(error.param) ?? fieldPath(path?.[0]);
    Object.assign(result, safeProviderDetails({type:error.type, code:error.code, param,
      reason:contextOverflow({code:error.code, type:error.type, message}) ? reasons.context : rejectionReason(message, param)}));
  }
  return safeProviderDetails(result);
}
