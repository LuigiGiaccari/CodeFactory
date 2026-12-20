function mcpServerControls(by, post, estimateDraft) {
  const trigger = by("mcpSettings"), dialog = by("mcpDialog"), list = by("mcpList");
  const overview = by("mcpOverview"), form = by("mcpForm"), fields = by("mcpFields");
  const args = by("mcpArgs"), env = by("mcpEnv"), status = by("mcpStatus"), reload = by("mcpReload");
  let conversationKey, revision, servers = [], editingName, pending, sequence = 0, ready = false, running = false;

  function button(label, action, accessibleName = label) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.setAttribute("aria-label", accessibleName);
    node.onclick = action;
    return node;
  }
  function input(label, value) {
    const node = document.createElement("input");
    node.setAttribute("aria-label", label);
    node.value = value;
    node.spellcheck = false;
    return node;
  }
  function clearDraft() {
    form.reset();
    args.replaceChildren();
    env.replaceChildren();
    editingName = undefined;
  }
  function reset() {
    clearDraft();
    pending = revision = undefined;
    servers = [];
    list.replaceChildren();
    status.textContent = "";
    reload.hidden = by("mcpEmpty").hidden = form.hidden = true;
    overview.hidden = false;
  }
  function setBusy(value) {
    fields.disabled = list.inert = value;
    by("mcpAdd").disabled = value || !revision;
    by("mcpClose").disabled = value && pending?.write === true;
    reload.disabled = value;
  }
  function request(type, payload = {}, focusName) {
    if (pending) return;
    const ticket = "mcp-settings-" + ++sequence;
    pending = {ticket, write:type !== "getMcpSettings", focusName};
    setBusy(true);
    reload.hidden = true;
    status.textContent = pending.write ? "Saving…" : "Loading servers…";
    post(type, {conversationKey, ticket, ...payload});
  }
  function displayList(focusName) {
    clearDraft();
    form.hidden = true;
    overview.hidden = false;
    list.replaceChildren();
    let focus;
    for (const server of servers) {
      const row = document.createElement("li"), info = document.createElement("div");
      row.dataset.serverName = server.name;
      const name = document.createElement("strong"), state = document.createElement("span");
      name.textContent = server.name;
      state.className = "mcp-state";
      state.textContent = server.enabled ? "Enabled" : "Disabled";
      info.append(name, state);
      const edit = button("Edit", () => editServer(server), "Edit " + server.name);
      const action = server.enabled ? "Disable" : "Enable";
      const toggle = button(action, () => request("setMcpServerEnabled", {
        revision,name:server.name,enabled:!server.enabled
      },server.name), action + " " + server.name);
      row.append(info, edit, toggle);
      list.append(row);
      if (server.name === focusName) focus = edit;
    }
    by("mcpEmpty").hidden = servers.length !== 0;
    (focus || by("mcpAdd")).focus();
  }
  function addArgument(value = "") {
    const row = document.createElement("div"), arg = input("Program argument", value);
    arg.maxLength = 8192;
    row.className = "mcp-arg-row";
    row.append(arg, button("Remove", () => { row.remove(); by("mcpAddArg").focus(); }, "Remove argument"));
    args.append(row);
    return arg;
  }
  function addVariable(name = "", source = "envFrom", reference = "") {
    const row = document.createElement("div"), key = input("Variable name", name);
    const kind = document.createElement("select"), value = input("Value", "");
    const storedLiteral = source === "env";
    row.className = "mcp-env-row";
    key.required = true;
    key.pattern = "[A-Za-z_][A-Za-z0-9_]*";
    key.placeholder = "Variable name";
    kind.setAttribute("aria-label","Value source");
    kind.add(new Option("From host variable","envFrom"));
    kind.add(new Option("Set value","env"));
    kind.value = source;
    function updateValue() {
      const literal = kind.value === "env";
      value.type = literal ? "password" : "text";
      value.value = literal ? "" : reference;
      value.setAttribute("aria-label",literal ? "Value" : "Host variable name");
      value.placeholder = literal ? (storedLiteral ? "Keep saved value" : "Value") : "Host variable name";
      value.required = !literal;
    }
    updateValue();
    kind.onchange = updateValue;
    row.append(key, kind, value, button("Remove", () => { row.remove(); by("mcpAddEnv").focus(); }, "Remove variable"));
    row.dataset.storedKey = storedLiteral ? name : "";
    env.append(row);
    return key;
  }
  function editServer(server) {
    if (pending) return;
    clearDraft();
    editingName = server?.name;
    by("mcpEditHeading").textContent = server ? "Edit server" : "Add server";
    by("mcpName").value = server?.name ?? "";
    by("mcpCommand").value = server?.command ?? "";
    by("mcpTimeout").value = (server?.timeoutMs ?? 30000) / 1000;
    by("mcpEnabled").checked = server?.enabled ?? true;
    for (const arg of server?.args ?? []) addArgument(arg);
    for (const key of Object.keys(server?.env ?? {})) addVariable(key,"env");
    for (const [key, reference] of Object.entries(server?.envFrom ?? {})) addVariable(key,"envFrom",reference);
    status.textContent = "";
    reload.hidden = overview.hidden = true;
    form.hidden = false;
    by("mcpName").focus();
  }
  function cancelEdit() {
    if (pending) return;
    const name = editingName;
    status.textContent = "";
    reload.hidden = true;
    displayList(name);
  }
  by("mcpAdd").onclick = () => editServer();
  by("mcpAddArg").onclick = () => addArgument().focus();
  by("mcpAddEnv").onclick = () => addVariable().focus();
  by("mcpCancel").onclick = cancelEdit;
  by("mcpClose").onclick = () => dialog.close();
  reload.onclick = () => request("getMcpSettings");
  trigger.onclick = () => {
    if (trigger.disabled || dialog.open) return;
    reset();
    dialog.showModal();
    request("getMcpSettings");
  };
  dialog.oncancel = event => {
    if (pending?.write || !form.hidden) {
      event.preventDefault();
      cancelEdit();
    }
  };
  dialog.onclose = () => { if (!dialog.open) reset(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (pending) return;
    const literals = Object.create(null), references = Object.create(null);
    for (const row of env.children) {
      const [key, kind, value] = row.children;
      if (Object.hasOwn(literals,key.value) || Object.hasOwn(references,key.value)) {
        status.textContent = "Each environment variable needs a unique name.";
        key.focus();
        return;
      }
      if (kind.value === "envFrom") references[key.value] = value.value;
      else if (row.dataset.storedKey && !value.value) {
        if (key.value !== row.dataset.storedKey) {
          status.textContent = "Enter the value again to rename a saved variable.";
          value.focus();
          return;
        }
        literals[key.value] = null;
      } else literals[key.value] = value.value;
    }
    const server = {
      name:by("mcpName").value, command:by("mcpCommand").value,
      args:Array.from(args.children, row => row.firstElementChild.value),
      timeoutMs:Math.round(Number(by("mcpTimeout").value) * 1000),
      enabled:by("mcpEnabled").checked, env:literals, envFrom:references,
    };
    request("saveMcpServer",{originalName:editingName,revision,server},server.name);
  };
  return message => {
    if (message.type === "clear" || (["location","ready","running"].includes(message.type) && conversationKey !== message.conversationKey)) {
      conversationKey = message.conversationKey;
      if (message.type !== "running") ready = false;
      if (dialog.open) dialog.close();
    }
    if (message.type === "ready") ready = true;
    if (message.type === "running") running = true;
    if (message.type === "finished") running = false;
    trigger.disabled = !ready || running;
    const ours = typeof message.ticket === "string" && message.ticket.startsWith("mcp-settings-");
    if (!ours) return false;
    if (!dialog.open || !pending || message.ticket !== pending.ticket) return true;
    const {write, focusName} = pending;
    pending = undefined;
    if (message.type === "mcpSettings" && message.conversationKey === conversationKey) {
      revision = message.revision;
      servers = message.servers;
      setBusy(false);
      displayList(focusName);
      status.textContent = write ? "Saved. Changes apply to the next Act turn." : "";
      if (write) estimateDraft();
    } else {
      status.textContent = message.message || "The profile changed. Reload the server list.";
      reload.textContent = form.hidden ? "Reload" : "Discard edits and reload";
      reload.hidden = false;
      setBusy(false);
    }
    return true;
  };
}
