import { priceTier } from "./profile.js";
import { clearDecisionRole } from "./decision-intent.js";

function modelClass(model) {
  const name = [model.displayName, model.id.split("/").at(-1)].filter(Boolean).join(" ").toLowerCase();
  const size = Number(name.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*b\b/i)?.[1]) || undefined;
  if (/haiku[ ._-]*5[ ._-]*5(?!\d)/.test(name)) return {family:"haiku",size};
  if (/kimi[ ._-]*k?[ ._-]*2[ ._-]*6(?!\d)/.test(name)) return {family:"kimi",size};
  if (/qwen/.test(name)) return {family:"qwen",size};
  return {size};
}

export function subagentFamilies(group) {
  const ids = [group.id,group.modelId].filter(Boolean).map(id => id.split("/").at(-1).toLowerCase());
  if (ids.some(id => ["frontier","frontier-decision","auto-paid-frontier"].includes(id))) return ["haiku","kimi","qwen"];
  if (ids.some(id => ["balance","balanced","auto-paid-balanced"].includes(id))) return ["kimi","qwen"];
  if (ids.some(id => /^(?:free|auto-free|free-auto)(?:-(?:fast|smart))?$/.test(id))) return ["qwen"];
  if (ids.some(id => /^auto-(?:fast|smart)$/.test(id)) && /free/i.test(group.displayName ?? "")) return ["qwen"];
}

const analyticalAction = /^(?:analy[sz]e|assess|audit|compare|debug|design|diagnose|evaluate|implement|investigate|isolate|prove|reconcile|reconstruct|refactor|review|synthesi[sz]e|trace|verify)\b/i;
const technicalDeliverable = /^(?:check (?:the )?(?:compatibility|correctness|consistency)|(?:produce|write|build) (?:a |an |the )?(?:patch|implementation|replacement|migration plan))\b/i;

function needsLargeWorker(prompt) {
  if (typeof prompt !== "string") return false;
  // A consultation often appends the source material below the instruction.
  const task = prompt.trimStart().slice(0,800).split(/\r?\n\s*\r?\n|^\s*(?:```|>)/m,1)[0]
    .replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g," ");
  const role = clearDecisionRole(task);
  if (role) return role !== "smallWorker";
  const clauses = task.split(/[.!?;:,]\s+|\n|\s+(?:and(?: then)?|then)\s+/i);
  return clauses.some(clause => {
    const action = clause.trim().replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?/i,"");
    return analyticalAction.test(action) || technicalDeliverable.test(action);
  });
}

// Catalog IDs stay provider-owned. Standard presets also recognize public
// model names when there is no explicit role assignment.
export function subagentPolicy(config,group,callerId,{prompt,rule} = {}) {
  const families = subagentFamilies(group);
  if (!families) return;
  const frontierRoles = group.id === "frontier" ? config.frontierDecision?.roles : undefined;
  const roles = group.decisionRouter?.roles ?? frontierRoles ?? config.routerModels ?? {};
  const declared = [roles.smallWorker,roles.largeWorker,roles.longContext].filter(id => group.pool.includes(id));
  const lead = new Set(group.rules.filter(rule => rule.match?.worker !== true).flatMap(rule => rule.prefer));
  for (const rule of group.rules.filter(rule => rule.match?.worker === true)) {
    for (const id of rule.prefer) if (group.pool.includes(id) && !lead.has(id) && !declared.includes(id)) declared.push(id);
  }
  const catalog = config.models.map(model => ({id:model.id,price:priceTier(model),...modelClass(model)}));
  const pool = catalog.filter(entry => {
    if (families.length === 1 && entry.price !== "free") return false;
    return group.pool.includes(entry.id) || entry.price === "free" || families[0] === entry.family;
  });
  const qwenSizes = pool.filter(entry=>entry.family === "qwen" && entry.size).map(entry=>entry.size);
  const compactSize = qwenSizes.length ? Math.min(...qwenSizes) : 0;
  // Prefer the smallest catalog Qwen for coordinators without a published
  // size. Other sized workers qualify when a larger caller is identifiable.
  const largestCaller = Math.max(0,...catalog.filter(entry=>group.pool.includes(entry.id)).map(entry=>entry.size ?? 0));
  const compact = entry => entry.size && entry.size <= compactSize;
  const workers = pool.filter(entry => declared.includes(entry.id) || compact(entry) || entry.size < largestCaller ||
    (families.includes(entry.family) && (entry.family !== "qwen" || !entry.size)));
  const longTask = roles.longContext && rule?.match?.minTokens !== undefined && rule.prefer[0] === roles.longContext;
  const largeTask = families.includes("kimi") && needsLargeWorker(prompt);
  function order(entry) {
    if (longTask && entry.id === roles.longContext) return -2;
    if (largeTask && (roles.largeWorker ? entry.id === roles.largeWorker : entry.family === "kimi")) return -1;
    const family = families.indexOf(entry.family);
    if (family >= 0) return family;
    const role = declared.indexOf(entry.id);
    return families.length + (role >= 0 ? role : declared.length);
  }
  workers.sort((a,b) => order(a) - order(b) || (a.size ?? Infinity) - (b.size ?? Infinity) ||
    Number(group.pool.includes(b.id)) - Number(group.pool.includes(a.id)));
  const caller = catalog.find(entry=>entry.id===callerId);
  function tier(entry) {
    if (entry.family === "haiku") return 3;
    if (entry.family === "kimi") return 2;
    if (entry.family === "qwen" || compact(entry) || entry.id === roles.smallWorker) return 1;
    if (declared.includes(entry.id)) return 2;
    return 4;
  }
  function smaller(entry) {
    if (!caller) return true;
    if (entry.id === caller.id) return false;
    if (entry.size && caller.size) return entry.size < caller.size;
    if (entry.size && !compact(entry) && !declared.includes(entry.id)) return false;
    return tier(entry) < tier(caller);
  }
  return workers.filter(smaller).map(entry => entry.id);
}
