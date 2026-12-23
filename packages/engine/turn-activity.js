// Activity carries timing and display metadata. Skill instruction bodies stay in the model request.
export function trackTurn(onActivity) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let model, firstTextMs, toolCalls = 0;
  return {
    phase(phase, details = {}) {
      if (details.model) model = details.model;
      if (phase === "tool") toolCalls++;
      onActivity?.({ phase, model, toolCalls, ...details });
    },
    text() { firstTextMs ??= elapsed(); },
    finish(outcome) {
      return { outcome, endedAt:new Date().toISOString(), model, elapsedMs: elapsed(), firstTextMs, toolCalls };
    },
  };
}

// Keep display evidence outside provider messages. Large command outputs and
// patches already have durable slots in turn work; timeline entries reference them.
export function turnTimeline(work, notify) {
  let filter = () => "";
  let nextApproval = 0;
  const failedTools = new Map();
  let nextIssue = 0;
  function text(value) {
    const clean = typeof value === "string" ? filter(value).trim() : "";
    return clean.length <= 512 ? clean : clean.slice(0,511)+"…";
  }
  function add(event, evidence) {
    if (!work) return;
    (work.timeline ??= []).push(event);
    notify?.({event,evidence});
  }
  function approval(action, callback) {
    if (!callback) return;
    return async (proposal,...args) => {
      // Only display scope fields, never private note bodies, file contents,
      // credentials, or arbitrary connector arguments.
      let scope = proposal?.path || proposal?.tool || proposal?.provider || proposal?.scope;
      if (action === "Command") scope = [proposal.command,...proposal.args].map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ");
      if (action === "Read") scope = [proposal.tool,proposal.arguments?.path].filter(Boolean).join(" ");
      if (action === "MCP") scope = [proposal.server,proposal.tool || proposal.kind].filter(Boolean).join(" ");
      if (action === "Azure DevOps") scope = [proposal.action,proposal.project,proposal.repository].filter(Boolean).join(" ");
      if (action === "Raise budget") scope = [proposal.next,proposal.currency].filter(value=>value!=null).join(" ");
      const target = text(scope);
      const label = [action,target].filter(Boolean).join(" · ");
      const id = ++nextApproval;
      notify?.({pending:{id,label}});
      let outcome = "Interrupted";
      try {
        const answer = await callback(proposal,...args);
        outcome = answer === true ? "Approved" : answer?.revision || answer?.changeNotes ? "Revision requested" : "Declined";
        return answer;
      } finally { add({kind:"approval",id,label,outcome}); }
    };
  }
  function finishTool(call,{tool,routine,manualRead,from,error}) {
    const recorded = work.timeline?.slice(from) ?? [];
    const declined = recorded.some(event=>event.kind==="approval" && event.outcome!=="Approved");
    let target;
    if (routine) {
      try {
        const args = JSON.parse(call.arguments);
        target = text(args.path || args.query);
      } catch { /* Malformed arguments are reported by the tool. */ }
    }
    // Keep retry identities local. Only the issue number is stored, since raw
    // arguments may contain unpublished edits or private connector data.
    const key = (error || failedTools.size) && JSON.stringify([call.name,call.arguments]);
    if (error) {
      const issue = failedTools.get(key) ?? ++nextIssue;
      failedTools.set(key,issue);
      add({kind:"issue",issue,tool,label:text(error),...(target && {target})});
      return;
    }
    if (!declined && failedTools.has(key)) {
      add({kind:"resolved",issue:failedTools.get(key)});
      failedTools.delete(key);
    }
    if (routine) {
      if (manualRead && declined) return;
      const kind = tool==="search_workspace" || tool==="project_search" ? "search" : "read";
      add({kind,tool,...(target && {target})});
    } else if (!recorded.some(event=>["command","edit","approval"].includes(event.kind))) add({kind:"tool",tool});
  }
  return {add,approval,text,finishTool,setFilter(fn) { filter = fn; }};
}
