// The picker and router read the same public catalog. Never assume a currency.
function desktopModelRates(model) {
  if (model?.priceTier !== "paid") return;
  const {currency, inputPerMillion, outputPerMillion} = model.pricing || {};
  if (!currency || !Number.isFinite(inputPerMillion) || !Number.isFinite(outputPerMillion)) return;
  const rate = value => value.toLocaleString(undefined, {maximumSignificantDigits:15});
  const input = rate(inputPerMillion), output = rate(outputPerMillion);
  return {
    currency, input, output, rates:currency + " " + input + " / " + output,
    labeled:currency + " " + input + " in · " + output + " out",
    cacheOnly:!inputPerMillion && !outputPerMillion
  };
}

function modelPicker(by, post, onSelect, desktop) {
  const trigger = by("models"), dialog = by("modelDialog");
  const labelNode = desktop ? by("modelLabel") : trigger;
  const filters = by("modelFilters"), list = by("modelList");
  const automatic = by("modelAutomatic"), search = by("modelSearch");
  const sort = desktop && by("modelSort"), clearSearch = desktop && by("modelClearSearch");
  const fitFilter = by("modelFitFilter"), draftEstimate = by("modelDraftEstimate");
  const replyEstimate=desktop && by("replyEstimate"), replyFilter=desktop && by("modelReplyFilter");
  let replyOnly=false;
  const minInput=desktop && by("modelMinInput"),minReply=desktop && by("modelMinReply");
  function threshold(field) {
    let value=field?.value?.trim() || "";
    const separator=new Intl.NumberFormat().formatToParts(12345).find(part=>part.type==="group")?.value;
    if (separator && value.includes(separator)) {
      const plain=value.split(separator).join("");
      if (/^\d+$/.test(plain) && Number(plain).toLocaleString()===value) value=plain;
    }
    if (/^\d{1,3}(,\d{3})+$/.test(value)) value=value.replaceAll(",","");
    if (!value) return 0;
    const match=/^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(value);
    const count=match && Number(match[1])*({k:1000,m:1000000}[match[2].toLowerCase()] ?? 1);
    return Number.isSafeInteger(count) ? count : NaN;
  }
  const labels = {free: "Free", paid: "Paid", unknown: "Price unknown"};
  let catalog = [], favoriteModels = [], price = "all", favoritesOnly = false, fitsOnly = false;
  let imageRoutes, imageChoices = false, draft, route, routePending = false;

  function updateFilters() {
    for (const button of filters.querySelectorAll("button[data-filter]")) {
      const value = button.dataset.filter;
      const pressed = value==="sample" ? sampleOnly : value === "reply" ? replyOnly : value === "fit" ? fitsOnly : value === "favorites" ? favoritesOnly : price === value;
      button.setAttribute("aria-pressed", String(pressed));
    }
  }

  const inputLimit = model => Number.isFinite(model.inputCapacity)
    ? Math.floor(model.inputCapacity / (draft?.multiplier ?? 1)) : null;
  const supportsImages = model => !draft.images || imageRoutes.models.includes(model.id);
  const isExpected = id => !trigger.value && !route?.warning && route?.model === id;
  function fits(model) {
    const limit = inputLimit(model);
    return limit !== null && limit >= draft.tokens && supportsImages(model);
  }
  function inputCost(model) {
    if (model.priceTier === "free") return {currency:"",amount:0};
    const {currency,inputPerMillion}=model.pricing || {};
    if (currency && Number.isFinite(inputPerMillion))
      return {currency,amount:draft.tokens*inputPerMillion/1e6};
  }
  let sampleOnly=false, sample, resumeSampleSort=false;
  let samplePending=false, previousSample;
  function sampleAdvice(models) {
    const tools=by("sampleTools");
    if(!tools) return;
    tools.replaceChildren();
    by("sampleCompare").hidden=true;
    if(!sample || imageChoices) return;
    const button=(label,fn)=>{
      const action=document.createElement("button");
      action.type="button";
      action.textContent=label;
      action.onclick=fn;
      tools.append(action);
    };
    const best=Math.max(0,...models.filter(m=>inputLimit(m)>=sample.input && inputLimit(m)!==null).map(m=>m.maxOutputTokens || 0));
    if(best && best<sample.output) button("Try "+best.toLocaleString()+" reply tokens · largest verified fit",()=>{
      previousSample=sample;
      by("sampleOutput").value=String(best);
      render();
    });
    if(previousSample) button("Undo sample adjustment",()=>{
      by("sampleInput").value=String(previousSample.input);
      by("sampleOutput").value=String(previousSample.output);
      previousSample=undefined;
      render();
    });
    const priced=models.filter(m=>sampleEstimate(m).group===0);
    if(!priced.length) {
      const only=models.length===1 && models[0], reason=only && sampleEstimate(only);
      tools.append(" No cost ranking available. "+(only ? (only.displayName || only.id)+" · "+reason.note :
        models.length && models.every(m=>sampleEstimate(m).group===3) ? "No model meets both sample limits." : "No verified fit has known rates."));
      if(only && inputLimit(only)!==null && sample.input>inputLimit(only))
        button("Try "+inputLimit(only).toLocaleString()+" input tokens",()=>{
          previousSample=sample;
          by("sampleInput").value=String(inputLimit(only));
          render();
        });
    }
    const first=by("sampleFirst"), second=by("sampleSecond"), count=by("sampleCount");
    const prior=[first.value,second.value];
    const comparing=prior.every(id=>id && catalog.some(m=>m.id===id));
    if(priced.length<2 && !comparing) return;
    const pair=comparing?prior:priced.slice(0,2).map(m=>m.id);
    // Compare the chosen identities even when a filter removes a row from the list.
    const options=catalog.filter(m=>priced.includes(m) || pair.includes(m.id));
    const refresh=()=>{
      const [left,right]=[first,second].map(f=>options.find(m=>m.id===f.value));
      const [a,b]=[left,right].map(sampleEstimate), n=count.valueAsNumber;
      const currency=a.currency || b.currency;
      const fmt=x=>(currency || "Free")+" "+x.toLocaleString(undefined,{maximumSignificantDigits:6});
      const delta=b.amount-a.amount;
      const name=m=>m.displayName || m.id;
      const details=[left,right].map(m=>name(m)+" · "+sampleEstimate(m).note).join(" / ");
      by("sampleDifference").textContent= a.group || b.group ? details+" · Comparison paused." :
        a.currency && b.currency && a.currency!==b.currency ? "Choose two models in one currency. No conversion applied." :
        !count.value || !count.validity.valid ? "Enter 1 to 1,000,000 whole requests." :
        !sample.input && !sample.output ? "No tokens · No estimated charges." :
        details+" per request · "+n.toLocaleString()+" requests · "+name(left)+" "+fmt(a.amount*n)+" · "+name(right)+" "+fmt(b.amount*n)+
        (delta===0?" · Equal cost.":" · second costs "+fmt(Math.abs(delta))+(delta<0?" less":" more")+
        " per request · "+fmt(Math.abs(delta)*n)+" difference.")+" Standard rates without cache charges.";
    };
    for(const [index,field] of [first,second].entries()) {
      field.replaceChildren(...options.map(m=>new Option(m.displayName || m.id,m.id)));
      field.value=pair[index];
      field.onchange=()=>{
        const other=index?first:second;
        if(other.value===field.value) other.value=pair[index];
        pair.splice(0,2,first.value,second.value);
        refresh();
      };
    }
    by("sampleSwap").onclick=()=>{first.value=second.value;first.onchange();};
    count.oninput=refresh;
    refresh();
    by("sampleCompare").hidden=false;
  }
  function sampleEstimate(model) {
    if (!sample) return;
    const {input,output}=sample, limit=inputLimit(model), max=model.maxOutputTokens;
    const warnings=[];
    if (limit!==null && input>limit) warnings.push("Exceeds input limit by "+(input-limit).toLocaleString()+" (max "+limit.toLocaleString()+")");
    if (max && output>max) warnings.push("Exceeds reply limit by "+(output-max).toLocaleString()+" (max "+max.toLocaleString()+")");
    if (warnings.length) return {group:3,note:warnings.join(" · ")};
    if (limit===null || !max) return {group:2,note:"Limits unknown"};
    if (model.priceTier==="free") return {group:0,note:"Free",currency:"",amount:0};
    const rate=desktopModelRates(model);
    if (!rate || rate.cacheOnly) return {group:1,note:"Price unknown"};
    const amount=(model.pricing.inputPerMillion*input+model.pricing.outputPerMillion*output)/1e6;
    return {group:0,currency:rate.currency,amount,note:rate.currency+" "+amount.toLocaleString(undefined,{maximumSignificantDigits:6})};
  }
  function updateSample() {
    const input=by("sampleInput"), output=by("sampleOutput");
    if (!input?.validity || !output?.validity) return;
    const invalid=[];
    for (const [field,label] of [[input,"Input"],[output,"Reply"]]) {
      field.setAttribute("aria-invalid",String(!field.validity.valid));
      if (!field.validity.valid) invalid.push(label);
    }
    const active=input.value || output.value || invalid.length;
    const next=!invalid.length && input.value && output.value?{input:input.valueAsNumber,output:output.valueAsNumber}:undefined;
    samplePending=!!sample && !next && !imageChoices;
    if(!samplePending) sample=next;
    list.inert=samplePending;
    by("sampleStatus").textContent=invalid.length?invalid.join(" and ")+" tokens must be whole numbers from 0 to 1,000,000,000.":
      active && !sample ? "Enter the "+(input.value ? "sample reply" : "input")+" length to estimate the sample cost." :
      "Enter both lengths to estimate standard rates without cache charges.";
    if(samplePending) by("sampleStatus").textContent+=" Pending · last valid results are paused. Complete both fields or Reset.";
    const summary=invalid.length || samplePending ? "Check values" : sample ?
      sample.input.toLocaleString()+" in · "+sample.output.toLocaleString()+" out" : active ? "Incomplete" : "";
    by("modelSampleHeading").textContent=summary && !by("modelSample").open ? "Sample cost · "+summary : "Sample cost";
    by("resetSample").hidden=imageChoices || (!active && !samplePending);
    by("modelSampleFilter").hidden=!sample && !sampleOnly;
    by("modelSampleFilter").textContent=sample?"Fits sample":"Fits sample (paused)";
    for (const option of sort.options) option.disabled=option.value==="sample"?!sample:!!option.value && !draft;
    if (sort.value==="sample" && !sample) resumeSampleSort=!!active;
    if (sort.selectedOptions[0]?.disabled) sort.value="";
    if (sample && resumeSampleSort) {sort.value="sample";resumeSampleSort=false;}
  }
  function compareDraft(a,b) {
    if (sample && sort?.value==="sample") {
      const left=sampleEstimate(a), right=sampleEstimate(b);
      return left.group-right.group || (left.group?0:left.currency.localeCompare(right.currency) || left.amount-right.amount);
    }
    if (!draft || !sort?.value) return 0;
    if (sort.value==="room") return (inputLimit(b) ?? -1)-(inputLimit(a) ?? -1);
    const left=inputCost(a), right=inputCost(b);
    if (!left || !right) return Number(!left)-Number(!right);
    return left.currency.localeCompare(right.currency) || left.amount-right.amount;
  }

  function showSelection(keepMissing = false) {
    const selected = catalog.find(model => model.id === trigger.value);
    const missing = keepMissing && !selected && !!trigger.value;
    if (!selected && !missing) trigger.value = "";
    const notice = by("draftModelNotice");
    if (notice) {
      notice.hidden = !missing;
      notice.textContent = missing ? "Draft model “"+trigger.value+"” is unavailable. Choose a model before sending." : "";
    }
    showTrigger(selected, missing);
    automatic.setAttribute("aria-pressed", String(!trigger.value));
  }

  function replyWarning() {
    const warning=desktop && by("replyWarning");
    if (!warning) return;
    const target=route?.directive ? route.model : trigger.value;
    const limit=catalog.find(model=>model.id===target)?.maxOutputTokens;
    const estimate=replyEstimate.valueAsNumber;
    warning.hidden=!(draft && limit && replyEstimate.validity.valid && estimate>limit);
    if (!warning.hidden) {
      warning.textContent=limit.toLocaleString()+" limit";
      warning.title="Reply limit "+limit.toLocaleString()+" · "+(estimate-limit).toLocaleString()+" short. Show models that fit both estimates.";
      warning.setAttribute("aria-label",warning.title);
      warning.onclick=()=>{
        favoritesOnly=false;
        price="all";
        fitsOnly=replyOnly=true;
        updateFilters();
        open(false);
      };
    }
  }

  function showTrigger(selected, missing) {
    const label = selected?.displayName || trigger.value || "Automatic model";
    const help = missing ? "The saved model "+trigger.value+" is unavailable. Choose a model before sending." :
      selected ? "You selected "+selected.id+". Open to change models or return to automatic routing." :
      "Your routing profile chooses a model for each request. Open to choose one yourself.";
    let caption = label;
    const routeName = route?.model && (catalog.find(model => model.id === route.model)?.displayName || route.model);
    if (routePending) caption = "Checking model…";
    else if (route?.warning) caption = route.shortfall ? (routeName || label)+" · "+route.warning : route.warning;
    else if (route?.directive && routeName) caption = "Draft · " + routeName;
    else if (!trigger.value && routeName) caption = "Auto · " + routeName;
    labelNode.textContent = caption;
    trigger.dataset.automatic = String(!trigger.value);
    trigger.dataset.compact = routePending ? "Checking…" : route?.shortfall ? (routeName || label) : route?.warning ? "Check model" :
      route?.directive ? "Draft model" : !trigger.value ? "Auto" : "";
    trigger.dataset.routed = String(Boolean(routeName && trigger.dataset.compact === "Auto"));
    trigger.dataset.warning = String(Boolean(!routePending && route?.warning));
    const detail = routePending ? "Estimating model…" : route?.warning || (routeName && "Expected model · " + routeName);
    if (desktop) by("expectedModel").textContent = route?.shortfall || detail || "";
    trigger.setAttribute("aria-description", detail ? detail + ". " + help : help);
    trigger.setAttribute("aria-label", "Choose model, current selection: " + label + (route?.shortfall ? ". "+route.shortfall : ""));
    trigger.title = detail || help;
    // The draft's model directive is applied after setDraft, when the trigger updates.
    replyWarning();
  }

  function choose(id) {
    if(samplePending && id) return;
    trigger.value = id;
    route = undefined;
    showSelection();
    closePicker();
    render();
    onSelect();
  }
  function closePicker() {
    dialog.close();
    by("prompt").focus();
  }

  function span(className, text) {
    const node = document.createElement("span");
    node.className = className;
    node.textContent = text;
    return node;
  }

  function editorChoice(choice, model, name) {
    const heading = span("model-heading", "");
    heading.append(span("model-name", name), span("model-price", labels[model.priceTier] || labels.unknown));
    choice.append(heading);
    if (name !== model.id) choice.append(span("model-id", model.id));
    choice.append(span("model-description", model.description));
    if (draft) {
      const limit = inputLimit(model);
      let detail = limit === null ? "Input limit unknown" :
        (limit >= draft.tokens ? "Fits estimated input" : "Too small for estimated input") +
        " · " + limit.toLocaleString() + " usable input tokens";
      if (!supportsImages(model)) detail += " · No image support";
      choice.append(span("model-fit", detail));
    }
  }

  function capacitySummary(model) {
    const format=value=>value==null ? "unknown" : value.toLocaleString();
    return "Total context "+format(model.contextWindow)+" · Reply reserve "+format(model.maxOutputTokens)+
      " · Usable input "+format(inputLimit(model));
  }
  function showCapacity(model,prefix="") {
    const detail=by("modelCapacityDetail"), label=prefix+(model.displayName || model.id);
    if (model.contextWindow!=null || model.maxOutputTokens!=null || inputLimit(model)!==null) {
      detail.textContent=label+" · "+capacitySummary(model);
      return;
    }
    const limits=document.createElement("details"), summary=document.createElement("summary");
    summary.textContent=label;
    limits.append(summary,"Limits unavailable · "+capacitySummary(model));
    detail.replaceChildren(limits);
  }
  function previewCapacity() {
    const expected=catalog.find(model=>isExpected(model.id));
    if (expected && !route.shortfall) showCapacity(expected,"Estimated route · ");
    else by("modelCapacityDetail").textContent="";
  }
  function desktopChoice(choice, model, name, pricing, sharedCurrency) {
    const identity = span("model-identity", "");
    identity.append(span("model-name", name), span("model-expected", "Likely model"));
    const description = model.capabilitiesText || model.description;
    // The catalog generates this fallback even when there is no special capability to show.
    if (description && description !== "Text input") identity.append(span("model-description", description));
    if (name !== model.id) {
      const id = span("model-id", model.id);
      id.setAttribute("aria-hidden", "true");
      identity.append(id);
      choice.setAttribute("aria-description", model.id);
    }
    choice.title = model.id;
    const limit = inputLimit(model);
    const capacity = span("model-capacity", "");
    capacity.dataset.unknown = String(limit === null);
    const amount = span("model-limit", limit === null ? "Limit unknown" : limit.toLocaleString());
    if (limit !== null) amount.append(span("model-unit", " tokens"));
    capacity.append(amount);
    const details=capacitySummary(model);
    capacity.title=details;
    choice.title=model.id+" · "+details;
    choice.setAttribute("aria-description",choice.title);
    // Focus must not insert a row above the pointer between press and release.
    const detail=by("modelCapacityDetail");
    if (detail) choice.addEventListener("focus",()=>showCapacity(model));
    if (draft) {
      let fit = "";
      if (!supportsImages(model)) fit = "No image support";
      else if (limit !== null && limit < draft.tokens) fit = "Draft too large · "+(draft.tokens-limit).toLocaleString()+" short";
      else if (limit !== null) capacity.append(span("model-room",(sample?"Draft · ":"")+(limit-draft.tokens).toLocaleString()+" left"));
      if (fit) {
        capacity.append(span("model-fit", fit));
      }
    }
    const price = span("model-price", labels[model.priceTier] || labels.unknown);
    price.dataset.tier = model.priceTier || "unknown";
    if (model.priceTier==="free" && pricing) {
      identity.append(span("model-free", "Free"));
      const pair=span("model-rate","");
      for (const key of ["input","output"]) {
        const zero=span("model-"+key,"0");
        if (pricing[key+"Spacer"]) zero.dataset.spacer=pricing[key+"Spacer"];
        pair.append(zero);
      }
      price.replaceChildren(pair);
      price.title="Free for both input and output";
    }
    if (model.priceTier === "paid") {
      if (pricing) {
        const {rates, cacheOnly} = pricing;
        // A cache-only charge still makes this a paid model.
        const detail = span("model-rate", "");
        detail.setAttribute("aria-hidden", "true");
        for (const key of ["input","output"]) {
          const value=span("model-"+key,pricing[key]);
          if (pricing[key+"Spacer"]) value.dataset.spacer=pricing[key+"Spacer"];
          detail.append(value);
        }
        price.title = rates + " input / output per million tokens";
        price.textContent = "";
        const qualifier = [cacheOnly && "Paid", !sharedCurrency && pricing.currency].filter(Boolean).join(" · ");
        if (qualifier) price.append(span("model-rate-tier", qualifier));
        price.append(detail, span("model-rate-units", pricing.labeled+" / 1M tokens"));
      } else price.textContent = "Paid · rates unknown";
    }
    const replyTokens=replyEstimate?.valueAsNumber;
    const overCap=draft && model.maxOutputTokens && replyEstimate?.validity.valid && replyTokens>model.maxOutputTokens;
    if (model.maxOutputTokens) capacity.append(span(overCap ? "model-fit" : "model-output-limit",
      (overCap ? "Reply exceeds " : "Reply ≤ ")+model.maxOutputTokens.toLocaleString()));
    if (draft && model.priceTier!=="free") {
      const estimate=inputCost(model);
      const cost=span("model-draft-cost",estimate ? (sample?"Draft input ≈ ":"≈ ")+estimate.currency+" "+
        estimate.amount.toLocaleString(undefined,{maximumSignificantDigits:4})+" input" : "Input cost unknown");
      cost.title="Estimate for this draft at the full uncached input rate. Excludes output and cache charges.";
      price.append(cost);
      if (!overCap && Number.isFinite(replyTokens) && replyEstimate.validity.valid) {
        const rate=model.pricing?.outputPerMillion;
        const output=Number.isFinite(rate) ? replyTokens*rate/1e6 : undefined;
        const money=amount=>model.pricing.currency+" "+amount.toLocaleString(undefined,{maximumSignificantDigits:4});
        const text=estimate && output!==undefined
          ? "≈ "+money(output)+" output · "+money(estimate.amount+output)+" total"
          : "Total cost unknown";
        const total=span("model-draft-cost model-total-cost",text);
        total.title="Estimated input plus "+replyTokens.toLocaleString()+" output tokens at standard rates, excluding cache charges.";
        price.append(total);
      }
    }
    const estimate=sampleEstimate(model);
    if (estimate) {
      const total=span("model-draft-cost",(estimate.group===0?"Sample total":"Sample")+" · "+estimate.note);
      total.title=sample.input.toLocaleString()+" input + "+sample.output.toLocaleString()+" reply tokens · standard rates";
      identity.append(total);
      if(limit!==null && sample.input<=limit)
        capacity.append(span("model-room","Sample · "+(limit-sample.input).toLocaleString()+" left"));
    }
    choice.append(identity, price, capacity);
  }

  function rowFor(model, favorite, pricing, sharedCurrency) {
    const row = document.createElement("li");
    row.className = "model-row";
    row.dataset.model = model.id;
    if (desktop) row.dataset.expected = String(isExpected(model.id));
    const choice = document.createElement("button");
    choice.type = "button";
    choice.className = "model-choice";
    choice.setAttribute("aria-pressed", String(model.id === trigger.value));
    const name = model.displayName || model.id;
    if (desktop) desktopChoice(choice, model, name, pricing, sharedCurrency);
    else editorChoice(choice, model, name);
    choice.onclick = () => choose(model.id);

    const star = document.createElement("button");
    star.type = "button";
    star.className = "model-star";
    star.textContent = favorite ? "★" : "☆";
    star.setAttribute("aria-label", "Favorite " + name);
    star.setAttribute("aria-pressed", String(favorite));
    star.title = favorite ? "Remove from favorites" : "Add to favorites";
    star.onclick = () => post("setModelFavorite", {id: model.id, favorite: !favorite});
    row.append(choice, star);
    if (desktop && draft && replyEstimate.validity.valid && replyEstimate.valueAsNumber>model.maxOutputTokens) {
      const cap=document.createElement("button");
      cap.type="button";
      cap.className="estimate-cap";
      cap.textContent="Estimate at "+model.maxOutputTokens.toLocaleString()+" tokens";
      cap.onclick=()=>{
        replyEstimate.value=String(model.maxOutputTokens);
        render();
        replyEstimate.focus();
      };
      row.append(cap);
    }
    return row;
  }

  let lastMinimum=0,lastOutput=0;
  function render() {
    const focus = document.activeElement;
    const focusedRow = focus?.closest(".model-row");
    const ranks = new Map(favoriteModels.map((id, rank) => [id, rank]));
    const query = search.value.trim().toLowerCase();
    const terms = query.split(/\s+/);
    const min=threshold(minInput),max=threshold(minReply),invalidLimit=Number.isNaN(min+max);
    if (!invalidLimit) {lastMinimum=min;lastOutput=max;}
    const minimum=lastMinimum,output=lastOutput;
    const named=[];
    const limited=desktop && !imageChoices && (minimum!==0 || output!==0);
    let unknown=0;
    const matches = catalog.filter(model => {
      const description = [model.id,model.displayName,model.description,model.capabilitiesText,...(model.capabilities || [])].join(" ").toLowerCase();
      if (!terms.every(term=>description.includes(term))) return false;
      named.push(model);
      if (!limited) return true;
      const limit=inputLimit(model);
      if ((minimum && limit==null) || (output && !model.maxOutputTokens)) {unknown++;return false;}
      return (limit ?? 0)>=minimum && (model.maxOutputTokens ?? 0)>=output;
    });
    if (desktop && by("modelLimits")) {
      previewCapacity();
      by("modelLimits").hidden=imageChoices;
      by("modelLimitHeading").textContent=limited ?
        "Minimum tokens · "+(minInput.value || "Any")+" in · "+(minReply.value || "Any")+" out" : "Minimum token limits";
      updateSample();
      if(by("sampleTools")) {
        by("sampleTools").hidden=samplePending;
        if(samplePending) {by("sampleCompare").hidden=true;return;}
      }
      minInput?.setAttribute("aria-invalid",String(Number.isNaN(min)));
      minReply?.setAttribute("aria-invalid",String(Number.isNaN(max)));
      by("modelLimitStatus").textContent=invalidLimit ? "Use 64,000 or 64K. Showing the last valid limits." :
        unknown ? unknown+" excluded with unknown limits." : "";
    }
    const replyTokens=replyEstimate?.valueAsNumber;
    const validReply=draft && replyEstimate?.validity?.valid && Number.isFinite(replyTokens);
    const supportsReply=model=>!validReply || model.maxOutputTokens>=replyTokens;
    if (replyFilter) {
      replyFilter.hidden=!validReply && !replyOnly;
      replyFilter.textContent=!validReply && replyOnly ? "Fits reply (paused)" : "Fits reply";
      replyWarning();
      replyFilter.setAttribute("aria-pressed",String(replyOnly));
      const unknown=matches.filter(model=>!model.maxOutputTokens).length;
      replyFilter.title="Show models that can reply with the estimated token count. "+unknown+" unknown limits excluded.";
    }
    const fitsSample=model=>!sample || sampleEstimate(model).group<2;
    const eligible = model => imageChoices ? imageRoutes.models.includes(model.id) :
      (price === "all" || model.priceTier === price) && (!favoritesOnly || ranks.has(model.id)) && (!fitsOnly || fits(model)) && (!replyOnly || supportsReply(model)) && (!sampleOnly || fitsSample(model));
    const visible=matches.filter(eligible);
    if(desktop && by("modelLimits")) {
      const expected=catalog.find(model=>isExpected(model.id));
      const note=by("modelFilterReason");
      const excluded=expected && !imageChoices && !visible.includes(expected);
      note.hidden=!excluded;
      if(excluded) {
        const reasons=[];
        if(!named.includes(expected)) reasons.push("search");
        if(minimum && (inputLimit(expected)??0)<minimum) reasons.push("input minimum");
        if(output && (expected.maxOutputTokens??0)<output) reasons.push("reply minimum");
        if(sampleOnly && !fitsSample(expected)) reasons.push("sample");
        note.textContent="Filters only affect manual choices. Automatic routing still expects "+
          (expected.displayName||expected.id)+" · outside "+(reasons.join(", ")||"current filters")+".";
      }
      const recent=recentQueries.get(activeChat);
      const resume=by("modelResumeQuery");
      resume.hidden=!!search.value || !recent || imageChoices;
      resume.textContent="Search again · "+(recent||"").slice(0,42);
      resume.onclick=()=>{search.value=recent;render();search.focus();};
    }
    const sampleUnknown=by("modelUnknown");
    const showSample=desktop && sampleOnly && sample && !imageChoices;
    if (sampleUnknown) {
      const absent=showSample?matches.filter(model=>sampleEstimate(model).group===2):[];
      sampleUnknown.hidden=!absent.length;
      sampleUnknown.querySelector("summary").textContent=absent.length+" with unknown limits · outside verified matches";
      sampleUnknown.querySelector("p").textContent=absent.map(model=>model.displayName||model.id).join(", ");
    }
    const exactName = model => query === model.id.toLowerCase() || query === model.displayName?.toLowerCase();
    visible.sort((a, b) => Number(exactName(b)) - Number(exactName(a)) || compareDraft(a,b) ||
      (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size));
    const rates = desktop ? visible.map(desktopModelRates) : [];
    let sharedCurrency;
    if (desktop) {
      const currencies = new Set(rates.map(pricing => pricing?.currency).filter(Boolean));
      // Only show numeric zeroes when the list has In and Out columns.
      if (currencies.size) visible.forEach((model,i)=>{
        if (model.priceTier==="free") rates[i]={input:"0",output:"0"};
      });
      // Align decimal points within each visible column, without rounding
      // small rates or adding zeros to the accessible or copied value.
      const decimal=new Intl.NumberFormat().formatToParts(1.5).find(part=>part.type==="decimal").value;
      const amounts=rates.filter(Boolean);
      // Avoid pushing a lone digit to the outer edge of each price column.
      if (amounts.length && amounts.every(rate=>rate.input.length===1 && rate.output.length===1))
        by("modelDialog").dataset.shortRates="";
      else delete by("modelDialog").dataset.shortRates;
      for (const key of ["input","output"]) {
        const fraction=rate=>rate[key].split(decimal)[1]?.length || 0;
        // Very precise prices can wrap. Keep them from widening every row.
        const digits=Math.min(4,Math.max(0,...amounts.map(fraction)));
        for (const rate of amounts) {
          const places=fraction(rate);
          if (places<digits) rate[key+"Spacer"]=(places ? "" : decimal)+"0".repeat(digits-places);
        }
      }
      if (currencies.size === 1) [sharedCurrency] = currencies;
      const identity=span("model-name-heading","Model");
      const heading = span("model-prices", currencies.size ? "" : "Price");
      if (currencies.size) heading.append(span("model-rate-caption",(sharedCurrency || "Rates")+" per 1M tokens"));
      if (currencies.size) {
        const pair = span("model-rate", "");
        pair.append(span("model-input", "In"), span("model-output", "Out"));
        heading.append(pair);
      }
      const context=span("model-context","Usable context");
      context.title="Usable input tokens after reply reserve";
      context.append(" ",span("model-context-unit","tokens"));
      by("modelColumns").replaceChildren(identity, heading, context);
    }
    const rows = visible.map((model, index) => rowFor(model, ranks.has(model.id), rates[index], sharedCurrency));
    list.replaceChildren(...rows);
    if(desktop && by("sampleTools")) {
      sampleAdvice(matches.filter(m=>(price==="all" || m.priceTier===price) && (!favoritesOnly || ranks.has(m.id)) && (!fitsOnly || fits(m)) && (!replyOnly || supportsReply(m))));
      if(sample && sort.value==="sample") {
        let group;
        rows.forEach((row,index)=>{
          const type=sampleEstimate(visible[index]).group;
          if(type!==group) row.querySelector(".model-name")?.prepend(span("model-rate-group",["Priced fits","Price unknown","Limits unknown","Does not fit"][type]));
          group=type;
        });
      }
      by("namedLimits")?.remove?.();
      if(!visible.length && query && named.length===1 && limited && !invalidLimit && !imageChoices) {
        const model=named[0], input=inputLimit(model), reply=model.maxOutputTokens;
        const short=[];
        if(minimum && (input??0)<minimum) short.push(input==null?"input unknown":"input "+input.toLocaleString()+" · "+(minimum-input).toLocaleString()+" short");
        if(output && (reply??0)<output) short.push(!reply?"reply unknown":"reply "+reply.toLocaleString()+" · "+(output-reply).toLocaleString()+" short");
        if(short.length) {
          const note=document.createElement("div"), adjust=document.createElement("button");
          note.id="namedLimits";
          note.textContent=(model.displayName||model.id)+" · "+short.join(" · ")+" ";
          adjust.textContent="Relax these limits";
          adjust.type="button";
          adjust.onclick=()=>{
            if(minimum>(input??0)) minInput.value=input || "";
            if(output>(reply??0)) minReply.value=reply || "";
            render();
          };
          note.append(adjust);
          by("modelEmpty").after(note);
        }
      }
    }
    const filterCount = imageChoices ? 0 : Number(price !== "all") + Number(favoritesOnly) + Number(fitsOnly) + Number(replyOnly) + Number(sampleOnly) + Number(limited);
    by("modelMatchCount").textContent = rows.length + (rows.length === 1 ? " model" : " models");
    if (desktop && !imageChoices && route?.shortfall) {
      by("modelRouteAction").hidden=fitsOnly && !route.directive;
      by("expectedModel").textContent=route.shortfall;
      if (fitsOnly) by("modelMatchCount").textContent+=" fit the estimated input";
    }
    by("modelClearFilters").hidden = !filterCount && (desktop || !query);
    let autoMatch=false;
    if (desktop) {
      const invalid=draft && !replyEstimate.validity.valid;
      replyEstimate.setAttribute("aria-invalid",String(!!invalid));
      const problem=by("estimateProblem"), clear=by("clearEstimate");
      problem.hidden=clear.hidden=!invalid;
      problem.textContent=invalid ? "Enter a whole number from 1 to 10,000,000." : "";
      clear.onclick=()=>{replyEstimate.value="";render();replyEstimate.focus();};
      clearSearch.hidden=!search.value;
      sort.hidden=!draft && !sample;
      autoMatch = !automatic.hidden && !visible.some(exactName) &&
        terms.some(term => ["auto", "automatic", "router", "routing"].includes(term)) &&
        terms.every(term => ["auto", "automatic", "model", "router", "routing", "profile"].includes(term));
      automatic.dataset.match = String(autoMatch);
      if (autoMatch) by("modelMatchCount").textContent="Enter chooses Automatic"+(rows.length ? " · "+rows.length+" models" : "");
    }
    if (desktop) by("modelColumns").hidden = !rows.length;
    const empty = by("modelEmpty");
    empty.hidden = rows.length > 0 || autoMatch;
    if (desktop) {
      const relax=by("modelRelax");
      by("modelAlternatives").replaceChildren(relax);
      relax.hidden=imageChoices || !matches.length || empty.hidden;
      if (!empty.hidden && limited && !invalidLimit) {
        const candidates=named.filter(eligible);
        function offer(field,label,value) {
          const use=document.createElement("button");
          use.type="button";
          use.textContent=label;
          use.onclick=()=>{field.value=value;render();search.focus();};
          by("modelAlternatives").append(use);
        }
        const inputs=candidates.filter(m=>(inputLimit(m) ?? 0)>=minimum);
        const best=Math.max(0,...inputs.map(m=>m.maxOutputTokens || 0));
        if (output && best>0 && best<output) {
          const count=inputs.filter(m=>m.maxOutputTokens===best).length;
          offer(minReply,"Use "+best.toLocaleString()+" reply tokens · highest known fit · "+count+" available",String(best));
        }
        for (const [field,limit,name,other,read] of [
          [minInput,minimum,"input",m=>(m.maxOutputTokens || 0)>=output,inputLimit],
          [minReply,output,"reply",m=>(inputLimit(m) ?? 0)>=minimum,m=>m.maxOutputTokens]
        ]) {
          const options=candidates.filter(other);
          if (!limit || !options.length) continue;
          const one=options.length===1 && options[0];
          const target=one ? (one.displayName || one.id)+" · "+(read(one)?.toLocaleString() || "unknown")+" "+name : options.length+" matches";
          offer(field,"Clear "+name+" minimum · "+target,"");
        }
      }
      if (!relax.hidden) {
        if (replyOnly && validReply) {
          const best=matches.filter(m=>fits(m) && (price==="all" || m.priceTier===price) && (!favoritesOnly || ranks.has(m.id)))
            .reduce((n,m)=>Math.max(n,m.maxOutputTokens || 0),0);
          if (best && best<replyTokens) {
            const adjust=document.createElement("button");
            adjust.type="button";
            adjust.textContent="Use "+best.toLocaleString()+" · highest reply limit that fits input ("+(replyTokens-best).toLocaleString()+" short)";
            adjust.onclick=()=>{replyEstimate.value=String(best);render();replyEstimate.focus();};
            relax.before(adjust);
          }
        }
        // Remove the smallest set of filters needed to reveal a match.
        const rules=[
          [labels[price],m=>price!=="all" && m.priceTier!==price,()=>{price="all";}],
          ["Favorites",m=>favoritesOnly && !ranks.has(m.id),()=>{favoritesOnly=false;}],
          ["Fits this draft",m=>fitsOnly && !fits(m),()=>{fitsOnly=false;}],
          ["Fits sample",m=>sampleOnly && !fitsSample(m),()=>{sampleOnly=false;}],
          ["Fits reply",m=>replyOnly && !supportsReply(m),()=>{replyOnly=false;}],
        ];
        const excluded=matches.map(model=>rules.filter(([,test])=>test(model)));
        const minimum=Math.min(...excluded.map(set=>set.length));
        const alternatives=new Map();
        for (const set of excluded) {
          if (set.length!==minimum) continue;
          const key=set.map(rule=>rule[0]).join(" + ");
          if (!alternatives.has(key)) alternatives.set(key,{clear:set,count:0});
          alternatives.get(key).count++;
        }
        let first=true;
        for (const [key,{clear,count}] of alternatives) {
          const button=first ? relax : document.createElement("button");
          first=false;
          button.type="button";
          button.textContent="Show "+count+(count===1 ? " match" : " matches")+" outside "+key;
          button.onclick=()=>{
            for (const [,,remove] of clear) remove();
            updateFilters();
            render();
            search.focus();
          };
          if (button!==relax) relax.after(button);
        }
      }
    }
    empty.textContent = showSample && matches.length && !matches.some(fitsSample) ?
      "No verified fit among "+matches.length+(matches.length===1?" model":" models")+" for this sample." : invalidLimit ? "Check the token minimum above." : limited ? "No models meet these filters. Lower the limits or clear filters." : query ? "No matching models in this view." : filterCount > 1 ? "No models match these filters." :
      imageChoices ? "No image-capable models are configured." : favoritesOnly ? "Star a model to see it here." :
      replyOnly && validReply ? "No model fits the estimated reply." :
      fitsOnly ? "No model has a known limit that fits this draft." :
      price === "all" ? "No models are configured." : "No " + price + " models in this profile.";
    if (focusedRow) {
      const replacement = rows.find(row => row.dataset.model === focusedRow.dataset.model);
      (replacement?.querySelector("." + focus.className) || search).focus();
    }
  }

  function setImageChoices(onlyImages) {
    imageChoices = onlyImages;
    by("modelHeading").textContent = onlyImages ? "Choose an image-capable model" : "Choose a model";
    filters.hidden = onlyImages;
    automatic.hidden = onlyImages && !imageRoutes.profiles.includes(by("presets").value);
  }
  const recentQueries=new Map();
  let activeChat;
  if(desktop && by("modelLimits")) {
    const limits=by("modelLimits"), samplePanel=by("modelSample");
    const compact=document.createElement("button"), resume=document.createElement("button"), note=document.createElement("small");
    compact.id="modelCollapse";resume.id="modelResumeQuery";note.id="modelFilterReason";
    resume.type=compact.type="button";
    compact.textContent="Filters";
    compact.title="Collapse filters";
    compact.setAttribute("aria-label",compact.title);
    compact.setAttribute("aria-controls","modelLimits modelSample");
    compact.hidden=resume.hidden=note.hidden=true;
    by("modelMatchCount").after(compact);
    limits.before(resume,note);
    const toggle=()=>{compact.hidden=!limits.open && !samplePanel.open;};
    limits.addEventListener("toggle",toggle);samplePanel.addEventListener("toggle",toggle);
    compact.onclick=()=>{
      limits.open=samplePanel.open=false;
      (list.querySelector(".model-choice") || search).focus();
    };
  }
  function open(onlyImages) {
    setImageChoices(onlyImages);
    by("modelStatus").textContent = "";
    search.value = "";
    render();
    // Keep search stationary as filters shorten the list, but leave enough room
    // for the optional limit fields and sample prices when they expand.
    if (desktop) dialog.style.minHeight = "";
    dialog.showModal();
    if (desktop) dialog.style.minHeight = "min("+dialog.offsetHeight+"px, var(--model-max-height))";
    post("getModelFavorites");
  }
  trigger.onclick = () => open(false);
  if (desktop) by("draftFindFit").onclick=()=>{
    if (route?.directive) { by("modelRouteAction").click(); return; }
    favoritesOnly=false;
    price="all";
    fitsOnly=!!draft;
    updateFilters();
    open(false);
  };
  if (by("chooseImageModel")) by("chooseImageModel").onclick = () => open(true);
  dialog.onclose = () => {
    if(desktop && !imageChoices && search.value.trim() && activeChat) {
      recentQueries.set(activeChat,search.value.trim());
      if(recentQueries.size>32) recentQueries.delete(recentQueries.keys().next().value);
    }
    if (!dialog.open && imageChoices) {
      setImageChoices(false);
      search.value = "";
      render();
    }
  };
  by("closeModels").onclick = closePicker;
  dialog.oncancel = event => {
    event.preventDefault();
    closePicker();
  };
  if (desktop && by("sampleInput")) {
    by("modelSample").ontoggle=updateSample;
    by("resetSample").onclick=()=>{
      by("sampleFirst").replaceChildren();by("sampleSecond").replaceChildren();
      by("sampleInput").value=by("sampleOutput").value="";
      previousSample=sample=undefined;
      resumeSampleSort=sampleOnly=false;updateFilters();render();by("modelSampleHeading").focus();
    };
    by("sampleInput").oninput=by("sampleOutput").oninput=()=>{previousSample=undefined;render();};
    by("modelKeys").textContent="Tab to a model for limits · ↑ ↓ browse · Enter selects · Esc closes";
  }
  dialog.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closePicker();
      return;
    }
    if(samplePending) return;
    if (desktop && event.key==="ArrowDown" && filters.contains(event.target) && event.target.closest("button[data-filter]")) {
      event.preventDefault();
      list.querySelector(".model-choice")?.focus();
      return;
    }
    const fromSearch = event.target === search;
    const autoMatch = desktop && automatic.dataset.match === "true";
    const firstChoice=()=>autoMatch ? automatic : list.querySelector(".model-choice");
    if (desktop && fromSearch && event.key === "Tab" && search.value.trim()) {
      const match = firstChoice();
      if (match) { event.preventDefault(); match.focus(); }
      return;
    }
    if (!fromSearch && !(autoMatch && event.target===automatic) && !event.target.matches(".model-choice")) return;
    if (event.key === "Enter" && fromSearch) {
      event.preventDefault();
      firstChoice()?.click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const choices = Array.from(list.querySelectorAll(".model-choice"));
    if (autoMatch) choices.unshift(automatic);
    if (!choices.length) return;
    const step = event.key === "ArrowDown" ? 1 : -1;
    const index = fromSearch ? (step === 1 ? 0 : choices.length - 1) :
      (choices.indexOf(event.target) + step + choices.length) % choices.length;
    choices[index].focus();
  };
  search.oninput = render;
  if (minInput && minReply) minInput.oninput=minReply.oninput=render;
  if (desktop) {
    sort.onchange=()=>{resumeSampleSort=false;render();};
    if (replyEstimate) replyEstimate.oninput=render;
    clearSearch.onclick=()=>{
      search.value="";
      render();
      search.focus();
    };
  }
  by("modelClearFilters").onclick = () => {
    if (minInput && minReply) minInput.value=minReply.value="";
    if (!imageChoices) {
      price = "all";
      favoritesOnly = fitsOnly = sampleOnly = replyOnly = false;
      updateFilters();
    }
    if (!desktop) search.value = "";
    render();
    search.focus();
  };
  automatic.onclick = () => choose("");
  filters.onclick = event => {
    const button = event.target.closest("button[data-filter]");
    if (!button) return;
    const value = button.dataset.filter;
    if (value === "favorites") favoritesOnly = !favoritesOnly;
    else if (value === "fit") fitsOnly = !fitsOnly;
    else if (value === "sample") sampleOnly=!sampleOnly;
    else if (value === "reply") replyOnly = !replyOnly;
    else price = value;
    updateFilters();
    render();
  };
  function receive(message,draftModel) {
    if (message.type === "ready") {
      activeChat=message.draftKey || message.conversationKey;
      catalog = message.modelCatalog;
      imageRoutes = message.imageRoutes;
      favoriteModels = message.favoriteModels;
      if (draftModel !== undefined) trigger.value = draftModel;
      showSelection(draftModel !== undefined);
      render();
    } else if (message.type === "conversationModel" && draftModel !== undefined) {
      trigger.value = draftModel;
      showSelection(true);
      render();
    } else if (message.type === "modelFavorites") {
      // The response to opening the picker usually confirms the current list.
      // Keep the live buttons in place while the user is focusing or pressing one.
      if (desktop && favoriteModels.length === message.favoriteModels.length &&
          favoriteModels.every((id,index) => id === message.favoriteModels[index])) return;
      favoriteModels = message.favoriteModels;
      render();
    }
  }
  function setDraft(estimate, images = false) {
    draft = Number.isFinite(estimate?.estimatedTokens) ? {
      tokens:estimate.estimatedTokens, multiplier:estimate.pickerContextMultiplier ?? 1, images
    } : undefined;
    fitFilter.hidden = draftEstimate.hidden = !draft;
    if (replyEstimate) by("replyEstimateLabel").hidden=!draft;
    draftEstimate.textContent = draft ? (desktop ? "Draft · ~" : "Estimated input for this draft: ") + draft.tokens.toLocaleString() + " tokens" : "";
    if (!draft && fitsOnly) {
      fitsOnly = false;
      updateFilters();
    }
    if (dialog.open) render();
  }
  function setRoute(estimate, visible) {
    const detail = by("expectedModel"), action = by("modelRouteAction");
    if (!estimate || !visible) route = undefined;
    else {
      const warning = estimate.unavailable ? "Model estimate unavailable" : estimate.overBudget ? "Model context exceeded" :
        !estimate.model ? "No eligible model" : "";
      route = {model:estimate.model, directive:Boolean(estimate.modelDirectiveRange), warning};
    }
    routePending = visible && !estimate;
    trigger.setAttribute("aria-busy", String(routePending));
    detail.hidden = !visible;
    action.hidden = !estimate?.modelDirectiveRange && !(estimate?.overBudget && draft);
    if (desktop) {
      const extra=estimate?.estimatedTokens-estimate?.inputLimit;
      by("draftCapacity").hidden=!visible || !estimate?.overBudget || !Number.isFinite(estimate.inputLimit) || !(extra>0);
      const resolve=!by("draftCapacity").hidden, send=by("send");
      by("draftShortfall").textContent=resolve ? "≈ "+extra.toLocaleString()+" tokens over" : "";
      const side=by("sideQuestion").checked;
      by("sendLabel").textContent=resolve ? "Resolve limit" : side ? "Ask side question" : "Send";
      send.title=resolve ? "Estimated input exceeds usable context. Review options (Ctrl+Enter)" : side ? "Ask one read-only question outside chat history (Ctrl+Enter)" : "Send (Ctrl+Enter)";
      send.dataset.resolveLimit=String(resolve);
      if (resolve && route) {
        const name=catalog.find(model=>model.id===route.model)?.displayName || route.model || trigger.value || "Automatic";
        route.shortfall=name+" · ≈ "+extra.toLocaleString()+" over · "+estimate.inputLimit.toLocaleString()+
          " usable input tokens after output reserve";
      }
      by("draftFindFit").textContent=estimate?.modelDirectiveRange ? "Edit model in prompt" : "Show fitting models";
    }
    if (desktop && fitsOnly && route?.shortfall && !route.directive) action.hidden=true;
    if (!action.hidden) action.textContent = estimate.modelDirectiveRange ? "Edit model in prompt" : "Show models that fit";
    const selected = catalog.find(model => model.id === trigger.value);
    showTrigger(selected, Boolean(trigger.value && !selected));
    if (dialog.open) {
      for (const row of list.children) row.dataset.expected = String(isExpected(row.dataset.model));
      if (desktop && !list.contains(document.activeElement)) previewCapacity();
    }
  }
  return {receive, setDraft, setRoute};
}
