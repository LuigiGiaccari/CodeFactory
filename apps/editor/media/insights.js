function conversationInsights(by,post,estimateDraft) {
  const dialog = by("insightsDialog"), detail = by("responseDetail");
  const format = number => Number.isFinite(number) ? number.toLocaleString() : "Unavailable";
  let cost, compact, estimate;
  const requests=requestUsage(by,post);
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
  by("openInsights").onclick = () => { dialog.showModal(); requests.open(); render(); estimateDraft(); };
  by("closeInsights").onclick = () => dialog.close();
  detail.onchange = () => post("setResponseDetail",{value:detail.value});
  return {
    estimate(value) { estimate=value; render(); },
    receive(message) {
      requests.receive(message);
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

function requestUsage(by,post) {
  const dialog=by("insightsDialog"), output=by("requestPreviews"), search=by("requestSearch");
  let conversationKey, budget=null, requests=[], running=false, loaded=false;
  function draw() {
    const query=search.value.trim().toLowerCase();
    output.replaceChildren();
    for (const request of requests) {
      const title=request.at+" · "+request.kind+" · "+request.model;
      const sections=request.sections.filter(s=>title.toLowerCase().includes(query) ||
        (s.label+" "+s.text).toLowerCase().includes(query));
      if (!sections.length) continue;
      const group=document.createElement("details"), summary=document.createElement("summary");
      summary.textContent=title+(request.truncated ? " · shortened preview" : "");
      group.open=Boolean(query);
      group.append(summary);
      for (const section of sections) {
        const label=document.createElement("strong"), body=document.createElement("pre");
        label.textContent=section.label;
        body.textContent=section.text+(section.truncated ? "\n[Preview shortened]" : "");
        group.append(label,body);
      }
      output.append(group);
    }
    if (!output.childElementCount) output.textContent=query && requests.length ? "No matching sections." : "No request previews in memory.";
  }
  function open() {
    loaded=false;
    by("saveBudget").disabled=true;
    if (conversationKey) post("getRequestInsights",{conversationKey});
  }
  search.oninput=draw;
  by("budgetForm").onsubmit=event=>{
    event.preventDefault();
    if (!loaded || running || !conversationKey) return;
    const raw=by("budgetAmount").value.trim();
    const next=raw ? {currency:by("budgetCurrency").value.toUpperCase(),amount:Number(raw)} : null;
    if (next && (!Number.isFinite(next.amount) || next.amount<=0 || !/^[A-Z]{3}$/.test(next.currency))) {
      by("budgetStatus").textContent="Enter a positive amount and three-letter currency, or clear the amount for unlimited.";
      return;
    }
    if (!next && !budget) return;
    post("setConversationBudget",{conversationKey,budget:next,previousBudget:budget});
    by("saveBudget").disabled=true;
  };
  return {open,receive(m) {
    if (m.type==="clear") {
      conversationKey=undefined; budget=null; requests=[]; loaded=false; running=false;
      search.value=""; by("budgetAmount").value=""; by("budgetCurrency").value="USD";
      by("thresholdSpending").textContent=by("budgetStatus").textContent="";
      by("saveBudget").disabled=true;
      draw();
    }
    if (["ready","running","location"].includes(m.type)) conversationKey=m.conversationKey;
    if (m.type==="running" || m.type==="finished") {
      running=m.type==="running";
      by("saveBudget").disabled=running || !loaded;
      if (!running && dialog.open) open();
    }
    if (m.type==="ready" && dialog.open) open();
    if (m.type==="cost") by("thresholdSpending").textContent=m.cost?.display ?? "";
    if (!conversationKey || m.conversationKey!==conversationKey) return;
    if (m.type==="requestInsightsError") {
      by("budgetStatus").textContent=m.message;
      by("saveBudget").disabled=running || !loaded;
    }
    if (m.type!=="requestInsights") return;
    requests=m.requests; budget=m.budget; loaded=true;
    by("saveBudget").disabled=running;
    by("budgetCurrency").value=budget?.currency ?? "USD";
    by("budgetAmount").value=budget ? String(budget.amount) : "";
    by("budgetStatus").textContent=budget ? "Pause before the next paid call at "+budget.currency+" "+budget.amount+"." : "Unlimited";
    draw();
  }};
}
