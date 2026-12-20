function conversationInsights(by,post,estimateDraft) {
  const dialog = by("insightsDialog"), detail = by("responseDetail");
  const format = number => Number.isFinite(number) ? number.toLocaleString() : "Unavailable";
  let cost, compact, estimate;
  function tokenCount(key) {
    const value = cost?.tokens?.[key];
    if (value == null) return cost?.calls || cost?.partialHistory || cost?.importedTotals ? "Unreported" : "0";
    const coverage = cost.tokenCoverage?.[key] ?? 0;
    return format(value) + (coverage < cost.calls ? " ("+coverage+"/"+cost.calls+" calls)" : "") +
      (cost.partialHistory ? " · partial history" : "");
  }
  function render() {
    if (!dialog.open) return;
    by("insightInput").textContent = tokenCount("inputTokens");
    by("insightOutput").textContent = tokenCount("outputTokens");
    by("insightTotal").textContent = tokenCount("totalTokens");
    by("insightCache").textContent = tokenCount("cachedInputTokens") + " / " + tokenCount("cacheWriteTokens");
    const sample = cost?.cacheSample;
    by("insightHits").textContent = sample?.input > 0
      ? (100*sample.hits/sample.input).toLocaleString(undefined,{maximumFractionDigits:1})+"% · "+sample.calls+"/"+cost.calls+" calls"
      : "Unavailable";
    by("insightContext").textContent = estimate?.estimatedTokens != null ? format(estimate.estimatedTokens) +
      (estimate.inputLimit != null ? " / "+format(estimate.inputLimit) : "") + " input tokens" : "Unavailable";
    by("insightWindow").textContent = estimate?.contextWindow != null ? format(estimate.contextWindow)+" tokens" : "Unspecified";
    by("insightWindow").title = estimate?.model || "";
    by("insightThreshold").textContent = estimate?.compactAt != null ? format(estimate.compactAt)+" estimated input tokens" : "Unavailable";
    by("insightCompact").textContent = compact ? format(compact.beforeTokens)+" → "+format(compact.afterTokens)+" estimated history tokens" : "None recorded";
  }
  by("openInsights").onclick = () => { dialog.showModal(); render(); estimateDraft(); };
  by("closeInsights").onclick = () => dialog.close();
  detail.onchange = () => post("setResponseDetail",{value:detail.value});
  return {
    estimate(value) { estimate=value; render(); },
    receive(message) {
      if (message.type === "clear") { cost=compact=estimate=undefined; }
      if (message.type === "cost") cost=message.cost;
      if (message.type === "workflowState") compact=message.state?.compaction;
      if (message.type === "ready" || message.type === "responseDetail") {
        detail.value=message.responseDetail ?? message.value ?? "default";
        if (message.type === "responseDetail") estimateDraft();
      }
      if (["clear","cost","workflowState"].includes(message.type)) render();
    },
  };
}
