// A recorded input count need not have both cache counters. Relabel only a
// fully accounted remainder so unexplained provider totals stay unclassified.
function isInputRemainder(usage,mix) {
  return mix?.unclassified>0 && !mix.inputReported && !mix.incompleteCalls &&
    Number.isFinite(usage?.inputTokens) && Number.isFinite(usage?.outputTokens) &&
    (usage.totalTokens==null || usage.totalTokens===usage.inputTokens+usage.outputTokens) &&
    usage.inputTokens===(mix.read||0)+(mix.write||0)+mix.unclassified && usage.outputTokens===mix.output;
}
function conversationInsights(by,post,estimateDraft,desktop,appendFinding,drafts) {
  const dialog = by("insightsDialog"), detail = by("responseDetail");
  const format = number => Number.isFinite(number) ? number.toLocaleString() : "Unavailable";
  const percent = ratio => ratio.toLocaleString(undefined,{style:"percent",maximumFractionDigits:1});
  const calls = n => format(n) + (n === 1 ? " call" : " calls");
  function charge(currency,value) {
    return currency + " " + value.toLocaleString(undefined,{maximumSignificantDigits:6});
  }
  let cost, compact, estimate;
  const gitReview=gitReviewControls(by,post,appendFinding,desktop);
  const history=inferenceHistory(by,desktop);
  const requests=requestUsage(by,post,history,()=>estimate,desktop);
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
    const inputRemainder=desktop && isInputRemainder(row?.tokens,mix);
    const inputLabel="Input · breakdown unavailable";
    if (desktop) by("mixUnknownLabel").textContent=inputRemainder ? inputLabel : "Unclassified";
    for (const [key,id,label,counter] of classes) {
      const value = mix?.[key] || 0;
      const reported = key === "unclassified" || (key === "input" ? mix?.inputReported : row?.tokens?.[counter] != null);
      const description = !value && !reported && (row?.calls || row?.importedTotals || row?.partialHistory) ? "Unreported" :
        format(value)+(total ? " ("+percent(value/total)+")" : "");
      by("mix"+id+"Bar").style.flexGrow = String(value);
      by("mix"+id+"Count").textContent = description;
      if (key !== "unclassified" || value) labels.push((key==="unclassified" && inputRemainder ? inputLabel : label)+" "+description);
    }
    by("mixUnknownLegend").hidden = !mix?.unclassified;
    const notes = [];
    if (mix?.unclassified) notes.push(inputRemainder ? "Input is recorded without a full cache breakdown." :
      "Unclassified tokens lack a complete provider breakdown.");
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
      const measured = group.measuredCalls || group.importedSources?.measured;
      const estimated = group.estimatedCalls || group.importedSources?.estimated;
      if (detailed) {
        if (measured) parts.push(charge(group.currency,group.measured)+" reported");
        if (estimated) parts.push(charge(group.currency,group.estimated)+" estimated");
      } else {
        const source = estimated ? (measured ? " incl. estimates" : " estimated") : " reported";
        parts.push(charge(group.currency,group.total)+source);
      }
    }
    if (row?.unknownCalls) parts.push(format(row.unknownCalls)+(row.unknownCalls===1 ? " unpriced call" : " unpriced calls"));
    if (row?.partialHistory) parts.push("Earlier cost unknown");
    if (parts.length) return parts.join(" · ");
    return row?.calls || row?.importedTotals ? "Cost unknown" : "No charges recorded";
  }
  function spendingSummary() {
    const {budget,currencies=[]} = cost;
    const partial = cost.partialHistory || cost.unknownCalls || (!currencies.length && (cost.importedTotals || cost.calls));
    const amount = group => (group.estimatedCalls || group.importedSources?.estimated ? "~" : "")+charge(group.currency,group.total);
    // The engine compares only charges in the limit's currency. Show other
    // currencies separately without implying an exchange rate.
    const counted = budget ? currencies.filter(group=>group.currency===budget.currency) : currencies;
    const other = budget ? currencies.filter(group=>group.currency!==budget.currency).map(amount) : [];
    const spent = counted.map(amount).join(" + ") || (partial ? "Unknown" : budget ? charge(budget.currency,0) : "0");
    const limit = budget ? budget.currency+" "+budget.amount : "Unlimited";
    return {spent,limit,partial,other,counted:counted[0]};
  }
  const budgetButton = by("editConversationBudget");
  function renderComposerBudget(summary) {
    if (desktop) {
      budgetButton.removeAttribute("aria-description");
      budgetButton.classList?.remove("threshold-reached");
    }
    if (!summary) {
      budgetButton.textContent = "Cost — / —";
      return;
    }
    const {spent,limit,partial,other,counted} = summary;
    // Never round a nonzero cost to zero or obscure a tiny threshold or mixed currencies.
    const tiny = desktop && counted?.total>0 && counted.total<.001 &&
      (cost.budget ? cost.budget.amount>=.001 : cost.currencies.length===1);
    const amount = tiny ? (spent.startsWith("~") ? "Est. " : "")+"< "+charge(counted.currency,.001) : spent;
    // Keep currency codes for mixed or incomplete histories. The compact
    // desktop pair uses the same precision and exposes full details on focus.
    const usd = desktop && !partial && !other.length && (cost.budget?.currency ?? counted?.currency)==="USD" &&
      (cost.currencies?.length ?? 0)<=1;
    const pair = usd ? amount.replace("USD ","$")+" / "+limit.replace("USD ","$") :
      (tiny ? "" : "Cost ")+amount+" / "+limit;
    budgetButton.textContent = [pair,...other,...(partial && spent!=="Unknown" ? ["partial cost"] : [])].join(" · ");
    budgetButton.title = costText(cost,true)+". "+(cost.budget ? "Spending limit "+limit+"." : "No spending limit.")+
      (budgetButton.disabled ? " Choose a workspace to edit." : " Edit conversation spending limit.");
    const reached=desktop && cost.budget && counted?.total>=cost.budget.amount;
    if (desktop && other.length && !partial && cost.budget)
      budgetButton.textContent=amount+" / "+cost.budget.amount+" +"+other.length;
    if(reached) {
      budgetButton.textContent="Limit reached · "+budgetButton.textContent;
      budgetButton.title+=" Pauses before the next potentially paid call.";
      budgetButton.classList.add("threshold-reached");
    }
    if (tiny || usd || reached || desktop && other.length) budgetButton.setAttribute("aria-description",budgetButton.title);
  }
  function renderSpending(summary) {
    const label = by("insightCost"), details = by("usageCostDetails"), meter = by("usageSpendingMeter");
    const breakdown = costText(cost,true);
    label.textContent = breakdown;
    label.title = breakdown;
    const shareLabel = by("usageSpendingShare");
    const remaining=by("usageRemaining");
    remaining.hidden=shareLabel.hidden = details.hidden = by("usageSpendingTrack").hidden = true;
    if (!summary) return;
    const {spent,limit,partial,other,counted} = summary;
    if (!cost.budget) {
      label.textContent = breakdown+" · "+limit;
      return;
    }
    label.textContent = spent==="Unknown" ? spent+" of "+limit : spent+" / "+cost.budget.amount;
    const mixed = (counted?.estimatedCalls || counted?.importedSources?.estimated) &&
      (counted?.measuredCalls || counted?.importedSources?.measured);
    if (partial || mixed || other.length) {
      details.textContent = breakdown;
      details.hidden = false;
    }
    if (!counted && partial) return;
    const ratio = (counted?.total ?? 0) / cost.budget.amount;
    if (!partial && !other.length) {
      const balance=cost.budget.amount-(counted?.total ?? 0);
      remaining.textContent=balance===0 ? "Limit reached" : (spent.startsWith("~") ? "~" : "")+
        charge(cost.budget.currency,Math.abs(balance))+(balance>0 ? " left" : " over limit");
      remaining.hidden=false;
    }
    const share = ratio > 0 && ratio < .001 ? "<"+percent(.001) : percent(ratio);
    shareLabel.textContent = share;
    shareLabel.hidden = false;
    meter.value = Math.min(1,ratio);
    meter.dataset.reached = String(ratio >= 1);
    meter.setAttribute("aria-valuetext",spent+" of "+limit+" · "+share);
    by("usageSpendingTrack").hidden = false;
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
  function renderContext() {
    const label = by("usageContextLabel");
    const {estimatedTokens, inputLimit} = estimate || {};
    const known = Number.isFinite(estimatedTokens) && estimatedTokens >= 0;
    const capacity = Number.isFinite(inputLimit) && inputLimit > 0;
    const ratio = known && capacity ? estimatedTokens / inputLimit : undefined;
    const explanation = known ? format(estimatedTokens)+" estimated input tokens"+
      (capacity ? " of "+format(inputLimit)+" usable" : " · limit unknown") : "Input estimate unavailable";
    if (desktop) {
      const contextPercent = ratio === undefined ? "" : ratio > 0 && ratio < .01 ? "<1%" : "~"+ratio.toLocaleString(undefined,{style:"percent",maximumFractionDigits:0});
      const share = contextPercent && contextPercent+" of context";
      const overLimit = !!estimate?.overBudget || ratio > 1;
      let summary = "Unavailable";
      if (overLimit) summary = "Over context limit";
      else if (share) summary = share;
      else if (known) summary = "~"+format(estimatedTokens)+" tokens";
      if (overLimit && known && !capacity) label.textContent = "~"+format(estimatedTokens)+" tokens · over limit";
      else if (overLimit) label.textContent = summary;
      else if (share) label.textContent = contextPercent;
      else label.textContent = known ? summary : "Context —";
      by("composerContextGauge").hidden = !share || overLimit;
      by("composerContextFill").setAttribute("stroke-dasharray",Math.min(1,ratio ?? 0)*100+" 100");
      openButton.dataset.overBudget = String(overLimit);
      openButton.dataset.tokenCount=String(known && !share && !overLimit);
      openButton.setAttribute("aria-label","Next request · "+summary+". View conversation usage");
      openButton.removeAttribute("title");
      const files=known && estimate?.breakdown?.some(row=>row.attachmentId);
      openButton.dataset.includesFiles=String(!!files);
      openButton.setAttribute("aria-description",[share,explanation,files && "Includes attached files"].filter(Boolean).join(" · "));
      const meter = by("usageContextMeter"), shareLabel = by("usageContextShare");
      shareLabel.textContent = [contextPercent, overLimit && "Over context limit"].filter(Boolean).join(" · ");
      shareLabel.hidden = !shareLabel.textContent;
      by("nextRequestOverview").dataset.overBudget = String(overLimit);
      by("usageContextTrack").hidden = ratio === undefined;
      meter.value = Math.min(1,ratio ?? 0);
      meter.setAttribute("aria-valuetext",[shareLabel.textContent,explanation].filter(Boolean).join(". "));
      return explanation;
    }
    const meter = by("usageContextMeter");
    meter.hidden = ratio === undefined;
    label.title = explanation;
    label.textContent = explanation;
    if (!meter.hidden) {
      meter.value = Math.min(1,ratio);
      meter.setAttribute("aria-valuetext",explanation);
      meter.title = explanation;
    }
    return explanation;
  }
  function render() {
    const spending = cost && spendingSummary();
    renderComposerBudget(spending);
    const total = cost?.tokens?.totalTokens;
    const callCount=cost?.importedTotals || cost?.partialHistory ? calls(cost.calls)+" recorded" : calls(cost?.calls ?? 0);
    // VS Code also displays totals in its always-visible usage strip.
    if (by("usageTokens")) {
      by("usageTokens").textContent = total == null ? (cost?.calls || cost?.partialHistory || cost?.importedTotals ? "Tokens unreported" : "0 tokens") :
        format(total)+(cost.partialHistory || cost.tokenCoverage?.totalTokens < cost.calls ? " known tokens" : " tokens");
      by("usageTokens").title = "Total tokens: "+tokenCount("totalTokens");
      by("usageCost").textContent = costText(cost,false);
      by("usageCost").title = costText(cost,true);
      by("usageCalls").textContent = callCount;
    }
    const coverage = cost?.tokenCoverage?.cachedInputTokens || 0, sample = cost?.cacheSample;
    const knownHits = coverage>0 && Number.isFinite(cost.cacheHitCalls);
    const stripHits = by("usageHits");
    stripHits.textContent = knownHits ? format(cost.cacheHitCalls)+"/"+format(coverage)+" cache hits" : "Cache hits unavailable";
    const callHelp = knownHits ? format(coverage)+" of "+calls(cost.calls)+" reported cache reads. "+format(cost.cacheHitCalls)+" reused cached input." :
      "Cache-read counts are unavailable for individual calls.";
    const tokenHelp = sample?.input>0 ? "Across "+calls(sample.calls)+" reporting both counts, "+format(sample.hits)+" of "+format(sample.input)+
      " input tokens were cached ("+percent(sample.hits/sample.input)+")." : "A token rate requires both input and cache-read counts, with at least one input token.";
    const cacheHelp = !cost?.calls && !cost?.importedTotals && !cost?.partialHistory ? "No provider calls recorded." : callHelp+" "+tokenHelp;
    stripHits.setAttribute("aria-description",cacheHelp);
    renderMix();
    const contextExplanation = renderContext();
    if (!dialog.open) return;
    by("insightCalls").textContent = callCount;
    if (desktop) renderSpending(spending);
    else by("insightCost").textContent = costText(cost,true);
    by("insightInput").textContent = tokenCount("inputTokens");
    by("insightOutput").textContent = tokenCount("outputTokens");
    by("insightTotal").textContent = tokenCount("totalTokens");
    by("insightCache").textContent = tokenCount("cachedInputTokens") + " / " + tokenCount("cacheWriteTokens");
    by("insightHits").textContent = sample?.input > 0
      ? percent(sample.hits/sample.input)+" · "+sample.calls+"/"+cost.calls+" calls"
      : "Unavailable";
    by("insightHitsHelp").textContent = cacheHelp;
    const context=by("insightContext");
    context.textContent = desktop && Number.isFinite(estimate?.estimatedTokens) && estimate.estimatedTokens>=0 &&
      Number.isFinite(estimate.inputLimit) && estimate.inputLimit>0 ?
      "~"+format(estimate.estimatedTokens)+" / "+format(estimate.inputLimit)+" tokens" : contextExplanation;
    context.title=contextExplanation;
    by("insightWindow").textContent = estimate?.contextWindow != null ? format(estimate.contextWindow)+" tokens"+(estimate.model ? " · "+estimate.model : "") : "Unspecified";
    by("insightWindow").title = estimate?.model || "";
    by("insightThreshold").textContent = estimate?.compactAt != null ? format(estimate.compactAt)+" estimated input tokens" : "Unavailable";
    const sources = by("draftTokenSources");
    sources.replaceChildren();
    const breakdown=estimate?.breakdown ?? [];
    const editable=row=>row.attachmentId || row.label==="Draft message";
    const largest=sources.dataset.highlight ? breakdown.reduce((best,row,index)=>
      editable(row) && (best<0 || row.tokens>breakdown[best].tokens) ? index : best,-1) : -1;
    for (const {label,tokens,attachmentId} of breakdown) {
      const row = document.createElement("li");
      if (sources.childElementCount===largest) row.dataset.largest="true";
      const caption = label + " · " + format(tokens) + " tokens";
      if (desktop && attachmentId) {
        const preview=document.createElement("button");
        preview.type="button";
        preview.textContent=caption;
        preview.title="Preview this attachment";
        preview.setAttribute("aria-haspopup","dialog");
        preview.onclick=()=>{
          const chip=[...by("attachment").children].find(item=>item.dataset.id===attachmentId);
          if (!chip || chip.dataset.kind==="missing") return;
          const back=by("backToUsage"), attachment=by("attachmentsDialog");
          const body=dialog.querySelector(".insights-body"), top=body.scrollTop;
          const expanded=Array.from(body.querySelectorAll("details[open]"));
          const sourceIndex=Array.from(sources.querySelectorAll("button")).indexOf(preview);
          dialog.close();
          back.hidden=false;
          back.onclick=()=>{
            attachment.close();
            dialog.showModal();
            for (const section of expanded) section.open=true;
            render();
            body.scrollTop=top;
            sources.querySelectorAll("button")[sourceIndex]?.focus({preventScroll:true});
          };
          attachment.addEventListener("close",()=>{back.hidden=true;back.onclick=null;},{once:true});
          chip.querySelector(".attachment-open").click();
        };
        row.append(preview);
      } else row.textContent = caption;
      sources.append(row);
    }
    if (desktop) {
      let advice=by("draftReduction");
      if (!advice) {
        advice=document.createElement("div");
        advice.id="draftReduction";
        sources.before(advice);
      }
      const excess=estimate?.estimatedTokens-estimate?.inputLimit;
      advice.hidden=!estimate?.overBudget || !Number.isFinite(estimate.inputLimit) || !(excess>0);
      if (!advice.hidden) {
        const sum=predicate=>breakdown.reduce((total,row)=>total+(predicate(row) ? row.tokens : 0),0);
        const files=sum(row=>row.attachmentId), text=sum(row=>row.label==="Draft message"), other=sum(row=>!editable(row));
        const fit=document.createElement("button");
        fit.type="button";
        fit.textContent=by("draftFindFit").textContent;
        fit.onclick=()=>{ dialog.close(); by("draftFindFit").click(); };
        const fixedGap=other-estimate.inputLimit;
        if (fixedGap>0) {
          const message=document.createElement("strong");
          message.textContent="Even an empty draft would be ≈ "+format(fixedGap)+" tokens over. ";
          advice.replaceChildren(message,fit,document.createElement("br"),
            "Overhead and history ≈ "+format(other)+" · usable "+format(estimate.inputLimit)+
            ". Removing all files still leaves ≈ "+format(excess-files)+" tokens over with this message.");
        } else advice.replaceChildren("Estimated gap · "+format(excess)+" tokens. Editable draft ≈ "+format(text)+
          " · files ≈ "+format(files)+" · overhead and history ≈ "+format(other)+". "+
          (files>=excess ? "Trimming files could close the gap. " : files ?
            "Removing all files still leaves ≈ "+format(excess-files)+" tokens over. " : "Shorten the prompt or choose a larger model. "),fit);
      }
    }
    by("insightCompact").textContent = compact ? format(compact.beforeTokens)+" → "+format(compact.afterTokens)+" estimated history tokens" : "None recorded";
    modelRows();
  }
  const openButton = by("openInsights");
  function openUsage(editBudget,highlight=false) {
    if (highlight) by("draftTokenSources").dataset.highlight="true";
    else delete by("draftTokenSources").dataset.highlight;
    dialog.showModal(); requests.open(editBudget); render(); estimateDraft();
  }
  openButton.onclick = () => openUsage(false);
  if (desktop) by("draftLargest").onclick=()=>{
    openUsage(false,true);
    const list=by("draftTokenSources");
    by("usageTokenDetails").open=true;
    list.closest("details").open=true;
    const target=list.querySelector("[data-largest]") || list;
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"center"});
  };
  budgetButton.onclick = () => openUsage(true);
  openButton.disabled = false;
  by("closeInsights").onclick = () => dialog.close();
  const scope=desktop && by("detailScope");
  const valid=value=>["compact","default","detailed"].includes(value);
  let scopedKey, shared="compact";
  const override=()=>{
    const value=scopedKey && drafts.read(scopedKey);
    return valid(value) ? value : undefined;
  };
  function reflectDetail() {
    if (!scope || !detail.options) return;
    const value=override(), badge=by("detailBadge"), clear=by("clearChatDetail");
    const label=v=>Array.from(detail.options).find(o=>o.value===v)?.textContent;
    clear.hidden=badge.hidden=!value;
    badge.textContent=value ? label(value) : "";
    clear.textContent="Use default · "+label(shared);
    // Keep the scope in the accessible name. A separate focus tooltip on
    // this menu trigger would consume Escape before it could close the menu.
    const options=by("writingTools");
    options.title=value ? "This chat · "+label(value)+" · Default · "+label(shared) : "Options";
    options.setAttribute("aria-label",value ? "Options · "+options.title : "Options");
  }
  if (scope) by("clearChatDetail").onclick=()=>{
    if (!scopedKey) return;
    drafts.save(scopedKey,"");
    scope.value="all";detail.value=shared;
    reflectDetail();estimateDraft();
  };
  function selectDetail(key,from) {
    if (!scope) return;
    scopedKey=key && key+".responseDetail";
    if (from && scopedKey && from!==key) {
      const previous=drafts.read(from+".responseDetail");
      if (valid(previous) && !drafts.read(scopedKey)) drafts.save(scopedKey,previous);
      drafts.save(from+".responseDetail","");
    }
    const value=override();
    scope.disabled=!key;
    scope.value=value ? "chat" : "all";
    detail.value=value ?? shared;
    reflectDetail();
  }
  if (scope) scope.onchange=()=>{
    if (!scopedKey) return;
    if (scope.value==="chat") {
      const value=override();
      if (value) detail.value=value;
      else drafts.save(scopedKey,detail.value);
    } else detail.value=shared;
    reflectDetail();
    estimateDraft();
  };
  detail.onchange=()=>{
    if (scope && scope.value==="chat" && scopedKey) {
      drafts.save(scopedKey,detail.value);reflectDetail();estimateDraft();
    }
    else post("setResponseDetail",{value:detail.value});
  };
  return {
    selectDetail,
    // The selector can be editing the shared default while a chat override
    // still governs both the request and its presentation.
    replyDetail:()=>override() ?? shared,
    detailOverride() {
      const detailOverride=override();
      return detailOverride ? {detailOverride} : {};
    },
    estimate(value) { estimate=value; render(); },
    receive(message) {
      gitReview(message);
      const snapshot=requests.receive(message);
      if (snapshot) { cost=snapshot; render(); }
      if (message.type === "clear") {
        cost=compact=estimate=undefined;
        budgetButton.disabled=true;
        budgetButton.title="Edit conversation spending limit";
      }
      if (message.type === "cost") cost=message.cost;
      if (message.type === "workflowState") compact=message.state?.compaction;
      if (message.type === "ready" || message.type === "responseDetail" ||
          (message.type === "resumed" && valid(message.responseDetail))) {
        shared=message.responseDetail ?? message.value ?? "compact";
        if (!scope || scope.value!=="chat") detail.value=shared;
        reflectDetail();
        if (message.type === "responseDetail") estimateDraft();
      }
      if (message.type === "ready") budgetButton.disabled=!message.canEditConversationBudget;
      if (["clear","cost","workflowState"].includes(message.type)) render();
    },
  };
}

function gitReviewControls(by,post,appendFinding,desktop) {
  const dialog=by("gitReviewDialog"),scope=by("gitReviewScope"),ref=by("gitReviewRef"),run=by("runGitReview");
  const results=by("gitReviewResults"),status=by("gitReviewStatus");
  const panel=by("gitReviewCoverage"),files=by("gitReviewFiles"),summary=by("gitReviewSummary");
  const all=by("gitReviewSelectAll"),clear=by("gitReviewClear"),refresh=by("gitReviewRefresh");
  const updates=by("gitReviewUpdates");
  const pathFilter=by("gitReviewPath"),stage=by("gitReviewStage"),filter=by("gitReviewFilter"),reset=by("gitReviewResetFilters");
  const next=by("gitReviewNextBatch"),remaining=by("gitReviewRemaining"),batch=by("gitReviewBatch"),back=by("backToGitReview");
  const visibleOnly=by("gitReviewVisible"),confirmPanel=by("gitReviewConfirmPanel");
  const revisions=by("gitReviewRevisions"),history=by("gitReviewHistory");
  const batches=[], omissions=new Map();
  const restore=by("gitReviewRestore"), broaden=by("gitReviewExpandPanel"), deferred=by("gitReviewDeferred");
  const subset=by("gitReviewSubset"), replaceSelection=by("gitReviewUseVisible");
  const confirmVisible=by("gitReviewConfirmVisible"), runVisible=by("gitReviewRunVisible");
  let subsetTicket=0,subsetIds,confirmedVisible,runningFiles,gapRequest;
  const clearHidden=document.createElement("button");
  clearHidden.hidden=true;
  clearHidden.type="button";
  clearHidden.id="gitReviewClearHidden";
  clearHidden.textContent="Clear filters";
  clearHidden.onclick=()=>{resetFilters();applyFilters();pathFilter.focus();};
  function dismissSubset() {
    subsetIds=confirmedVisible=undefined;
    if (desktop) run.hidden=false;
    runVisible.hidden=true;
    confirmVisible.hidden=true;
    subset.hidden=true;
    replaceSelection.disabled=true;
  }
  function patchCount(files) {
    const paths=new Set(files.map(item=>item.path)).size;
    return (paths<files.length ? files.length+" patches in " : "")+paths+(paths===1 ? " file" : " files");
  }
  function showReviewFilters(open) {
    if (!desktop) return;
    by("gitReviewFilters").hidden=!open;
    by("gitReviewFiltersToggle").setAttribute("aria-expanded",String(open));
  }
  if (desktop) {
    showReviewFilters(false);
    by("gitReviewFiltersToggle").onclick=()=>showReviewFilters(by("gitReviewFilters").hidden);
    visibleOnly.textContent="Preview visible";
    runVisible.onclick=()=>{
      if (runVisible.hidden || !subsetIds || run.disabled) return;
      run.click();
      // The confirmation rechecks this estimate against the original checklist.
      by("gitReviewConfirm").hidden=true;
      const area=by("gitReviewConfirmText"), lead=document.createElement("strong"), kept=document.createElement("div");
      lead.className="git-outgoing";
      lead.textContent="Estimating outgoing visible patches…";
      kept.textContent="Preserved checklist";
      area.prepend(lead,kept);
    };
    by("gitReviewDismiss").onclick=()=>{dismissSubset();visibleOnly.focus();};
    replaceSelection.onclick=()=>{
      if (!subsetIds || replaceSelection.disabled) return;
      rememberPlan();
      preview(subsetIds);
    };
  }
  let prior,priorityId,priorityView;
  if (desktop) filter.querySelector('option[value="excluded"]').textContent="Unavailable";
  let requestedLocation, savedReviewScope;
  const patchSearches=new Map();
  if (desktop) dialog.addEventListener("close",()=>{savedReviewScope=undefined;patchSearches.clear();});
  // A saved scope is a list of patch identities, not an instruction to select paths again.
  function restoreIds(plan) {
    const safe=rows.filter(row=>plan.ids.includes(row.id) && !row.needsDecision &&
      (!plan.stamps || plan.stamps.get(row.id)===row.stamp));
    const ids=safe.map(row=>row.id);
    for (const [id,choice] of plan.choices) if (ids.includes(id)) omissions.set(id,choice);
    // Revalidate against disk even if the user has not refreshed since saving the scope.
    refreshTicket=ticket+1;
    preview(ids);
  }
  function displayPatchChanges(row) {
    const dialog=by("gitChangedPatch"), content=by("gitChangedText");
    by("gitChangedTitle").textContent="Changes since selection · "+row.fullPath;
    const before=row.before || [], after=row.recent || [], stamp=row.stamp;
    content.textContent="Loading changed hunks…";
    dialog.showModal();
    // Request code only after an explicit inspection. The ordinary estimate
    // contains line numbers and opaque patch identities, never file contents.
    gapRequest={ticket:--subsetTicket,receive:result=>{
      if (!dialog.open) return;
      const item=result.files?.find(file=>file.id===row.id && file.stamp===stamp);
      if (!item) {content.textContent="Patch changed again. Refresh the review.";return;}
      const lines=[], shown=new Map(item.parts?.map(part=>[part.key,part.text]));
      const prior=new Map(before.map(part=>[part.start,part]));
      for (const part of after) {
        const match=prior.get(part.start);
        prior.delete(part.start);
        if (match?.key===part.key) continue;
        lines.push((match?"Changed":"New")+" hunk · line "+part.start,shown.get(part.key)||"","");
      }
      for (const part of prior.values()) lines.push("Removed hunk · line "+part.start,"");
      content.textContent=lines.join("\n") || "The revision changed outside these excerpts. Open the patch to inspect it.";
    }};
    post("gitReviewPreview",{...request(),ticket:gapRequest.ticket,estimateOnly:true,selection:[row.id],expandFile:row.id});
  }
  function reviewButton(parent,label,click) {
    const button=document.createElement("button");
    button.type="button";
    button.textContent=label;
    button.onclick=click;
    parent.append(button);
    return button;
  }
  let ledgerJump;
  function showLedger() {
    const ledger=by("gitReviewLedger"), list=by("gitReviewLedgerRows");
    const available=lastPreview?.files;
    by("gitRepeatCount").hidden=by("gitReviewDecisions").hidden=true;
    if (!available || available.length!==rows.length) {ledger.hidden=true;return;}
    const waiting=rows.filter(row=>row.needsDecision);
    const decisions=by("gitReviewDecisions");
    decisions.replaceChildren();
    decisions.hidden=!waiting.length;
    if (waiting.length) {
      const summary=document.createElement("summary");
      summary.textContent=waiting.length+" awaiting a decision";
      decisions.append(summary);
      for (const row of waiting) {
        const line=document.createElement("div");
        reviewButton(line,row.scope+" · "+row.fullPath,()=>{
          if(row.label.hidden){resetFilters();applyFilters();}
          row.input.focus();
          row.input.scrollIntoView({block:"center"});
        });
        reviewButton(line,"Compare changes",()=>displayPatchChanges(row));
        reviewButton(line,"Keep unchecked",()=>{row.needsDecision=false;preview(selected());});
        decisions.append(line);
      }
    }
    ledger.hidden=!available.some(item=>item.progress);
    if (ledger.hidden) return;
    const outside=rows.filter(r=>r.label.hidden).length;
    const allPaths=by("gitCoverageAll"),filter=by("gitCoverageState");
    allPaths.parentElement.hidden=!outside;
    by("gitOutsideCount").textContent="All paths · "+outside+" outside filters";
    const choices=[],visible=[];
    let repeats=0;
    list.replaceChildren();
    for (const [index,item] of available.entries()) {
      const row=rows[index], progress=item.progress;
      const verified=progress && !progress.unverified && !progress.changed;
      const done=new Set(verified?progress.reviewed:[]), skipped=new Set(omissions.get(item.id)?.excluded);
      repeats+=(item.includedParts||[]).filter(i=>done.has(i)).length;
      const total=progress?.total ?? item.available;
      const complete=total && done.size===total;
      if (item.selected && !complete) {
        choices.push(item.id);
        if (!row.label.hidden) visible.push(item.id);
      }
      const state=complete?"complete":progress?.unverified?"unverified":!item.selected?"unchecked":"pending";
      if (row.label.hidden && !allPaths.checked || filter.value && filter.value!==state) continue;
      const entry=document.createElement("li");
      entry.append(item.scope+" "+item.path+" · ");
      if (progress?.changed) entry.append("changed since review · ");
      if (progress?.unverified) entry.append(progress.reviewed.length+" previously reviewed · current patch unverified · ");
      if (!item.selected && !complete) entry.append(row.needsDecision?"awaiting decision":"unchecked");
      else if (complete) entry.append(done.size+" reviewed · complete");
      else if (!total) entry.append(item.reason||"pending");
      else for(let i=0;i<total;i++) {
        if(i) entry.append(", ");
        if(done.has(i) || skipped.has(i)) entry.append((i+1)+(done.has(i)?" reviewed":" skipped"));
        else {
          const jump=reviewButton(entry,(i+1)+" pending",()=>{
            ledgerJump={id:item.id,i};
            expandFile=item.id;
            preview(selected());
          });
          jump.dataset.hunkLink=item.id+"-"+i;
        }
      }
      list.append(entry);
    }
    if(!list.children.length)list.textContent="No patches in this group.";
    const previewRemaining=ids=>{rememberPlan();remaining.checked=true;batch.hidden=false;preview(ids);};
    for (const [name,ids,label] of [["gitContinueCoverage",choices,"All remaining"],["gitCoverageVisible",visible,"Visible remaining"]]) {
      const button=by(name);
      button.textContent=label+" · "+ids.length+" "+(ids.length===1?"patch":"patches");
      button.disabled=!ids.length;
      button.hidden=!outside && ids===visible;
      button.onclick=()=>previewRemaining(ids);
    }
    const repeat=by("gitRepeatCount");
    repeat.hidden=!repeats;
    repeat.textContent="Omit "+repeats+" already reviewed "+(repeats===1?"hunk":"hunks");
    repeat.onclick=()=>previewRemaining(choices);
    if(ledgerJump) {
      const {id,i}=ledgerJump;
      ledgerJump=undefined;
      const row=rows.find(item=>item.id===id);
      if(row?.label.hidden){resetFilters();applyFilters();}
      const box=row?.parts.querySelector('input[data-index="'+i+'"]');
      if(box) {
        const back=reviewButton(row.parts,"Back to progress",()=>{
          ledger.open=true;
          list.querySelector('[data-hunk-link="'+id+"-"+i+'"]')?.focus();
        });
        row.parts.prepend(back);
        box.focus();
        box.scrollIntoView({block:"center"});
      }
    }
  }
  by("gitCoverageAll").onchange=by("gitCoverageState").onchange=showLedger;
  function restoreReviewScope() {
    if (!savedReviewScope) return;
    const previous=savedReviewScope;
    savedReviewScope=undefined;
    omissions.clear();
    restoreIds(previous);
  }
  let expandFile, lastPreview, hiddenCount=0;
  const saved=new Map();
  let ticket=0,conversationKey,timer,rows=[],editing=false;
  let loaded=false,refreshTicket,draftKey,restored,returnLink,returnScroll;
  const request=()=>({ticket,conversationKey,target:scope.value,ref:scope.value==="uncommitted"?undefined:ref.value.trim(),
    model:by("models").value,profile:by("presets").value});
  function resetFilters() {
    pathFilter.value=stage.value=filter.value="";
  }
  // Session-local only. Retain the checklist, never patches or model output.
  function switchChat(m) {
    if (m.draftKey===draftKey) return;
    if (m.adoptFrom && draftKey===m.adoptFrom) {draftKey=m.draftKey;return;}
    if (loaded && draftKey && !draftKey.endsWith(".new")) {
      saved.set(draftKey,{target:scope.value,revision:ref.value,path:pathFilter.value,stage:stage.value,filter:filter.value,
        ids:selected(),stamps:new Map(rows.map(row=>[row.id,row.stamp])),omissions:[...omissions]});
      if (saved.size>12) saved.delete(saved.keys().next().value);
    }
    draftKey=m.draftKey;
    ticket++;
    if (dialog.open) dialog.close();
    if (back) back.hidden=true;
    returnLink=restored=undefined;
    clearComparison();
    revisions.replaceChildren();
    revisions.hidden=true;
    rows=[];
    loaded=false;
    files.replaceChildren();
    results.replaceChildren();
    panel.hidden=batch.hidden=true;
    remaining.checked=false;
    scope.value="uncommitted";
    ref.value="";
    by("gitReviewRefLabel").hidden=true;
    resetFilters();
  }
  function clearComparison() {
    prior=priorityId=priorityView=savedReviewScope=ledgerJump=undefined;
    by("gitCoverageAll").checked=false;
    by("gitCoverageState").value="";
    by("gitReviewLedger").hidden=by("gitReviewDecisions").hidden=by("gitRepeatCount").hidden=true;
    patchSearches.clear();
    restore.hidden=broaden.hidden=true;
    batches.length=0;
    omissions.clear();
    expandFile=undefined;
    history.hidden=true;
    history.replaceChildren();
    visibleOnly.hidden=confirmPanel.hidden=true;
  }
  function coverageOf(row) {
    return row.input.disabled ? "excluded" : !row.input.checked ? "unchecked" :
      row.partial ? "partial" : row.hunks ? "included" : desktop ? "deferred" : "excluded";
  }
  let beforeExclusion;
  function rememberIncluded() {
    if (desktop && lastPreview && !beforeExclusion)
      beforeExclusion=new Set(rows.filter(row=>row.input.checked && row.hunks).map(row=>row.id));
  }
  function reviewLocation() {
    if (!desktop) return;
    const source=pathFilter.value.trim().replace(/(:\d+:\d+)\s*[-–]\s*(\d+:\d+)$/,"$1-$2");
    const diagnostic=/^(.+?:[1-9]\d*(?::[1-9]\d*)?):?\s+(?:warning|error|fatal error|note|info)\b.*/i.exec(source);
    const raw=diagnostic?.[1]||source;
    const span=/^(.+):([1-9]\d*):([1-9]\d*)[-–]([1-9]\d*):([1-9]\d*)$/.exec(raw);
    if (span) {
      const first=Number(span[2]),last=Number(span[4]);
      if (!span.slice(2).every(value=>Number.isSafeInteger(Number(value))) || last<first ||
          first===last && Number(span[3])>Number(span[5])) return;
      return {path:span[1],label:first+"–"+last,column:span[3],endColumn:span[5],spans:[{first,last}]};
    }
    const hit=/^(.+?)(?:#L|:)([1-9]\d*(?:[-–]L?[1-9]\d*)?(?:,\s*(?:L)?[1-9]\d*(?:[-–]L?[1-9]\d*)?)*)(?::([1-9]\d*))?$/i.exec(raw);
    if (!hit) return;
    const spans=[];
    const parts=hit[2].split(",").map(token=>token.trim().replace(/L/gi,"").split(/[-–]/).map(Number));
    if (parts.length>32) return;
    for (const [first,last=first] of parts.sort((a,b)=>a[0]-b[0])) {
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last<first) return;
      const prior=spans.at(-1);
      if (prior && prior.last>=first) prior.last=Math.max(prior.last,last);
      else spans.push({first,last});
    }
    return {path:hit[1],label:hit[2],column:hit[3],spans,diagnostic:diagnostic && raw};
  }
  function includedCount(included) {
    const partial=included.filter(row=>row.partial).length;
    return partial ? included.length+" included · "+(included.length-partial)+" full · "+partial+" partial" :
      patchCount(included.map(row=>({path:row.fullPath})))+" included";
  }
  function applyFilters() {
    dismissSubset();
    broaden.hidden=true;
    if (desktop && requestedLocation && requestedLocation.value!==pathFilter.value) invalidateLocation();
    const target=reviewLocation();
    const query=(target?.path || pathFilter.value.trim()).replaceAll("\\","/").replace(/^(?:\.\/)+/,"").toLowerCase();
    const active=!!(query || stage.value || filter.value);
    let visible=0,hiddenSelected=0,canSelect=false,canClear=false,previous;
    for (const row of rows) {
      const {input,label}=row;
      const coverage=coverageOf(row);
      row.heading?.remove();
      label.hidden=!row.fullPath.toLowerCase().includes(query) || !!stage.value && stage.value!==row.scope ||
        (filter.value==="deferred" ? !input.checked || !!row.hunks : filter.value==="selected" ? !input.checked :
          !!filter.value && filter.value!==coverage);
      if (label.hidden) { if (input.checked) hiddenSelected++; continue; }
      visible++;
      if (desktop) {
        if (row.delay) row.delay.hidden=coverage!=="deferred";
        // Keep directory headers aligned with the first visible file after filtering.
        delete label.dataset.directory;
        delete label.dataset.grouped;
        if (row.directory && row.directory===previous?.directory) {
          if (previous.label.dataset.grouped===undefined) previous.label.dataset.directory=row.directory;
          previous.label.dataset.grouped=label.dataset.grouped="";
        }
        previous=row;
      }
      if (!input.disabled && !input.checked) canSelect=true;
      if (input.checked) canClear=true;
    }
    all.textContent=active ? "Select visible" : "Select all";
    clear.textContent=active ? "Clear visible" : "Clear";
    all.disabled=!canSelect;
    clear.disabled=!canClear;
    reset.hidden=!active;
    if (desktop) {
      const count=[stage.value,filter.value].filter(Boolean).length;
      by("gitReviewFiltersToggle").textContent=count ? "Filters ("+count+")" : "Filters";
      // Recompute group headings after filtering. Never suppress stage labels
      // for a directory containing a mix of staged and unstaged results.
      // Filtering controls visibility, never the scope of the batch. Include
      // hidden patches in the directory totals, even with one visible match.
      const directories=new Map();
      for (const row of rows) {
        if (!directories.has(row.directory)) directories.set(row.directory,[]);
        directories.get(row.directory).push(row);
      }
      const shown=rows.filter(row=>!row.label.hidden);
      for (let first=0;first<shown.length;) {
        const head=shown[first];
        let last=first+1;
        while (last<shown.length && shown[last].directory===head.directory) last++;
        const group=shown.slice(first,last);
        const common=(group.length>1 || !head.directory) && group.every(row=>row.scope===head.scope);
        for (const row of group) {
          row.kind.hidden=common;
          if (common) row.label.dataset.shared="";
          else delete row.label.dataset.shared;
          delete row.label.dataset.groupLabel;
        }
        const directory=directories.get(head.directory);
        if (directory.length>1 || !head.directory) {
          const totals={included:0,partial:0,deferred:0};
          for (const row of directory) {
            const state=coverageOf(row);
            if (state in totals) totals[state]++;
          }
          const checked=totals.included+totals.partial+totals.deferred;
          const hidden=directory.filter(row=>row.label.hidden);
          const hiddenChecked=hidden.filter(row=>row.input.checked).length;
          // A folder may recur in a later stage group. Totals include those
          // direct entries and filtered rows, never descendants.
          const split=directory.length>group.length;
          const summary=[hiddenChecked && hiddenChecked+" selected outside filter",
            checked+" of "+directory.length+" selected"+(split ? " in folder" : ""),
            totals.included!==checked && totals.included+" ready",
            totals.partial && totals.partial+" partial"].filter(Boolean).join(" · ");
          // A separate heading can stick to the list without turning a click
          // on folder totals into a click on the first patch's checkbox.
          const heading=head.heading??=document.createElement("div");
          heading.className="git-directory";
          const name=document.createElement("strong"), counts=document.createElement("span");
          name.textContent=[head.directory || "Repository root",common && head.kind.textContent,
            split && group.length+" shown"].filter(Boolean).join(" · ");
          counts.textContent=summary;
          if (totals.deferred) {
            const deferred=document.createElement("b");
            deferred.className="git-deferred";
            deferred.textContent=totals.deferred+" deferred";
            counts.append(" · ",deferred);
          }
          const label=name.textContent+" · "+summary+(totals.deferred ? " · "+totals.deferred+" deferred" : "");
          heading.title=label;
          heading.replaceChildren(name,counts);
          if (common && directory.some(row=>row.scope!==head.scope)) {
            const peer=rows.find(row=>row.directory===head.directory && row.scope!==head.scope);
            name.append(" · "+group.filter(row=>row.input.checked).length+" selected here");
            reviewButton(heading,"Show "+peer.scope,()=>{
              stage.value=filter.value="";
              applyFilters();
              const sibling=rows.find(row=>row.directory===head.directory && row.scope===peer.scope && !row.label.hidden);
              if(sibling){sibling.input.focus();sibling.label.scrollIntoView({block:"center"});}
            });
          }
          head.label.before(heading);
          if (common) head.label.dataset.groupLabel=label;
          else {
            head.label.dataset.directory=label;
            head.label.dataset.grouped="";
          }
        }
        first=last;
      }
    }
    by("gitReviewMatchCount").textContent=active ? (desktop && !visible && query ? "No matches · Paths use literal text · " : "")+
      visible+" of "+rows.length+" visible · "+hiddenSelected+" selected hidden" : "";
    const box=by("gitReviewMatchCount");
    if (savedReviewScope) {
      for (const [title,action] of [["Restore previous selection",restoreReviewScope],["Keep this scope",()=>{
        savedReviewScope=undefined;
        applyFilters();
      }]]) {
        const button=document.createElement("button");
        button.type="button";
        button.className="side-small";
        button.textContent=title;
        button.onclick=action;
        box.append(" ",button);
      }
    }
    if (target) {
      const line=target.spans[0].first, last=target.spans.at(-1).last;
      if (target.diagnostic) box.append(" · Found "+target.diagnostic);
      for (const row of rows) if (!row.label.hidden && !row.input.disabled) {
        const inspect=document.createElement("button");
        inspect.type="button";
        inspect.className="side-small";
        inspect.textContent=row.scope+(last>line?" · lines "+target.label.replaceAll("-","–"):" · line "+line)+
          (target.column && last>line && target.endColumn?" · "+line+":"+target.column+" → "+last+":"+target.endColumn:
          target.column?" · column "+target.column+(target.endColumn?"–"+target.endColumn:""):"");
        inspect.title=row.fullPath;
        inspect.onclick=()=>{
          expandFile=row.id;
          requestedLocation={...target,id:row.id,line,last,value:pathFilter.value};
          preview(selected());
        };
        box.append(" ",inspect);
      }
    }
    for (const row of rows) row.parts.hidden=row.label.hidden || row.id!==expandFile || !row.parts.children.length;
    hiddenCount=hiddenSelected;
    showLedger();
    if (desktop) clearHidden.hidden=!hiddenSelected || editing || rows.some(r=>!r.label.hidden && r.input.checked && r.hunks);
    confirmPanel.hidden=true;
    visibleOnly.hidden=!hiddenSelected;
    visibleOnly.disabled=!canClear || !lastPreview;
    const included=desktop && lastPreview && rows.filter(row=>row.input.checked && row.hunks);
    const batchCount=included && patchCount(included.map(row=>({path:row.fullPath})));
    if (desktop) {
      const chosen=rows.filter(row=>row.input.checked);
      visibleOnly.textContent="Review visible "+chosen.filter(row=>!row.label.hidden).length;
      const scope=by("gitBatchScope");
      scope.replaceChildren();
      if (hiddenSelected && lastPreview) for (const hidden of [false,true]) {
        const group=chosen.filter(row=>row.label.hidden===hidden);
        const ready=group.filter(row=>row.hunks).length;
        const detail=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent=(hidden?"Hidden":"Visible")+" · "+group.length+" selected · "+ready+" included · "+(group.length-ready)+" deferred";
        detail.append(summary);
        for (const row of group) {
          const label=document.createElement("div");
          label.textContent=row.scope+" · "+row.fullPath+" · "+coverageOf(row);
          detail.append(label);
        }
        scope.append(detail);
      } else if (included?.some(row=>row.partial)) scope.textContent=includedCount(included);
    }
    if (!editing && desktop && lastPreview) {
      run.textContent="Review "+included.length+" ready "+(included.length===1 ? "patch" : "patches")+
        (hiddenSelected?" · "+included.filter(row=>row.label.hidden).length+" hidden":"");
      run.title="Review "+batchCount;
      if (!clearHidden.hidden) {
        run.before(clearHidden);
        run.textContent="Inspect "+hiddenSelected+" hidden";
        run.title="Show the selected changes and confirm separately before running";
      }
    } else if (!editing && !desktop) run.textContent=hiddenSelected ? "Review all selected ("+selected().length+")" : "Run review";
  }
  visibleOnly.onclick=()=>{
    const ids=rows.filter(row=>row.input.checked && !row.label.hidden).map(row=>row.id);
    if (!ids.length || !lastPreview) return;
    if (desktop) {
      // Keep the runnable plan and the user's checklist intact during the estimate.
      subsetIds=ids;
      subset.hidden=false;
      run.hidden=true;
      run.after(runVisible);
      confirmPanel.hidden=true;
      replaceSelection.disabled=true;
      by("gitReviewSubsetText").textContent="Estimating visible patches…";
      const hunkSelection=Object.fromEntries([...omissions].filter(([id])=>ids.includes(id)));
      post("gitReviewPreview",{...request(),ticket:--subsetTicket,estimateOnly:true,selection:ids,
        remaining:remaining.checked,hunkSelection,priorityId});
      return;
    }
    resetFilters();
    preview(ids);
  };
  function invalidateLocation() {
    requestedLocation=undefined;
    for (const row of rows) {
      for (const label of row.parts.querySelectorAll("[data-location]")) {
        delete label.dataset.location;
        label.querySelector("mark")?.remove();
      }
      row.parts.querySelectorAll(".git-location,.git-missing-endpoint").forEach(note=>note.remove());
      for (const code of row.parts.querySelectorAll("[data-requested]")) {
        delete code.dataset.requested;
        code.textContent=code.textContent;
      }
    }
  }
  if (desktop && typeof bindExactPositions==="function") bindExactPositions(pathFilter,by("gitReviewMatchCount"));
  pathFilter.oninput=()=>{
    const active=requestedLocation?.id;
    invalidateLocation();
    applyFilters();
    const target=reviewLocation();
    const row=active && rows.find(row=>row.id===active && !row.label.hidden);
    if (target && row) {
      requestedLocation={...target,id:row.id,line:target.spans[0].first,last:target.spans.at(-1).last,value:pathFilter.value};
      preview(selected(),240);
    }
  };
  stage.onchange=filter.onchange=applyFilters;
  deferred.onclick=()=>{
    resetFilters();
    filter.value="deferred";
    applyFilters();
    files.scrollTop=0;
    showReviewFilters(true);
    filter.focus();
    if (desktop) rows.find(row=>!row.label.hidden)?.label.scrollIntoView?.({block:"nearest"});
  };
  reset.onclick=()=>{resetFilters();applyFilters();pathFilter.focus();};
  function candidates(unchecked=false) {
    return rows.filter(row=>!row.input.disabled && !row.done && (unchecked ? !row.input.checked :
      row.input.checked && ["review limit","context or hunk limit"].includes(row.reason)));
  }
  function showNextBatch(preview) {
    const pending=candidates();
    const available=pending.length ? pending : candidates(true);
    // A partial preview is not a completed review. Do not offer the same
    // selection until the first batch has actually succeeded.
    next.hidden=!available.length || !!preview && (pending.length ?
      pending.every(row=>row.hunks) || !preview.coverage.hunks : !preview.selected);
    if (!desktop || next.hidden) return;
    const source=!pending.length ? "unchecked" : pending.some(row=>row.hunks) ? "remaining" : "deferred";
    next.textContent="Preview "+available.length+" "+source+(available.length===1 ? " patch" : " patches");
    next.title=next.textContent+". No review will start.";
    delete next.dataset.path;
    if (source==="deferred" && available.length===1) {
      const path=available[0].fullPath, leaf=Array.from(path.split(/[\\/]/).at(-1));
      const short=leaf.length>26 ? [...leaf.slice(0,13),"…",...leaf.slice(-12)] : leaf;
      next.textContent="Preview deferred · "+short.join("");
      next.title="Preview deferred patch · "+path+". No review will start.";
      next.dataset.path=path;
    }
  }
  function rememberPlan() {
    prior={ids:selected(),stamps:new Map(rows.map(row=>[row.id,row.stamp])),remaining:remaining.checked,batch:batch.hidden,priorityId,choices:[...omissions],
      path:pathFilter.value,stage:stage.value,filter:filter.value,parts:new Map(rows.map(row=>[row.id,row.hunks]))};
  }
  restore.onclick=()=>{
    if (!prior) return;
    const saved=prior;
    priorityId=saved.priorityId;
    prior=expandFile=undefined;
    remaining.checked=saved.remaining;
    batch.hidden=saved.batch;
    pathFilter.value=saved.path;
    stage.value=saved.stage;
    filter.value=saved.filter;
    omissions.clear();
    restoreIds(saved);
  };
  function prepare(unchecked) {
    const ids=candidates(unchecked).map(row=>row.id);
    if (!ids.length) return;
    rememberPlan();
    resetFilters();
    filter.value="selected";
    remaining.checked=true;
    batch.hidden=false;
    priorityId=expandFile=undefined;
    preview(ids);
  }
  next.onclick=()=>{
    if (candidates().length) return prepare(false);
    const count=candidates(true).length;
    by("gitReviewExpandText").textContent="No deferred files remain. Add "+count+" unchecked changes to a new preview?";
    broaden.hidden=false;
    by("gitReviewStay").focus();
  };
  by("gitReviewStay").onclick=()=>{broaden.hidden=true;next.focus();};
  by("gitReviewExpand").onclick=()=>{if (!broaden.hidden) prepare(true);};
  remaining.onchange=()=>preview(selected());
  function preview(selection,delay=0) {
    dismissSubset();
    const current=++ticket;
    const checkBatch=refreshTicket===current ? (Number(history.value) || batches[0]?.ticket) : undefined;
    clearTimeout(timer);
    history.value="";
    history.disabled=true;
    visibleOnly.disabled=true;
    confirmPanel.hidden=true;
    lastPreview=undefined;
    if (desktop) by("gitBatchScope").textContent="";
    restore.hidden=broaden.hidden=true;
    next.hidden=true;
    if (back) back.hidden=true;
    returnLink=undefined;
    run.disabled=true;
    editing=false;
    run.textContent="Run review";
    status.textContent="";
    updates.textContent=updates.title="";
    results.replaceChildren();
    if (!selection) {
      beforeExclusion=undefined;
      clearComparison();
      panel.hidden=true;
      files.replaceChildren();
      rows=[];
      loaded=false;
      restored=undefined;
      batch.hidden=true;
      remaining.checked=false;
      resetFilters();
    }
    if (scope.value!=="uncommitted" && !ref.value.trim()) {
      status.textContent="Enter a Git revision to preview changes.";
      if (dialog.open) post("gitReviewPreview",{...request(),listRevisions:true});
      return;
    }
    if (panel.hidden) status.textContent="Checking local changes…";
    else {
      summary.textContent="Updating coverage…";
      if (desktop) {
        for (const row of rows) {
          if (row.input.disabled) continue;
          row.state.textContent=row.input.checked ? "Selected · Estimating…" : "Not selected";
          row.state.className="";
          row.state.title="";
          if (row.delay) row.delay.textContent="";
          row.input.indeterminate=row.input.checked && omissions.has(row.id);
          if (!row.input.checked) row.parts.hidden=true;
        }
        applyFilters();
      }
      if (desktop) by("gitReviewUsed").hidden=by("gitReviewAllowance").hidden=true;
      by("gitReviewIncluded").textContent=by("gitReviewOther").textContent=deferred.textContent="";
      deferred.disabled=true;
    }
    const send=()=>{
      if (dialog.open && current===ticket) {
        const hunkSelection=Object.fromEntries([...omissions].filter(([id])=>selection?.includes(id)));
        post("gitReviewPreview",{...request(),selection,remaining:remaining.checked,hunkSelection,expandFile,inspectLine:requestedLocation && requestedLocation.id===expandFile ? requestedLocation.line : undefined,checkBatch,priorityId});
      }
    };
    if (delay) timer=setTimeout(send,delay);
    else send();
  }
  function selected() {
    return rows.filter(row=>row.input.checked).map(row=>row.id);
  }
  function reload() {
    refreshTicket=ticket+1;
    preview(loaded ? selected() : undefined);
  }
  function renderParts(row,item) {
    const {parts,toggle}=row;
    const open=expandFile===row.id && !!item.parts;
    toggle.hidden=!item.available && !(item.reason==="review limit" && item.available===undefined && !item.resetHunks);
    if (desktop) {
      const count=item.available ? (item.hunks<item.available ? item.hunks+" of " : "")+
        item.available+(item.available===1 ? " hunk" : " hunks") : "Hunks";
      const single=item.hunks===1 && item.available===1 && !item.reason;
      toggle.textContent=single ? "" : count;
      if (Number.isSafeInteger(item.additions) && Number.isSafeInteger(item.deletions)) {
        const stats=document.createElement("span");
        stats.className="git-included-lines";
        const plus=document.createElement("b"),minus=document.createElement("b");
        plus.textContent=item.additions ? "+"+item.additions : "";
        minus.textContent=item.deletions ? "−"+item.deletions : "";
        stats.append(plus,minus);
        toggle.prepend(stats);
      }
      toggle.title=(open ? "Hide hunks" : "Choose hunks")+" for "+item.path;
      const totals=item.additions===undefined ? "" : " · Included lines +"+item.additions+" −"+item.deletions;
      toggle.setAttribute("aria-label",count+" · "+toggle.title+totals);
    } else toggle.textContent=open ? "Hide hunks" : "Choose hunks";
    toggle.setAttribute("aria-expanded",String(open));
    parts.hidden=!open;
    if (!open) {parts.remove?.();parts.replaceChildren();return;}
    row.label.after(parts);
    const excluded=omissions.get(item.id)?.excluded ?? [];
    const selectedParts=new Set(item.includedParts);
    const line=requestedLocation?.id===item.id && requestedLocation.value===pathFilter.value ? requestedLocation.line : undefined;
    const last=line ? requestedLocation.last : undefined;
    const spans=line?requestedLocation.spans:[];
    const requested=n=>spans.some(({first,last})=>n>=first && n<=last);
    // Git headers include unchanged context. Pair replacements on the new
    // side and give deletion-only runs an explicit insertion point.
    function editLocations() {
      const result=[];
      for (const {index,patch} of item.parts) {
        let at,removed=0;
        for (const text of patch.split("\n")) {
          const header=/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))?/.exec(text);
          if (header) at=Number(header[1])+(header[2]==="0"?1:0);
          else if (at && text[0]==="-") removed++;
          else if (at && text[0]==="+") {
            result.push({index,at:at++});
            removed=0;
          } else if (at && text[0]===" ") {
            if (removed) result.push({index,at,removed});
            removed=0;
            at++;
          }
        }
        if (removed) result.push({index,at,removed});
      }
      return result;
    }
    const actions=document.createElement("div"), estimate=document.createElement("span"), full=document.createElement("button");
    const prioritize=document.createElement("button"), patch=document.createElement("pre");
    actions.className="git-priority";
    full.type=prioritize.type="button";
    full.className="git-full";
    prioritize.className="git-prioritize";
    estimate.textContent=item.aloneHunks ? "Alone · "+item.aloneHunks+" of "+(item.available-excluded.length)+
      " selected · ~"+item.aloneTokens.toLocaleString()+" input tokens" : "Too large to fit alone. Choose smaller hunks.";
    if (desktop) {
      const chosen=item.available-excluded.length, fit=selectedParts.size;
      estimate.textContent=chosen+" of "+item.available+" selected · "+(chosen===fit ? "all "+fit+" fit" :
        fit+" fit · "+(chosen-fit)+" deferred")+(excluded.length ? " · "+excluded.length+" omitted" : "")+
        (item.aloneHunks ? " · ~"+item.aloneTokens.toLocaleString()+" tokens alone" : " · Too large to fit alone");
    }
    patch.hidden=true;
    patch.tabIndex=0;
    // Render the long source lazily, so checking a single hunk stays cheap.
    const wrap=document.createElement("button");
    wrap.type="button";
    wrap.hidden=true;
    wrap.textContent="Wrap lines";
    wrap.setAttribute("aria-pressed","true");
    wrap.onclick=()=>{
      const next=wrap.getAttribute("aria-pressed")!=="true";
      wrap.setAttribute("aria-pressed",String(next));
      patch.classList.toggle("unwrapped",!next);
    };
    const reader=document.createElement("button"), caption=document.createElement("strong");
    let large;
    if (desktop) {
      caption.className="git-patch-title";
      caption.textContent=item.path+" · "+item.scope+" · "+(item.selected ? item.available-excluded.length : 0)+" of "+item.available+" selected";
      reader.type="button";
      reader.hidden=true;
      reader.textContent="Larger reader";
      reader.onclick=()=>{
        if (large) return;
        const top=patch.scrollTop;
        const position=Array.from(patch.querySelectorAll("button")).filter(node=>
          node.getBoundingClientRect().top<=patch.getBoundingClientRect().top+42).length;
        const anchored=patch.querySelector("[data-requested]");
        const origin=anchored ? Number(anchored.dataset.hunk) : item.parts[Math.max(0,position-1)].index;
        const panel=document.createElement("dialog"), close=document.createElement("button");
        large=panel;
        panel.className="git-reader";
        panel.setAttribute("aria-label",caption.textContent);
        close.type="button";
        close.textContent="Back to hunk "+(origin+1);
        close.onclick=()=>panel.close();
        panel.restore=index=>{
          if (!large) return;
          const hit=hits[active]?.parentElement;
          patchSearches.set(item.id,{term:search.value,scope:scope.value,outgoing,active,stamp:item.stamp,
            sensitive:sensitive.getAttribute("aria-pressed"),words:words.getAttribute("aria-pressed"),
            line:hit?.dataset.current,old:hit?.dataset.old});
          large=undefined;
          panel.close();
          showAllLines();
          actions.after(patch);
          panel.remove();
          full.click();
          const target=parts.querySelector('input[data-index="'+(index ?? origin)+'"]');
          if (target && !target.disabled) {
            target.focus();
            target.scrollIntoView({block:"center"});
          } else full.focus();
        };
        panel.onclose=()=>panel.restore();
        const tools=document.createElement("div"), search=document.createElement("input"), scope=document.createElement("select");
        const findBar=document.createElement("div"), count=document.createElement("span");
        const action=(parent,text,fn)=>{
          const b=document.createElement("button");
          b.type="button";b.textContent=text;b.onclick=fn;
          parent.append(b);
          return b;
        };
        search.type="search";
        search.placeholder="Find in this patch";
        search.setAttribute("aria-label",search.placeholder);
        scope.setAttribute("aria-label","Patch line type");
        for (const [label,value] of [["All lines",""],["Added","patch-add"],["Removed","patch-remove"]])
          scope.add(new Option(label,value));
        findBar.hidden=true;
        tools.className="git-reader-tools";
        count.setAttribute("role","status");
        const lines=Array.from(patch.children);
        const interval=document.createElement("select");
        interval.setAttribute("aria-label","Patch search range");
        interval.add(new Option("Whole patch","all"));
        const requestedRows=lines.filter(node=>node.dataset.requested);
        if (requestedLocation?.endColumn && requestedLocation.id===item.id) {
          const label=document.createElement("strong");
          label.textContent="Requested "+line+":"+requestedLocation.column+" → "+last+":"+requestedLocation.endColumn;
          tools.append(label);
        }
        const gaps=[];
        for (const {first,last} of spans) {
          let start=first;
          for (const node of requestedRows) {
            const n=Number(node.dataset.requested);
            if (n<start || n>last) continue;
            if (n>start) gaps.push([start,n-1]);
            start=n+1;
          }
          if (start<=last) gaps.push([start,last]);
        }
        if (gaps.length) {
          const picker=document.createElement("select"),excerpt=document.createElement("pre");
          picker.setAttribute("aria-label","Lines outside the patch");
          for (const [first,last] of gaps) picker.add(new Option("Lines "+first+"–"+last));
          excerpt.className="git-reader-gap";
          excerpt.hidden=true;
          let from;
          const inspect=first=>{
            const [begin,end]=gaps[picker.selectedIndex];
            from=Math.max(begin,first);
            excerpt.hidden=false;
            excerpt.textContent="Reading "+item.scope+" source…";
            previous.hidden=from===begin;
            more.hidden=from+8>=end;
            back.hidden=false;
            const target=Math.min(end,from+4);
            gapRequest={ticket:--subsetTicket,receive:result=>{
              if (!panel.open) return;
              const file=result.files?.find(file=>file.id===item.id);
              const location=file?.stamp===item.stamp && file?.location;
              excerpt.textContent=location?.excerpt.map((text,i)=>{
                const n=location.first+i;
                return n>=from && n<=Math.min(from+8,end)?n+"  "+text:"";
              }).filter(Boolean).join("\n") || "Source unavailable or changed. Refresh the review.";
            }};
            post("gitReviewPreview",{...request(),ticket:gapRequest.ticket,estimateOnly:true,selection:[item.id],expandFile:item.id,inspectLine:target});
          };
          tools.append(picker);
          action(tools,"Inspect gap",()=>inspect(gaps[picker.selectedIndex][0]));
          const previous=action(tools,"Earlier lines",()=>inspect(from-9)),more=action(tools,"Later lines",()=>inspect(from+9));
          const back=action(tools,"Return to patch",()=>{
            gapRequest=undefined;
            previous.hidden=more.hidden=back.hidden=excerpt.hidden=true;
            if (!findBar.hidden) search.focus();
            else picker.focus();
          });
          previous.hidden=more.hidden=back.hidden=true;
          picker.onchange=()=>inspect(gaps[picker.selectedIndex][0]);
          tools.append(excerpt);
        }
        if (requestedRows.length) {
          const missing=spans.reduce((sum,s)=>sum+s.last-s.first+1,0)-requestedRows.length;
          interval.add(new Option("Requested text"+(missing?" · "+missing+" line"+(missing===1?"":"s")+" outside patch":""),"requested"));
          interval.value="requested";
          interval.onchange=find;
        }
        let hits=[], active=0, outgoing=false, hiddenHits=0;
        const hiddenLabel=()=>hiddenHits?" · "+hiddenHits+" hidden":"";
        function showAllLines() {
          for (const node of lines) {
            node.hidden=false;
            if (node.hasAttribute("data-old") && node.firstElementChild) node.textContent=node.textContent;
            if (node.dataset.start) {
              const text=node.textContent;
              const span=document.createElement("span");
              span.className="git-requested-text";
              span.textContent=text.slice(+node.dataset.start,+node.dataset.end);
              node.replaceChildren(text.slice(0,+node.dataset.start),span,text.slice(+node.dataset.end));
            }
          }
        }
        function move(step) {
          if (!hits.length) return;
          hits[active].removeAttribute("aria-current");
          active=(active+step+hits.length)%hits.length;
          hits[active].setAttribute("aria-current","true");
          hits[active].scrollIntoView({block:"center"});
          const index=Number(hits[active].parentElement.dataset.hunk);
          count.textContent=(active+1)+" of "+hits.length+hiddenLabel();
          matching.hidden=false;
          matching.textContent="Go to matching hunk "+(index+1)+" · "+
            (excluded.includes(index)?"Omitted":selectedParts.has(index)?"Included":"Deferred");
          matching.onclick=()=>panel.restore(index);
        }
        function find() {
          showAllLines();
          hits=[];active=hiddenHits=0;
          matching.hidden=true;
          const term=findBar.hidden?"":search.value;
          const escaped=term.replace(/[.*+?^\x24{}()|[\]\\]/g,"\\$&"),edge="[\\p{L}\\p{M}\\p{N}_]";
          const pattern=new RegExp(words.getAttribute("aria-pressed")==="true"?"(?<!"+edge+")"+escaped+"(?!"+edge+")":escaped,
            sensitive.getAttribute("aria-pressed")==="true"?"gu":"giu");
          for (const node of lines) {
            node.hidden=outgoing && !node.hasAttribute("data-included");
            if (!term || !node.hasAttribute("data-old") ||
                scope.value && !node.classList.contains(scope.value)) continue;
            const source=node.textContent;
            let from=0;
            const content=document.createDocumentFragment();
            if (interval.value==="requested" && !node.dataset.requested) continue;
            for (const {index:i} of source.matchAll(pattern)) {
              if (interval.value==="requested" && (i<Number(node.dataset.start||1) || i+term.length>Number(node.dataset.end||source.length))) continue;
              if (node.hidden) {hiddenHits++;continue;}
              if (hits.length>=10000) break;
              const mark=document.createElement("mark");
              mark.textContent=source.slice(i,i+term.length);
              content.append(source.slice(from,i),mark);
              hits.push(mark);
              from=i+term.length;
            }
            if (from) node.replaceChildren(content,source.slice(from));
          }
          count.textContent=term?"No matches"+hiddenLabel():"";
          previousHit.disabled=nextHit.disabled=!hits.length;
          reveal.hidden=!hiddenHits;
          move(0);
        }
        const include=action(tools,"Included only",()=>{
          outgoing=!outgoing;
          include.setAttribute("aria-pressed",String(outgoing));
          include.textContent=outgoing?"All hunks":"Included only";
          find();
        });
        const findToggle=action(tools,"Find",()=>{
          const saved=patchSearches.get(item.id);
          patchSearches.delete(item.id);
          if (saved) {
            search.value=saved.term;
            scope.value=saved.scope;
            sensitive.setAttribute("aria-pressed",saved.sensitive);
            words.setAttribute("aria-pressed",saved.words);
            if (saved.outgoing!==outgoing) include.click();
          }
          findBar.hidden=false;
          search.focus();search.select();
          find();
          if (saved && hits.length) {
            const index=saved.stamp===item.stamp?saved.active:hits.findIndex(hit=>
              hit.parentElement.dataset.current===saved.line && hit.parentElement.dataset.old===saved.old);
            move(index>=0 && index<hits.length?index:0);
            if (index<0 || index>=hits.length) count.textContent+=" · Patch changed. Showing first match.";
          }
        });
        findBar.append(search,scope,count);
        if (requestedRows.length) findBar.append(interval);
        function toggleOption(label) {
          const button=action(findBar,label,()=>{
            button.setAttribute("aria-pressed",String(button.getAttribute("aria-pressed")!=="true"));
            find();
          });
          button.setAttribute("aria-pressed","false");
          return button;
        }
        const sensitive=toggleOption("Match case"),words=toggleOption("Whole word");
        const previousHit=action(findBar,"Previous",()=>move(-1));
        const nextHit=action(findBar,"Next",()=>move(1));
        const reveal=action(findBar,"Reveal omitted matches",()=>{include.click();search.focus();});
        const matching=action(findBar,"Go to matching hunk",()=>{});
        const dismiss=action(findBar,"Close Find",()=>{
          findBar.hidden=true;
          find();
          findToggle.focus();
        });
        search.oninput=scope.onchange=find;
        panel.onkeydown=event=>{
          if (event.key==="F3" && !event.altKey) {
            if (findBar.hidden) findToggle.click();
            else move(event.shiftKey?-1:1);
          }
          else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") findToggle.click();
          else if (event.key==="Escape" && !findBar.hidden) dismiss.click();
          else if (event.target===search && event.key==="Enter") move(event.shiftKey?-1:1);
          else return;
          event.preventDefault();
          event.stopPropagation();
        };
        tools.append(findBar);
        panel.append(caption.cloneNode(true),close,tools,patch);
        document.body.append(panel);
        panel.showModal();
        patch.scrollTop=top;
        anchored?.scrollIntoView({block:"center"});
      };
    }
    function renderPatch() {
      if (!desktop) {
        patch.textContent=item.parts.map(part=>part.patch).join("");
        return;
      }
      patch.className="review-patch";
      const fragment=document.createDocumentFragment();
      for (const {index,patch:text} of item.parts) {
        const jump=document.createElement("button");
        jump.type="button";
        const included=selectedParts.has(index);
        jump.textContent="Go to hunk "+(index+1)+" checkbox · "+(excluded.includes(index)?"Omitted":included?"Included":"Deferred");
        jump.toggleAttribute("data-included",included);
        jump.onclick=()=>{
          if (large) return large.restore(index);
          const target=parts.querySelector('input[data-index="'+index+'"]');
          full.click();
          target.focus();
          target.scrollIntoView({block:"center"});
        };
        fragment.append(jump);
        let old=0,current=0;
        for (const line of text.split(/(?<=\n)/)) {
          const start=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
          const code=document.createElement("span");
          if (start) {
            old=Number(start[1]);
            current=Number(start[2]);
            code.className="patch-header";
          } else if (line[0]==="+" || line[0]==="-" || line[0]===" ") {
            code.dataset.old=line[0]==="+" ? "" : old++;
            code.dataset.current=line[0]==="-" ? "" : current++;
            code.className=line[0]==="+" ? "patch-add" : line[0]==="-" ? "patch-remove" : "";
          }
          code.textContent=line;
          code.dataset.hunk=index;
          code.toggleAttribute("data-included",included);
          const n=Number(code.dataset.current);
          if (requestedLocation?.id===item.id && requested(n)) {
            code.dataset.requested=String(n);
            const {column,endColumn}=requestedLocation;
            if (column && (endColumn || n===requestedLocation.line)) {
              const from=n===requestedLocation.line ? Number(column) : 1;
              const to=endColumn ? (n===requestedLocation.last ? Number(endColumn) : line.length) : from;
              const end=Math.min(to+1,line.replace(/[\r\n]+$/,"").length);
              code.dataset.start=from;
              code.dataset.end=end;
              if (from<end) {
                const mark=document.createElement("mark");
                mark.textContent=line.slice(from,end);
                mark.className="git-requested-text";
                code.replaceChildren(line.slice(0,from),mark,line.slice(end));
              }
            }
          }
          fragment.append(code);
        }
      }
      patch.append(fragment);
      if (requestedLocation?.id===item.id && requestedLocation.endColumn) {
        const marked=patch.querySelectorAll("[data-requested]");
        for (const [n,col] of [[line,requestedLocation.column],[last,requestedLocation.endColumn]]) {
          if (!marked.length || patch.querySelector('[data-current="'+n+'"]')) continue;
          const missing=document.createElement("button");
          missing.type="button";
          missing.className="git-missing-endpoint";
          missing.textContent="Outside patch · Inspect "+item.scope+" "+n+":"+col;
          missing.onclick=()=>{
            if (large) large.restore();
            pathFilter.value=requestedLocation.path+":"+n+":"+col;
            const target=reviewLocation();
            requestedLocation={...target,id:item.id,line:n,last:n,value:pathFilter.value};
            preview(selected());
          };
          if (n===line) marked[0].before(missing);
          else marked[marked.length-1].after(missing);
        }
      }
    }
    full.textContent="Full patch";
    full.setAttribute("aria-expanded","false");
    full.onclick=()=>{
      patch.hidden=!patch.hidden;
      if (!patch.hidden && !patch.hasChildNodes()) renderPatch();
      if (!patch.hidden && desktop) patch.querySelector("[data-requested]")?.scrollIntoView({block:"center"});
      reader.hidden=wrap.hidden=!desktop || patch.hidden;
      full.textContent=patch.hidden ? "Full patch" : "Hide patch";
      full.setAttribute("aria-expanded",String(!patch.hidden));
    };
    prioritize.textContent=priorityId===item.id ? "Prioritized" : "Preview first";
    prioritize.title="Recalculate coverage with this file first, without starting a review.";
    prioritize.disabled=!item.aloneHunks || priorityId===item.id;
    prioritize.onclick=()=>{
      rememberPlan();
      priorityId=item.id;
      if (desktop) {
        priorityView={top:files.scrollTop,patch:!patch.hidden,line:patch.scrollTop,wrap:wrap.getAttribute("aria-pressed")};
      } else {
        resetFilters();
        filter.value="selected";
      }
      preview(selected());
    };
    actions.append(estimate,full,wrap,prioritize);
    if (desktop) {
      actions.prepend(caption);
      actions.append(reader);
      const changed=omissions.get(item.id)?.changed || [];
      if (excluded.length) {
        const reasons=document.createElement("div");
        reasons.className="git-omissions";
        for (const [label,indexes] of [
          ["Manually excluded",excluded.filter(i=>!changed.includes(i))],["Needs review",changed]]) {
          if (!indexes.length) continue;
          reasons.append(label+" ");
          for (const index of indexes) {
            const link=document.createElement("button");
            link.type="button";
            link.textContent="Hunk "+(index+1);
            link.title=label+" · Go to hunk "+(index+1);
            link.onclick=()=>{
              const node=parts.querySelector('[data-index="'+index+'"]');
              if (!node) return;
              node.focus();
              node.scrollIntoView({block:"center"});
            };
            reasons.append(link);
          }
        }
        actions.append(reasons);
      }
    }

    const active=parts.contains(document.activeElement) ? document.activeElement.dataset.index : undefined;
    parts.replaceChildren(actions,patch,...item.parts.map(({index,text})=>{
      const label=document.createElement("label"), box=document.createElement("input"), code=document.createElement("code");
      label.className="git-part";
      box.type="checkbox";
      box.dataset.index=String(index);
      box.checked=item.selected && !excluded.includes(index);
      box.disabled=!item.selected;
      code.textContent=(box.checked && !selectedParts.has(index) ? "Outside this batch · " : "")+text;
      const range=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(text);
      if (range && line) {
        const deleted=range[4]==="0";
        const start=+range[deleted?1:3], width=Number(range[deleted?2:4] ?? 1);
        const overlaps=spans.filter(span=>span.last>=start && span.first<start+width);
        if (overlaps.length) {
          const marker=document.createElement("mark");
          marker.textContent=overlaps.map(({first,last})=>last>first?"Lines "+Math.max(first,start)+"–"+
            Math.min(last,start+width-1):"Line "+first).join(", ")+" · ";
          code.prepend(marker);
          label.dataset.location="";
        }
      }
      box.onchange=()=>{
        if (!box.checked) rememberIncluded();
        const set=new Set(omissions.get(item.id)?.excluded);
        if (box.checked) set.delete(index);
        else set.add(index);
        if (set.size && set.size<item.available) omissions.set(item.id,{stamp:item.stamp,excluded:[...set],
          changed:(omissions.get(item.id)?.changed || []).filter(i=>set.has(i) && i!==index),
          keys:item.parts.map(part=>[part.index,part.key])});
        else omissions.delete(item.id);
        if (set.size===item.available) {
          row.input.checked=false;
          expandFile=undefined;
          row.input.focus();
        }
        preview(selected(),150);
      };
      label.append(box,code);
      return label;
    }));
    if (desktop && (line || !active) && typeof requestAnimationFrame==="function") {
      requestAnimationFrame(()=>{
        if (parts.hidden || !parts.isConnected) return;
        const located=parts.querySelector("[data-location]");
        if ((last>line || located) && requestedLocation?.value===pathFilter.value && requestedLocation?.id===item.id) {
          const edits=editLocations().filter(edit=>requested(edit.at));
          const changed=edits.filter(edit=>!edit.removed);
          const included=changed.filter(edit=>selectedParts.has(edit.index)).length;
          const omitted=changed.filter(edit=>excluded.includes(edit.index)).length;
          const removed=edits.reduce((sum,edit)=>sum+(edit.removed||0),0);
          const hint=document.createElement("div");
          hint.className="git-location";
          const label=spans.map(s=>s.first===s.last?s.first:s.first+"–"+s.last).join(", ");
          const total=spans.reduce((sum,s)=>sum+s.last-s.first+1,0);
          hint.textContent="Lines "+label+" · "+changed.length+" of "+total+" added or replaced in "+item.scope+
            " · "+included+" included · "+omitted+" omitted · "+(changed.length-included-omitted)+" deferred"+
            (removed?" · "+removed+" deletions at insertion points":"");
          const sourceRows=new Map();
          for (const part of item.parts) {
            let at;
            for (const row of part.patch.split("\n")) {
              const start=/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row);
              if (start) at=Number(start[1]);
              else if (at && /^[ +]/.test(row)) sourceRows.set(at++,row.slice(1).replace(/\r$/,""));
            }
          }
          const target=requestedLocation;
          const inspect=(n,col)=>{
            pathFilter.value=target.path+":"+n+(col?":"+col:"");
            invalidateLocation();
            requestedLocation={id:item.id,path:target.path,column:col,line:n,last:n,spans:[{first:n,last:n}],value:pathFilter.value};
            applyFilters();
            preview(selected());
          };
          const show=(label,action)=>{
            const button=document.createElement("button");
            button.type="button";button.textContent=label;button.onclick=action;hint.append(" ",button);
          };
          if (spans.length>1) for (const span of spans) {
            for (let n=span.first;n<=Math.min(span.first+31,span.last);n++) {
              if (sourceRows.has(n)) show(n+(changed.some(edit=>edit.at===n)?" edited":" context"),()=>{
                if (patch.hidden) full.click();
                patch.querySelector('[data-current="'+n+'"]')?.scrollIntoView({block:"center"});
              });
              else if (item.location && n>item.location.total) {
                hint.append(" · "+n+" past line "+item.location.total+" ");
                const correction=document.createElement("input");
                correction.type="number";correction.min=1;correction.max=item.location.total;
                correction.setAttribute("aria-label","Correct line "+n);
                correction.placeholder=n;
                const duplicate=document.createElement("small");
                correction.oninput=()=>{duplicate.textContent=requested(correction.valueAsNumber)?" Already listed · duplicates merge.":"";};
                hint.append(correction,duplicate);
                const revise=value=>{
                  const entries=spans.flatMap(({first,last})=>n<first || n>last ? [[first,last]] :
                    [[first,n-1],...(value?[[value,value]]:[]),[n+1,last]].filter(([a,b])=>a<=b));
                  pathFilter.value=target.path+":"+entries.map(([a,b])=>a===b?a:a+"-"+b).join(",");
                  const next=reviewLocation();
                  if (!next) {pathFilter.value=target.value;return;}
                  pathFilter.value=next.path+":"+next.spans.map(({first,last})=>first===last?first:first+"-"+last).join(",");
                  requestedLocation={...next,id:item.id,line:next.spans[0].first,last:next.spans.at(-1).last,value:pathFilter.value};
                  preview(selected());
                };
                show("Replace "+n,()=>{
                  correction.required=true;
                  if (correction.reportValidity()) revise(correction.valueAsNumber);
                });
                show("Remove "+n,()=>revise());
              }
              else show(n+" outside patch",()=>inspect(n));
            }
            if (span.last-span.first>=32) hint.append(" · First 32 shown");
          }
          let invalid=false;
          if (target.column) {
            for (const [n,col] of [[line,target.column],[last,target.endColumn]]) {
              const length=sourceRows.get(n)?.length;
              if (col && length!==undefined && Number(col)>length) {
                invalid=true;
                hint.append(" · Line "+n+" · Column "+col+" exceeds "+length+" characters");
                show(length?"Use column "+length:"Use line "+n,()=>inspect(n,length));
              }
            }
            const present=[...sourceRows.keys()].filter(requested).length;
            if (target.endColumn && present<total) hint.append(" · Patch shows "+present+" of "+total+" requested lines");
            if (!invalid) show("Show columns",()=>{if (patch.hidden) full.click();});
          }
          const matching=new Set(edits.map(edit=>edit.index));
          const skip=item.parts.filter(part=>!matching.has(part.index)).map(part=>part.index);
          if (located && !matching.size) {
            const closest=editLocations().sort((a,b)=>Math.abs(a.at-line)-Math.abs(b.at-line))[0];
            hint.append(" · Unchanged context"+(closest?" · Nearest edit "+closest.at:""));
            const show=document.createElement("button");
            show.type="button";
            show.textContent="Show requested lines";
            show.onclick=()=>{
              if (patch.hidden) full.click();
              patch.querySelector("[data-requested]")?.scrollIntoView({block:"center"});
            };
            hint.append(" ",show);
          }
          if (matching.size && !invalid) {
            const limit=document.createElement("button");
            limit.type="button";
            limit.textContent="Preview matching hunks only";
            limit.dataset.matching=matching.size;
            hint.append(" · Would omit "+skip.length+" of "+item.parts.length+" hunks in this patch and all other patches. ");
            limit.onclick=()=>{
              savedReviewScope??={ids:selected(),choices:new Map(omissions),stamps:new Map(rows.map(row=>[row.id,row.stamp]))};
              if (skip.length) omissions.set(item.id,{stamp:item.stamp,excluded:skip,keys:item.parts.map(part=>[part.index,part.key])});
              else omissions.delete(item.id);
              preview([item.id]);
            };
            hint.append(" ",limit);
          }
          actions.after(hint);
        }
        if (line && !located && requestedLocation?.line===line && requestedLocation.id===item.id) {
          const note=document.createElement("div"), location=item.location;
          note.className="git-location";
          actions.after(note);
          if (!location || location.line!==line) note.textContent="Line "+line+" outside these hunks · Source unavailable or over 1 MiB.";
          else if (line>location.total) note.textContent="Line "+line+" outside this "+item.scope+" revision · "+
            (location.total ? "Lines 1–"+location.total : "Empty file");
          else {
            note.textContent="Line "+line+" unchanged · "+item.scope+" · ";
            const anchors=editLocations();
            for (const [label,target] of [["Previous change",anchors.filter(a=>a.at<line).at(-1)],["Next change",anchors.find(a=>a.at>line)]]) {
              if (!target) continue;
              const button=document.createElement("button");
              button.type="button";
              button.textContent=label+" · "+(target.removed?"Deleted before ":"")+target.at;
              button.onclick=()=>{
                const node=parts.querySelector('[data-index="'+target.index+'"]');
                node.focus();
                node.scrollIntoView({block:"center"});
              };
              note.append(button);
            }
            const show=document.createElement("button"), excerpt=document.createElement("pre");
            show.type="button";
            show.textContent="Open line "+line;
            excerpt.hidden=true;
            location.excerpt.forEach((text,i)=>{
              const n=location.first+i;
              const row=document.createElement(n===line ? "mark" : "span");
              row.textContent=n+"  "+text+"\n";
              excerpt.append(row);
            });
            show.onclick=()=>{
              excerpt.hidden=!excerpt.hidden;
              show.textContent=excerpt.hidden ? "Open line "+line : "Hide line "+line;
              if (!excerpt.hidden) excerpt.querySelector("mark")?.scrollIntoView({block:"center"});
            };
            note.append(show,excerpt);
          }
        }
        const first=parts.querySelector(".git-location") || located || parts.querySelector(".git-part");
        if (first) first.scrollIntoView({block:"center",inline:"nearest"});
      });
    }
    if (active) parts.querySelector('[data-index="'+active+'"]')?.focus({preventScroll:true});
  }
  function showPreview(m) {
    lastPreview=m;
    const refreshed=refreshTicket===ticket;
    const reconsider=new Set();
    const existing=new Map(rows.map(row=>[row.id,row]));
    let added=0,changed=0;
    const same=rows.length===m.files.length && m.files.every((item,i)=>item.id===rows[i].id);
    if (!same) files.replaceChildren();
    rows=m.files.map(item=>{
      let row=existing.get(item.id);
      let update="";
      if (!row) {
        if (loaded && !restored?.stamps.has(item.id)) { update="New"; added++; }
        const label=document.createElement("div"),input=document.createElement("input");
        const toggle=document.createElement("button"), parts=document.createElement("div");
        toggle.type="button";
        toggle.className="git-parts-toggle";
        toggle.hidden=parts.hidden=true;
        parts.className="git-parts";
        toggle.onclick=()=>{
          expandFile=expandFile===item.id ? undefined : item.id;
          preview(selected());
        };
        label.onclick=event=>{if (event.target!==input && event.target!==toggle) input.click();};
        const kind=document.createElement("span"),path=document.createElement("span"),state=document.createElement("span");
        label.className="git-change";
        input.type="checkbox";
        input.onchange=()=>{
          // An unchecked patch can come back with its saved hunk exclusions.
          // The engine validates the saved stamp before applying them.
          if (!input.checked) rememberIncluded();
          if (!input.checked && expandFile===item.id) expandFile=undefined;
          preview(selected(),150);
        };
        kind.textContent=item.scope[0].toUpperCase()+item.scope.slice(1);
        label.append(input,kind,path,state,toggle);
        row={id:item.id,input,label,state,path,kind,toggle,parts};
        row.stamp=restored?.stamps.get(item.id);
      } else {
        existing.delete(item.id);
      }
      if (item.stamp && row.stamp && item.stamp!==row.stamp) {
        update="Changed"; changed++; row.done=false;
        if (refreshed && item.selected) reconsider.add(item.id);
        if(refreshed || item.resetHunks) {row.before??=row.recent;row.needsDecision=true;}
      }
      if (row.needsDecision && !refreshed && item.selected) {row.needsDecision=false;row.before=undefined;}
      if (item.hunkSummary) row.recent=item.hunkSummary;
      if (item.stamp) row.stamp=item.stamp;
      row.label.classList.remove?.("review-displaced");
      row.scope=item.scope;
      row.reason=item.reason;
      row.hunks=item.hunks;
      row.partial=!!(item.hunks && item.reason);
      row.fullPath=item.path;
      if (desktop) {
        const start=item.path.lastIndexOf("/")+1;
        const parent=document.createElement("small");
        parent.textContent=row.directory=item.path.slice(0,start);
        row.path.className="git-file-name";
        row.path.title=item.path;
        row.path.replaceChildren(item.path.slice(start),parent);
      } else row.path.textContent=item.path;
      if (update) row.label.dataset.update=update.toLowerCase();
      else delete row.label.dataset.update;
      if (!same) files.append(row.label);
      row.input.checked=item.selected;
      row.input.setAttribute("aria-label",item.scope+" "+item.path);
      if (item.resetHunks) {
        const prior=omissions.get(item.id), keys=item.partKeys;
        if (desktop && prior && keys?.length) {
          const accepted=new Set(), manual=new Set(), excluded=[], counts=new Map();
          const frequency=key=>counts.set(key,(counts.get(key) || 0)+1);
          // Retain a line only when its full hunk and context are unique on both sides.
          for (const [index,key] of prior.keys || []) {
            if (key && !prior.excluded.includes(index)) accepted.add(key);
            if (key && prior.excluded.includes(index) && !prior.changed?.includes(index)) manual.add(key);
            frequency(key);
          }
          const duplicates=new Set(), seen=new Set();
          keys.forEach(key=>{if (seen.has(key)) duplicates.add(key);seen.add(key);});
          keys.forEach((key,i)=>{
            if (!accepted.has(key) || counts.get(key)!==1 || duplicates.has(key)) excluded.push(i);
          });
          const changed=excluded.filter(i=>!manual.has(keys[i]) || counts.get(keys[i])!==1 || duplicates.has(keys[i]));
          omissions.set(item.id,{stamp:item.stamp,excluded,keys:keys.map((key,i)=>[i,key]),changed});
        } else omissions.delete(item.id);
      }
      row.input.indeterminate=item.selected && omissions.has(item.id);
      renderParts(row,item);
      row.input.disabled=item.blocked;
      const count=item.hunks+(item.hunks===1 ? " hunk" : " hunks");
      const reason=item.limitReason || item.reason;
      const state=reason ? (item.hunks ? count+" · partial"+(desktop ? " · "+reason : "") : reason) :
        item.selected ? count : row.done ? "Reviewed" : "Not selected";
      const category=desktop && ({partial:"Partial",excluded:"Unavailable",deferred:"Deferred",included:"Included"})[coverageOf(row)];
      const postponed=category==="Deferred";
      const detail=category ? [category,!postponed && reason].filter(Boolean).join(" · ") : state;
      if (row.needsDecision) update="Changed · select again to review";
      if (omissions.get(item.id)?.changed?.length && item.selected) update="Review changed hunks · unchecked until confirmed";
      row.state.textContent=[update,detail].filter(Boolean).join(" · ");
      if (row.needsDecision) reviewButton(row.state,"Compare changes",ev=>{ev.stopPropagation();displayPatchChanges(row);});
      if (postponed) {
        if (!row.delay) {
          row.delay=document.createElement("small");
          row.delay.className="git-delay-reason";
        }
        row.delay.textContent=reason || "Selected but outside this batch";
        row.state.append(row.delay);
      }
      if (desktop) {
        if (category==="Included" && !update && !reason && !row.toggle.hidden) row.label.dataset.included="";
        else delete row.label.dataset.included;
      }
      row.state.className=postponed ? "git-deferred" : item.reason ? "git-exclusion" : "";
      row.state.title=postponed ? row.delay.textContent : item.reason || "";
      return row;
    });
    const notices=[];
    if (restored) {
      const missing=restored.stamps.size-rows.length+added;
      if (missing>0) notices.push(missing+" removed");
      restored=undefined;
    }
    if (added) notices.push(added+" new (unchecked)");
    if (changed) notices.push(changed+" changed");
    if (existing.size) {
      const missing=Array.from(existing.values(),row=>row.kind.textContent+" "+row.fullPath);
      notices.push(missing.length+" removed ("+missing[0]+(missing.length>1 ? " and "+(missing.length-1)+" more" : "")+")");
      updates.title=missing.join("\n");
    }
    if (notices.length) updates.textContent=notices.join(" · ");
    else if (loaded && refreshTicket===ticket && !updates.textContent) updates.textContent="Selection kept.";
    loaded=true;
    const c=m.coverage,extra=c.changes-rows.length;
    const skipped=m.selected-c.reviewed;
    const unchecked=rows.filter(row=>!row.input.checked && !row.input.disabled).length;
    const blocked=rows.length-m.selected-unchecked;
    deferred.textContent=skipped+" deferred";
    deferred.disabled=!skipped;
    deferred.hidden=desktop && !skipped;
    const limits=by("gitReviewLimits");
    const allowance=desktop && Number.isFinite(m.inputAllowance) ? " of "+m.inputAllowance.toLocaleString() : "";
    const estimate=c.hunks+(c.hunks===1 ? " hunk" : " hunks")+" · ~"+m.tokens.toLocaleString()+allowance+" input tokens";
    const help="Estimated input for the initial review. Verifying potential findings can use another call.";
    const bounds=" · Up to 40 changes and 32 hunks"+(m.resolved ? " · Commit "+m.resolved.slice(0,12) : "");
    by("gitReviewOther").textContent=(!desktop || unchecked ? " · "+unchecked+" unchecked" : "")+(!desktop && blocked ? " · "+blocked+" unavailable" : "")+
      (!desktop && c.partial ? " · "+c.partial+" partial" : "")+(extra ? " · "+extra+" beyond preview limit" : "")+bounds;
    if (desktop) {
      // Engine skipped totals also include unchecked paths and paths beyond the preview limit.
      // Only link counts that can actually be found with the corresponding filter.
      const chosen=m.files.filter(file=>file.selected);
      summary.textContent=c.reviewed+" ready";
      const allowanceBar=by("gitReviewAllowance");
      allowanceBar.hidden=!allowance || m.inputAllowance<=0;
      by("gitReviewUsed").hidden=allowanceBar.hidden;
      if (!allowanceBar.hidden) {
        by("gitReviewUsed").textContent=Math.round(100*m.tokens/m.inputAllowance)+"% input used";
        allowanceBar.max=m.inputAllowance;
        allowanceBar.value=m.tokens;
        allowanceBar.dataset.limited=String(!!(skipped || c.partial));
        allowanceBar.setAttribute("aria-valuetext",estimate);
      }
      const ready=chosen.filter(file=>file.hunks);
      const more=by("gitReviewOther");
      more.textContent=patchCount(chosen)+" selected · "+patchCount(ready)+" included"+more.textContent;
      if (skipped) {
        const reasons=new Set(chosen.filter(file=>!file.hunks && file.limitReason?.endsWith(" limit"))
          .map(file=>file.limitReason.toLowerCase()));
        if (reasons.size) deferred.textContent+=" · "+[...reasons].join(", ");
        summary.append(" ",deferred);
      }
      for (const [kind,count] of [["partial",c.partial],["excluded",blocked]]) {
        if (!count) continue;
        const show=document.createElement("button");
        show.type="button";
        const caption=kind==="excluded" ? "unavailable" : kind;
        show.textContent=count+" "+caption;
        show.title="Show "+caption+" changes and reasons";
        show.setAttribute("aria-controls","gitReviewFiles");
        show.onclick=()=>{
          resetFilters();
          filter.value=kind;
          applyFilters();
          files.scrollTop=0;
          showReviewFilters(true);
          filter.focus();
        };
        summary.append(" ",show);
      }
      if (!allowanceBar.hidden) more.textContent=estimate+" · "+more.textContent;
      by("gitReviewIncluded").textContent=allowanceBar.hidden ? estimate :
        "~"+Math.max(0,m.inputAllowance-m.tokens).toLocaleString()+" tokens free";
      limits.title=[help,m.resolved].filter(Boolean).join(" ");
    } else {
      summary.textContent=m.selected+" selected · "+estimate;
      summary.title=help;
      by("gitReviewIncluded").textContent=c.reviewed+" of "+m.selected+" selected included · ";
      limits.title=m.resolved || "";
    }
    for (const result of batches) {
      if (result.resolved && (result.resolved!==m.resolved || result.head!==m.head) ||
          [...result.stamps].some(([id,stamp])=>!rows.some(row=>row.id===id && (!row.stamp || row.stamp===stamp)))) result.stale=true;
    }
    updateHistory();
    stage.hidden=scope.value!=="uncommitted";
    applyFilters();
    showNextBatch(m);
    restore.hidden=!prior;
    panel.hidden=false;
    status.textContent=!c.changes ? "No changes in this scope." : rows.every(row=>row.input.disabled) ?
      "All changes are private or unsupported." : !m.selected ? "Select changes to include in the review." :
      !c.hunks ? "No selected text changes fit. Check the limits beside each file or choose smaller hunks." : "";
    if (priorityId && prior) {
      const moved=rows.filter(row=>prior.parts.get(row.id)>row.hunks);
      status.textContent ||= moved.length ? "Moved to a later batch · "+moved.map(row=>row.scope+" "+row.fullPath).join(", ") :
        "Priority preview. No other changes moved to a later batch.";
      if (priorityView) {
        const row=rows.find(item=>item.id===priorityId);
        if (row && !row.parts.hidden && priorityView.patch) {
          row.parts.querySelector(".git-full")?.click();
          const patch=row.parts.querySelector("pre");
          if (patch) {
            if (priorityView.wrap==="false") row.parts.querySelector("button[aria-pressed]")?.click();
            patch.scrollTop=priorityView.line;
          }
        }
        files.scrollTop=priorityView.top;
        priorityView=undefined;
      }
      if (desktop && moved.length) {
        const reveal=document.createElement("button");
        reveal.type="button";
        reveal.textContent="Show displaced changes";
        reveal.onclick=()=>{
          resetFilters();
          filter.value="selected";
          applyFilters();
          for (const row of rows) {
            const displaced=moved.includes(row);
            row.label.classList.toggle("review-displaced",displaced);
          }
          moved[0].label.scrollIntoView({block:"center"});
          moved[0].input.focus();
        };
        status.append(" ",reveal);
      }
    }
    run.disabled=!c.hunks;
    if (beforeExclusion) {
      const prior=beforeExclusion;
      const promoted=rows.filter(row=>row.hunks && row.input.checked && !prior.has(row.id));
      if (!promoted.length) beforeExclusion=undefined;
      else if (!m.files.some(item=>item.resetHunks)) {
        const keep=document.createElement("button"), accept=document.createElement("button");
        keep.type=accept.type="button";
        keep.textContent="Keep earlier scope";
        accept.textContent="Include new patches";
        run.disabled=true;
        status.textContent="New in this batch · "+promoted.map(row=>row.scope+" · "+row.fullPath).join(", ");
        keep.onclick=()=>{
          beforeExclusion=undefined;
          preview(selected().filter(id=>prior.has(id)));
        };
        accept.onclick=()=>{
          beforeExclusion=undefined;
          status.textContent="";
          run.disabled=false;
          run.focus();
        };
        status.append(" ",keep," ",accept);
        for (const row of promoted) {
          const item=m.files.find(file=>file.id===row.id);
          const details=document.createElement("details"), summary=document.createElement("summary");
          summary.textContent="Inspect "+row.scope+" · "+row.fullPath;
          details.append(summary);
          if (item?.parts) {
            const patch=document.createElement("pre");
            const included=new Set(item.includedParts);
            patch.textContent=item.parts.filter(part=>included.has(part.index)).map(part=>part.patch).join("\n");
            patch.tabIndex=0;
            patch.className="review-patch";
            details.append("~"+item.aloneTokens.toLocaleString()+" input tokens alone",patch);
            details.open=true;
          } else details.ontoggle=()=>{
            if (!details.open || !details.isConnected) return;
            expandFile=row.id;
            preview(selected());
          };
          status.append(details);
        }
      }
    }
    if (m.files.some(item=>item.resetHunks)) {
      run.disabled=true;
      status.textContent="A patch changed. Reselect to restore unique checks. Review edited or ambiguous hunks before adding them.";
      if (desktop) for (const item of m.files.filter(file=>file.resetHunks && omissions.get(file.id)?.changed?.length)) {
        const jump=document.createElement("button");
        jump.type="button";
        jump.textContent="Review changes in "+item.path+" · "+item.scope;
        jump.onclick=()=>{
          resetFilters();
          expandFile=item.id;
          preview([...new Set([...selected(),item.id])]);
        };
        status.append(jump);
      }
    }
    if (!batch.hidden) {
      status.textContent ||= "Batch preview only. Check the selection and estimate before running.";
      files.querySelector(".git-change:not([hidden]):has(input:checked)")?.scrollIntoView?.({block:"nearest"});
    }
    if (reconsider.size) {
      // Re-estimate the accepted subset. The paid plan must match its displayed selection.
      const notice=updates.textContent;
      refreshTicket=ticket+1;
      preview(selected().filter(id=>!reconsider.has(id)));
      updates.textContent=notice;
    }
  }
  for (const button of [all,clear]) button.onclick=()=>{
    for (const row of rows) if (!row.input.disabled && !row.label.hidden) {
      row.input.checked=button===all;
      if (desktop && !row.input.checked && expandFile===row.id) expandFile=undefined;
    }
    preview(selected());
  };
  by("gitReview").onclick=()=>{
    history.disabled=revisions.disabled=false;
    scope.disabled=ref.disabled=refresh.disabled=false;
    dialog.showModal();
    if (loaded && !restored) return reload();
    restored=saved.get(draftKey);
    if (restored) {
      for (const [id,choice] of restored.omissions) omissions.set(id,choice);
      scope.value=restored.target;
      ref.value=restored.revision;
      by("gitReviewRefLabel").hidden=scope.value==="uncommitted";
      pathFilter.value=restored.path;
      stage.value=restored.stage;
      filter.value=restored.filter;
      loaded=true;
      refreshTicket=ticket+1;
    }
    preview(restored?.ids);
  };
  scope.onchange=()=>{
    by("gitReviewRefLabel").hidden=scope.value==="uncommitted";
    revisions.hidden=scope.value==="uncommitted" || !revisions.children.length;
    preview();
  };
  ref.oninput=()=>{revisions.value="";preview(undefined,400);};
  revisions.onchange=()=>{
    if (!revisions.value) return;
    ref.value=revisions.value;
    preview();
  };
  ref.onkeydown=event=>{if (event.key==="Enter") {event.preventDefault();reload();}};
  refresh.onclick=reload;
  by("closeGitReview").onclick=()=>dialog.close();
  by("gitReviewCancel").onclick=()=>{confirmPanel.hidden=true;run.focus();};
  run.onclick=()=>{
    if (run.disabled) return;
    dismissSubset();
    if (editing) return preview(selected());
    if (!hiddenCount) return startReview();
    by("gitReviewConfirm").hidden=false;
    const {coverage,selected:count,tokens}=lastPreview;
    by("gitReviewConfirmText").textContent=hiddenCount+" of "+count+" selected changes are hidden. "+
      coverage.reviewed+" in this batch · "+(count-coverage.reviewed)+" selected but deferred · ~"+tokens.toLocaleString()+" input tokens.";
    if (desktop) {
      const details=document.createElement("details"), heading=document.createElement("summary");
      heading.textContent="Inspect "+hiddenCount+" hidden "+(hiddenCount===1 ? "patch" : "patches");
      details.append(heading);
      details.open=!clearHidden.hidden;
      for (const row of rows) if (row.input.checked && row.label.hidden) {
        const name=document.createElement("div");
        name.textContent=row.scope+" · "+row.fullPath+(row.hunks ? " · "+row.hunks+" included" : " · deferred");
        details.append(name);
      }
      by("gitReviewConfirmText").append(details);
      const ids=rows.filter(row=>row.input.checked && !row.label.hidden).map(row=>row.id);
      by("gitReviewConfirm").textContent="Review batch ("+coverage.reviewed+" patches · ~"+tokens.toLocaleString()+" tokens)";
      if (ids.length) {
        subsetIds=ids;
        confirmVisible.hidden=false;
        confirmVisible.disabled=true;
        confirmVisible.textContent="Estimating visible patches…";
        const hunkSelection=Object.fromEntries([...omissions].filter(([id])=>ids.includes(id)));
        post("gitReviewPreview",{...request(),ticket:--subsetTicket,estimateOnly:true,confirmFor:ticket,
          selection:ids,remaining:remaining.checked,hunkSelection,priorityId});
      }
    }
    confirmPanel.hidden=false;
    by("gitReviewCancel").focus();
  };
  by("gitReviewConfirm").onclick=()=>{if (!confirmPanel.hidden && !run.disabled) startReview();};
  confirmVisible.onclick=()=>{
    if (confirmedVisible && !confirmPanel.hidden && !confirmVisible.disabled && !run.disabled)
      startReview(confirmedVisible);
  };
  function startReview(plan=lastPreview) {
    runningFiles=plan?.files;
    dismissSubset();
    restore.hidden=broaden.hidden=true;
    visibleOnly.hidden=confirmPanel.hidden=true;
    history.disabled=revisions.disabled=true;
    scope.disabled=ref.disabled=refresh.disabled=run.disabled=true;
    panel.hidden=next.hidden=true;
    results.replaceChildren();
    status.textContent="Reviewing Git changes…";
    const previewTicket=plan?.ticket ?? ticket;
    ticket++;
    post("gitReview",{...request(),previewTicket});
  }
  if (back) back.onclick=()=>{
    if (!returnLink || dialog.open || by("gitReview").disabled) return;
    dialog.showModal();
    results.scrollTop=returnScroll;
    returnLink.focus({preventScroll:true});
  };
  history.onchange=()=>{
    dismissSubset();
    const entry=batches.find(m=>String(m.ticket)===history.value);
    if (entry) {
      editing=true;
      run.textContent="Edit selection";
      run.disabled=false;
      showNextBatch();
      restore.hidden=broaden.hidden=true;
      panel.hidden=visibleOnly.hidden=confirmPanel.hidden=true;
      showFindings(entry);
    } else preview(selected());
  };
  return m=>{
    if (m.type==="location") switchChat(m);
    if (["location","ready","running"].includes(m.type)) {
      conversationKey=m.conversationKey;
      by("gitReview").disabled=m.type==="running" || !conversationKey;
    }
    if (m.type==="runSettled") by("gitReview").disabled=!conversationKey;
    if (m.type==="gitReviewPreviewResult" && gapRequest && m.ticket===gapRequest.ticket) {
      gapRequest.receive(m);
      gapRequest=undefined;
      return;
    }
    if (m.type==="gitReviewPreviewResult" && dialog.open && subsetIds && m.ticket===subsetTicket) {
      const changed=!m.error && (m.selected!==subsetIds.length || m.files.some(item=>item.resetHunks));
      if (!confirmPanel.hidden && !confirmVisible.hidden) {
        // A deferred patch may only acquire a stamp in this smaller preview.
        // The confirmed ticket binds the run to that freshly read revision.
        const updated=changed || (!m.error && m.files.some(item=>item.selected &&
          !rows.some(row=>row.id===item.id && (!row.stamp || row.stamp===item.stamp) && subsetIds.includes(item.id))));
        confirmVisible.disabled=!!m.error || updated || !m.coverage?.hunks;
        const lead=by("gitReviewConfirmText").querySelector(".git-outgoing");
        if (lead) lead.textContent=m.error || (updated ? "Changes detected · Refresh" :
          "Outgoing · "+patchCount(m.files.filter(file=>file.selected && file.hunks))+" · "+m.coverage.hunks+
          (m.coverage.hunks===1 ? " hunk" : " hunks")+" · ~"+m.tokens.toLocaleString()+" input tokens");
        confirmedVisible=confirmVisible.disabled ? undefined : m;
        confirmVisible.textContent=m.error || (updated ? "Changes detected · Refresh" : !m.coverage?.hunks ? "No visible hunks" :
          "Review "+m.coverage.reviewed+" visible "+(m.coverage.reviewed===1?"patch":"patches")+" · ~"+m.tokens.toLocaleString()+" tokens");
        return;
      }
      replaceSelection.disabled=!!m.error || changed;
      runVisible.hidden=!!m.error || changed || !m.coverage?.hunks;
      if (!runVisible.hidden) {
        runVisible.textContent="Review "+(m.coverage.reviewed===1 ? "this patch" : "these "+m.coverage.reviewed+" patches");
        runVisible.focus({preventScroll:true});
      }
      by("gitReviewSubsetText").textContent=m.error || (changed ? "Changes detected. Refresh before replacing your selection." :
        "Visible preview · "+patchCount(m.files.filter(item=>item.selected))+" · "+m.coverage.hunks+(m.coverage.hunks===1 ? " hunk · " : " hunks · ")+
        (m.selected-m.coverage.reviewed)+" deferred · ~"+m.tokens.toLocaleString()+" input tokens. Selection unchanged.");
      if (!m.error && !changed) for (const file of m.files.filter(file=>file.selected)) {
        const line=document.createElement("div");
        const choice=rows.find(row=>row.id===file.id)?.parts.querySelector("[data-matching]");
        line.textContent=file.scope+" · "+file.path+(file.hunks?" · "+file.hunks+(file.hunks===1?" hunk":" hunks"):" · deferred");
        if (choice && requestedLocation?.id===file.id) {
          line.append(" · "+choice.dataset.matching+" in range");
          const narrow=document.createElement("button");
          narrow.type="button";
          narrow.textContent="Use matching hunks";
          narrow.onclick=()=>choice.click();
          line.append(" ",narrow);
        }
        by("gitReviewSubsetText").append(line);
      }
      return;
    }
    if (m.type==="gitReviewPreviewResult" && dialog.open && m.ticket===ticket) {
      if (m.error) {panel.hidden=true;status.textContent=m.error;history.disabled=false;}
      else if (m.revisions) {
        revisions.replaceChildren(new Option("Choose a local branch or recent commit",""),
          ...m.revisions.map(({branch,sha,subject})=>new Option([branch,sha.slice(0,12),subject].filter(Boolean).join(" · "),sha)));
        revisions.hidden=!m.revisions.length;
      }
      else showPreview(m);
      return;
    }
    if (m.type==="gitReviewLocation" && dialog.open && m.ticket===ticket) {
      if (m.error) {
        const entry=batches.find(batch=>String(batch.ticket)===history.value);
        if (entry) {
          entry.stale=true;
          updateHistory();
          history.value=String(entry.ticket);
        }
        status.textContent=m.error;
        const toggle=results.querySelector('[aria-controls="git-review-source-'+m.index+'"]');
        if (toggle?.getAttribute("aria-expanded")==="false") toggle.click();
        return;
      }
      if (back && !m.native) {
        returnScroll=results.scrollTop;
        back.hidden=false;
      }
      dialog.close();
      if (!m.native) document.dispatchEvent(new CustomEvent("open-source-location",{detail:m}));
      return;
    }
    if (m.type!=="gitReviewResult" || !dialog.open || m.ticket!==ticket) return;
    history.disabled=revisions.disabled=false;
    scope.disabled=ref.disabled=refresh.disabled=run.disabled=false;
    editing=true;
    run.textContent="Edit selection";
    if (m.error) {status.textContent=m.error;return;}
    const included=new Map((runningFiles || []).filter(file=>file.selected && file.hunks).map(file=>[file.id,file]));
    for (const row of rows) if (included.has(row.id)) row.done=!included.get(row.id).reason;
    showNextBatch();
    const stamps=new Map(rows.filter(row=>included.has(row.id)).map(row=>[row.id,row.stamp]));
    const entry={...m,stamps,batch:(batches[0]?.batch || 0)+1};
    batches.unshift(entry);
    if (batches.length>20) batches.pop();
    updateHistory();
    showFindings(entry);
  };
  function revisionLabel(m) {
    if (!m.head) return "Working tree";
    return m.target==="base" ? m.head.slice(0,12)+" vs "+m.resolved.slice(0,12) : m.head.slice(0,12);
  }
  function updateHistory() {
    history.disabled=false;
    history.hidden=!batches.length;
    history.replaceChildren(new Option("Previous results in this comparison",""),...batches.map(m=>
      new Option("Batch "+m.batch+" · "+revisionLabel(m)+" · "+m.findings.length+
        (m.findings.length===1 ? " finding" : " findings")+(m.stale ? " · Changes detected" : ""),String(m.ticket))));
  }
  function showFindings(m) {
    results.replaceChildren();
    history.value=String(m.ticket);
    const c=m.coverage;
    status.textContent="Batch "+m.batch+" · "+revisionLabel(m)+" · "+
      c.reviewed+" of "+c.changes+" file changes reviewed · "+c.hunks+" hunks · "+c.partial+" partial · "+m.model;
    if (c.hunks && !m.findings.length) status.textContent+=" · No verified findings.";
    status.textContent+=m.stale ? " · Outdated snapshot. Changes detected." : " · Review snapshot. Current files may differ.";
    let lastFile;
    for (const [i,f] of [...m.findings.entries()].sort(([,a],[,b])=>a.path.localeCompare(b.path) || a.line-b.line)) {
      if (m.findings.length>1 && lastFile!==f.path) {
        const heading=document.createElement("h3");
        lastFile=heading.textContent=f.path;
        results.append(heading);
      }
      const item=document.createElement("section"),summary=document.createElement("h3"),meta=document.createElement("div");
      const link=document.createElement("a"),scopeLabel=document.createElement("span"),toggle=document.createElement("button");
      const source=document.createElement("div");
      source.id="git-review-source-"+i;
      source.hidden=true;
      source.className="git-review-patch";
      toggle.type="button";
      toggle.setAttribute("aria-controls",source.id);
      function showDiff(visible) {
        source.hidden=!visible;
        toggle.setAttribute("aria-expanded",String(visible));
        toggle.textContent=visible ? "Hide diff" : "Show diff";
      }
      showDiff(false);
      toggle.onclick=()=>showDiff(source.hidden);
      for (const [index,text] of f.diff.split("\n").entries()) {
        const row=document.createElement("div"),code=document.createElement("code");
        row.className="git-review-line";
        const sign=text[0];
        if (sign==="+" || sign==="-" || sign===" ") {
          const gutter=document.createElement("span");
          gutter.textContent=sign;
          if (sign!== " ") row.classList.add(sign==="+" ? "diff-add" : "diff-remove");
          code.textContent=text.slice(1);
          row.append(gutter,code);
        } else {
          row.classList.add("diff-note");
          code.textContent=text;
          row.append(code);
        }
        if (index===f.offset) {
          row.classList.add("cited-line");
          row.title="Cited line "+f.line;
        }
        source.append(row);
      }
      summary.textContent=f.message;
      link.href="#"+source.id;
      link.title="Open current file at line "+f.line;
      link.textContent=f.path+":"+f.line;
      link.onclick=event=>{event.preventDefault();returnLink=link;post("openGitReviewLine",{ticket,index:i,batch:m.ticket});};
      scopeLabel.textContent=f.scope+" · "+f.side;
      meta.className="git-review-meta";
      meta.append(link,scopeLabel,toggle);
      const actions=document.createElement("div"), copy=document.createElement("button"), add=document.createElement("button");
      const label=document.createElement("label"), excerpt=document.createElement("input"), notice=document.createElement("span");
      actions.className="git-review-actions-row";
      excerpt.type="checkbox";
      label.append(excerpt,"Include diff");
      notice.setAttribute("role","status");
      copy.type=add.type="button";
      copy.textContent="Copy finding";
      add.textContent="Add to draft";
      const text=()=>link.textContent+" ("+scopeLabel.textContent+") · "+f.message+(excerpt.checked ? "\n"+f.diff : "");
      copy.onclick=async()=>{
        try {
          if (window.codefactory?.copyText) await window.codefactory.copyText(text());
          else await navigator.clipboard.writeText(text());
          notice.textContent="Copied.";
        } catch {notice.textContent="Clipboard unavailable. Select the finding to copy it.";}
      };
      add.onclick=()=>{
        const message=appendFinding(text());
        if (message) {notice.textContent=message;return;}
        dialog.close();
        by("prompt").focus();
      };
      actions.append(copy,add,label,notice);
      item.append(summary,meta,actions,source);
      results.append(item);
    }
    for (const item of c.details) {
      const row=document.createElement("p");
      row.textContent=item.path+" ("+item.scope+") · "+item.reason;
      results.append(row);
    }
  }
}

function inferenceHistory(by,desktop) {
  const selector=by("inferenceModel"), chart=by("inferenceChart");
  let failed=by("failedInferences");
  if (desktop) {
    const status=document.createElement("select");
    status.id=failed.id;
    status.setAttribute("aria-label","Call status");
    status.setAttribute("aria-controls","inferenceChart inferenceDebug");
    status.append(new Option("All statuses","all"),new Option("Failed only","failed"));
    failed.replaceWith(status);
    failed=status;
  }
  const order=desktop ? by("inferenceOrder") : null;
  const failureLink=desktop ? by("usageFailureLink") : null;
  const latest=desktop && by("latestInference");
  let matchingCalls, matchingTotals, pendingCall, previewSuccess=false;
  const failureSelector=desktop && by("failureCause");
  let cause="",intervening=[];
  function includesCause(call) {
    if (!cause) return true;
    const failure=call.failure;
    if (failure?.type==="caller_cancelled") return cause==="cancelled";
    if (failure?.type!=="provider") return cause==="unknown";
    return cause==="providers" || cause===(failure.httpStatus ? "HTTP "+failure.httpStatus : "provider");
  }
  function showCauses(groups=[]) {
    const control=by("usageCauses");
    control.hidden=!groups.length && !cause;
    if (control.hidden) return;
    const count=key=>groups.find(group=>group.key===key)?.calls || 0;
    const total=groups.reduce((sum,row)=>sum+row.calls,0);
    const providers=total-count("cancelled")-count("unknown");
    const labels={cancelled:"Cancellations",unknown:"Unknown failures",provider:"Other provider failures"};
    by("failureCounts").textContent=providers+" provider failures · "+count("cancelled")+" cancellations · "+count("unknown")+" unknown";
    const choices=[new Option("Every failure ("+total+")",""),new Option("Provider failures ("+providers+")","providers")];
    for (const group of groups) {
      const details=[(labels[group.key] || group.key)+" ("+group.calls+")"];
      for (const row of group.costs) details.push((row.estimated ? "≈ " : "")+row.currency+" "+row.amount.toLocaleString(undefined,{maximumSignificantDigits:6}));
      if (group.unpriced) details.push(group.unpriced+" unpriced");
      choices.push(new Option(details.join(" · "),group.key));
    }
    if (cause && !choices.some(option=>option.value===cause)) choices.push(new Option((labels[cause] || cause)+" (0)",cause));
    failureSelector.replaceChildren(...choices);
    failureSelector.value=cause;
    failureSelector.title=failureSelector.selectedOptions[0].textContent;
  }
  function routing(call) {
    const failure=call.failure, decision=failure?.fallbackDecision;
    const reasons={next_candidate:"Routing continued to the next candidate.",no_eligible_backup:"No backup was eligible.",
      non_retryable:"The error stopped retries.",cancelled:"Cancellation stopped routing.",fixed_model:"Routing stayed on the requested model.",
      no_remaining_candidates:"No candidates remained.",partial_response:"A partial response stopped fallback.",
      continuation_failed:"The continuation failed.",budget_declined:"The budget prevented another attempt.",
      resume_with_backup:"Work resumed on a backup.",resume_same_model:"Work resumed on the same model.",
      compact_and_retry:"Routing requested compaction and a retry.",user_steered:"A new instruction changed the request.",
      retry_smaller_tool_call:"Routing requested a smaller tool call.",tool_retry_exhausted:"Tool retries ran out.",
      retry_empty_output:"Routing retried the empty reply.",empty_output_retry_exhausted:"Retries for an empty reply ran out."};
    return [reasons[decision?.reason] || "Routing decision unknown.",
      failure?.retryable===true ? "Retry eligible" : failure?.retryable===false ? "Not retryable" : "Retry eligibility unknown",
      Number.isInteger(decision?.remainingCandidates) ? "Candidates remaining "+decision.remainingCandidates : "Remaining candidates unknown"].join(" · ");
  }
  function showIntervening() {
    const details=by("interveningCalls");
    details.hidden=!intervening.length;
    details.open=false;
    details.querySelector("summary").textContent=intervening.length+(intervening.length===1 ? " intervening call" : " intervening calls");
    details.querySelector("ol").replaceChildren(...intervening.map(text=>{
      const item=document.createElement("li");item.textContent=text;return item;
    }));
  }
  function showTotals(totals,reasons) {
    if (!desktop) return;
    showCauses(reasons);
    const copy=by("copyMatchingCalls");
    copy.hidden=!totals;
    copy.disabled=!totals?.calls;
    if (totals) copy.textContent="Copy "+number(totals.calls)+" matching "+(totals.calls===1 ? "call" : "calls");
    matchingTotals=totals;
    matchingCalls=totals?.calls;
    const text=by("matchingUsage");
    text.hidden=!totals;
    if (!totals) return;
    const details=[number(totals.calls)+" matching "+(totals.calls===1 ? "call" : "calls"),
      number(totals.failed)+" failed",number(totals.tokens)+" tokens"+(totals.missingTokens ? " (partial)" : "")];
    details.push((totals.calls-totals.missingTokens)+" of "+totals.calls+" token reports",(totals.calls-totals.unpriced)+" of "+totals.calls+" priced");
    for (const group of totals.costs) details.push((group.estimated ? "≈ " : "")+group.currency+" "+
      group.amount.toLocaleString(undefined,{maximumSignificantDigits:6}));
    if (totals.unpriced) details.push(number(totals.unpriced)+" unpriced");
    if (Number.isFinite(totals.medianMs)) {
      const seconds=ms=>(ms/1000).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:3})+" s";
      details.push("Summed call time "+seconds(totals.durationMs),"median "+seconds(totals.medianMs));
    }
    if (totals.missingDuration) details.push(number(totals.missingDuration)+" missing duration");
    text.title="Recorded call times are added together and can overlap. Elapsed conversation time may differ.";
    text.textContent=details.join(" · ");
  }
  let rankStart,rankedCount,rankPrevious,ledgerSize,currencyList;
  function canAdvancePage() {
    if (order?.value) return !!rankPrevious;
    return !!back.length || (!selector.value && !failedOnly && Number.isSafeInteger(cursor) && cursor<ledgerSize);
  }
  function nextPageCursor() {
    if (order?.value) return rankPrevious;
    if (back.length) return back.at(-1);
    return cursor+100>=ledgerSize ? undefined : cursor+100;
  }
  function updateOrders() {
    if (!order?.options) return;
    const currencies=(cost?.currencies || []).map(group=>group.currency).sort();
    const key=currencies.join(",");
    if (currencyList===key) return;
    currencyList=key;
    const previous=order.value;
    while (order.options.length>3) order.remove(3);
    for (const currency of currencies) {
      const label=currencies.length>1 ? "Most expensive · "+currency : "Most expensive";
      order.add(new Option(label,"cost:"+currency));
    }
    if (!currencies.length) {
      const unknown=new Option("Most expensive (no prices)","unpriced");
      unknown.disabled=true;
      order.add(unknown);
    }
    if (previous.startsWith("cost:") && currencies.includes(previous.slice(5))) order.value=previous;
  }
  const groups=[["read","Cache read"],["write","Cache write"],["input","Uncached input"],["output","Output"],["unclassified","Unclassified"]];
  const modelKey=model => model == null ? "unknown" : "model:"+model;
  const number=value=>Number.isFinite(value)?value.toLocaleString():"unreported";
  function numericTokens(call) {
    const derived=call.usage?.inputTokens+call.usage?.outputTokens;
    return call.usage?.totalTokens ?? (Number.isSafeInteger(derived) ? derived : undefined);
  }
  function tokens(call) { return number(numericTokens(call)); }
  let baseline, onSelectionChange, showPercentage=false, folded=false, swapCall, swapping;
  let showTokenDetails=false, showMissing=false, comparingFailure, clearedMarks, removedId, successPair;
  const marked=new Map();
  function markControls(call) {
    const action=by("markForExport");
    action.hidden=!call;
    action.setAttribute("aria-pressed",String(marked.has(call?.index)));
    action.textContent=marked.has(call?.index) ? "Unmark #"+call.index : "Mark for export";
    by("exportMarksCount").hidden=!marked.size;
    const hidden=[...marked.values()].filter(outsideFilter).length;
    by("exportMarksCount").textContent=marked.size+" marked · "+(marked.size-hidden)+" matching · "+hidden+" outside filter";
    action.title="Add or remove this call from the set available under Export calls";
    action.onclick=()=>{
      clearedMarks=undefined;
      if (marked.has(call.index)) marked.delete(call.index);
      else marked.set(call.index,call);
      compare(call);
      onSelectionChange?.(marked.size ? "marked" : "matching");
    };
  }
  function compare(call) {
    const pin=by("pinCall"), comparison=by("callComparison");
    if (desktop && !successPair) by("interveningCalls").hidden=true;
    if (desktop && successPair) {
      const note=by("callNotice");
      if (call && baseline && call.index!==baseline.index &&
          successPair.includes(call.index) && successPair.includes(baseline.index)) {
        note.textContent="Calls #"+successPair.join(" and #")+" · May be different requests.";
      } else {
        successPair=undefined;
        by("interveningCalls").hidden=true;
        if (/May be (a different request|different requests)\.$/.test(note.textContent)) note.textContent="";
      }
    }
    pin.hidden=!call && !baseline;
    pin.textContent=baseline ? "Unpin #"+baseline.index : call ? "Pin" : "Pin call";
    pin.setAttribute("aria-label",baseline ? pin.textContent : call ? "Pin call #"+call.index : "Pin call");
    pin.title=baseline ? "Clear comparison" : "Pin the selected call, then choose another one to compare";
    pin.onclick=()=>{
      pendingPin=undefined;
      baseline=baseline ? undefined : call;
      compare(call); editActions(); onSelectionChange?.();
    };
    if (desktop) markControls(call);
    for (const bar of chart.children) {
      const index=Number(bar.dataset.index);
      if (desktop && chart.dataset.layout==="chart") {
        bar.querySelector(".export-check")?.remove();
        bar.toggleAttribute("data-marked",marked.has(index));
        if (marked.has(index)) {
          const check=document.createElement("span");
          check.className="export-check";
          check.textContent="✓";
          bar.append(check);
        }
        bar.setAttribute("aria-label",bar.title+(marked.has(index) ? " · Marked for export" : ""));
      }
      if (desktop && chart.dataset.layout==="rows") {
        const labels=[baseline?.index===index && "Pinned",selected===index && "Selected",marked.has(index) && "Marked"].filter(Boolean);
        bar.querySelector(".call-role")?.remove();
        if (labels.length) {
          const label=document.createElement("small");
          label.className="call-role";
          label.textContent=labels.join(" · ");
          bar.firstElementChild.append(label);
        }
        bar.setAttribute("aria-label",[bar.title,"Tokens "+bar.children[3].textContent,...labels].join(" · "));
      }
      if (baseline && index===baseline.index) {
        bar.dataset.pinned="true";
        bar.setAttribute("aria-description","Pinned for comparison");
      } else if (bar.dataset.pinned) {
        delete bar.dataset.pinned;
        bar.removeAttribute("aria-description");
      }
    }
    // The pin stays in call navigation, independent of the comparison layout.
    comparison.replaceChildren();
    comparison.hidden=!baseline || !call;
    if (comparison.hidden) return;
    if (baseline.index===call.index) {
      comparison.textContent="Call #"+baseline.index+" pinned. Choose another call to compare.";
      return;
    }
    const rows=[], complete=[], unreported=[];
    function relative(a,b) {
      if (!Number.isFinite(a)) return Number.isFinite(b) ? "Unreported by #"+baseline.index : "Both unreported";
      if (!Number.isFinite(b)) return "Unreported by #"+call.index;
      if (!a) return "Zero baseline";
      return ((b-a)/a).toLocaleString(undefined,{style:"percent",maximumFractionDigits:2,signDisplay:"exceptZero"});
    }
    function row(name,a,b,difference,percentage="",heading=false,hidden=false) {
      const fields=[name,a,b,difference];
      complete.push([...fields,percentage].join("\t"));
      if (hidden) return;
      rows.push((showPercentage ? [...fields,percentage] : fields).join("\t"));
      for (const text of fields) {
        const cell=document.createElement(heading ? "strong" : "span");
        cell.textContent=text;
        if (desktop && heading && comparison.children.length===1 && outsideFilter(baseline)) {
          const badge=document.createElement("small");
          badge.className="outside-filter";
          badge.textContent="Outside filter · "+(selector.value && modelKey(baseline.model)!==selector.value ?
            (baseline.model || "Unattributed")+" ≠ "+selector.selectedOptions[0].textContent :
            failedOnly && baseline.status!=="failed" ? "Failed only" : order.selectedOptions[0].textContent);
          cell.append(badge);
        }
        if (desktop && heading && comparison.children.length===3) {
          cell.textContent=showPercentage ? "Change vs pinned" : "Selected − pinned";
          const direction=document.createElement("small");
          direction.className="comparison-direction";
          direction.textContent=showPercentage ? "% vs #"+baseline.index : "#"+call.index+" − #"+baseline.index;
          cell.append(direction);
        }
        if (desktop && name==="Model" && [1,2].includes(comparison.children.length%4)) {
          cell.title=text;
          cell.tabIndex=0;
        }
        if (desktop && !heading && comparison.children.length%4===3) {
          cell.className=percentage && difference!=="Unknown" ? "numeric-change" : "category-change";
          if (difference==="—") cell.setAttribute("aria-label","Unchanged");
        }
        comparison.append(cell);
      }
      if (percentage && !heading && showPercentage) {
        const value=document.createElement("small");
        value.className="relative";
        value.textContent=percentage;
        comparison.lastElementChild.append(value);
      }
    }
    const delta=(a,b,unit="")=>Number.isFinite(a) && Number.isFinite(b) ?
      (b-a).toLocaleString(undefined,{signDisplay:"exceptZero",maximumSignificantDigits:6})+unit : "Unknown";
    function toggleFold() {
      const button=document.createElement("button");
      button.type="button";
      button.className="comparison-fold";
      button.title=folded ? "Expand comparison" : "Collapse comparison";
      button.setAttribute("aria-label",button.title);
      button.textContent=(folded ? "▸" : "▾")+" Compare calls";
      button.setAttribute("aria-expanded",String(!folded));
      button.onclick=()=>{
        folded=!folded;
        compare(call);
        comparison.querySelector(".comparison-fold")?.focus({preventScroll:true});
      };
      return button;
    }
    if (desktop && folded) {
      const strip=document.createElement("div");
      strip.className="call-actions";
      strip.append(toggleFold(),"Pinned #"+baseline.index+" → #"+call.index+" · Tokens "+
        delta(numericTokens(baseline),numericTokens(call)));
      comparison.append(strip);
      return;
    }
    row("Call","Pinned #"+baseline.index,"Selected #"+call.index,"Change","Change vs pinned",true);
    const outcome=value=>value ? value.charAt(0).toUpperCase()+value.slice(1) : "Unknown";
    row("Outcome",baseline.status || "Unknown",call.status || "Unknown",baseline.status===call.status ? "—" :
      outcome(baseline.status)+" → "+outcome(call.status));
    if (desktop && (baseline.status==="failed" || call.status==="failed")) {
      const why=row=>row.status!=="failed" ? "No failure" : row.failure?.type==="caller_cancelled" ? "Cancelled by caller" :
        row.failure?.httpStatus ? "HTTP "+row.failure.httpStatus : row.failureSummary || "Unknown";
      const from=why(baseline), to=why(call);
      row("Failure reason",from,to,from===to ? "—" : from+" → "+to);
    }
    row("Model",baseline.model || "Unattributed",call.model || "Unattributed",baseline.model===call.model ? "—" : "Changed");
    if (baseline.model!==call.model) {
      const description="Model changed from "+(baseline.model || "Unattributed")+" to "+(call.model || "Unattributed");
      const change=comparison.children[comparison.children.length-1];
      change.title=description;
      change.setAttribute("aria-label",description);
      change.tabIndex=0;
    }
    row("Tokens",tokens(baseline),tokens(call),delta(numericTokens(baseline),numericTokens(call)),relative(numericTokens(baseline),numericTokens(call)));
    if (desktop) {
      const metric=(label,a,b)=>{
        const missing=!Number.isFinite(a) && !Number.isFinite(b);
        if (missing) unreported.push(label);
        row(label,number(a),number(b),delta(a,b),relative(a,b),false,!showTokenDetails || missing && !showMissing);
      };
      for (const [label,key] of [["Recorded input","inputTokens"],["Output","outputTokens"],
          ["Cache read","cachedInputTokens"],["Cache write","cacheWriteTokens"]])
        metric(label,baseline.usage?.[key],call.usage?.[key]);
      const uncached=item=>item.tokenMix?.inputReported ? item.tokenMix.input : undefined;
      metric("Uncached input",uncached(baseline),uncached(call));
    }
    const values=[baseline.durationMs,call.durationMs];
    const seconds=values.some(ms=>ms>=1000);
    const precision=seconds ? 3 : 0;
    const time=(ms,change=false)=>Number.isFinite(ms) ?
      (seconds ? ms/1000 : ms).toLocaleString(undefined,{minimumFractionDigits:precision,maximumFractionDigits:precision,
        signDisplay:change ? "exceptZero" : "auto"}) : change ? "Unknown" : "Not recorded";
    row(seconds ? "Duration (s)" : "Duration (ms)",time(values[0]),time(values[1]),time(values[1]-values[0],true),relative(...values));
    for (const [i,ms] of [...values,values[1]-values[0]].entries()) {
      if (Number.isFinite(ms)) comparison.children[comparison.children.length-3+i].title=ms+" ms";
    }
    const a=baseline.cost,b=call.cost;
    if (a?.currency && a.currency===b?.currency && Number.isFinite(a.amount) && Number.isFinite(b.amount)) {
      const sharedSource=a.source && a.source===b.source;
      const amount=cost=>cost.amount.toLocaleString(undefined,{maximumSignificantDigits:6})+
        (!sharedSource ? " "+(cost.source || "unknown basis") : "");
      row("Cost ("+a.currency+")"+(!desktop && sharedSource ? " · "+a.source : ""),amount(a),amount(b),delta(a.amount,b.amount),relative(a.amount,b.amount));
      for (const [i,cost] of [a,b].entries()) comparison.children[comparison.children.length-3+i].title=cost.currency+" "+cost.amount;
      if (desktop && sharedSource) {
        const note=document.createElement("small");
        note.textContent="Both costs "+a.source+" in "+a.currency;
        rows.push(note.textContent+"\t".repeat(showPercentage ? 4 : 3));
        complete.push(note.textContent+"\t".repeat(4));
        comparison.append(note);
      }
    } else {
      row("Cost",callCost(baseline),callCost(call),a?.currency && b?.currency && a.currency!==b.currency ? "Different currencies" : "Unknown",
        !Number.isFinite(a?.amount) ? "No baseline" : "Unavailable");
    }
    if (desktop) {
      const actions=document.createElement("div"), copy=document.createElement("button"), toggle=document.createElement("button");
      actions.className="call-actions";
      copy.type=toggle.type="button";
      copy.textContent="Copy comparison";
      copy.onclick=async()=>{
        try {
          await window.codefactory.copyText(rows.join("\n"));
          copy.textContent="Comparison copied";
        } catch {copy.textContent="Copy failed · Retry";}
      };
      toggle.textContent="% vs pinned";
      toggle.title="Show percentage change from the pinned call alongside each absolute change";
      toggle.setAttribute("aria-pressed",String(showPercentage));
      toggle.onclick=()=>{
        showPercentage=!showPercentage;
        compare(call);
        comparison.querySelector(".call-actions [aria-pressed]").focus({preventScroll:true});
      };
      const swap=document.createElement("button");
      swap.type="button";
      swap.textContent="Swap calls";
      swap.title=outsideFilter(baseline) ? "Open the pinned call temporarily outside this filter" : "Make the selected call the baseline";
      swap.onclick=()=>swapCall(call,baseline);
      const tokens=document.createElement("button");
      tokens.type="button";
      tokens.id="compareCallTokens";
      tokens.textContent=showTokenDetails ? "Hide token details" : "Token details";
      tokens.title="Cache reads, writes and uncached input break down recorded input. Missing counts remain unreported.";
      tokens.setAttribute("aria-expanded",String(showTokenDetails));
      tokens.onclick=()=>{
        showTokenDetails=!showTokenDetails;
        compare(call);
        by("compareCallTokens").focus();
      };
      const all=document.createElement("button");
      all.type="button";
      all.textContent="Copy all metrics";
      all.title="Include percentage changes and all token categories";
      all.onclick=async()=>{
        try { await window.codefactory.copyText(complete.join("\n"));all.textContent="All metrics copied"; }
        catch { all.textContent="Copy failed · Retry"; }
      };
      if (showTokenDetails && unreported.length) {
        const missing=document.createElement("button");
        missing.type="button";
        missing.id="unreportedTokens";
        missing.textContent=showMissing ? "Hide unreported" : "Unreported by both · "+unreported.length;
        missing.title=unreported.join(", ");
        missing.setAttribute("aria-expanded",String(showMissing));
        missing.onclick=()=>{showMissing=!showMissing;compare(call);by("unreportedTokens").focus();};
        comparison.append(missing);
      }
      comparison.prepend(toggleFold());
      const copies=document.createElement("details"), title=document.createElement("summary");
      title.textContent="Copy";
      copies.append(title,copy,all);
      actions.append(swap,toggle,tokens,copies);
      const summary=document.createElement("div");
      summary.className="comparison-summary";
      summary.textContent="Pinned #"+baseline.index+" → Selected #"+call.index+" · Tokens "+
        delta(numericTokens(baseline),numericTokens(call))+(outsideFilter(baseline) ? " · Pin outside filter" : "");
      const restore=document.createElement("button");
      restore.type="button";
      restore.textContent="All metrics";
      restore.onclick=()=>{
        comparison.classList.add("metrics-open");
        comparison.querySelector(".comparison-fold")?.focus();
      };
      summary.append(" ",restore);
      comparison.append(actions,summary);
    }
    if (desktop && priorJump?.replaced && priorJump.replaced!==call.index) {
      const row=document.createElement("div"), restore=document.createElement("button");
      row.className="replacement";
      restore.type="button";
      restore.textContent="Restore";
      restore.onclick=()=>by("returnToCalls").click();
      row.append("#"+call.index+" replaced #"+priorJump.replaced+" in this view",restore,
        "Original #"+priorJump.comparison.baseline.index+" → #"+priorJump.replaced+" · Active #"+baseline.index+" → #"+call.index);
      comparison.prepend(row);
    }
    const outside=outsideFilter(baseline);
    if (outside || !page.some(item=>item.index===baseline.index)) {
      const inspect=document.createElement("button"), detail=document.createElement("div");
      inspect.type="button";
      detail.id="pinnedCallDetails";
      detail.hidden=true;
      detail.textContent=describe(baseline)+" · "+number(numericTokens(baseline))+" tokens";
      inspect.setAttribute("aria-controls",detail.id);
      function toggle(open) {
        detail.hidden=!open;
        inspect.setAttribute("aria-expanded",String(open));
        inspect.textContent="Pinned #"+baseline.index+(outside ? " is outside this filter" : " is on another page")+" · "+(open?"Close details":"Inspect");
        if (open) detail.scrollIntoView({block:"nearest"});
      }
      inspect.onclick=()=>toggle(detail.hidden);
      toggle(false);
      comparison.append(inspect,detail);
    }
  }
  function outsideFilter(call) {
    const sort=order?.value;
    return selector.value && modelKey(call.model)!==selector.value || failedOnly && (call.status!=="failed" || !includesCause(call)) ||
      sort==="duration" && !Number.isFinite(call.durationMs) || sort==="tokens" && !Number.isFinite(numericTokens(call)) ||
      sort?.startsWith("cost:") && call.cost?.currency!==sort.slice(5);
  }
  function callCost(call,includeSource=true) {
    if (!Number.isFinite(call.cost?.amount)) return "Unknown";
    const amount=call.cost.currency+" "+call.cost.amount.toLocaleString(undefined,{maximumSignificantDigits:6});
    return includeSource && call.cost.source ? amount+" "+call.cost.source : amount;
  }
  function breakdown(usage,mix,includeUnclassified) {
    if (desktop && includeUnclassified && !usage) return {text:"Tokens not reported",missing:"No usage recorded"};
    const values=[usage?.cachedInputTokens,usage?.cacheWriteTokens,mix?.inputReported ? mix.input : undefined,usage?.outputTokens];
    const inputRemainder=desktop && includeUnclassified && isInputRemainder(usage,mix);
    if (includeUnclassified) values.push(mix?.unclassified);
    const reported=[], missing=[];
    for (const [i,value] of values.entries()) {
      const label=inputRemainder && groups[i][0]==="unclassified" ? "Input (breakdown unavailable)" : groups[i][1];
      if (Number.isFinite(value) || !desktop) reported.push(label+" "+number(value));
      else missing.push(label);
    }
    if (desktop && includeUnclassified && usage) {
      const accounted=values.reduce((sum,n)=>sum+(Number.isFinite(n) ? n : 0),0);
      const derived=usage.inputTokens+usage.outputTokens;
      const total=usage.totalTokens ?? (Number.isSafeInteger(derived) ? derived : undefined);
      const matches=Number.isFinite(total) && total===accounted;
      const notices=[];
      const included=matches && Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens) && derived===total;
      if (included && inputRemainder && !mix.read && !mix.write) {
        return {text:"Input "+number(usage.inputTokens)+" · Output "+number(usage.outputTokens),
          included,note:"Cache breakdown unavailable",missing:missing.join(", ")};
      }
      if (inputRemainder && (mix.read || mix.write)) {
        notices.push("Input includes the cache counts shown");
      } else if (Number.isFinite(usage.inputTokens)) {
        notices.push(included ? "Includes "+number(usage.inputTokens)+" recorded input tokens" :
          "Recorded input "+number(usage.inputTokens)+" · Separate provider count");
      } else if (mix?.unclassified) notices.push("Input count unavailable.");
      if (Number.isFinite(total) && !matches) notices.push("Breakdown "+number(accounted)+" differs from total "+number(total)+".");
      if (Number.isFinite(total) && Number.isFinite(derived) && total!==derived)
        notices.push("Input and output sum to "+number(derived)+", not the recorded total "+number(total)+".");
      if (mix?.unclassified && (!Number.isFinite(usage.inputTokens) || mix.inputReported))
        notices.push("The recorded total exceeds the classified breakdown.");
      return {text:reported.join(" + ")+(matches && reported.length ? " = "+number(total)+" tokens" : ""),
        included,note:notices.join(" · "),missing:missing.join(", ")};
    }
    return {text:reported.join(" · "),note:"",missing:missing.join(", ")};
  }
  function duration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "Not recorded";
    return ms < 1000 ? number(ms)+" ms" : (ms/1000).toLocaleString(undefined,{maximumFractionDigits:2})+" s";
  }
  let cost, page=[], selected, cursor, earlier, back=[], currentModels, failedOnly=false, loadingFilter=false;
  // Retain navigation only. Request bodies and provider records are fetched
  // again with the current conversation key and the normal ticket checks.
  const views=new Map();
  let activeKey, priorFailures, priorJump, restoring, lastScroll, lookup, pendingPin, filteredPages, retainSelection, retaining, keep;
  function editActions() {
    const id=by("callNumber").valueAsNumber, pin=by("findAndPinCall");
    const editing=!by("findCall").hidden;
    by("cancelCallEdit").hidden=!editing;
    const invalid=editing && (!Number.isSafeInteger(id) || id<1 || (ledgerSize!=null && id>ledgerSize));
    by("findCall").disabled=invalid;
    by("callNumber").setAttribute("aria-invalid",String(invalid));
    by("firstRecordedCall").hidden=by("lastRecordedCall").hidden=!invalid || !ledgerSize;
    if (invalid) {
      by("callNotice").textContent=ledgerSize ? "Enter a call from 1 to "+ledgerSize+"." : "Enter a positive call number.";
      by("firstRecordedCall").textContent="First · #1";
      by("lastRecordedCall").textContent="Last · #"+ledgerSize;
    }
    pin.hidden=!editing || !!baseline || invalid;
    if (!pin.hidden) pin.textContent="Go and pin #"+id;
  }
  let loadedFilters;
  function remember() {
    return {selected,cursor,back:[...back],model:selector.value,order:order?.value,failedOnly,cause,
      scroll:chart.clientWidth ? {left:chart.scrollLeft,top:chart.scrollTop} : lastScroll,
      debug:by("inferenceDebug").open};
  }
  function restore(view) {
    restoring=view;
    if (view.model && !Array.from(selector.options || []).some(item=>item.value===view.model))
      selector.add(new Option(view.model==="unknown" ? "Unattributed" : view.model.slice(6),view.model));
    selector.value=view.model;
    if (order) order.value=view.order;
    failedOnly=view.failedOnly;
    cause=view.cause || "";
    back=[...view.back];
    cursor=view.cursor;
    selected=view.selected;
    by("inferenceDebug").open=view.debug;
  }
  function clearLookup() {
    if (!desktop) return;
    by("revealCall").hidden=true;
    by("callNotice").textContent="";
    by("revealCall").onclick=null;
    lookup=pendingPin=filteredPages=swapping=retaining=comparingFailure=pendingCall=undefined;
    previewSuccess=false;
    by("successPreview").hidden=true;
    by("filterSelectionNotice").textContent="";
  }
  function showDestination(temporary=false) {
    const button=by("returnToCalls");
    if (!priorJump || temporary) {
      // Only a second, temporary detour needs its own return point.
      const previous=priorJump && {...priorJump,previous:undefined};
      priorJump={...remember(),priorFailures,previous};
      const count=chart.dataset.matchingCount;
      const noun=failedOnly ? count==="1" ? "failure" : "failures" : count==="1" ? "result" : "results";
      button.textContent="Back to "+(count ? count+" " : "")+noun+(selected ? " · #"+selected : "");
      button.title=[selector.selectedOptions?.[0]?.textContent || "All models",failedOnly ? "Failed" : "All statuses",
        order.selectedOptions?.[0]?.textContent || "Chronological"].join(" · ");
      by("callDestination").textContent=button.title;
      priorJump.label=button.textContent;
      priorJump.title=button.title;
    }
    button.hidden=false;
  }
  function clearJump() {
    if (!desktop) return;
    clearLookup();
    by("returnToCalls").hidden=true;
    by("callNumber").value="";
    priorJump=undefined;
  }
  if (desktop) chart.addEventListener("scroll",()=>{
    if (chart.clientWidth) lastScroll={left:chart.scrollLeft,top:chart.scrollTop};
  });
  const single=desktop && by("singleInference");
  function showBreakdown(expanded) {
    const toggle=by("toggleInferenceBreakdown");
    toggle.setAttribute("aria-expanded",String(expanded));
    toggle.textContent=expanded ? "Hide breakdown" : "Show breakdown";
    by("inferenceHistoryFull").hidden=!single.hidden && !expanded;
  }
  if (single) by("toggleInferenceBreakdown").onclick=()=>showBreakdown(by("inferenceHistoryFull").hidden);
  function singleCall(call) {
    if (!single) return;
    if (single.hidden !== !call) {
      single.hidden=!call;
      by(call ? "toggleInferenceBreakdown" : "inferenceDetails").before(by("inferenceFailure"));
      showBreakdown(false);
    }
    if (!call) return;
    fillCallFields("singleInference",call);
  }
  function fillCallFields(prefix,call) {
    by(prefix+"Model").textContent=call.model || "Unattributed";
    by(prefix+"Status").textContent=call.status || "Not recorded";
    by(prefix+"Duration").textContent=duration(call.durationMs);
    by(prefix+"Tokens").textContent=tokens(call);
    const selectedCall=prefix==="selectedInference";
    if (selectedCall) {
      const source=Number.isFinite(call.cost?.amount) && call.cost.source;
      by("selectedInferenceCostLabel").textContent=source ? "Cost · "+source : "Cost";
    }
    by(prefix+"Cost").textContent=callCost(call,!selectedCall);
  }
  function describe(call) {
    const mix=breakdown(call.usage,call.tokenMix,true);
    return ["Call "+call.index,call.model || "Unattributed",call.kind,call.status,"Duration: "+duration(call.durationMs),
      mix.text,mix.note,Number.isFinite(call.cost?.amount) ? call.cost.currency+" "+call.cost.amount+" "+call.cost.source : "Cost unknown"].filter(Boolean).join(" · ");
  }
  function select(call) {
    selected=call?.index;
    for (const button of chart.children) {
      const current=Number(button.dataset.index)===selected;
      button.tabIndex=current?0:-1;
      button.setAttribute("aria-pressed",String(current));
      if (current) {
        const bounds=chart.getBoundingClientRect(), bar=button.getBoundingClientRect();
        if (bar.right>bounds.right) chart.scrollLeft+=bar.right-bounds.right;
        else if (bar.left<bounds.left) chart.scrollLeft+=bar.left-bounds.left;
      }
    }
    const mix=breakdown(call?.usage,call?.tokenMix,true);
    if (swapping && selected===swapping.to) {
      baseline=swapping.from;
      swapping=undefined;
    }
    if (desktop) {
      if (call && call.index===pendingPin) {
        baseline=call;
        pendingPin=undefined;
      }
      compare(call);
      const success=by("compareSuccess");
      success.hidden=call?.status!=="failed";
      success.title=call?.model ? "Find the first later successful call on "+call.model+". It may be a different request." : "A recorded model is required";
      success.disabled=!call?.model;
      by("currentCall").textContent=call ? "Selected #"+call.index : "";
      onSelectionChange?.();
      const position=page.indexOf(call), ranked=!!order.value;
      const input=by("callNumber");
      if (document.activeElement!==input || by("findCall").hidden || input.valueAsNumber===selected) {
        input.value=selected ?? "";
        by("findCall").hidden=true;
      }
      editActions();
      const summaryRow=currentModels?.find(m=>modelKey(m.model)===selector.value) ?? cost;
      const total=ranked ? rankedCount : failedOnly ? matchingCalls ?? summaryRow?.failedCalls : summaryRow?.calls;
      chart.dataset.matchingCount=total || "";
      // Chronological pages load newest first, in complete blocks of 100 matches.
      const place=ranked ? rankStart+position : !selector.value && !failedOnly && ledgerSize!=null ?
        // Imported totals do not correspond to a visible call. Avoid reporting a misleading rank.
        (total===ledgerSize ? call?.index : undefined) : total-back.length*100-page.length+position+1;
      chart.dataset.firstMatch=place>0 && place<=total ? String(place-position) : "";
      by("callTotal").textContent=call && total && place>0 && place<=total ?
        (ranked || failedOnly || selector.value || call.index!==place ? "Match "+number(place)+" " : "")+"of "+number(total) : "";
      by("previousCall").disabled=!call || (position===0 && (ranked ? !canAdvancePage() : earlier==null));
      by("nextCall").disabled=!call || (position===page.length-1 && (ranked ? earlier==null : !canAdvancePage()));
      by("previousCall").title=by("previousCall").disabled ? "No earlier result in this view" : "Previous matching call";
      by("nextCall").title=by("nextCall").disabled ? "No further result in this view" : "Next matching call";
      const fields=by("selectedInference");
      fields.hidden=!call || !single.hidden || chart.dataset.layout==="rows";
      const label=call && ["Call "+call.index,call.kind].filter(Boolean).join(" · ");
      if (!fields.hidden) {
        by("selectedInferenceHeading").textContent="Call "+call.index;
        by("selectedInferenceType").textContent=call.kind ? "Type · "+call.kind : "";
        by("selectedInferenceStatus").dataset.state=call.status || "";
        fillCallFields("selectedInference",call);
      }
      const details=by("inferenceDetails");
      details.textContent=call ? [fields.hidden && label,mix.text].filter(Boolean).join(" · ") : "";
      if (call && mix.note) {
        const input=document.createElement("small");
        input.textContent=mix.note;
        if (mix.included) input.className="included-input";
        details.append(input);
      }
      const row=currentModels?.find(m=>modelKey(m.model)===selector.value) ?? cost;
      const aggregate=row?.calls ? breakdown(row.tokens,row.tokenMix,false).missing : "";
      const missing=call ? mix.missing : "";
      const note=missing && missing===aggregate ? "Totals and selected call: "+missing :
        [aggregate && "Totals: "+aggregate,missing && "Call "+call.index+": "+missing].filter(Boolean).join(". ");
      by("inferenceMissingDetail").textContent=note;
      by("inferenceMissing").hidden=!note;
    } else by("inferenceDetails").textContent=call ? describe(call) : "";
    by("inferenceFailureReason").textContent=call?.failureSummary ?? "";
    by("inferenceFailure").hidden=call?.status!=="failed";
    if (desktop && call?.status==="failed") {
      const reason=by("inferenceFailureReason"), copy=by("copyFailure");
      reason.textContent=[reason.textContent,routing(call)].filter(Boolean).join(" · ");
      copy.textContent="Copy failure details";
      const diagnostic=["Call #"+call.index,call.model || "Unattributed",reason.textContent].join(" · ");
      copy.onclick=async()=>{
        try {await window.codefactory.copyText(diagnostic);if (selected===call.index) copy.textContent="Copied failure details";}
        catch {if (selected===call.index) copy.textContent="Retry copy";}
      };
    }
    by("inferenceDebug").hidden=!call;
    by("inferenceJson").textContent=call ? JSON.stringify(call,null,2) : "";
  }
  function draw() {
    updateOrders();
    const ranked=!!order?.value;
    if (currentModels!==cost?.models) {
      const previous=selector.value;
      currentModels=cost?.models;
      selector.replaceChildren(new Option("All models",""),...(currentModels || []).map(m=>new Option(m.model || "Unattributed",modelKey(m.model))));
      if (currentModels?.some(m=>modelKey(m.model)===previous)) selector.value=previous;
    }
    if (desktop) selector.title=selector.selectedOptions?.[0]?.textContent || "All models";
    const row=currentModels?.find(m=>modelKey(m.model)===selector.value) ?? cost;
    singleCall(cost?.calls===1 && page.length===1 && earlier==null && cursor==null && !failedOnly && !selector.value ? page[0] : null);
    const failedCount=row?.failedCalls ?? 0;
    if (failureLink) {
      const failures=cost?.failedCalls ?? 0;
      failureLink.hidden=!failures;
      const label="View "+number(failures)+(failures===1 ? " failed call" : " failed calls");
      by("usageFailureCount").textContent=label;
      failureLink.setAttribute("aria-label",label+" across all models");
    }
    if (desktop) {
      failed.options[1].textContent="Failed only ("+number(failedCount)+")";
      failed.value=failedOnly ? "failed" : "all";
      failed.title=failedOnly ? "Showing failures. Choose All statuses to include successful calls." : "Filter by call status";
      failed.dataset.filtered=String(failedOnly);
    } else {
      failed.textContent="Failed calls ("+number(failedCount)+")";
      failed.setAttribute("aria-pressed",String(failedOnly));
    }
    failed.disabled=!failedOnly && !failedCount;
    const sample=row?.cacheSample;
    by("inferenceTotals").textContent=row ? number(row.calls)+" recorded calls · "+
      number(row.tokens?.totalTokens)+" total tokens · "+
      (sample?.input>0 ? (sample.hits/sample.input).toLocaleString(undefined,{style:"percent",maximumFractionDigits:1})+" cache hit rate" : "Cache hit rate unavailable") : "";
    by("inferenceMix").textContent=row?.calls ? breakdown(row.tokens,row.tokenMix,false).text : "";
    const matchingTotal=failedOnly ? matchingCalls ?? failedCount : row?.calls;
    const short=desktop && single.hidden && page.length>0 && (ranked || (matchingTotal<=6 && earlier==null && cursor==null));
    chart.dataset.ranked=String(ranked);
    chart.setAttribute("aria-label",ranked ? "Calls by "+order.selectedOptions[0].textContent : "Inferences in chronological order");
    chart.dataset.layout=short ? "rows" : "chart";
    by("inferenceRowHead").hidden=!short;
    by("inferenceHeading").textContent=ranked ? "Ranked calls" : short ? "Recorded calls" :
      desktop ? "Tokens per call" : "Tokens per inference";
    const total=call=>groups.reduce((sum,[key])=>sum+(call.tokenMix?.[key] || 0),0);
    const peak=Math.max(0,...page.map(total));
    if (desktop) {
      // The scale follows the complete page, not just the visible scroll range.
      by("inferenceScale").hidden=short || !peak;
      if (peak && !short) {
        const tick=new Intl.NumberFormat(undefined,{notation:"compact",maximumFractionDigits:1});
        by("inferencePeak").textContent=tick.format(peak);
        by("inferenceMidpoint").textContent=tick.format(peak/2);
      }
    }
    chart.replaceChildren();
    for (const call of page) {
      const button=document.createElement("button");
      button.type="button";
      button.dataset.index=String(call.index);
      if (desktop) button.dataset.tokens=tokens(call);
      if (desktop && call.status==="failed") button.dataset.failed="true";
      button.title=describe(call);
      button.setAttribute("aria-label",button.title);
      if (short) {
        for (const [label,text] of [["Model","#"+call.index+"  "+(call.model || "Unattributed")],["Status",call.status],["Duration",duration(call.durationMs)],["Tokens",tokens(call)],["Cost",callCost(call)]]) {
          const cell=document.createElement("span");
          cell.dataset.label=label;
          cell.textContent=text;
          button.append(cell);
        }
        button.setAttribute("aria-label",button.title+" · Tokens "+tokens(call));
      } else {
        for (const [key] of groups) {
          const value=call.tokenMix?.[key];
          if (!value) continue;
          const segment=document.createElement("i");
          segment.className="mix-"+(key==="unclassified"?"unknown":key);
          if (desktop && key==="unclassified" && isInputRemainder(call.usage,call.tokenMix)) segment.dataset.input="";
          segment.style.height=(100*value/peak)+"%";
          button.append(segment);
        }
        if (!button.childElementCount) {
          const marker=document.createElement("i");
          marker.className=Number.isFinite(numericTokens(call)) ? "reported-zero" : "missing";
          if (desktop && marker.className==="missing") {
            marker.textContent="?";
            button.dataset.unreported="";
            button.setAttribute("aria-label",button.title+" · Tokens not reported");
          }
          button.append(marker);
        }
        if (desktop && call.status==="failed") {
          // A flexible spacer tracks the real stack, including minimum-height token segments.
          const leader=document.createElement("span");
          leader.className="failure-leader";
          leader.setAttribute("aria-hidden","true");
          button.prepend(leader);
        }
      }
      button.onclick=()=>{clearLookup();select(call);};
      chart.append(button);
    }
    select(page.find(call=>call.index===selected) ?? (ranked ? page[0] : page.at(-1)));
    const pagination=by("inferencePage");
    const filtered=selector.value || failedOnly;
    const count=number(page.length)+" of "+number(matchingTotal);
    const matches=filtered ? count+" matching "+(matchingTotal===1 ? "call" : "calls") : "";
    if (loadingFilter) pagination.textContent="Loading calls…";
    else if (!page.length) pagination.textContent=failedOnly ? "No failed calls for this selection." :
      selector.value ? "No individual calls for this model." : "No individual calls recorded.";
    else if (desktop && !short) {
      // The desktop viewport already reports the visible call numbers above the bars.
      pagination.textContent=matches || (page.length<matchingTotal ? count+" calls loaded" : "");
    } else {
      const sequential=page.every((item,i)=>item.index===page[0].index+i);
      const label=!desktop || sequential && page.length>1 ? "Calls "+page[0].index+"–"+page.at(-1).index :
        page.length<=6 ? (page.length===1 ? "Call #" : "Calls #")+page.map(item=>item.index).join(", #") : "";
      pagination.textContent=[label,matches].filter(Boolean).join(" · ");
    }
    by("olderInferences").hidden=earlier==null;
    by("newerInferences").hidden=!canAdvancePage();
    if (latest) latest.hidden=cursor==null && !order.value;
    by("olderInferences").textContent=ranked ? "Next page" : "Earlier calls";
    by("newerInferences").textContent=ranked ? "Previous page" : "Newer calls";
    if (ranked && !loadingFilter) {
      pagination.textContent=page.length ?
        "Rank "+rankStart+"–"+(rankStart+page.length-1)+" of "+rankedCount+" with recorded values" :
        "No recorded values for this selection.";
    }
  }
  chart.onkeydown=e=>{
    const vertical=chart.dataset.layout==="rows";
    if (!["ArrowLeft","ArrowRight","Home","End"].includes(e.key) && !(vertical && ["ArrowUp","ArrowDown"].includes(e.key))) return;
    const buttons=Array.from(chart.children), i=buttons.indexOf(e.target);
    if (i<0) return;
    e.preventDefault();
    const next=e.key==="Home"?0:e.key==="End"?buttons.length-1:Math.max(0,Math.min(buttons.length-1,i+(e.key==="ArrowLeft" || e.key==="ArrowUp"?-1:1)));
    buttons[next].focus();
    buttons[next].click();
  };
  return {
    location(key) { if (key!==activeKey) {baseline=undefined;folded=false;marked.clear();clearedMarks=successPair=undefined;} activeKey=key; },
    markedIds(matching=false) {
      return [...marked.values()].filter(call=>!matching || !outsideFilter(call)).map(call=>call.index).sort((a,b)=>a-b);
    },
    hiddenMarks() { return [...marked.values()].filter(outsideFilter).length; },
    markedCalls() { return [...marked.values()].sort((a,b)=>a.index-b.index).map(call=>({id:call.index,
      label:"#"+call.index+" · "+(call.model || "Unattributed")+" · "+call.status+" · "+duration(call.durationMs)+
        (outsideFilter(call) ? " · outside filter" : "")})); },
    removeMark(id) { removedId=id;clearedMarks=new Map([[id,marked.get(id)]]);marked.delete(id);compare(page.find(item=>item.index===selected)); },
    lastRemoved() { return removedId; },
    clearMarks() { removedId=undefined;clearedMarks=new Map(marked);marked.clear();compare(page.find(item=>item.index===selected)); },
    canUndoClear() { return !!clearedMarks; },
    undoClear() {
      for (const [index,entry] of clearedMarks || []) marked.set(index,entry);
      clearedMarks=undefined;
      compare(page.find(item=>item.index===selected));
    },
    temporaryScope() {return priorJump?.temporaryScope;},
    matchingLabel(count) {
      if (!count) return "No matching calls.";
      const frame=chart.getBoundingClientRect?.();
      const shown=frame && chart.querySelectorAll ? [...chart.querySelectorAll("[data-index]")].filter(row=>{
        const rect=row.getBoundingClientRect();
        return rect.width && rect.height && rect.right>frame.left && rect.left<frame.right && rect.bottom>frame.top && rect.top<frame.bottom;
      }).length : page.length;
      const outside=Math.max(0,count-shown);
      const ids=count===page.length && count<=6 ? " · #"+page.map(item=>item.index).join(", #") : "";
      return (count===1 ? "Export the one matching call" : "Export all "+count.toLocaleString()+" matches")+ids+
        (outside ? " · "+number(outside)+" outside this view" : "")+".";
    },
    selectedCall() { return selected; },
    pendingCall() { return pendingCall; },
    matchingIds() { return page.map(call=>call.index); },
    exportTotals(kind) {
      if (kind==="matching") return matchingTotals;
      const call=page.find(call=>call.index===selected);
      const rows=kind==="requested" ? [pendingCall] : kind==="single" ? [call] :
        kind==="compared" ? [baseline,call] : [...marked.values()].filter(item=>kind!=="intersection" || !outsideFilter(item));
      if (!rows.length || rows.some(item=>!item)) return;
      const costs=[];
      let tokens=0,durationMs=0,missingDuration=0,missingTokens=0,unpriced=0;
      for (const row of rows) {
        const value=numericTokens(row);
        if (Number.isFinite(value)) tokens+=value; else missingTokens++;
        if (Number.isFinite(row.durationMs)) durationMs+=row.durationMs; else missingDuration++;
        if (!Number.isFinite(row.cost?.amount)) {unpriced++;continue;}
        const {currency,amount}=row.cost;
        let group=costs.find(group=>group.currency===currency);
        if (!group) costs.push(group={currency,amount:0});
        group.amount+=amount;
        if (row.cost.source==="estimated") group.estimated=true;
      }
      return {calls:rows.length,costs,tokens,durationMs,missingTokens,missingDuration,unpriced};
    },
    baselineIndex() { return baseline?.index; },
    exportLabel(pinned) {
      const call=pinned ? baseline : page.find(item=>item.index===selected);
      return call ? "#"+call.index+" · "+(call.status || "Unknown")+(outsideFilter(call)?" (outside filter)":"") : "";
    },
    resume() {
      const view=views.get(activeKey);
      if (!view || !desktop || page.length) return;
      priorFailures=view.priorFailures;
      restore(view);
    },
    latest() { return cursor==null && !restoring; },
    cursor() {return cursor;},
    showTotals,
    matchingCalls() { return matchingCalls; },
    filter() {
      return {...(order?.value && {order:order.value}),...(failedOnly && {failures:true}),...(failedOnly && cause && {cause}),
        ...(selector.value && {model:selector.value==="unknown" ? null : selector.value.slice(6)})};
    },
    connect(fetchPage, onChange) {
      onSelectionChange=onChange;
      function reloadFilter(temporary=false,preserve=true) {
        const current=page.find(call=>call.index===selected);
        keep=desktop && preserve ? current ?? keep : undefined;
        restoring=undefined;
        clearLookup();
        if (keep && outsideFilter(keep)) {
          const reason=selector.value && modelKey(keep.model)!==selector.value ? "model" :
            failedOnly && !includesCause(keep) ? "failure reason" : failedOnly && keep.status!=="failed" ? "Failed only" : order.selectedOptions[0].textContent;
          if (baseline && baseline.index!==keep.index && loadedFilters) {
            showDestination(true);
            Object.assign(priorJump,loadedFilters,{comparison:{baseline,folded,showTokenDetails,showMissing,showPercentage}});
            priorJump.replaced=keep.index;
            priorJump.label="Restore #"+baseline.index+" vs #"+keep.index;
            by("returnToCalls").textContent=priorJump.label;
            priorJump.title=loadedFilters.description;
            by("returnToCalls").title=by("callDestination").textContent=priorJump.title;
          }
          by("filterSelectionNotice").textContent="Call #"+keep.index+" excluded by "+reason+".";
          keep=undefined;
        }
        if (temporary!==true) priorFailures=undefined;
        showTotals();
        loadingFilter=true;
        selected=cursor=earlier=undefined; back=[]; page=[];
        draw();
        fetchPage(undefined,"filter");
      }
      // Keep the selected record across filter changes, including when
      // the new matching page is outside the first 100 rows.
      retainSelection=m=>{
        const call=keep;
        keep=undefined;
        if (!call) return;
        if (m.inferences?.some(item=>item.index===call.index)) {
          selected=call.index;
          return;
        }
        if (m.before==null) return;
        lookup=call.index;
        if (order.value) {
          const score=order.value==="duration" ? call.durationMs : order.value==="tokens" ? numericTokens(call) : call.cost?.amount;
          fetchPage({seek:true,upper:m.ledgerSize,index:lookup,score},"rankJump");
        } else {
          filteredPages=[m.requestedBefore];
          fetchPage(m.before,"filteredJump");
        }
        return true;
      };
      if (failureSelector) failureSelector.onchange=()=>{
        cause=failureSelector.value;
        reloadFilter(true);
      };
      failed[desktop ? "onchange" : "onclick"]=()=>{
        cause="";
        clearLookup();
        if (desktop && failedOnly && priorFailures) {
          restore(priorFailures);
          priorFailures=undefined;
          fetchPage(cursor,"restore");
          return;
        }
        if (desktop && !failedOnly) priorFailures=remember();
        failedOnly=!failedOnly;
        if (failedOnly) by("inferenceDebug").open=true;
        reloadFilter(true);
      };
      if (failureLink) failureLink.onclick=()=>{
        // The collapsed count covers every model, regardless of earlier filters.
        selector.value=order.value="";
        cause="";
        failedOnly=true;
        by("usageInferenceDetails").open=true;
        by("inferenceDebug").open=true;
        reloadFilter(false,false);
        failed.focus();
      };
      if (desktop) {
        const input=by("callNumber");
        input.oninput=()=>{
          by("findCall").hidden=input.valueAsNumber===selected;
          clearLookup();
          editActions();
        };
        by("cancelCallEdit").onclick=()=>{
          input.value=selected ?? "";
          by("findCall").hidden=true;
          clearLookup(); editActions(); input.focus();
        };
        input.onkeydown=event=>{
          if (event.key==="Enter") { event.preventDefault(); by("findCall").click(); }
          if (event.key==="Escape" && !by("findCall").hidden) {
            event.preventDefault(); event.stopPropagation();
            by("cancelCallEdit").click();
          }
        };
        function step(delta) {
          const index=page.findIndex(call=>call.index===selected);
          if (index<0) return;
          input.oninput();
          const adjacent=page[index+delta];
          if (adjacent) {
            select(adjacent);
            chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest",inline:"nearest"});
          } else if (order.value ? delta>0 : delta<0) fetchPage(earlier,"stepOlder");
          else fetchPage(nextPageCursor(),"stepNewer");
        }
        const success=by("compareSuccess");
        success.onfocus=()=>seekSuccess(true);
        success.onclick=()=>seekSuccess(false);
        function seekSuccess(preview) {
          if (comparingFailure?.index===selected) {
            if (!preview) previewSuccess=false;
            return;
          }
          clearLookup();
          previewSuccess=preview;
          const source=page.find(call=>call.index===selected);
          const note=by("callNotice");
          if (!source?.model) return;
          if (selected>=ledgerSize) { note.textContent="No later calls recorded."; return; }
          intervening=[];
          comparingFailure=source;
          lookup=selected;
          note.textContent="Looking for a later success on "+source.model+"…";
          fetchPage(ledgerSize-100*Math.floor((ledgerSize-selected-1)/100),"locate");
        }
        by("previousCall").onclick=()=>step(-1);
        by("nextCall").onclick=()=>step(1);
        function jumpTo(index) {
          input.value=index;
          findCall(false);
        }
        by("firstRecordedCall").onclick=()=>jumpTo(1);
        by("lastRecordedCall").onclick=()=>jumpTo(ledgerSize);
        by("findAndPinCall").onclick=()=>findCall(true);
        by("findCall").onclick=()=>findCall(false);
        function findCall(pin) {
          const id=input.valueAsNumber;
          input.oninput();
          if (by("findCall").disabled) return;
          if (pin) pendingPin=id;
          const existing=page.find(call=>call.index===id);
          if (existing) {
            select(existing);
            chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest"});
            return;
          }
          lookup=id;
          // Use the same 100-call boundaries as regular chronological browsing.
          const upper=id<=ledgerSize ? ledgerSize-100*Math.floor((ledgerSize-id)/100) : id;
          fetchPage(upper,"locate");
        }
        swapCall=(from,to)=>{
          clearLookup();
          swapping={from,to:to.index};
          const existing=page.find(call=>call.index===to.index);
          if (existing) {select(existing);return;}
          lookup=to.index;
          fetchPage(ledgerSize-100*Math.floor((ledgerSize-lookup)/100),"locate");
        };
        by("returnToCalls").onclick=()=>{
          if (!priorJump) return;
          if (priorJump.comparison) {
            ({baseline,folded,showTokenDetails,showMissing,showPercentage}=priorJump.comparison);
          }
          restore(priorJump);
          priorFailures=priorJump.priorFailures;
          const previous=priorJump.previous;
          clearJump();
          if (previous) {
            priorJump=previous;
            const button=by("returnToCalls");
            button.hidden=false;
            button.textContent=previous.label;
            button.title=by("callDestination").textContent=previous.title;
          }
          fetchPage(cursor,"restore");
        };
      }
      selector.onchange=reloadFilter;
      if (latest) latest.onclick=()=>{
        order.value="";
        reloadFilter(false,false);
      };
      if (order) order.onchange=reloadFilter;
      by("olderInferences").onclick=()=>{clearLookup();fetchPage(earlier,"older");};
      by("newerInferences").onclick=()=>{clearLookup();fetchPage(nextPageCursor(),"newer");};
    },
    setCost(value) { cost=value && !value.models && currentModels ? {...value,models:currentModels} : value; draw(); },
    reset() {
      if (desktop && activeKey && !activeKey.endsWith(".new") && (page.length || failedOnly || order.value || cursor!=null)) {
        views.set(activeKey,{...remember(),priorFailures});
        if (views.size>100) views.delete(views.keys().next().value);
      }
      marked.clear();
      clearedMarks=undefined;
      loadedFilters=baseline=activeKey=priorFailures=restoring=lastScroll=keep=undefined;
      clearJump();
      showTotals();
      ledgerSize=rankPrevious=cost=currentModels=cursor=earlier=selected=undefined;
      if (order) order.value="";
      back=[];page=[]; cause=""; failedOnly=loadingFilter=false;
      if (desktop) by("usageCauses").hidden=by("interveningCalls").hidden=true;
      selector.replaceChildren(new Option("All models",""));
      draw();
    },
    filterError(message) { loadingFilter=false;draw();by("inferencePage").textContent=message; },
    lookupFailed() {
      if (comparingFailure) { clearLookup();by("callNotice").textContent="Could not check later calls. Try again.";return; }
      pendingPin=filteredPages=swapping=undefined;
      if (lookup) by("callNotice").textContent="Call number outside the recorded history.";
    },
    showRank(m) {
      if (!lookup || lookup!==m.requestedBefore.index) return;
      if (!m.inferences?.some(row=>row.index===lookup)) {
        by("callNotice").textContent="This call is no longer in the ranking.";
        return;
      }
      if (!retaining) showDestination();
      retaining=false;
      selected=lookup;
      this.show(m,"rankJump");
      chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest"});
      by("callNotice").textContent="Showing #"+lookup+" in this ranking.";
      by("revealCall").hidden=!by("revealCall").onclick;
    },
    locate(m,fetchPage) {
      if (!lookup) return;
      const note=by("callNotice"), reveal=by("revealCall");
      const source=comparingFailure;
      if (source) {
        const next=m.inferences?.find(row=>row.index>source.index && row.status==="success" && row.model===source.model);
        for (const row of m.inferences || []) if (row.index>source.index && (!next || row.index<next.index))
          intervening.push("#"+row.index+" · "+(row.model || "Unattributed")+" · "+row.status);
        if (!next && m.requestedBefore<ledgerSize) {
          fetchPage(Math.min(ledgerSize,m.requestedBefore+100),"locate");
          return;
        }
        comparingFailure=undefined;
        if (!next) {
          lookup=undefined;
          note.textContent="No later successful call recorded for "+source.model+".";
          return;
        }
        if (previewSuccess) {
          previewSuccess=false;
          lookup=undefined;
          note.textContent="";
          if (source.index!==selected) return;
          const preview=by("successPreview");
          preview.textContent="Compare #"+source.index+" → #"+next.index+" · "+source.model+
            " · Temporary view · All models and statuses, chronological"+(baseline ? " · Replaces pin #"+baseline.index : "");
          preview.hidden=false;
          showIntervening();
          return;
        }
        lookup=next.index;
      }
      const call=m.inferences?.find(row=>row.index===lookup);
      if (!call) { pendingPin=undefined; note.textContent="No individual record for #"+lookup+"."; return; }
      const blocked=[selector.value && modelKey(call.model)!==selector.value && "model",
        failedOnly && (call.status!=="failed" || !includesCause(call)) && "failed calls"].filter(Boolean);
      reveal.textContent="Show temporarily";
      reveal.onclick=()=>{
        showDestination(reveal.textContent==="Show temporarily");
        if (source) {
          priorJump.temporaryScope=(chart.dataset.matchingCount || "")+" · "+priorJump.title;
          priorJump.comparison={baseline,folded,showTokenDetails,showMissing,showPercentage};
          if (baseline && baseline.index!==source.index) {
            priorJump.label="Restore #"+baseline.index+" vs #"+source.index;
            by("returnToCalls").textContent=priorJump.label;
          }
          baseline=source;
          folded=false;
        }
        priorFailures=restoring=undefined;
        reveal.hidden=true;
        note.textContent="Showing all models and statuses in chronological order.";
        order.value=selector.value="";
        failedOnly=false;
        cause="";
        selected=lookup;
        this.show(m,undefined);
        by("usageFilters").dataset.scope="Filters ▾";
        by("usageFilters").dataset.expanded="Filters ▴";
        if (by("usageFilters").getAttribute("aria-expanded")!=="true")
          by("usageFilters").textContent=by("usageFilters").dataset.scope;
        chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest"});
      };
      if (source) {
        reveal.onclick();
        successPair=[source.index,call.index];
        showIntervening();
        note.textContent="Temporary comparison · Next success on "+source.model+" after #"+source.index+" · May be a different request.";
        by("callComparison").scrollIntoView({block:"nearest"});
      } else if ((swapping && outsideFilter(call)) || (!blocked.length && !order.value && !selector.value && !failedOnly)) reveal.onclick();
      else if (!blocked.length && !order.value) {
        // Keep only cursors while seeking a page in the current filtered
        // chronology. Install the new page and its navigation together.
        filteredPages=[];
        note.textContent="Locating #"+lookup+" in these results…";
        fetchPage(undefined,"filteredJump");
      } else if (!blocked.length && order.value && !outsideFilter(call)) {
        const score=order.value==="duration" ? call.durationMs : order.value==="tokens" ? numericTokens(call) : call.cost?.amount;
        reveal.textContent="Show chronologically";
        note.textContent="Locating #"+lookup+" in this ranking…";
        fetchPage({seek:true,upper:m.ledgerSize,index:lookup,score},"rankJump");
      } else {
        pendingCall=call;
        note.textContent=blocked.length ? "#"+lookup+" excluded by "+blocked.join(" and ")+" filter." :
          "Open #"+lookup+" in chronological order?";
        reveal.hidden=false;
      }
    },
    showFiltered(m,fetchPage) {
      if (!lookup || !filteredPages) return;
      if (!m.inferences?.some(call=>call.index===lookup)) {
        if (m.before!=null && m.before>=lookup && (m.requestedBefore==null || m.before<m.requestedBefore)) {
          filteredPages.push(m.requestedBefore);
          fetchPage(m.before,"filteredJump");
        } else {
          filteredPages=pendingPin=undefined;
          by("callNotice").textContent="This call is no longer in these results.";
        }
        return;
      }
      if (!retaining) showDestination();
      retaining=false;
      back=filteredPages;
      filteredPages=undefined;
      selected=lookup;
      this.show(m,"filteredJump");
      chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest"});
      by("callNotice").textContent="Showing #"+lookup+" in these results.";
    },
    show(m,direction) {
      loadingFilter=false;
      const stepping=direction==="stepOlder" || direction==="stepNewer";
      if (stepping) direction=direction==="stepOlder" ? "older" : "newer";
      if (order?.value) back=[];
      else if (direction==="older") back.push(cursor);
      else if (direction==="newer") back.pop();
      else if (direction!=="restore" && direction!=="filteredJump") back=[];
      if (m.matchingTotals || !direction || direction==="filter") showTotals(m.matchingTotals,m.failureGroups);
      if (m.cost) cost=m.cost;
      rankStart=m.rankStart;
      rankedCount=m.rankedCount;
      rankPrevious=m.rankPrevious;
      if (m.ledgerSize!=null) ledgerSize=m.ledgerSize;
      if (direction==="filter" && desktop) {
        retaining=retainSelection(m);
        if (retaining) return;
      } else if (order?.value && direction && direction!=="restore" && direction!=="rankJump") {
        selected=undefined;
        chart.scrollTop=0;
      }
      const view=restoring;
      if (view && direction==="restore") restore(view);
      restoring=undefined;
      const previous=selected;
      cursor=m.requestedBefore; earlier=m.before;page=m.inferences ?? [];
      if (stepping) {
        const forward=order.value ? direction==="older" : direction==="newer";
        selected=page.at(forward ? 0 : -1)?.index;
      }
      draw();
      if (desktop && page.length) loadedFilters={
        model:selector.value,order:order.value,failedOnly,cause,
        description:[selector.selectedOptions?.[0]?.textContent || "All models",failedOnly ? "Failed only" : "All statuses",
          order.selectedOptions?.[0]?.textContent || "Chronological"].join(" · ")
      };
      if (stepping) chart.querySelector('[aria-pressed=true]')?.scrollIntoView({block:"nearest",inline:"nearest"});
      if (direction==="restore") {
        if (previous!=null && previous!==selected)
          by("inferencePage").textContent+=" · Previous call unavailable.";
        const row=chart.querySelector?.('[aria-pressed="true"]');
        if (view?.scroll && previous===selected) {
          chart.scrollTop=view.scroll.top;
          chart.scrollLeft=view.scroll.left;
        } else if (row && chart.dataset.layout==="rows") chart.scrollTop=row.offsetTop-chart.offsetTop;
      }
    },
  };
}

function requestUsage(by,post,history,displayedEstimate,desktop) {
  const dialog=by("insightsDialog"), output=by("requestPreviews"), search=by("requestSearch");
  const count=by("requestMatchCount"), previous=by("previousRequestMatch"), next=by("nextRequestMatch");
  const currency=by("budgetCurrency"), amount=by("budgetAmount"), discard=by("discardBudgetEdit");
  let conversationKey, budget=null, requests=[], running=false, loaded=false, cost, ticket=0, direction, pending=false, changed=false;
  let editBaseline;
  let profileCurrencies=[];
  function budgetUnits() {
    return [...new Set([...profileCurrencies,...(cost?.currencies || []).map(x=>x.currency)].filter(Boolean))];
  }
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
  function refreshBudget() {
    const group=cost?.currencies?.find(item=>item.currency===budget?.currency);
    by("insightBudget").textContent=loaded ? (budget ? budget.currency+" "+budget.amount : "Unlimited") : "Unavailable";
    by("thresholdSpending").textContent=budget ? budget.currency+" "+(group?.total ?? 0)+" recorded toward "+budget.currency+" "+budget.amount+
      ". Unpriced calls do not contribute. A call in progress can exceed the threshold." : cost?.display ?? "";
  }
  function displayBudgetEdit() {
    const editing=editBaseline!==undefined;
    const saving=direction==="saveBudget";
    const order=by("inferenceOrder");
    if (order) order.disabled=saving;
    if (desktop) by("usageFailureLink").disabled=saving;
    currency.disabled=amount.disabled=saving || (!loaded && !editing);
    discard.hidden=!editing;
    discard.disabled=saving;
    by("saveBudget").disabled=running || !loaded || pending;
    if (!editing) {
      currency.value=budget?.currency ?? "USD";
      amount.value=budget ? String(budget.amount) : "";
    }
    const saved=budget ? budget.currency+" "+budget.amount : "Unlimited";
    const different=editing && (editBaseline?.amount!==budget?.amount || editBaseline?.currency!==budget?.currency);
    if (desktop) {
      const proposed=by("proposedThreshold");
      proposed.hidden=!editing;
      const units=budgetUnits();
      by("pricedCurrencies").replaceChildren(...units.map(x=>new Option(x,x)));
      by("budgetOther").hidden=true;
      if (editing) {
        const unit=currency.value.trim().toUpperCase(), limit=Number(amount.value);
        const spent=cost?.currencies?.find(item=>item.currency===unit)?.total ?? 0;
        const money=n=>unit+" "+n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:6});
        proposed.textContent="Saved · "+saved+"   /   Proposed · "+(!amount.value ?
          "Unlimited. No threshold pause." : !/^[A-Z]{3}$/.test(unit) || !(limit>0) ?
          "Enter a positive amount and three-letter currency." : money(limit)+" · "+
          (spent>=limit ? (spent>limit ? money(spent-limit)+" over proposed limit." : "Proposed limit reached.")+
            " Saving pauses before the next potentially paid call." :
            money(limit-spent)+" remaining. The next paid call may exceed this amount."));
        if(amount.value && /^[A-Z]{3}$/.test(unit)) {
          const outside=(cost?.currencies || []).filter(x=>x.currency!==unit && x.total);
          if(outside.length) proposed.textContent+=" Outside this limit · "+outside.map(x=>x.currency+" "+x.total.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:6})).join(", ")+". Only "+unit+" calls count. No currency conversion.";
          if(!units.includes(unit)) {
            proposed.textContent+=" No matching rates or charges for "+unit+". "+(units.length?"Profile and usage · "+units.join(", ")+".":"");
            if(!Intl.supportedValuesOf("currency").includes(unit) && unit!==budget?.currency) {
              by("budgetOther").hidden=false;
              by("saveBudget").disabled ||= !by("budgetCustom").checked;
            }
          }
        }
      }
    }
    by("budgetStatus").textContent=editing ? [
      "Unsaved threshold changes.",
      different && "The saved threshold changed to "+saved+". Saving will replace it.",
      running && "You can save after this turn finishes."
    ].filter(Boolean).join(" ") : budget ? "Pause before the next potentially paid call at "+saved+"." : "Unlimited";
  }
  if(desktop) by("budgetCustom").onchange=displayBudgetEdit;
  currency.oninput=amount.oninput=event=>{
    if(desktop && event?.target===currency) by("budgetCustom").checked=false;
    const matches=currency.value===(budget?.currency ?? "USD") && amount.value===(budget ? String(budget.amount) : "");
    if (matches) editBaseline=undefined;
    else if (editBaseline===undefined) editBaseline=budget;
    displayBudgetEdit();
  };
  discard.onclick=()=>{editBaseline=undefined;displayBudgetEdit();amount.focus();};
  function page(before,nav) {
    if (direction==="saveBudget" && pending) return;
    if (!conversationKey || (nav && nav!=="filter" && nav!=="restore" && (!loaded || pending))) return;
    direction=nav; pending=true;
    if (desktop && nav==="filter") describeExport();
    post("getRequestInsights",{conversationKey,before,ticket:++ticket,...(nav==="locate" ? {} : history.filter()),...(nav==="restore" && {restore:true})});
  }
  function updateLive() {
    if (!dialog.open || !changed || pending) return;
    changed=false;
    page(undefined,history.latest() ? undefined : "totals");
  }
  const exportScopes=new Map();
  let exportKey, requestedExport;
  history.connect(page,scope=>{
    if (scope) {
      requestedExport=undefined;
      exportScopes.set(exportKey,{kind:scope});
    }
    if (by("exportCallOptions").hasAttribute?.("data-inline")) describeExport();
  });
  function exportRows() {
    const saved=exportScopes.get(exportKey);
    if (!history.pendingCall() || requestedExport!==history.pendingCall()) requestedExport=undefined;
    const kind=requestedExport ? "requested" : saved?.kind || "matching";
    const index=history.selectedCall(), pinned=history.baselineIndex();
    const pair=pinned && index && index!==pinned;
    const unavailable=kind==="marked" || kind==="intersection" ? !history.markedIds(kind==="intersection").length : kind!=="requested" && kind!=="matching" && (!index || index!==saved.index ||
      kind==="compared" && (!pair || pinned!==saved.pinned));
    return {kind,index,pinned,pair,unavailable};
  }
  function describeExport() {
    const {failures}=history.filter();
    const restore=by("restoreExportFilters"), temporary=history.temporaryScope?.();
    if (restore) {
      restore.hidden=!temporary;
      restore.textContent=temporary ? "Temporary comparison · Restore "+temporary : "";
      restore.onclick=()=>{
        by("closeCallExport").click();
        by("returnToCalls").click();
      };
    }
    const modelName=by("inferenceModel").selectedOptions?.[0]?.textContent || "All models";
    const orderName=by("inferenceOrder").selectedOptions?.[0]?.textContent || "Chronological";
    const scope=[modelName,failures ? "Failed only" : "All statuses",orderName].join(" · ");
    const filters=by("usageFilters");
    const active=Number(!!by("inferenceOrder").value)+Number(!!by("inferenceModel").value)+Number(!!failures);
    const summary=[failures && "Failed",by("inferenceOrder").value && orderName,by("inferenceModel").value && modelName];
    filters.dataset.scope=active ? "Filters ("+active+") · "+summary.filter(Boolean).join(" · ")+" ▾" : "Filters ▾";
    filters.setAttribute("aria-description",scope);
    filters.dataset.expanded=active ? "Filters ("+active+") ▴" : "Filters ▴";
    filters.textContent=filters.getAttribute?.("aria-expanded")==="true" ? filters.dataset.expanded : filters.dataset.scope;
    filters.title="Filter calls · "+scope;
    const shortcut=by("callScopeShortcut");
    shortcut.hidden=!active;
    shortcut.textContent=scope;
    shortcut.onclick=()=>{
      if (!by("inferenceModel").offsetHeight && filters.getAttribute("aria-expanded")!=="true") filters.click();
      by("inferenceModel").focus();
      by("inferenceModel").scrollIntoView({block:"center"});
    };
    by("exportCallScope").textContent=scope;
    const count=history.matchingCalls() ?? cost?.calls ?? 0;
    const {kind,index,pinned,pair,unavailable}=exportRows();
    by("matchingCallCount").textContent=count.toLocaleString();
    by("singleCallCount").textContent=index ? "#"+index : "Select a call";
    const pending=by("pendingCallExport"), reveal=by("revealCall"), input=by("callNumber");
    pending.hidden=reveal.hidden || input.valueAsNumber===index || by("findCall").hidden;
    if (!pending.hidden) {
      pending.querySelector("span").textContent=by("callNotice").textContent+(index ? " Selected #"+index+"." : "");
      by("exportShowCall").textContent="Show #"+input.value+" temporarily";
      by("exportPendingOnly").textContent="Preview only #"+input.value;
      by("exportPendingOnly").hidden=!!requestedExport || !history.pendingCall();
      by("cancelPendingExport").hidden=!requestedExport;
      if (requestedExport) pending.querySelector("span").textContent="Only #"+requestedExport.index+" · "+requestedExport.model+" · "+requestedExport.status+" · Filters stay in place.";
    }
    by("exportShowCall").hidden=!!requestedExport;
    by("comparedCallCount").textContent=pair ? "#"+pinned+" and #"+index :
      !pinned ? "Pin a call first" : "Select a different call";
    by("exportCallScope").hidden=kind!=="matching" || unavailable;
    for (const choice of ["matching","single","compared","marked","intersection"]) by(choice+"CallExport").checked=!unavailable && kind===choice;
    by("singleCallExport").disabled=!index;
    by("comparedCallExport").disabled=!pair;
    const marked=history.markedIds(), hidden=history.hiddenMarks(), intersection=history.markedIds(true);
    by("intersectionCallLabel").hidden=!marked.length;
    by("intersectionCallExport").disabled=!intersection.length;
    by("intersectionCallCount").textContent=intersection.length.toLocaleString();
    by("markedCallLabel").hidden=by("clearMarkedCalls").hidden=by("reviewMarkedCalls").hidden=!marked.length;
    by("undoClearMarks").hidden=!history.canUndoClear();
    by("undoClearMarks").textContent=history.lastRemoved() ? "Undo remove #"+history.lastRemoved() : "Undo clear marks";
    by("markedRows").replaceChildren(...history.markedCalls().map(({label,id})=>{
      const row=document.createElement("div"), remove=document.createElement("button");
      remove.type="button";
      remove.textContent="Remove #"+id;
      remove.onclick=()=>{
        history.removeMark(id);
        describeExport();
        by("undoClearMarks").focus();
      };
      row.append(label,remove);
      return row;
    }));
    by("markedCallCount").textContent=marked.length+(hidden ? " ("+hidden+" outside filter)" : "");
    for (const [choice,rows] of [["matching",history.matchingIds()],["marked",marked],["intersection",intersection]]) {
      const label=by(choice+"CallExport").parentElement;
      if (!label) continue;
      label.querySelector(".export-ids")?.remove();
      if (!rows.length) continue;
      const list=document.createElement(rows.length>4 ? "details" : "small");
      list.className="export-ids";
      const names=rows.map(id=>"#"+id);
      if (rows.length>4) {
        const summary=document.createElement("summary");
        summary.textContent=names.slice(0,3).join(", ")+" …";
        list.append(summary);
      }
      list.append(names.join(", ")+(choice==="matching" && count>rows.length ? " · Current page" : ""));
      label.append(list);
    }
    const totals=!unavailable && history.exportTotals(kind);
    by("exportTotals").textContent=totals ? ["Export total",(totals.tokens ?? 0).toLocaleString()+" tokens"+(totals.missingTokens ? " (partial)" : ""),
      "Sum "+((totals.durationMs ?? 0)/1000).toLocaleString()+" s"+(totals.missingDuration ? " (partial)" : ""),
      ...totals.costs.map(({currency,amount,estimated})=>(estimated ? "≈ " : "")+currency+" "+amount.toLocaleString(undefined,{maximumSignificantDigits:6})),
      (totals.calls-totals.missingTokens)+" of "+totals.calls+" token reports",
      (totals.calls-totals.unpriced)+" of "+totals.calls+" priced",
      totals.unpriced && totals.unpriced+" unpriced"].filter(Boolean).join(" · ") : "";
    const ids=kind==="intersection" ? intersection : kind==="marked" ? marked : null;
    const filtersApplied=[by("inferenceModel").value && modelName,failures && "Failed only",history.filter().cause && by("failureCause").selectedOptions[0].textContent,
      by("inferenceOrder").value && orderName].filter(Boolean).join(" · ");
    by("exportCallRows").hidden=!!totals && (kind==="single" || kind==="compared");
    by("exportCallRows").textContent=unavailable ? "Selection changed. Choose which rows to save." :
      ids ? "Export "+ids.length.toLocaleString()+(kind==="intersection" ? " marked and matching " : " marked ")+
        (ids.length===1 ? "call" : "calls")+" · #"+ids.slice(0,8).join(", #")+(ids.length>8 ? "…" : "") :
      kind==="requested" ? "Only #"+requestedExport.index+" · 1 call" :
      kind==="single" ? "Export current call "+history.exportLabel(false) :
      kind==="compared" ? "Export both calls · "+history.exportLabel(true)+" → "+history.exportLabel(false) :
      history.matchingLabel(count)+
        (filtersApplied ? " "+filtersApplied : "");
    for (const [id,label] of [["exportCallsCsv","CSV"],["exportCallsMarkdown","Markdown"]]) {
      const action=by(id);
      action.disabled=!!unavailable;
      action.textContent=(requestedExport ? "Confirm and save " : "Save ")+label;
      action.setAttribute("aria-label",requestedExport ? action.textContent+" for #"+requestedExport.index : "Save "+(kind==="single" ? "selected call" : kind==="intersection" ? "marked and matching calls" : kind+" calls")+" as "+label);
    }
    by("exportCallStatus").textContent="";
  }
  if (desktop) {
    const toggle=by("exportCalls"), options=by("exportCallOptions");
    for (const choice of ["matching","single","compared","marked","intersection"]) by(choice+"CallExport").onchange=()=>{
      requestedExport=undefined;
      exportScopes.set(exportKey,{kind:choice,index:history.selectedCall(),pinned:history.baselineIndex()});
      if (exportScopes.size>100) exportScopes.delete(exportScopes.keys().next().value);
      describeExport();
    };
    by("clearMarkedCalls").onclick=()=>{
      history.clearMarks();
      describeExport();
      by("undoClearMarks").focus();
    };
    by("undoClearMarks").onclick=()=>{
      history.undoClear();
      describeExport();
      by("markedCallExport").focus();
    };
    by("exportPendingOnly").onclick=()=>{
      requestedExport=history.pendingCall();
      describeExport();
      by("cancelPendingExport").focus();
    };
    by("cancelPendingExport").onclick=()=>{
      requestedExport=undefined;
      describeExport();
      by("exportPendingOnly").focus();
    };
    by("exportShowCall").onclick=()=>{
      by("closeCallExport").click();
      if (!by("revealCall").hidden) by("revealCall").click();
    };
    by("exportMarksCount").onclick=()=>{
      if (!options.hasAttribute("data-inline") && !options.matches(":popover-open")) toggle.click();
      const review=by("reviewMarkedCalls");
      review.open=true;
      review.querySelector("summary").focus();
    };
    toggle.onclick=()=>{ requestedExport=undefined;describeExport(); };
    toggle.popoverTargetElement=options;
    options.ontoggle=()=>toggle.setAttribute("aria-expanded",String(options.matches(":popover-open") || options.hasAttribute("data-inline")));
    for (const [id,format] of [["exportCallsCsv","csv"],["exportCallsMarkdown","md"]]) {
      by(id).onclick=()=>{
        if (!loaded || !conversationKey) return;
        by("exportCallStatus").textContent="Preparing export…";
        const {kind,index,pinned,unavailable}=exportRows();
        if (unavailable || pending) { describeExport(); return; }
        post("exportInferenceCalls",{conversationKey,format,...(kind==="requested" ? {callIndex:requestedExport.index} : kind==="single" ? {callIndex:index} :
          kind==="compared" ? {comparedCalls:[pinned,index]} : (kind==="marked" || kind==="intersection") ?
            {markedCalls:history.markedIds(kind==="intersection")} : history.filter())});
      };
    }
  }
  for (const [id,type] of [["copySummary","copyUsageSummary"],["saveSummary","saveUsageSummary"],...(desktop ? [["copyMatchingCalls","copyUsageSummary"]] : [])]) {
    by(id).onclick=()=>{ if (loaded && conversationKey) {
      by("summaryStatus").textContent=type==="copyUsageSummary" ? "Copying…" : "Exporting…";
      // Copy the same estimate the dialog displays while a new estimate is pending.
      const estimate=displayedEstimate();
      const context=estimate && {model:estimate.model,estimatedTokens:estimate.estimatedTokens,
        contextWindow:estimate.contextWindow,compactAt:estimate.compactAt};
      post(type,{conversationKey,...(id==="copyMatchingCalls" && {matching:true,...history.filter()}),...(context && {context})});
    }};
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
  const budgetSection=by("usageBudgetDetails"), editThreshold=desktop ? by("usageEditThreshold") : null;
  const budgetSummary=editThreshold ?? budgetSection.querySelector("summary");
  let focusBudget=false;
  if (editThreshold) editThreshold.onclick=()=>{
    const expand=!budgetSection.open;
    budgetSection.open=expand;
    focusBudget=expand && amount.disabled;
    (expand && !focusBudget ? amount : editThreshold).focus();
  };
  function open(editBudget=false) {
    loaded=false;
    by("copySummary").disabled=by("saveSummary").disabled=true;
    by("summaryStatus").textContent="";
    by("saveBudget").disabled=true;
    if (editBaseline===undefined) currency.disabled=amount.disabled=true;
    focusBudget=editBudget;
    if (editBudget) {
      budgetSection.open=true;
      budgetSummary.focus();
    }
    if (desktop) history.resume();
    if (desktop && !history.latest()) page(history.cursor(),"restore");
    else page(undefined,undefined);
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
    if (!loaded || pending || running || !conversationKey) return;
    const raw=by("budgetAmount").value.trim();
    const next=raw ? {currency:by("budgetCurrency").value.toUpperCase(),amount:Number(raw)} : null;
    if (next && (!Number.isFinite(next.amount) || next.amount<=0 || !/^[A-Z]{3}$/.test(next.currency))) {
      by("budgetStatus").textContent="Enter a positive amount and three-letter currency, or clear the amount for unlimited.";
      return;
    }
    if(desktop && !by("budgetOther").hidden && !by("budgetCustom").checked) return;
    if (!next && !budget) {editBaseline=undefined;displayBudgetEdit();return;}
    direction="saveBudget"; pending=true;
    post("setConversationBudget",{conversationKey,budget:next,previousBudget:budget,ticket:++ticket,...history.filter()});
    displayBudgetEdit();
  };
  return {open,receive(m) {
    if(m.type==="ready") profileCurrencies=(m.modelCatalog || []).map(model=>model.pricing?.currency);
    if (m.type==="clear") {
      if(desktop) by("budgetCustom").checked=false;
      ticket++; pending=changed=false; cost=undefined; history.reset(); by("inferenceDebug").open=false;
      if (desktop) {
        const options=by("exportCallOptions");
        if (options.matches?.(":popover-open")) options.hidePopover();
        by("proposedThreshold").hidden=true;
        by("exportCalls").setAttribute("aria-expanded","false");
        by("exportCallStatus").textContent="";
      }
      by("insightStart").textContent=by("insightBudget").textContent="Unavailable";
      by("summaryStatus").textContent="";
      by("copySummary").disabled=by("saveSummary").disabled=true;
      conversationKey=undefined; budget=null; editBaseline=undefined; discard.hidden=true; direction=undefined; requests=[]; loaded=false; running=false;
      search.value=""; by("budgetAmount").value=""; by("budgetCurrency").value="USD";
      by("thresholdSpending").textContent=by("budgetStatus").textContent="";
      by("saveBudget").disabled=true;
      draw();
    }
    if (desktop && m.type==="location") {
      exportKey=m.draftKey;
      history.location(m.draftKey);
    }
    // The host rotates this key for each turn. Only clear resets the conversation's edit.
    if (["ready","running","location"].includes(m.type)) conversationKey=m.conversationKey;
    if (m.type==="running" || m.type==="finished") {
      running=m.type==="running";
      by("saveBudget").disabled=running || !loaded;
      if (dialog.open) open();
    }
    if (m.type==="ready" && dialog.open) open();
    if (m.type==="cost") { cost=m.cost;history.setCost(cost);refreshBudget(); if (desktop && editBaseline!==undefined) displayBudgetEdit(); }
    if (!conversationKey || m.conversationKey!==conversationKey) return;
    if (m.type==="usageChanged") { changed=true;updateLive(); }
    if (m.type==="usageSummaryStatus") by("summaryStatus").textContent=m.text;
    if (desktop && m.type==="callExportStatus") by("exportCallStatus").textContent=m.text;
    if (m.ticket!=null && m.ticket!==ticket) return;
    if (m.type==="requestInsightsError") {
      if (direction==="locate" || direction==="rankJump" || direction==="filteredJump") {
        pending=false; direction=undefined;
        history.lookupFailed();
        updateLive();
        return;
      }
      if (direction==="restore") {
        by("summaryStatus").textContent="Saved page unavailable. Showing the first page.";
        page(undefined,undefined);
        return;
      }
      if (direction==="filter") history.filterError(m.message);
      pending=false; direction=undefined;
      displayBudgetEdit();
      by("budgetStatus").textContent=(editBaseline!==undefined ? "Unsaved threshold changes. " : "")+m.message;
    }
    if (m.type!=="requestInsights") return;
    pending=false;
    const navigation=direction; direction=undefined;
    if (m.cost) cost=m.cost;
    if (navigation==="locate" || navigation==="rankJump" || navigation==="filteredJump") {
      if (navigation==="locate") history.locate(m,page);
      else if (navigation==="filteredJump") history.showFiltered(m,page);
      else history.showRank(m);
      describeExport();
      updateLive();
      return;
    }
    if (navigation==="totals") { history.setCost(cost); history.showTotals(m.matchingTotals,m.failureGroups); }
    else history.show(m,navigation);
    if (desktop && navigation!=="totals") describeExport();
    // Navigating the chart must leave edits and search results elsewhere in
    // the dialog intact. A filter chosen during the initial load still needs
    // the first complete snapshot to populate the remaining sections.
    if (["older","newer","stepOlder","stepNewer"].includes(navigation) || (navigation==="filter" && loaded)) {
      refreshBudget();
      by("saveBudget").disabled=running || !loaded;
      updateLive();
      return m.cost;
    }
    requests=m.requests; budget=m.budget ?? null; loaded=true;
    if (navigation==="saveBudget") editBaseline=undefined;
    by("copySummary").disabled=by("saveSummary").disabled=false;
    const start=Date.parse(m.startedAt);
    by("insightStart").textContent=Number.isFinite(start) ? new Date(start).toLocaleString() : "Unavailable";
    refreshBudget();
    displayBudgetEdit();
    if (running && editBaseline===undefined) by("budgetStatus").textContent+=" You can save after this turn finishes.";
    if (focusBudget && !amount.disabled && document.activeElement===budgetSummary) amount.focus();
    focusBudget=false;
    draw();
    updateLive();
    return m.cost;
  }};
}
