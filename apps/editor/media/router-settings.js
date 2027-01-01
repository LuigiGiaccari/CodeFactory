function routerSettingsControls(by, post, estimateDraft, confirmDiscard, desktop) {
  const trigger = by("routerSettings"), dialog = by("routerDialog"), preset = by("routerPreset");
  const list = by("routerOrder"), candidate = by("routerCandidate"), status = by("routerStatus");
  const suggestion = by("suggestionModel"), target = by("routerTarget");
  const close = by("routerClose"), save = by("routerSave"), reload = by("routerReload");
  const mode = by("routerOrderMode"), first = by("routerFirst"), up = by("routerUp"), down = by("routerDown"), remove = by("routerRemove");
  let selectedModel, drafts, selections, removals;
  let conversationKey, ready = false, running = false, sequence = 0, pending;
  let catalog = new Map(), presetLabels = new Map(), profiles = [], selected, orders;
  let savedSuggestionModel = "";

  const displayName = id => catalog.get(id)?.displayName || id;
  function modelDetails(id) {
    const model = catalog.get(id), pricing = desktopModelRates(model);
    const rates = pricing ? (pricing.cacheOnly ? "Paid · " : "") + pricing.rates :
      model?.priceTier === "free" ? "Free" : model?.priceTier === "paid" ? "Paid · rates unknown" : "Price unknown";
    // Routing order is profile-wide, independent of the current draft.
    const capacity = Number.isFinite(model?.inputCapacity) ? model.inputCapacity.toLocaleString() : "";
    const cost = rates + (pricing ? " input / output per 1M" : "");
    const context=model?.contextWindow, reserve=model?.maxOutputTokens;
    const description = cost + " · " + (capacity ? capacity + " usable input tokens" : "Input capacity unknown")+
      (context?" · Total context "+context.toLocaleString():"")+(reserve?" · Reply limit "+reserve.toLocaleString():"");
    return {rates,cost,capacity,description};
  }
  const editingSubagents = () => target.value === "subagents";
  const modelGroup = () => editingSubagents() ? selected.subagents : selected;
  const visibleOrder = () => orders[target.value].length ? orders[target.value] : modelGroup().defaultOrder;
  const changed = (a,b) => a.length !== b.length || a.some((id,i) => id !== b[i]);
  function dirty() {
    return selected && (changed(orders.conversation, selected.priority) ||
      (selected.subagents && changed(orders.subagents, selected.subagents.priority)));
  }
  function pendingTargets() {
    const mode=order=>order?.length ? "Custom order" : "Automatic";
    return [["Conversation",selected.priority,orders.conversation],
      ["Subagents",selected.subagents?.priority,orders.subagents]]
      .filter(([,before,after])=>before && changed(after,before))
      .map(([label,before,after])=>label+" · "+(mode(before)===mode(after) ? "Custom order changed" :
        mode(before)+" → "+mode(after))).join(" · ");
  }
  const expanded=new Set();
  const repositioned=new Map(), resets=new Map();
  function showChanges() {
    const overview=by("routerChanges");
    for (const section of overview.children) {
      if (section.open) expanded.add(section.dataset.target);
      else expanded.delete(section.dataset.target);
    }
    overview.replaceChildren();
    const details=by("routerReviewDetails"),review=by("routerReviewOrders");
    details.replaceChildren();
    for (const [key,label,group] of [["conversation","Conversation",selected],["subagents","Subagents",selected?.subagents]]) {
      if(group && !orders[key].length && drafts[key]?.length) {
        const retained=document.createElement("p"), back=document.createElement("button");
        retained.textContent=label+" · retained custom draft ("+drafts[key].length+"). Automatic is active. Saving all orders or closing these settings discards this draft. ";
        back.type="button";
        back.textContent="Review "+label.toLowerCase()+" draft";
        back.onclick=()=>{
          by("routerReviewPane").close();
          target.value=key;target.onchange();mode.value="custom";mode.onchange();
        };
        retained.append(back);
        details.append(retained);
      }
      if (!group || !changed(orders[key],group.priority)) continue;
      const before=group.priority.length ? group.priority : group.defaultOrder;
      const after=orders[key].length ? orders[key] : group.defaultOrder;
      const summary=document.createElement("details"), heading=document.createElement("summary");
      const firstChanged=before[0]!==after[0];
      summary.dataset.target=key;
      summary.open=expanded.has(key);
      summary.append(heading);
      const ranks=document.createElement("div");
      const moves=[],shifts=[];
      const common=before.filter(id=>after.includes(id));
      const reordered=after.filter(id=>before.includes(id));
      for (const id of new Set([...before,...after])) {
        const from=before.indexOf(id)+1, to=after.indexOf(id)+1;
        if (from===to) continue;
        const direct=repositioned.get(key);
        const automatic=from && to && (direct?.size ? !direct.has(id) : common.indexOf(id)===reordered.indexOf(id));
        (automatic ? shifts : moves).push(displayName(id)+" "+(from || "Added")+" → "+(to || "Removed"));
      }
      const added=after.filter(id=>!before.includes(id)).length;
      const removed=before.filter(id=>!after.includes(id)).length;
      const moved=moves.length-added-removed;
      const counts=[moved && moved+" moved",added && added+" added",removed && removed+" removed"].filter(Boolean);
      heading.textContent=label+(firstChanged ? " first · "+(displayName(before[0]) || "None")+" → "+(displayName(after[0]) || "None") : "")+
        " · "+(counts.join(", ") || "Order mode changed");
      ranks.textContent=moves.join(" · ") || "Same ranking · Mode changed";
      if (shifts.length) {
        const adjusted=document.createElement("div");
        adjusted.textContent="Automatic rank shifts · "+shifts.join(" · ");
        ranks.append(adjusted);
      }
      summary.append(ranks);
      const reviewHeading=document.createElement("h3");
      reviewHeading.textContent=heading.textContent;
      const edit=document.createElement("button"), final=document.createElement("details");
      const caption=document.createElement("summary"), ranking=document.createElement("ol");
      caption.textContent="Final order · "+after.length;
      for (const id of after) {
        const row=document.createElement("li");
        row.textContent=displayName(id);
        ranking.append(row);
      }
      final.append(caption,ranking);
      edit.type="button";
      edit.textContent="Edit "+label.toLowerCase()+" order";
      edit.onclick=()=>{
        const pane=by("routerReviewPane");
        pane.onclose=null;
        pane.close();
        target.value=key;
        const missing=before.find(id=>!after.includes(id));
        selections[key]=after.find(id=>before.indexOf(id)!==after.indexOf(id)) ?? after[0];
        target.onchange();
        if (missing && [...candidate.options].some(option=>option.value===missing)) {
          candidate.value=missing;
          candidate.focus();
        } else list.querySelector("input:checked")?.focus();
      };
      details.append(reviewHeading);
      if (removed) {
        const maximum=order=>{
          const known=order.map(id=>catalog.get(id)?.inputCapacity).filter(Number.isFinite);
          return known.length ? Math.max(...known).toLocaleString() : "none verified";
        };
        const unknown=after.filter(id=>!Number.isFinite(catalog.get(id)?.inputCapacity));
        const panel=document.createElement("p");
        panel.textContent="Largest verified input · "+maximum(before)+" → "+maximum(after)+
          (unknown.length ? " · Limit unknown for "+unknown.map(displayName).join(", ") : "");
        details.append(panel);
        summary.append(panel.cloneNode(true));
      }
      if (firstChanged) {
        const prices=document.createElement("p");
        const rate=id=>id ? modelDetails(id).cost : "None";
        prices.textContent="First choice cost · "+rate(before[0])+" → "+rate(after[0]);
        details.append(prices);
        const capacity=document.createElement("p");
        const old=catalog.get(before[0]), next=catalog.get(after[0]);
        const fmt=n=>Number.isFinite(n) ? n.toLocaleString() : "unknown";
        const change=field=>fmt(old?.[field])+" → "+fmt(next?.[field])+
          (next?.[field]<old?.[field] ? " (smaller)" : "");
        const larger=after.slice(1).find(id=>catalog.get(id)?.inputCapacity>next?.inputCapacity);
        capacity.textContent="Usable input "+change("inputCapacity")+" · reply limit "+change("maxOutputTokens")+
          (larger ? " · First larger input fallback: "+displayName(larger)+" ("+fmt(catalog.get(larger).inputCapacity)+")" :
            " · No verified larger input fallback");
        details.append(capacity);
      }
      details.append(edit,final);
      if(!counts.some(Boolean)) {
        const why=document.createElement("p");
        why.textContent=orders[key].length?
          "Matches today’s defaults. Custom order stays fixed when eligible models change.":
          "Automatic follows the profile as eligible models change.";
        details.append(why);
        if(orders[key].length) {
          const follow=document.createElement("button");
          follow.type="button";follow.textContent="Keep "+label+" automatic";
          follow.onclick=()=>{
            if(pending || running) return;
            by("routerReviewPane").close();
            target.value=key;target.onchange();mode.value="automatic";mode.onchange();
          };
          details.append(follow);
        }
      }
      for(const entry of removals[key]||[]) {
        const position=before.indexOf(entry.id);
        if(after.includes(entry.id) || position===entry.index) continue;
        const line=document.createElement("div");
        line.textContent=displayName(entry.id)+" · "+(position<0?"Added in draft":"Saved #"+(position+1))+
          " · Undo restores draft #"+(entry.index+1);
        details.append(line);
      }
      for (const change of [...moves,...(shifts.length ? ["Automatic rank shifts",...shifts] : [])]) {
        const line=document.createElement(change==="Automatic rank shifts" ? "strong" : "div");
        line.textContent=change;
        details.append(line);
      }
      if (key!==target.value) {
        const jump=document.createElement("button");
        jump.type="button";
        jump.textContent="Edit "+label.toLowerCase()+" order";
        jump.onclick=()=>{target.value=key;target.onchange();target.focus();};
        summary.append(jump);
      }
      const revert=document.createElement("button");
      revert.type="button";
      revert.textContent="Revert "+label;
      revert.onclick=()=>{
        orders[key]=[...group.priority];
        delete removals[key];
        repositioned.delete(key);
        resets.delete(key);
        delete drafts[key];
        render();
        status.textContent=label+" reverted.";
        target.focus();
      };
      if (changed(orders.conversation,selected.priority) && selected.subagents && changed(orders.subagents,selected.subagents.priority)) {
        const one=document.createElement("button");
        one.type="button";
        one.textContent="Save "+label+" only";
        one.onclick=()=>request(true,false,key);
        summary.append(one);
        const saveGroup=one.cloneNode(true);
        saveGroup.onclick=()=>{
          by("routerReviewPane").close();
          if (!save.disabled) request(true,false,key);
        };
        details.append(saveGroup);
      }
      summary.append(revert);
      overview.append(summary);
    }
    review.hidden=overview.hidden=!overview.childElementCount;
    by("routerUnsaved").dataset.compact=overview.childElementCount===2 ?
      "2 unsaved orders" : "1 unsaved order";
    review.onclick=()=>{
      const pane=by("routerReviewPane");
      pane.onclose=()=>list.querySelector("input:checked")?.focus();
      pane.showModal();
    };
    const changedTarget=overview.firstElementChild?.dataset.target;
    save.textContent=overview.childElementCount===2 ? "Save both orders" : changedTarget ?
      "Save "+(changedTarget==="conversation"?"Conversation":"Subagents")+" order" : "Save order";
    let inspect=by("routerInspectPending");
    if (!inspect) {
      inspect=document.createElement("button");
      inspect.type="button";inspect.id="routerInspectPending";
      save.before(inspect);
    }
    inspect.hidden=overview.childElementCount!==1 || changedTarget===target.value;
    inspect.textContent="Inspect "+(changedTarget==="conversation"?"Conversation":"Subagents");
    inspect.onclick=()=>{target.value=changedTarget;target.onchange();target.focus();};
    by("routerAutomatic").hidden=by("routerModeHint").hidden=!selected || !orders[target.value].length;
    by("routerUndoReset").hidden=!resets.has(target.value);
    by("routerResetOrder").hidden=!selected || !orders[target.value].length || !modelGroup().defaultOrder.length ||
      !changed(orders[target.value],modelGroup().defaultOrder);
  }
  function updateButtons() {
    const locked = running || !!pending;
    preset.disabled = locked || !selected || dirty();
    suggestion.disabled = preset.disabled;
    if(desktop) {
      const help=by("suggestionLock");
      help.hidden=!suggestion.disabled;
      help.textContent=locked ? (running?"Wait for this turn to finish.":"Waiting for router settings…") :
        dirty() ? "Save or revert the pending orders before changing the suggestion model. " : "Choose a router first.";
      if(!locked && dirty()) {
        const jump=document.createElement("button");
        jump.type="button";jump.textContent="Review pending orders";
        jump.onclick=()=>by("routerReviewOrders").click();
        help.append(jump);
      }
    }
    by("routerEditor").hidden = !selected;
    by("routerEditor").inert = locked;
    save.disabled = locked || !dirty();
    close.disabled = pending?.write === true;
    by("routerUnsaved").hidden = !dirty();
    if (dirty()) by("routerUnsaved").textContent="Unsaved changes · "+pendingTargets();
    if (desktop) showChanges();
    by("routerTurnLock").hidden = !running;
    reload.disabled = locked;
  }
  function selectModel(id) {
    selectedModel = id;
    selections[target.value]=id;
    const order = visibleOrder(), index = order.indexOf(id);
    const name = displayName(id) || "model";
    if (desktop) {
      by("routerMoves").hidden = index < 0 || modelGroup().pool.length===1;
      const pool=by("routerPool");
      const only=modelGroup().pool.length===1 && order.length===1;
      pool.hidden=!only && modelGroup().pool.length>0;
      by("routerEditor").classList.toggle("single-model",only);
      by("routerOrderHeading").textContent=only ? "Eligible model" : "Model order";
      pool.textContent=only ? "Only one eligible model." : "No eligible models for this task.";
      by("routerProfileFile").hidden=pool.hidden;
      const label = by("routerSelectedName");
      label.textContent = name;
      label.title = id && id !== name ? name + " · " + id : name;
      by("routerSelectedDetails").textContent = id ? modelDetails(id).description : "";
    }
    first.disabled = up.disabled = index < 1;
    down.disabled = index < 0 || index === order.length - 1;
    remove.disabled = index < 0 || order.length < 2;
    first.setAttribute("aria-label","Move " + name + " to first");
    up.setAttribute("aria-label","Move " + name + " up");
    down.setAttribute("aria-label","Move " + name + " down");
    remove.setAttribute("aria-label","Remove " + name);
  }
  function render(focusRow = false) {
    const order = visibleOrder();
    const priority = orders[target.value];
    let help = priority.length
      ? "The first eligible model is tried first. After this list, the router can use other eligible models."
      : "Automatic routing uses the profile’s rules for each request. The list shows its default order.";
    if (editingSubagents()) {
      help = order.length
        ? "Subagents try the first eligible model, then fall back in order. Models must qualify for the calling agent."
        : "This profile has no eligible default subagent models.";
    }
    by("routerHelp").textContent = help;
    mode.value = priority.length ? "custom" : "automatic";
    mode.disabled = !modelGroup().defaultOrder.length && !priority.length;
    selectModel(order.includes(selectedModel) ? selectedModel : order[0]);
    list.replaceChildren();
    let active;
    order.forEach((id, index) => {
      const item = document.createElement("li"), row = document.createElement("label");
      item.dataset.model = id;
      row.className = "router-row";
      const pick = document.createElement("input"), rank = document.createElement("span");
      pick.type = "radio";
      pick.name = "routerSelectedModel";
      pick.checked = id === selectedModel;
      pick.onchange = () => selectModel(id);
      if (pick.checked) active = pick;
      rank.className = "router-rank";
      rank.textContent = String(index + 1);
      const info = document.createElement("span"), name = displayName(id);
      info.className = "router-model";
      const title = document.createElement("strong");
      title.textContent = name;
      info.append(title);
      if (id !== name) {
        const detail = document.createElement("small");
        detail.textContent = id;
        info.append(detail);
      }
      const tier = document.createElement("small"), price = catalog.get(id)?.priceTier;
      tier.className = "router-tier";
      const fixed=desktop && modelGroup().pool.length===1 && order.length===1;
      if (!fixed) row.append(pick,rank);
      row.append(info,tier);
      if (desktop) {
        const {rates,capacity,description} = modelDetails(id);
        const limit = document.createElement("small");
        limit.className = "router-capacity";
        limit.textContent = fixed ? (capacity ? capacity+" input tokens" : "Input limit not supplied") : capacity || "Unknown";
        tier.textContent = fixed && price==="paid" && !rates.includes("unknown") ? rates+" per 1M" : rates;
        tier.dataset.tier = price || "unknown";
        row.append(limit);
        row.title = description;
        pick.setAttribute("aria-description",description);
        if (!fixed) for (const cell of [tier,limit]) cell.setAttribute("aria-hidden","true");
      } else tier.textContent = price === "paid" ? "Paid" : price === "free" ? "Free" : "";
      item.append(row);
      list.append(item);
    });
    const available = modelGroup().pool.filter(id => !order.includes(id));
    candidate.replaceChildren(...available.map(id => new Option(displayName(id) === id ? id : displayName(id) + " · " + id, id)));
    by("routerAddRow").hidden = !available.length;
    const undo=by("routerUndoRemove"), last=removals[target.value]?.at(-1);
    undo.hidden=!last || !priority.length || order.includes(last.id);
    if (!undo.hidden) {
      const group=modelGroup(), saved=(group.priority.length?group.priority:group.defaultOrder).indexOf(last.id);
      undo.textContent="Undo removal · "+displayName(last.id)+" at #"+(last.index+1)+
        (saved!==last.index?" in draft · "+(saved<0?"New":"Saved #"+(saved+1)):"");
    }
    if(desktop) {
      by("routerRestoreList")?.remove?.();
      const stack=removals[target.value]?.filter(entry=>!order.includes(entry.id)) || [];
      if(stack.length && priority.length) {
        const group=document.createElement("details"), title=document.createElement("summary");
        group.id="routerRestoreList";
        title.textContent="Restore a removed model · "+stack.length;
        group.append(title);
        for(const entry of stack) {
          const preview=restoreOrder(entry);
          const row=document.createElement("div"), button=document.createElement("button");
          button.type="button";
          button.textContent="Restore "+displayName(entry.id)+" at #"+(preview.indexOf(entry.id)+1);
          button.onclick=()=>restoreEntry(entry);
          const model=modelGroup(), rank=(model.priority.length?model.priority:model.defaultOrder).indexOf(entry.id);
          if(rank>=0 && Math.min(rank,order.length)!==Math.min(entry.index,order.length)) {
            const saved=document.createElement("button");
            saved.type="button";
            saved.textContent="Restore to saved #"+(Math.min(rank,order.length)+1);
            saved.onclick=()=>restoreEntry(entry,rank);
            button.textContent="Restore to draft #"+(Math.min(entry.index,order.length)+1);
            button.onclick=()=>restoreEntry(entry,entry.index);
            row.append(displayName(entry.id)+" ",saved,button);
          } else row.append(button," "+preview.map(displayName).join(" → "));
          group.append(row);
        }
        undo.after(group);
      }
    }
    if(desktop) {
      by("routerHeading").textContent="Router settings · "+(editingSubagents()?"Subagents":"Conversation")+" · "+preset.value;
      const key=target.value, draft=drafts[key], notice=by("routerRetained");
      notice.hidden=!!priority.length || !draft?.length;
      if(!notice.hidden) {
        const removed=modelGroup().defaultOrder.filter(id=>!draft.includes(id)).length;
        notice.querySelector("span").textContent="Custom draft retained · "+draft.length+" models"+(removed?" · "+removed+" removed":"");
        notice.querySelector("button").onclick=()=>{mode.value="custom";mode.onchange();};
        by("routerForgetCustom").onclick=()=>{
          if(pending || running) return;
          delete drafts[key];delete removals[key];repositioned.delete(key);resets.delete(key);
          render();mode.focus();
        };
      }
    }
    updateButtons();
    if (focusRow) active?.focus();
  }
  function reorder(action, offset) {
    if (action.disabled || pending || running || !selected) return;
    const order = [...visibleOrder()], index = order.indexOf(selectedModel);
    const [id] = order.splice(index, 1);
    const name = displayName(id);
    if (action === remove) {
      const stack=removals[target.value] ??= [];
      stack.push({id,index,neighbors:[...order],automatic:!orders[target.value].length});
      if (stack.length>10) stack.shift();
      selectedModel = order[Math.min(index, order.length - 1)];
      status.textContent = "Removed " + name + " from the preferred list.";
    } else {
      const destination = action === first ? 0 : index + offset;
      order.splice(destination,0,id);
      if (!repositioned.has(target.value)) repositioned.set(target.value,new Set());
      repositioned.get(target.value).add(id);
      status.textContent = name + " is now number " + (destination + 1) + ".";
    }
    resets.delete(target.value);
    orders[target.value] = order;
    render();
    if (action.disabled) list.querySelector("input:checked")?.focus();
    else if (desktop) list.querySelector("input:checked")?.scrollIntoView?.({block:"nearest"});
  }
  first.onclick = () => reorder(first,0);
  up.onclick = () => reorder(up,-1);
  down.onclick = () => reorder(down,1);
  remove.onclick = () => reorder(remove);
  function restoreOrder(entry) {
    const order=[...visibleOrder()];
    const next=entry.neighbors.slice(entry.index).find(id=>order.includes(id));
    const prior=entry.neighbors.slice(0,entry.index).reverse().find(id=>order.includes(id));
    const index=next ? order.indexOf(next) : prior ? order.indexOf(prior)+1 : Math.min(entry.index,order.length);
    order.splice(index,0,entry.id);
    return order;
  }
  function restoreEntry(entry, at) {
    const key=target.value;
    if(pending || running || !entry || visibleOrder().includes(entry.id)) return;
    const order=restoreOrder(entry);
    if(at!==undefined) {
      order.splice(order.indexOf(entry.id),1);
      order.splice(at,0,entry.id);
    }
    orders[key]=entry.automatic && !changed(order,modelGroup().defaultOrder) ? [] : order;
    selectedModel=entry.id;
    removals[key]=removals[key].filter(item=>item!==entry);
    render(true);
    status.textContent="Restored "+displayName(entry.id)+" at number "+(order.indexOf(entry.id)+1)+".";
  }
  by("routerUndoRemove").onclick=()=>restoreEntry(removals[target.value]?.at(-1));
  by("routerAdd").onclick = () => {
    if (pending || !selected || !modelGroup().pool.includes(candidate.value) || visibleOrder().includes(candidate.value)) return;
    resets.delete(target.value);
    const id = candidate.value;
    removals[target.value]=removals[target.value]?.filter(entry=>entry.id!==id);
    orders[target.value] = [...visibleOrder(), id];
    selectedModel = id;
    render(true);
    status.textContent = "Added " + displayName(id) + " at number " + visibleOrder().length + ".";
  };
  function describeMode() {
    const custom=orders[target.value].length>0;
    status.textContent=changed(orders[target.value],modelGroup().priority) ?
      (custom ? "Save to use this model order." : "Save to use automatic routing.") :
      (custom ? "Already using this model order." : "Already using automatic routing.");
  }
  mode.onchange = () => {
    if (pending || !selected) return;
    const key=target.value;
    resets.delete(key);
    if (orders[key].length) drafts[key]=orders[key];
    orders[key]=mode.value==="automatic" ? [] : [...(drafts[key] ?? modelGroup().defaultOrder)];
    render();
    describeMode();
  };
  if (desktop) by("routerAutomatic").onclick=()=>{
    mode.value="automatic";
    mode.onchange();
    mode.focus();
  };
  if (desktop) by("routerResetOrder").onclick=()=>{
    if (pending || !selected) return;
    const key=target.value;
    resets.set(key,{order:orders[key],selection:selectedModel,removed:removals[key],moved:repositioned.get(key)});
    repositioned.delete(key);
    orders[key]=[...modelGroup().defaultOrder];
    delete removals[target.value];
    render();
    describeMode();
    mode.focus();
  };
  if (desktop) by("routerUndoReset").onclick=()=>{
    const key=target.value, saved=resets.get(key);
    if (!saved || running || pending) return;
    orders[key]=saved.order;
    selectedModel=saved.selection;
    removals[key]=saved.removed;
    if (saved.moved) repositioned.set(key,saved.moved);
    resets.delete(key);
    render(true);
    status.textContent="Custom ranking restored · "+displayName(saved.order[0])+" first.";
  };
  function select(profile) {
    resets.clear();
    selected = profile;
    drafts={};
    selections={};
    repositioned.clear();
    removals={};
    selectedModel = undefined;
    preset.value = profile.id;
    orders = {conversation:[...profile.priority], subagents:[...(profile.subagents?.priority ?? [])]};
    target.disabled = !profile.subagents;
    if (!editingSubagents() || target.disabled) target.value = "conversation";
    render();
  }
  target.onchange = () => {
    selectedModel = selections[target.value];
    render();
    list.querySelector("input:checked")?.scrollIntoView?.({block:"nearest"});
    status.textContent = "";
  };
  preset.onchange = () => {
    if (pending || dirty()) return;
    select(profiles.find(profile => profile.id === preset.value));
    status.textContent = "";
  };
  function request(write, changeSuggestion = false, only) {
    if (running || pending || (write && !changeSuggestion && !dirty())) return;
    const ticket = "router-settings-" + ++sequence;
    const keep=only && (only==="conversation" ? "subagents" : "conversation");
    const scopes=write && !changeSuggestion ? ["conversation","subagents"].filter(key=>{
      const group=key==="conversation" ? selected : selected.subagents;
      return group && key!==keep && changed(orders[key],group.priority);
    }) : [];
    const previous=new Map(scopes.map(key=>[key,[...(key==="conversation"?selected:selected.subagents).priority]]));
    pending = {write, ticket, changeSuggestion, keep, scopes,previous};
    updateButtons();
    reload.hidden = true;
    if (changeSuggestion) {
      status.textContent = "Saving suggestion model…";
      post("setSuggestionModel",{ticket,conversationKey,model:suggestion.value,previousModel:savedSuggestionModel});
      return;
    }
    status.textContent = write ? "Saving order…" : "Loading routers…";
    post(write ? "saveRouterSettings" : "getRouterSettings", {ticket, conversationKey,
      ...(write && {profile:selected.id, priority:[...(only==="subagents" ? selected.priority : orders.conversation)], previousPriority:[...selected.priority]}),
      ...(write && only!=="conversation" && selected.subagents && changed(orders.subagents, selected.subagents.priority) &&
        {subagentPriority:[...orders.subagents], previousSubagentPriority:[...selected.subagents.priority]})});
  }
  trigger.onclick = () => {
    if (trigger.disabled || dialog.open) return;
    selected = undefined;
    pending = undefined;
    target.value = "conversation";
    if (desktop) {
      by("routerDetails").open = false;
      by("routerSuggestions").open = false;
    }
    preset.replaceChildren();
    dialog.showModal();
    request(false);
  };
  function leaveOrder(action) {
    if (pending?.write) return;
    if (!dirty()) return action();
    const impact=desktop ? Array.from(by("routerChanges").children,row=>row.children[0].textContent).join(" · ") : "";
    confirmDiscard(dialog, "Discard unsaved model order? "+pendingTargets()+(impact ? " · "+impact : ""), action,"Discard changes",
      action===closeOrder && !save.disabled ? ()=>{
        if (save.disabled) return;
        request(true);
        if (pending?.write) pending.closeOnSuccess=true;
      } : undefined);
    if (desktop && action===closeOrder && !save.disabled) {
      const heading=by("settingsDiscardHeading");
      heading.textContent="Close with unsaved orders?";
      const panel=document.createElement("div");
      panel.id="leavingOrders";
      const changedOrders=[...by("routerChanges").children];
      for(const row of changedOrders) {
        const info=document.createElement("p");
        info.textContent=row.firstElementChild.textContent;
        panel.append(info);
      }
      heading.after(panel);
      by("settingsDiscard").textContent=changedOrders.length===2 ? "Discard both orders" :
        "Discard "+(changedOrders[0]?.dataset.target==="subagents"?"subagent":"conversation")+" edits";
      by("settingsDiscardDialog").addEventListener("close",()=>panel.remove(),{once:true});
      const picker=by("settingsOrderReview");
      picker.hidden=false;
      picker.onclick=()=>{
        by("settingsDiscardDialog").close();
        by("routerReviewOrders").click();
      };
    }
  }
  reload.onclick = () => leaveOrder(() => request(false));
  const closeOrder=()=>dialog.close();
  close.onclick = () => leaveOrder(closeOrder);
  dialog.oncancel = event => {
    event.preventDefault();
    close.onclick();
  };
  save.onclick = () => request(true);
  suggestion.onchange = () => request(true,true);
  return message => {
    if (["location","ready","running","clear"].includes(message.type) && (message.type === "clear" ||
        conversationKey !== message.conversationKey || (message.type === "running" && !dirty()))) {
      if (dialog.open) dialog.close();
      pending = undefined;
      conversationKey = message.conversationKey;
      if (message.type !== "running") ready = false;
    }
    if (message.type === "ready") {
      ready = true;
      catalog = new Map((message.modelCatalog || []).map(model => [model.id, model]));
      presetLabels = new Map(Object.entries(message.presetLabels ?? {}));
    }
    if (message.type === "running" || message.type === "finished") {
      running = message.type === "running";
      if (dialog.open) updateButtons();
    }
    trigger.disabled = !ready || running;
    if (typeof message.ticket !== "string" || !message.ticket.startsWith("router-settings-")) return false;
    if (!dialog.open || pending?.ticket !== message.ticket ||
        (message.conversationKey !== undefined && message.conversationKey !== conversationKey)) return true;
    const {write, changeSuggestion, keep, scopes, closeOnSuccess,previous} = pending;
    pending = undefined;
    if (message.type === "routerSettings" && message.conversationKey === conversationKey) {
      profiles = message.profiles;
      savedSuggestionModel = message.suggestionModel || "";
      const automatic = message.profileSuggestionModel ? "Auto · " + displayName(message.profileSuggestionModel) : "Auto · use routing profile";
      const choices = [new Option(automatic, ""), ...Array.from(catalog, ([id])=>new Option(displayName(id),id))];
      if (savedSuggestionModel && !catalog.has(savedSuggestionModel)) choices.push(new Option(savedSuggestionModel+" (unavailable)",savedSuggestionModel));
      suggestion.replaceChildren(...choices);
      suggestion.value = savedSuggestionModel;
      preset.replaceChildren(...profiles.map(profile => {
        const label = presetLabels.get(profile.id) || catalog.get(profile.modelId)?.displayName || catalog.get(profile.id)?.displayName;
        return new Option(label && label !== profile.id ? label + " · " + profile.id : profile.id, profile.id);
      }));
      const activeModel = by("models").value;
      const activeRouter = activeModel && profiles.find(profile => profile.id === activeModel || profile.modelId === activeModel);
      const id = selected?.id || activeRouter?.id || by("presets").value || message.defaultProfile;
      const retained=keep && {order:orders[keep],draft:drafts[keep],history:removals[keep],reset:resets.get(keep),selection:selections[keep],
        baseline:keep==="conversation" ? selected.priority : selected.subagents.priority};
      select(profiles.find(profile => profile.id === id) || profiles[0]);
      if (keep && selected.id===id) {
        orders[keep]=retained.order;
        drafts[keep]=retained.draft;
        removals[keep]=retained.history;
        if (retained.reset) resets.set(keep,retained.reset);
        selections[keep]=retained.selection;
        // An overlapping edit outside this dialog must still fail the next guarded save.
        (keep==="conversation" ? selected : selected.subagents).priority=retained.baseline;
        render();
      }
      status.textContent = changeSuggestion ? "Saved. The next prompt suggestion uses this setting." : write ? "Saved. The next routed request uses these settings." : "";
      if (desktop && scopes.length && selected.id===id) for (const key of scopes) {
        const group=key==="conversation" ? selected : selected.subagents;
        if (!group) continue;
        const order=group.priority.length ? group.priority : group.defaultOrder;
        const inspect=document.createElement("button"), count=Math.max(0,order.length-1);
        inspect.type="button";
        inspect.textContent=(key==="conversation"?"Conversation":"Subagents")+" · "+
          (group.priority.length?"Custom":"Automatic")+" · "+(displayName(order[0])||"No models")+" · "+
          count+" fallback"+(count===1?"":"s");
        inspect.title="Inspect saved order";
        inspect.onclick=()=>{target.value=key;target.onchange();list.querySelector("input:checked")?.focus();
          if(!matchMedia("(prefers-reduced-motion: reduce)").matches)
            by("routerHeading").animate([{opacity:0.4},{opacity:1}],{duration:420});};
        status.append(inspect);
        const undo=document.createElement("button"), saved=[...group.priority];
        undo.type="button";
        undo.textContent="Undo saved "+(key==="conversation"?"conversation":"subagent")+" order";
        const expires=Date.now()+120000;
        setTimeout(()=>undo.remove(),120000)?.unref?.();
        undo.onclick=()=>{
          if(pending || running || selected.id!==id || Date.now()>expires || changed(orders[key],saved)) return;
          // The host checks both previous ranks against the current profile on disk.
          orders[key]=[...previous.get(key)];
          render();
          request(true,false,selected.subagents ? key : undefined);
        };
        status.append(undo);
      }
      if (write) estimateDraft();
      if (closeOnSuccess) {dialog.close();return true;}
      (keep ? target : changeSuggestion ? suggestion : preset).focus();
    } else {
      if (changeSuggestion) suggestion.value = savedSuggestionModel;
      status.textContent = message.message || "Could not load router settings. Try again.";
      reload.textContent = dirty() ? "Discard edits and reload" : "Reload settings";
      reload.hidden = false;
      updateButtons();
    }
    return true;
  };
}
