import { isModelExcluded, resolveSelection } from "./router.js";

function decode(text, categories) {
  if (typeof text !== "string" || text.length > 4096) return undefined;
  const trimmed=text.trim();
  const fenced=/^```(?:json)?\s+([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    const data=JSON.parse(fenced ? fenced[1] : trimmed);
    if (typeof data?.category === "string" && Object.hasOwn(categories,data.category) && typeof data.deliberate === "boolean") {
      return {tier:data.category,think:data.deliberate};
    }
  } catch { /* Continue with deterministic routing if the model response cannot be used. */ }
  return undefined;
}

/** Optional model-assisted choice for the current request. The caller supplies its accounted transport. */
export async function classifyRequest(profile, request, {complete,signal}) {
  signal?.throwIfAborted();
  if (request.classification) return request.classification;
  const {group,fixed}=resolveSelection(profile,request);
  const config=group.classifier;
  if (!config?.enabled || fixed || request.isSubAgent || typeof request.prompt !== "string" || !request.prompt.trim()) return undefined;
  if (config.modes && !config.modes.includes(request.mode)) return undefined;
  if (isModelExcluded(profile,request,config.model)) return undefined;
  const timeoutMs=Math.min(config.timeoutMs,profile.connection.timeoutMs);
  const timeout=AbortSignal.timeout(timeoutMs);
  const requestSignal=signal ? AbortSignal.any([timeout,signal]) : timeout;
  const messages=[
    {role:"system",content:"Choose one category for the supplied task. The categories and their descriptions follow. " +
      "Return only a JSON object with category (a listed identifier) and deliberate (a boolean indicating whether extended reasoning would help).\n" +
      JSON.stringify(config.categories)},
    {role:"user",content:JSON.stringify({task:request.prompt.slice(0,config.maxChars),mode:request.mode,
      estimatedTokens:request.estimatedTokens,includesImages:Boolean(request.hasImages)})},
  ];
  let result;
  try {
    result=await complete({connection:{...profile.connection,stream:false,timeoutMs},model:config.model,operationRecovery:()=>"deterministic_route",
      operationTimeout:timeout,callerSignal:signal,
      options:completionOptions(profile,{thinking:false},config.model),messages,tools:[],signal:requestSignal});
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code==="BUDGET_REACHED") throw error;
    return undefined;
  }
  const classification = timeout.aborted ? undefined : decode(result.text,config.categories);
  if (!classification) await result.recordUnusable?.("deterministic_route");
  return classification;
}

/** Resolve the reasoning options independently for each retry's actual model. */
export function completionOptions(profile, decision, id, detail = "default") {
  const options=profile.models.find(model => model.id === id)?.reasoning;
  if (!options) return {};
  if (detail === "compact" || detail === "detailed") {
    const preferences = detail === "compact" ? ["minimal","low"] : ["high","medium"];
    const effort = preferences.find(level => options.levels?.includes(level));
    if (effort) return {...options.on,reasoning_effort:effort};
    const configured = detail === "compact" ? options.off : options.on;
    if (configured) return {...configured};
  }
  const enabled=decision.classification?.think ?? decision.thinking;
  if (typeof enabled !== "boolean") return {};
  if (!enabled) return {...options.off};
  if (decision.reasoningEffort && options.levels?.includes(decision.reasoningEffort)) {
    return {...options.on, reasoning_effort:decision.reasoningEffort};
  }
  return {...options.on};
}
