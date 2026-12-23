(() => {
  const by = id => document.getElementById(id);
  const dialog = by("commandPalette"), input = by("commandInput"), list = by("commandList");
  const conversation = "Open a saved conversation.";
  const workspace = "Choose a workspace.";
  const profile = "Choose a provider profile with editable settings.";
  // Dispatch to the original controls so their current locks and review flows apply.
  const groups = {
    Workspace: [
      ["chooseWorkspace","Open folder","workspace directory browse"],
      ["newProject","New project","group folders"],
      ["workspaceSchedules","Manage scheduled follow-ups","workspace schedules overdue reminders reschedule cancel"],
      ["sideFindFile","Find file","quick open filename path",workspace],
      ["sideFindText","Find in files","search workspace contents text",workspace],
      ["railDiffs","","git changes staged unstaged patch",workspace],
      ["railFiles","File browser","explorer folder tree open files on right",workspace],
      ["railBrowser","Web browser","address url open browser on right"],
      ["railTerminal","","console shell working directory",workspace],
      ["trees","Worktrees","isolated workspace branch"],
      ["rules","Instructions","workspace rules"],
    ],
    Conversation: [
      ["new","New conversation","chat draft"],
      ["sideFilterToggle","Search conversations","find chat titles messages",undefined,"Control+Shift+F"],
      ["findInConversation","Find in this conversation","search transcript current chat messages"],
      ["expandPrompt","","expand collapse prompt composer editor"],
      ["attach","Attach files…","attachment upload text file document browse"],
      ["attachImage","Attach image…","attachment upload image picture photo screenshot"],
      ["attachSelection","Choose file and lines…","attach code excerpt browse source file picker range",workspace],
      ["attachHighlighted","Attach highlighted lines","attachment selected lines snippet excerpt file preview","Select lines in a file first."],
      ["manageSchedule","Scheduled follow-up","schedule later reminder",conversation],
      ["newConversationTab","New conversation tab","open concurrent chat"],
      ["switchConversationTab","Search open tabs","switch conversation running approval draft ctrl+tab","Open a second conversation tab."],
      ["importChat","Import conversation","chat history"],
      ["models","Choose model","model picker"],
      ["writingTools","Writing tools","composer options writing tools"],
      ["customizations","Skills & agents","writing tools skills and agents customizations"],
      ["improve","","writing tools improve prompt rewrite instruction","Enter a prompt or accept a suggestion first."],
      ["improveWithPastes","","writing tools improve prompt rewrite including folded pasted text","Fold pasted text into the prompt first."],
      ["responseDetail","Response detail","writing tools response detail compact model default detailed"],
      ["openInsights","Usage","writing tools cost tokens diagnostics"],
      ["memory","Memory","notes"],
      ["showPlan","View plan","saved plan","Save a plan in this conversation."],
      ["executePlan","Execute plan","run saved plan","Save a plan in this conversation."],
      ["jobs","Background jobs","command monitor workspace output",workspace],
      ["mail","Conversation messages","inbox mail",conversation],
      ["restart","Restart or summarize from a message","fork undo turn summarize through",conversation],
      ["compact","Compact context","summarize",conversation],
      ["report","Report conversation","problem diagnostics",conversation],
      ["exportChat","Save conversation as Markdown…","export transcript handoff",conversation],
      ["showReport","Open report file","open report","Create a conversation report."],
      ["openIssue","Open GitHub issue","report issue","Available after an automatic failure report."],
      ["toggleSuggestions","","inline follow-up suggestions"],
    ],
    Settings: [
      ["settingsToggle","Settings","appearance theme"],
      ["routerSettings","Router settings","model priority routing profile",profile],
      ["mcpSettings","MCP servers","tools connections",profile],
      ["actPermissions","Act permissions","allow ask review","Select Act mode."],
      ["desktop-update","Check for updates","version release"],
    ],
  };
  const actions = Object.entries(groups).flatMap(([scope,items]) =>
    items.map(([id,label,aliases,requirement,shortcut]) => ({target:by(id), label, aliases, scope, requirement, shortcut})));
  let runnable = [], selected = -1;

  function actionName({label,target}) {
    return label || target.getAttribute("aria-label") || target.textContent;
  }
  function shortcutText({target,shortcut}) {
    return (shortcut || target.getAttribute("aria-keyshortcuts") || "").replace(/\bControl\b/g,"Ctrl");
  }

  function unavailable({target,requirement}) {
    if (!by("promptRecall").hidden && ["attach","attachImage","attachSelection","attachHighlighted"].includes(target.id))
      return "Return to your draft to attach files.";
    if (target.hidden) return requirement || "Unavailable in this view.";
    if (target.disabled && target.closest("#projectToolRail")) return requirement || "Currently unavailable.";
    if (target.disabled && !by("cancel").disabled) return "Wait for the current turn to finish.";
    return target.disabled ? target.dataset.unavailableReason || requirement || "Currently unavailable." : "";
  }
  function select(index) {
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected","false");
    selected = index;
    const option = runnable[index] && by("command-" + runnable[index].target.id);
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const action = runnable[index];
    if (!action || unavailable(action)) return;
    dialog.close();
    const reader = by("fileReader");
    if (action.scope === "Conversation" && action.target.id !== "attachHighlighted" && !reader.contains(action.target))
      window.dispatchEvent(new CustomEvent("codefactory:show-conversation"));
    if (action.target.id === "sideFilterToggle") {
      action.target.dispatchEvent(new Event("open-conversation-search"));
      return;
    }
    if (action.target.id === "sideFindText") {
      if (by("sideToggle").getAttribute("aria-expanded") === "false") by("sideToggle").click();
      by("sideFiles").click();
    }
    if (action.target.closest("#projectToolRail") && action.target.getAttribute("aria-expanded") === "true") {
      (action.target.id === "railBrowser" ? by("sideAddress") : by("closeProjectTool")).focus();
      return;
    }
    if (action.target.id === "writingTools" || action.target.id === "responseDetail") {
      by("writingTools").focus();
      by("writingMenu").showPopover({source:by("writingTools")});
      const first = by("writingMenu").querySelector("button:not(:disabled):not([hidden]), select:not(:disabled)");
      (action.target.id === "responseDetail" ? action.target : first)?.focus();
    } else action.target.click();
  }
  function commandOption(action, reasonId) {
    const row = document.createElement("div"), name = document.createElement("span");
    row.id = "command-" + action.target.id;
    row.setAttribute("role","option");
    row.setAttribute("aria-selected","false");
    name.id = row.id + "-name";
    name.textContent = actionName(action);
    row.setAttribute("aria-labelledby",name.id);
    row.append(name);

    const descriptions = [];
    const shortcut = shortcutText(action);
    if (shortcut) {
      const keys = document.createElement("kbd");
      keys.id = row.id + "-keys";
      for (const key of shortcut.split("+")) {
        const keycap = document.createElement("span");
        keycap.textContent = key;
        if (keys.childElementCount) keys.append("+");
        keys.append(keycap);
      }
      descriptions.push(keys.id);
      row.append(keys);
    }
    if (reasonId) {
      row.setAttribute("aria-disabled","true");
      descriptions.push(reasonId);
    } else if (action.target.dataset.selectionLabel) {
      const detail = document.createElement("small");
      detail.id = row.id + "-reason";
      detail.textContent = action.target.dataset.selectionLabel;
      descriptions.push(detail.id);
      row.append(detail);
    }
    if (descriptions.length) row.setAttribute("aria-describedby",descriptions.join(" "));
    if (!reasonId) row.onclick = () => {
      const index = runnable.indexOf(action);
      select(index);
      choose(index);
    };
    return row;
  }
  function section(scope) {
    const group = document.createElement("div"), heading = document.createElement("h3");
    heading.id = "command-group-" + scope.toLowerCase();
    heading.textContent = scope;
    group.setAttribute("role","group");
    group.setAttribute("aria-labelledby",heading.id);
    group.append(heading);
    return group;
  }
  function render(keepSelection = false) {
    const previous = keepSelection && runnable[selected];
    const terms = input.value.toLowerCase().replace(/\bcontrol\b/g,"ctrl").replace(/\s*\+\s*/g,"+").trim().split(/\s+/);
    const hits = actions.filter(action => {
      const text = [actionName(action),action.aliases,action.scope,shortcutText(action)].join(" ").toLowerCase();
      return terms.every(term => text.includes(term));
    });
    const blocked = new Map();
    runnable = [];
    for (const action of hits) {
      const reason = unavailable(action);
      if (reason) {
        if (!blocked.has(reason)) blocked.set(reason,[]);
        blocked.get(reason).push(action);
      } else runnable.push(action);
    }
    const sections = Object.groupBy(runnable, action => action.scope);
    list.replaceChildren(...Object.entries(sections).map(([scope,items]) => {
      const group = section(scope);
      group.append(...items.map(action => commandOption(action)));
      return group;
    }));
    const reasons = [];
    if (blocked.size) {
      const group = section("Unavailable");
      for (const [reason,items] of blocked) {
        const detail = document.createElement("p");
        detail.className = "command-prerequisite";
        detail.id = "command-requirement-" + items[0].target.id;
        detail.textContent = reason;
        reasons.push(detail.id);
        group.append(detail,...items.map(action => commandOption(action,detail.id)));
      }
      list.append(group);
    }
    if (!runnable.length && reasons.length) input.setAttribute("aria-describedby",reasons.join(" "));
    else input.removeAttribute("aria-describedby");
    if (!keepSelection) list.scrollTop = 0;
    by("commandStatus").textContent = hits.length ? "" : "No matching actions.";
    const phrase = input.value.trim().toLowerCase();
    const preferred = runnable.includes(previous) ? previous :
      runnable.find(action => actionName(action).toLowerCase() === phrase) ||
      runnable.find(action => actionName(action).toLowerCase().startsWith(phrase)) || runnable[0];
    select(runnable.indexOf(preferred));
  }
  const observer = new MutationObserver(() => { if (dialog.open) render(true); });
  for (const {target} of actions) observer.observe(target,{attributes:true,attributeFilter:["hidden","disabled","data-unavailable-reason","data-selection-label"]});
  observer.observe(by("cancel"),{attributes:true,attributeFilter:["disabled"]});
  input.oninput = () => render();
  input.onkeydown = event => {
    if (event.isComposing || !runnable.length) return;
    if (event.key === "ArrowDown") select(Math.min(runnable.length-1,selected+1));
    else if (event.key === "ArrowUp") select(Math.max(0,selected-1));
    else if (event.key === "Enter") choose(selected);
    else return;
    event.preventDefault();
  };
  function open() {
    if (document.querySelector("dialog[open]")) return;
    input.value = "";
    dialog.showModal();
    render();
    input.focus();
  }
  by("openCommandPalette").onclick = open;
  document.addEventListener("keydown",event => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.isComposing ||
        event.key.toLowerCase() !== "p") return;
    event.preventDefault();
    open();
  });
})();
