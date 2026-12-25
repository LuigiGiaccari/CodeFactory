import { subagentFamilies, subagentPolicy } from "./subagent-routing.js";

const routerPriorities = Symbol("user router priorities");

// Older settings stored only the caller's array for each preset.
export function presetPriorities(orders,id) {
  const saved = Object.hasOwn(orders,id) ? orders[id] : [];
  return Array.isArray(saved) ? {priority:saved,subagentPriority:[]} : saved;
}

// Keep user preferences separate from provider-supplied profile fields.
export function withRouterPriorities(config, orders) {
  return {...config, [routerPriorities]:orders};
}

function canonicalId(profile, id) {
  const aliases = profile.aliases;
  if (!aliases || typeof id !== "string" || !id) return id;
  if (Object.hasOwn(aliases.exact ?? {}, id)) return aliases.exact[id];
  const prefix = aliases.prefixes?.find(entry => id.startsWith(entry.from));
  if (prefix) return prefix.to + id.slice(prefix.from.length);
  // Keep literal catalog IDs and existing case-sensitive aliases authoritative.
  if (profile.models.some(model => model.id === id) || profile.profiles.some(group => group.id === id || group.modelId === id)) return id;
  const folded = id.toLowerCase();
  const matches = new Set(Object.entries(aliases.exact ?? {})
    .filter(([alias]) => alias.toLowerCase() === folded).map(([,target]) => target));
  if (matches.size > 1) throw Error("Ambiguous model alias. Use a full catalog ID.");
  return matches.size ? matches.values().next().value : id;
}

// Utility models may live outside the candidate pool. Apply the same alias
// resolution before either routing service makes a provider request.
export function isModelExcluded(profile,request,model) {
  const excluded = [...(request.disabledModels ?? []),...(request.failedModels ?? [])];
  if (!excluded.length) return false;
  const selected = canonicalId(profile,model);
  return excluded.some(id => canonicalId(profile,id) === selected);
}

function admits(rule, request, classified) {
  const match = rule.match ?? {};
  const tokens = request.estimatedTokens ?? 0;
  if (match.minTokens !== undefined && tokens < match.minTokens) return false;
  if (match.maxTokens !== undefined && tokens > match.maxTokens) return false;
  if (match.worker !== undefined && match.worker !== Boolean(request.isSubAgent)) return false;
  if (match.images !== undefined && match.images !== Boolean(request.hasImages)) return false;
  const prompt = request.prompt ?? "";
  if (match.maxChars !== undefined && prompt.length > match.maxChars) return false;
  if (classified) return true;
  if (match.mode !== undefined && match.mode !== request.mode) return false;
  return match.pattern === undefined || new RegExp(match.pattern, "i").test(prompt);
}

function pickRule(group, request) {
  const category = request.classification?.tier;
  if (category) {
    const table = group.categoryFallbacks?.[category];
    const alternatives = table?.[request.mode] ?? table?.["*"] ?? [];
    for (const tag of [category, ...alternatives]) {
      const rule = group.rules.find(item => item.category === tag && admits(item,request,true));
      if (rule) return rule;
    }
  }
  return group.rules.find(rule => admits(rule,request,false));
}

export function modelInputCapacity(model) {
  const context = model.contextWindow ?? Infinity;
  const available = context - (model.maxOutputTokens ?? 0);
  return Math.min(model.maxInputTokens ?? Infinity,available);
}

// Automatic routes can enforce a cost threshold below the provider's context window.
export function automaticInputLimit({group,fixed}, modelId) {
  if (fixed) return Infinity;
  const limits = group.automaticInputLimits;
  const configured = limits && Object.hasOwn(limits,modelId) ? limits[modelId] : Infinity;
  return group.decisionRouter?.roles.smallWorker === modelId ? Math.min(configured,100000) : configured;
}

export function hasRoutingPreference(config,group,request,eligible = selectRoute(config,{...request,diagnostic:true}).candidates) {
  const orders = config[routerPriorities] ?? {};
  const saved = presetPriorities(orders,group.id);
  if (request.isSubAgent && subagentFamilies(group)) return true;
  const preferred = request.isSubAgent ? saved.subagentPriority : saved.priority;
  return preferred.some(id => eligible.includes(id)) ||
    Boolean(group.sticky && eligible.includes(canonicalId(config,request.stickyModelId)));
}

export function resolveSelection(profile, request = {}) {
  const target = canonicalId(profile,request.model);
  const preset = request.profile ?? profile.defaultProfile;
  const groupFor = id => profile.profiles.find(item => item.id === id || (item.modelId !== undefined && item.modelId === id));
  const selectedPreset = groupFor(preset);
  if (!selectedPreset) throw new Error("Unknown routing profile");
  const virtual = target && groupFor(target);
  const group = virtual || selectedPreset;
  const fixed = virtual ? undefined : target;
  return {group, fixed};
}

/** Returns the chosen model and the complete ordered list available for retries. */
export function selectRoute(profile, request = {}) {
  const selection = resolveSelection(profile,request);
  const {group,fixed} = selection;
  const models = new Map(profile.models.map(model => [model.id,model]));
  if (fixed && !models.has(fixed)) throw new Error("Unknown model");
  if (request.estimatedTokens !== undefined && (!Number.isFinite(request.estimatedTokens) || request.estimatedTokens < 0))
    throw new Error("Invalid input token estimate");
  const rule = pickRule(group,request);
  const workers = !fixed && request.isSubAgent ? subagentPolicy(profile,group,request.callerModel,{prompt:request.prompt,rule}) : undefined;
  const pool = new Set(workers ?? group.pool);
  const sticky = group.sticky && !request.isSubAgent ? canonicalId(profile,request.stickyModelId) : undefined;
  const orders = profile[routerPriorities] ?? {};
  const saved = presetPriorities(orders,group.id);
  const preferred = request.isSubAgent ? saved.subagentPriority : saved.priority;
  const priority = fixed ? [fixed] : [...new Set([...preferred,sticky,...(workers ?? rule?.prefer ?? []),...pool])].filter(id => pool.has(id));
  const disabled = new Set((request.disabledModels ?? []).map(id => canonicalId(profile,id)));
  const failed = new Set((request.failedModels ?? []).map(id => canonicalId(profile,id)));
  const excluded = {disabled:[],failed:[],context:[],images:[]};
  const candidates = [];
  const demand = (request.estimatedTokens ?? 0) * (group.contextMultiplier ?? 1);
  for (const id of priority) {
    const model = models.get(id);
    if (!fixed && request.isSubAgent && preferred.length && id === request.callerModel) (excluded.workerTier ??= []).push(id);
    else if (disabled.has(id)) excluded.disabled.push(id);
    else if (failed.has(id)) excluded.failed.push(id);
    else if (request.hasImages && !model.images) excluded.images.push(id);
    else if ((request.estimatedTokens ?? 0) > automaticInputLimit(selection,id)) (excluded.automaticInputLimit ??= []).push(id);
    else if (modelInputCapacity(model) < demand) excluded.context.push(id);
    else candidates.push(id);
  }
  if (candidates.length === 0 && group.allowContextOverflow && !fixed) candidates.push(...excluded.context);
  if (!candidates.length && !request.diagnostic) throw new Error("No eligible model for this request");
  const effort = request.classification && group.classifiedEffort
    ? group.classifiedEffort[String(Boolean(request.classification.think))] : rule?.effort;
  const thinking = group.classifiedEffort && effort !== undefined
    ? Object.entries(group.classifiedEffort).find(([,label]) => label === effort)?.[0] : undefined;
  return {model:candidates[0] ?? null,candidates,route:rule?.name ?? null,excluded,
    ...(effort !== undefined && {effort}), ...(thinking !== undefined && {thinking:thinking === "true"}),
    ...(rule?.reasoningEffort !== undefined && {reasoningEffort:rule.reasoningEffort}),
    ...(request.classification && {classification:request.classification})};
}
