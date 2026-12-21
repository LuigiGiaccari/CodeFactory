// Markdown reports contain accounting metadata only. Request previews can contain source text.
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
export function usageMarkdown({startedAt,budget,cost,inferences},context={}) {
  const {tokenMix} = cost;
  const lines = ["# Conversation usage","",
    "Started: "+(startedAt || "Unavailable"),
    "Provider calls: "+count(cost.calls)+(cost.partialHistory || cost.importedTotals ? " recorded" : ""),
    "Recorded cost: "+costText(cost),
    "Spending threshold: "+(budget ? money(budget.currency,budget.amount) : "Unlimited"),
    "Total tokens: "+tokenCount(cost,"totalTokens"),
    "Input (including cache): "+tokenCount(cost,"inputTokens"),
    "Cache read: "+tokenCount(cost,"cachedInputTokens"),
    "Cache write: "+tokenCount(cost,"cacheWriteTokens"),
    "Known uncached input: "+(tokenMix?.inputReported ? count(tokenMix.input) : "Unreported"),
    "Output: "+tokenCount(cost,"outputTokens"),
    "Cache hit rate: "+rate(cost.cacheSample),"",
    "Context model: "+field(typeof context?.model==="string" ? context.model : "Unavailable"),
    "Estimated context tokens: "+count(context?.estimatedTokens),
    "Model context window: "+count(context?.contextWindow),
    "Auto-compact threshold: "+count(context?.compactAt)].map((line,i)=>i>1 && line ? "- "+line : line);
  if (cost.partialHistory || cost.importedTotals)
    lines.push("Earlier aggregate usage can include calls without per-inference records.");
  lines.push("","## Models","","| Model | Calls | Total tokens | Cache hit rate | Cost |","| --- | ---: | ---: | --- | --- |");
  for (const model of cost.models ?? [])
    lines.push("| "+[field(model.model),model.calls,tokenCount(model,"totalTokens"),rate(model.cacheSample),costText(model)].join(" | ")+" |");
  lines.push("","## Inferences","","| Call | Model | Operation | Status | Cache read | Cache write | Uncached input | Output | Unclassified | Cost |",
    "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const call of inferences) {
    const mix = call.tokenMix;
    lines.push("| "+[call.index,field(call.model),field(call.kind),field(call.status),
      count(call.usage?.cachedInputTokens),count(call.usage?.cacheWriteTokens),mix?.inputReported ? count(mix.input) : "Unreported",
      count(call.usage?.outputTokens),count(mix?.unclassified),call.cost?.amount != null ?
        money(call.cost.currency,call.cost.amount)+" ("+field(call.cost.source)+")" : "Unpriced"].join(" | ")+" |");
  }
  if (!inferences.length) lines.push("","No individual calls recorded.");
  return lines.join("\n")+"\n";
}
