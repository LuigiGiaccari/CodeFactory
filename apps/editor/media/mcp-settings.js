// Preview ordinary executable + argv pastes. Never invoke a shell or expand variables.
// Preserve Windows backslashes and require a review before moving anything.
function mcpCommandParts(text, separateLauncher=false) {
  const value=text.trim(), parts=[];
  let rest=value;
  const executable=/^([^"']+?\.(?:exe|com|bat|cmd))(?=\s|$)/i.exec(value);
  if (executable && !separateLauncher) {
    parts.push(executable[1]);
    rest=value.slice(executable[1].length).trimStart();
  }
  while (rest) {
    // Common --key="two words" and -Dkey='two words' forms are one argv entry.
    const assignment=/^([^\s"']+=)(?:"([^"]*)"|'([^']*)')(?=\s|$)/.exec(rest);
    if (assignment) {
      parts.push(assignment[1]+(assignment[2] ?? assignment[3]));
      rest=rest.slice(assignment[0].length).trimStart();
      continue;
    }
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
  const nameErrors=new WeakMap();
  const windows=desktop && /^Win/i.test(globalThis.navigator?.platform || "");
  const variableName=key=>windows ? key.value.toUpperCase() : key.value;
  function markDuplicateNames() {
    const keys=Array.from(env.children,row=>variableFields(row)[0]);
    const used=new Set(), duplicates=new Set();
    for (const key of keys) {
      const name=variableName(key);
      if (name && used.has(name)) duplicates.add(name);
      used.add(name);
    }
    for (const key of keys) {
      const bad=duplicates.has(variableName(key));
      nameErrors.get(key).textContent=windows ? "Duplicate variable name · Windows ignores case" : "Duplicate variable name";
      nameErrors.get(key).hidden=!bad;
      key.setAttribute("aria-invalid",String(bad));
    }
    if(desktop) {
      const decisions=by("envConflicts");
      decisions.replaceChildren();
      for(const name of duplicates) {
        const all=[...env.children];
        const peers=all.filter(row=>variableName(variableFields(row)[0])===name);
        for(const row of peers) {
          const [key,kind,value]=variableFields(row);
          const source=kind.value==="env" ? "private value" : value.value || "host variable";
          decisions.append(button("Keep "+key.value+" · "+source,()=>{
            for(const other of peers) if(row!==other) other.remove();
            const undo=button("Undo choice for "+name,()=>{
              // Reinsert the original controls, including untouched saved references.
              for(const peer of peers.slice().reverse()) if(peer!==row) {
                const next=all.slice(all.indexOf(peer)+1).find(r=>r.parentElement===env);
                env.insertBefore(peer,next||null);
              }
              undo.remove();markDuplicateNames();showDirty();key.focus();
            });
            by("mcpRemoved").append(undo);
            markDuplicateNames();showDirty();key.focus();
          }));
        }
      }
    }
    return keys.findLast(key=>duplicates.has(variableName(key)));
  }
  env.addEventListener("input",markDuplicateNames);
  env.addEventListener("change",markDuplicateNames);
  function formState() {
    return JSON.stringify([by("mcpName").value, by("mcpCommand").value, by("mcpTimeout").value, by("mcpEnabled").checked,
      Array.from(args.children, row => row.firstElementChild.value),
      Array.from(env.children, row => {
        const [key, kind, value] = variableFields(row);
        return [key.value, kind.value, value.value, row.dataset.storedKey];
      })]);
  }
  const dirty = () => originalForm !== undefined && originalForm !== formState();
  const renameWarning="Enter the value again to rename a saved variable.";
  let originalSources=new Map();
  function configuredSources(server) {
    const sources=new Map();
    for(const source of ["env","envFrom"]) for(const name of Object.keys(server?.[source] || {}))
      sources.set(variableName({value:name}),{source,name});
    return sources;
  }
  function showDirty() {
    if (desktop) {
      let missing=false;
      for(const row of env.children) {
        const [key,kind,value]=variableFields(row);
        const renamed=row.dataset.storedKey && key.value!==row.dataset.storedKey;
        const restore=row.querySelector(".mcp-restore-name");
        if(restore) restore.hidden=!renamed;
        if(kind.value==="env" && row.dataset.storedKey) {
          value.placeholder=renamed?"Enter a new value for this name":"Keep saved value";
          missing ||= renamed && !value.value;
        }
      }
      if(!missing && status.textContent===renameWarning) status.textContent="";
    }
    by("mcpUnsaved").hidden = !dirty();
    updateArguments();
    if (desktop && !review.hidden) drawArguments();
  }
  function leaveForm(action) {
    if (pending) return;
    if (dirty()) {
      const current=JSON.parse(formState()), before=JSON.parse(originalForm);
      const fields=["name","command","timeout","status","arguments","environment"].filter((_,i)=>
        JSON.stringify(current[i])!==JSON.stringify(before[i]));
      const profile=desktop ? " · "+(by("activeProfile")?.textContent || "Current profile") : "";
      const preview=desktop && !review.hidden ? " Argument preview has not been applied." : "";
      confirmDiscard(dialog,"Discard unsaved server changes? "+(current[0] || editingName || "New server")+profile+
        " — "+fields.join(", ")+"."+preview,action);
    }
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
  const decision=by("mcpDecision"), serverName=by("mcpName");
  function confirmValue(title,reason,label,onConfirm,back) {
    decision.returnValue="";
    by("mcpDecisionTitle").textContent=title;
    by("mcpDecisionReason").textContent=reason;
    by("mcpConfirm").textContent=label;
    decision.onclose=()=>{
      if (!dialog.open || form.hidden) return;
      if (decision.returnValue==="confirm") onConfirm();
      else back.focus();
    };
    decision.showModal();
  }
  function duplicateServer() {
    const name=serverName.value;
    const duplicate=name!==editingName && servers.some(server=>server.name===name);
    const warning="A server named "+name+" already exists. Choose a different name.";
    if (duplicate) {
      status.textContent=warning;
      serverName.setAttribute("aria-invalid","true");
    } else if (serverName.getAttribute?.("aria-invalid")==="true") {
      serverName.removeAttribute("aria-invalid");
      if (status.textContent.startsWith("A server named ")) status.textContent="";
    }
    return duplicate;
  }
  if (desktop) serverName.oninput=duplicateServer;
  function clearDraft() {
    if (decision?.open) {
      decision.onclose=null;
      decision.close();
    }
    serverName.removeAttribute?.("aria-invalid");
    forgetSplit();
    originalForm = undefined;
    by("mcpUnsaved").hidden = true;
    form.reset();
    args.replaceChildren();
    env.replaceChildren();
    by("mcpRemoved")?.replaceChildren();
    by("removedPair")?.replaceChildren();
    by("envConflicts")?.replaceChildren();
    if(desktop) by("effectiveServer").open=false;
    originalSources.clear();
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
      if (desktop) {
        const panel=document.createElement("details"), summary=document.createElement("summary");
        const detail=document.createElement("p");
        summary.textContent="Configuration";
        const executable=server.command.trim();
        // Never echo a pasted command line, arguments, or variables in the list.
        const filename=executable.split(/[\\/]/).pop();
        const safe=/^[\w.-]+$/.test(filename) && (!/\s/.test(executable) ||
          /^(?:[A-Za-z]:[\\/]|\/)[^"'=]*\.(exe|com|bat|cmd)$/i.test(executable)) ? filename : "Custom command";
        const count=server.args?.length ?? 0;
        detail.textContent=safe+" · "+count+" argument"+(count===1?"":"s")+
          " · "+(server.timeoutMs??30000)/1000+" s timeout · "+(by("activeProfile").textContent || "Current profile");
        panel.append(summary,detail);
        info.append(panel);
      }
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
  function maskedArguments(values) {
    const privateOption=/(?:password|passwd|secret|token|key|credential|auth|cookie|signature|bearer)/i;
    return values.map((value,i)=>{
      if(i && privateOption.test(values[i-1]) && /^-/.test(values[i-1]) && !values[i-1].includes("=")) return "••••";
      if(privateOption.test(value.split("=")[0]) && value.includes("=")) return value.split("=")[0]+"=••••";
      if(/^(?:sk-|gh[pousr]_|github_pat_|Bearer\s)|:\/\/[^/\s]*@|[?&]\S+=/i.test(value)) return "••••";
      return value;
    });
  }
  function updateArguments() {
    const summary=by("mcpAssembled");
    if (!desktop || !summary?.querySelector) return;
    const rows=[...args.children];
    summary.hidden=!rows.length;
    const values=rows.map(row=>row.firstElementChild.value);
    const safe=maskedArguments(values), command=program.value.trim();
    const executable=/\s/.test(command) && command.startsWith("-") || /\s-/.test(command) ? "Unsplit command" : maskedArguments([command])[0];
    const assembled=[executable,...safe].map(value=>JSON.stringify(value)).join(" ");
    summary.querySelector("pre").textContent=assembled;
    const compact=by("effectiveServer");
    compact.hidden=!command;
    compact.querySelector("summary").textContent=[executable,safe[0] && !safe[0].startsWith("-") ? safe[0] : "",
      values.length+(values.length===1?" argument":" arguments")].filter(Boolean).join(" · ");
    compact.querySelector("pre").textContent=assembled;
    const pairs=new Set(argumentFlags(values).filter(f=>f.length===2).map(f=>f.index));
    rows.forEach((row,index)=>{
      const group=row.querySelector(".mcp-pair");
      group.hidden=!pairs.has(index);
      group.firstElementChild.disabled=!index;
      group.children[1].disabled=index+2>=rows.length || values[index+2]==="--";
      row.querySelector(".arg-up").disabled=!index;
      row.querySelector(".arg-down").disabled=index===rows.length-1;
      row.firstElementChild.setAttribute("aria-label","Program argument "+(index+1));
    });
  }
  function addArgument(value = "") {
    const row = document.createElement("div"), arg = input("Program argument", value);
    arg.maxLength = 8192;
    row.className = "mcp-arg-row";
    row.append(arg, button("Remove", () => { changedArguments(); row.remove(); showDirty(); by("mcpAddArg").focus(); }, "Remove argument"));
    if (desktop) {
      const insert=button("Insert",()=>{
        changedArguments();
        const field=addArgument();
        row.before(field.parentElement);
        showDirty();
        field.focus();
      },"Insert argument before this one");
      row.append(insert);
      for (const up of [true,false]) {
        const move=button(up?"↑":"↓",()=>{
          const neighbor=up ? row.previousElementSibling : row.nextElementSibling;
          if (!neighbor) return;
          changedArguments();
          if (up) neighbor.before(row);
          else neighbor.after(row);
          showDirty();
          arg.focus();
        },up?"Move argument up":"Move argument down");
        move.className=up?"arg-up":"arg-down";
        row.append(move);
      }
      const group=document.createElement("span");
      group.className="mcp-pair";
      for(const up of [true,false]) group.append(button(up?"Pair ↑":"Pair ↓",()=>{
        const rows=[...args.children], i=rows.indexOf(row), value=rows[i+1];
        const pairs=argumentFlags(rows.map(r=>r.firstElementChild.value)).filter(f=>f.length===2);
        if(!value || !pairs.some(f=>f.index===i)) return;
        const adjacent=pairs.some(f=>f.index===i+(up?-2:2))?2:1;
        const target=rows[i+(up?-adjacent:1+adjacent)];
        if(!target) return;
        changedArguments();
        if(up) target.before(row,value); else target.after(row,value);
        showDirty();
        arg.focus();
      },up?"Move option and value up":"Move option and value down"));
      group.append(button("Remove pair",()=>{
        const rows=[...args.children], i=rows.indexOf(row), next=rows[i+1];
        const values=rows.map(r=>r.firstElementChild.value);
        if(!next || !argumentFlags(values).some(item=>item.index===i && item.length===2)) return;
        const preview=maskedArguments(values).slice(i,i+2).map(s=>JSON.stringify(s)).join(" ");
        confirmValue("Remove option and value?",preview+" · Arguments "+(i+1)+" and "+(i+2),"Remove pair",()=>{
          changedArguments();row.remove();next.remove();
          const slot=by("removedPair");
          slot.replaceChildren(button("Undo removal · "+preview,()=>{
            changedArguments();
            const anchor=rows[i+2]?.parentElement===args ? rows[i+2] : args.children[i] || null;
            args.insertBefore(row,anchor);args.insertBefore(next,anchor);
            slot.replaceChildren();showDirty();arg.focus();
          }));
          showDirty();slot.firstElementChild.focus();
        },arg);
      }));
      row.append(group);
    }
    args.append(row);
    return arg;
  }
  function addVariable(name = "", source = "envFrom", reference = "") {
    const row = document.createElement("div"), key = input("Variable name", name);
    const kind = document.createElement("select"), value = input("Value", "");
    const storedLiteral = source === "env", originalReference=reference;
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
      if(!literal) value.placeholder="e.g. HARBOR_TOKEN";
      if(value.parentElement) value.parentElement.firstChild.textContent=literal ? "Value" : "Host variable name";
      value.required = !literal;
    }
    updateValue();
    kind.onchange = ()=>{
      if (desktop && value.type==="password" && value.value) {
        kind.value="env";
        confirmValue("Discard this typed value?","Switching to a host variable will clear the value you entered.",
          "Clear and switch",()=>{kind.value="envFrom";updateValue();showDirty();value.focus();},kind);
        return;
      }
      if (value.type==="text") reference=value.value;
      updateValue();
    };
    for (const [caption, control] of [["Variable name",key],["Value source",kind],["Value",value]]) {
      const label = document.createElement("label");
      label.textContent = control===value && source==="envFrom" ? "Host variable name" : caption;
      label.append(control);
      row.append(label);
    }
    const error=document.createElement("small");
    error.className="mcp-conflict";
    error.textContent="Duplicate variable name";
    error.hidden=true;
    nameErrors.set(key,error);
    row.firstElementChild.append(error);
    if(desktop && storedLiteral) {
      const restore=button("Restore "+name,()=>{
        key.value=name;markDuplicateNames();showDirty();key.focus();
      },"Restore original name "+name);
      restore.className="mcp-restore-name";
      restore.hidden=true;
      row.children[2].append(restore);
    }
    row.append(button("Remove", () => {
      const next=row.nextElementSibling;
      row.remove();
      if(desktop && name && by("mcpRemoved")) {
        const slot=document.createElement("span");
        by("mcpRemoved").append(slot);
        const description=kind=>kind==="env" ? "literal value" : "host reference";
        const find=()=>[...env.children].find(r=>variableName(variableFields(r)[0])===variableName({value:name}));
        const restore=()=>{
          key.value=name;
          if(source==="env") value.value="";
          kind.value=source;
          value.type=storedLiteral ? "password" : "text";
          value.value=storedLiteral ? "" : originalReference;
          value.required=!storedLiteral;
          value.placeholder=storedLiteral ? "Keep saved value" : "e.g. HARBOR_TOKEN";
          value.parentElement.firstChild.textContent=storedLiteral ? "Value" : "Host variable name";
          value.setAttribute("aria-label",value.parentElement.firstChild.textContent);
          if(next?.parentNode===env) next.before(row); else env.append(row);
          slot.remove();markDuplicateNames();showDirty();key.focus();
        };
        slot.append(button("Removed "+name+" · Undo",()=>{
          const replacement=find();
          if(!replacement) return restore();
          const type=variableFields(replacement)[1].value;
          slot.replaceChildren(name+" · "+description(type)+" replaces "+description(source)+". ",
            button("Keep replacement",()=>{slot.remove();variableFields(replacement)[0].focus();}),
            button("Restore original source",()=>{
              if(find()!==replacement) {slot.textContent="The replacement changed. ";slot.append(button("Undo removal",()=>{if(!find()) restore();}));return;}
              replacement.remove();restore();
            }));
        },"Restore variable "+name));
      }
      markDuplicateNames();showDirty();by("mcpAddEnv").focus();
    }, "Remove variable"));
    row.dataset.storedKey = storedLiteral ? name : "";
    env.append(row);
    return key;
  }
  const program=by("mcpCommand"), review=by("mcpReview"), split=by("mcpSplit");
  let acceptedCommand;
  const retain=by("mcpRetain"), quote=by("mcpQuote");
  const launcher=by("mcpLauncher"), conflicts=by("mcpConflicts");
  const droppedPairs=new Map(), repeatedChoices=new Map();
  let lastSplit;
  function changedArguments() {
    if (!lastSplit) return;
    lastSplit.corrected=true;
    by("mcpUndoSplit").textContent="Review undo split";
    by("mcpRestoreReview").hidden=true;
  }
  function forgetSplit() {
    lastSplit=undefined;
    if (desktop) {
      by("removedPair")?.replaceChildren();
      by("mcpUndoSplit").hidden=by("mcpRestoreReview").hidden=true;
      by("mcpBoundary").value="";
    }
  }
  function argumentFlags(values) {
    const end=values.indexOf("--");
    return values.slice(0,end<0 ? values.length : end).flatMap((text,i)=>{
      const [name]=text.split("=",1);
      if (!/^--?[a-z][\w-]*$/i.test(name)) return [];
      const next=values[i+1];
      const signed=/^-(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
      const length=text===name && next!==undefined && (!next.startsWith("-") || signed.test(next)) ? 2 : 1;
      return [{name,index:i,length,ambiguous:length===2 && !signed.test(next),label:values.slice(i,i+length).join(" ")}];
    });
  }
  function selectedParts(removed) {
    const [executable,...values]=previewParts() || [program.value.trim()];
    const groups=new Map(), skip=new Set();
    for (const flag of argumentFlags(values)) {
      if (!groups.has(flag.name)) groups.set(flag.name,[]);
      groups.get(flag.name).push(flag);
    }
    const current=new Set();
    for (const [name,flags] of groups) {
      if (flags.length<2) continue;
      const key=JSON.stringify(flags.map(flag=>values.slice(flag.index,flag.index+flag.length)));
      current.add(key);
      const label=document.createElement("label"), pick=document.createElement("select");
      label.append("Repeated in command · "+name+" ",pick);
      const positions=document.createElement("small");
      positions.textContent=flags.map(f=>" #"+(f.index+1)+" · "+f.label).join("  ");
      label.append(positions);
      pick.append(new Option("Keep all","all"),new Option("Keep first · "+flags[0].label,"first"),
        ...flags.slice(1,-1).map((flag,i)=>new Option("Keep #"+(i+2)+" · "+flag.label,String(i+1))),
        new Option("Keep last · "+flags.at(-1).label,"last"),new Option("Choose several…","some"));
      const decision=repeatedChoices.get(key) || "all";
      pick.value=Array.isArray(decision) ? "some" : decision;
      pick.onchange=()=>{
        repeatedChoices.set(key,pick.value==="some" ? flags.map(()=>true) : pick.value);
        drawArguments();
        conflicts.querySelectorAll("select")[[...current].indexOf(key)]?.focus();
      };
      conflicts.append(label);
      if (pick.value==="all") continue;
      const selected=pick.value==="last" ? flags.at(-1) : flags[Number(pick.value) || 0];
      for (const [index,f] of flags.entries()) {
        if (Array.isArray(decision)) {
          const choice=document.createElement("label"), box=document.createElement("input");
          box.type="checkbox";
          box.checked=decision[index];
          box.onchange=()=>{
            const order=[...conflicts.querySelectorAll("input")].indexOf(box);
            repeatedChoices.set(key,decision.map((state,i)=>i===index ? box.checked : state));
            drawArguments();
            conflicts.querySelectorAll("input")[order]?.focus();
          };
          choice.append(box," "+f.label);
          conflicts.append(choice);
          if (decision[index]) continue;
        } else if (f===selected) continue;
        removed.push(f.label);
        for (let j=0;j<f.length;j++) skip.add(f.index+j);
      }
    }
    for (const key of repeatedChoices.keys()) if (!current.has(key)) repeatedChoices.delete(key);
    return [executable,...values.filter((_,i)=>!skip.has(i))];
  }
  function previewParts() {
    return mcpCommandParts(program.value,launcher.value==="separate");
  }
  function drawArguments() {
    conflicts.replaceChildren();
    const removed=[];
    const parts=selectedParts(removed);
    const previous=Array.from(args.children,row=>row.firstElementChild.value);
    by("mcpRetainLabel").hidden=!previous.length;
    by("mcpApplySplit").disabled=!by("mcpLauncherLabel").hidden && !launcher.value;
    const omitted=new Set(),standalone=new Set();
    const incoming=argumentFlags(parts.slice(1)), current=new Set();
    const oldFlags=argumentFlags(previous);
    const occurrences=new Map();
    for (const old of oldFlags) {
      const match=incoming.filter(option=>option.name===old.name);
      if (!match.length || parts.includes("--")) continue;
      // Ignore unrelated position changes. If identical copies appear or
      // disappear, require a fresh choice instead of guessing their identity.
      const copies=oldFlags.filter(flag=>flag.label===old.label).length;
      const number=(occurrences.get(old.label)||0)+1;
      occurrences.set(old.label,number);
      const key=JSON.stringify([old.label,copies,number,match.map(flag=>flag.label)]);
      current.add(key);
      const count=droppedPairs.get(key) || 0;
      for (let j=0;j<count;j++) omitted.add(old.index+j);
      if (retain.value!=="keep") continue;
      const row=document.createElement("div");
      row.append("Repeated option · New "+match.map(f=>f.label).join(", ")+" · Previous "+old.label+" ");
      const index=conflicts.childElementCount;
      function choose(title,n) {
        row.append(button(title,()=>{
          if (n) droppedPairs.set(key,n); else droppedPairs.delete(key);
          drawArguments();
          conflicts.children[index]?.querySelector("button")?.focus();
        },title+" "+old.name));
      }
      if (count) {
        choose("Restore previous",0);
        if (count===1 && old.length===2) {
          standalone.add(old.index+1);
          row.append(" “"+previous[old.index+1]+"” stays as a positional value. ");
          choose("Drop value too",2);
        }
      }
      else if (old.ambiguous) {
        choose("Drop switch only · "+old.name+" · keep “"+previous[old.index+1]+"” as an argument",1);
        choose("Drop both · "+old.label,2);
      } else choose("Drop previous",old.length);
      conflicts.append(row);
    }
    if (parts[1] && !parts[1].startsWith("-") && parts[1]===previous[0] && retain.value==="keep") {
      const key=JSON.stringify(["leading",parts[1]]);
      current.add(key);
      const omit=droppedPairs.has(key);
      if (omit) omitted.add(0);
      const row=document.createElement("div");
      row.append("Repeated “"+parts[1]+"” · New argument 1 and "+(omit?"previous argument 1 (omitted)":"argument "+parts.length)+" ",
        button(omit?"Restore earlier copy":"Omit earlier copy",()=>{
          if (omit) droppedPairs.delete(key); else droppedPairs.set(key,1);
          drawArguments();
          conflicts.lastElementChild.querySelector("button").focus();
        }));
      conflicts.append(row);
    }
    const positional=new Set([...standalone].map(index=>parts.length+index-[...omitted].filter(n=>n<index).length));
    for (const key of droppedPairs.keys()) if (!current.has(key)) droppedPairs.delete(key);
    const keep=retain.value==="keep", boundary=by("mcpBoundary");
    const crossing=keep && parts.includes("--") && oldFlags.length>0;
    by("mcpBoundaryLabel").hidden=!crossing;
    if (crossing && !boundary.value) by("mcpApplySplit").disabled=true;
    const insert=crossing && boundary.value==="before" ? parts.indexOf("--") : parts.length;
    const earlier=[],tail=[];
    const oldEnd=previous.indexOf("--");
    for (const [i,value] of previous.entries()) {
      if (!keep || omitted.has(i)) removed.push(value);
      else if (insert!==parts.length && oldEnd>=0 && i>=oldEnd) {
        if (i!==oldEnd) tail.push(value);
      } else earlier.push(value);
    }
    const all=[...parts.slice(0,insert),...earlier,...parts.slice(insert),...tail];
    const retained=i=>i>=insert && i<insert+earlier.length || i>=all.length-tail.length;
    by("mcpOmitted").textContent=removed.length ? "Omitted · "+removed.join(" · ") : "";
    by("mcpOmitted").hidden=!removed.length;
    by("mcpJump").hidden=!earlier.length && !tail.length;
    by("mcpSplitStatus").textContent="Preview · "+(all.length-1)+(all.length===2 ? " argument" : " arguments")+(retain.value==="replace" && previous.length ?
      " · Replace all "+previous.length+" previous fields" : "")+". Nothing will run.";
    const separator=all.indexOf("--",1);
    const preview=by("mcpPreview");
    const lines=all.map((part,i)=>(i ? "Argument "+i : "Executable")+" · "+
      (part || "“”")+(separator>0 && i>separator ? " · passed through" : "")+(positional.has(i) ? " · standalone positional value" : retained(i) ? " · retained" : ""));
    preview.textContent=lines.join("\n");
    by("mcpJump").onclick=()=>{
      const index=lines.findIndex((_,i)=>retained(i));
      const mark=document.createElement("mark");
      mark.textContent=lines[index];
      preview.replaceChildren(lines.slice(0,index).join("\n")+"\n",mark,"\n"+lines.slice(index+1).join("\n"));
      mark.scrollIntoView({block:"center"});
    };
    return all;
  }
  function refreshProgram() {
    review.hidden=true;
    by("mcpSave").textContent="Save server";
    by("mcpPreview").textContent="";
    launcher.value="";
    const joined=mcpCommandParts(program.value);
    const separate=mcpCommandParts(program.value,true);
    const ambiguous=separate && (!joined || joined[0]!==separate[0]) &&
      /^[\w.-]+$/.test(separate[0]) && /\.(exe|com|bat|cmd)$/i.test(separate[1]);
    by("mcpLauncherLabel").hidden=!ambiguous;
    if (ambiguous) {
      launcher.replaceChildren(new Option("Choose a split…",""),
        new Option("Launch "+separate[0]+" with "+separate[1],"separate"),
        new Option("Single path · "+(joined?.[0] || program.value.trim()),"joined"));
    }
    split.hidden=!joined && !ambiguous;
    quote.hidden=true;
    program.removeAttribute("aria-invalid");
    if (program.value===acceptedCommand || !split.hidden) return;
    const match=/(?:^|\s|=)(?:"[^"]*$|'[^']*$)/.exec(program.value);
    if (!match) {
      if (/\s/.test(program.value) && /(?:^|\s|=)["']/.test(program.value) && !/^("[^"]*"|'[^']*')$/.test(program.value.trim())) {
        quote.hidden=false;
        quote.textContent="Check the quoting, or enter the executable and its arguments in separate fields.";
        program.setAttribute("aria-invalid","true");
      }
      return;
    }
    const index=match.index+match[0].search(/["']/);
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
        forgetSplit();
        acceptedCommand=program.value=path;
        refreshProgram();
        showDirty();
        program.focus();
      } catch (error) {status.textContent=error.message;}
    };
    program.oninput=()=>{forgetSplit();refreshProgram();};
    args.addEventListener("input",changedArguments);
    by("mcpBoundary").onchange=drawArguments;
    by("mcpExpand").onclick=()=>{
      const expanded=by("mcpReview").classList.toggle("expanded");
      by("mcpExpand").textContent=expanded ? "Compact preview" : "Show full command";
      by("mcpExpand").setAttribute("aria-expanded",String(expanded));
      by("mcpOmitted").hidden=!expanded || !by("mcpOmitted").textContent;
    };
    by("mcpKeepEdits").onclick=()=>{by("mcpRestoreReview").hidden=true;by("mcpUndoSplit").focus();};
    by("mcpRestore").onclick=()=>{
      if (!lastSplit) return;
      lastSplit.corrected=false;
      by("mcpUndoSplit").click();
    };
    by("mcpUndoSplit").onclick=()=>{
      if (!lastSplit || pending) return;
      const snapshot=lastSplit;
      if (snapshot.corrected) {
        by("mcpRestoreText").textContent="Original · "+snapshot.command+"\nCurrent arguments · "+
          Array.from(args.children,row=>row.firstElementChild.value).join(" · ");
        by("mcpRestoreReview").hidden=false;
        by("mcpKeepEdits").focus();
        return;
      }
      forgetSplit();
      args.replaceChildren();
      for (const value of snapshot.args) addArgument(value);
      program.value=snapshot.command;
      acceptedCommand=snapshot.acceptedCommand;
      refreshProgram();
      launcher.value=snapshot.launcher;
      retain.value=snapshot.retain;
      by("mcpBoundary").value=snapshot.boundary;
      for (const [k,v] of snapshot.dropped) droppedPairs.set(k,v);
      for (const [k,v] of snapshot.repeated) repeatedChoices.set(k,v);
      split.click();
      showDirty();
    };
    split.onclick=()=>{
      if (split.hidden) return;
      if (!retain.value) retain.value="keep";
      drawArguments();
      review.hidden=false;
      by("mcpSave").textContent="Choose how to store the command";
      (by("mcpLauncherLabel").hidden ? by("mcpApplySplit") : launcher).focus();
    };
    retain.onchange=launcher.onchange=drawArguments;
    by("mcpApplySplit").onclick=()=>{
      const parts=drawArguments();
      if (by("mcpApplySplit").disabled) return;
      by("mcpUndoSplit").textContent="Undo split";
      lastSplit={boundary:by("mcpBoundary").value,args:Array.from(args.children,row=>row.firstElementChild.value),command:program.value,acceptedCommand,
        launcher:launcher.value,retain:retain.value,dropped:new Map(droppedPairs),repeated:new Map(repeatedChoices)};
      by("mcpUndoSplit").hidden=false;
      args.replaceChildren();
      acceptedCommand=program.value=parts.shift();
      for (const arg of parts) addArgument(arg);
      retain.value="keep";
      droppedPairs.clear();
      repeatedChoices.clear();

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
    originalSources=configuredSources(server);
    by("mcpEditHeading").textContent = server ? "Edit server" : "Add server";
    by("mcpName").value = server?.name ?? "";
    acceptedCommand=program.value=server?.command ?? "";
    droppedPairs.clear();
    repeatedChoices.clear();
    retain.value="keep";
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
    updateArguments();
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
  by("mcpAddArg").onclick = () => { changedArguments(); addArgument().focus(); showDirty(); };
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
    if (desktop && review.hidden && program.value!==acceptedCommand) refreshProgram();
    if (desktop && !quote.hidden) {program.focus();return;}
    if (desktop && program.value!==acceptedCommand && !split.hidden) {
      split.onclick();
      return;
    }
    if (desktop && duplicateServer()) {serverName.focus();return;}
    const duplicate=markDuplicateNames();
    if (duplicate) {
      const first=env.querySelector('[aria-invalid="true"]') || duplicate;
      first.focus();
      first.scrollIntoView({block:"center"});
      return;
    }
    const literals = Object.create(null), references = Object.create(null);
    for (const row of env.children) {
      const [key, kind, value] = variableFields(row);
      if (kind.value === "envFrom") references[key.value] = value.value;
      else if (row.dataset.storedKey && !value.value) {
        if (key.value !== row.dataset.storedKey) {
          status.textContent = renameWarning;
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
    const save=()=>request("saveMcpServer",{originalName:editingName,revision,server},server.name);
    const empty=Object.keys(literals).filter(name=>literals[name]==="");
    if (desktop && empty.length) {
      const row=[...env.children].find(item=>variableFields(item)[0].value===empty[0]);
      confirmValue("Save empty values?",empty.join(", ")+" will be saved as empty text.","Save empty values",save,variableFields(row)[2]);
    } else save();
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
      const beforeSave=originalSources;
      originalSources=new Map();
      displayList(focusName);
      const saved=desktop && write && servers.find(server=>server.name===focusName);
      status.textContent = saved ? "Saved "+saved.name+(saved.enabled ?
        " · Enabled for the next Act turn." : " · Disabled. Enable this server to use it in Act.") :
        write ? "Saved. Changes apply to the next Act turn." : "";
      if(saved) {
        const afterSave=configuredSources(saved), removed=[],replaced=[];
        for(const [key,{source,name}] of beforeSave) {
          const current=afterSave.get(key);
          if(!current) removed.push(name);
          else if(current.source!==source) replaced.push(current.name+" ("+(current.source==="env"?"literal value":"host reference")+")");
        }
        if(removed.length) status.textContent+=" Removed variables · "+removed.join(", ");
        if(replaced.length) status.textContent+=" Replaced sources · "+replaced.join(", ");
      }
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
