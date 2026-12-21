function conversationInsights(by,post,estimateDraft) {
  const dialog = by("insightsDialog"), detail = by("responseDetail");
  const format = number => Number.isFinite(number) ? number.toLocaleString() : "Unavailable";
  const percent = ratio => ratio.toLocaleString(undefined,{style:"percent",maximumFractionDigits:1});
  const calls = n => format(n) + (n === 1 ? " call" : " calls");
  function charge(currency,value) {
    return currency + " " + value.toLocaleString(undefined,{maximumSignificantDigits:6});
  }
  let cost, compact, estimate;
  const mixModel = by("usageMixModel");
  let mixModels;
  const classes = [
    ["read","Read","Cache read","cachedInputTokens"],["write","Write","Cache write","cacheWriteTokens"],
    ["input","Input","Uncached input"],["output","Output","Output","outputTokens"],["unclassified","Unknown","Unclassified"],
  ];
  const modelKey = model => model == null ? "unknown" : "model:"+model;
  function renderMix() {
    if (mixModels !== cost?.models) {
      const selected = mixModel.value;
      mixModels = cost?.models;
      mixModel.replaceChildren(new Option("All models",""),...(mixModels || []).map(row=>new Option(row.model || "Unattributed",modelKey(row.model))));
      mixModel.value = mixModels?.some(row=>modelKey(row.model) === selected) ? selected : "";
    }
    mixModel.hidden = !mixModels?.length;
    const row = mixModels?.find(row=>modelKey(row.model) === mixModel.value) ?? cost;
    const mix = row?.tokenMix;
    const total = classes.reduce((sum,[key])=>sum+(mix?.[key] ?? 0),0);
    const labels = [];
    for (const [key,id,label,counter] of classes) {
      const value = mix?.[key] || 0;
      const reported = key === "unclassified" || (key === "input" ? mix?.inputReported : row?.tokens?.[counter] != null);
      const description = !value && !reported && (row?.calls || row?.importedTotals || row?.partialHistory) ? "Unreported" :
        format(value)+(total ? " ("+percent(value/total)+")" : "");
      by("mix"+id+"Bar").style.flexGrow = String(value);
      by("mix"+id+"Count").textContent = description;
      if (key !== "unclassified" || value) labels.push(label+" "+description);
    }
    by("mixUnknownLegend").hidden = !mix?.unclassified;
    const notes = [];
    if (mix?.unclassified) notes.push("Unclassified tokens lack a complete provider breakdown.");
    if (mix?.incompleteCalls) notes.push("Incomplete token counts for "+calls(mix.incompleteCalls)+".");
    if (cost?.partialHistory) notes.push("Earlier calls have no usage data.");
    by("usageMixNote").textContent = notes.join(" ");
    const summary = (row?.model ? row.model+" · " : "")+(total ? format(total)+" known tokens · "+labels.join(", ") : "No token counts available");
    by("usageMixBar").setAttribute("aria-label",summary);
    by("usageMixBar").title = summary;
  }
  mixModel.onchange = renderMix;
  function tokenCount(key, row=cost) {
    const value = row?.tokens?.[key];
    if (value == null) return row?.calls || row?.partialHistory || row?.importedTotals ? "Unreported" : "0";
    const coverage = row.tokenCoverage?.[key] ?? 0;
    return format(value) + (coverage < row.calls ? " ("+coverage+"/"+row.calls+" calls)" : "") +
      (row.partialHistory ? " · partial history" : "");
  }
  function costText(row, detailed) {
    const parts = [];
    for (const group of row?.currencies || []) {
      if (detailed) {
        if (group.measuredCalls || group.importedTotal) parts.push(charge(group.currency,group.measured)+" reported");
        if (group.estimatedCalls) parts.push(charge(group.currency,group.estimated)+" estimated");
      } else {
        const source = group.estimatedCalls ? (group.measuredCalls || group.importedTotal ? " incl. estimates" : " estimated") : " reported";
        parts.push(charge(group.currency,group.total)+source);
      }
    }
    if (row?.unknownCalls) parts.push(detailed ? "Unknown for "+calls(row.unknownCalls) : (parts.length ? "partly unpriced" : "Cost unknown"));
    if (row?.partialHistory) parts.push("Earlier cost unknown");
    if (parts.length) return parts.join(" · ");
    return row?.calls || row?.importedTotals ? "Cost unknown" : "No charges recorded";
  }
  function modelRows() {
    const body = by("insightModels");
    body.replaceChildren();
    for (const entry of cost?.models || []) {
      const tr = document.createElement("tr"), name = document.createElement("th");
      name.scope = "row";
      name.textContent = entry.model || "Unattributed";
      tr.append(name);
      const counts = ["inputTokens","cachedInputTokens","cacheWriteTokens","outputTokens"].map(key=>tokenCount(key,entry));
      for (const value of [entry.importedTotals && !entry.calls ? "Unreported" : format(entry.calls), ...counts, costText(entry,true)]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        tr.append(cell);
      }
      body.append(tr);
    }
    if (!body.childElementCount) {
      const tr = document.createElement("tr"), cell = document.createElement("td");
      cell.colSpan=7;
      cell.textContent=cost?.calls || cost?.partialHistory || cost?.importedTotals ? "Model breakdown unavailable" : "No provider calls recorded";
      tr.append(cell);
      body.append(tr);
    }
  }
  function contextMeter() {
    const meter = by("usageContextMeter"), label = by("usageContextLabel");
    const {estimatedTokens, inputLimit} = estimate || {};
    meter.hidden = !(Number.isFinite(estimatedTokens) && inputLimit > 0);
    const explanation = Number.isFinite(estimatedTokens) ? format(estimatedTokens) +
      (inputLimit > 0 ? " of "+format(inputLimit) : "") + " estimated input tokens" : "Context estimate unavailable";
    label.title = explanation;
    label.textContent = !meter.hidden ? percent(estimatedTokens/inputLimit)+" context" :
      Number.isFinite(estimatedTokens) ? format(estimatedTokens)+" context tokens" : "Context unavailable";
    if (!meter.hidden) {
      meter.value = Math.min(1,estimatedTokens/inputLimit);
      meter.setAttribute("aria-valuetext",explanation);
      meter.title = explanation;
    }
  }
  function render() {
    const total = cost?.tokens?.totalTokens;
    by("usageTokens").textContent = total == null ? (cost?.calls || cost?.partialHistory || cost?.importedTotals ? "Tokens unreported" : "0 tokens") :
      format(total)+(cost.partialHistory || cost.tokenCoverage?.totalTokens < cost.calls ? " known tokens" : " tokens");
    by("usageTokens").title = "Total tokens: "+tokenCount("totalTokens");
    by("usageCost").textContent = costText(cost,false);
    by("usageCost").title = costText(cost,true);
    by("usageCalls").textContent = cost?.importedTotals || cost?.partialHistory ? calls(cost.calls)+" recorded" : calls(cost?.calls ?? 0);
    const coverage = cost?.tokenCoverage?.cachedInputTokens || 0;
    by("usageHits").textContent = coverage && Number.isFinite(cost.cacheHitCalls) ? format(cost.cacheHitCalls)+"/"+format(coverage)+" cache hits" : "Cache hits unavailable";
    by("usageHits").title = "Calls with a cache read out of calls reporting cache reads";
    renderMix();
    contextMeter();
    if (!dialog.open) return;
    by("insightCalls").textContent = by("usageCalls").textContent;
    by("insightCost").textContent = costText(cost,true);
    by("insightInput").textContent = tokenCount("inputTokens");
    by("insightOutput").textContent = tokenCount("outputTokens");
    by("insightTotal").textContent = tokenCount("totalTokens");
    by("insightCache").textContent = tokenCount("cachedInputTokens") + " / " + tokenCount("cacheWriteTokens");
    const sample = cost?.cacheSample;
    by("insightHits").textContent = sample?.input > 0
      ? percent(sample.hits/sample.input)+" · "+sample.calls+"/"+cost.calls+" calls"
      : "Unavailable";
    by("insightContext").textContent = estimate?.estimatedTokens != null ? format(estimate.estimatedTokens) +
      (estimate.inputLimit != null ? " / "+format(estimate.inputLimit) : "") + " input tokens" : "Unavailable";
    by("insightWindow").textContent = estimate?.contextWindow != null ? format(estimate.contextWindow)+" tokens" : "Unspecified";
    by("insightWindow").title = estimate?.model || "";
    by("insightThreshold").textContent = estimate?.compactAt != null ? format(estimate.compactAt)+" estimated input tokens" : "Unavailable";
    by("insightCompact").textContent = compact ? format(compact.beforeTokens)+" → "+format(compact.afterTokens)+" estimated history tokens" : "None recorded";
    modelRows();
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
