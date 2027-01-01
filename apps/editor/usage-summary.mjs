// Usage reports contain accounting metadata and sanitized failure summaries.
const count = value => Number.isFinite(value) ? String(value) : "Unreported";
const field = value => String(value ?? "Unattributed").replace(/[\r\n]+/g," ")
  .replace(/([\\`*_{}\[\]<>|])/g,"\\$1");
const money = (currency,amount) => field(currency)+" "+count(amount);
function costText(cost) {
  const values = (cost.currencies ?? []).map(group => {
    const estimated = group.estimatedCalls || group.importedSources?.estimated;
    const measured = group.measuredCalls || group.importedSources?.measured;
    return money(group.currency,group.total)+(estimated ? (measured ? " (includes estimates)" : " (estimated)") : " (reported)");
  });
  if (cost.unknownCalls) values.push(cost.unknownCalls+" unpriced calls");
  if (cost.partialHistory) values.push("Earlier cost unknown");
  return values.join(", ") || (cost.calls || cost.importedTotals ? "Cost unknown" : "No charges recorded");
}
function rate(sample) {
  return sample?.input > 0 ? (100*sample.hits/sample.input).toFixed(1)+"% over "+sample.calls+" calls" : "Unavailable";
}
function tokenCount(cost,key) {
  const value=cost.tokens?.[key], reporting=cost.tokenCoverage?.[key];
  if (value==null) return cost.calls || cost.importedTotals || cost.partialHistory ? "Unreported" : "0";
  const coverage=Number.isFinite(reporting) && reporting<cost.calls ? " ("+reporting+"/"+cost.calls+" calls)" : "";
  return count(value)+coverage+(cost.partialHistory ? " (partial history)" : "");
}
export function usageMarkdown({startedAt,budget,cost,inferences},context={},filter) {
  const {tokenMix} = cost;
  const lines = [filter ? "# Matching calls" : "# Conversation usage","",
    "Started: "+(startedAt || "Unavailable"),
    "Provider calls: "+count(cost.calls)+(cost.partialHistory || cost.importedTotals ? " recorded" : ""),
    "Recorded cost: "+costText(cost),
    ...(!filter ? ["Spending threshold: "+(budget ? money(budget.currency,budget.amount) : "Unlimited")] : []),
    "Total tokens: "+tokenCount(cost,"totalTokens"),
    "Input (including cache): "+tokenCount(cost,"inputTokens"),
    "Cache read: "+tokenCount(cost,"cachedInputTokens"),
    "Cache write: "+tokenCount(cost,"cacheWriteTokens"),
    "Known uncached input: "+(tokenMix?.inputReported ? count(tokenMix.input) : "Unreported"),
    "Output: "+tokenCount(cost,"outputTokens"),
    "Cache hit rate: "+rate(cost.cacheSample),
    ...(filter ? ["Scope: "+field(exportScope(filter)),filter.markedCalls ? "Includes the marked calls in chronological order." : filter.comparedCalls ? "Includes the pinned and selected calls only." : filter.callIndex ? "Includes the selected call only." : "Includes recorded calls across all matching pages."] : ["",
    "Context model: "+field(typeof context?.model==="string" ? context.model : "Unavailable"),
    "Estimated context tokens: "+count(context?.estimatedTokens),
    "Model context window: "+count(context?.contextWindow),
    "Auto-compact threshold: "+count(context?.compactAt)])].map((line,i)=>i>1 && line ? "- "+line : line);
  if (cost.partialHistory || cost.importedTotals)
    lines.push("Earlier aggregate usage can include calls without per-inference records.");
  lines.push("","## Models","","| Model | Calls | Total tokens | Cache hit rate | Cost |","| --- | ---: | ---: | --- | --- |");
  for (const model of cost.models ?? [])
    lines.push("| "+[field(model.model),model.calls,tokenCount(model,"totalTokens"),rate(model.cacheSample),costText(model)].join(" | ")+" |");
  lines.push("","## Inferences","","| Call | Model | Operation | Status | Cache read | Cache write | Uncached input | Output | Unclassified | Cost |"+
    (filter ? " Duration (ms) | Total tokens |" : ""),
    "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |"+(filter ? " ---: | ---: |" : ""));
  for (const call of inferences) {
    const mix = call.tokenMix;
    lines.push("| "+[call.index,field(call.model),field(call.kind),field(call.status),
      count(call.usage?.cachedInputTokens),count(call.usage?.cacheWriteTokens),mix?.inputReported ? count(mix.input) : "Unreported",
      count(call.usage?.outputTokens),count(mix?.unclassified),call.cost?.amount != null ?
        money(call.cost.currency,call.cost.amount)+" ("+field(call.cost.source)+")" : "Unpriced",
      ...(filter ? [count(call.durationMs),count(totalTokens(call.usage))] : [])].join(" | ")+" |");
  }
  const failures=inferences.filter(call=>call.failureSummary);
  if (failures.length) {
    lines.push("","## Failure details","");
    for (const call of failures) lines.push("- Call "+call.index+" · "+field(call.failureSummary));
  }
  if (filter?.comparedCalls) lines.push("","## Change from pinned call","",...callChanges(inferences).map(([metric,value])=>"- "+metric+": "+value));
  if (!inferences.length) lines.push("","No individual calls recorded.");
  return lines.join("\n")+"\n";
}

function totalTokens(usage) {
  return usage?.totalTokens ?? (Number.isFinite(usage?.inputTokens) && Number.isFinite(usage.outputTokens)
    ? usage.inputTokens+usage.outputTokens : undefined);
}
function callChanges([a,b]) {
  const change=(x,y)=>Number.isFinite(x) && Number.isFinite(y) ? Number((y-x).toPrecision(12)) : "Unknown";
  const currency=a.cost?.currency;
  const same=currency && currency===b.cost?.currency;
  return [["Duration change (ms)",change(a.durationMs,b.durationMs)],
    ["Token change",change(totalTokens(a.usage),totalTokens(b.usage))],
    ["Cost change"+(same ? " ("+currency+")" : ""),same ? change(a.cost.amount,b.cost.amount) :
      currency && b.cost?.currency ? "Different currencies" : "Unknown"]];
}

function exportScope({model,failures,cause,order,callIndex,comparedCalls,markedCalls}) {
  if (markedCalls) return "Marked calls · "+markedCalls.length;
  if (comparedCalls) return "Compared calls #"+comparedCalls.join(" to #");
  if (callIndex) return "Selected call #"+callIndex;
  const sort=({tokens:"Most tokens",duration:"Slowest"})[order] || (order ? "Highest "+order.slice(5)+" cost" : "Chronological");
  return [model===undefined ? "All models" : model ?? "Unattributed",failures ? "Failed only" : "All statuses",
    cause && ({providers:"Provider failures",cancelled:"Cancellations",unknown:"Unknown failures",provider:"Other provider failures"}[cause] || cause),sort].filter(Boolean).join(" · ");
}

// Keep untrusted model labels as text when opened by a spreadsheet.
function csvCell(value) {
  if (value==null) return "";
  if (typeof value==="number") return String(value);
  const text=String(value).replace(/[\r\n]+/g," ");
  return '"'+(/^\s*[=+@-]/.test(text) ? "'" : "")+text.replaceAll('"','""')+'"';
}
export function callsCsv({inferences,cost},filter) {
  const rows=[["Call","Model","Operation","Status","Duration (ms)","Input","Cache read","Cache write","Output","Total tokens","Currency","Cost","Source","Failure details"]];
  for (const call of inferences) {
    const usage=call.usage || {};
    rows.push([call.index,call.model ?? "Unattributed",call.kind,call.status,call.durationMs,usage.inputTokens,
      usage.cachedInputTokens,usage.cacheWriteTokens,usage.outputTokens,totalTokens(usage),call.cost?.currency,call.cost?.amount,call.cost?.source,call.failureSummary ?? ""]);
  }
  if (filter.comparedCalls) {
    for (const row of rows.slice(1)) row.forEach((value,i)=>{ if (value==null) row[i]="Unknown"; });
    rows.push([],...callChanges(inferences));
  }
  rows.push([],["Scope",exportScope(filter)],["Matching calls",inferences.length],
    ["Input",cost.tokens?.inputTokens],["Output",cost.tokens?.outputTokens],["Total tokens",cost.tokens?.totalTokens],
    ["Unpriced calls",cost.unknownCalls]);
  for (const group of cost.currencies || []) rows.push(["Total cost",group.currency,group.total]);
  return "\uFEFF"+rows.map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n";
}
