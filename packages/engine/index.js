import { accountCall, formatCostSummary, summarizeCosts } from "./accounting.js";
import { classifyRequest, completionOptions } from "./classify.js";
import { prepareIssue, publishIssue } from "./issues.js";
import { loadProfile, listModels } from "./profile.js";
import { writeReport } from "./reports.js";
import { selectRoute } from "./router.js";
import { dataHome, listSessions, readSession, withSession } from "./sessions.js";
import { complete } from "./transport.js";
import { workspaceCall, workspaceTools } from "./workspace.js";

function userMessage(prompt, attachments) {
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Provide a prompt.");
  if (!Array.isArray(attachments) || attachments.some(a => typeof a?.name !== "string" || typeof a.text !== "string")) {
    throw new Error("Attachments must contain a name and text.");
  }
  const content = [prompt, ...attachments.map(a => "Attachment: " + a.name + "\n" + a.text)].join("\n\n");
  if (Buffer.byteLength(content) > 1024 * 1024) throw new Error("The prompt and attachments exceed 1 MiB.");
  return { role: "user", content };
}

function conversationCost(session) {
  const summary = summarizeCosts(session.ledger || []);
  const partialHistory = session.partialCostHistory || !Array.isArray(session.ledger);
  const display = formatCostSummary(summary) + (partialHistory ? " Earlier calls have no accounting data." : "");
  return { ...summary, partialHistory, display };
}

async function runConversation(config, session, root, save, request, input) {
  const { prompt, profile, model, onText, signal, approveEdit, features = {}, toolsEnabled = true } = input;
  const messages = [...session.messages, request];
  if (!Array.isArray(session.ledger)) { session.ledger = []; session.partialCostHistory = true; }
  session.messages = messages;
  session.title ||= prompt.trim().slice(0, 100);
  session.outcome = "in_progress";
  delete session.failure;
  await save();

  async function trackedCall(kind, options) {
    const pricing = config.models.find(entry => entry.id === options.model)?.pricing;
    let response;
    try { response = await complete(options); }
    catch (error) {
      if (error.requestStarted) {
        session.ledger.push(accountCall({ model: options.model, kind, status: "failed", usage: error.usage, pricing }));
        await save();
      }
      throw error;
    }
    session.ledger.push(accountCall({ model: options.model, kind, usage: response.usage, pricing }));
    await save();
    return response;
  }

  const routing = {
    prompt, mode: "act",
    estimatedTokens: Math.ceil(messages.reduce((bytes, msg) => bytes + Buffer.byteLength(JSON.stringify(msg)), 0) / 4),
    stickyModelId: session.lastModel, ...features, profile, model,
  };
  routing.classification = await classifyRequest(config, routing, { complete: opts => trackedCall("classification", opts), signal });
  const choice = selectRoute(config, routing);
  const attempted = [];
  let current = 0;
  let fullText = "";
  for (let turn = 0; turn < 12; turn++) {
    let result;
    while (current < choice.candidates.length) {
      signal?.throwIfAborted();
      const selected = choice.candidates[current];
      if (attempted.at(-1) !== selected) attempted.push(selected);
      let emitted = false;
      try {
        result = await trackedCall("completion", {
          connection: config.connection, model: selected, messages, options: completionOptions(config, choice, selected),
          tools: toolsEnabled ? workspaceTools : [], signal,
          onText(text) { if (text) { emitted = true; fullText += text; onText?.(text); } },
        });
        if (!result.text?.trim() && !result.toolCalls?.length) {
          throw Object.assign(new Error("The provider returned no text or tool calls."), { retryable: true });
        }
        if (!emitted && result.text) { fullText += result.text; onText?.(result.text); }
        break;
      } catch (error) {
        if (signal?.aborted || emitted || !error.retryable || current + 1 >= choice.candidates.length) throw error;
        current++;
      }
    }
    if (!result) throw new Error("The selected route has no available provider.");
    session.lastModel = choice.candidates[current];
    if (!result.toolCalls?.length) {
      messages.push({ role: "assistant", content: result.text || "" });
      session.outcome = "complete";
      await save();
      return { text: fullText, model: session.lastModel, sessionId: session.sessionId, attempted, cost: conversationCost(session) };
    }
    if (!toolsEnabled || result.toolCalls.length > 16) throw new Error("The provider requested unsupported tool use.");
    messages.push({
      role: "assistant", content: result.text || null,
      tool_calls: result.toolCalls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    });
    for (const call of result.toolCalls) {
      signal?.throwIfAborted();
      let content;
      try { content = await workspaceCall(call, root, approveEdit, signal, input.approveCommand); }
      catch (error) { signal?.throwIfAborted(); content = "Tool failed: " + (error.code || error.message); }
      messages.push({ role: "tool", tool_call_id: call.id, content });
    }
    await save();
  }
  throw new Error("Session reached the tool turn limit.");
}

export async function createEngine({ profilePath, home = dataHome() } = {}) {
  const config = await loadProfile(profilePath);
  return {
    models: () => listModels(config),
    presets: () => config.profiles.map(group => group.id),
    route: options => selectRoute(config, options || {}),
    sessions: workspace => listSessions(home, workspace),
    async conversationHistory({ workspace, sessionId }) {
      const session = await readSession(home, workspace, sessionId);
      return session.messages
        .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length)
        .map(m => ({role:m.role, text:m.content}));
    },
    conversationCost: async ({ workspace, sessionId }) => conversationCost(await readSession(home, workspace, sessionId)),
    async reportConversation({ workspace, sessionId, description, includeTranscript }) {
      const session = await readSession(home, workspace, sessionId);
      return writeReport({ home, config, workspace, session, description, includeTranscript, cost: conversationCost(session) });
    },
    prepareIssue: ({ reportId }) => prepareIssue(home, config, reportId),
    publishIssue: ({ reportId, previewId }) => publishIssue(home, config, reportId, previewId),
    async run(input) {
      const request = userMessage(input.prompt, input.attachments || []);
      input.signal?.throwIfAborted();
      return withSession(home, input.workspace, input.sessionId, async (session, root, save) => {
        try { return await runConversation(config, session, root, save, request, input); }
        catch (error) {
          session.outcome = input.signal?.aborted ? "cancelled" : "failed";
          session.failure = { type: error.name === "ProviderError" ? "provider" : session.outcome,
            ...(Number.isInteger(error.status) && { httpStatus: error.status }), retryable: Boolean(error.retryable) };
          const answered = new Set(session.messages.filter(m => m.role === "tool").map(m => m.tool_call_id));
          for (const msg of [...session.messages]) for (const call of msg.tool_calls || []) {
            if (!answered.has(call.id)) session.messages.push({role:"tool",tool_call_id:call.id,content:"Interrupted. Inspect the workspace before proposing another edit."});
          }
          await save();
          error.sessionId = session.sessionId;
          throw error;
        }
      });
    },
  };
}
