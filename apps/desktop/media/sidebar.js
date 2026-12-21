(() => {
  const api = window.codefactory;
  const by = id => document.getElementById(id);
  const toggle = by("sideToggle");
  const narrow = matchMedia("(max-width:760px)");
  const header = document.querySelector("header");
  const heading = by("conversationTitle");
  const selectResizablePane = createPaneResizer(updateBrowserBounds);
  header.prepend(toggle);

  const views = {
    projects: [by("sideProjects"), by("sideProjectsPane")],
    conversations: [by("sideConversations"), by("sideConversationPane")],
    attention: [by("sideAttention"), by("sideAttentionPane")],
    files: [by("sideFiles"), by("sideFilesPane")],
    browser: [by("sideBrowser"), by("sideBrowserPane")],
  };
  const viewPicker = by("sideViewPicker");
  for (const [name, [tab]] of Object.entries(views)) {
    viewPicker.add(new Option(tab.title, name));
  }
  viewPicker.onchange = () => views[viewPicker.value][0].click();
  let view = "conversations";
  const drawer = by("projectToolDrawer");
  const railButtons = {diffs:by("railDiffs"), files:by("railFiles"), browser:by("railBrowser")};
  const panes = {diffs:by("projectDiffPane"), files:views.files[1], browser:views.browser[1]};
  const projectDiffs = createProjectDiffs(by, api.files, errorText);
  let projectTool;
  let expanded = !narrow.matches;
  let workspaceKey, activeId, fileSessionId, sessionItems = [], locked = false;
  let restartOrigin, returnToRestart;
  function showRestartLinks() {
    for (const [id,target] of [["restartOrigin",restartOrigin?.sessionId],["returnToRestart",returnToRestart]]) {
      const link = by(id);
      link.hidden = !target;
      if (!target) continue;
      const item = sessionItems.find(session => session.sessionId === target);
      const title = item?.title || "Untitled conversation";
      link.textContent = id === "restartOrigin"
        ? (item ? "Restarted from " + title : "Original conversation unavailable") + " · Turn " + restartOrigin.turn
        : item ? "Return to " + title : "Restarted conversation unavailable";
      link.title = link.textContent;
      link.disabled = locked || !conversationKey || !item;
    }
    by("restartLinks").hidden = !restartOrigin && !returnToRestart;
  }
  by("restartOrigin").onclick = () => api.postMessage({type:"openRestartOrigin",workspaceKey,conversationKey});
  by("returnToRestart").onclick = () => api.postMessage({type:"returnToRestart",workspaceKey,conversationKey});
  let treeGeneration = 0, previewRequest = 0, selectedFile, treeRequested = false;
  let nativeBounds = "", navigating = false, currentURL = "";
  const filter = by("sideSessionFilter");
  const chatScope = by("sideChatScope");
  const search = by("sideSearch");
  const filterToggle = by("sideFilterToggle");
  const draftStorage = api.secondary ? sessionStorage : localStorage;
  const textDrafts = new Set();
  let attachmentDrafts = new Set();
  function loadTextDrafts() {
    textDrafts.clear();
    const prefix = "codefactory.draft."+workspaceKey+".";
    for (let i=0;i<draftStorage.length;i++) {
      const key = draftStorage.key(i);
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (!id.includes(".") && draftStorage.getItem(key)?.trim()) textDrafts.add(id);
    }
  }
  function updateDraft(set,key,present) {
    if (!key?.startsWith(workspaceKey+".")) return;
    const id = key.slice(workspaceKey.length+1);
    if (set.has(id) === present) return;
    if (present) set.add(id);
    else set.delete(id);
    if (!filter.value.trim()) renderSessions();
  }
  document.addEventListener("draft-input",event=>{
    updateDraft(textDrafts,event.detail.draftKey,event.detail.hasText);
  });
  const dateFormat = new Intl.DateTimeFormat(undefined, { month:"short", day:"numeric" });
  const fileTree = by("sideTree");
  const filePreview = by("sideFilePreview");
  const fileReader = by("fileReader");
  const expandPreview = by("sideExpandFile"), backToChat = by("backToChat");
  let dockedPosition, movingPreview = false;
  const previewInk = by("sidePreviewInk");
  const syntaxText = by("sideSyntax");
  const lineNumbers = by("sideLineNumbers");
  const turnReview = by("sideTurnReview");
  const turnDiff = by("sideTurnDiff");
  const fileHistory = createFileHistory(by("sideFileBack"),by("sideFileForward"),restoreFileLocation);
  const fileTabs = createFileTabs(by,draftStorage,location=>{
    changedFiles.cancelOpen();
    changedFiles.all();
    void preview(location.path,{saved:location,fromTab:true});
  });
  let selectedRepository="", selectedRepositoryLabel="", previewRoots=new Set();
  const changedFiles = createChangedFiles(by,request=>api.files(request),closePreview,showRecordedFile,
    ()=>isPaneVisible("files"));
  let recordedFile, previewAtLine;
  let shownLocation, selectionCleared = false;
  let filePage, largeFile = false, pagePositions = new Map();
  const pageControls = by("sideFilePages");
  function alignPreviewInk() {
    lineNumbers.scrollTop = filePreview.scrollTop;
    previewInk.style.setProperty("--scroll-y", filePreview.scrollTop + "px");
    syntaxText.style.transform = "translate(" + -filePreview.scrollLeft + "px," + -filePreview.scrollTop + "px)";
  }
  filePreview.addEventListener("scroll", () => { alignPreviewInk(); rememberFileLocation(); });
  window.addEventListener("pagehide",()=>{ rememberFileLocation(); fileTabs.flush(); });
  const addSelection = by("sideAddSelection");
  const askSelection = by("sideAskSelection");
  const selectionStatus = by("sideSelectionStatus");
  let pickerOrigin;
  const rangeForm = by("sideRangeForm"), rangeStart=by("sideRangeStart"), rangeEnd=by("sideRangeEnd");
  let previewLines;
  let previewId, conversationKey, addingSelection = false, highlighted = false;
  const address = by("sideAddress");
  function showProjects() {
    view = "projects";
    expanded = true;
    clearSearchHit();
    updateLayout();
  }
  const setProjectsVisible = createProjectsPane(by,api,showProjects,() => {
    if (narrow.matches) collapse();
    by("prompt").focus();
  },sidebarRenameButton);
  const hierarchy = createConversationHierarchy(by,api,sidebarRenameButton,() => {
    if (!filter.value.trim()) renderSessions();
  },() => {
    if (narrow.matches) collapse();
  });
  let attentionTicket = 0;
  function showPendingCount(count) {
    const badge = by("attentionPending");
    badge.hidden = !count;
    badge.textContent = count > 99 ? "99+" : count ? String(count) : "";
    const label = count ? "Attention inbox · " + count + (count === 1 ? " conversation needs" : " conversations need") + " your input" : "Attention inbox";
    by("sideAttention").setAttribute("aria-label",label);
    by("sideAttention").title = label;
    viewPicker.querySelector('[value="attention"]').textContent = count ? "Attention inbox (" + count + ")" : "Attention inbox";
  }
  async function refreshAttention() {
    const ticket = ++attentionTicket;
    const list = by("attentionList"), status = by("attentionStatus");
    try {
      if (!expanded || view !== "attention") {
        const count = await api.attention({action:"pending"});
        if (ticket === attentionTicket) showPendingCount(count);
        return;
      }
      const rows = await api.attention({action:"list"});
      if (ticket !== attentionTicket) return;
      showPendingCount(rows.filter(row => ["Approval needed","Answer needed"].includes(row.status)).length);
      if (view !== "attention" || !expanded) return;
      const fragment = document.createDocumentFragment();
      const folders = [...new Set(rows.map(row => row.folder))];
      const basename = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
      for (const [index,row] of rows.entries()) {
        const item = document.createElement("li"), heading = document.createElement("strong");
        heading.textContent = row.status;
        const act = async action => {
          try { await api.attention({action,sessionId:row.sessionId,windowId:row.windowId,
            folder:row.folder,treeId:row.treeId,updatedAt:row.updatedAt}); await refreshAttention(); }
          catch (error) { status.textContent = error.message; }
        };
        const open = button(row.title || "Untitled conversation",() => void act("open"));
        open.title = row.folder;
        const location = document.createElement("small");
        const name = basename(row.folder);
        const folder = folders.some(path => path !== row.folder && basename(path) === name) ? row.folder : name;
        location.textContent = row.treeLabel ? folder + " · " + row.treeLabel : folder;
        location.id = "attentionLocation" + index;
        location.title = row.folder;
        open.setAttribute("aria-describedby",location.id);
        item.append(heading,open,location);
        if (!row.windowId) item.append(button("Mark reviewed",() => void act("reviewed")));
        fragment.append(item);
      }
      list.replaceChildren(fragment);
      status.textContent = rows.length ? "" : "No conversations need attention.";
    } catch (error) { if (ticket === attentionTicket) status.textContent = error.message; }
  }
  let watchRequest = 0;
  async function displayWatches() {
    const ticket = ++watchRequest;
    const rows = await api.prWatches({action:"list"});
    if (ticket !== watchRequest) return;
    const list = by("prWatchList");
    const opened = new Set([...list.querySelectorAll("details[open]")].map(el=>el.dataset.url));
    const text = (tag,value) => {
      const node = document.createElement(tag);
      node.textContent = value;
      return node;
    };
    list.replaceChildren(...rows.map(pin=>{
      const item = document.createElement("li"), snap = pin.snapshot;
      const name = pin.url.slice("https://github.com/".length).replace("/pull/","#");
      const open = checkId => watchAction("open",{url:pin.url,checkId});
      item.append(button(name,()=>open()),text("span",snap?.title || ""));
      if (snap) {
        item.append(text("small",snap.state+" · "+snap.mergeable.toLowerCase()+" · "+snap.head));
        item.append(text("small","Last checked "+new Date(pin.checkedAt).toLocaleString()));
        const details = document.createElement("details");
        details.dataset.url = pin.url;
        details.open = opened.has(pin.url);
        details.append(text("summary",snap.checks.length+" reported checks"));
        for (const check of snap.checks) {
          const label = check.name+" · "+check.state;
          details.append(check.url ? button(label,()=>open(check.id)) : text("span",label));
        }
        item.append(details);
      }
      if (pin.error) item.append(text("small",(snap ? "Showing last known results. " : "")+pin.error));
      else if (!snap) item.append(text("small","Checking…"));
      item.append(button("Unpin",()=>watchAction("remove",{url:pin.url})));
      return item;
    }));
  }
  async function watchAction(action,args={}) {
    const status = by("prWatchStatus");
    try {
      status.textContent = action === "refresh" ? "Refreshing…" : "";
      await api.prWatches({action,...args});
      if (action === "pin" && by("prWatchUrl").value === args.url) by("prWatchUrl").value = "";
      if (action !== "open") await displayWatches();
      status.textContent = "";
    } catch (error) { status.textContent = error.message; }
  }
  by("prWatchForm").onsubmit = event => {
    event.preventDefault();
    void watchAction("pin",{url:by("prWatchUrl").value});
  };
  by("attentionRefresh").onclick = () => { void refreshAttention(); void watchAction("refresh"); };
  api.onMessage(message => {
    if (message.type === "pullWatchlistChanged" && expanded && view === "attention") void displayWatches();
    if (message.type === "attentionChanged" || message.type === "location" || message.type === "ready") void refreshAttention();
    if (message.type === "desktopSetup") {
      hierarchy.setSetup(message);
      const project = message.projects?.find(item => item.id === message.projectId);
      chatScope.querySelector('[value="project"]').disabled = !project;
      if (!project && chatScope.value === "project") chatScope.value = "all";
      by("attentionScope").textContent = project?.name || message.activePath || message.workspace || "";
    }
    if (["desktopSetup","attentionChanged","projectHistoryChanged","sidebarSessions","sidebarHistoryChanged","ready"].includes(message.type))
      void hierarchy.refresh();
    if (message.type === "showAttentionConversation") {
      views.conversations[0].click();
      if (narrow.matches) collapse();
      by("prompt").focus();
    }
  });
  window.addEventListener("focus",() => void hierarchy.refresh());
  function showWorkspaceFiles() {
    if (projectTool === "files") return;
    expanded = true;
    views.files[0].click();
  }
  function returnToChat() {
    if (projectTool === "files") closeProjectTool();
    else collapse();
  }
  function openWorkspaceFile(path,line,column,options) {
    showWorkspaceFiles();
    void preview(path,{line,column,...options,focus:true});
  }
  function searchScope(repository) {
    return repository === "*" ? {allRepositories:true,sessionId:fileSessionId} :
      {repository,qualifyRepository:by("fileTextRepository").options.length>1,sessionId:fileSessionId};
  }
  let searchFolderKey;
  function setSearchRepositories(folders = []) {
    const key = JSON.stringify(folders);
    if (key === searchFolderKey) return;
    searchFolderKey = key;
    for (const id of ["quickOpenRepository","fileTextRepository"]) {
      const picker = by(id);
      const selected = picker.value;
      picker.parentElement.hidden = folders.length < 2;
      picker.replaceChildren();
      if (folders.length > 1) {
        const primary=new Option(folders[0].repositoryLabel+" (primary)","");
        primary.dataset.repositoryLabel=folders[0].repositoryLabel;
        picker.add(primary);
        picker.add(new Option("All chat folders","*"));
        for (const entry of folders.slice(1)) picker.add(new Option(entry.repositoryLabel,entry.repository));
        if ([...picker.options].some(option => option.value === selected)) picker.value = selected;
      }
    }
    textSearch.changeWorkspace(!!workspaceKey);
    return true;
  }
  const quickOpen = createQuickOpen(by,
    (query,repo) => api.files({action:"find",query,workspaceKey,...searchScope(repo)}),
    (path,line,column,saved,repository,repositoryLabel) => openWorkspaceFile(path,line,column,{
      saved:saved && {...saved,changed:false},repository,repositoryLabel}),
    fileHistory.recent);
  by("chat").addEventListener("open-workspace-file", event => {
    if (workspaceKey) openWorkspaceFile(event.detail.path,event.detail.line);
  });
  const textSearch = createFileTextSearch(by,
    (query,selectedPath,scope,repo) => api.files({action:"findText",query,workspaceKey,selectedPath,...scope,...searchScope(repo)}),
    (match,query) => preview(match.path,{line:match.line,column:match.column,repository:match.repository,
      repositoryLabel:match.repositoryLabel,match:{...match,query},focus:true}),
    () => previewId && {path:selectedFile,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel,largeFile});
  document.addEventListener("open-source-location",event => {
    const ref = event.detail;
    if (ref.workspaceKey !== workspaceKey) return;
    openWorkspaceFile(ref.path,ref.line,ref.column);
  });
  function button(text, onClick) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.addEventListener("click", onClick);
    return element;
  }
  function label(element, text) {
    element.setAttribute("aria-label", text);
    element.title = text;
  }
  function errorText(error) {
    return error?.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") || "The request could not be completed.";
  }
  function isPaneVisible(name) {
    return projectTool === name || (expanded && view === name);
  }
  function setProjectTool(name) {
    // Files and Browser share their live controls with the workspace sidebar.
    if (projectTool && projectTool !== "diffs") {
      by("workspaceSidebar").moveBefore(panes[projectTool], by("sideSettingsSlot"));
    }
    projectTool = name;
    drawer.hidden = !name;
    panes.diffs.hidden = name !== "diffs";
    if (name) {
      if (view === "files" || view === "browser") view = "conversations";
      if (narrow.matches) expanded = false;
      if (name !== "diffs") drawer.moveBefore(panes[name], null);
      drawer.setAttribute("aria-labelledby", panes[name].getAttribute("aria-labelledby"));
    }
    for (const [tool, button] of Object.entries(railButtons)) {
      button.setAttribute("aria-expanded", String(tool === name));
    }
  }
  function closeProjectTool(restoreFocus = false) {
    const trigger = railButtons[projectTool];
    setProjectTool(undefined);
    updateLayout();
    if (restoreFocus) trigger?.focus();
  }
  for (const [tool, button] of Object.entries(railButtons)) {
    button.onclick = () => {
      if (projectTool === tool) return closeProjectTool(true);
      setProjectTool(tool);
      if (tool === "files") changedFiles.all();
      updateLayout();
      if (tool === "browser") {
        api.browser({action:"state"});
        by("sideAddress").focus();
      } else {
        by("closeProjectTool").focus();
      }
    };
  }
  by("closeProjectTool").onclick = () => closeProjectTool(true);
  by("railTerminal").onclick = async () => {
    const target = workspaceKey;
    try { await api.openTerminal(target); }
    catch (error) {
      if (target === workspaceKey) by("status").textContent = errorText(error);
    }
  };
  function updateLayout() {
    if (projectTool && expanded && narrow.matches) setProjectTool(undefined);
    if (!isPaneVisible("files") && !fileReader.hidden) setReader(false);
    const paneHeading = views[view][1].querySelector(".side-heading");
    if (viewPicker.parentElement !== paneHeading) {
      const wasFocused = viewPicker === document.activeElement;
      paneHeading.prepend(viewPicker);
      views[view][1].hidden = false;
      if (wasFocused) viewPicker.focus({preventScroll:true});
    }
    viewPicker.value = view;
    document.body.dataset.sideView = view;
    document.body.classList.toggle("side-collapsed", !expanded);
    toggle.setAttribute("aria-expanded", String(expanded));
    label(toggle, expanded ? "Hide sidebar" : "Show sidebar");
    by("sideScrim").hidden = !expanded || !narrow.matches;
    header.inert = expanded && narrow.matches;
    document.querySelector("main").inert = !fileReader.hidden || header.inert || (!!projectTool && narrow.matches);
    drawer.inert = !fileReader.hidden && narrow.matches;
    by("workspaceSidebar").inert = !fileReader.hidden && narrow.matches;
    by("projectToolRail").inert = header.inert || (!fileReader.hidden && narrow.matches);
    for (const [name, [tab, pane]] of Object.entries(views)) {
      pane.hidden = name !== view && name !== projectTool;
      if (name === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    if (isPaneVisible("files") && !treeRequested && workspaceKey) reloadTree();
    if (!isPaneVisible("files")) {
      pickerOrigin=undefined;
      clearHighlight();
    }
    selectResizablePane(expanded && !narrow.matches ? view : null, views[view][0]);
    projectDiffs.setVisible(projectTool === "diffs");
    setProjectsVisible(expanded && view === "projects");
    hierarchy.setVisible(expanded && view === "conversations");
    if (view === "attention") {
      void refreshAttention();
      if (expanded) void displayWatches();
    }
    updateBrowserBounds();
  }
  function collapse() {
    expanded = false;
    updateLayout();
    toggle.focus();
  }
  toggle.onclick = () => {
    if (expanded) return collapse();
    expanded = true;
    updateLayout();
    (viewPicker.offsetWidth ? viewPicker : views[view][0]).focus();
  };
  by("sideScrim").onclick = by("sideClose").onclick = collapse;
  narrow.addEventListener("change", () => {
    expanded = !narrow.matches || (!fileReader.hidden && !projectTool);
    updateLayout();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], :popover-open")) return;
    if (!fileReader.hidden) {
      event.preventDefault();
      setReader(false,true);
    } else if (projectTool) {
      event.preventDefault();
      closeProjectTool(true);
    } else if (narrow.matches && expanded) collapse();
  });
  for (const [name, [tab]] of Object.entries(views)) {
    tab.onclick = () => {
      if (projectTool && (name === "files" || name === "browser")) setProjectTool(undefined);
      view = name;
      if (view !== "conversations") clearSearchHit();
      updateLayout();
      if (view === "browser") api.browser({ action:"state" });
    };
  }

  let searchTicket = 0, searchTimer, pendingSearch, searchResult, searchNotice = "";
  let openFirst, selectedMatch;
  const searchResults = by("sideSessionList");
  const rowMenu = by("sideRowMenu");
  const renameDialog = by("sideNameDialog");
  const nameInput = by("sideNameInput");
  let menuFor, renaming;

  function actionsButton(session) {
    const {sessionId} = session, scope = workspaceKey;
    const trigger = button("⋯",() => {
      if (scope !== workspaceKey) return;
      const current = sessionItems.find(item => item.sessionId === sessionId);
      if (!current) return;
      if (rowMenu.matches(":popover-open") && menuFor === sessionId) {
        rowMenu.hidePopover();
        return;
      }
      if (rowMenu.matches(":popover-open")) rowMenu.hidePopover();
      menuFor = sessionId;
      trigger.setAttribute("aria-expanded","true");
      by("sidePinAction").textContent = current.pinned ? "Unpin" : "Pin";
      by("sideOrganizeStatus").textContent = "";
      rowMenu.showPopover({source:trigger});
      by("sideNameAction").focus();
    });
    label(trigger,"Actions for "+(session.title || "Untitled conversation"));
    trigger.className = "side-row-actions";
    trigger.dataset.actionsFor = session.sessionId;
    trigger.setAttribute("aria-haspopup","menu");
    trigger.setAttribute("aria-expanded",String(menuFor === session.sessionId && rowMenu.matches(":popover-open")));
    trigger.setAttribute("aria-controls","sideRowMenu");
    return trigger;
  }
  function triggerFor(id) {
    return by("sideConversationPane").querySelector('[data-actions-for="'+CSS.escape(id)+'"]');
  }
  rowMenu.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") triggerFor(menuFor)?.setAttribute("aria-expanded","false");
  });
  rowMenu.addEventListener("keydown",event => {
    const first = by("sideNameAction"), last = by("sidePinAction");
    if (event.key === "Escape" || event.key === "Tab") {
      rowMenu.hidePopover();
      triggerFor(menuFor)?.focus();
      if (event.key === "Tab") return;
    } else if (event.key === "Home") first.focus();
    else if (event.key === "End") last.focus();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") (document.activeElement === first ? last : first).focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  function sidebarRenameButton(target,title) {
    const trigger = button("",() => {
      const container = trigger.closest("ul,.side-group-heading");
      openRename(target,title,() => trigger.isConnected ? trigger :
        container?.querySelector('button[data-rename-key="'+CSS.escape(trigger.dataset.renameKey)+'"]'));
    });
    trigger.className = "side-rename-button";
    trigger.dataset.renameKey = JSON.stringify([target.projectId,target.folder,target.treeId,target.sessionId]);
    label(trigger,"Rename "+(target.sessionId ? "conversation " : "project ")+title);
    trigger.setAttribute("aria-haspopup","dialog");
    trigger.append(by("sideRenameGlyph").content.cloneNode(true));
    return trigger;
  }
  function openRename(target,title,returnFocus) {
    const isProject = !target.sessionId;
    renaming = {target,returnFocus};
    by("sideNameHeading").textContent = isProject ? "Rename project" : "Rename conversation";
    by("sideNameLabel").textContent = isProject ? "Project name" : "Conversation title";
    nameInput.value = title || "";
    by("sideNameError").textContent = "";
    by("sideNameSave").disabled = !nameInput.value.trim();
    renameDialog.showModal();
    nameInput.focus();
    nameInput.select();
  }
  function closeRename() {
    const restore = renaming?.returnFocus;
    renaming = undefined;
    renameDialog.close();
    // The native close event arrives later, after another menu can already have focus.
    (restore?.() || (viewPicker.offsetWidth ? viewPicker : views[view][0])).focus({preventScroll:true});
  }
  by("sideNameAction").onclick = () => {
    const session = sessionItems.find(item => item.sessionId === menuFor);
    rowMenu.hidePopover();
    if (session) openRename({workspaceKey,sessionId:session.sessionId},session.title,() => triggerFor(session.sessionId));
  };
  by("sidePinAction").onclick = async () => {
    const request = {sessionId:menuFor,workspaceKey,action:by("sidePinAction").textContent === "Pin" ? "pin" : "unpin"};
    rowMenu.hidePopover();
    triggerFor(request.sessionId)?.focus();
    try { await api.organizeConversation(request); }
    catch (error) { if (workspaceKey === request.workspaceKey) by("sideOrganizeStatus").textContent = errorText(error); }
  };
  nameInput.oninput = () => { by("sideNameSave").disabled = renaming?.saving || !nameInput.value.trim(); };
  by("sideNameForm").onsubmit = async event => {
    event.preventDefault();
    const request = renaming;
    if (!request || request.saving || !nameInput.value.trim()) return;
    request.saving = true;
    by("sideNameSave").disabled = true;
    try {
      const title = nameInput.value.trim();
      if (request.target.sessionId) await api.organizeConversation({...request.target,action:"rename",title});
      else await api.renameProject(request.target.projectId,title);
      if (renaming === request && renameDialog.open) closeRename();
    } catch (error) {
      if (renaming === request) {
        request.saving = false;
        by("sideNameError").textContent = errorText(error);
        by("sideNameSave").disabled = !nameInput.value.trim();
      }
    }
  };
  by("sideNameCancel").onclick = closeRename;
  renameDialog.addEventListener("cancel",event => {
    event.preventDefault();
    closeRename();
  });
  function clearSearchHit() {
    selectedMatch = undefined;
    CSS.highlights.delete("conversation-match");
    by("chat").querySelector(".search-hit")?.classList.remove("search-hit");
  }
  function resumeSession(sessionId,hit) {
    clearSearchHit();
    if (hit) selectedMatch = {sessionId,index:hit.index,text:hit.snippet.match};
    api.postMessage({type:"resume",sessionId,focusIndex:hit?.index,focusText:hit?.snippet.match,workspaceKey});
    if (narrow.matches) collapse();
  }
  // Search indexes the original Markdown. Look for its first visible match in
  // the message body, keeping formatting, Copy controls and text selection intact.
  function renderedMatch(article, text) {
    const body = article.querySelector(".turn-body");
    const blocks = article.dataset.role === "user"
      ? article.querySelectorAll(".turn-body,.sent-attachment summary,.sent-attachment pre")
      : body.querySelectorAll("p,li,h3,h4,h5,h6,pre:not(.code-excerpt[hidden]) code");
    for (const block of blocks) {
      const start = block.textContent.indexOf(text);
      if (start < 0) continue;
      if (block.closest(".code-block > pre[hidden]"))
        block.closest(".code-block").querySelector(".code-disclosure").click();
      const walker = document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const end = start + text.length;
      let offset = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const next = offset + node.length;
        if (offset <= start && start < next) range.setStart(node,start-offset);
        if (offset < end && end <= next) {
          range.setEnd(node,end-offset);
          const receipt = block.closest(".sent-attachment");
          if (receipt && block.tagName === "PRE") {
            receipt.open = true;
            const box = range.getBoundingClientRect();
            block.scrollTop += box.top - block.getBoundingClientRect().top - (block.clientHeight-box.height)/2;
          }
          return range;
        }
        offset = next;
      }
    }
  }
  by("chat").addEventListener("focus-search-result",event => {
    const {sessionId,index,sourceTurn} = event.detail;
    if (!sourceTurn && (!selectedMatch || selectedMatch.sessionId !== sessionId || selectedMatch.index !== index)) return;
    const article = event.target;
    if (sourceTurn) {
      const label = document.createElement("span");
      label.className = "restart-point-label";
      label.textContent = "Restart point · Turn " + sourceTurn;
      article.querySelector(".restart-from-here").before(label);
    }
    article.classList.add("search-hit");
    article.tabIndex = -1;
    article.focus({preventScroll:true});
    article.scrollIntoView({block:"center"});
    if (sourceTurn) return;
    const range = renderedMatch(article,selectedMatch.text);
    if (!range) return;
    CSS.highlights.set("conversation-match",new Highlight(range));
    const chat = by("chat"), box = range.getBoundingClientRect(), viewport = chat.getBoundingClientRect();
    chat.scrollTop += box.top - viewport.top - (chat.clientHeight-box.height)/2;
    const pre = range.startContainer.parentElement.closest("pre");
    if (pre) pre.scrollLeft += box.left - pre.getBoundingClientRect().left - (pre.clientWidth-box.width)/2;
  });
  function matchText(container,snippet) {
    const mark = document.createElement("mark");
    mark.textContent = snippet.match;
    container.append(snippet.prefix,mark,snippet.suffix);
  }
  function renderSearch(fragment,oldFocus) {
    let refocus;
    for (const group of searchResult?.groups || []) {
      const item = document.createElement("li");
      item.className = "side-match-group";
      const name = group.title || "Untitled conversation";
      item.setAttribute("aria-label",name);
      const key = JSON.stringify([group.projectId,group.folder,group.treeId,group.sessionId]);
      function open(hit) {
        if (group.currentWorkspace) return resumeSession(group.sessionId,hit);
        api.postMessage({type:group.projectId ? "openProject" : "openSidebarConversation",id:group.projectId,
          folder:group.folder,treeId:group.treeId,sessionId:group.sessionId,focusIndex:hit?.index,focusText:hit?.snippet.match});
        if (narrow.matches) collapse();
      }
      const heading = group.titleMatch ? button("",() => open()) : document.createElement("span");
      heading.className = "side-match-heading";
      heading.title = name;
      if (group.titleMatch) {
        matchText(heading,group.titleMatch);
        heading.dataset.searchKey = key;
        if (key === oldFocus) refocus = heading;
      } else heading.textContent = name;
      const groupHeader = document.createElement("div");
      groupHeader.className = "side-session-row";
      const session = group.currentWorkspace && sessionItems.find(item => item.sessionId === group.sessionId);
      groupHeader.append(heading);
      if (session) groupHeader.append(actionsButton(session));
      const location = document.createElement("small");
      location.className = "side-match-location";
      location.textContent = [group.projectName || "Without a project",group.folderLabel,group.treeLabel].filter(Boolean).join(" · ");
      location.title = group.folder;
      item.append(groupHeader,location);
      for (const hit of group.matches) {
        const row = button("",() => open(hit));
        row.className = "side-match";
        row.dataset.searchKey = key+"."+hit.index;
        if (row.dataset.searchKey === oldFocus) refocus = row;
        const role = document.createElement("span");
        role.className = "side-match-role";
        role.textContent = hit.role === "user" ? "You" : "CodeFactory";
        const snippet = document.createElement("span");
        snippet.className = "side-snippet";
        matchText(snippet,hit.snippet);
        row.append(role,snippet);
        item.append(row);
      }
      fragment.append(item);
    }
    return refocus;
  }
  function updateSearch() {
    clearTimeout(searchTimer);
    const query = filter.value.trim();
    const ticket = ++searchTicket;
    searchResult = undefined;
    searchNotice = "Searching…";
    if (!query) {
      if (pendingSearch && pendingSearch.workspaceKey === workspaceKey)
        void api.searchConversations({workspaceKey,query:""}).catch(() => {});
      renderSessions();
      return;
    }
    renderSessions();
    searchTimer = setTimeout(async () => {
      const request = {workspaceKey,query,scope:chatScope.value};
      pendingSearch = request;
      try {
        const results = await api.searchConversations(request);
        if (ticket !== searchTicket) return;
        searchResult = results;
        const count = results.groups.reduce((sum,group) => sum + Number(!!group.titleMatch) + group.matches.length,0);
        searchNotice = results.truncated ? "Showing the first 60 matches. Refine your search to see others."
          : count ? count + (count === 1 ? " match" : " matches") + " · ↑↓ to choose · Enter to open" : "No matching conversations.";
      } catch {
        if (ticket !== searchTicket) return;
        searchNotice = "Could not search saved conversations.";
      } finally {
        if (pendingSearch === request) pendingSearch = undefined;
      }
      renderSessions();
      if (openFirst && openFirst.workspaceKey === workspaceKey && openFirst.query === query && document.activeElement === filter) {
        openFirst = undefined;
        searchResults.querySelector("button[data-search-key]:enabled")?.click();
      }
    },140);
  }
  function refreshSessions(items) {
    const changed = items.length !== sessionItems.length || items.some((item,index) =>
      item.sessionId !== sessionItems[index]?.sessionId || item.updatedAt !== sessionItems[index]?.updatedAt ||
      item.title !== sessionItems[index]?.title || item.pinned !== sessionItems[index]?.pinned);
    sessionItems = items;
    showRestartLinks();
    if (changed && filter.value.trim()) updateSearch();
    else renderSessions();
  }
  by("sideConversationPane").addEventListener("pointerdown",event => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const row = event.target.closest(".side-session-list button:has(.side-title)");
    if (!row) return;
    // A refresh may move the pressed conversation away from a stationary pointer.
    // Keep that click on the original row, but honor a deliberate drag off it.
    row.setPointerCapture(event.pointerId);
    function cancelDrag(move) {
      if (move.pointerId !== event.pointerId ||
          (move.clientX === event.clientX && move.clientY === event.clientY)) return;
      if (!row.contains(document.elementFromPoint(move.clientX,move.clientY))) row.releasePointerCapture(move.pointerId);
    }
    row.addEventListener("pointermove",cancelDrag);
    row.addEventListener("lostpointercapture",()=>row.removeEventListener("pointermove",cancelDrag),{once:true});
  });
  function renderSavedSessions(list,pinnedList) {
    const existing = new Map(), recent = [], pinned = [];
    for (const parent of [list,pinnedList]) for (const item of Array.from(parent.children)) {
      const id = item.firstElementChild.dataset.sessionId;
      if (id) existing.set(id,item);
      else item.remove(); // A search result from the previous view.
    }
    for (const session of sessionItems) {
      const id = session.sessionId;
      const hasText = textDrafts.has(id), hasAttachments = attachmentDrafts.has(id);
      const draft = hasText || hasAttachments;
      const name = session.title || "Untitled conversation";
      let item = existing.get(id);
      if (!item) {
        const scope = workspaceKey;
        item = document.createElement("li");
        item.className = "side-session-row";
        const row = button("", () => {
          if (scope !== workspaceKey) return;
          resumeSession(id);
        });
        row.dataset.sessionId = id;
        const text = document.createElement("span");
        text.className = "side-title";
        row.append(text);
        item.append(row);
        item.append(actionsButton(session));
      }
      existing.delete(id);
      const row = item.firstElementChild;
      row.setAttribute("aria-label",draft ? name+" · Unsent" : name);
      if (id === (activeId || "new")) row.setAttribute("aria-current","true");
      else row.removeAttribute("aria-current");
      const text = row.querySelector(".side-title");
      if (text.textContent !== name) text.textContent = name;
      const draftHelp = hasText && hasAttachments ? "Unsent text and attachments. Open to continue your message."
        : hasText ? "Unsent text. Open to continue writing." : hasAttachments ? "Unsent attachments. Open to review them." : "";
      const oldMarker = row.querySelector(".side-draft-marker");
      if (draft && !oldMarker) {
        const marker = document.createElement("span");
        marker.className = "side-draft-marker";
        marker.textContent = "Unsent";
        text.after(marker);
      } else if (!draft) oldMarker?.remove();
      const date = new Date(session.updatedAt);
      const oldTime = row.querySelector("time");
      let updated = "";
      if (Number.isFinite(date.getTime())) {
        const time = oldTime || document.createElement("time");
        if (time.dateTime !== date.toISOString()) {
          time.dateTime = date.toISOString();
          time.textContent = dateFormat.format(date);
          time.title = date.toLocaleString();
        }
        updated = time.title;
        if (!oldTime) row.append(time);
      } else oldTime?.remove();
      showSidebarStatus(row,hierarchy.status(id) || session,draftHelp,updated);
      label(item.lastElementChild,"Actions for "+name);
      if (id === menuFor && rowMenu.matches(":popover-open")) by("sidePinAction").textContent = session.pinned ? "Unpin" : "Pin";
      (session.pinned ? pinned : recent).push(item);
    }
    for (const item of existing.values()) item.remove();
    // Keep an unchanged button connected between pointer-down and pointer-up.
    for (const [parent,rows] of [[list,recent],[pinnedList,pinned]]) {
      for (const [index,item] of rows.entries()) {
        const next = parent.children[index] || null;
        if (item === next) continue;
        if (item.isConnected) parent.moveBefore(item,next);
        else parent.insertBefore(item,next);
      }
    }
  }
  function renderSessions() {
    const title = sessionItems.find(item => item.sessionId === activeId)?.title;
    heading.textContent = title || (activeId ? "Conversation" : "New conversation");
    heading.title = activeId ? "Rename conversation: " + heading.textContent : heading.textContent;
    const list = by("sideSessionList"), pinnedList = by("sidePinnedList");
    const oldAction = document.activeElement?.dataset.actionsFor;
    const query = filter.value.trim();
    let refocus;
    if (query) {
      const fragment = document.createDocumentFragment();
      refocus = renderSearch(fragment,document.activeElement?.dataset.searchKey);
      list.replaceChildren(fragment);
      pinnedList.replaceChildren();
    } else renderSavedSessions(list,pinnedList);
    const hasPins = !!pinnedList.childElementCount;
    pinnedList.hidden = !hasPins;
    by("sidePinnedHeading").hidden = !hasPins;
    by("sideHistoryHeading").textContent = query ? "Search results" : "Chats";
    list.setAttribute("aria-label",query ? "Matching conversations" : "Saved conversations");
    hierarchy.render(!!query,locked,list.childElementCount + pinnedList.childElementCount);
    if (rowMenu.matches(":popover-open") && !triggerFor(menuFor)) rowMenu.hidePopover();
    const notice = query ? searchNotice : "";
    by("sideSessionEmpty").hidden = !notice;
    by("sideSessionEmpty").textContent = notice;
    (oldAction ? triggerFor(oldAction) : refocus)?.focus({ preventScroll:true });
  }
  filter.oninput = () => { openFirst = undefined; clearSearchHit(); updateSearch(); };
  chatScope.onchange = filter.oninput;
  function closeFilter() {
    openFirst = undefined;
    clearSearchHit();
    search.hidden = true;
    filterToggle.setAttribute("aria-expanded", "false");
    filter.value = "";
    updateSearch();
  }
  function openFilter() {
    view = "conversations";
    expanded = true;
    updateLayout();
    search.hidden = false;
    filterToggle.setAttribute("aria-expanded", "true");
    filter.focus();
    filter.select();
  }
  filterToggle.onclick = () => search.hidden ? openFilter() : closeFilter();
  filterToggle.addEventListener("open-conversation-search",openFilter);
  document.addEventListener("keydown",event => {
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== "f" ||
        event.isComposing || document.querySelector("dialog[open], :popover-open")) return;
    event.preventDefault();
    openFilter();
  });
  filter.addEventListener("blur",() => { openFirst = undefined; });
  by("sideConversationPane").addEventListener("keydown",event => {
    if (search.hidden || event.isComposing) return;
    if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
        (event.target === filter || event.target.matches("button[data-search-key]"))) {
      const items = [...searchResults.querySelectorAll("button[data-search-key]:enabled")];
      if (event.key === "Enter" && event.target === filter) {
        event.preventDefault();
        if (items.length) items[0].click();
        else if (filter.value.trim() && !searchResult) openFirst = {workspaceKey,query:filter.value.trim()};
        return;
      }
      if (items.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const cycle = [filter,...items];
        const step = event.key === "ArrowDown" ? 1 : -1;
        cycle[(cycle.indexOf(event.target) + step + cycle.length) % cycle.length].focus();
        return;
      }
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeFilter();
    filterToggle.focus();
  });
  by("new").addEventListener("click", () => {
    closeFilter();
    if (narrow.matches) collapse();
    by("prompt").focus();
  });

  function markSelected() {
    for (const row of fileTree.querySelectorAll("button[data-path]")) {
      if (!selectedRepository && row.dataset.path === selectedFile) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
  }
  function updateSelection() {
    const start=filePreview.selectionStart, end=filePreview.selectionEnd;
    let message=previewId ? "Highlight text to attach · 0 of 256 lines" : "";
    let valid=false, selectedRows=0;
    if (previewId && highlighted && start < end && previewLines) {
      const {first,offsets}=previewLines;
      const firstIndex=offsets.findLastIndex(offset=>offset<=start), lastIndex=offsets.findLastIndex(offset=>offset<end);
      const count=lastIndex-firstIndex+1;
      selectedRows=count;
      previewInk.style.setProperty("--selection-row",firstIndex);
      message="Lines "+(first+firstIndex)+"–"+(first+lastIndex)+" · "+count+" of 256 lines";
      valid=count<=256;
      if (!valid) message+=" · Shorten the selection.";
      else {
        const source=filePreview.textContent;
        const excerpt=source.slice(sourceOffset(source,start),sourceOffset(source,end));
        if (!excerpt.isWellFormed() || new TextEncoder().encode(excerpt).length>64*1024) {
          valid=false;
          message+=" · Select complete characters within 64 KiB.";
        }
      }
    }
    previewInk.style.setProperty("--selection-lines",selectedRows);
    by("sidePreviewPane").toggleAttribute("data-selection",selectedRows>0);
    by("sideSelectionCount").textContent=message;
    addSelection.disabled = !isPaneVisible("files") || !previewId || !conversationKey ||
      locked || addingSelection || !valid;
    addSelection.dataset.unavailableReason = addingSelection ? "Attaching the selection…" :
      selectedRows && !valid ? message : "Select lines in a file first.";
    askSelection.disabled = addSelection.disabled;
  }
  function validateRange() {
    const start=rangeStart.valueAsNumber, end=rangeEnd.valueAsNumber;
    let error="";
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<1 || end<start)
      error="Enter a first and last line in ascending order, starting at 1.";
    else if (end-start+1>256) error="Choose at most 256 lines.";
    else if (previewLines?.eof && end>previewLines.last)
      error=previewLines.last ? "This file ends at line "+previewLines.last+"." : "This file is empty.";
    rangeForm.querySelector("button").disabled=!!error || !previewId;
    by("sideRangeHelp").textContent=rangeStart.value || rangeEnd.value ? error : "";
    return !error && !!previewId;
  }
  function highlightLines(start,end) {
    if (!previewLines || start<previewLines.first || end>previewLines.last) return false;
    const {first,offsets}=previewLines;
    filePreview.focus();
    filePreview.setSelectionRange(offsets[start-first],offsets[end-first+1] ?? filePreview.value.length);
    filePreview.scrollTop=Math.max(0,(start-first-1)*parseFloat(getComputedStyle(filePreview).lineHeight));
    selectionChanged();
    return true;
  }
  rangeForm.oninput=()=>{ clearHighlight(); validateRange(); };
  rangeForm.onsubmit=event=>{
    event.preventDefault();
    if (!validateRange()) return;
    const start=rangeStart.valueAsNumber, end=rangeEnd.valueAsNumber;
    if (!highlightLines(start,end)) void preview(selectedFile,{page:{startLine:start,endLine:end},highlightRange:true,
      repository:selectedRepository,repositoryLabel:selectedRepositoryLabel});
  };
  let pickerPosition;
  const inFilePicker = element => element?.closest?.("#quickOpenDialog, #commandPalette, #toolsToggle, #openCommandPalette");
  filePreview.addEventListener("blur",event=>{
    if (previewId && inFilePicker(event.relatedTarget)) {
      pickerPosition = {start:filePreview.selectionStart,end:filePreview.selectionEnd,direction:filePreview.selectionDirection,
        top:filePreview.scrollTop,left:filePreview.scrollLeft};
    }
  });
  filePreview.addEventListener("focus",()=>{
    if (!pickerPosition) return;
    // Chromium can reset the native range while returning focus from a dialog.
    // Restore it before navigation records this visit in file history.
    const {start,end,direction,top,left} = pickerPosition;
    pickerPosition = undefined;
    filePreview.setSelectionRange(start,end,direction);
    filePreview.scrollTo(left,top);
  });
  function clearHighlight() {
    if (movingPreview) return;
    pickerPosition = undefined;
    rememberFileLocation();
    selectionCleared = true;
    highlighted = false;
    if (filePreview.selectionStart !== filePreview.selectionEnd) {
      const top = filePreview.scrollTop, left = filePreview.scrollLeft;
      filePreview.setSelectionRange(0,0);
      filePreview.scrollTop = top;
      filePreview.scrollLeft = left;
    }
    selectionStatus.textContent = "";
    updateSelection();
  }
  for (const event of ["pointerdown","focusin"]) {
    document.addEventListener(event, e => {
      if (e.target === filePreview) selectionCleared = false;
      else if (e.target !== addSelection && e.target !== askSelection && !by("sidePinFile").contains(e.target) &&
          !expandPreview.contains(e.target) && !backToChat.contains(e.target) &&
          !inFilePicker(e.target) && !by("sideFindFile").contains(e.target) &&
          !by("sideFileTabs").contains(e.target) && !pageControls.contains(e.target) &&
          !by("matchNavigation").contains(e.target)) clearHighlight();
    });
  }
  function selectionChanged() {
    // Chromium can restore its cached range after the control loses focus.
    // Only a selection made in the preview can enable a new attachment.
    if (document.activeElement === filePreview) highlighted = filePreview.selectionStart !== filePreview.selectionEnd;
    rememberFileLocation();
    updateSelection();
  }
  filePreview.addEventListener("selectionchange",selectionChanged);
  filePreview.addEventListener("select",selectionChanged);
  // Text controls expose UTF-16 offsets with CRLF normalized to one newline.
  // The host slices the original preview, which retains the file's line endings.
  function sourceOffset(source,offset) {
    let index = 0;
    for (let i=0; i<offset; i++) {
      if (source[index] === "\r" && source[index+1] === "\n") index++;
      index++;
    }
    return index;
  }
  async function attachHighlight(ask) {
    updateSelection();
    if (addSelection.disabled) return;
    const source = filePreview.textContent;
    const request = {workspaceKey,previewId,conversationKey,
      start:sourceOffset(source,filePreview.selectionStart),end:sourceOffset(source,filePreview.selectionEnd)};
    addingSelection = true;
    updateSelection();
    try {
      await api.addFileSelection(request);
      if (request.conversationKey === conversationKey && request.previewId === previewId) {
        clearHighlight();
        if (ask && !fileReader.hidden) setReader(false,true);
        const origin=pickerOrigin;
        if (origin) {
          pickerOrigin=undefined;
          expanded=origin.expanded;
          views[origin.view][0].click();
        } else if (ask && narrow.matches) returnToChat();
        if (ask || origin) {
          const prompt = by("prompt");
          if (ask && !prompt.value.trim()) {
            prompt.value = "What do these selected lines do?";
            prompt.dispatchEvent(new Event("input", {bubbles:true}));
            prompt.select();
          }
          prompt.focus();
        }
        selectionStatus.textContent = "Selection attached to your next message.";
      }
    } catch (error) {
      if (request.conversationKey === conversationKey && request.previewId === previewId)
        selectionStatus.textContent = errorText(error);
    } finally { addingSelection = false; updateSelection(); }
  }
  addSelection.onclick = () => attachHighlight(false);
  askSelection.onclick = () => attachHighlight(true);
  function closeTurnReview() {
    recordedFile = undefined;
    turnReview.hidden = true;
    turnDiff.replaceChildren();
    fileTree.hidden = false;
    by("sideOpenCurrent").disabled = false;
    by("sideTurnStatus").textContent = "";
  }
  function rememberFileLocation() {
    if (!shownLocation) return;
    const pane = shownLocation.file ? turnDiff : filePreview;
    if (!pane.getClientRects().length) return;
    shownLocation.top = pane.scrollTop;
    shownLocation.left = pane.scrollLeft;
    if (!shownLocation.file && !selectionCleared) {
      shownLocation.start = pane.selectionStart;
      shownLocation.end = pane.selectionEnd;
      shownLocation.direction = pane.selectionDirection;
    }
    if (!shownLocation.file) fileTabs.savePosition();
  }
  function setPreviewRepositories(values) {
    previewRoots=new Set(values);
    if (selectedRepository && !previewRoots.has(selectedRepository)) closePreview();
    fileHistory.repositories(previewRoots);
    fileTabs.roots(previewRoots);
  }
  function restoreFileLocation(saved) {
    changedFiles.cancelOpen();
    changedFiles.filter(saved.changed);
    if (saved.file) showRecordedFile(saved.file,saved.turn,saved);
    else void preview(saved.path,{saved,fromHistory:true});
  }
  function showRecordedFile(file,turn,saved) {
    closePreview();
    recordedFile = file;
    changedFiles.selectTurn(file.path,turn);
    by("sideTurnLabel").textContent = turn ? "At turn " + turn : "At this turn";
    by("sideTurnPath").textContent = recordedFile.path;
    turnDiff.replaceChildren(...recordedFile.diffs.map(recordedDiffBlock));
    turnReview.hidden = false;
    fileTree.hidden = true;
    turnDiff.focus();
    // Recorded hunks start with nearby context. Bring the first edit into view.
    turnDiff.scrollTop = 0;
    turnDiff.scrollLeft = 0;
    const changed = turnDiff.querySelector(".work-remove,.work-add");
    if (changed && changed.getBoundingClientRect().bottom > turnDiff.getBoundingClientRect().bottom)
      changed.scrollIntoView({block:"nearest"});
    if (saved) {
      turnDiff.scrollTop = saved.top;
      turnDiff.scrollLeft = saved.left;
    }
    shownLocation = saved || {file,path:file.path,turn,session:activeId,changed:changedFiles.active()};
    rememberFileLocation();
    fileHistory.visit(shownLocation);
  }
  by("chat").addEventListener("open-turn-file", event => {
    showWorkspaceFiles();
    changedFiles.all();
    showRecordedFile(event.detail);
  });
  by("sideCloseTurn").onclick = () => {
    closePreview();
    (by("sideChangedList").querySelector('[aria-current="true"]') || by("sideFilesRefresh")).focus();
  };
  by("sideOpenCurrent").onclick = () => preview(recordedFile.path,{diff:recordedFile.diffs[0]});
  function setPreviewText(text, path = "") {
    filePreview.textContent = text;
    // The overlay follows the textarea's normalized line endings and scroll position.
    // Selection offsets and attachments continue to use the original source above.
    const language = /\.([\w+]+)$/.exec(path)?.[1] || "";
    const painted = desktopSyntax.paint(syntaxText, filePreview.value, language);
    if (!painted) syntaxText.replaceChildren();
    filePreview.classList.toggle("syntax-visible", painted);
    alignPreviewInk();
  }
  function setReader(open, focus = false) {
    if (open === !fileReader.hidden) return;
    movingPreview = true;
    let top = filePreview.scrollTop, left = filePreview.scrollLeft;
    // A wider or taller viewport can clamp the scroll offset without any user scrolling.
    // Restore that axis on return, unless the user moved it or opened another file/page.
    if (open) dockedPosition = {id:previewId, top, left};
    else if (dockedPosition?.id === previewId) {
      if (top === dockedPosition.expandedTop) top = dockedPosition.top;
      if (left === dockedPosition.expandedLeft) left = dockedPosition.left;
    }
    const destination = open ? fileReader : views.files[1];
    if (open) fileReader.hidden = false;
    destination.moveBefore(by("sidePreviewHeader"),null);
    destination.moveBefore(by("sidePreviewPane"),null);
    fileReader.hidden = !open;
    header.hidden = open;
    by("readerIdentity").hidden = !open;
    backToChat.hidden = !open;
    expandPreview.setAttribute("aria-expanded",String(open));
    updateLayout();
    filePreview.scrollTo(left,top);
    if (open) {
      dockedPosition.expandedTop = filePreview.scrollTop;
      dockedPosition.expandedLeft = filePreview.scrollLeft;
    }
    alignPreviewInk();
    if (focus) {
      if (open) filePreview.focus({preventScroll:true});
      else if (narrow.matches) { returnToChat(); by("prompt").focus({preventScroll:true}); }
      else expandPreview.focus({preventScroll:true});
    }
    movingPreview = false;
  }
  expandPreview.onclick = () => setReader(true,true);
  backToChat.onclick = () => setReader(false,true);
  function closePreview() {
    if (!fileReader.hidden) setReader(false);
    pickerOrigin=undefined;
    rememberFileLocation();
    shownLocation = undefined;
    fileTabs.show(undefined);
    fileHistory.hide();
    ++previewRequest;
    closeTurnReview();
    previewId = undefined;
    clearHighlight();
    selectedFile = undefined;
    selectedRepository = selectedRepositoryLabel = "";
    previewAtLine = undefined;
    filePage = undefined;
    pagePositions = new Map();
    largeFile = false;
    by("sidePreviewPane").hidden = true;
    setPreviewText("");
    lineNumbers.textContent = "";
    markSelected();
  }
  function changePage(startLine,endLine,alignEnd = false) {
    if (!filePage) return;
    if (pagePositions.size >= 24) pagePositions.delete(pagePositions.keys().next().value);
    pagePositions.set(filePage.startLine,{lastLine:filePage.endLine,start:filePreview.selectionStart,end:filePreview.selectionEnd,direction:filePreview.selectionDirection,
      top:filePreview.scrollTop,left:filePreview.scrollLeft,revision:filePage.revision});
    void preview(selectedFile,{page:{startLine,endLine,alignEnd},repository:selectedRepository,repositoryLabel:selectedRepositoryLabel});
  }
  by("sidePreviousLines").onclick = () => {
    const last = filePage.startLine-1;
    const prior = [...pagePositions].find(([,position]) => position.lastLine === last && position.revision === filePage.revision);
    changePage(prior?.[0] ?? Math.max(1,filePage.startLine-128),last,true);
  };
  by("sideNextLines").onclick = () => {
    const first = filePage.endLine+1, prior = pagePositions.get(first);
    changePage(first,prior?.revision === filePage.revision ? prior.lastLine : first+127);
  };
  async function preview(path, {diff, line, column, match, focus = false, refresh = false, page, saved,fromTab=false,highlightRange=false,
    fromHistory=false,repository=saved?.repository || "",repositoryLabel=saved?.repositoryLabel || ""} = {}) {
    if (pickerOrigin && (pickerOrigin.path!==path || pickerOrigin.repository!==repository)) pickerOrigin=undefined;
    if (repository && !previewRoots.has(repository)) return;
    if (!saved && !refresh && !page && diff===undefined && line===undefined) saved=fileTabs.pinned(path,repository);
    rememberFileLocation();
    const previous = shownLocation;
    // A tab or recent file starts a new visit. Its selections and page positions
    // can now change without overwriting an earlier stop in Back/Forward.
    if (saved && saved !== previous && !fromHistory) saved={...saved,pagePositions:new Map(saved.pagePositions)};
    shownLocation = undefined;
    const paging = !!page && !refresh && !saved;
    if (!match && !refresh && !page) textSearch.leavePreview();
    if (focus) changedFiles.all();
    if (saved) fileHistory.visit(saved);
    else if (!refresh && !paging && diff === undefined) fileHistory.hide();
    const request = ++previewRequest;
    const historical = diff !== undefined;
    const anchor = historical && recordedChangeAnchor(diff);
    const atLine = saved ? saved.atLine : refresh ? previewAtLine : line ?? anchor?.line;
    if (saved) page = saved.page;
    if (refresh && filePage) page = {startLine:filePage.startLine,endLine:filePage.endLine,refresh:true};
    if (!paging && !refresh) pagePositions = saved?.pagePositions ?? new Map();
    const previousPage = filePage;
    const previousId = previewId, wasLarge = largeFile;
    const previousLines=previewLines;
    if (selectedFile!==path || selectedRepository!==repository) {
      by("sideRange").open=false;
      rangeStart.value=rangeEnd.value="";
    }
    previewLines=undefined;
    filePage = undefined;
    largeFile = false;
    by("sideSearchCurrentFile").hidden = true;
    pageControls.hidden = true;
    previewId = undefined;
    validateRange();
    clearHighlight();
    if (historical) {
      by("sideOpenCurrent").disabled = true;
      by("sideTurnStatus").textContent = "Opening current file…";
    } else {
      closeTurnReview();
      selectedFile = path;
      selectedRepository=repository;
      selectedRepositoryLabel=repositoryLabel;
      fileTabs.show(fileTabs.pinned(path,repository) || saved || {path,repository,repositoryLabel});
      previewAtLine = atLine;
      markSelected();
      by("sidePreviewPane").hidden = false;
    }
    if (!refresh && !paging) {
      setPreviewText("");
      lineNumbers.textContent = "";
    }
    const status = by("sidePreviewStatus");
    status.textContent = "Loading file…";
    try {
      const qualifyRepository = !!repositoryLabel && by("fileTextRepository").options.length>1;
      const result = await api.files({action:"preview",path,workspaceKey,atLine,page,
        ...((repository || qualifyRepository) && {repository,qualifyRepository,sessionId:fileSessionId})});
      if (request !== previewRequest) return;
      if (refresh && result.revision !== previous?.revision) pagePositions = new Map();
      closeTurnReview();
      selectedFile = path;
      selectedRepository=repository;
      selectedRepositoryLabel=result.repositoryLabel || repositoryLabel;
      const pageMoved = (refresh || saved) && page && result.firstLine !== page.startLine;
      previewAtLine = result.firstLine ? (pageMoved ? result.firstLine : atLine ?? result.firstLine) : undefined;
      markSelected();
      by("sidePreviewPane").hidden = false;
      largeFile = result.size > 512 * 1024;
      by("sideSearchCurrentFile").hidden = false;
      if (result.truncated && result.firstLine !== undefined) {
        filePage = {startLine:result.firstLine,endLine:result.lastLine,revision:result.revision};
        by("sidePreviousLines").disabled = result.firstLine <= 1;
        by("sideNextLines").disabled = !result.hasNext;
        pageControls.hidden = false;
      }
      status.textContent = result.truncated ? (result.firstLine > 1 ? "Partial preview" : "Showing the beginning of this file.") : result.text ? "" : "Empty file.";
      const top = refresh && !pageMoved ? filePreview.scrollTop : 0, left = refresh && !pageMoved ? filePreview.scrollLeft : 0;
      setPreviewText(result.text, path);
      const lines = filePreview.value.split("\n");
      const lineCount = result.lastLine ? result.lastLine-result.firstLine+1 : lines.length;
      const firstLine = result.firstLine ?? 1;
      const offsets=[0];
      for (let i=0;i<lines.length-1;i++) offsets.push(offsets[i]+lines[i].length+1);
      const lastComplete=result.lastLine ?? (filePreview.value ? lines.length-Number(!lines.at(-1) || result.truncated) : 0);
      previewLines={first:firstLine,last:lastComplete,offsets,eof:!result.truncated || result.hasNext===false};
      lineNumbers.parentElement.style.setProperty("--gutter-width", Math.max(4, String(firstLine + lineCount - 1).length + 2) + "ch");
      lineNumbers.textContent = Array.from({length:lineCount}, (_, index) => firstLine + index).join("\n");
      filePreview.scrollTop = lineNumbers.scrollTop = top;
      filePreview.scrollLeft = left;
      previewId = result.previewId;
      validateRange();
      if (historical || focus) {
        let range;
        if (historical) {
          status.textContent = result.truncated ? "Current file · Partial preview" : "Current file";
          range = anchor && locateRecordedChange(filePreview.value,anchor,firstLine);
          if (anchor && !range) status.textContent += " · The recorded lines could not be located in this preview.";
        } else if (line !== undefined) {
          const index = line - firstLine;
          if (index >= 0 && index < lineCount && !(result.truncated && !result.firstLine && index === lineCount-1)) {
            const start = lines.slice(0,index).reduce((sum,text) => sum + text.length + 1,0);
            range = {start,end:start + lines[index].length,line:index+1};
            status.textContent = "Line " + line + (result.truncated ? " · Partial preview" : "");
            if (column !== undefined) {
              // The range reader retains a UTF-8 BOM that the search decoder omits.
              const offset = column-1 + (match && line === 1 && lines[index].startsWith("\uFEFF") ? 1 : 0);
              if (match && !lines[index].startsWith(match.text,offset-match.snippetOffset)) {
                range = undefined;
                status.textContent = "The search match changed. Search again to select its current text.";
              } else if (offset >= 0 && offset <= lines[index].length) {
                range.start = start+offset;
                range.end = range.start + (match ? match.query.length : 0);
                range.prefix = lines[index].slice(0,offset);
                status.textContent += " · Column " + column;
              } else status.textContent += " · Column " + column + " is outside this line.";
            }
          } else {
            status.textContent = "Line " + line + " is outside this " + (result.truncated ? "preview." : "file.");
          }
        }
        if (isPaneVisible("files")) filePreview.focus();
        if (range) {
          filePreview.setSelectionRange(range.start,range.end);
          highlighted = range.end > range.start;
          const height = parseFloat(getComputedStyle(filePreview).lineHeight);
          filePreview.scrollTop = Math.max(0,(range.line - 2) * height);
          if (range.prefix && filePreview.scrollWidth > filePreview.clientWidth) {
            const measure = document.createElement("span");
            measure.className = "file-column-measure";
            measure.textContent = range.prefix;
            filePreview.parentElement.append(measure);
            filePreview.scrollLeft = Math.max(0,measure.getBoundingClientRect().width - filePreview.clientWidth/2);
            measure.remove();
          }
        }
      }
      if (filePage) status.textContent += " · Lines " + filePage.startLine + "–" + filePage.endLine;
      if (result.rangeNotice) status.textContent += " " + result.rangeNotice;
      if (paging && isPaneVisible("files")) {
        const position = pagePositions.get(result.firstLine);
        filePreview.focus();
        if (position && position.revision === result.revision) {
          filePreview.setSelectionRange(position.start,position.end,position.direction);
          highlighted = position.end > position.start;
          filePreview.scrollTop = lineNumbers.scrollTop = position.top;
          filePreview.scrollLeft = position.left;
        }
      }
      if (saved) {
        if (!fromTab && isPaneVisible("files")) filePreview.focus();
        if (saved.revision === result.revision) {
          filePreview.setSelectionRange(saved.start,saved.end,saved.direction);
          highlighted = saved.end > saved.start;
          status.textContent = saved.status;
        } else {
          filePreview.setSelectionRange(0,0);
          status.textContent = "File changed since this visit." + (filePage ? " · Lines " + filePage.startLine + "–" + filePage.endLine : "");
          pagePositions.clear();
        }
        if (!pageMoved) {
          filePreview.scrollTop = lineNumbers.scrollTop = saved.top;
          filePreview.scrollLeft = saved.left;
        }
      }
      selectionCleared = false;
      shownLocation = saved || ((refresh || paging) && previous) || {path};
      Object.assign(shownLocation,{repository,repositoryLabel:selectedRepositoryLabel,atLine:previewAtLine,page:filePage,pagePositions,
        revision:result.revision,status:status.textContent,changed:changedFiles.active()});
      rememberFileLocation();
      fileHistory.visit(shownLocation);
      fileTabs.show(shownLocation);
      if (highlightRange && !highlightLines(page.startLine,page.endLine))
        by("sideRangeHelp").textContent=previewLines.eof ? "This file ends at line "+previewLines.last+"." :
          "The requested lines exceed the preview limit. Choose a smaller range.";
      alignPreviewInk();
      updateSelection();
    } catch (error) {
      if (request !== previewRequest) return;
      const message = errorText(error);
      if (historical) {
        shownLocation = previous;
        by("sideOpenCurrent").disabled = false;
        by("sideTurnStatus").textContent = message;
        if (isPaneVisible("files")) by("sideOpenCurrent").focus();
      } else if (paging && previousPage) {
        shownLocation = previous;
        filePage = previousPage;
        previewId = previousId;
        largeFile = wasLarge;
        previewLines=previousLines;
        by("sideSearchCurrentFile").hidden = !previewId;
        validateRange();
        pageControls.hidden = false;
        status.textContent = "Lines " + filePage.startLine + "–" + filePage.endLine + " · " + message;
      } else {
        if (!saved) fileHistory.hide();
        setPreviewText("");
        lineNumbers.textContent = "";
        status.textContent = message;
      }
      if (highlightRange) by("sideRangeHelp").textContent=message;
    }
  }
  by("sideCloseFile").onclick = () => {
    const selected = fileTree.querySelector('[aria-current="true"]');
    const remaining=fileTabs.close();
    closePreview();
    if (remaining) { changedFiles.all(); void preview(remaining.path,{saved:remaining}); return; }
    (selected || by("sideFilesRefresh")).focus();
  };
  function fileEntry(entry) {
    const item = document.createElement("li");
    const directory = entry.kind === "directory";
    let children;
    const row = button("", () => {
      if (!directory) return preview(entry.path);
      if (children) {
        children.remove();
        children = undefined;
        row.setAttribute("aria-expanded", "false");
      } else {
        children = document.createElement("ul");
        children.dataset.directory = entry.path;
        item.append(children);
        row.setAttribute("aria-expanded", "true");
        listDirectory(children, entry.path);
      }
    });
    row.title = entry.path;
    row.dataset.path = entry.path;
    if (directory) row.setAttribute("aria-expanded", "false");
    if (!directory && !selectedRepository && entry.path === selectedFile) row.setAttribute("aria-current", "true");
    const glyph = by(directory ? "sideDirectoryGlyph" : "sideFileGlyph").content.cloneNode(true);
    row.append(glyph, document.createTextNode(entry.name));
    item.append(row);
    return item;
  }
  async function listDirectory(list, path, cursor) {
    const generation = treeGeneration;
    const loadedPages = Number(list.dataset.pages || 0);
    list.querySelector(":scope > .side-list-status")?.remove();
    const note = document.createElement("li");
    note.className = "side-muted side-list-status";
    note.setAttribute("role", "status");
    note.textContent = "Loading…";
    list.append(note);
    try {
      // Reload the number of pages the reader had open. Reuse matching rows
      // and their child lists so expansion and scroll positions survive.
      const entries = [];
      let page, pageCount = 0, next = cursor;
      do {
        page = await api.files({ action:"list", path, workspaceKey, cursor:next });
        if (generation !== treeGeneration || !note.isConnected) return;
        entries.push(...page.entries);
        next = page.nextCursor;
        pageCount++;
      } while (!cursor && next && pageCount < loadedPages);
      list.dataset.pages = String(cursor ? loadedPages + pageCount : pageCount);
      if (cursor) {
        note.before(...entries.map(fileEntry));
      } else {
        const existing = new Map(Array.from(list.children, item => [item.firstElementChild?.dataset.path, item]));
        const items = entries.map(entry => {
          const item = existing.get(entry.path);
          const sameKind = item && item.firstElementChild.hasAttribute("aria-expanded") === (entry.kind === "directory");
          return sameKind ? item : fileEntry(entry);
        });
        const focus = list.contains(document.activeElement) ? document.activeElement : null;
        list.replaceChildren(...items, note);
        if (focus?.isConnected) focus.focus({preventScroll:true});
      }
      if (page.nextCursor) {
        note.replaceChildren(button("Load more", () => listDirectory(list, path, page.nextCursor)));
      } else if (page.truncated || list.childElementCount === 1) {
        note.textContent = page.truncated ? "Directory listing limited." : "Empty folder.";
      } else note.remove();
    } catch (error) {
      if (generation === treeGeneration && note.isConnected) note.textContent = errorText(error);
    }
  }
  async function reloadTree() {
    const generation = ++treeGeneration;
    treeRequested = true;
    if (!workspaceKey) return;
    if (selectedFile !== undefined) void preview(selectedFile,{refresh:true,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel});
    for (const list of [fileTree, ...fileTree.querySelectorAll("ul")]) {
      if (generation !== treeGeneration) return;
      if (list.isConnected) await listDirectory(list, list.dataset.directory || "");
    }
  }
  by("sideFilesRefresh").onclick = () => {
    if (changedFiles.active()) void changedFiles.refresh();
    else void reloadTree();
  };

  function updateBrowserBounds() {
    if (!isPaneVisible("browser") || document.body.classList.contains("side-resizing") ||
        document.querySelector("dialog[open], :popover-open")) {
      if (nativeBounds) api.browser({ action:"hide" });
      nativeBounds = "";
      return;
    }
    // Reconcile on the dialog transition even in a background window, where
    // Chromium can suspend animation frames while Electron keeps native views.
    const pane = by("sideBrowserPane").getBoundingClientRect();
    const rect = by("sideViewport").getBoundingClientRect();
    const x = Math.ceil(Math.max(0, pane.left, rect.left + 1));
    const y = Math.ceil(Math.max(0, pane.top, rect.top + 1));
    const width = Math.floor(Math.min(innerWidth, pane.right, rect.right - 1)) - x;
    const height = Math.floor(Math.min(innerHeight, pane.bottom, rect.bottom - 1)) - y;
    if (width <= 0 || height <= 0) {
      if (nativeBounds) api.browser({ action:"hide" });
      nativeBounds = "";
      return;
    }
    const bounds = { x, y, width, height };
    const key = JSON.stringify(bounds);
    if (key !== nativeBounds) {
      nativeBounds = key;
      api.browser({ action:"layout", bounds });
    }
  }
  const observer = new MutationObserver(updateBrowserBounds);
  document.addEventListener("toggle",event=>{
    if (event.target.matches(".workbench-menu")) updateBrowserBounds();
  },true);
  for (const dialog of document.querySelectorAll("dialog")) observer.observe(dialog, { attributes:true, attributeFilter:["open"] });
  new ResizeObserver(updateBrowserBounds).observe(by("sideViewport"));
  window.addEventListener("resize", updateBrowserBounds);
  document.addEventListener("scroll", updateBrowserBounds, true);
  by("sideAddressForm").onsubmit = event => {
    event.preventDefault();
    const url = address.value.trim();
    if (!url) return address.focus();
    navigating = true;
    api.browser({ action:"navigate", url });
  };
  by("chat").addEventListener("open-chat-link", event => {
    if (!isPaneVisible("browser")) {
      expanded = true;
      views.browser[0].click();
    }
    navigating = true;
    api.browser({action:"navigate", url:event.detail});
    address.focus();
  });
  for (const action of ["back", "forward", "reload"]) {
    by("side" + action[0].toUpperCase() + action.slice(1)).onclick = () => api.browser({ action });
  }
  function browserState(m) {
    const url = m.url || "";
    const editing = document.hasFocus() && document.activeElement === address && address.value !== currentURL;
    if (url !== currentURL && (!editing || navigating)) address.value = url;
    currentURL = url;
    if (!m.loading && (m.url || m.error)) navigating = false;
    by("sideBack").disabled = !m.canGoBack;
    by("sideForward").disabled = !m.canGoForward;
    by("sideReload").disabled = !url;
    by("annotatePreview").disabled = !m.canAnnotate;
    by("sidePageTitle").textContent = m.title || "";
    by("sidePageTitle").title = m.title || "";
    by("sideBrowserStatus").textContent = m.error || (m.loading ? "Loading page…" : m.notice || "");
    by("sideBrowserHint").hidden = !!url;
    by("sideBrowserSelectionHint").hidden = !url;
  }
  api.onMessage(m => {
    if (m.type === "showProjects") {
      showProjects();
    } else if (m.type === "openQuickFile") {
      quickOpen.open();
    } else if (m.type === "openSelectionPreview" && m.conversationKey === conversationKey) {
      const origin={view,expanded,path:m.path,repository:m.repository || ""};
      openWorkspaceFile(m.path,undefined,undefined,{repository:m.repository,
        repositoryLabel:m.repositoryLabel || by("fileTextRepository").options[0]?.dataset.repositoryLabel});
      if (selectedFile===origin.path && selectedRepository===origin.repository) pickerOrigin=origin;
    } else if (m.type === "ready") {
      loadTextDrafts();
      attachmentDrafts = new Set(m.attachmentDrafts);
      if (conversationKey !== m.conversationKey) {
        pickerOrigin=undefined;
        clearHighlight();
      }
      conversationKey = m.conversationKey;
      updateSelection();
      const sessionChanged = activeId !== m.sessionId;
      activeId = m.sessionId;
      fileHistory.scope(workspaceKey,activeId);
      if (sessionChanged || quickOpen.awaitingWorkspace) quickOpen.changeScope();
      changedFiles.setScope(workspaceKey,activeId);
      refreshSessions(m.sessions);
    } else if (m.type === "workflowState" && conversationKey && conversationKey === m.conversationKey) {
      fileSessionId = m.sessionId;
      const changedSearchScope = setSearchRepositories(m.fileRepositories);
      setPreviewRepositories(m.state.projectRoots || []);
      if (changedSearchScope) quickOpen.changeScope();
      restartOrigin = m.state.forkedFrom;
      returnToRestart = m.returnToRestart;
      showRestartLinks();
    } else if (m.type === "sidebarSessions" && m.workspaceKey === workspaceKey) {
      refreshSessions(m.sessions);
    } else if (m.type === "attached") {
      updateDraft(attachmentDrafts,m.draftKey,!!m.items?.length);
    } else if (m.type === "deletedChatDraft") {
      updateDraft(textDrafts,m.draftKey,false);
      updateDraft(attachmentDrafts,m.draftKey,false);
    } else if (m.type === "location" && (m.workspaceChanged || workspaceKey !== m.workspaceKey)) {
      workspaceKey = m.workspaceKey;
      projectDiffs.setWorkspace(m.hasWorkspace ? workspaceKey : undefined);
      for (const button of [railButtons.diffs, railButtons.files, by("railTerminal")]) button.disabled = !m.hasWorkspace;
      if (!m.hasWorkspace && (projectTool === "files" || projectTool === "diffs")) closeProjectTool();
      hierarchy.setWorkspace(workspaceKey,m.projectId);
      fileSessionId = undefined;
      setSearchRepositories();
      textDrafts.clear();
      attachmentDrafts.clear();
      textSearch.changeWorkspace(!!workspaceKey);
      by("sideFindFile").disabled = !workspaceKey;
      if (rowMenu.matches(":popover-open")) rowMenu.hidePopover();
      if (renameDialog.open) closeRename();
      by("sideOrganizeStatus").textContent = "";
      by("sideFileWorkspace").textContent = m.workspace;
      sessionItems = [];
      restartOrigin = returnToRestart = undefined;
      showRestartLinks();
      activeId = undefined;
      changedFiles.setScope(workspaceKey,undefined);
      closeFilter();
      ++treeGeneration;
      closePreview();
      fileTabs.scope(workspaceKey);
      setPreviewRepositories([]);
      fileHistory.scope(workspaceKey,undefined);
      quickOpen.changeScope();
      fileTree.replaceChildren();
      delete fileTree.dataset.pages;
      treeRequested = false;
      if (isPaneVisible("files") && workspaceKey) reloadTree();
    } else if (m.type === "resumed" || m.type === "clear") {
      pickerOrigin=undefined;
      fileSessionId = undefined;
      quickOpen.changeScope(true);
      setSearchRepositories();
      CSS.highlights.delete("conversation-match");
      if (m.type === "resumed" && Number.isSafeInteger(m.focusIndex) && m.focusText)
        selectedMatch = {sessionId:m.sessionId,index:m.focusIndex,text:m.focusText};
      if (recordedFile) closePreview();
      setPreviewRepositories([]);
      conversationKey = undefined;
      restartOrigin = returnToRestart = undefined;
      showRestartLinks();
      clearHighlight();
      activeId = m.sessionId;
      fileHistory.scope(workspaceKey,activeId);
      changedFiles.setScope(workspaceKey,undefined);
      renderSessions();
    } else if (m.type === "running" || m.type === "finished" || (m.type === "error" && !m.background)) {
      locked = m.type === "running";
      showRestartLinks();
      if (m.type === "finished" && m.work?.files.length && changedFiles.active()) void changedFiles.refresh();
      if (locked) {conversationKey = m.conversationKey;clearHighlight();}
      else updateSelection();
      renderSessions();
    } else if (m.type === "browserState") browserState(m);
  });
  updateLayout();
})();
