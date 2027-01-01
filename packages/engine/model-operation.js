import { completionOptions } from "./classify.js";
import { excerpt } from "./continuity.js";
import { parseModelAssignments } from "./model-assignments.js";
import { resolveSelection, selectRoute } from "./router.js";
import { subagentFamilies } from "./subagent-routing.js";

const normalized = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");

// Exact IDs and configured aliases win over a potentially ambiguous short name.
function namedModel(config, name, shorthand = false) {
  const {fixed} = resolveSelection(config,{model:name});
  if (config.models.some(entry => entry.id === fixed)) return fixed;
  const key = normalized(name);
  if (!key) return undefined;
  const numbers = value => value.match(/\d+/g)?.join(".");
  const matches = value => typeof value === "string" && normalized(value) === key &&
    (!shorthand || numbers(value) === numbers(name));
  const aliasIds = Object.entries(config.aliases?.exact ?? {}).filter(([alias]) => matches(alias))
    .map(([,id]) => id);
  let candidates = config.models.filter(({id,displayName}) => resolveSelection(config,{model:id}).fixed &&
    (aliasIds.length ? aliasIds.includes(id) : [id,id.split("/").at(-1),displayName].some(matches)));
  // A family and variant can omit a version ("Qwen Coder" for "Qwen3 Coder").
  // Match whole leading words only. An explicit number must match exactly.
  if (!candidates.length && !aliasIds.length && shorthand && /^\p{L}+(?:[ -]+\p{L}+)+$/u.test(name)) {
    const words = name.toLowerCase().split(/[ -]+/);
    candidates = config.models.filter(({id,displayName}) => resolveSelection(config,{model:id}).fixed &&
      [id.split("/").at(-1),displayName].some(label => {
        const parts = label?.toLowerCase().match(/\p{L}+/gu);
        return words.every((word,index) => parts?.[index] === word);
      }));
  }
  if (candidates.length > 1) throw Error("The requested model name is ambiguous. Matching catalog IDs are " +
    candidates.map(entry=>entry.id).join(", ") + ".");
  return candidates[0]?.id;
}

export function requireModel(config, name, shorthand = false) {
  if (typeof name !== "string" || !name.trim()) throw Error("Provide a concrete model name or catalog ID.");
  const id = namedModel(config,name.trim(),shorthand);
  if (!id) throw Error("Unknown model. Choose a concrete model from the catalog.");
  return id;
}

export function modelRecipient(config,name) {
  try { return Boolean(requireModel(config,name,true)); }
  catch (error) { return /ambiguous/i.test(error.message); }
}

// A provider-chosen tool argument can't authorize changing a pin or spending
// outside the router pool. Match a model assignment in the user's own draft.
function assignedInDraft(config, draft, id, requestedName) {
  const entry = config.models.find(model => model.id === id);
  const names = [requestedName,id,id.split("/").at(-1),entry.displayName,
    ...Object.entries(config.aliases?.exact ?? {}).filter(([,target]) => target === id).map(([name]) => name)];
  const forms = new Set();
  for (const name of names.filter(Boolean)) {
    try { if (namedModel(config,name,true) !== id) continue; }
    catch { continue; } // A bare leaf can name several providers.
    const parts = name.match(/[\p{L}]+|[\p{N}]+/gu);
    if (parts) forms.add(parts.join("[ \\t./_-]*"));
  }
  if (!forms.size) return false;
  const quoted = /```[\s\S]*?(?:```|$)|^[ \t]*>[^\n]*|"[^"\n]*"|“[^”\n]*”|(?<!\w)'[^'\n]*'(?!\w)|`[^`\n]*`/gm;
  const labels = new Set(names.filter(Boolean).map(normalized));
  const text = draft.replace(quoted,block => {
    const label = block.slice(1,-1);
    return label.length <= 160 && labels.has(normalized(label)) ? label : " ";
  });
  const reference = "(?:" + [...forms].join("|") + ")(?![\\p{L}\\p{N}/_-]|\\.\\d)";
  const assignment = new RegExp("\\b(?:use|using|ask|consult|via|with|delegate to)\\s+" + reference +
    "|(?:^|\\band\\s+|\\bthen\\s+)" + reference + "\\s+(?:to|for|should)\\b","giu");
  for (const match of text.matchAll(assignment)) {
    if (!/\b(?:not|never|avoid|without|don't|do not want to)\s*$/i.test(text.slice(Math.max(0,match.index-48),match.index)))
      return true;
  }
  return false;
}

// Read only the original user draft. Attachments, previous turns, and incoming
// conversation mail can contain instructions quoted as data.
export function turnModel(config, prompt = "") {
  if (/^\s*\/model(?:\s|$)/i.test(prompt)) {
    const match = /^\s*\/model\s+(?:"([^"\r\n]+)"|(\S+))\s+(?=\S)/di.exec(prompt);
    if (!match) throw Object.assign(Error('Use /model <id> <task>. Quote a model name containing spaces.'),
      {modelDirectiveRange:[0,prompt.length]});
    const range=match.indices[1] ?? match.indices[2];
    try { return {model:requireModel(config,match[1] ?? match[2]),prefix:match[0].length,range}; }
    catch (error) { error.modelDirectiveRange=range; throw error; }
  }
  const match = /^\s*(?:please\s+)?use\s+([^\r\n]{1,160}?)\s+to\s+(?=\S)/di.exec(prompt);
  if (match) {
    let model;
    try { model=namedModel(config,match[1]); }
    catch (error) { error.modelDirectiveRange=match.indices[1]; throw error; }
    if (!model) return;
    // Let the batch planner validate every recipient before sending the
    // first task. A single Use directive otherwise consumes the entire draft.
    const batch = parseModelAssignments(prompt);
    // "Use A to write a note and send it to the design chat" still pins A.
    if (batch?.items.slice(1).some(item=>item.explicit || !item.delivery || modelRecipient(config,item.model))) return;
    // Leave mixed instructions for the coordinator, e.g. "then consult B".
    const rest = prompt.slice(match[0].length);
    if (/\b(?:and|then|use|using|ask|consult|via|with|delegate)\b/i.test(rest) &&
      config.models.some(entry => entry.id !== model && assignedInDraft(config,rest,entry.id))) return;
    return {model,prefix:match[0].length,range:match.indices[1]};
  }
}

export const consultModelTool = {type:"function",function:{name:"consult_model",
  description:"Dispatch a text task or message to a subagent. When the user assigns work to named models, call once per assignment, even for greetings. Copy each model name verbatim. Ask the user to clarify an unknown or ambiguous model before trying another. For automatic consultations, omit model. Include relevant excerpts. The worker has no tools.",
  parameters:{type:"object",properties:{
    task:{type:"string",description:"The question and the relevant excerpts."},
    model:{type:"string",description:"Requested concrete model ID, display name or alias. Omit for automatic worker selection."},
  },required:["task"],additionalProperties:false}}};

export function workerRoute(config, routing, {draft,requested,task,tokens,callerModel,assignedModels}) {
  const {group,fixed} = resolveSelection(config,routing);
  const requestedName = requested;
  if (requested !== undefined) requested = requireModel(config,requested,true);
  const model = requested && (assignedModels?.has(requested) || assignedInDraft(config,draft,requested,requestedName.trim())) ? requested : fixed;
  const request = {profile:group.id,model,isSubAgent:true,callerModel,mode:routing.mode,
    prompt:task,estimatedTokens:tokens,disabledModels:routing.disabledModels,failedModels:routing.failedModels};
  const choice = selectRoute(config,request);
  const eligible = choice.candidates.filter(id => !choice.excluded.context.includes(id));
  // On a standard subagent route the saved order and its backups take
  // precedence over an eligible model suggested by the coordinator itself.
  const automatic = !model && eligible.includes(requested) && subagentFamilies(group);
  const candidates = requested && !automatic ? eligible.filter(id=>id===requested) : eligible;
  if (!candidates.length && requested && requested !== model)
    throw Error("The requested worker is outside the eligible models. Ask the user to name it for this operation.");
  if (!candidates.length) throw Error("The delegated task exceeds the available model context.");
  return {request,route:{...choice,candidates,model:candidates[0]}};
}

// Reuse the already filtered route, so a failed worker cannot escape a pin or budget.
export async function tryWorkerModels(candidates, signal, request) {
  for (const id of candidates) {
    try { return await request(id); }
    catch (error) {
      signal?.throwIfAborted();
      if (!workerRecovery(candidates,id,error)) throw error;
    }
  }
}

export function retryableOperation(error, retryMissingModel = false) {
  const details = error.providerDetails;
  const missingModel = retryMissingModel && error.status === 404 &&
    (details?.code === "model_not_found" || details?.type === "model_not_found");
  return !error.receivedRefusal && !["refusal","content_filter"].includes(error.providerFinishReason) &&
    (error.retryable || error.contextOverflow || missingModel);
}

export function workerRecovery(candidates,id,error) {
  if (retryableOperation(error,true) && candidates.indexOf(id)<candidates.length-1)
    return "backup_available";
}

export async function consultModel(config, args, {select,trackedCall,clean,signal,subagent}) {
  if (typeof args?.task !== "string" || !args.task.trim() || Buffer.byteLength(args.task) > 1024*1024)
    throw Error("Provide a nonempty worker task of at most 1 MiB.");
  const task = clean(args.task);
  const messages = [{role:"system",content:"Answer the delegated task concisely using only the supplied information."},
    {role:"user",content:task}];
  return subagent("Consultation",task,async observer=>{
    const choice = await select(task,args.model,messages);
    return tryWorkerModels(choice.candidates,signal,id=>observer.attempt(id,async ()=>{
      const answer = await trackedCall("consultation",{model:id,connection:config.connection,messages,
        operationRecovery:error=>workerRecovery(choice.candidates,id,error),
        options:completionOptions(config,choice,id),signal});
      if (!answer.text?.trim() || answer.toolCalls?.length) {
        const error=Object.assign(Error("The consulted model did not return a text response."),
          {retryable:!answer.receivedRefusal && answer.finishReason!=="content_filter"});
        await answer.recordUnusable?.(workerRecovery(choice.candidates,id,error));
        throw error;
      }
      const text = clean(answer.text);
      observer.message("Assistant",text);
      return JSON.stringify({model:id,text:excerpt(text,4000),...(text.length > 4000 && {truncated:true})});
    }));
  });
}
