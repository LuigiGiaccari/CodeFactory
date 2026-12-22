import { hasRoutingPreference, isModelExcluded, resolveSelection } from "./router.js";
import { clearDecisionRole } from "./decision-intent.js";
import { decisionCompletion } from "./transport.js";
export { decisionCompletion };

const descriptions = {
  planner:"Complex diagnosis, architecture, tradeoffs, design review, and multi-step technical planning. Use when reasoning is the main deliverable.",
  coder:"Implementation, ordinary debugging, patches, test design, and general interactive engineering work. Use for making a concrete code change.",
  smallWorker:"Simple factual lookup, extraction, short explanation or summary needing little reasoning. Suitable for routine delegated work.",
  largeWorker:"Delegated extraction or investigation across a large body of material.",
};
const roles = [...Object.keys(descriptions),"longContext"];
// Share only backoff metadata across turns in this engine. A separate profile
// connection has its own quota. Prompts and model choices stay in the turn.
const connectionCooldowns = new WeakMap();

export function validateDecisionRouter(group, modelIds) {
  const settings = group.decisionRouter;
  if (settings === undefined) return;
  const mapping = settings?.roles;
  if (!settings || typeof settings.model !== "string" || !settings.model.trim() ||
      settings.model !== settings.model.trim() || !mapping || typeof mapping !== "object" ||
      !roles.every(role => modelIds.has(mapping[role]) && group.pool.includes(mapping[role])) ||
      new Set(roles.map(role => mapping[role])).size !== roles.length ||
      (settings.path !== undefined && (typeof settings.path !== "string" ||
        !/^(?:[A-Za-z0-9_~-]+\/)*[A-Za-z0-9_~-]+$/.test(settings.path)))) {
    throw Error("Invalid profile: decisionRouter requires a decision model, a relative endpoint, and five distinct model roles in the routing pool");
  }
}

function chooseRole(data,choices) {
  if (data?.answers?.length !== 1) return;
  const [answer] = data.answers;
  if (answer?.name !== "route" || answer.type !== "choice" || !choices.some(option => option.value === answer.choice) ||
      !Array.isArray(answer.probabilities)) return;
  const matches = answer.probabilities.filter(option => option?.value === answer.choice);
  if (matches.length !== 1) return;
  const p = matches[0].probability;
  if (Number.isFinite(p) && p >= 0.6 && p <= 1) return answer.choice;
}

// Each turn supplies its own bounded map. Sharing the in-flight promise makes
// identical parallel worker requests consume a single decision and ledger entry.
export async function decideRoute(config,request,route,{complete = decisionCompletion,signal,cache = new Map()} = {}) {
  signal?.throwIfAborted();
  const {group,fixed} = resolveSelection(config,request);
  const settings = group.decisionRouter;
  const tokens = request.estimatedTokens;
  if (!settings || fixed || route.candidates.length < 2 || request.hasImages ||
      !Number.isFinite(tokens) || tokens < 0 || tokens >= 180000 || (request.isSubAgent && tokens > 100000) ||
      isModelExcluded(config,request,settings.model) ||
      hasRoutingPreference(config,group,request,route.candidates)) return route;
  const task = request.decisionPrompt?.trim().split(/\r?\n\s*\r?\n/,1)[0].slice(0,600).trim();
  if (!task) return route;
  const clearRole = clearDecisionRole(request.decisionPrompt);
  if (clearRole && settings.roles[clearRole] === route.model) return route;
  const choices = Object.entries(descriptions)
    .filter(([role]) => route.candidates.includes(settings.roles[role]) &&
      !(role === "smallWorker" && tokens > 100000) &&
      !(role === "largeWorker" && route.model !== settings.roles.largeWorker))
    .map(([value,description]) => ({value,description}));
  if (choices.length < 2 || !choices.some(({value}) => settings.roles[value] === route.model)) return route;
  const body = {model:settings.model,
    input:JSON.stringify({task,mode:request.mode,worker:Boolean(request.isSubAgent),
      context:tokens <= 100000 ? "through 100k tokens" : "above 100k tokens"}),
    questions:[{name:"route",type:"choice",
      instructions:"Select the least expensive suitable role for the actual work requested. Use the deliverable, not isolated keywords. Implementing an already decided change is coding even when the prompt quotes a design or review.",
      choices}]};
  const key = JSON.stringify([group.id,body]);
  if (!cache.has(key)) {
    if (cache.size >= 4) return route;
    const serviceKey = JSON.stringify([settings.path ?? "decisions",settings.model]);
    let cooldowns = connectionCooldowns.get(config.connection);
    if (!cooldowns) {
      cooldowns = new Map();
      connectionCooldowns.set(config.connection,cooldowns);
    }
    if (Date.now() < (cooldowns.get(serviceKey) ?? 0)) return route;
    const pending = complete({connection:config.connection,model:settings.model,path:settings.path ?? "decisions",body,signal,operationRecovery:()=>"deterministic_route",
      timeoutMs:Math.min(4000,Math.ceil(config.connection.timeoutMs))})
      .then(async result => {
        const role = chooseRole(result.data,choices);
        if (!role) await result.recordUnusable?.("deterministic_route");
        return role;
      })
      .catch(error => {
        signal?.throwIfAborted();
        if (error.status === 429) {
          const until = Date.now() + (error.retryAfterMs ?? 60000);
          cooldowns.set(serviceKey,Math.max(until,cooldowns.get(serviceKey) ?? 0));
        }
        if (error.requestStarted === undefined && error.name !== "ProviderError") throw error;
        return undefined;
      });
    cache.set(key,pending);
  }
  const role = await cache.get(key);
  signal?.throwIfAborted();
  if (!role) return route;
  const model = settings.roles[role];
  return {...route,model,candidates:[model,...route.candidates.filter(id => id !== model)]};
}
