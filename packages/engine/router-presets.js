// The private catalog supplies the concrete models. The same role assignments
// can be used with any compatible connection, including a local test endpoint.
const roles = ["planner", "coder", "smallWorker", "largeWorker", "longContext"];
const workerLimit = 100000;

function preset(id, models) {
  const {planner, coder, smallWorker, largeWorker, longContext} = models;
  const lead = id === "frontier" ? planner : coder;
  return {
    id,
    pool: id === "frontier" ? [planner, coder, smallWorker, largeWorker, longContext]
      : [coder, smallWorker, largeWorker, longContext],
    automaticInputLimits: { [smallWorker]:workerLimit },
    rules: [
      {name:"short-worker", match:{worker:true, maxTokens:workerLimit}, prefer:[smallWorker, largeWorker]},
      {name:"long-context", match:{minTokens:180000}, prefer:[longContext, largeWorker]},
      {name:"worker", match:{worker:true}, prefer:[largeWorker, longContext]},
      {name:"plan", match:{mode:"plan"}, prefer:[lead]},
      {name:"analysis", match:{pattern:"\\b(?:review|design|architecture|analy[sz]e)\\b"}, prefer:[lead]},
      {name:"short-question", match:{mode:"ask", maxChars:300, maxTokens:workerLimit}, prefer:[smallWorker, coder]},
      {name:"general", prefer:[coder]},
    ],
  };
}

function refreshBalanced(group, previous, coder) {
  const replace = id => previous.has(id) ? coder : id;
  const replaceList = ids => Array.isArray(ids) && ids.some(id => previous.has(id)) ? [...new Set(ids.map(replace))] : ids;
  const result = {...group, pool:replaceList(group.pool)};
  if (Array.isArray(group.rules))
    result.rules = group.rules.map(rule => rule && {...rule, prefer:replaceList(rule.prefer)});
  if (previous.has(group.classifier?.model)) result.classifier = {...group.classifier, model:coder};
  if (group.automaticInputLimits && typeof group.automaticInputLimits === "object" && !Array.isArray(group.automaticInputLimits)) {
    // When multiple old versions collapse to one model, keep the tightest cap.
    const limits = new Map();
    for (const [id, limit] of Object.entries(group.automaticInputLimits)) {
      if (!Number.isSafeInteger(limit) || limit <= 0) throw Error("Invalid profile: invalid automatic input limits");
      const key = replace(id);
      limits.set(key, limits.has(key) ? Math.min(limits.get(key),limit) : limit);
    }
    result.automaticInputLimits = Object.fromEntries(limits);
  }
  return result;
}

export function withRouterPresets(raw, modelIds) {
  const mapping = raw.routerModels;
  if (mapping === undefined) return raw;
  const exact = raw.aliases?.exact ?? {};
  const prefixes = raw.aliases?.prefixes ?? [];
  if (!Array.isArray(prefixes)) throw Error("Invalid profile: invalid model alias prefix");
  const prefixFor = id => prefixes.find(entry => typeof entry?.from === "string" && id.startsWith(entry.from));
  const concrete = id => {
    if (!modelIds.has(id)) return false;
    if (Object.hasOwn(exact,id)) return exact[id] === id;
    const prefix = prefixFor(id);
    return !prefix || prefix.from === prefix.to;
  };
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) ||
      Object.keys(mapping).some(key => !roles.includes(key) && key !== "previousBalancedCoders") ||
      !roles.every(role => concrete(mapping[role])) || new Set(roles.map(role => mapping[role])).size !== roles.length)
    throw Error("Invalid profile: routerModels requires five distinct catalog model IDs for planner, coder, smallWorker, largeWorker and longContext");
  const previous = mapping.previousBalancedCoders === undefined ? [] : mapping.previousBalancedCoders;
  if (!Array.isArray(previous) || !previous.every(id => typeof id === "string" && id.length && id.trim() === id))
    throw Error("Invalid profile: previousBalancedCoders must list the old model IDs to replace");
  if (raw.profiles !== undefined && !Array.isArray(raw.profiles)) throw Error("Invalid profile: invalid routing profiles");
  const old = new Set(previous);
  const profiles = (raw.profiles ?? []).map(group =>
    group?.id === "balance" && old.size ? refreshBalanced(group, old, mapping.coder) : group);
  for (const id of ["balance","frontier"]) {
    if (modelIds.has(id) || profiles.some(group => group?.id === id || group?.modelId === id) ||
        Object.keys(exact).some(alias => alias.toLowerCase() === id) || prefixFor(id)) continue;
    profiles.push(preset(id,mapping));
  }
  return {...raw, profiles};
}
