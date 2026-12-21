// Only skip the selector when the request and the existing route agree.
// Match the requested deliverable at the start of a clause, not technical terms
// quoted in a ticket, log or design document.
const rolePatterns = {
  coder: [
    /^(?:implement|fix|patch|refactor|rename|revert|port|backport)\b/i,
    /^add (?:a |an |the )?(?:regression |unit |integration )?tests?\b/i,
    /^(?:update|extend|change) (?:the |this |that |existing |same )*(?:code|function|tests?|schema|component|parser|serializer|handler)\b/i,
  ],
  planner: [
    /^(?:write|draft|outline|propose|prepare) (?:a |an |the )?(?:[\w-]+ ){0,3}(?:plan|strategy|architecture)\b/i,
    /^(?:weigh|evaluate|compare) (?:the )?(?:trade-?offs?|alternatives?|approaches?|strategies)\b/i,
    /^choose (?:a |an |the )?(?:[\w-]+ ){0,2}(?:architecture|strategy|representation|approach)\b/i,
    /^(?:diagnose|investigate|trace) (?:the )?(?:root )?cause\b/i,
  ],
  smallWorker: [
    /^(?:list|show|extract|quote|repeat|return|give) (?:only |just )?(?:the |its )?(?:available |supported |documented |configured |default |command-line |package |\d+ )?(?:commands?|options?|flags?|filenames?|file names?|paths?|versions?|values?|names?|(?:line|job|revision) numbers?)\b/i,
    /^(?:what|which) (?:is |are )?(?:the )?(?:default (?:value|timeout|port)|command|flag|option|version|file extension|return type)\b/i,
  ],
};
const unresolved = /^(?:analy[sz]e|assess|choose|compare|decide|diagnose|evaluate|explain|investigate|justify|map|recommend|reconcile|reconstruct|design|determine|prove|trace)\b/i;

function requestedRole(clause) {
  const task = clause.trim().replace(/\s+/g," ").replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/i,"");
  for (const [role,patterns] of Object.entries(rolePatterns)) {
    if (patterns.some(pattern => pattern.test(task))) return role;
  }
  if (unresolved.test(task)) return "unresolved";
}

export function clearDecisionRole(prompt) {
  if (typeof prompt !== "string") return;
  const task = prompt.trim();
  if (!task || task.length > 600 || /\r?\n\s*\r?\n|^\s*>|```|\b(?:only if|unless|whether to|instead of|rather than)\b/im.test(task)) return;
  const clauses = task.split(/[.!?;]\s+|\n|,?\s+\b(?:and(?: then)?|then|but|or)\s+/i);
  const signals = new Set(clauses.map(requestedRole).filter(Boolean));
  if (signals.size !== 1 || signals.has("unresolved")) return;
  return signals.values().next().value;
}
