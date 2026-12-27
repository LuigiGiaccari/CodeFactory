// Preview ordinary executable + argv pastes. Never invoke a shell or expand variables.
// Preserve Windows backslashes and require a review before moving anything.
function mcpCommandParts(text) {
  const value=text.trim(), parts=[];
  let rest=value;
  const executable=/^([^"']+?\.(?:exe|com|bat|cmd))(?=\s|$)/i.exec(value);
  if (executable) {
    parts.push(executable[1]);
    rest=value.slice(executable[1].length).trimStart();
  }
  while (rest) {
    const token=/^(?:"([^"]*)"|'([^']*)'|([^\s"']+))(?=\s|$)/.exec(rest);
    if (!token) return;
    parts.push(token[1] ?? token[2] ?? token[3]);
    rest=rest.slice(token[0].length).trimStart();
  }
  if (parts.length>1 && parts[0]) return parts;
}

function mcpServerControls(by, post, estimateDraft, confirmDiscard, desktop) {
  const trigger = by("mcpSettings"), dialog = by("mcpDialog"), list = by("mcpList");
  const overview = by("mcpOverview"), form = by("mcpForm"), fields = by("mcpFields");
  const args = by("mcpArgs"), env = by("mcpEnv"), status = by("mcpStatus"), reload = by("mcpReload");
  const testResult = by("mcpTestResult"), testStatus = by("mcpTestStatus"), testTools = by("mcpTestTools"), testCancel = by("mcpTestCancel");
  let conversationKey, revision, servers = [], editingName, pending, sequence = 0, ready = false, running = false;
  let connectionTest, originalForm;

  function variableFields(row) {
    const [name, source, value] = row.children;
    return [name.firstElementChild, source.firstElementChild, value.firstElementChild];
  }
  function formState() {
    return JSON.stringify([by("mcpName").value, by("mcpCommand").value, by("mcpTimeout").value, by("mcpEnabled").checked,
      Array.from(args.children, row => row.firstElementChild.value),
      Array.from(env.children, row => {
        const [key, kind, value] = variableFields(row);
        return [key.value, kind.value, value.value, row.dataset.storedKey];
      })]);
  }
  const dirty = () => originalForm !== undefined && originalForm !== formState();
  function showDirty() {
    by("mcpUnsaved").hidden = !dirty();
    if (desktop && !review.hidden) drawArguments();
  }
  function leaveForm(action) {
    if (pending) return;
    if (dirty()) confirmDiscard(dialog, "Discard unsaved server changes?", action);
    else action();
  }
  form.oninput = form.onchange = showDirty;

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
    originalForm = undefined;
    by("mcpUnsaved").hidden = true;
    form.reset();
    args.replaceChildren();
    env.replaceChildren();
    editingName = undefined;
  }
  function clearTest() {
    if (connectionTest) {
      connectionTest.source.disabled = false;
      post("cancelMcpConnectionTest",{conversationKey:connectionTest.conversationKey,ticket:connectionTest.ticket});
      connectionTest = undefined;
    }
    testTools.replaceChildren();
    testStatus.textContent = "";
    testResult.hidden = testCancel.hidden = testTools.hidden = true;
  }
  function startTest(server, row, source) {
    if (pending) return;
    clearTest();
    reload.hidden = true;
    status.textContent = "";
    const ticket = "mcp-settings-test-" + ++sequence;
    connectionTest = {ticket, conversationKey, name:server.name, source};
    source.disabled = true;
    row.append(testResult);
    testResult.hidden = testCancel.hidden = false;
    testStatus.textContent = "Testing connection to " + server.name + "…";
    testCancel.focus();
    post("testMcpConnection",{conversationKey,ticket,revision,name:server.name});
  }
  testCancel.onclick = () => {
    if (!connectionTest) return;
    const {name,source} = connectionTest;
    clearTest();
    testResult.hidden = false;
    testStatus.textContent = "Connection test cancelled for " + name + ".";
    source.focus();
  };
  function finishTest(message) {
    const {name,source} = connectionTest;
    connectionTest = undefined;
    source.disabled = false;
    if (document.activeElement === testCancel) source.focus();
    testCancel.hidden = true;
    if (message.type !== "mcpConnectionResult") {
      testStatus.textContent = "Connection test failed for " + name + ". " + (message.message || "Try again.");
      reload.textContent = "Reload";
      reload.hidden = false;
      return;
    }
    const tools = message.tools, count = tools.length;
    const countText = count + (count === 1 ? " tool" : " tools");
    let summary = count ? countText + " available." : "No tools available.";
    if (message.truncated) summary = count ? "Showing the first " + countText + "." : "Tool list incomplete. No tools found so far.";
    testStatus.textContent = "Connected to " + name + ". " + summary;
    for (const tool of tools) {
      const item = document.createElement("li"), title = document.createElement("strong");
      title.textContent = tool.name;
      item.append(title);
      if (tool.description) {
        const description = document.createElement("p");
        description.textContent = tool.description;
        item.append(description);
      }
      testTools.append(item);
    }
    testTools.hidden = !count;
  }
  function reset() {
    clearTest();
    clearDraft();
    pending = revision = undefined;
    servers = [];
    overview.append(testResult);
    list.replaceChildren();
    status.textContent = "";
    reload.hidden = by("mcpEmpty").hidden = form.hidden = true;
    overview.hidden = false;
  }
  function setBusy(value) {
    fields.disabled = list.inert = value;
    by("mcpSave").disabled = by("mcpCancel").disabled = value;
    by("mcpAdd").disabled = value || !revision;
    by("mcpClose").disabled = value && pending?.write === true;
    reload.disabled = value;
  }
  function request(type, payload = {}, focusName) {
    if (pending) return;
    clearTest();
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
      const test = button("Test connection", () => startTest(server,row,test), "Test connection to " + server.name);
      row.append(info, edit, toggle, test);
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
    row.append(arg, button("Remove", () => { row.remove(); showDirty(); by("mcpAddArg").focus(); }, "Remove argument"));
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
    for (const [caption, control] of [["Variable name",key],["Value source",kind],["Value",value]]) {
      const label = document.createElement("label");
      label.textContent = caption;
      label.append(control);
      row.append(label);
    }
    row.append(button("Remove", () => { row.remove(); showDirty(); by("mcpAddEnv").focus(); }, "Remove variable"));
    row.dataset.storedKey = storedLiteral ? name : "";
    env.append(row);
    return key;
  }
  const program=by("mcpCommand"), review=by("mcpReview"), split=by("mcpSplit");
  let acceptedCommand;
  const retain=by("mcpRetain"), quote=by("mcpQuote");
  function drawArguments() {
    const parts=mcpCommandParts(program.value);
    if (!parts) return;
    const previous=Array.from(args.children,row=>row.firstElementChild.value);
    by("mcpRetainLabel").hidden=!previous.length;
    const all=retain.value==="replace" ? parts : [...parts,...previous];
    by("mcpSplitStatus").textContent="Preview · "+(all.length-1)+" arguments. Nothing will run.";
    by("mcpPreview").textContent=all.map((part,i)=>(i ? "Argument "+i : "Executable")+" · "+
      (part || "“”")+(i>=parts.length ? " · retained" : "")).join("\n");
  }
  function refreshProgram() {
    review.hidden=true;
    by("mcpPreview").textContent="";
    split.hidden=!mcpCommandParts(program.value);
    quote.hidden=true;
    program.removeAttribute("aria-invalid");
    if (program.value===acceptedCommand || !split.hidden) return;
    const match=/(?:^|\s)(?:"[^"]*$|'[^']*$)/.exec(program.value);
    if (!match) return;
    const index=match.index+(match[0].length-match[0].trimStart().length);
    program.setAttribute("aria-invalid","true");
    quote.hidden=false;
    const locate=document.createElement("button");
    locate.type="button";
    locate.textContent="Select quote";
    locate.onclick=()=>{program.focus();program.setSelectionRange(index,index+1);};
    quote.replaceChildren("Unclosed quote at character "+(index+1)+". Add the closing quote to preview arguments. ",locate);
  }
  if (desktop) {
    by("mcpBrowse").onclick=async()=>{
      const snapshot=program.value;
      try {
        const path=await window.codefactory.chooseMcpProgram();
        if (!path || pending || !dialog.open || form.hidden || snapshot!==program.value) return;
        acceptedCommand=program.value=path;
        refreshProgram();
        showDirty();
        program.focus();
      } catch (error) {status.textContent=error.message;}
    };
    program.oninput=refreshProgram;
    split.onclick=()=>{
      if (!mcpCommandParts(program.value)) return;
      retain.value="keep";
      drawArguments();
      review.hidden=false;
      by("mcpApplySplit").focus();
    };
    retain.onchange=drawArguments;
    args.oninput=()=>{if (!review.hidden) drawArguments();};
    by("mcpApplySplit").onclick=()=>{
      const parts=mcpCommandParts(program.value);
      if (!parts) return;
      if (retain.value==="replace") args.replaceChildren();
      const previous=[...args.children];
      acceptedCommand=program.value=parts.shift();
      for (const arg of parts) addArgument(arg);
      for (const row of previous) args.append(row);
      refreshProgram();
      showDirty();
      program.focus();
    };
    by("mcpKeepCommand").onclick=()=>{
      acceptedCommand=program.value;
      refreshProgram();
      program.focus();
    };
  }
  function editServer(server) {
    if (pending) return;
    clearTest();
    clearDraft();
    editingName = server?.name;
    by("mcpEditHeading").textContent = server ? "Edit server" : "Add server";
    by("mcpName").value = server?.name ?? "";
    acceptedCommand=program.value=server?.command ?? "";
    if (desktop) {
      by("mcpProgram").hidden=by("mcpScope").hidden=false;
      by("mcpScope").textContent=(by("activeProfile").textContent || "Current provider profile")+
        " · All conversations using this profile can use enabled servers in Act after saving.";
      refreshProgram();
    }
    by("mcpTimeout").value = (server?.timeoutMs ?? 30000) / 1000;
    by("mcpEnabled").checked = server?.enabled ?? true;
    for (const arg of server?.args ?? []) addArgument(arg);
    for (const key of Object.keys(server?.env ?? {})) addVariable(key,"env");
    for (const [key, reference] of Object.entries(server?.envFrom ?? {})) addVariable(key,"envFrom",reference);
    originalForm = formState();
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
  by("mcpAddArg").onclick = () => { addArgument().focus(); showDirty(); };
  by("mcpAddEnv").onclick = () => { addVariable().focus(); showDirty(); };
  by("mcpCancel").onclick = () => leaveForm(cancelEdit);
  function closePanel() {
    clearTest();
    dialog.close();
  }
  by("mcpClose").onclick = () => {
    if (form.hidden && !pending?.write) closePanel();
    else leaveForm(closePanel);
  };
  reload.onclick = () => leaveForm(() => request("getMcpSettings"));
  trigger.onclick = () => {
    if (trigger.disabled || dialog.open) return;
    reset();
    dialog.showModal();
    request("getMcpSettings");
  };
  dialog.oncancel = event => {
    if (pending?.write || !form.hidden) {
      event.preventDefault();
      leaveForm(cancelEdit);
    } else clearTest();
  };
  dialog.onclose = () => { if (!dialog.open) reset(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (pending) return;
    if (desktop && !quote.hidden) {program.focus();return;}
    if (desktop && program.value!==acceptedCommand && mcpCommandParts(program.value)) {
      split.onclick();
      return;
    }
    const literals = Object.create(null), references = Object.create(null);
    for (const row of env.children) {
      const [key, kind, value] = variableFields(row);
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
      if (dialog.open) closePanel();
    }
    if (message.type === "ready") ready = true;
    if (message.type === "running") running = true;
    if (message.type === "finished") running = false;
    trigger.disabled = !ready || running;
    const ours = typeof message.ticket === "string" && message.ticket.startsWith("mcp-settings-");
    if (!ours) return false;
    if (message.ticket.startsWith("mcp-settings-test-")) {
      if (dialog.open && connectionTest?.ticket === message.ticket && (
        (message.type === "mcpConnectionResult" && message.conversationKey === conversationKey) ||
        (message.type === "error" && (message.conversationKey === undefined || message.conversationKey === conversationKey))
      )) finishTest(message);
      return true;
    }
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
