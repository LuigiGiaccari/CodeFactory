function conversationInsights(by,post,estimateDraft) {
  const dialog = by("insightsDialog"), detail = by("responseDetail");
  const format = number => Number.isFinite(number) ? number.toLocaleString() : "Unavailable";
  const percent = ratio => ratio.toLocaleString(undefined,{style:"percent",maximumFractionDigits:1});
  const calls = n => format(n) + (n === 1 ? " call" : " calls");
  function charge(currency,value) {
    return currency + " " + value.toLocaleString(undefined,{maximumSignificantDigits:6});
  }
  let cost, compact, estimate;
  const requests=requestUsage(by,post);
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
    if (row?.unknownCalls) parts.push(format(row.unknownCalls)+(row.unknownCalls===1 ? " unpriced call" : " unpriced calls"));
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
    const explanation = Number.isFinite(estimatedTokens) ? format(estimatedTokens)+" estimated input tokens"+
      (inputLimit > 0 ? " of "+format(inputLimit)+" usable" : " · limit unknown") : "Input estimate unavailable";
    label.title = explanation;
    label.textContent = explanation;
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
    by("insightContext").textContent = by("usageContextLabel").textContent;
    by("insightWindow").textContent = estimate?.contextWindow != null ? format(estimate.contextWindow)+" tokens" : "Unspecified";
    by("insightWindow").title = estimate?.model || "";
    by("insightThreshold").textContent = estimate?.compactAt != null ? format(estimate.compactAt)+" estimated input tokens" : "Unavailable";
    by("insightCompact").textContent = compact ? format(compact.beforeTokens)+" → "+format(compact.afterTokens)+" estimated history tokens" : "None recorded";
    modelRows();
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
        detail.value=message.responseDetail ?? message.value ?? "compact";
        if (message.type === "responseDetail") estimateDraft();
      }
      if (["clear","cost","workflowState"].includes(message.type)) render();
    },
  };
}

function requestUsage(by,post) {
  const dialog=by("insightsDialog"), output=by("requestPreviews"), search=by("requestSearch");
  const count=by("requestMatchCount"), previous=by("previousRequestMatch"), next=by("nextRequestMatch");
  let conversationKey, budget=null, requests=[], running=false, loaded=false;
  let matches=[], current;
  function select(step=0,scroll=false) {
    const visible=matches.filter(match=>match.title || match.group.open);
    const previousIndex=Math.max(0,visible.indexOf(current));
    const index=visible.length ? (previousIndex+step+visible.length)%visible.length : -1;
    if (current) current.mark.ariaCurrent=null;
    current=visible[index];
    count.textContent=current ? (index+1)+" of "+visible.length : search.value.trim() ? "0 matches" : "";
    previous.disabled=next.disabled=visible.length<2;
    if (current) {
      current.mark.ariaCurrent="true";
      if (scroll) {
        const area=output.getBoundingClientRect(), hit=current.mark.getBoundingClientRect();
        if (hit.top<area.top) output.scrollTop+=hit.top-area.top;
        else if (hit.bottom>area.bottom) output.scrollTop+=hit.bottom-area.bottom;
      }
    }
  }
  function highlight(element,text,pattern,group,title=false) {
    if (!pattern) { element.textContent=text; return; }
    let end=0;
    for (const hit of text.matchAll(pattern)) {
      const mark=document.createElement("mark");
      mark.textContent=hit[0];
      element.append(text.slice(end,hit.index),mark);
      matches.push({mark,group,title});
      end=hit.index+hit[0].length;
    }
    element.append(text.slice(end));
  }
  function draw() {
    const query=search.value.trim();
    const pattern=query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu") : null;
    output.replaceChildren();
    matches=[]; current=undefined;
    for (const request of requests) {
      const title=request.at+" · "+request.kind+" · "+request.model;
      const hasMatch=text=>text.search(pattern)>=0;
      const sections=!pattern || hasMatch(title) ? request.sections : request.sections.filter(s=>hasMatch(s.label) || hasMatch(s.text));
      if (!sections.length) continue;
      const group=document.createElement("details"), summary=document.createElement("summary");
      highlight(summary,title,pattern,group,true);
      if (request.truncated) summary.append(" · shortened preview");
      group.open=Boolean(query);
      group.append(summary);
      for (const section of sections) {
        const label=document.createElement("strong"), body=document.createElement("pre");
        highlight(label,section.label,pattern,group);
        highlight(body,section.text,pattern,group);
        if (section.truncated) body.append("\n[Preview shortened]");
        group.append(label,body);
      }
      if (pattern) group.ontoggle=()=>select();
      output.append(group);
    }
    if (!output.childElementCount) output.textContent=query && requests.length ? "No matching sections." : "No request previews in memory.";
    select(0,true);
  }
  function open() {
    loaded=false;
    by("saveBudget").disabled=true;
    if (conversationKey) post("getRequestInsights",{conversationKey});
  }
  search.oninput=draw;
  search.onkeydown=event=>{
    if (event.key!=="Enter" || event.isComposing) return;
    event.preventDefault();
    select(event.shiftKey ? -1 : 1,true);
  };
  previous.onclick=()=>select(-1,true);
  next.onclick=()=>select(1,true);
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
