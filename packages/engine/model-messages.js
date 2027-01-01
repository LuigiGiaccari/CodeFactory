import { randomUUID } from "node:crypto";
import { requireModel } from "./model-operation.js";
import { isModelExcluded } from "./router.js";

const header = /^(?:please\s+)?(?:say|send|relay|dispatch|assign|delegate)\s+(?:(?:these|the following)\s+)?(?:things|messages|tasks|requests)\s+to\s+(?:(?:the|these|different|specific|following|named)\s+)*models\s*:?\s*$/i;
function unquote(text) {
  return text.trim().replace(/^(["'\x60])(.*)\1$/u,"$2").replace(/^“(.*)”$/u,"$1");
}

function assignment(line, hasHeader) {
  const item = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
  const delivery = /^(?:please\s+)?(?:say|send|relay)\s+(.+)\s+to\s+(.+)$/i.exec(item);
  const request = /^(?:please\s+)?(?:ask|consult|use)\s+(.+?)\s+to\s+(.+)$/i.exec(item);
  const label = hasHeader && /^([^:]+):\s*(.+)$/.exec(item);
  let target, message;
  if (delivery) [,message,target] = delivery;
  else if (request) [,target,message] = request;
  else if (label) [,target,message] = label;
  else return;
  const model = unquote(target.replace(/^(?:the\s+)?model\s+/i,"").replace(/[.!?]$/,""));
  const task = unquote(message);
  if (model && task) return {model,task,explicit:hasHeader || /^(?:the\s+)?model\s+/i.test(target)};
}

// Only a complete, self-contained set of assignments in the user's own text
// can schedule calls here. Leave mixed requests and quoted examples to the caller.
function readAssignments(config,prompt) {
  if (!/^(?:[-*+]\s+|\d+[.)]\s+)?(?:please\s+)?(?:ask|consult|use|say|send|relay|dispatch|assign|delegate)\b/i.test(prompt.trimStart())) return;
  const lines = prompt.trim().split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const hasHeader = header.test(lines[0]);
  if (hasHeader) lines.shift();
  if (!lines.length) return;
  // Split independent inline assignments only when no quoted payload can
  // contain the separator. Leave more complex prose for the coordinator.
  const separator = /(?:[,;]\s*(?:then\s+)?|\b(?:and|then)\s+)(?=(?:ask|consult|use|say|send|relay)\s)/i;
  const clauses = lines.flatMap(line=> /["'“”\x60]/u.test(line) ? [line] : line.split(separator));
  if (clauses.some(line=>separator.test(line))) return;
  if (!hasHeader && clauses.length === 1 && /^(?:please\s+)?use\s/i.test(clauses[0])) return;
  const items = clauses.map(line=>assignment(line,hasHeader));
  if (items.some(item=>!item)) return;
  if (!hasHeader && /^(?:please\s+)?use\s/i.test(clauses[0]) && !items[0].explicit) {
    // "Use git to inspect this and ask a model to review it" needs the coordinator.
    try { requireModel(config,items[0].model,true); }
    catch { return; }
  }
  if (!items.some(item=>item.explicit)) {
    // An ordinary recipient, such as a chat title, is not a model directive.
    if (!items.some(({model})=>{
      try { return Boolean(requireModel(config,model,true)); }
      catch (error) { return /ambiguous/i.test(error.message); }
    })) return;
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
