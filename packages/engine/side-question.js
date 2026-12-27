import { projected } from "./context.js";

// Use a disposable Ask session. Its visible exchange, meter and inspector
// references belong to the parent. Its transient tool context stays isolated.
export async function runSideQuestion(parent, save, answer, finishFailure, finishReport) {
  if (!parent.messages.some(message => message.role === "user" && !message.sideQuestion) && !parent.messageOffset)
    throw Error("Start a conversation before asking a side question.");
  const messages = projected(parent).slice();
  const start = messages.length;
  const parentStart = (parent.messageOffset ?? 0)+parent.messages.length;
  const scratch = {...parent, messages, mode:"ask", compaction:undefined, restartTurns:[], ledger:parent.ledger ?? []};
  if (parent.archivedCosts) Object.defineProperty(scratch,"archivedCosts",{value:parent.archivedCosts});
  let stored = false, answered = false;
  async function saveExchange() {
    if (scratch.restartTurns.at(-1)?.providerReportId) parent.lastProviderReportId = scratch.restartTurns.at(-1).providerReportId;
    parent.ledger = scratch.ledger;
    if (scratch.subagentTurns) parent.subagentTurns = scratch.subagentTurns;
    if (scratch.spendingBudget) parent.spendingBudget = scratch.spendingBudget;
    if (scratch.partialCostHistory) parent.partialCostHistory = true;
    if (!stored && messages[start]) {
      const attachments = scratch.restartTurns[0]?.attachments;
      const promptStamp = scratch.restartTurns[0]?.promptStamp;
      parent.messages.push({role:"user", content:messages[start].content, sideQuestion:true,
        ...(attachments && {attachments}),...(promptStamp && {promptStamp})});
      stored = true;
    }
    if (!answered && scratch.outcome === "complete" && messages.at(-1)?.role === "assistant") {
      const {endedAt,outcome} = scratch.restartTurns.at(-1).metrics;
      const sideWork = scratch.restartTurns.at(-1).work;
      parent.messages.push({role:"assistant", content:messages.at(-1).content, sideQuestion:true, turnEnd:{endedAt,outcome},
        memoryOutcome:scratch.restartTurns.at(-1).memoryOutcome,
        ...(sideWork && {sideWork})});
      answered = true;
    }
    await save();
  }
  try {
    // A projected context can omit archived turns or earlier side exchanges.
    // Public transcript indices always refer to the parent journal.
    const result = await answer(scratch,saveExchange,parentStart);
    const report = await finishReport?.(scratch,saveExchange);
    return {...result,...report, mode:parent.mode, compaction:parent.compaction ?? null, compactionCount:parent.compaction?.count ?? 0,
      userMessageIndex:parentStart, replyIndex:(parent.messageOffset ?? 0)+parent.messages.length-1};
  } catch (error) {
    if (scratch.subagentTurns) parent.subagentTurns = scratch.subagentTurns;
    error.sessionId = parent.sessionId;
    if (stored) {
      error.userMessageIndex = parentStart;
      if (!answered) {
        error.lastTurn = await finishFailure(error,scratch);
        const {endedAt,outcome} = error.lastTurn;
        const last = messages.at(-1);
        const partial = messages.length > start+1 && last.role === "assistant" && !last.tool_calls && last.content;
        if (partial) error.replyIndex = parentStart+1;
        parent.messages.push({role:"assistant",content:partial || (outcome === "cancelled" ? "Turn stopped." : "Turn failed."),
          sideQuestion:true,turnEnd:{endedAt,outcome},memoryOutcome:error.memoryOutcome,...(scratch.restartTurns.at(-1)?.work && {sideWork:scratch.restartTurns.at(-1).work})});
        await save();
      }
    }
    if (error.lastTurn) {
      scratch.outcome = error.lastTurn.outcome;
      if (scratch.restartTurns[0]) scratch.restartTurns[0].metrics = error.lastTurn;
      Object.assign(error,await finishReport?.(scratch,saveExchange));
    }
    throw error;
  }
}
