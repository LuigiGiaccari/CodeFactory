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
      ["importChat","Import conversation","chat history"],
      ["models","Choose model","model picker"],
      ["openInsights","Usage","cost tokens diagnostics"],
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
  let matches = [], selected = -1;

  function actionName({label,target}) {
    return label || target.getAttribute("aria-label") || target.textContent;
  }
  function shortcutText({target,shortcut}) {
    return (shortcut || target.getAttribute("aria-keyshortcuts") || "").replace(/\bControl\b/g,"Ctrl");
  }

  function unavailable({target,requirement}) {
    if (target.hidden) return requirement || "Unavailable in this view.";
    if (target.disabled && target.closest("#projectToolRail")) return requirement || "Currently unavailable.";
    if (target.disabled && !by("cancel").disabled) return "Wait for the current turn to finish.";
    return target.disabled ? target.dataset.unavailableReason || requirement || "Currently unavailable." : "";
  }
  function select(index) {
    const options = list.querySelectorAll('[role="option"]');
    options[selected]?.setAttribute("aria-selected","false");
    selected = index;
    const option = options[index];
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const action = matches[index];
    if (!action || unavailable(action)) return;
    dialog.close();
    const reader = by("fileReader");
    if (action.scope === "Conversation" && action.target.id !== "attachHighlighted" && !reader.hidden && !reader.contains(action.target))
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
    action.target.click();
  }
  function commandOption(action) {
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
    const reason = unavailable(action);
    if (reason || action.target.dataset.selectionLabel) {
      const detail = document.createElement("small");
      detail.id = row.id + "-reason";
      detail.textContent = reason || action.target.dataset.selectionLabel;
      descriptions.push(detail.id);
      if (reason) row.setAttribute("aria-disabled","true");
      row.append(detail);
    }
    if (descriptions.length) row.setAttribute("aria-describedby",descriptions.join(" "));
    row.onclick = () => {
      const index = matches.indexOf(action);
      select(index);
      choose(index);
    };
    return row;
  }
  function render(keepSelection = false) {
    const previous = keepSelection && matches[selected];
    const terms = input.value.toLowerCase().replace(/\bcontrol\b/g,"ctrl").replace(/\s*\+\s*/g,"+").trim().split(/\s+/);
    matches = actions.filter(action => {
      const text = [actionName(action),action.aliases,action.scope,shortcutText(action)].join(" ").toLowerCase();
      return terms.every(term => text.includes(term));
    });
    const sections = Object.groupBy(matches, action => action.scope);
    list.replaceChildren(...Object.entries(sections).map(([scope,items]) => {
      const group = document.createElement("div"), heading = document.createElement("h3");
      heading.id = "command-group-" + scope.toLowerCase();
      heading.textContent = scope;
      group.setAttribute("role","group");
      group.setAttribute("aria-labelledby",heading.id);
      group.append(heading,...items.map(commandOption));
      return group;
    }));
    if (!keepSelection) list.scrollTop = 0;
    by("commandStatus").textContent = matches.length ? "" : "No matching actions.";
    const phrase = input.value.trim().toLowerCase();
    const preferred = previous || matches.find(action => actionName(action).toLowerCase() === phrase) ||
      matches.find(action => actionName(action).toLowerCase().startsWith(phrase));
    select(matches.length ? Math.max(0,matches.indexOf(preferred)) : -1);
  }
  const observer = new MutationObserver(() => { if (dialog.open) render(true); });
  for (const {target} of actions) observer.observe(target,{attributes:true,attributeFilter:["hidden","disabled","data-unavailable-reason","data-selection-label"]});
  input.oninput = () => render();
  input.onkeydown = event => {
    if (event.isComposing || !matches.length) return;
    if (event.key === "ArrowDown") select(Math.min(matches.length-1,selected+1));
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
