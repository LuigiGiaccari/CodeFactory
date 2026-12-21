// The router's bytes/4 estimate can undercount token-dense input. In the
// trial, reserve one token per serialized UTF-8 byte for the inexpensive
// worker plus room for provider formatting that is absent from chat JSON.
// These reserves are conservative estimates, not a provider tokenizer.
export function withinWorkerBudget({group,fixed},id,messages,tools = [],hasImages = false) {
  if (fixed || !id || group.decisionRouter?.roles.smallWorker !== id) return true;
  if (hasImages || messages.some(({content}) => content != null && typeof content !== "string" &&
    !(Array.isArray(content) && content.every(part => part?.type === "text" && typeof part.text === "string")))) return false;
  const bytes = Buffer.byteLength(JSON.stringify({model:id,messages,...(tools.length && {tools})}));
  // Allow for role delimiters, per-tool formatting, three possible content
  // block cache markers, and gateway-injected instructions and request fields.
  return bytes + 32*messages.length + 128*tools.length + 3*96 + 1024 <= 100000;
}

export function applyWorkerBudget(selection,route,messages,tools,hasImages) {
  const small = selection.group.decisionRouter?.roles.smallWorker;
  if (!route.candidates.includes(small) || withinWorkerBudget(selection,small,messages,tools,hasImages)) return route;
  const candidates = route.candidates.filter(id => id !== small);
  return {...route,candidates,model:candidates[0] ?? null,excluded:{...route.excluded,workerBudget:[small]}};
}
