import { randomUUID } from "node:crypto";
import { modelRecipient, requireModel } from "./model-operation.js";
import { parseModelAssignments, unquote } from "./model-assignments.js";
import { isModelExcluded } from "./router.js";

function readAssignments(config,prompt) {
  const parsed = parseModelAssignments(prompt);
  if (!parsed) return;
  const {items,leadingUse} = parsed;
  if (leadingUse && !items[0].explicit) {
    // "Use git to inspect this and ask a model to review it" needs the coordinator.
    try { requireModel(config,items[0].model,true); }
    catch { return; }
  }
  if (!items.some(item=>item.explicit)) {
    // An ordinary recipient, such as a chat title, is not a model directive.
    if (!items.some(({model})=>modelRecipient(config,model))) return;
  }
  return items.map(({model,task})=>({model,task}));
}

export function modelMessagePlan(config,prompt,routing,previous) {
  if (!prompt?.trim()) return;
  let assignments = readAssignments(config,prompt);
  let unavailable;
  if (!assignments && previous) {
    // A reply consisting of a catalog name resolves just the question asked.
    // A fresh task or cancellation starts an ordinary turn.
    const name = unquote(prompt.trim().replace(/^please\s+/i,"").replace(/^use\s+/i,"").replace(/[.!]$/,""));
    try { requireModel(config,name,true); }
    catch (error) {
      if (!/ambiguous/i.test(error.message) && !/^(?:please\s+)?use\s+[^\r\n.!?]+[.!]?$/i.test(prompt.trim())) return;
      if (/\s+to\s+/i.test(name)) return;
    }
    unavailable = previous.unavailable;
    assignments = previous.assignments.map((item,index)=>index === previous.index ? {...item,model:name} : item);
  }
  if (!assignments) return;
  const assignedModels = new Set();
  const calls = [];
  for (const [index,{model,task}] of assignments.entries()) {
    let id;
    try {
      id = requireModel(config,model,true);
      if (unavailable?.includes(id) || isModelExcluded(config,routing,id)) throw Error("That model is unavailable for this turn.");
    } catch (error) {
      return {question:'Which model should receive “'+task+'” instead of “'+model+'”? '+error.message,
        pending:{assignments,index,unavailable}};
    }
    assignedModels.add(id);
    calls.push({id:randomUUID(),name:"consult_model",arguments:JSON.stringify({task,model:id})});
  }
  return {calls,assignedModels};
}
