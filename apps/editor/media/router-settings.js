function routerSettingsControls(by, post, estimateDraft, confirmDiscard) {
  const trigger = by("routerSettings"), dialog = by("routerDialog"), preset = by("routerPreset");
  const list = by("routerOrder"), candidate = by("routerCandidate"), status = by("routerStatus");
  const suggestion = by("suggestionModel");
  const close = by("routerClose"), save = by("routerSave"), reload = by("routerReload"), reset = by("routerReset");
  let conversationKey, ready = false, running = false, sequence = 0, pending;
  let catalog = new Map(), presetLabels = new Map(), profiles = [], selected, priority = [];
  let savedSuggestionModel = "";

  const displayName = id => catalog.get(id)?.displayName || id;
  const visibleOrder = () => priority.length ? priority : selected.defaultOrder;
  function dirty() {
    return selected && (priority.length !== selected.priority.length ||
      priority.some((id, i) => selected.priority[i] !== id));
  }
  function updateButtons() {
    const locked = running || !!pending;
    preset.disabled = locked || !selected || dirty();
    suggestion.disabled = preset.disabled;
    by("routerEditor").hidden = !selected;
    by("routerEditor").inert = locked;
    save.disabled = locked || !dirty();
    close.disabled = pending?.write === true;
    by("routerUnsaved").hidden = !dirty();
    by("routerTurnLock").hidden = !running;
    reload.disabled = locked;
  }
  function render(focusId, focusAction) {
    const order = visibleOrder();
    by("routerHelp").textContent = priority.length
      ? "The first eligible model is tried first. After this list, the router can use other eligible models."
      : "Automatic routing uses the profile’s rules for each request. The list shows its default order.";
    reset.textContent = priority.length ? "Restore automatic order" : "Use this order";
    list.replaceChildren();
    let focus;
    order.forEach((id, index) => {
      const item = document.createElement("li"), row = document.createElement("div");
      item.dataset.model = id;
      row.className = "router-row";
      const info = document.createElement("div"), name = displayName(id);
      info.className = "router-model";
      const title = document.createElement("strong");
      title.textContent = name;
      info.append(title);
      const tier = catalog.get(id)?.priceTier;
      const details = [id !== name && id, tier === "paid" && "Paid", tier === "free" && "Free"].filter(Boolean);
      if (details.length) {
        const detail = document.createElement("small");
        detail.textContent = details.join(" · ");
        info.append(detail);
      }
      const moves = document.createElement("div");
      moves.className = "router-moves";
      function action(label, symbol, disabled, destination) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = symbol;
        button.disabled = disabled;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.onclick = () => {
          if (pending || disabled) return;
          priority = [...order];
          priority.splice(index, 1);
          if (destination !== undefined) priority.splice(destination, 0, id);
          const next = destination === undefined ? priority[Math.min(index, priority.length - 1)] : id;
          render(next, symbol);
          status.textContent = destination === undefined ? "Removed " + name + " from the preferred list." :
            name + " is now number " + (destination + 1) + ".";
        };
        moves.append(button);
        if (id === focusId && !disabled && (!focus || symbol === focusAction)) focus = button;
      }
      action("Move " + name + " to first", "First", index === 0, 0);
      action("Move " + name + " up", "↑", index === 0, index - 1);
      action("Move " + name + " down", "↓", index === order.length - 1, index + 1);
      action("Remove " + name, "×", order.length === 1);
      row.append(info, moves);
      item.append(row);
      list.append(item);
    });
    const available = selected.pool.filter(id => !order.includes(id));
    candidate.replaceChildren(...available.map(id => new Option(displayName(id) === id ? id : displayName(id) + " · " + id, id)));
    by("routerAddRow").hidden = !available.length;
    updateButtons();
    focus?.focus();
  }
  by("routerAdd").onclick = () => {
    if (pending || !selected || !selected.pool.includes(candidate.value) || visibleOrder().includes(candidate.value)) return;
    const id = candidate.value;
    priority = [...visibleOrder(), id];
    render(id, "↑");
    status.textContent = "Added " + displayName(id) + " at number " + priority.length + ".";
  };
  reset.onclick = () => {
    if (pending || !selected) return;
    priority = priority.length ? [] : [...selected.defaultOrder];
    render();
    status.textContent = priority.length ? "Save to use this model order." : "Save to use automatic routing.";
  };
  function select(profile) {
    selected = profile;
    preset.value = profile.id;
    priority = [...profile.priority];
    render();
  }
  preset.onchange = () => {
    if (pending || dirty()) return;
    select(profiles.find(profile => profile.id === preset.value));
    status.textContent = "";
  };
  function request(write, changeSuggestion = false) {
    if (running || pending || (write && !changeSuggestion && !dirty())) return;
    const ticket = "router-settings-" + ++sequence;
    pending = {write, ticket, changeSuggestion};
    updateButtons();
    reload.hidden = true;
    if (changeSuggestion) {
      status.textContent = "Saving suggestion model…";
      post("setSuggestionModel",{ticket,conversationKey,model:suggestion.value,previousModel:savedSuggestionModel});
      return;
    }
    status.textContent = write ? "Saving order…" : "Loading routers…";
    post(write ? "saveRouterSettings" : "getRouterSettings", {ticket, conversationKey,
      ...(write && {profile:selected.id, priority:[...priority], previousPriority:[...selected.priority]})});
  }
  trigger.onclick = () => {
    if (trigger.disabled || dialog.open) return;
    selected = undefined;
    pending = undefined;
    preset.replaceChildren();
    dialog.showModal();
    request(false);
  };
  function leaveOrder(action) {
    if (pending?.write) return;
    if (dirty()) confirmDiscard(dialog, "Discard unsaved model order?", action);
    else action();
  }
  reload.onclick = () => leaveOrder(() => request(false));
  close.onclick = () => leaveOrder(() => dialog.close());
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
    const {write, changeSuggestion} = pending;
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
      select(profiles.find(profile => profile.id === id) || profiles[0]);
      status.textContent = changeSuggestion ? "Saved. The next prompt suggestion uses this setting." : write ? "Saved. The next routed request uses these settings." : "";
      if (write) estimateDraft();
      (changeSuggestion ? suggestion : preset).focus();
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
