import { priceTier } from "./profile.js";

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

// Catalog IDs stay provider-owned. Standard presets recognize public model
// names, while role assignments also work for privately named endpoints.
export function subagentPolicy(config,group,callerId) {
  const families = subagentFamilies(group);
  if (!families) return;
  const roles = group.decisionRouter?.roles ?? config.routerModels ?? {};
  const declared = [roles.smallWorker,roles.largeWorker].filter(id => group.pool.includes(id));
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
  function order(entry) {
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
