(() => {
  const api = window.codefactory;
  const by = id => document.getElementById(id);
  const toggle = by("sideToggle");
  const narrow = matchMedia("(max-width:760px)");
  const header = document.querySelector("header");
  const heading = by("conversationTitle");
  const selectResizablePane = createPaneResizer(updateBrowserBounds);
  header.prepend(toggle);
  // Align the sidebar divider with the bottom of both header tracks.
  const alignHeader=new ResizeObserver(()=>{
    // Use the entire grid track, independent of the width reserved for actions.
    const tabs=by("centralTabs");
    document.body.classList.toggle("room-for-file-tools",tabs.offsetWidth>=
      164+20*parseFloat(getComputedStyle(document.documentElement).fontSize));
    const height=header.getBoundingClientRect().bottom;
    if (height) by("workspaceSidebar").style.setProperty("--sidebar-header",height+"px");
  });
  alignHeader.observe(header,{box:"border-box"});
  alignHeader.observe(by("centralTabs"),{box:"border-box"});

  const views = {
    conversations: [by("sideConversations"), by("sideConversationPane")],
    files: [by("sideFiles"), by("sideFilesPane")],
    browser: [by("sideBrowser"), by("sideBrowserPane")],
  };
  const viewPicker = by("sideViewPicker");
  for (const [name, [tab]] of Object.entries(views)) {
    viewPicker.add(new Option(name==="conversations" ? "All chats" : tab.title,name));
  }
  viewPicker.onchange = () => views[viewPicker.value][0].click();
  let view = "conversations";
  const drawer = by("projectToolDrawer");
  const expandDiff = by("projectDiffExpand");
  const railButtons = {diffs:by("railDiffs"), files:by("railFiles"), browser:by("railBrowser")};
  for (const tool of ["files","browser"]) {
    const picker = by(tool + "Placement");
    const key = "desktop.toolPlacement." + tool;
    function applyPlacement(value) {
      const left = value === "left" || value === "both";
      for (const option of picker.querySelectorAll("input")) option.checked = option.value === (left ? value : "right");
      views[tool][0].hidden = !left;
      viewPicker.querySelector('[value="' + tool + '"]').hidden = !left;
      railButtons[tool].hidden = value === "left";
    }
    applyPlacement(localStorage.getItem(key));
    picker.onchange = event => {
      if (projectTool === tool) closeProjectTool();
      if (view === tool) views.conversations[0].click();
      localStorage.setItem(key,event.target.value);
      applyPlacement(event.target.value);
    };
  }
  const panes = {diffs:by("projectDiffPane"), linkedFile:by("linkedFilePane"), replyDetail:by("replyDetailPane"), files:views.files[1], browser:views.browser[1]};
  const backToDiff=by("backToDiff");
  const projectDiffs = createProjectDiffs(by, api.files, errorText,(path,line,source,endLine,column,endColumn)=>{
    closeProjectTool();
    setDocked(false);
    backToDiff.hidden=false;
    void preview(path,{line,endLine,column,endColumn,focus:true,diffSource:source,repository:treeRepository,repositoryLabel:diffPicker.selectedOptions[0]?.text});
  },change=>api.files({action:"addDiffHunk",...change,conversationKey}));
  backToDiff.onclick=()=>{
    backToDiff.hidden=true;
    setReader(false);
    setProjectTool("diffs");
    updateLayout();
  };
  let projectTool, diffOrigin;
  let priorSideView;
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
  const chatMatch = by("sideChatMatch");
  const sideCase=by("sideMatchCase"), sideWhole=by("sideWholeWord"), titleWords=by("sideMatchWords");
  const messageWords=by("sideMessageWords"), sideNumbers=by("sideExactNumbers");
  const thisChat=by("chatSearchLocal");
  function searchFlags() {
    const special=["turn","work"].includes(chatMatch.value);
    return {matchCase:sideCase.checked,wholeWord:sideWhole.checked,exactNumbers:sideNumbers.checked,titleWords:!special && titleWords.checked,messageWords:!special && messageWords.checked};
  }
  function restoreFlags(flags={}) {
    sideCase.checked=!!flags.matchCase;
    sideWhole.checked=!!flags.wholeWord;
    sideNumbers.checked=!!flags.exactNumbers;
    titleWords.checked=!!flags.titleWords;
    messageWords.checked=!!flags.messageWords;
  }
  function searchPattern(value,flags=searchFlags(),words=false) {
    const escape=text=>conversationLiteralSource(text,flags.exactNumbers || flags.sameRow && !flags.numberPrefixes);
    const terms=words && (flags.allWords || chatMatch.value==="turn" || flags.matchIn==="turn" ?
      conversationSearchTerms(value.trim()).filter(word=>word!=="OR" || !/^"[^"]+"(?: OR "[^"]+")+$/.test(value.trim())) : value.trim().split(/\s+/));
    const term=words ? "(?:"+terms.sort((a,b)=>b.length-a.length).map(escape).join("|")+")" : escape(value);
    const word="[\\p{L}\\p{M}\\p{N}_]";
    return new RegExp(flags.wholeWord ? "(?<!"+word+")"+term+"(?!"+word+")" : term,flags.matchCase ? "gu" : "giu");
  }
  const searchFilters = by("sideSearchFilters"), searchOptions = by("sideSearchOptions");
  const appliedFilters = [[chatScope,by("sideClearScope")],[chatMatch,by("sideClearMatch")]];
  const queueFilter = by("sideQueueFilter");
  let searchQueue, removedQueue;
  const search = by("sideSearch");
  const filterToggle = by("sideFilterToggle");
  const draftStorage = api.secondary ? sessionStorage : localStorage;
  createDraftBrowser(by,api,draftStorage,()=>{
    if (narrow.matches) collapse();
    window.dispatchEvent(new CustomEvent("codefactory:show-conversation"));
    by("prompt").focus({preventScroll:true});
  });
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
  const fileTree = by("sideTree"), treePicker = by("sideTreeRepository"), treeNotice = by("sideTreeNotice");
  const diffPicker = by("projectDiffRepository");
  diffPicker.onchange = () => changeTreeRepository(diffPicker.value);
  const treeWorkspace = by("sideFileWorkspace");
  let treeRepository = "", primaryPath = "", revealRequest = 0;
  const directoryReads = new WeakMap();
  const filePreview = by("sideFilePreview");
  const fileReader = by("fileReader");
  const documentDisplay = by("sideDocumentDisplay");
  const fileDocument = createDocumentPreview(documentDisplay,by("sideDocumentSource"),(source,span)=>{
    if (!shownLocation) return;
    shownLocation.sourceMode=source;
    if (source && previewLines) {
      if (span?.select || !highlighted && span?.start) {
        highlightLines(span.start,span.end);
      } else if (highlighted) {
        filePreview.focus({preventScroll:true});
        scrollToSourceLine(previewLines.offsets.findLastIndex(offset=>offset<=filePreview.selectionStart));
        updateSelection();
      }
    }
    fileTabs.savePosition();
  },{
    retry:()=>preview(selectedFile,{refresh:true,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel}),
    open:path=>preview(path,{focus:true,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel}),
    quote:(start,end)=>{
      if (highlightLines(start,end)) return attachHighlight(false);
    },
    searchSource:()=>textSearch.searchCurrent()
  });
  const linkedDocument = createDocumentPreview(by("linkedFileDisplay"),by("linkedFileSource"));
  by("sideSearchCurrentFile").addEventListener("click",event=>{
    if (fileDocument.find()) event.stopImmediatePropagation();
  },true);
  const backToChat = by("backToChat");
  const focusFile = by("focusFile");
  let focusOrigin;
  const compactDrawer = matchMedia("(min-width:761px) and (max-width:1199px)");
  let browserRail=false, browserHomeRequested=false;
  function needsBrowserRail(explicit=browserHomeRequested) {
    if (projectTool!=="browser" || narrow.matches) return false;
    if (compactDrawer.matches) return true;
    // Measure the full track even while the automatic rail is showing.
    // The user's explicit collapse and saved width stay independent.
    const pane=!search.hidden ? "chatSearch" : view;
    const saved=localStorage.getItem("codefactory.paneWidth."+pane) ??
      (pane==="chatSearch" ? localStorage.getItem("codefactory.paneWidth.conversations") : null);
    const width=Number(saved) || parseFloat(getComputedStyle(by("sideDivider")).left);
    const available=innerWidth-drawer.offsetWidth-by("projectToolRail").offsetWidth-width;
    const rem=parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (available<37*rem) return true;
    if (explicit) return false;
    // Do not reopen Home at the expense of an in-progress draft. Resolve
    // the same reading width and gutters as the composer, including Expand.
    if (!by("prompt").value && !by("attachment").childElementCount && !by("pastedText").childElementCount) return false;
    const column=getComputedStyle(by("prompt").closest(".composer-dock")).getPropertyValue("--reading-width").trim();
    const readingWidth=parseFloat(column)*(column.endsWith("rem") ? rem : 1);
    return available<readingWidth+2*36; // --workbench-gutter caps at 36px on each side.
  }
  window.addEventListener("resize",()=>{
    if (projectTool==="browser" && browserRail!==needsBrowserRail() || projectTool==="replyDetail") updateLayout();
  });
  new ResizeObserver(()=>{
    if (projectTool==="replyDetail" && drawer.hasAttribute("data-reading")!==replyOverlay()) updateLayout();
  }).observe(by("workspaceSidebar"));
  const treeSplit = createFileTreeSplit(fileTree,by("fileTreeDivider"),fileReader);
  const previewInk = by("sidePreviewInk");
  const syntaxText = by("sideSyntax");
  const lineNumbers = by("sideLineNumbers");
  const readerChanges=by("readerChanges"), readerHunk=by("readerHunk"), readerOverview=by("readerOverview");
  const wrapButton = by("sideWrapLines");
  const viewToggle = by("sideViewToggle"), viewActions = by("sideViewActions");
  // Keep a single set of controls and pressed states as the reader moves
  // between the center, focus mode and the dock below the file tree.
  new ResizeObserver(([{contentRect:{width}}])=>{
    const compact=width<=920;
    if (!width || compact===viewActions.hasAttribute("popover")) return;
    const focused=document.activeElement;
    if (viewActions.matches(":popover-open")) viewActions.hidePopover();
    viewToggle.hidden=!compact;
    viewActions.popover=compact ? "auto" : null;
    // In the vertical toolbar arrows move focus. Space or Enter commits a location.
    viewActions.setAttribute("role",compact ? "toolbar" : "group");
    if (compact) viewActions.setAttribute("aria-orientation","vertical");
    else viewActions.removeAttribute("aria-orientation");
    viewActions.classList.toggle("workbench-menu",compact);
    if (compact && viewActions.contains(focused)) viewToggle.focus({preventScroll:true});
    if (!compact && focused===viewToggle) wrapButton.focus({preventScroll:true});
  }).observe(fileReader);
  const viewButtons=()=>[...viewActions.querySelectorAll("button:enabled")].filter(button=>button.getClientRects().length);
  viewActions.addEventListener("toggle",()=>{
    if (viewActions.matches(":popover-open")) viewButtons()[0]?.focus({preventScroll:true});
  });
  viewActions.addEventListener("keydown",event=>{
    if (!viewActions.matches(":popover-open") || !["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
    const buttons=viewButtons(), index=buttons.indexOf(event.target);
    const next=event.key==="Home" ? 0 : event.key==="End" ? buttons.length-1 :
      (index+(event.key==="ArrowDown" ? 1 : -1)+buttons.length)%buttons.length;
    event.preventDefault();
    buttons[next]?.focus();
  });
  viewActions.addEventListener("click",event=>{
    if (viewActions.matches(":popover-open") && event.target.closest("button")) viewActions.hidePopover();
  },true);
  const wrapPreference = docked => docked ? "codefactory.dockedWrap" : "codefactory.readerWrap";
  const turnReview = by("sideTurnReview");
  const turnDiff = by("sideTurnDiff");
  const fileHistory = createFileHistory(by("sideFileBack"),by("sideFileForward"),restoreFileLocation);
  const fileComparison=createFileComparison(by,
    (before,after,options)=>api.files({action:"compare",workspaceKey,sessionId:fileSessionId,before,after,...options}),
    ({path,repository,repositoryLabel},line,comparisonSource)=>{
      changedFiles.cancelOpen();
      void preview(path,{repository,repositoryLabel,line,focus:true,comparisonSource});
    },errorText,()=>workspaceKey,
    (query,repository)=>api.files({action:"find",query,workspaceKey,...searchScope(repository||"")}),
    (path,repository,atLine)=>api.files({action:"peek",path,workspaceKey,atLine,...searchScope(repository||"")}));
  const fileTabs = createFileTabs(by,draftStorage,location=>{
    setDocked(false);
    changedFiles.cancelOpen();
    changedFiles.all();
    void preview(location.path,{saved:location,fromTab:true});
  },fileComparison);
  let selectedRepository="", selectedRepositoryLabel="", previewRoots=new Set();
  let chatEdits = new Set(), gitEdits = new Map(), filesVisible = false, changeGeneration = 0;
  let folderEdits=new Map(), partialEdits=false;
  let gitPending = false;
  const changedFiles = createChangedFiles(by,request=>api.files(request),closePreview,showRecordedFile,
    ()=>isPaneVisible("files"), files=>{
      chatEdits = new Set(files.map(file=>file.path));
      markEditedRows();
    },updateTreeWorkspace);
  let recordedFile, previewAtLine;
  let shownLocation, selectionCleared = false;
  let filePage, largeFile = false, pagePositions = new Map();
  const pageControls = by("sideFilePages");
  function alignPreviewInk() {
    lineNumbers.scrollTop = filePreview.scrollTop;
    readerChanges.style.setProperty("--scroll-y",filePreview.scrollTop+"px");
    previewInk.style.setProperty("--scroll-y", filePreview.scrollTop + "px");
    syntaxText.style.transform = "translate(" + -filePreview.scrollLeft + "px," + -filePreview.scrollTop + "px)";
  }
  filePreview.addEventListener("scroll", () => { alignPreviewInk(); rememberFileLocation(); });
  documentDisplay.addEventListener("scroll", rememberFileLocation);
  window.addEventListener("pagehide",()=>{ rememberFileLocation(); fileTabs.flush(); });
  const addSelection = by("sideAddSelection");
  const copyReference = by("sideCopyReference");
  const attachHighlighted = by("attachHighlighted");
  const askSelection = by("sideAskSelection");
  const selectionStatus = by("sideSelectionStatus");
  let pickerOrigin;
  const rangeForm = by("sideRangeForm"), rangeStart=by("sideRangeStart"), rangeEnd=by("sideRangeEnd");
  let previewLines;
  let previewId, conversationKey, addingSelection = false, highlighted = false;
  const address = by("sideAddress");
  function showProjects() {
    if (!search.hidden) closeFilter();
    hierarchy.showAll();
    view = "conversations";
    expanded = true;
    updateLayout();
  }
  const projectPane = createProjectActions(by,api,showProjects,() => {
    if (narrow.matches) collapse();
    by("prompt").focus();
  },openRename,actionsButton,{matchText,matchCount,searchGroupKey,updateSearchNavigation,openArchive,
    current:()=>readingSearch?.projectId ? readingSearch : undefined,
    clear:()=>{ if (readingSearch?.projectId) clearSearchHit(); }});
  const hierarchy = createConversationHierarchy(by,api,projectPane,actionsButton,() => {
    if (!filter.value.trim()) renderSessions();
  },() => {
    if (narrow.matches) collapse();
  },openArchive,searchRule=>{
    openFilter();
    chatScope.value=searchRule.scope;
    chatMatch.value=searchRule.match;
    restoreFlags(searchRule.flags);
    thisChat.checked=!!searchRule.local;
    filter.value=searchRule.query;
    showSearchFilters(true);
    filter.oninput();
    filter.focus();
  },id=>textDrafts.has(id) || attachmentDrafts.has(id));
  createWorkspaceJump(by,api,({kind,row},openInTab)=>{
    if (kind==="section" || kind==="filter") {
      if (!search.hidden) closeFilter();
      if (!expanded) toggle.click();
      by("sideConversations").click();
      return kind==="filter" ? hierarchy.savedFilters.open(row.id) : hierarchy.showSection(row.name);
    }
    if (kind==="chat" && row.openTab && (openInTab || !row.currentWindow)) return api.postMessage({type:"selectConversationTab",id:row.openTab.id});
    if (kind === "archive") return openArchive({...row,matches:[]});
    window.dispatchEvent(new CustomEvent("codefactory:show-conversation"));
    if (row.windowId) return hierarchy.openActivity(row);
    if (kind === "project") {
      if (locked) return startProjectDraft({id:row.id},()=>{});
      showProjects();
      projectPane.closeDetail();
      api.postMessage({type:"openProject",id:row.id});
      by("sideGroups").querySelector('[data-project-menu="'+CSS.escape(row.id)+'"]')?.focus();
      return;
    }
    api.postMessage({type:row.projectId ? "openProject" : "openSidebarConversation",id:row.projectId,
      folder:row.folder,treeId:row.treeId,sessionId:row.sessionId,focusUnread:!!row.unread,openInTab});
    if (narrow.matches) collapse();
  },()=>hierarchy.destinations().sections,()=>hierarchy.savedFilters.values(),hierarchy.reviewBadge,query=>{
    openFilter();
    thisChat.checked=false;
    filter.value=query;
    filter.oninput();
    filter.focus();
  },hierarchy.reviewInfo);
  let watchRequest = 0;
  async function displayWatches() {
    const ticket = ++watchRequest;
    const rows = await api.prWatches({action:"list"});
    if (ticket !== watchRequest) return;
    const list = by("prWatchList");
    const offlineMessage="GitHub lookup unavailable. Check GitHub CLI sign-in and connectivity.";
    const notice=by("prWatchOffline");
    notice.hidden=!rows.some(pin=>pin.error===offlineMessage);
    notice.textContent=notice.hidden ? "" : offlineMessage;
    const opened = new Set([...list.querySelectorAll("details[open]")].map(el=>el.dataset.url));
    const text = (tag,value) => {
      const node = document.createElement(tag);
      node.textContent = value;
      return node;
    };
    list.replaceChildren(...rows.map(pin=>{
      const item = document.createElement("li"), snap = pin.snapshot;
      const name = new URL(pin.url).pathname.slice(1).replace(/\/(?:pull|pullrequest)\//i,"#");
      const open = checkId => watchAction("open",{url:pin.url,checkId});
      const title=button(snap?.title || name,()=>open());
      title.className="watch-title";
      item.append(title);
      if (snap) {
        item.append(text("small",name+" · "+snap.state.toLowerCase()));
        const counts={failed:0,pending:0,passed:0,skipped:0,neutral:0,other:0};
        for (const check of snap.checks) {
          if (["FAILURE","ERROR","TIMED_OUT","ACTION_REQUIRED","STARTUP_FAILURE","CANCELLED","STALE"].includes(check.state)) counts.failed++;
          else if (check.state==="SUCCESS") counts.passed++;
          else if (check.state==="SKIPPED") counts.skipped++;
          else if (check.state==="NEUTRAL") counts.neutral++;
          else if (["QUEUED","IN_PROGRESS","PENDING","EXPECTED","WAITING","REQUESTED"].includes(check.state)) counts.pending++;
          else counts.other++;
        }
        const details = document.createElement("details");
        details.dataset.url = pin.url;
        details.open = opened.has(pin.url);
        const totals=Object.entries(counts).filter(([,count])=>count).map(([label,count])=>count+" "+label);
        const summary=text("summary",totals.join(" · ") || "No reported checks");
        summary.className=counts.failed ? "watch-failed" : "watch-summary";
        details.append(summary);
        for (const check of snap.checks) {
          const label = check.name+" · "+check.state;
          details.append(check.url ? button(label,()=>open(check.id)) : text("span",label));
        }
        item.append(details);
        const checked=new Date(pin.checkedAt);
        const when=checked.toDateString()===new Date().toDateString() ? checked.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}) : checked.toLocaleDateString();
        const metadata=text("small",[snap.mergeable.toLowerCase(),snap.head.slice(0,7),
          (pin.error ? "Last known " : "Checked ")+when].join(" · "));
        metadata.title=snap.head+" · Last checked "+checked.toLocaleString();
        item.append(metadata);
      }
      if (pin.error && pin.error!==offlineMessage) item.append(text("small",pin.error));
      else if (!snap) item.append(text("small",pin.error ? "No saved results" : "Checking…"));
      const remove=button("Unpin",()=>watchAction("remove",{url:pin.url}));
      remove.className="watch-remove";
      item.append(remove);
      return item;
    }));
  }
  async function watchAction(action,args={}) {
    const status = by("prWatchStatus");
    try {
      status.textContent = action === "refresh" ? "Refreshing…" : "";
      await api.prWatches({action,...args});
      if (action === "pin" && by("prWatchUrl").value === args.url) {
        const wasEditing = by("prWatchForm").contains(document.activeElement);
        by("prWatchUrl").value = "";
        by("prWatchForm").hidden = true;
        by("prWatchToggle").setAttribute("aria-expanded","false");
        if (wasEditing) by("prWatchToggle").focus();
      }
      if (action !== "open") await displayWatches();
      status.textContent = "";
    } catch (error) { status.textContent = error.message; }
  }
  by("prWatchToggle").onclick = () => {
    const form = by("prWatchForm");
    form.hidden = !form.hidden;
    by("prWatchToggle").setAttribute("aria-expanded",String(!form.hidden));
    if (!form.hidden) by("prWatchUrl").focus();
  };
  by("prWatchForm").onsubmit = event => {
    event.preventDefault();
    void watchAction("pin",{url:by("prWatchUrl").value});
  };
  const watches = by("projectWatches");
  function refreshVisibleWatches() {
    if (!watches.hidden && sidebarContentVisible() && view === "conversations")
      void displayWatches().catch(error => { by("prWatchStatus").textContent = error.message; });
  }
  by("showProjectWatches").onclick = () => {
    watches.hidden=!watches.hidden;
    by("showProjectWatches").setAttribute("aria-expanded",String(!watches.hidden));
    if (!watches.hidden) {
      refreshVisibleWatches();
      by("prWatchToggle").focus();
    }
  };
  by("prWatchRefresh").onclick = () => void watchAction("refresh");
  api.onMessage(message => {
    if (message.type === "pullWatchlistChanged") refreshVisibleWatches();
    if (message.type==="terminalChanged") displayTerminal(message);
    if (message.type === "desktopSetup") {
      primaryPath = message.activePath || "";
      by("railTerminal").title=terminalHint(primaryPath);
      updateTreeWorkspace();
      hierarchy.setSetup(message);
      const project = message.projects?.find(item => item.id === message.projectId);
      chatScope.querySelector('[value="project"]').disabled = !project;
      if (!project && chatScope.value === "project") chatScope.value = "all";
    }
    if (["desktopSetup","attentionChanged","projectHistoryChanged","sidebarSessions","sidebarHistoryChanged","ready"].includes(message.type))
      void hierarchy.refresh();
    if (message.type === "sidebarHistoryChanged" && message.metadataChanged && filter.value.trim() && chatScope.value !== "folder")
      updateSearch();
    if (message.type === "showAttentionConversation") {
      views.conversations[0].click();
      if (message.reviewAdvance) {
        closeFilter();
        hierarchy.resumeReview(message.reviewAdvance);
      }
      if (narrow.matches) collapse();
      by("prompt").focus();
    }
  });
  window.addEventListener("focus",() => void hierarchy.refresh());
  setInterval(() => {
    if (document.hidden || !isPaneVisible("conversations")) return;
    for (const stamp of by("sideConversationPane").querySelectorAll(".side-chat-meta time")) {
      const time = sidebarTime(stamp.dateTime);
      const label = time === "Just now" ? "Now" : time;
      if (label && stamp.textContent !== label) {
        stamp.textContent = label;
      }
    }
  },60000);
  function showWorkspaceFiles() {
    setFileFocus(false);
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
  function openChatWorkspaceFile(path,line,column) {
    if (projectTool !== "files") setProjectTool("files");
    changedFiles.all();
    setDocked(true);
    void preview(path,{line,column,focus:true,fromChatLink:true});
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
    treePicker.replaceChildren(...folders.map(entry=>new Option(entry.repositoryLabel,entry.repository)));
    diffPicker.replaceChildren(...(folders.length ? folders.map(entry=>new Option(entry.repositoryLabel,entry.repository))
      : [new Option(treeWorkspace.dataset.primaryLabel || "Current workspace","")]));
    diffPicker.disabled = folders.length < 2;
    diffPicker.parentElement.hidden = diffPicker.disabled;
    const root = by("projectDiffRoot");
    root.hidden = !diffPicker.disabled;
    root.textContent = root.title = diffPicker.options[0].text;
    treePicker.parentElement.hidden = folders.length < 2;
    if (treeRepository && !folders.some(entry=>entry.repository === treeRepository)) changeTreeRepository("");
    diffPicker.value = treePicker.value = treeRepository;
    updateTreeWorkspace();
    textSearch.changeWorkspace(!!workspaceKey);
    return true;
  }
  async function draftExcerpts(ranges,attach,replacing,undo) {
    if (!by("promptRecall").hidden) throw Error("Return to your draft to attach files.");
    if (locked || !conversationKey) throw Error("Wait for the current turn to finish.");
    return api.files({action:"searchExcerpts",workspaceKey,conversationKey,sessionId:fileSessionId,
      qualifyRepository:by("fileTextRepository").options.length>1,ranges,attach,replacing,undo});
  }
  const quickOpen = createQuickOpen(by,
    (query,repo) => api.files({action:"find",query,workspaceKey,...searchScope(repo)}),
    (path,line,column,saved,repository,repositoryLabel,endLine,endColumn) => openWorkspaceFile(path,line,column,{
      saved:saved && {...saved,changed:false},repository,repositoryLabel,endLine,endColumn}),
    fileHistory.recent,
    (path,repository,atLine,endLine) => api.files({action:"peek",path,workspaceKey,atLine,
      page:endLine ? {startLine:atLine,endLine} : undefined,...searchScope(repository || "")}),
    async (ranges,replacing)=>{
      await draftExcerpts(ranges,true,replacing);
      if (!fileReader.hidden) setReader(false);
      if (narrow.matches) returnToChat();
      showDesktopConfirmation(by("status"),"Selection attached to your draft.","attachment");
    },text=>api.copyText(text),()=>JSON.stringify([workspaceKey,conversationKey]),
    (files,page,done)=>fileComparison.fromSearch(files,page,done));
  let linkRequest = 0;
  const detailBody = by("replyDetailBody");
  let detailOrigin;
  by("chat").addEventListener("open-reply-detail", event => {
    setProjectTool("replyDetail");
    detailOrigin?.setAttribute("aria-expanded","false");
    detailOrigin = event.target;
    detailOrigin.setAttribute("aria-expanded","true");
    by("replyDetailTitle").textContent = event.detail.title;
    detailBody.replaceChildren();
    event.detail.render(detailBody);
    updateLayout();
    detailBody.scrollTop = 0;
    by("replyDetailTitle").focus({preventScroll:true});
  });
  // Links inside a reply's reading view use the originating chat's normal handlers.
  for (const type of ["open-chat-file","open-chat-link","open-chat-citation"])
    detailBody.addEventListener(type, event => {
      if (detailOrigin?.isConnected) detailOrigin.dispatchEvent(new CustomEvent(type,{bubbles:true,detail:event.detail}));
    });
  by("backToReply").onclick = () => closeProjectTool(true);
  by("showDetailInChat").onclick = () => {
    const origin = detailOrigin;
    closeProjectTool(true);
    origin?.dispatchEvent(new Event("reveal-reply-detail"));
  };
  by("chat").addEventListener("open-chat-file",async event => {
    const request = ++linkRequest;
    const key = workspaceKey;
    try {
      const result = await api.openConversationFile({...event.detail,workspaceKey:key});
      if (!result || request !== linkRequest || key !== workspaceKey) return;
      if (result.relative !== undefined) openChatWorkspaceFile(result.relative,result.line);
      else showLinkedFile(result,event.detail.line);
    } catch (error) { if (request === linkRequest) by("status").textContent = errorText(error); }
  });
  function showLinkedFile(result,line) {
    const {file,text,firstLine,truncated} = result;
    setProjectTool("linkedFile");
    by("linkedFilePath").textContent = file;
    by("linkedFilePartial").hidden = !truncated;
    const content = by("linkedFileText");
    content.textContent = text || "";
    linkedDocument.set(result,file,line !== undefined);
    let mark;
    if (text && line >= firstLine) {
      const lines = text.split("\n"), index = line - firstLine;
      if (index < lines.length) {
        mark = document.createElement("mark");
        mark.textContent = lines[index];
        content.replaceChildren(index ? lines.slice(0,index).join("\n")+"\n" : "",mark,
          index+1 < lines.length ? "\n"+lines.slice(index+1).join("\n") : "");
      }
    }
    updateLayout();
    content.scrollTop = 0;
    (linkedDocument.visible ? by("linkedFileDisplay") : content).focus({preventScroll:true});
    mark?.scrollIntoView({block:"nearest"});
  }
  const textSearch = createFileTextSearch(by,
    (query,selectedPath,scope,repo) => api.files({action:"findText",query,workspaceKey,selectedPath,...scope,...searchScope(repo)}),
    (match,query) => preview(match.path,{line:match.line,column:match.column,repository:match.repository,
      repositoryLabel:match.repositoryLabel,match:{...match,query},focus:true}),
    () => previewId && {path:selectedFile,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel,largeFile,firstLine:previewLines?.first},
    draftExcerpts,
    count => {
      if (!fileReader.hidden) setReader(false);
      if (narrow.matches) returnToChat();
      if (!count) by("status").textContent="Excerpt batch removed.";
      else showDesktopConfirmation(by("status"),count===1 ? "One excerpt attached." : count+" excerpts attached.","attachment");
      by("prompt").focus({preventScroll:true});
    },
    ({path,repository,line},end=line)=>api.files({action:"peek",path,workspaceKey,atLine:line,
      page:{startLine:Math.max(1,line-25),endLine:end+25},...searchScope(repository || "")}),quickOpen,()=>JSON.stringify([workspaceKey,conversationKey]));
  document.addEventListener("open-source-location",event => {
    const ref = event.detail;
    if (ref.workspaceKey !== workspaceKey) return;
    if (by("chat").contains(event.target)) {
      ++linkRequest;
      openChatWorkspaceFile(ref.path,ref.line,ref.column);
    } else openWorkspaceFile(ref.path,ref.line,ref.column);
  });
  document.addEventListener("find-attachment-source",async event=>{
    const {name,repository,done}=event.detail;
    if (!workspaceKey || repository && !previewRoots.has(repository)) return done([]);
    const query=name.replace(/\.[^.]*$/,"").slice(0,4);
    if (!query) return done([]);
    try {
      const result=await api.files({action:"find",query,workspaceKey,...searchScope(repository || "")});
      const files=result.files || result.paths.map(path=>({path}));
      const names=files.map(file=>({path:file.path.split("/").at(-1),file}));
      const saved=event.detail.saved,location=event.detail.location;
      const matches=quickSpelling(name,names).slice(0,6);
      done(await Promise.all(matches.map(async({file:{path}})=>{
        let label="Preview unavailable";
        try {
          const start=location?.startLine||1,end=location?.endLine;
          const file=await api.files({action:"peek",path,workspaceKey,...searchScope(repository||""),
            ...(end && {page:{startLine:start,endLine:end},atLine:start})});
          const first=start-(file.firstLine||1);
          if (typeof file.text==="string" && !location?.excerptParts && (!file.truncated || end && file.lastLine>=end)) {
            const text=end ? file.text.split(/\r\n?|\n/).slice(first,first+end-start+1).join("\n") : file.text.replace(/\r\n?/g,"\n");
            label=text===saved.replace(/\r\n?/g,"\n").replace(end?/\n$/:/$/,"") ? "Exact text match" : "Text differs";
          }
        } catch {}
        return {path,label};
      })));
    } catch {done([]);}
  });
  document.addEventListener("verify-attachment-line",async event=>{
    const {path,repository,line,text,startColumn,endColumn,done}=event.detail;
    if (!workspaceKey || repository && !previewRoots.has(repository)) return done([]);
    try {
      const block=text.replace(/[\r\n]+$/,"").split(/\r\n?|\n/);
      const file=await api.files({action:"peek",path,workspaceKey,atLine:line,...searchScope(repository||""),
        page:{startLine:Math.max(1,line-25),endLine:line+24+block.length}});
      const rows=file.text.split(/\r\n?|\n/), first=file.firstLine||1, context={};
      const found=[];
      rows.forEach((_,i)=>{
        if (!block.every((s,k)=>s===rows[i+k]?.slice(k===0?startColumn:0,k===block.length-1?endColumn:undefined))) return;
        found.push(i+first);
        context[i+first]=[rows[i-1],rows[i+block.length]].map(s=>s?.trim().slice(0,68)||"…").join("  →  ");
      });
      done(found,context);
    } catch {done([]);}
  });
  document.addEventListener("open-attachment-source",event=>{
    const {path,line,endLine,repository,repositoryLabel,column,endColumn,savedText}=event.detail;
    if (!workspaceKey || repository && !previewRoots.has(repository)) return;
    openWorkspaceFile(path,line,column||1,{repository,repositoryLabel,endLine,endColumn,savedText});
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
    return projectTool === name || (sidebarContentVisible() && view === name);
  }
  function sidebarContentVisible() {
    return expanded && !compactSideTool() && !compactDiff();
  }
  function compactSideTool() {
    return projectTool==="browser" ? browserRail : projectTool==="files" && compactDrawer.matches;
  }
  function compactDiff() {
    return projectTool === "diffs" && (compactDrawer.matches || narrow.matches);
  }
  function diffReaderOpen() {
    return projectTool === "diffs" && (compactDiff() || expandDiff.getAttribute("aria-pressed") === "true");
  }
  // Evaluate the split without measuring the overlay itself. Sidebar dragging,
  // zoom and switching to a single pane must not change the stored pane width.
  function replyOverlay() {
    if (projectTool !== "replyDetail") return false;
    const available = innerWidth - by("workspaceSidebar").offsetWidth - by("projectToolRail").offsetWidth;
    const detailWidth = Math.min(540, Math.max(320, innerWidth * .32));
    return narrow.matches || available - detailWidth < 26 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  }
  function toolOverlays() {
    return projectTool && (diffReaderOpen() || replyOverlay() || narrow.matches);
  }
  expandDiff.onclick = () => {
    const expand = expandDiff.getAttribute("aria-pressed") !== "true";
    expandDiff.setAttribute("aria-pressed", String(expand));
    label(expandDiff, expand ? "Return diff to side pane" : "Expand diff");
    updateLayout();
  };
  function setProjectTool(name,folded=false) {
    // Closing or switching the drawer supersedes a link still resolving in the host.
    ++linkRequest;
    // Measure the outgoing patch before the hidden drawer loses its layout.
    if (projectTool==="diffs" && name!=="diffs") {
      projectDiffs.setVisible(false);
      diffOrigin=undefined;
    }
    setFileFocus(false);
    // Files and Browser share their live controls with the workspace sidebar.
    if (projectTool === "linkedFile" && name !== "linkedFile") {
      linkedDocument.set();
      by("linkedFileText").replaceChildren();
      by("linkedFilePath").textContent = "";
    }
    if (projectTool === "replyDetail" && name !== "replyDetail") {
      detailOrigin?.setAttribute("aria-expanded","false");
      detailBody.replaceChildren();
      detailOrigin = undefined;
    }
    if (projectTool === "files" || projectTool === "browser") {
      by("workspaceSidebar").moveBefore(panes[projectTool], by("sideSettingsSlot"));
    }
    if (!projectTool && name) priorSideView = view;
    if (!name && projectTool && priorSideView && view === "conversations") view = priorSideView;
    if (projectTool!==name) browserHomeRequested=false;
    const foldedTool=folded ? projectTool : undefined;
    projectTool = name;
    drawer.dataset.tool = name || "";
    drawer.hidden = !name;
    panes.diffs.hidden = name !== "diffs";
    panes.linkedFile.hidden = name !== "linkedFile";
    panes.replyDetail.hidden = name !== "replyDetail";
    if (name) {
      if (view === "files" || view === "browser") view = "conversations";
      if (narrow.matches) expanded = false;
      if (name === "files" || name === "browser") drawer.moveBefore(panes[name], null);
      drawer.setAttribute("aria-labelledby", panes[name].getAttribute("aria-labelledby"));
    }
    for (const [tool, button] of Object.entries(railButtons)) {
      button.setAttribute("aria-expanded", String(tool === name));
      button.toggleAttribute("data-folded",tool===foldedTool);
      if (tool === "files" || tool === "browser") {
        const action = tool===foldedTool ? "Show" : tool === name ? "Close" : "Open";
        button.setAttribute("aria-label",action + (tool === "files" ? " Files" : " Browser") + " on right");
      }
    }
  }
  function closeProjectTool(restoreFocus = false) {
    const origin=diffOrigin;
    if (restoreFocus && origin?.trigger.isConnected && origin.valid()) {
      setProjectTool(origin.right ? "files" : undefined);
      if (!origin.right) view="files";
      expanded=origin.right && narrow.matches ? false : origin.expanded;
      updateLayout();
      origin.trigger.focus({preventScroll:true});
      if (origin.location && origin.previewId===previewId && (origin.docked || !fileReader.hidden)) {
        const {start,end,direction,top,left}=origin.location;
        if (origin.docked && !narrow.matches) {
          setDocked(true);
          fileReader.hidden=false;
          fileHistory.visit(shownLocation);
          updateLayout();
        }
        selectionCleared=false;
        highlighted=start<end;
        filePreview.setSelectionRange(start,end,direction);
        filePreview.scrollTo(left,top);
        updateSelection();
      }
      return;
    }
    const trigger = projectTool === "replyDetail" ? detailOrigin : railButtons[projectTool];
    setProjectTool(undefined);
    updateLayout();
    if (restoreFocus) (trigger?.isConnected && !trigger.hidden ? trigger : by("prompt")).focus();
  }
  for (const [tool, button] of Object.entries(railButtons)) {
    button.onclick = () => {
      if (focusOrigin && projectTool === tool) {
        setFileFocus(false);
        by("closeProjectTool").focus();
        return;
      }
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
  by("browserToChat").onclick = () => {
    closeProjectTool();
    (fileReader.hidden ? by("prompt") : filePreview).focus({preventScroll:true});
  };
  const terminalChoice=by("terminalChoice"), terminalStatus=by("terminalSettingStatus");
  function terminalHint(folder) {
    return [terminalChoice.selectedOptions[0]?.text || "Open terminal",folder].filter(Boolean).join(" · ");
  }
  function displayTerminal({choices,current}) {
    if (!api.platform.startsWith("Windows")) return;
    by("terminalSetting").hidden=false;
    const available=choices.some(item=>item.id===current);
    terminalChoice.replaceChildren(...choices.map(item=>new Option(item.label,item.id)));
    if (!available) terminalChoice.add(new Option("Unavailable",current));
    terminalChoice.value=current;
    terminalStatus.textContent=available ? "Used by the project shortcut and file tree" : "Choose an installed terminal.";
    by("railTerminal").title=terminalHint(primaryPath);
  }
  async function terminalOptions(choice) {
    const saved=terminalChoice.dataset.saved;
    try {
      terminalChoice.disabled=true;
      const result=await api.terminalOptions(choice);
      displayTerminal(result);
      terminalChoice.dataset.saved=result.current;
    } catch (error) {
      if (saved) terminalChoice.value=saved;
      terminalStatus.textContent=errorText(error);
    } finally {terminalChoice.disabled=false;}
  }
  terminalChoice.onchange=()=>terminalOptions(terminalChoice.value);
  if (api.platform.startsWith("Windows")) {
    void terminalOptions();
    by("settingsToggle").addEventListener("click",()=>void terminalOptions());
  }
  by("railTerminal").onclick = async () => {
    const target = workspaceKey;
    try { await api.openTerminal(target); }
    catch (error) {
      if (target === workspaceKey) by("status").textContent = errorText(error);
    }
  };
  function updateLayout() {
    if (projectTool && expanded && narrow.matches) setProjectTool(undefined,true);
    const paneHeading = views[view][1].querySelector(".side-heading");
    if (viewPicker.parentElement !== paneHeading) {
      const wasFocused = viewPicker === document.activeElement;
      paneHeading.prepend(viewPicker);
      views[view][1].hidden = false;
      if (wasFocused) viewPicker.focus({preventScroll:true});
    }
    viewPicker.value = view;
    document.body.dataset.sideView = view;
    browserRail=needsBrowserRail();
    const sidebarOpen = sidebarContentVisible();
    document.body.classList.toggle("side-collapsed", !expanded);
    document.body.classList.toggle("side-rail-only",compactSideTool() && expanded);
    document.body.classList.toggle("compact-diff",compactDiff());
    const singleReply = replyOverlay();
    drawer.toggleAttribute("data-reading",diffReaderOpen() || singleReply);
    by("backToReply").hidden = !singleReply;
    expandDiff.hidden = compactDiff();
    updateFileFocusControls();
    by("sideScrim").hidden = !expanded || !narrow.matches;
    header.inert = expanded && narrow.matches;
    if (fileReader.hasAttribute("data-docked") && (!isPaneVisible("files") || (narrow.matches && projectTool !== "files"))) {
      rememberFileLocation();
      fileHistory.hide();
      fileReader.hidden = true;
      setDocked(false);
    }
    document.querySelector("main").inert = (!fileReader.hidden && !fileReader.hasAttribute("data-docked")) || header.inert || singleReply || diffReaderOpen() || (!!projectTool && narrow.matches);
    fileReader.inert = header.inert || (!!toolOverlays() && !drawer.contains(fileReader));
    by("centralTabs").inert = header.inert;
    by("projectToolRail").inert = header.inert;
    for (const [name, [tab, pane]] of Object.entries(views)) {
      pane.hidden = name !== view && name !== projectTool;
      if (name === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    const nowVisible = isPaneVisible("files");
    if (nowVisible && !filesVisible && workspaceKey) refreshFileChanges();
    filesVisible = nowVisible;
    if (nowVisible && !treeRequested && workspaceKey) reloadTree(false);
    if (fileReader.hidden && !isPaneVisible("files")) pickerOrigin=undefined;
    syncSidebarSize();
    projectDiffs.setVisible(projectTool === "diffs");
    projectPane.setVisible(sidebarOpen && view === "conversations" && !by("projectContents").hidden);
    // Collapsing the drawer keeps the review toolbar live in the chat.
    hierarchy.setVisible(sidebarOpen && view === "conversations" || !expanded && !by("compactReview").hidden);
    refreshVisibleWatches();
    updateBrowserBounds();
    showBrowserLinks();
  }
  function collapse() {
    expanded = false;
    updateLayout();
    toggle.focus();
  }
  function syncSidebarSize() {
    const pane = view !== "conversations" ? view : !search.hidden ? "chatSearch" : view;
    selectResizablePane(sidebarContentVisible() && !narrow.matches ? pane : null, views[view][0]);
  }
  toggle.onclick = () => {
    if (focusOrigin) {
      setFileFocus(false);
      if (sidebarContentVisible()) return;
    }
    if (projectTool==="browser" && !needsBrowserRail(true)) {
      // If both panes fit, an explicit Home request takes precedence over
      // the draft width until Browser closes or the user collapses Home.
      browserHomeRequested=!sidebarContentVisible();
      if (!browserHomeRequested) return collapse();
    } else {
      if (compactSideTool() || compactDiff()) { setProjectTool(undefined); expanded = false; }
      if (expanded) return collapse();
    }
    expanded = true;
    updateLayout();
    (viewPicker.offsetWidth ? viewPicker : views[view][0]).focus();
  };
  by("sideScrim").onclick = by("sideClose").onclick = collapse;
  compactDrawer.addEventListener("change",() => {
    if (!fileReader.hidden && !drawer.contains(fileReader) && projectTool !== "diffs" && toolOverlays()) setProjectTool(undefined,true);
    updateLayout();
  });
  narrow.addEventListener("change", () => {
    setFileFocus(false);
    // Keep an active search in the drawer through the breakpoint.
    const focus=document.activeElement;
    // The results list also holds ordinary chat rows when there is no query.
    expanded = !narrow.matches || (!search.hidden && (search.contains(focus) ||
      (!!filter.value.trim() && searchResults.contains(focus))));
    if (!fileReader.hidden && !drawer.contains(fileReader) && projectTool && projectTool !== "diffs" && narrow.matches) setProjectTool(undefined,true);
    updateLayout();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], :popover-open")) return;
    if (!by("projectContents").hidden && by("projectContents").contains(event.target)) {
      event.preventDefault();
      projectPane.closeDetail(true);
    } else if ((diffOrigin || narrow.matches || projectTool==="replyDetail") && drawer.contains(event.target)) {
      event.preventDefault();
      closeProjectTool(true);
    } else if (!fileReader.hidden && !fileReader.inert) {
      event.preventDefault();
      if (focusOrigin) { setFileFocus(false); focusFile.focus(); }
      else if (!backToDiff.hidden) backToDiff.click();
      else setReader(false,true);
    } else if (projectTool) {
      event.preventDefault();
      closeProjectTool(true);
    } else if (narrow.matches && expanded) collapse();
  });
  for (const [name, [tab]] of Object.entries(views)) {
    tab.onclick = () => {
      setFileFocus(false);
      projectPane.closeDetail();
      if (projectTool && (compactSideTool() || name === "files" || name === "browser")) setProjectTool(undefined);
      view = name;
      if (name === "conversations" && !fileReader.hidden) setReader(false);
      if (view !== "conversations") clearSearchHit();
      updateLayout();
      if (view === "browser") api.browser({ action:"state" });
    };
  }

  let searchTicket = 0, searchTimer, pendingSearch, searchResult, searchNotice = "";
  let openFirst, selectedMatch;
  const searchResults = by("sideSessionList");
  const expandedSearchGroups = new Set();
  const expandedSources = new Set();
  let selectedSource;
  const searchNavigation = by("chatSearchNavigation");
  let readingSearch, visibleOccurrence;
  const renameDialog = by("sideNameDialog");
  const nameInput = by("sideNameInput");
  let renaming;
  const conversationMenu = createConversationMenu({by,api,workspace:() => workspaceKey,
    hierarchy:() => hierarchy,openName:openRename,errorText});
  document.addEventListener("palette-current-chat",({detail})=>{
    const current=sessionItems.find(session=>session.sessionId===activeId);
    if (!current) return;
    detail.pinned=!!current.pinned;
    const entry=actionsButton(current).lastElementChild.chatAction;
    detail.shareChat=()=>conversationMenu.showShare(entry);
    detail.chatLink=()=>conversationMenu.organize(entry,{action:"copyLink"});
    const result=hierarchy.status(activeId);
    if (result && (!result.status || result.status==="Open") && ["complete","cancelled","failed"].includes(result.outcome)) {
      detail.reviewed=!!result.reviewed;
      detail.reviewCurrent=async ()=>{
        try {await hierarchy.setReviewed({...entry.target,updatedAt:result.updatedAt},current.title,!result.reviewed);}
        catch(error) {entry.status.textContent=errorText(error);}
      };
    }
    detail.toggle=()=>actionsButton(current).querySelector(".side-quick-pin").click();
  });
  document.addEventListener("palette-library",({detail})=>{
    showProjects();
    if (detail==="searchArchive") {
      openFilter();
      chatScope.value="archived";
      chatMatch.value="all";
      thisChat.checked=false;
      restoreFlags();
      filter.oninput();
      filter.select();
      return;
    }
    if (detail==="recentChats" || detail==="unreadChats") {
      if (!search.hidden) closeFilter();
      hierarchy.showAll();
      if (detail==="unreadChats") {
        by("sideUnreadFilter").click();
        by("sideUnreadFilter").focus();
      } else {
        by("sideLibrary").open=true;
        const recent=by("sideRecents");
        recent.open=true;
        recent.querySelector("summary").focus();
        recent.scrollIntoView({block:"start"});
      }
      return;
    }
    if (detail==="pinned") {
      const section=by("sidePins");
      section.open=true;
      section.querySelector("summary").focus();
      section.scrollIntoView({block:"start"});
      return;
    }
    const archived=detail==="archive";
    if (archived) by("sideArchive").open=true;
    const target=archived ? by("sideArchive").querySelector("summary") : by("newProject");
    target.scrollIntoView({block:"start"});
    target.focus({preventScroll:true});
  });
  function actionsButton(session,source) {
    return conversationMenu.controls(session,source);
  }
  function openRename(target,title,returnFocus,newSection=false,session) {
    const isProject = !target?.sessionId;
    renaming = {target,returnFocus,newSection,session};
    by("showExistingSection").hidden=true;
    by("sideNameHeading").textContent = newSection ? (target ? "Move to new section" : "Create custom section") : isProject ? "Rename project" : "Rename conversation";
    by("sideNameLabel").textContent = newSection ? "Section name" : isProject ? "Project name" : "Conversation title";
    nameInput.value = title || "";
    by("sideNameError").textContent = "";
    by("sideNameSave").disabled = !nameInput.value.trim();
    checkRenameTitle();
    renameDialog.showModal();
    nameInput.focus();
    nameInput.select();
  }
  by("sideNewSection").onclick = () => openRename(null,"",() => by("sideNewSection"),true);
  function closeRename() {
    const restore = renaming?.returnFocus;
    renaming = undefined;
    renameDialog.close();
    // The native close event arrives later, after another menu can already have focus.
    (restore?.() || (viewPicker.offsetWidth ? viewPicker : views[view][0])).focus({preventScroll:true});
  }
  function checkRenameTitle() {
    const warning=by("sideNameClash");
    warning.hidden=true;
    if (!renaming?.target?.sessionId || renaming.newSection || !nameInput.value.trim()) return;
    const value=nameInput.value.trim(), used=new Set(hierarchy.peerTitles(renaming.target).map(text=>text?.trim().toLowerCase()));
    if (!used.has(value.toLowerCase())) return;
    let n=2;
    const suffix=()=>" ("+n+")";
    const next=()=>value.slice(0,nameInput.maxLength>0 ? nameInput.maxLength-suffix().length : value.length)+suffix();
    while (used.has(next().toLowerCase())) n++;
    const suggest=by("sideNameSuffix");
    suggest.textContent="Use "+next();
    suggest.onclick=()=>{nameInput.value=next();nameInput.oninput();nameInput.focus();};
    warning.hidden=false;
  }
  nameInput.oninput = () => { checkRenameTitle();by("showExistingSection").hidden=true;by("sideNameError").textContent="";by("sideNameSave").disabled = renaming?.saving || !nameInput.value.trim(); };
  by("sideNameForm").onsubmit = async event => {
    event.preventDefault();
    const request = renaming;
    if (!request || request.saving || !nameInput.value.trim()) return;
    request.saving = true;
    by("sideNameSave").disabled = true;
    try {
      const title = nameInput.value.trim();
      const duplicate=request.newSection && hierarchy.destinations().sections.find(name=>name.trim().toLowerCase()===title.toLowerCase());
      if (duplicate) {
        const existing=by("showExistingSection");
        existing.textContent="Show "+duplicate+" ("+hierarchy.sectionCount(duplicate)+")";
        existing.hidden=false;
        existing.onclick=()=>{closeRename();hierarchy.showSection(duplicate);};
        throw Error("A section with that name already exists.");
      }
      if (!request.target) hierarchy.createSection(title);
      else if (request.newSection) {
        await hierarchy.moveSection([request],title);
        hierarchy.createSection(title,true);
      }
      else if (request.target.sessionId) await api.organizeConversation({...request.target,action:"rename",title});
      else await api.renameProject(request.target.projectId,title);
      if (renaming === request && renameDialog.open) {
        closeRename();
        if (!request.target && request.newSection) hierarchy.showSection(title);
      }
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
    readingSearch = visibleOccurrence = undefined;
    by("sideSessionList").querySelector('.side-match[aria-current]')?.removeAttribute("aria-current");
    updateSidebarMatch();
    by("quoteCellOptions").hidden=true;
    searchNavigation.hidden = true;
    by("chatQuoteExtent").hidden=by("chatQuoteHit").hidden=by("chatQuoteRow").hidden=by("chatMatchedFields").hidden=by("useFindRow").hidden=true;
    delete by("chat").projectMatch;
    by("suggestionOrigin").hidden=true;
    by("suggestionOrigin").textContent="";
    selectedMatch = undefined;
    CSS.highlights.delete("conversation-match");
    CSS.highlights.delete("conversation-results");
    by("chat").querySelector(".search-hit")?.classList.remove("search-hit");
  }
  function resumeSession(sessionId,openInTab) {
    if (!openInTab) clearSearchHit();
    api.postMessage({type:"resume",sessionId,workspaceKey,openInTab,focusUnread:hierarchy.unreadOnly});
    if (!openInTab && narrow.matches) collapse();
  }
  function openSearchHit(group,hit,occurrence=0,openInTab=false) {
    if (group.archived || chatScope.value === "archived") return openArchive(group,hit);
    // Next/Previous can enter an unrendered message in a collapsed result.
    // Carry its disclosure into the resumed view without changing other tabs.
    if (hit && !openInTab && hit.index!==group.matches[0]?.index) expandedSearchGroups.add(searchGroupKey(group));
    const searchContext = hit && {exchange:hit.snippet.exchange?.map(item=>item.index),query:filter.value,scope:chatScope.value,matchIn:chatMatch.value,flags:searchFlags(),local:thisChat.checked,queue:searchQueue,group:searchGroupKey(group),occurrence,
      pages:searchResult.pages,expanded:[...expandedSearchGroups],top:searchScrollArea().scrollTop};
    const target = group.currentWorkspace ? {type:"resume",workspaceKey} :
      {type:group.projectId ? "openProject" : "openSidebarConversation",id:group.projectId,folder:group.folder,treeId:group.treeId};
    api.postMessage({...target,sessionId:group.sessionId,focusIndex:hit?.index,focusText:hit?.snippet.match,searchContext,openInTab});
    if (!openInTab && narrow.matches) collapse();
  }
  function matchCount(matches) {
    return matches.reduce((total,hit)=>total+(hit.snippet.occurrences || 1),0);
  }
  function searchMessages() {
    if (readingSearch?.projectId) return projectPane.messages();
    return visibleSearchGroups().filter(group=>!group.archived).flatMap(group=>group.matches.map(hit=>({group,hit})));
  }
  function messagePosition(messages) {
    return messages.findIndex(({group,hit})=>hit.index===readingSearch.index && searchGroupKey(group)===readingSearch.group);
  }
  function updateSearchNavigation() {
    if (!readingSearch) return;
    const messages=searchMessages(), index=messagePosition(messages);
    const hits=messages.map(item=>item.hit);
    const titles=readingSearch.projectId && hits.some(hit=>hit.index===undefined);
    const total=matchCount(hits);
    const current=index<0 ? 0 : matchCount(hits.slice(0,index))+readingSearch.occurrence+1;
    const more=readingSearch.projectId ? projectPane.continuation : searchResult?.continuation;
    const inputRows=readingSearch.projectId && projectPane.orderedRecords();
    const rowIndex=inputRows ? inputRows.findIndex(({hit,occurrence})=>hit===hits[index] && occurrence===readingSearch.occurrence) : -1;
    const pending=readingSearch.projectId ? projectPane.pending : pendingSearch;
    by("backToChatSearch").textContent=readingSearch.projectId ? "Focus results" : "Back to search";
    by("chatSearchPosition").textContent=!current ? "Search: "+readingSearch.query :
      (titles ? "Result " : readingSearch.projectId && messages.length===total ? "Message " : "Match ")+current+" of "+total+(more ? " loaded" : "")+
      (readingSearch.projectId && !titles && messages.length!==total ? " · Message "+(index+1)+" of "+messages.length : "");
    if (rowIndex>=0) by("chatSearchPosition").textContent="ID "+inputRows[rowIndex].key+" · "+(rowIndex+1)+" of "+inputRows.length;
    const chat=messages.filter(item=>searchGroupKey(item.group)===readingSearch.group);
    const position=messagePosition(chat), item=chat[position]?.hit;
    const local=item && matchCount(chat.slice(0,position).map(entry=>entry.hit))+readingSearch.occurrence+1;
    const count=matchCount(chat.map(entry=>entry.hit));
    by("chatSearchWithin").textContent=item ? (item.index===undefined ? "Title · " : item.turn ? "Turn "+item.turn+" · " : "")+local+" of "+count+" in chat" : "";
    const latest=chat[position]?.group.latestTurn;
    const origin=by("suggestionOrigin");
    origin.hidden=!(item?.turn && latest>item.turn);
    origin.textContent=origin.hidden ? "" : "Latest reply · Turn "+latest;
    by("chatLocalOption").hidden=!item || !!readingSearch.projectId;
    const lock=thisChat.checked && !readingSearch.projectId;
    searchNavigation.toggleAttribute("data-local",lock);
    const order=by("chatSearchOrder");
    order.hidden=!item;
    order.textContent=readingSearch.projectId ? "Project · "+projectPane.ordering() : "“"+readingSearch.query+"” · Newest first";
    order.title=order.textContent;
    const within=by("chatSearchWithin"), overall=by("chatSearchPosition");
    if (lock) {
      overall.before(within);
      overall.textContent=current+" of "+total+" overall"+(more ? " loaded" : "");
    } else within.before(overall);
    for (const [id,label,step] of [["nextChatHit","Next",1],["previousChatHit","Previous",-1]]) {
      const button=by(id);
      const occurrence=readingSearch.occurrence+step;
      const same=item && occurrence>=0 && occurrence<(item.snippet.occurrences || 1);
      const next=same ? item : (lock ? chat[position+step] : messages[index+step])?.hit;
      const direction=same ? "same message" : item && next && next.turn!==item.turn &&
        (lock || messages[index+step]?.group===messages[index]?.group) ? next.turn>item.turn ? "newer" : "older" : "";
      button.title=[label+" search match",direction,next?.turn && "turn "+next.turn].filter(Boolean).join(" · ");
    }
    by("previousChatHit").disabled=lock ? !local || local<=1 : current<=1;
    by("nextChatHit").disabled=lock ? !local || local===count && (current!==total || !more || pending) :
      !current || (current===total && (!more || pending));
    if (rowIndex>=0) {
      for (const [key,step] of [["nextChatHit",1],["previousChatHit",-1]]) {
        const row=inputRows[rowIndex+step];
        by(key).disabled=!row;
        by(key).title=(step===1 ? "Next" : "Previous")+" requested ID"+(row ? " · "+row.key : "");
      }
    }
  }
  function returnToSearch() {
    if (readingSearch?.projectId) {
      projectPane.back(readingSearch);
      return;
    }
    openFilter();
    const group=searchResult?.groups.find(group=>searchGroupKey(group)===readingSearch.group);
    if (group?.matches.findIndex(hit=>hit.index===readingSearch.index)>0) expandedSearchGroups.add(readingSearch.group);
    renderSessions();
    const key=readingSearch.group+"."+readingSearch.index;
    const row=searchResults.querySelector('[data-search-key="'+CSS.escape(key)+'"]');
    searchScrollArea().scrollTop=readingSearch.top;
    if (row) {
      row.focus({preventScroll:true});
      row.scrollIntoView({block:"nearest"});
    }
    if (row || !pendingSearch && searchResult && !searchResult.continuation) clearSearchHit();
    else readingSearch.returning=true;
  }
  by("backToChatSearch").onclick=returnToSearch;
  thisChat.onchange=updateSearchNavigation;
  async function stepSearchMessage(step) {
    const reading=readingSearch;
    if (!reading) return;
    let messages=searchMessages();
    const index=messagePosition(messages);
    if (index<0 || (reading.projectId ? projectPane.pending : pendingSearch)) return;
    const inputRows=reading.projectId && projectPane.orderedRecords();
    if (inputRows) {
      const i=inputRows.findIndex(({hit,occurrence})=>hit===messages[index].hit && occurrence===reading.occurrence);
      const next=inputRows[i+step];
      if (!next || i<0) return;
      if (next.hit!==messages[index].hit) projectPane.openHit(next.hit,next.occurrence);
      else {
        reading.occurrence=next.occurrence;
        updateSidebarMatch();
        showSearchOccurrence(next.occurrence);
        updateSearchNavigation();
      }
      return;
    }
    const next=reading.occurrence+step;
    if (next>=0 && next<(messages[index].hit.snippet.occurrences || 1)) {
      reading.occurrence=next;
      updateSidebarMatch();
      showSearchOccurrence(next);
      updateSearchNavigation();
      return;
    }
    const continuation=()=>reading.projectId ? projectPane.continuation : searchResult?.continuation;
    while (step>0 && index===messages.length-1 && continuation()) {
      const cursor=continuation();
      if (reading.projectId) await projectPane.loadMore();
      else await loadSearchPage(searchTicket,filter.value.trim(),cursor);
      if (readingSearch!==reading || continuation()===cursor) return;
      messages=searchMessages();
    }
    const item=messages[index+step];
    if (!item || (thisChat.checked && !reading.projectId && searchGroupKey(item.group)!==reading.group)) {
      updateSearchNavigation();
      return;
    }
    const occurrence=step<0 ? (item.hit.snippet.occurrences || 1)-1 : 0;
    if (reading.projectId) projectPane.openHit(item.hit,occurrence);
    else openSearchHit(item.group,item.hit,occurrence);
  }
  by("previousChatHit").onclick=()=>stepSearchMessage(-1);
  by("nextChatHit").onclick=()=>stepSearchMessage(1);
  const quoteRow=by("chatQuoteRow"), useFindRow=by("useFindRow");
  function syncFindRow() {
    const current=CSS.highlights.get("transcript-current")?.values().next().value;
    const row=current?.startContainer.parentElement?.closest("td")?.parentElement;
    const group=row && selectedMatch?.groups?.find(g=>g.block.closest("td")?.parentElement===row);
    useFindRow.hidden=!group || !readingSearch || group.first===readingSearch.occurrence;
    if (useFindRow.hidden) return;
    useFindRow.textContent="Use Find row "+(row.sectionRowIndex+1);
    useFindRow.onclick=()=>{
      readingSearch.occurrence=group.first;
      updateSidebarMatch();
      showSearchOccurrence(group.first);
      updateSearchNavigation();
    };
  }
  by("chat").addEventListener("find-row",syncFindRow);
  const quoteFields=by("chatMatchedFields"), fieldPreview=by("chatFieldPreview");
  quoteRow.onclick=()=>quoteExcerpt(quoteRow.dataset.excerpt);
  by("chatFieldInsert").onclick=()=>{
    quoteExcerpt(fieldPreview.textContent);
    quoteFields.open=false;
  };
  function quoteExcerpt(excerpt) {
    const quote=by("chatQuoteHit"), cell=quote.dataset.excerpt;
    try {
      quote.dataset.excerpt=excerpt;
      quote.click();
    } finally { quote.dataset.excerpt=cell; }
  };
  function showSearchOccurrence(index) {
    const {groups,text}=selectedMatch;
    const group=groups.find(group=>index>=group.first && index<group.first+group.offsets.length);
    if (!group) return;
    const length=group.lengths?.[index-group.first] ?? text.length;
    const range=renderedTextRange(group,group.offsets[index-group.first],length);
    const current=new Highlight(range);
    current.priority=1;
    CSS.highlights.set("conversation-match",current);
    // Quote the occurrence in view, even when the sidebar shows only the first hit.
    const excerpt=group.nodes.map(node=>node.data).join(""), start=group.offsets[index-group.first], end=start+length;
    const quote=by("chatQuoteHit"), output=group.block.closest(".work-output");
    delete quote.dataset.reference;
    delete quote.dataset.matchedLine;
    delete quote.dataset.command;
    const extent=by("chatQuoteExtent");
    extent.hidden=!output;
    extent.onchange=null;
    if (output || group.block.closest(".work-command")) {
      const line=excerpt.slice(0,start).split(/\r\n|\n|\r/).length;
      if (output) quote.dataset.command=output.dataset.commandIndex+":"+output.dataset.stream+":"+line;
      const reference=output ? output.dataset.source+" · line "+line : group.block.matches(".work-exit") ?
        "Status · "+group.block.closest(".work-command").querySelector("code").textContent : "Invocation · "+excerpt;
      const failure=group.block.closest(".work-command[data-failed]");
      if (failure) failure.closest(".turn-work")?.querySelector(".work-failure-picker")?.syncSelection(failure,reference);
      quote.dataset.reference=reference.slice(0,320);
    }
    if (output) {
      // The reference and hover preview always describe the hit, even when
      // the draft also contains surrounding output.
      const lineStart=Math.max(excerpt.lastIndexOf("\n",start-1),excerpt.lastIndexOf("\r",start-1))+1;
      const after=excerpt.slice(end).search(/[\r\n]/);
      const lineEnd=after<0 ? excerpt.length : end+after;
      const hit=excerpt.slice(lineStart,lineEnd);
      quote.dataset.matchedLine=excerpt.slice(Math.max(lineStart,start-80),Math.min(lineEnd,end+200));
      const before=excerpt.slice(Math.max(0,lineStart-360),lineStart).split(/\r\n?|\n/).slice(-5,-1);
      const following=excerpt.slice(lineEnd,lineEnd+360).split(/\r\n?|\n/).slice(1,5);
      const context=[...before,hit,...following].join("\n");
      const lines=value=>value.split(/\r\n?|\n/).length;
      extent.options[0].textContent="With context · "+lines(context)+(lines(context)===1 ? " line" : " lines");
      extent.options[1].textContent=lines(hit)>1 ? "Matched lines · "+lines(hit) : "Matched line · 1";
      extent.onchange=()=>{quote.dataset.excerpt=extent.value==="line" ? hit : context;};
      extent.onchange();
    } else quote.dataset.excerpt=(start>120 ? "…" : "")+excerpt.slice(Math.max(start-120,0),end+240)+(end+240<excerpt.length ? "…" : "");
    const cell=group.block.closest("td"), row=cell?.closest("tr");
    by("quoteCellOptions").hidden=quoteRow.hidden=!row;
    quoteFields.hidden=true;
    quoteFields.open=false;
    if (row) {
      const headers=row.closest("table").tHead?.rows[0]?.cells;
      quoteRow.textContent="Quote row "+(row.sectionRowIndex+1)+" · "+row.cells[0].textContent.trim().slice(0,20);
      const fields=Array.from(row.cells,(value,i)=>
        (headers?.[i]?.textContent.trim() || "Column "+(i+1))+": "+value.textContent.trim());
      quoteRow.dataset.excerpt=fields.join("\n");
      quoteRow.dataset.label=quoteRow.textContent;
      const named=by("includeCellName"), raw=cell.textContent.trim();
      named.onchange=()=>{
        by("quoteCellSample").textContent=quote.dataset.excerpt=named.checked ? fields[cell.cellIndex] : raw;
        by("quoteCellSample").title=quote.dataset.excerpt;
      };
      named.onchange();
      if (readingSearch?.flags?.sameRow) {
        const terms=searchPattern(readingSearch.query,readingSearch.flags,true);
        const matches=fields.filter((_,i)=>!i || row.cells[i].textContent.search(terms)>=0);
        if (matches.length>1 && matches.length<fields.length) {
          fieldPreview.textContent=matches.join("\n");
          quoteFields.hidden=false;
        }
      }
      const table=Array.from(row.closest("article").querySelectorAll("table")).indexOf(row.closest("table"));
      quote.dataset.cell=table+":"+(row.dataset.sourceRow ?? row.sectionRowIndex)+":"+cell.cellIndex;
    } else delete by("chatQuoteHit").dataset.cell;
    if (readingSearch) {
      if (!readingSearch.projectId && !row && !quote.dataset.reference) {
        const article=group.block.closest("article");
        const item=searchResult?.groups.find(value=>searchGroupKey(value)===readingSearch.group)
          ?.matches.find(value=>value.index===readingSearch.index);
        const origin=item?.turn ? "Turn "+item.turn : "Message "+(Number(article.dataset.messageIndex)+1);
        quote.dataset.reference=origin+" · "+(article.dataset.role==="user" ? "You" : "Reply");
      }
      if (readingSearch.projectId) projectPane.remember(readingSearch,row && {
        label:"Row "+(row.sectionRowIndex+1)+" · "+row.cells[0].textContent.trim().slice(0,20)+" · ",match:excerpt.slice(start,end)
      });
      const matchIn=readingSearch.matchIn || readingSearch.flags?.matchIn;
      by("chat").projectMatch={range,block:group.block,offset:start,query:readingSearch.query.trim(),
        flags:readingSearch.flags,matchIn,global:!readingSearch.projectId};
      if (!readingSearch.projectId && (row || matchIn==="work")) {
        const label=row ? "Row "+(row.sectionRowIndex+1)+" · "+row.cells[0].textContent.trim().slice(0,20)+" · " :
          quote.dataset.reference+" · ";
        const before=excerpt.slice(Math.max(start-40,0),start).split(/[\r\n]/).at(-1);
        const after=excerpt.slice(end,end+40).split(/[\r\n]/)[0];
        selectedMatch.preview={label,before,match:excerpt.slice(start,end),after,command:!!quote.dataset.reference};
        updateSidebarMatch();
      }
    }
    syncFindRow();
    revealTranscriptMatch(by("chat"),group,range);
    visibleOccurrence=output || row ? {range,group} : undefined;
  }
  // Keep the command hit in view across wrapping and composer changes.
  // Stop following when the reader scrolls away from the highlighted line.
  const transcript=by("chat");
  // Resizing and folding a quote can fire scroll events before ResizeObserver.
  // Stop following on user input, leaving automatic layout corrections intact.
  for (const type of ["wheel","touchmove","pointerdown"]) transcript.addEventListener(type,()=>{
    visibleOccurrence=undefined;
  },{passive:true,capture:true});
  transcript.addEventListener("keydown",event=>{
    if (["PageUp","PageDown","ArrowUp","ArrowDown","Home","End"," "].includes(event.key)) visibleOccurrence=undefined;
  });
  const followOccurrence=new ResizeObserver(()=>{
    if (!visibleOccurrence || !readingSearch) return;
    const {range,group}=visibleOccurrence;
    if (transcript.contains(range.startContainer)) revealTranscriptMatch(transcript,group,range);
  });
  for (const element of [transcript,searchNavigation,by("pastedText")]) followOccurrence.observe(element);
  by("chat").addEventListener("restore-search-hit",()=>{
    if (!selectedMatch?.groups?.length || !readingSearch) return;
    if (selectedMatch.groups.every(group=>group.nodes.every(node=>node.isConnected))) {
      CSS.highlights.set("conversation-results",transcriptHighlights(selectedMatch.groups,selectedMatch.text.length));
      showSearchOccurrence(readingSearch.occurrence || 0);
    }
  });
  by("chat").addEventListener("focus-search-result",event => {
    const {sessionId,index,sourceTurn} = event.detail;
    if (!sourceTurn && (!selectedMatch || selectedMatch.sessionId !== sessionId || selectedMatch.index !== index)) return;
    const article = event.target;
    if (sourceTurn) {
      const label = document.createElement("span");
      label.className = "restart-point-label";
      label.textContent = "Restart point · Turn " + sourceTurn;
      article.querySelector(".turn-author").firstChild.after(label);
    }
    article.classList.add("search-hit");
    article.tabIndex = -1;
    article.focus({preventScroll:true});
    article.scrollIntoView({block:"center"});
    if (sourceTurn) return;
    const work=(readingSearch?.matchIn || readingSearch?.flags?.matchIn)==="work";
    const failures=work && /^status:failed$/i.test(readingSearch.query.trim());
    const status=work && /^exit(?:\s+(?:code|status))?\s+-?\d+$/i.test(readingSearch.query.trim());
    const eitherIds=readingSearch?.flags?.sameRow && /^"\d+"(?: OR "\d+"){1,15}$/.test(readingSearch.query.trim());
    const pattern=failures ? /Timed out|Signal [^·]+|Exit -?\d+/giu : eitherIds ? searchPattern(readingSearch.query,{...readingSearch.flags,wholeWord:true},true) :
      searchPattern(selectedMatch.text,status ? {...readingSearch.flags,wholeWord:true} : readingSearch?.flags || {});
    const bodies=failures ? ".work-command[data-failed] > .work-exit" : status ? ".work-command > .work-exit" :
      work ? /^output:/i.test(readingSearch.query) ? ".work-output" : ".work-command code,.work-output" : ".turn-body,.sent-attachment summary,.sent-attachment pre";
    const groups=[];
    let first=0;
    const rowTerms=eitherIds ? [pattern] : readingSearch?.flags?.sameRow &&
      conversationSearchTerms(readingSearch.query).map(term=>searchPattern(term,readingSearch.flags));
    const matchingRows=new Map(), visitedRows=new Set();
    function includeRow(group) {
      if (!rowTerms) return true;
      const row=group.block.closest("td")?.parentElement;
      if (!row) return false;
      if (!matchingRows.has(row))
        matchingRows.set(row,rowTerms.every(term=>Array.from(row.cells).some(cell=>cell.textContent.search(term)>=0)));
      return matchingRows.get(row);
    }
    const targets=Array.from(article.querySelectorAll(bodies));
    if (work) {
      const order=el=>[undefined,"status","stderr","stdout"].indexOf(el.dataset.stream);
      targets.sort((a,b)=>a.dataset.commandIndex-b.dataset.commandIndex || order(a)-order(b));
    }
    for (const body of targets) {
      for (const group of transcriptMatches(body,pattern,eitherIds || failures)) {
        if (!includeRow(group)) continue;
        if (failures) group.offsets.length=1;
        if (rowTerms) {
          const row=group.block.closest("td").parentElement;
          if (visitedRows.has(row)) continue;
          visitedRows.add(row);
          group.offsets.length=1;
        }
        group.first=first;
        first+=group.offsets.length;
        groups.push(group);
      }
    }
    selectedMatch.groups=groups;
    const quote=by("chatQuoteHit");
    quote.hidden=!groups.length;
    quoteRow.hidden=quoteFields.hidden=true;
    quote.dataset.index=String(index);
    quote.matchParts=undefined;
    const highlights=transcriptHighlights(groups,selectedMatch.text.length);
    // Keep the first term as the navigation anchor. Passive highlights may
    // have different lengths and must not change message counts.
    if (readingSearch?.exchange) {
      const terms=searchPattern(readingSearch.query,readingSearch.flags,true);
      quote.matchParts=[];
      for (const at of readingSearch.exchange) {
        const turn=by("chat").querySelector('article[data-message-index="'+at+'"]');
        for (const body of turn?.querySelectorAll(".turn-body") || [])
          for (const group of transcriptMatches(body,terms,true)) {
            quote.matchParts.push(group);
            for (let i=0;i<group.offsets.length && highlights.size<2000;i++)
              highlights.add(renderedTextRange(group,group.offsets[i],group.lengths[i]));
          }
      }
    } else if (!eitherIds && (readingSearch?.flags?.allWords || readingSearch?.flags?.messageWords)) {
      const terms=new Set((readingSearch.flags.allWords ? conversationSearchTerms(readingSearch.query) : readingSearch.query.trim().split(/\s+/)).slice(1));
      for (const term of terms) {
        const extra=searchPattern(term,readingSearch.flags);
        for (const body of article.querySelectorAll(bodies)) {
          for (const group of transcriptMatches(body,extra)) {
            if (!includeRow(group)) continue;
            for (const offset of group.offsets.slice(0,2000-highlights.size))
              highlights.add(renderedTextRange(group,offset,term.length));
          }
        }
        if (highlights.size>=2000) break;
      }
    }
    CSS.highlights.set("conversation-results",highlights);
    showSearchOccurrence(readingSearch?.occurrence || 0);
  });
  function matchText(container,snippet,projectSearch) {
    if (snippet.exchange) {
      const pattern=searchPattern(projectSearch?.query || filter.value,projectSearch?.flags || searchFlags(),true);
      for (const part of snippet.exchange) {
        const speaker=document.createElement("span");
        speaker.className="exchange-speaker";
        speaker.append(part.role==="user" ? "You · " : "Reply · ");
        if (part.field) {
          speaker.classList.add("exchange-table");
          const fields=[part,...part.cells || []];
          for (const field of fields) {
            if (field!==part) speaker.append(" · ");
            speaker.append(field.field+" · ");
            appendSearchHighlights(speaker,field.prefix+field.match+field.suffix,pattern);
          }
          container.append(speaker);
          continue;
        }
        const prefix=part.prefix.length>7 ? "…"+part.prefix.slice(-7).replace(/^\S+/,"") : part.prefix;
        appendSearchHighlights(speaker,prefix+part.match+part.suffix,pattern);
        container.append(speaker);
      }
      container.title=container.textContent;
      return;
    }
    if (snippet.command) {
      container.append(commandSource(snippet.command,snippet.commandName));
    }
    if (projectSearch) {
      const {query,flags}=projectSearch;
      appendSearchHighlights(container,snippet.prefix+snippet.match+snippet.suffix,searchPattern(query,flags,flags.allWords));
      return;
    }
    const mark = document.createElement("mark");
    mark.textContent = snippet.match;
    if (snippet.prefix && container.classList.contains("side-snippet")) {
      // Only shorten the leading context visually. Keep the original text
      // and its direction when a result gets focus or is expanded.
      const before = document.createElement("span"), text = document.createElement("bdi");
      before.className = "side-snippet-before";
      // Keep the gap on the reading side of the RTL ellipsis box.
      text.textContent = snippet.prefix.trimEnd();
      before.append(text);
      container.append(before,snippet.prefix.slice(text.textContent.length));
    } else container.append(snippet.prefix);
    container.append(mark);
    if (!snippet.occurrences) {
      container.append(snippet.suffix);
      return;
    }
    const pattern=searchPattern(snippet.match);
    let offset=0;
    for (const hit of snippet.suffix.matchAll(pattern)) {
      const other=document.createElement("mark");
      other.textContent=hit[0];
      container.append(snippet.suffix.slice(offset,hit.index),other);
      offset=hit.index+hit[0].length;
    }
    container.append(snippet.suffix.slice(offset));
  }
  function archiveTarget({projectId,folder,treeId,sessionId}) { return {projectId,folder,treeId,sessionId}; }
  function openArchive(group,hit,projectSearch) {
    const dialog = by("archiveReader"), messages = by("archiveReaderMessages"), status = by("archiveReaderStatus");
    const earlier = by("archiveReaderEarlier"), newer = by("archiveReaderNewer");
    const target = archiveTarget(group);
    const reading = {};
    dialog.reading = reading;
    const previous=by("archivePreviousMatch"), next=by("archiveNextMatch"), restore=by("archiveRestore");
    const find=by("archiveFindToggle"), input=by("archiveQuery"), closeFind=by("archiveFindClose");
    const positionLabel=by("archiveMatchPosition"), panel=by("archiveMatches");
    const returnHit=by("archiveReturn"), recovery=by("archiveRecover");
    returnHit.hidden=recovery.hidden=true;
    const query=group.reference ? "" : projectSearch?.query ?? filter.value.trim();
    const options=by("archiveSearchOptions"), whole=by("archiveWholeWord"), words=by("archiveAllWords");
    const globalFlags=projectSearch?.flags || searchFlags();
    const matchIn=projectSearch ? projectSearch.flags?.matchIn || "all" : chatMatch.value;
    const globalPattern=query && searchPattern(query,globalFlags,globalFlags.allWords || globalFlags.messageWords || matchIn==="turn");
    const pageFor=entry=>[undefined,(entry.snippet.exchange?.at(-1)?.index ?? entry.index)+1];
    const partial=by("archivePartial"), back=by("archiveBack"), list=by("archiveHits");
    const summary=by("archiveSummary"), remove=by("archiveRemove"), toggle=by("archiveOptionsToggle");
    summary.hidden=remove.hidden=toggle.hidden=list.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    toggle.onclick=()=>toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded")!=="true"));
    partial.hidden=back.hidden=by("archiveClear").hidden=true;
    back.textContent=query && hit ? projectSearch ? "Back to project match" : "Back to search match" : "Back to reading position";
    if (query && hit) back.textContent+=" · “"+query+"”";
    back.title=back.textContent;
    let required=[], anchor, listed;
    const nextWord=by("archiveNextWord"), splitTerms=by("archiveSplitTerms");
    const previousWord=by("archivePreviousWord"), either=by("archiveEither"), copyMatch=by("archiveCopyMatch");
    const phraseSwitch=by("archivePhrase");
    let alternatives="",exactPhrase="";
    phraseSwitch.hidden=either.hidden=previousWord.hidden=nextWord.hidden=copyMatch.hidden=splitTerms.hidden=true;
    const speaker=entry=>entry.role==="user" ? "You" : "CodeFactory";
    const turnLabel=entry=>entry.turn ? "Turn "+entry.turn : "Message "+(entry.index+1);
    list.onchange=()=>{
      if (busy) return;
      index=list.selectedIndex;
      occurrence=0;
      wrap.textContent="";
      const entry=matches[index];
      if (!marks.has(entry.index)) void read(saved ? [entry.before] : pageFor(entry));
      else showMatch();
    };
    const who=by("archiveSpeaker"), active=by("archiveActive");
    const copied=by("archiveCopyStatus");
    let lastCopy,copyTimer,copySequence=0;
    copied.textContent="";
    active.hidden=true;
    function summarizeOptions() {
      active.replaceChildren();
      for (const [label,control] of [["All words",words],["Whole word",whole],[who.selectedOptions[0].textContent,who]]) {
        if (control===who ? who.value==="all" : !control.checked) continue;
        const remove=button(label+" ×",()=>{
          if (control===who) who.value="all"; else control.checked=false;
          input.oninput();
          input.focus();
        });
        remove.className="side-small";
        remove.setAttribute("aria-label","Remove "+label);
        active.append(remove);
      }
      active.hidden=input.hidden || !active.childElementCount;
    }
    const current=()=>dialog.open && dialog.reading===reading;
    const fetchPage=before=>api.organizeConversation({...target,action:"readArchive",before});
    const more=()=>!projectSearch && !saved && searchResult?.groups.at(-1)===group && searchResult.continuation;
    // Search pages arrive newest first. Leave sidebar order alone while
    // navigating the archive in the order the messages appear on screen.
    const ordered=()=>group.matches.toSorted((a,b)=>a.index-b.index);
    let pattern=globalPattern, matches=ordered(), saved, displayed, timer, generation=0;
    let index=matches.indexOf(hit), occurrence=0, busy=false;
    const wrap=by("archiveWrap");
    wrap.textContent="";
    const marks=new Map();
    function setDisabled(control,disabled) {
      // Disabling a focused button drops focus outside the modal. Keep F3,
      // Ctrl+F and Escape routed to this reader while changing pages.
      if (disabled && document.activeElement===control)
        (input.hidden ? messages : input).focus({preventScroll:true});
      control.disabled=disabled;
    }
    const selectedMark=()=>{
      const hit=matches[index];
      return marks.get(hit?.index)?.[hit?.preferred ?? occurrence];
    };
    function revealMatch() {
      returnHit.hidden=true;
      selectedMark()?.scrollIntoView({block:"center"});
    }
    const resize=new ResizeObserver(()=>{
      if (current() && !busy && returnHit.hidden) revealMatch();
    });
    resize.observe(messages);
    messages.onscroll=()=>{
      const mark=selectedMark()?.getBoundingClientRect(), box=messages.getBoundingClientRect();
      returnHit.hidden=!mark || mark.top>=box.top && mark.bottom<=box.bottom;
    };
    returnHit.onclick=()=>{
      messages.focus({preventScroll:true});
      revealMatch();
    };
    function showMatch() {
      const match=matches[index], total=matchCount(matches);
      const position=match ? matchCount(matches.slice(0,index))+occurrence+1 : 0;
      panel.hidden=!total && !saved;
      list.hidden=!matches.length;
      if (listed!==matches || list.options.length!==matches.length) {
        listed=matches;
        list.replaceChildren(...matches.map((entry,i)=>{
          const s=entry.snippet, n=entry.termCount || s.occurrences || 1;
          const excerpt=(entry.excerpt ?? [s.prefix,s.match,s.suffix].join("")).replace(/\s+/g," ").trim().slice(0,90);
          return new Option(turnLabel(entry)+" · "+(entry.exchange ? "Entire turn" : speaker(entry))+" · "+n+(n===1?" hit":" hits")+" · "+excerpt,String(i));
        }));
      }
      list.selectedIndex=index;
      list.title=list.selectedOptions[0]?.textContent || "Matching messages";
      const activeCount=Number(whole.checked)+Number(words.checked)+Number(who.value!=="all");
      toggle.textContent="Options"+(activeCount ? " · "+activeCount : "");
      const grouped=!!(saved && (required.length || match?.exchange));
      previousWord.hidden=nextWord.hidden=!match?.exchange || match.termCount<2;
      if (!nextWord.hidden) {
        const words=match.fragments.flatMap(part=>Array.from({length:part.count},(_,i)=>({index:part.index,offset:i})));
        const current=words.findIndex(part=>part.index===match.index && part.offset===match.preferred);
        nextWord.textContent="Next occurrence · "+(current+1)+" of "+words.length+" →";
        previousWord.onclick=()=>nextWord.onclick({shiftKey:true});
        nextWord.onclick=event=>{
          if (busy) return;
          const part=words[(current+(event.shiftKey ? -1 : 1)+words.length)%words.length];
          match.index=part.index;
          match.preferred=part.offset;
          if (!marks.has(match.index)) void read([match.index+1]); else showMatch();
        };
      }
      if (position && grouped) {
        const count=match.exchange ? match.termCount : marks.get(match.index)?.length || 0;
        positionLabel.textContent=(match.exchange ? "Turn "+match.turn+" · "+position+" of "+total : total===1 ? "1 message" : "Message "+position+" of "+total)+
          " · "+count+" occurrence"+(count===1 ? "" : "s");
      } else if (position) positionLabel.textContent="Match "+position+" of "+total+(more()?" loaded":"");
      else if (saved) positionLabel.textContent=pattern ? "No matches" : "";
      else positionLabel.textContent=total+" message match"+(total===1?"":"es");
      if (match?.exchange) {
        const hits=matches.reduce((count,row)=>count+row.termCount,0);
        positionLabel.textContent+=" · "+hits+" hit"+(hits===1 ? "" : "s")+" in "+total+" turn"+(total===1 ? "" : "s");
      }
      const entry=match && displayed?.page.entries.find(row=>row.index===match.index);
      copyMatch.hidden=!entry;
      copyMatch.onclick=null;
      if (entry) {
        const label="Copy matching "+(entry.role==="user" ? "prompt" : "reply");
        const active=Array.from(entry.text.matchAll(pattern))[match.preferred ?? occurrence];
        const from=Math.max(0,(active?.index ?? 0)-12), end=Math.min(entry.text.length,from+Math.max(34,12+(active?.[0]?.length ?? 0)));
        const preview=(from ? "…" : "")+entry.text.slice(from,end).replace(/\s+/g," ").trim()+(end<entry.text.length ? "…" : "");
        copyMatch.textContent=label+" in full · "+preview;
        copyMatch.title=copyMatch.textContent;
        copyMatch.onclick=async()=>{
          if (busy) return;
          try {
            await api.copyText(entry.text);
            if (current()) copied.textContent="Copied "+speaker(entry)+" · "+turnLabel(entry);
          } catch (error) {
            if (current()) copied.textContent=errorText(error);
          }
        };
      }
      previous.title=(grouped ? "Previous matching message" : "Previous match")+" (Shift+F3)";
      next.title=(grouped ? "Next matching message" : "Next match")+" (F3)";
      setDisabled(previous,busy || (!more() && total<2) || !position);
      setDisabled(next,busy || (!more() && (total===0 || total===1 && !!position)));
      messages.querySelector("mark[aria-current]")?.removeAttribute("aria-current");
      const fragments=by("archiveFragments");
      fragments.replaceChildren();
      fragments.hidden=!match?.fragments?.length || match.fragments.length<2;
      if (!fragments.hidden) for (const fragment of match.fragments) {
        const jump=button(speaker(fragment)+" · "+fragment.text,()=>{
          if (busy) return;
          match.index=fragment.index;
          match.preferred=fragment.preferred;
          if (!marks.has(match.index)) void read([match.index+1]); else showMatch();
        });
        jump.className="side-small";
        if (match.index===fragment.index) jump.setAttribute("aria-current","true");
        fragments.append(jump);
      }
      const mark=selectedMark();
      mark?.setAttribute("aria-current","true");
      revealMatch();
    }
    function loading(value) {
      busy=value;
      setDisabled(find,value && !saved);
      for (const control of [earlier,newer,restore,list]) setDisabled(control,value);
      if (value) for (const control of [previous,next]) setDisabled(control,true);
      else showMatch();
    }
    async function step(direction) {
      if (busy) return;
      wrap.textContent="";
      const selected=matches[index];
      const nextOffset=occurrence+direction;
      if (selected && nextOffset>=0 && nextOffset<(selected.snippet.occurrences || 1)) occurrence=nextOffset;
      else {
        while (more() && ((direction<0 && index===0) || (direction>0 && index===matches.length-1))) {
          const cursor=more();
          loading(true);
          await loadSearchPage(searchTicket,query,cursor);
          if (!current()) return;
          matches=ordered();
          index=matches.indexOf(selected);
          loading(false);
          if (cursor===more()) { status.textContent="Could not load more matches. Try again."; return; }
        }
        const destination=(index+direction+matches.length)%matches.length;
        const item=matches[destination];
        if (!item) return;
        if (selected && destination!==index+direction)
          wrap.textContent=direction>0 ? "Wrapped to start" : "Wrapped to end";
        index=destination;
        occurrence=direction>0 ? 0 : (item.snippet.occurrences || 1)-1;
      }
      const entry=matches[index];
      if (!marks.has(entry.index)) return read(saved ? [entry.before] : pageFor(entry));
      showMatch();
    }
    // Keep the sidebar query, its continuation and the reader's original page intact.
    // Keep bounded excerpts and page cursors rather than retaining every full message.
    async function scan(ticket) {
      if (!current() || ticket!==generation) return;
      const hits=[];
      const loose={matchCase:globalFlags.matchCase};
      const term=input.value.trim();
      const parts=whole.checked && (words.checked ? conversationSearchTerms(term) : [term]).map(word=>searchPattern(word,loose));
      const phrase=required.length>1 && !term.includes('"') && searchPattern(term,{...loose,wholeWord:whole.checked});
      const alternative=!words.checked && /\s/.test(term) ? term.split(/\s+/).map(word=>searchPattern(word,{...loose,wholeWord:whole.checked})) : [];
      let before, phraseCount=0, wordCount=0, partialCount=0, otherRole=0, together=0, combined=0, exchange;
      const inTurn=who.value==="turn";
      const across=required.length ? required : [pattern], locations=new Map();
      const labels=conversationSearchTerms(term);
      function finishTurn() {
        if (exchange?.found.size!==across.length) return;
        const {found,strong,phrases,...hit}=exchange;
        phraseCount+=phrases || 0;
        wordCount+=hit.termCount;
        if (hit.fragments.length>1) hit.excerpt=hit.fragments.map(fragment=>speaker(fragment)+" · "+fragment.text).join(" / ");
        hits.push(hit);
      }
      try {
        do {
          // Load earlier prepends to the visible transcript. Reusing that
          // combined view as a single page would count newer hits twice.
          const cached=saved.displayed;
          const page=cached.pages.length===1 && before===cached.pages[0] ? cached.page : await fetchPage(before);
          if (!current() || ticket!==generation) return;
          for (const entry of page.entries.toReversed()) {
            // Descending pages can split a question and reply. Keep offsets, never full turns.
            if (inTurn) {
              if (!exchange || !entry.turn || exchange.turn!==entry.turn) {
                finishTurn();
                exchange={turn:entry.turn,before:entry.index+1,snippet:{occurrences:1},termCount:0,exchange:true,fragments:[],found:new Set()};
              }
              const first=entry.text.search(pattern);
              if (first>=0) {
                let foundHere=0;
                across.forEach((term,i)=>{
                  if (entry.text.search(term)<0) return;
                  foundHere++;
                  exchange.found.add(i);
                  if (!locations.has(i)) {
                    const at=entry.text.search(term);
                    const text=entry.text.slice(Math.max(0,at-24),at+76);
                    locations.set(i,{index:entry.index,turn:turnLabel(entry),number:entry.turn,text});
                  }
                });
                const start=phrase ? entry.text.search(phrase) : -1;
                const at=start>=0 ? start : first;
                const offsets=Array.from(entry.text.matchAll(pattern),match=>match.index);
                const preferred=Math.max(0,offsets.indexOf(at));
                const boundary=entry.text.lastIndexOf(" ",Math.max(0,at-20));
                const from=at<=20 ? 0 : boundary>=0 && at-boundary<=35 ? boundary+1 : at;
                const end=Math.min(entry.text.length,at+54);
                const text=(from ? "…" : "")+entry.text.slice(from,end).replace(/\s+/g," ").trim()+(end<entry.text.length ? "…" : "");
                const fragment={index:entry.index,role:entry.role,text,preferred,count:offsets.length};
                if (!exchange.fragments.some(part=>part.role===entry.role)) exchange.fragments.unshift(fragment);
                exchange.termCount+=offsets.length;
                if (phrase) exchange.phrases=(exchange.phrases || 0)+Array.from(entry.text.matchAll(phrase)).length;
                const strength=start>=0 ? across.length+1 : foundHere;
                if ((exchange.strong || 0)<=strength) {
                  exchange.index=entry.index;
                  exchange.preferred=preferred;
                  exchange.role=entry.role;
                  exchange.excerpt=text;
                  exchange.strong=strength;
                }
              }
              continue;
            }
            let occurrences=0;
            if (required.length) occurrences=Number(required.every(term=>entry.text.search(term)>=0));
            else for (const _ of entry.text.matchAll(pattern)) occurrences++;
            if (who.value!=="all" && who.value!==entry.role) {
              if (occurrences) otherRole++;
              else if (alternative.length && alternative.every(re=>entry.text.search(re)>=0)) combined++;
              continue;
            }
            if (!occurrences && alternative.length && alternative.every(re=>entry.text.search(re)>=0)) together++;
            if (occurrences) {
              const start=Math.max(0,entry.text.search(pattern)-24);
              const termCount=required.length ? [...entry.text.matchAll(pattern)].length : occurrences;
              if (phrase) phraseCount+=Array.from(entry.text.matchAll(phrase)).length;
              wordCount+=termCount;
              hits.push({index:entry.index,role:entry.role,turn:entry.turn,before,snippet:{occurrences},termCount,
                excerpt:(start ? "…" : "")+entry.text.slice(start,start+90)});
            }
            else if (parts && parts.every(pattern=>entry.text.search(pattern)>=0)) partialCount++;
          }
          before=page.before;
        } while (before!=null);
        if (inTurn) finishTurn();
        if (inTurn && !hits.length && locations.size===across.length && across.length>1) {
          splitTerms.hidden=false;
          splitTerms.replaceChildren("Terms are in different turns");
          for (const [i,location] of [...locations].sort(([a],[b])=>a-b)) {
            const jump=button(labels[i]+" · "+location.turn,()=>{
              if (busy) return;
              void read([location.index+1]).then(()=>{
                if (ticket===generation) marks.get(location.index)?.[0]?.scrollIntoView({block:"center"});
              });
            });
            jump.className="side-small";
            splitTerms.append(jump);
          }
          const pair=[...locations.values()].sort((a,b)=>a.index-b.index);
          if (pair.length===2 && pair[0].number && pair[1].number===pair[0].number+1) {
            const details=document.createElement("details"), caption=document.createElement("summary");
            caption.textContent="Compare adjacent turns";
            details.append(caption);
            for (const part of pair) {
              const line=document.createElement("div");
              line.append(part.turn+" · ");
              let offset=0;
              for (const hit of part.text.matchAll(pattern)) {
                const mark=document.createElement("mark");
                mark.textContent=hit[0];
                line.append(part.text.slice(offset,hit.index),mark);
                offset=hit.index+hit[0].length;
              }
              line.append(part.text.slice(offset));
              details.append(line);
            }
            splitTerms.append(details);
          }
        }
        recovery.hidden=!!hits.length || !otherRole && !together && !combined || input.hidden;
        if (!recovery.hidden) {
          const role=who.value==="user" ? "assistant" : "user";
          const speakerLabel=role==="assistant" ? "Replies" : "My prompts";
          const caption=otherRole ? speakerLabel : together ? "All words" : speakerLabel+" + All words";
          const count=otherRole || together || combined;
          recovery.textContent=caption+" · "+count+(count===1 ? " message" : " messages");
          recovery.onclick=()=>{
            if (otherRole || !together) who.value=role;
            if (!otherRole) words.checked=true;
            input.oninput();
            input.focus();
          };
        }
        partial.hidden=!!hits.length || !partialCount || input.hidden;
        partial.textContent="Include partial matches ("+partialCount+" message"+(partialCount===1 ? "" : "s")+")";
        phraseSwitch.hidden=!exactPhrase && !(phraseCount && phraseCount<wordCount);
        phraseSwitch.textContent=exactPhrase ? "Back to all words" : "Exact phrase · "+phraseCount;
        phraseSwitch.onclick=()=>{
          exactPhrase=exactPhrase ? "" : term;
          input.oninput();
        };
        matches=hits.reverse();
        if (matches.length) {
          const preserved=matches.findIndex(match=>match.index===anchor.message);
          index=Math.max(0,preserved);
          if (preserved>=0) occurrence=Math.min(anchor.occurrence,matches[index].snippet.occurrences-1);
          await read([matches[index].before]);
        } else loading(false);
      } catch (error) {
        if (!current() || ticket!==generation) return;
        loading(false);
        positionLabel.textContent="Search incomplete";
        status.textContent=errorText(error);
      }
    }
    const clear=by("archiveClear");
    clear.onclick=()=>{
      input.value="";
      input.oninput();
      input.focus();
    };
    partial.onclick=()=>{whole.checked=false;input.oninput();input.focus();};
    who.onchange=whole.onchange=words.onchange=()=>input.oninput();
    input.oninput=()=>{
      summarizeOptions();
      if (matches[index]) anchor={message:matches[index].index,occurrence};
      wrap.textContent="";
      phraseSwitch.hidden=either.hidden=copyMatch.hidden=previousWord.hidden=nextWord.hidden=splitTerms.hidden=recovery.hidden=partial.hidden=true;
      clear.hidden=!input.value || input.hidden;
      by("archiveFragments").hidden=true;
      const ticket=++generation;
      clearTimeout(timer);
      matches=[];
      index=-1;
      occurrence=0;
      pattern=null;
      if (displayed.page!==saved.displayed.page || marks.size) {
        render(saved.displayed.page,saved.displayed.pages);
      }
      messages.scrollTop=saved.top;
      status.textContent="";
      const term=input.value.trim();
      if (term!==alternatives) alternatives="";
      if (exactPhrase!==term || !(words.checked || who.value==="turn")) exactPhrase="";
      if (!term) return loading(false);
      const flags={wholeWord:whole.checked,matchCase:globalFlags.matchCase,allWords:true};
      const split=!exactPhrase && (words.checked || who.value==="turn") && /[\s"]/.test(term);
      required=split ? conversationSearchTerms(term).map(word=>searchPattern(word,flags)) : [];
      pattern=searchPattern(term,flags,split);
      const choices=term.split(/\s+or\s+/i);
      if (choices.length===2 && !term.includes('"')) {
        either.hidden=false;
        either.textContent=alternatives ? "Use literal query" : "Either term";
        either.onclick=()=>{
          alternatives=alternatives ? "" : term;
          input.oninput();
        };
        if (alternatives) {
          pattern=new RegExp(choices.map(word=>searchPattern(word,flags).source).join("|"),pattern.flags);
          required=[];
        }
      }
      loading(true);
      positionLabel.textContent="Searching…";
      timer=setTimeout(()=>void scan(ticket),140);
    };
    function openFind() {
      if (!saved) {
        if (busy || !displayed) return;
        saved={displayed,index,occurrence,message:matches[index]?.index,follow:returnHit.hidden,
          top:messages.scrollTop,outer:dialog.scrollTop,focus:document.activeElement};
        earlier.hidden=newer.hidden=true;
        anchor=saved;
        who.value=matchIn==="user" || matchIn==="assistant" ? matchIn : "all";
        whole.checked=!!globalFlags.wholeWord;
        words.checked=!!(globalFlags.allWords || globalFlags.messageWords);
        panel.hidden=input.hidden=closeFind.hidden=options.hidden=back.hidden=false;
        find.setAttribute("aria-expanded","true");
        input.value=index>=0 ? query : "";
        input.oninput();
      } else if (input.hidden) {
        input.hidden=closeFind.hidden=options.hidden=false;
        earlier.hidden=newer.hidden=true;
        clear.hidden=!input.value;
        find.setAttribute("aria-expanded","true");
        if (!matches.length) input.oninput();
      }
      summary.hidden=remove.hidden=true;
      either.hidden=!/\s+or\s+/i.test(input.value) || input.value.includes('"');
      toggle.hidden=false;
      summarizeOptions();
      input.focus();
      input.select();
    }
    function endFind() {
      ++generation;
      clearTimeout(timer);
      const {displayed:original,top,outer,focus,follow}=saved;
      index=saved.index;
      occurrence=saved.occurrence;
      saved=undefined;
      alternatives="";
      phraseSwitch.hidden=either.hidden=splitTerms.hidden=recovery.hidden=active.hidden=summary.hidden=remove.hidden=toggle.hidden=true;
      pattern=globalPattern;
      matches=ordered();
      wrap.textContent="";
      input.hidden=closeFind.hidden=options.hidden=partial.hidden=clear.hidden=back.hidden=true;
      find.setAttribute("aria-expanded","false");
      render(original.page,original.pages);
      loading(false);
      messages.scrollTop=top;
      dialog.scrollTop=outer;
      focus.focus({preventScroll:true});
      if (follow && selectedMark()) requestAnimationFrame(()=>{if (current() && !saved) revealMatch();});
    }
    summary.onclick=openFind;
    remove.onclick=()=>{openFind();clear.click();};
    function keepPassage() {
      if (!input.value.trim()) return endFind();
      summary.hidden=remove.hidden=false;
      toggle.hidden=active.hidden=true;
      const flags=[who.value!=="all" && who.selectedOptions[0].textContent,words.checked && "All words",whole.checked && "Whole word",globalFlags.matchCase && "Match case"];
      summary.textContent=["Find · “"+input.value.trim()+"”",alternatives && "Either term",...flags].filter(Boolean).join(" · ");
      summary.title="Edit "+summary.textContent;
      either.hidden=splitTerms.hidden=recovery.hidden=input.hidden=closeFind.hidden=options.hidden=partial.hidden=clear.hidden=true;
      find.setAttribute("aria-expanded","false");
      earlier.hidden=displayed.page.before==null;
      newer.hidden=displayed.pages.length===1;
      messages.focus({preventScroll:true});
    }
    find.onclick=()=>input.hidden ? openFind() : keepPassage();
    closeFind.onclick=keepPassage;
    back.onclick=endFind;
    previous.onclick=()=>step(-1);
    next.onclick=()=>step(1);
    dialog.onkeydown=event=>{
      if (event.isComposing) return;
      if (event.altKey && event.key==="Enter" && !nextWord.hidden) {
        event.preventDefault();
        nextWord.dispatchEvent(new MouseEvent("click",{shiftKey:event.shiftKey}));
        return;
      }
      if (event.altKey) return;
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey || event.key.toLowerCase()!=="f") return;
        event.preventDefault();
        event.stopPropagation();
        return openFind();
      }
      if (saved && event.key==="Escape") {
        event.preventDefault();
        event.stopPropagation();
        return endFind();
      }
      if (event.key!=="F3" && !(event.key==="Enter" && event.target===input)) return;
      event.preventDefault();
      event.stopPropagation();
      (event.shiftKey ? previous : next).click();
    };
    restore.onclick=async()=>{
      const selected=matches[index], marker=messages.querySelector("mark[aria-current]")?.textContent;
      loading(true);
      try {
        await api.organizeConversation({...target,action:"restore"});
        by("sideOrganizeStatus").textContent="Restored "+(group.title || "conversation")+".";
        if (current()) {
          dialog.close();
          by("restorePassage")?.remove();
          if (selected && marker) {
            const row=document.createElement("div");
            row.id="restorePassage";
            row.className="project-search-options";
            row.append("Restored · "+turnLabel(selected)+" · “"+marker+"”");
            const open=openInTab=>{
              api.postMessage({type:group.projectId ? "openProject" : "openSidebarConversation",id:group.projectId,
                folder:group.folder,treeId:group.treeId,sessionId:group.sessionId,focusIndex:selected.index,focusText:marker,openInTab});
              row.remove();
            };
            row.append(button("Open restored chat",()=>open(false)),button("Open in new tab",()=>open(true)),button("Dismiss",()=>row.remove()));
            (projectSearch ? by("projectChatSearch") : query ? by("sideSessionEmpty") : by("sideOrganizeStatus")).after(row);
          }
          (projectSearch ? by("projectChatSearch") : query ? filter : by("sideFilterToggle")).focus({preventScroll:true});
        }
        if (projectSearch) await projectSearch.refresh();
        else if (query) updateSearch();
        else await hierarchy.refresh();
      } catch (error) {
        if (current()) { status.textContent=errorText(error); loading(false); }
      }
    };
    panel.hidden=input.hidden=closeFind.hidden=options.hidden=find.disabled=true;
    find.setAttribute("aria-expanded","false");
    const selectedSource=()=>{
      const selection=getSelection();
      if (!selection || selection.isCollapsed) return;
      const body=selection.anchorNode?.parentElement?.closest("p");
      if (body && messages.contains(body) && body.contains(selection.focusNode))
        return {article:body.closest("article"),text:selection.toString()};
    };
    const syncSelection=()=>{
      const source=selectedSource();
      for (const action of messages.querySelectorAll(".archive-selection"))
        action.hidden=action.closest("article")!==source?.article;
    };
    document.addEventListener("selectionchange",syncSelection);
    dialog.onclose=()=>{
      if (current()) return;
      document.removeEventListener("selectionchange",syncSelection);
      resize.disconnect();
      messages.onscroll=null;
      clearTimeout(timer);
      clearTimeout(copyTimer);
      saved=displayed=undefined;
      matches=[];
      marks.clear();
      input.value="";
      messages.replaceChildren();
    };
    by("archiveReaderTitle").textContent = group.title || "Untitled conversation";
    const path=by("archivePath"), location=by("archiveReaderLocation");
    path.open=false;
    const folder=group.folderLabel || group.folder?.split(/[\\/]/).filter(Boolean).at(-1) || group.folder;
    const describeArchive=range=>["Archived · Read only",range,group.projectName,folder,group.treeLabel].filter(Boolean).join(" · ");
    location.textContent=describeArchive();
    location.title=path.querySelector("code").textContent=group.folder || "";
    messages.replaceChildren();
    earlier.hidden = newer.hidden = true;
    dialog.showModal();
    const pagePositions=new Map();
    async function read(pages,paging=false,focusIndex) {
      if (paging) pagePositions.set(displayed.pages.at(-1),{
        top:messages.scrollTop,first:displayed.page.entries[0]?.index
      });
      const ticket=++generation;
      loading(true);
      status.textContent = "Loading messages…";
      try {
        let page = await fetchPage(pages.at(-1));
        if (!current() || ticket!==generation) return;
        // A message link can point outside the latest page. Fetch the
        // cited page directly and keep the latest page reachable.
        if (focusIndex!==undefined && page.before!=null && focusIndex<page.before) {
          pages=[undefined,focusIndex+1];
          page=await fetchPage(pages.at(-1));
        }
        if (current() && ticket===generation) {
          // Keep the passage under the reader's eyes as older turns arrive.
          // A jump to a search hit still requests only the page containing it.
          if (paging && pages.length>displayed.pages.length && displayed.page.entries.length) {
            const anchor=messages.querySelector(".archive-message-header").offsetTop-messages.scrollTop;
            const first=displayed.page.entries[0].index;
            const prefix=page.entries.filter(entry=>entry.index<first);
            render({...page,entries:[...prefix,...displayed.page.entries]},pages);
            messages.scrollTop=messages.children[prefix.length].querySelector(".archive-message-header").offsetTop-anchor;
          } else {
            const previous=paging && pagePositions.get(pages.at(-1));
            const offset=previous ? displayed.page.entries.findIndex(entry=>entry.index===previous.first) : -1;
            render(offset>0 ? {...page,entries:displayed.page.entries.slice(offset)} : page,pages);
            if (previous) messages.scrollTop=previous.top;
            if (focusIndex!==undefined) {
              const article=messages.children[page.entries.findIndex(entry=>entry.index===focusIndex)];
              if (!article) status.textContent="The cited message is unavailable.";
              else {
                article.tabIndex=-1;
                article.focus({preventScroll:true});
                article.scrollIntoView({block:"start"});
              }
            }
          }
        }
      } catch (error) {
        if (current() && ticket===generation) status.textContent = errorText(error);
      } finally {
        if (current() && ticket===generation) loading(false);
      }
    }
    function render(page,pages) {
      displayed={page,pages};
      const first=page.entries[0], last=page.entries.at(-1);
      const range=first?.turn && last.turn ? (first.turn===last.turn ? turnLabel(first) : "Turns "+first.turn+"–"+last.turn) : "";
      location.textContent=describeArchive(range);
      // Page cursors are journal offsets, not counts of visible messages.
      // A partial turn can start with an answer from the previous page.
      const remaining=first?.role==="user" && first.turn>1 ? first.turn-1 : 0;
      earlier.textContent=remaining ? "Load earlier · "+remaining+" turn"+(remaining===1 ? "" : "s")+" left" : "Load earlier";
      const fragment = document.createDocumentFragment();
      marks.clear();
      let previousTurn;
      for (const entry of page.entries) {
        const article = document.createElement("article"), author = document.createElement("strong"), body = document.createElement("p");
        author.textContent=speaker(entry);
        article.classList.toggle("archive-user",entry.role==="user");
        const feedback=document.createElement("span");
        feedback.setAttribute("role","status");
        feedback.className="archive-copy-feedback";
        async function copyArchive(includeTurn,excerpt=entry.text) {
          const source=[group.projectName || folder || "Project",by("archiveReaderTitle").textContent,turnLabel(entry)];
          const ticket=++copySequence;
          let success=true;
          try {
            if (includeTurn) {
              const start=entry.index-Number(entry.role==="assistant");
              const entries=page.entries.some(item=>item.index===start) && page.entries.some(item=>item.index===start+1)
                ? page.entries : (await fetchPage(start+2)).entries;
              if (!current() || ticket!==copySequence) return;
              const pair=entries.filter(item=>item.turn===entry.turn && item.index>=start && item.index<=start+1);
              if (pair.length!==2 || pair[0].role!=="user" || pair[1].role!=="assistant") {
                feedback.textContent="No complete exchange. Copy this message instead.";
                return;
              }
              await api.copyText(source.join(" · ")+"\n"+pair.map(item=>speaker(item)+": "+item.text).join("\n\n"));
            } else await api.copyText([...source,speaker(entry)].join(" · ")+"\n"+excerpt);
          }
          catch { success=false; }
          if (!current() || ticket!==copySequence) return;
          if (lastCopy) lastCopy.textContent="";
          clearTimeout(copyTimer);
          lastCopy=feedback;
          feedback.textContent=success ? (includeTurn ? "Turn copied" : "Copied with source") : "Could not copy · Retry";
          copied.textContent=success ? "Copied · "+(includeTurn ? "" : speaker(entry)+" · ")+turnLabel(entry) : "";
          copyTimer=setTimeout(()=>{
            if (!current() || ticket!==copySequence) return;
            feedback.textContent="";
            copied.textContent="";
          },3200);
        }
        if (!entry.turn || previousTurn!==entry.turn) {
          const heading=document.createElement("div"), exchange=button("Copy turn",()=>copyArchive(true));
          heading.className="archive-turn-heading";
          exchange.className="side-small";
          heading.append(turnLabel(entry),exchange);
          article.append(heading);
        }
        previousTurn=entry.turn;
        const copy=button("",()=>copyArchive(false));
        copy.className="archive-copy";
        copy.setAttribute("aria-label","Copy with source");
        copy.title="Copy "+speaker(entry)+" message with source";
        copy.append(sidebarGlyph("icon-copy"));
        copy.addEventListener("blur",()=>{feedback.textContent="";});
        const found=[];
        let offset=0;
        // A local Find scans the entire archive. Sidebar matches honor its speaker filter.
        const eligible=saved && who.value==="turn" ? matches.some(row=>row.turn===entry.turn) :
          saved ? (who.value==="all" || who.value===entry.role) && required.every(term=>entry.text.search(term)>=0) :
          matchIn==="turn" ? matches.some(row=>row.snippet.exchange?.some(item=>item.index===entry.index)) :
          globalFlags.allWords || globalFlags.messageWords ? matches.some(row=>row.index===entry.index) :
          matchIn==="all" || matchIn===entry.role;
        const anchors=!saved && globalFlags.sameRow &&
          new Set(matches.find(row=>row.index===entry.index)?.snippet.rowAnchors);
        for (const match of pattern && eligible ? entry.text.matchAll(pattern) : []) {
          const mark=document.createElement("mark");
          mark.textContent=match[0];
          body.append(entry.text.slice(offset,match.index),mark);
          offset=match.index+match[0].length;
          if (!anchors || anchors.has(match.index)) found.push(mark);
        }
        body.append(entry.text.slice(offset));
        if (found.length) marks.set(entry.index,found);
        const header=document.createElement("div");
        header.className="archive-message-header";
        const selection=button("Copy selection with source",()=>{
          const source=selectedSource();
          if (source?.article===article) void copyArchive(false,source.text);
        });
        selection.className="side-small archive-selection";
        selection.hidden=true;
        selection.onmousedown=event=>event.preventDefault();
        header.append(author,copy,selection,feedback);
        const message=document.createElement("div");
        message.className="archive-bubble";
        message.append(header,body);
        article.append(message);
        fragment.append(article);
      }
      messages.replaceChildren(fragment);
      status.textContent = page.entries.length ? "" : "No messages in this conversation.";
      earlier.hidden = !input.hidden || page.before == null;
      newer.hidden = !input.hidden || pages.length === 1;
      earlier.onclick = () => void read([...pages,page.before],true);
      newer.textContent = index>=0 && pages.length === 2 ? "Latest messages" : "Newer messages";
      newer.onclick = () => void read(pages.slice(0,-1),true);
      messages.scrollTop = 0;
    }
    void read(hit ? pageFor(hit) : [undefined],false,group.focusIndex);
  }
  // Snippets can contain several occurrences. Pick one while navigating and
  // keep every other mark as an underline, even when the group is expanded.
  function updateSidebarMatch() {
    searchResults.querySelector("mark[data-current]")?.removeAttribute("data-current");
    const active = searchResults.querySelector(".side-match[aria-current]");
    const sources=searchResults.querySelectorAll(".command-stream-hits button");
    if (readingSearch) {
      const current=Array.from(sources).find(button=>button.dataset.key===readingSearch.group+"."+readingSearch.index &&
        readingSearch.occurrence>=Number(button.dataset.start) && readingSearch.occurrence<Number(button.dataset.end));
      if (current) selectedSource=current.dataset.key+"."+current.dataset.start;
    }
    for (const button of sources) {
      if (button.dataset.key+"."+button.dataset.start===selectedSource) button.setAttribute("aria-current","true");
      else button.removeAttribute("aria-current");
    }
    // Opening a source resumes the chat and can rebuild the list after the
    // transcript has already painted its selected occurrence.
    if (active && readingSearch && selectedMatch?.preview) {
      const current=active.querySelector(".side-snippet");
      if (current) {
        const {label,before,match,after}=selectedMatch.preview;
        const mark=document.createElement("mark");
        mark.textContent=match;
        mark.setAttribute("data-current","");
        if (selectedMatch.preview.command) {
          current.replaceChildren(commandSource(label),before.slice(-12),mark,after);
        } else current.replaceChildren(label,before,mark,after);
        active.title=current.textContent;
        return;
      }
    }
    const source = active?.classList.contains("side-match-jump") ? active.closest("li").querySelector(".side-match-heading") : active;
    const mark = source && !source.closest("[hidden]") ?
      source.querySelectorAll("mark")[readingSearch?.occurrence || 0] : readingSearch ? null : searchResults.querySelector("mark");
    mark?.setAttribute("data-current","");
  }
  const expandedRepeats=new Set();
  let refinedScroll, expandedQuery;
  const speakerMark=document.querySelector("#workspaceSidebar .side-brandmark");
  // Keep the journal order in searchResult for page merging. Both the
  // sidebar and Next / Previous use the same display order.
  function visibleSearchGroups() {
    return searchResult?.ranked || searchResult?.groups || [];
  }
  function renderSearch(fragment,oldFocus) {
    let refocus, lastWorkspace;
    const groups=visibleSearchGroups();
    const previews=chatSearchPreviews(groups);
    for (const group of groups) {
      const workspace = JSON.stringify([group.projectId,group.folder,group.treeId]);
      if (workspace !== lastWorkspace) {
        const divider = document.createElement("li"), location = document.createElement("h3");
        divider.setAttribute("role","presentation");
        location.className = "side-match-location";
        location.textContent = [group.projectName || "Standalone chats",group.folderLabel,group.treeLabel].filter(Boolean).join(" · ");
        location.title = group.folder;
        divider.append(location);
        fragment.append(divider);
        lastWorkspace = workspace;
      }
      const item = document.createElement("li");
      item.className = "side-match-group";
      const archived = group.archived || chatScope.value === "archived";
      if (group.currentWorkspace && group.sessionId === activeId && !archived)
        item.setAttribute("aria-current","true");
      const name = group.title || "Untitled conversation";
      const key = searchGroupKey(group);
      const link = hit => archived ? button("",() => openSearchHit(group,hit)) :
        bindConversationLink(document.createElement("button"),tab => openSearchHit(group,hit,0,tab));
      const heading = group.titleMatch ? link() : document.createElement("span");
      heading.className = "side-match-heading";
      heading.title = name;
      showSidebarUnread(heading,group.unread);
      const titleText = document.createElement("span");
      titleText.className = "side-match-title";
      if (group.titleMatch) {
        const pattern=searchPattern(filter.value.trim(),searchFlags(),titleWords.checked);
        let start=0;
        for (const found of name.matchAll(pattern)) {
          const mark=document.createElement("mark");
          mark.textContent=found[0];
          titleText.append(name.slice(start,found.index),mark);
          start=found.index+found[0].length;
        }
        titleText.append(name.slice(start));
        heading.dataset.searchKey = key;
        if (key === oldFocus) refocus = heading;
      } else titleText.textContent = name;
      heading.append(titleText);
      const session = group.currentWorkspace && sessionItems.find(item => item.sessionId === group.sessionId);
      const count = matchCount(group.matches) + Number(!!group.titleMatch);
      const countLabel = count + (count === 1 ? " match" : " matches");
      item.setAttribute("aria-label",name+" · "+countLabel);
      const metadata = document.createElement("div");
      metadata.className = "side-match-meta";
      if (archived) {
        item.classList.add("archived-match");
        if (chatScope.value==="inclusive") {
          const label=document.createElement("span");
          label.className="side-archive-label";
          label.textContent="Archived";
          heading.prepend(label);
        }
        const restore = button("Restore",async () => {
          restore.disabled = true;
          try {
            await api.organizeConversation({...archiveTarget(group),action:"restore"});
            by("sideOrganizeStatus").textContent = "Restored "+name+".";
            updateSearch();
            if (!document.activeElement || document.activeElement === document.body) filter.focus();
          } catch (error) {
            restore.disabled = false;
            by("sideOrganizeStatus").textContent = errorText(error);
          }
        });
        restore.setAttribute("aria-label","Restore "+name);
        restore.classList.add("restore-match");
        item.append(restore);
      } else metadata.append(session ? actionsButton(session) : actionsButton(group,"search"));
      item.append(heading,metadata);
      function matchButton(hit) {
        const row = link(hit);
        row.className = "side-match";
        row.dataset.searchKey = key+"."+hit.index;
        if (readingSearch?.group === key && readingSearch.index === hit.index) row.setAttribute("aria-current","true");
        if (row.dataset.searchKey === oldFocus) refocus = row;
        const role = document.createElement("span");
        role.className = "side-match-role";
        const speaker = document.createElement("span");
        speaker.className = "side-speaker-label";
        speaker.textContent = role.title = hit.role === "user" ? "You" : "CodeFactory";
        role.append(hit.role === "user" ? sidebarGlyph("status-saved") : speakerMark.cloneNode(true),speaker);
        if (group.matches.length>1 && hit.snippet.occurrences) {
          const occurrences = document.createElement("span");
          occurrences.className = "side-message-count";
          occurrences.textContent = " · "+hit.snippet.occurrences+" in message";
          role.append(occurrences);
        }
        const snippet = document.createElement("span");
        snippet.className = "side-snippet";
        if (searchFlags().messageWords) appendSearchHighlights(snippet,hit.snippet.prefix+hit.snippet.match+hit.snippet.suffix,
          searchPattern(filter.value.trim(),searchFlags(),true));
        else matchText(snippet,hit.snippet);
        if (!hit.snippet.exchange) row.append(role);
        row.append(snippet);
        if (hit.snippet.commandName) row.title=hit.snippet.commandName;
        return row;
      }
      const preview=previews.get(group);
      const grouped=preview?.startsRun || preview?.shared;
      let firstRow, previewRow;
      if (group.matches.length) {
        firstRow=matchButton(group.matches[0]);
        previewRow=preview.hit===group.matches[0] ? firstRow : matchButton(preview.hit);
        if (preview.startsRun) {
          const intro=document.createElement("li"), speaker=document.createElement("strong");
          intro.className="shared-excerpt-heading";
          intro.setAttribute("role","presentation");
          speaker.textContent=preview.hit.snippet.exchange ? "Exchange" : preview.hit.role==="user" ? "You" : "CodeFactory";
          intro.append(speaker," ",previewRow.querySelector(".side-snippet").cloneNode(true));
          fragment.append(intro);
        }
        if (grouped) {
          previewRow.classList.add("shared-excerpt");
          const linkLabel=document.createElement("span");
          linkLabel.className="shared-excerpt-link";
          const destination=preview.hit.turn ? "Turn "+preview.hit.turn : "Message "+(preview.hit.index+1);
          linkLabel.textContent=group.titleMatch ? "Jump to "+destination.toLowerCase() : name;
          previewRow.title=name+" · "+destination;
          if (!group.titleMatch) {
            item.classList.add("shared-chat");
            showSidebarUnread(previewRow,group.unread);
          }
          previewRow.append(linkLabel);
        }
        if (preview.repeated && !grouped) {
          const turn=preview.hit.turn;
          previewRow.querySelector(".side-match-role")?.append(turn ? " Turn "+turn+" ·" : " Message "+(preview.hit.index+1)+" ·");
        }
        const row = firstRow, snippet = row.querySelector(".side-snippet");
        if (grouped || group.matches.length !== 1 || snippet.textContent !== group.title) metadata.prepend(row);
        else if (group.titleMatch) {
          // All-text searches have two destinations. Keep both keyboard stops
          // and highlight the matching text once, including repeated hits.
          titleText.replaceChildren(...snippet.childNodes);
          snippet.textContent = "Jump to message";
          row.classList.add("side-match-jump");
          metadata.prepend(row);
        } else {
          // With a speaker filter the title is just a label. Make the
          // highlighted message the heading and retain its navigation key.
          row.classList.add("side-match-heading");
          row.title = name;
          showSidebarUnread(row,group.unread);
          snippet.classList.add("side-match-title");
          heading.replaceWith(row);
        }
      }
      const total = document.createElement(group.matches.length > 1 ? "button" : "small");
      total.className = "side-match-total";
      total.textContent = countLabel;
      total.dataset.count=String(count);
      total.setAttribute("aria-label",countLabel);
      total.title=countLabel;
      if (!grouped || count>1) item.append(total);
      for (const hit of group.matches) if (hit.snippet.streams) {
        const sources=document.createElement("details"), summary=document.createElement("summary");
        sources.className="command-stream-hits";
        const sourceKey=key+"."+hit.index;
        sources.open=expandedSources.has(sourceKey);
        sources.ontoggle=()=>{
          if (!sources.isConnected) return;
          if (sources.open) expandedSources.add(sourceKey);
          else expandedSources.delete(sourceKey);
        };
        summary.textContent=(group.matches.length>1 ? "Message "+(hit.index+1)+" · " : "")+"Show "+hit.snippet.streams.length+" sources";
        sources.append(summary);
        for (const part of hit.snippet.streams) {
          const label=(part.commandIndex+1)+" · "+part.command+" · "+part.stream+" · "+part.count+(part.count===1 ? " hit" : " hits");
          const open=button(label,()=>openSearchHit(group,hit,part.first));
          open.className="side-small";
          open.dataset.key=sourceKey;
          open.dataset.start=part.first;
          open.dataset.end=part.first+part.count;
          sources.append(open);
        }
        item.append(sources);
      }
      if (group.matches.length > 1) {
        const more = document.createElement("div");
        more.className = "side-more-matches";
        more.id = "sideMoreMatches-"+fragment.childElementCount;
        total.type = "button";
        total.append(sidebarGlyph("icon-chevron-down"));
        total.dataset.searchKey = key+".more";
        if (total.dataset.searchKey === oldFocus) refocus = total;
        total.setAttribute("aria-controls",more.id);
        total.setAttribute("aria-label",countLabel+" in "+name);
        function updateDisclosure() {
          const expanded = expandedSearchGroups.has(key);
          total.setAttribute("aria-expanded",String(expanded));
          more.hidden = !expanded;
          previewRow.classList.toggle("shared-excerpt",grouped && !expanded);
          if (previewRow!==firstRow) {
            if (expanded) previewRow.replaceWith(firstRow);
            else firstRow.replaceWith(previewRow);
          }
          if (!expanded || more.childElementCount) return;
          // Keep the original result order and journal indices for navigation.
          // The leading excerpt already lives beside the conversation title.
          const excerpts=new Map();
          for (const hit of group.matches) {
            const signature=JSON.stringify([hit.role,hit.snippet]);
            if (!excerpts.has(signature)) excerpts.set(signature,[]);
            excerpts.get(signature).push(hit);
          }
          if (group.matches.length>3 && chatMatch.value!=="work") {
            const distinct=new Map();
            for (const hit of group.matches) {
              const sample=hit.snippet.exchange?.find(part=>part.role==="assistant") || hit.snippet;
              const text=sample.prefix.slice(-24)+sample.match+sample.suffix;
              if (!distinct.has(text)) distinct.set(text,[]);
              distinct.get(text).push(hit);
            }
            if (distinct.size<group.matches.length && distinct.size>1) {
              const shortcuts=document.createElement("div");
              shortcuts.className="distinct-excerpts";
              shortcuts.append(distinct.size+" distinct excerpts");
              for (const [text,hits] of distinct) {
                const jump=link(hits[0]);
                jump.className="side-small";
                jump.textContent=(hits[0].turn ? "Turn "+hits[0].turn+" · " : "")+text+
                  (hits.length>1 ? " · ×"+hits.length : "");
                shortcuts.append(jump);
              }
              more.append(shortcuts);
            }
          }
          const slots=new Map();
          for (const hit of group.matches) {
            const slot=document.createElement("div");
            slots.set(hit,slot);
            more.append(slot);
          }
          for (const hits of excerpts.values()) {
            const first=hits[0], slot=slots.get(first);
            if (first!==group.matches[0]) slot.append(matchButton(first));
            if (hits.length===1) continue;
            const toggle=document.createElement("button");
            toggle.type="button";
            toggle.className="side-repeat-toggle";
            toggle.dataset.searchKey=key+".repeat."+first.index;
            if (toggle.dataset.searchKey===oldFocus) refocus=toggle;
            const turns=[...new Set(hits.map(hit=>hit.turn).filter(Boolean))].sort((a,b)=>a-b);
            const spans=[];
            for (const turn of turns) {
              if (spans.at(-1)?.[1]===turn-1) spans.at(-1)[1]=turn;
              else spans.push([turn,turn]);
            }
            const range=turns.length ? (turns.length===1 ? " · Turn " : " · Turns ")+
              spans.map(([a,b])=>a===b ? a : a+"–"+b).join(", ") : "";
            toggle.append(hits.length+" identical excerpts"+range,sidebarGlyph("icon-chevron-down"));
            const repeated=hits.slice(1);
            // Put repeated rows back in journal order, around unique replies.
            toggle.setAttribute("aria-controls",repeated.map(hit=>slots.get(hit).id=more.id+"-repeat-"+hit.index).join(" "));
            const disclose=open=>{
              toggle.setAttribute("aria-expanded",String(open));
              for (const hit of repeated) {
                const details=slots.get(hit);
                details.hidden=!open;
                if (!open || details.childElementCount) continue;
                const button=matchButton(hit);
                if (hit.turn) button.querySelector(".side-match-role").prepend("Turn "+hit.turn+" · ");
                details.append(button);
              }
            };
            toggle.onclick=()=>{
              const opening=toggle.ariaExpanded!=="true";
              if (opening) expandedRepeats.add(toggle.dataset.searchKey);
              else expandedRepeats.delete(toggle.dataset.searchKey);
              disclose(opening);
              updateSidebarMatch();
            };
            disclose(expandedRepeats.has(toggle.dataset.searchKey) || (readingSearch?.group===key && repeated.some(hit=>hit.index===readingSearch.index)));
            slot.append(toggle);
          }
        }
        total.onclick = () => {
          if (more.hidden) expandedSearchGroups.add(key);
          else expandedSearchGroups.delete(key);
          updateDisclosure();
          updateSidebarMatch();
        };
        updateDisclosure();
        item.append(more);
      }
      fragment.append(item);
    }
    return refocus;
  }
  const searchMore = by("sideSearchMore");
  function searchGroupKey(group) {
    return JSON.stringify([group.projectId,group.folder,group.treeId,group.sessionId]);
  }
  const fullQuery=by("sideFullQuery"), editor=by("sideEditQuery"), largeQuery=by("sideLargeQuery");
  function measureQuery() {
    fullQuery.hidden=!filter.clientWidth || filter.scrollWidth<=filter.clientWidth+1;
    fullQuery.textContent=filter.value;
    fullQuery.title="Edit full search";
  }
  new ResizeObserver(measureQuery).observe(filter);
  fullQuery.onclick=()=>{
    largeQuery.value=filter.value;
    editor.returnValue="";
    editor.showModal();
    largeQuery.focus();
  };
  editor.onclose=()=>{
    if (editor.returnValue==="apply" && largeQuery.value!==filter.value) {
      filter.value=largeQuery.value.replace(/[\r\n]+/g," ");
      filter.oninput();
    }
    filter.focus();
  };
  let literalQuery, expandedAlternative, keepLiteral, originalOutcome;
  function commandSource(label,name) {
    const source=document.createElement("span");
    source.className="command-match-source";
    const pieces=/^Command (\d+) · (.+) · (stderr|stdout) · line (\d+)/.exec(label);
    if (!pieces) source.textContent=label;
    else {
      const command=document.createElement("span"), where=document.createElement("span");
      command.className="program";
      command.textContent=name || pieces[2];
      where.className="stream";
      where.textContent=pieces[3]+" · line "+pieces[4];
      source.append("#"+pieces[1],command,where);
    }
    source.title=name || label;
    return source;
  }
  async function loadSearchPage(ticket,query,continuation) {
    const request = {workspaceKey,query,scope:chatScope.value,matchIn:chatMatch.value,...searchFlags(),queue:searchQueue?.targets,continuation};
    pendingSearch = request;
    searchMore.setAttribute("aria-disabled","true");
    let focusNext;
    try {
      const results = await api.searchConversations(request);
      if (ticket !== searchTicket) return;
      const previous = continuation ? searchResult.groups : [];
      const last = previous.at(-1), first = results.groups[0];
      if (continuation && first && document.activeElement === searchMore) {
        focusNext = searchGroupKey(first) + (first.titleMatch ? "" : "."+first.matches[0].index);
        if (last && searchGroupKey(last)===searchGroupKey(first) && last.matches.length)
          expandedSearchGroups.add(searchGroupKey(first));
      }
      if (last && first && searchGroupKey(last) === searchGroupKey(first)) {
        last.matches.push(...first.matches);
        results.groups.shift();
      }
      searchResult = {...results,groups:[...previous,...results.groups],pages:(continuation ? searchResult.pages : 0)+1};
      if (request.matchIn==="turn" && /\d/.test(query)) {
        const priority=hit=>Number(!!hit?.snippet.exactPhrase);
        for (const group of searchResult.groups) group.matches.sort((a,b)=>priority(b)-priority(a));
        searchResult.ranked=searchResult.groups.toSorted((a,b)=>priority(b.matches[0])-priority(a.matches[0]));
      }
      const count = searchResult.groups.reduce((sum,group) => sum + Number(!!group.titleMatch) + matchCount(group.matches),0);
      const chats = searchResult.groups.length;
      searchNotice = count ? count + (count===1 ? " match in " : " matches in ") + chats +
        (chats===1 ? " chat" : " chats") + (results.truncated ? " loaded" : "") :
        searchQueue ? "No matches in "+searchQueue.label+". Remove the filter to search all chats." : "No matching conversations.";
    } catch {
      if (ticket !== searchTicket) return;
      searchNotice = continuation ? "Could not load more matches. Try again." : "Could not search saved conversations.";
    } finally {
      if (pendingSearch === request) {
        pendingSearch = undefined;
        searchMore.removeAttribute("aria-disabled");
      }
    }
    const pane = searchScrollArea(), top = pane.scrollTop;
    const either=by("sideSearchEither"), meaning=by("sideSearchMeaning");
    if (searchResult && !either.hidden) {
      const count=searchResult.groups.reduce((n,group)=>n+matchCount(group.matches),0);
      const split=searchResult.groups.some(group=>group.matches.some(hit=>hit.snippet.splitCells));
      meaning.hidden=false;
      meaning.textContent=(either.dataset.target ? "All terms" : "Alternatives")+" · "+count+(searchResult.truncated ? "+" : "")+
        (count===1 ? " turn" : " turns")+(split ? " · terms span table cells" : "");
      // A speculative count must never displace a live continuation.
      if (either.dataset.target && !searchResult.continuation) {
        void api.searchConversations({...request,query:either.dataset.target,continuation:undefined}).then(result=>{
          if (ticket!==searchTicket) return;
          const hits=result.groups.reduce((n,group)=>n+matchCount(group.matches),0);
          if (hits && split && request.exactNumbers && query!==keepLiteral &&
              searchResult.groups.every(group=>group.matches.every(hit=>hit.snippet.splitCells))) {
            either.click();
            return;
          }
          either.textContent+=" · "+hits+(result.truncated ? "+" : "")+(hits===1 ? " turn" : " turns");
        }).catch(()=>{});
      }
    }
    if (searchResult?.groups.length && !searchResult.continuation && request.matchIn==="turn" && either.hidden &&
        !request.exactNumbers && !request.wholeWord && /(?:^|\s)\d+(?:\s|$)/.test(query)) {
      const count=searchResult.groups.reduce((n,group)=>n+matchCount(group.matches),0);
      void api.searchConversations({...request,exactNumbers:true,continuation:undefined}).then(result=>{
        if (ticket!==searchTicket) return;
        const hits=result.groups.reduce((n,group)=>n+matchCount(group.matches),0);
        if (!hits || hits>=count) return;
        const offer=by("sideSearchExact");
        offer.textContent="Exact numbers · "+hits+(result.truncated ? "+" : "")+(hits===1 ? " turn" : " turns");
        offer.hidden=false;
        offer.onclick=()=>{sideNumbers.checked=true;filter.oninput();filter.focus();};
      }).catch(()=>{});
    }
    renderSessions(true);
    if (!continuation && either.hidden && searchResult?.groups.length===0 && !searchResult.continuation &&
        ["all","turn","user","assistant"].includes(request.matchIn) && !["archived","inclusive"].includes(request.scope)) {
      // Only offer commands after the main search ends. Both requests
      // share a cancellation controller and a continuation slot.
      void api.searchConversations({...request,matchIn:"work",messageWords:false,titleWords:false}).then(results=>{
        if (ticket!==searchTicket) return;
        const hits=results.groups.reduce((n,group)=>n+matchCount(group.matches),0);
        const offer=by("sideSearchWork");
        offer.hidden=!hits;
        offer.textContent="Recorded commands · "+hits+(results.truncated ? "+" : "");
        offer.onclick=()=>{chatMatch.value="work";filter.oninput();filter.focus();};
      }).catch(()=>{});
    }
    if (continuation) pane.scrollTop = top;
    else if (refinedScroll!==undefined) {pane.scrollTop=refinedScroll;refinedScroll=undefined;}
    if (readingSearch && !readingSearch.projectId && searchResult?.continuation && readingSearch.pages>searchResult.pages && searchResult.continuation!==continuation)
      return loadSearchPage(ticket,query,searchResult.continuation);
    if (readingSearch?.returning) returnToSearch();
    if (focusNext) [...searchResults.querySelectorAll("button[data-search-key]")].find(row=>row.dataset.searchKey === focusNext)?.focus({preventScroll:true});
    if (openFirst && openFirst.workspaceKey === workspaceKey && openFirst.query === query && document.activeElement === filter) {
      const first = searchResults.querySelector("button[data-search-key]:enabled");
      if (openFirst.openInTab && first?.openInTab) first.openInTab();
      else first?.click();
      openFirst = undefined;
    }
  }
  searchMore.onclick = () => {
    if (searchResult?.continuation && !pendingSearch)
      void loadSearchPage(searchTicket,filter.value.trim(),searchResult.continuation);
  };
  function updateSearch() {
    checkArchive.disabled=false;
    checkArchive.textContent="Count archived matches";
    by("sideSearchWork").hidden=true;
    measureQuery();
    const either=by("sideSearchEither"), text=filter.value.trim();
    by("sideSearchMeaning").hidden=by("sideSearchExact").hidden=true;
    const outcome=by("sideSearchOutcome");
    const isFailure=/^(?:failed|failures?|failed commands?)$/i.test(text);
    const applied=/^(?:status:failed$|output:)/i.test(text);
    outcome.hidden=chatMatch.value!=="work" || (!isFailure && !applied && !/^exit(?:\s+(?:code|status))?\s+-?\d+$/i.test(text));
    outcome.textContent=applied ? "Restore “"+(originalOutcome || text.replace(/^output:/i,""))+"”" :
      isFailure ? "Failed commands" : "Search literal output";
    outcome.onclick=()=>{
      if (!applied) originalOutcome=text;
      filter.value=applied ? originalOutcome || text.replace(/^output:/i,"") : isFailure ? "status:failed" : "output:"+text;
      filter.oninput();
      filter.focus();
    };
    if (text!==keepLiteral) keepLiteral=undefined;
    const parts=chatMatch.value==="turn" && conversationAlternatives(text);
    const expanded=chatMatch.value==="turn" && /^"[^"]+"(?: OR "[^"]+")+$/.test(text);
    either.hidden=true;
    delete either.dataset.target;
    if (parts || expanded) {
      const target=parts ? parts.map(part=>'"'+part+'"').join(" OR ") :
        expandedAlternative===text ? literalQuery : text.slice(1,-1).split('" OR "').join(" or ");
      either.hidden=target.length>256;
      if (parts) either.dataset.target=target;
      either.textContent=parts ? "Search either “"+parts.join("” or “")+"”" : "Use literal “"+target+"”";
      either.onclick=()=>{
        if (parts) { literalQuery=filter.value; expandedAlternative=target; }
        else keepLiteral=target;
        filter.value=target;
        filter.oninput();
        filter.focus();
      };
    }
    clearTimeout(searchTimer);
    const query = filter.value.trim();
    if (expandedQuery!==query) {
      expandedRepeats.clear();
      expandedSources.clear();
      selectedSource=undefined;
      refinedScroll=undefined;
      expandedQuery=query;
    }
    const ticket = ++searchTicket;
    searchResult = undefined;
    searchNotice = "Searching…";
    if (!query) {
      if (pendingSearch && pendingSearch.workspaceKey === workspaceKey)
        void api.searchConversations({workspaceKey,query:""}).catch(() => {});
      renderSessions();
      return;
    }
    renderSessions(true);
    searchTimer = setTimeout(() => loadSearchPage(ticket,query),140);
  }
  function refreshSessions(items) {
    items=items.filter(item=>!item.firstDraftEmpty);
    const changed = items.length !== sessionItems.length || items.some((item,index) =>
      item.sessionId !== sessionItems[index]?.sessionId || item.updatedAt !== sessionItems[index]?.updatedAt ||
      item.title !== sessionItems[index]?.title || item.pinned !== sessionItems[index]?.pinned || item.unread !== sessionItems[index]?.unread ||
      item.section !== sessionItems[index]?.section || item.sidebarProjectId !== sessionItems[index]?.sidebarProjectId);
    sessionItems = items;
    showRestartLinks();
    if (changed && filter.value.trim() && chatScope.value !== "archived") updateSearch();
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
  function renderSavedSessions(list,pinnedList,prefixes) {
    const existing = new Map(), recent = [], pinned = [];
    const captions=sidebarCaptions(sessionItems.map(session=>session.title || "Untitled conversation"),true);
    for (const parent of [list,pinnedList]) for (const item of Array.from(parent.children)) {
      const id = item.firstElementChild.dataset.sessionId;
      if (id) existing.set(id,item);
      else item.remove(); // A search result from the previous view.
    }
    for (const session of sessionItems) {
      if (!hierarchy.isLocalRow(session)) continue;
      const id = session.sessionId;
      const hasText = textDrafts.has(id), hasAttachments = attachmentDrafts.has(id);
      const draft = session.firstDraft || hasText || hasAttachments;
      const markerLabel=session.firstDraft ? "Draft" : "Unsent";
      const name = session.title || "Untitled conversation";
      let item = existing.get(id);
      if (!item) {
        const scope = workspaceKey;
        item = document.createElement("li");
        item.className = "side-session-row";
        const row = bindConversationLink(document.createElement("button"),openInTab => {
          if (scope !== workspaceKey) return;
          resumeSession(id,openInTab);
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
      row.setAttribute("aria-label",draft ? name+" · "+markerLabel : name);
      const status = hierarchy.status(id) || session;
      const current = id === activeId || (!activeId && locked && status.currentWindow);
      if (current) row.setAttribute("aria-current","true");
      else row.removeAttribute("aria-current");
      const text = row.querySelector(".side-title");
      setConversationTitle(text,name,prefixes.get(name),captions.get(name));
      const draftHelp = session.firstDraft ? "Saved first message. Open to continue writing before sending." : hasText && hasAttachments ? "Unsent text and attachments. Open to continue your message."
        : hasText ? "Unsent text. Open to continue writing." : hasAttachments ? "Unsent attachments. Open to review them." : "";
      const failed=hierarchy.reviewInfo(status).commands ||
        (current && status.outcome==="complete" && by("chat").querySelectorAll(".work-command[data-failure-status]").length);
      showSidebarStatus(row,{...session,...status,commandFailed:failed,updatedAt:session.updatedAt},draftHelp,hierarchy.pinLocation(session));
      row.querySelector(".side-row-status").classList.toggle("side-open-here",!!current && !!status.currentWindow);
      if (current && status.currentWindow) row.setAttribute("aria-description","Open here · "+row.getAttribute("aria-description"));
      conversationMenu.update(item.lastElementChild,session);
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
  function renderSessions(searchResultChanged=false) {
    updateSearchNavigation();
    const title = sessionItems.find(item => item.sessionId === activeId)?.title;
    const name = title || (activeId ? "Conversation" : "New conversation");
    const prefixes = conversationTitlePrefixes(sessionItems.map(session=>session.title || "Untitled conversation"));
    // Keep the saved heading stable as the sidebar opens and the header shrinks.
    setConversationTitle(heading,name);
    heading.setAttribute("aria-label",name);
    heading.title = activeId ? "Rename conversation: " + heading.textContent : heading.textContent;
    const list = by("sideSessionList"), pinnedList = by("sidePinnedList");
    const oldAction = document.activeElement?.dataset.actionKey;
    const query = search.hidden ? "" : filter.value.trim();
    if (!search.hidden && !query) syncSearchQueue();
    for (const [select,chip] of appliedFilters) {
      chip.hidden = select.value === "all";
      if (!chip.hidden) {
        const label = select.selectedOptions[0].textContent;
        chip.textContent = label+" ×";
        chip.setAttribute("aria-label","Remove "+label+" filter");
      }
    }
    queueFilter.hidden = !searchQueue;
    if (searchQueue) {
      queueFilter.textContent = searchQueue.label+" ×";
      queueFilter.title = "Remove "+searchQueue.label+" filter and search all chats";
      queueFilter.setAttribute("aria-label",queueFilter.title);
    }
    by("sideConversationPane").toggleAttribute("data-search-results",!!query);
    let refocus;
    if (!query) renderSavedSessions(list,pinnedList,prefixes);
    else if (searchResultChanged || chatScope.value !== "archived") {
      // Live chat status does not change archive rows. Keep their controls in
      // place so a closing reader can return focus to the hit that opened it.
      const fragment = document.createDocumentFragment();
      refocus = renderSearch(fragment,document.activeElement?.dataset.searchKey);
      list.replaceChildren(fragment);
      updateSidebarMatch();
      pinnedList.replaceChildren();
    }
    const hasPins = !!pinnedList.childElementCount;
    pinnedList.hidden = !hasPins;
    if (query) by("sideHistoryHeading").textContent = "Search results";
    list.setAttribute("aria-label",query ? "Matching conversations" : "Saved conversations");
    hierarchy.render(!!query,list.childElementCount);
    conversationMenu.reconcile();
    const notice = query ? searchNotice : "";
    searchMore.hidden = !(query && searchResult?.continuation);
    by("sideSessionEmpty").hidden = !notice;
    by("sideSessionEmpty").textContent = notice;
    by("sideSessionEmpty").toggleAttribute("data-total",/^\d+ matches? in /.test(notice));
    const matches=searchResult?.groups.reduce((sum,g)=>sum+Number(!!g.titleMatch)+matchCount(g.matches),0);
    by("sideFiltersDone").textContent=matches && !pendingSearch ?
      "Show "+matches+(searchResult.continuation ? "+" : "")+(matches===1 ? " match" : " matches") : "Show results";
    filter.placeholder=chatScope.value==="all" ? "Search active chats" : "Search chats";
    by("sideCheckArchive").hidden=by("sideIncludeArchived").hidden=!(query && chatScope.value==="all" && !searchQueue && searchResult?.groups.length===0 && !pendingSearch && !searchResult?.continuation);
    const titles=["all","title"].includes(chatMatch.value);
    by("saveTitleSearch").hidden=chatMatch.value!=="title";
    titleWords.parentElement.hidden=!titles;
    messageWords.parentElement.hidden=["title","turn","work"].includes(chatMatch.value);
    chatMatch.querySelector('[value="work"]').disabled=["archived","inclusive"].includes(chatScope.value);
    if (chatMatch.value==="work") by("sideCheckArchive").hidden=by("sideIncludeArchived").hidden=true;
    by("saveMessageSearch").hidden=!query || chatMatch.value==="title";
    by("saveMessageSearch").disabled=!!searchQueue;
    by("saveMessageSearch").title=searchQueue ? "Remove the queue restriction to save this search." : "Save the current scope, speaker and matching options";
    by("sideTryWords").hidden=!(titles && !titleWords.checked && /\s/.test(query) && searchResult?.groups.length===0 && !pendingSearch);
    const activeOptions=Number(sideCase.checked)+Number(sideWhole.checked)+Number(sideNumbers.checked)+Number(titles && titleWords.checked)+Number(!messageWords.parentElement.hidden && messageWords.checked)
      +Number(chatScope.value!=="all")+Number(chatMatch.value!=="all");
    by("sideResetFilters").hidden = !activeOptions;
    searchFilters.textContent=activeOptions ? "Filters ("+activeOptions+")" : "Filters";
    updateRuleChips();
    (oldAction ? conversationMenu.triggerFor(oldAction) : refocus)?.focus({ preventScroll:true });
  }
  function searchScrollArea() {
    return by("sideConversationPane").hasAttribute("data-search-results") ? by("sideFilteredHistory") : by("sideConversationPane");
  }
  // Keep the same set of chats while paging or following a hit (opening an
  // unread chat can mark it read). A new query picks up the latest queue.
  function syncSearchQueue() {
    const queue = hierarchy.searchQueue();
    if (removedQueue !== queue?.label) removedQueue = undefined;
    searchQueue = removedQueue || chatScope.value === "archived" || chatScope.value === "inclusive" ? undefined : queue;
  }
  filter.oninput = () => {
    openFirst = undefined;
    if (filter.value.trim()!==expandedQuery) expandedSearchGroups.clear();
    else if (searchResult) refinedScroll=searchScrollArea().scrollTop;
    clearSearchHit();
    syncSearchQueue();
    updateSearch();
  };
  chatScope.onchange = chatMatch.onchange = ()=>{
    if (chatMatch.value==="work" && ["archived","inclusive"].includes(chatScope.value)) chatMatch.value="all";
    filter.oninput();
  };
  const checkArchive=by("sideCheckArchive");
  checkArchive.onclick=async()=>{
    const ticket=searchTicket;
    checkArchive.disabled=true;
    checkArchive.textContent="Checking archive…";
    try {
      const result=await api.searchConversations({workspaceKey,query:filter.value.trim(),scope:"archived",matchIn:chatMatch.value,...searchFlags()});
      if (ticket!==searchTicket) return;
      const total=result.groups.reduce((n,group)=>n+Number(!!group.titleMatch)+matchCount(group.matches),0);
      checkArchive.textContent=total+(result.continuation ? "+" : "")+" archived "+(total===1 ? "match" : "matches")+" · Count again";
    } catch {
      if (ticket===searchTicket) checkArchive.textContent="Archive unavailable · Retry";
    } finally {if (ticket===searchTicket) checkArchive.disabled=false;}
  };
  by("sideIncludeArchived").onclick=()=>{
    chatScope.value="inclusive";
    filter.oninput();
    filter.focus();
  };
  sideNumbers.onchange=sideCase.onchange=sideWhole.onchange=titleWords.onchange=messageWords.onchange=filter.oninput;
  by("sideTryWords").onclick=()=>{
    titleWords.checked=true;
    showSearchFilters(true);
    filter.oninput();
    filter.focus();
  };
  const appliedRow=by("sideAppliedFilters"), overflowFilters=by("sideFilterOverflow");
  const floatingFilters=matchMedia("(min-width:680px) and (max-height:680px)");
  floatingFilters.addEventListener("change",updateRuleChips);
  const inlineOptions=()=>!searchOptions.hidden && !floatingFilters.matches;
  function fitAppliedFilters() {
    // Prioritize the speaker, then the active queue and location. Keep a
    // route back to the full editor even in a very narrow search pane.
    const chips=[...appliedRow.querySelectorAll("button:not([hidden],#sideFilterOverflow,#sideClearApplied)")];
    for (const chip of chips) chip.removeAttribute("data-folded");
    overflowFilters.hidden=true;
    if (inlineOptions() || !appliedRow.clientWidth) return;
    let count=0;
    while (chips.length>1 && appliedRow.scrollWidth>appliedRow.clientWidth) {
      chips.pop().setAttribute("data-folded","");
      overflowFilters.hidden=false;
      overflowFilters.textContent="+"+(++count);
      overflowFilters.setAttribute("aria-label","Show "+count+" more filters");
    }
  }
  new ResizeObserver(fitAppliedFilters).observe(appliedRow);
  overflowFilters.onclick=()=>{
    showSearchFilters(true);
    chatMatch.focus();
  };
  function updateRuleChips() {
    for (const [field,id] of [[sideCase,"sideClearCase"],[sideNumbers,"sideClearNumbers"],[sideWhole,"sideClearWhole"],[titleWords,"sideClearWords"],[messageWords,"sideClearMessageWords"]]) {
      const chip=by(id);
      chip.hidden=inlineOptions() || field.parentElement.hidden || !field.checked;
      chip.onclick=()=>{field.checked=false;filter.oninput();filter.focus();};
    }
    by("sideClearApplied").hidden=!searchOptions.hidden || by("sideResetFilters").hidden;
    fitAppliedFilters();
  }
  function showSearchFilters(show) {
    searchOptions.hidden=!show;
    updateRuleChips();
    searchFilters.setAttribute("aria-expanded",String(show));
  }
  searchFilters.onclick = () => showSearchFilters(searchOptions.hidden);
  by("closeChatFilters").onclick=by("sideFiltersDone").onclick=()=>{showSearchFilters(false);searchFilters.focus();};
  document.addEventListener("pointerdown",event=>{
    if (floatingFilters.matches && !searchOptions.hidden && !searchOptions.contains(event.target) &&
        !searchFilters.contains(event.target) && !event.target.closest("dialog")) showSearchFilters(false);
  });
  by("sideClearApplied").onclick=by("sideResetFilters").onclick=()=>{
    chatScope.value = chatMatch.value = "all";
    restoreFlags();
    filter.oninput();
    filter.focus();
  };
  for (const [select,chip] of appliedFilters) chip.onclick = () => {
    select.value = "all";
    filter.oninput();
    filter.focus();
  };
  queueFilter.onclick = () => {
    removedQueue = searchQueue.label;
    chatScope.value = "all";
    filter.oninput();
    filter.focus();
  };
  // Keep search text only in this tab, within the current workspace.
  const recentSearches=by("sideRecentSearches");
  let recentQueries=[];
  function rememberSearch() {
    const query=filter.value.trim();
    if (!query || search.hidden) return;
    const saved={query,scope:chatScope.value,match:chatMatch.value,queue:searchQueue?.label,flags:searchFlags()};
    recentQueries=[saved,...recentQueries.filter(item=>item.query!==query || item.scope!==saved.scope ||
      item.match!==saved.match || item.queue!==saved.queue || JSON.stringify(item.flags)!==JSON.stringify(saved.flags))].slice(0,8);
  }
  function renderRecentSearches() {
    recentSearches.open=false;
    const queue=hierarchy.searchQueue()?.label;
    const items=recentQueries.filter(item=>!item.queue || item.queue===queue);
    recentSearches.hidden=!items.length;
    const label=(field,value)=>[...field.options].find(option=>option.value===value)?.textContent;
    by("sideRecentRows").replaceChildren(...items.map(item=>{
      const button=document.createElement("button"), detail=document.createElement("small");
      button.type="button";
      button.dataset.query="";
      detail.textContent=[label(chatScope,item.scope),label(chatMatch,item.match),item.queue,item.flags.matchCase && "Match case",
        item.flags.wholeWord && "Whole word",item.flags.exactNumbers && "Exact numbers",item.flags.titleWords && "All title words",item.flags.messageWords && "All message words"].filter(Boolean).join(" · ");
      button.append(item.query,detail);
      button.onclick=()=>{
        recentSearches.open=false;
        chatScope.value=item.scope;
        chatMatch.value=item.match;
        restoreFlags(item.flags);
        removedQueue=item.queue ? undefined : hierarchy.searchQueue()?.label;
        filter.value=item.query;
        filter.oninput();
        filter.focus();
        filter.select();
      };
      return button;
    }));
  }
  by("sideClearRecent").onclick=()=>{
    recentQueries=[];
    renderRecentSearches();
    filter.focus();
  };
  function closeFilter() {
    rememberSearch();
    recentSearches.open=false;
    openFirst = undefined;
    searchQueue = removedQueue = undefined;
    clearSearchHit();
    search.hidden = true;
    syncSidebarSize();
    showSearchFilters(false);
    filterToggle.setAttribute("aria-expanded", "false");
    filter.value = "";
    chatMatch.value = "all";
    restoreFlags();
    thisChat.checked=false;
    expandedSearchGroups.clear();
    updateSearch();
  }
  function openFilter() {
    if (readingSearch?.projectId) clearSearchHit();
    projectPane.closeDetail();
    view = "conversations";
    expanded = true;
    updateLayout();
    if (search.hidden && !filter.value.trim() && hierarchy.searchQueue()) chatScope.value = "all";
    search.hidden = false;
    syncSidebarSize();
    renderRecentSearches();
    filterToggle.setAttribute("aria-expanded", "true");
    renderSessions();
    filter.focus();
    filter.select();
  }
  by("saveTitleSearch").onclick=()=>hierarchy.saveTitleSearch(filter.value.trim(),chatScope.value==="project" ? hierarchy.destinations().projectId : "",
    {...searchFlags(),scope:chatScope.value==="project" ? "all" : chatScope.value},searchResult?.groups);
  by("saveMessageSearch").onclick=()=>hierarchy.saveMessageSearch({
    query:filter.value.trim(),scope:chatScope.value,match:chatMatch.value,flags:searchFlags(),local:thisChat.checked
  });
  filterToggle.onclick = () => search.hidden ? openFilter() : closeFilter();
  filterToggle.addEventListener("open-conversation-search",openFilter);
  document.addEventListener("keydown",event => {
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== "f" ||
        event.isComposing || document.querySelector('dialog[open], :popover-open:not([role="tooltip"])')) return;
    event.preventDefault();
    openFilter();
  });
  filter.addEventListener("blur",() => { openFirst = undefined; });
  by("sideConversationPane").addEventListener("keydown",event => {
    if (search.hidden || event.isComposing) return;
    const openInTab = (event.ctrlKey || event.metaKey) && event.key === "Enter" &&
      event.target === filter && chatScope.value !== "archived";
    if ((openInTab || (!event.ctrlKey && !event.metaKey)) && !event.altKey && !event.shiftKey &&
        (event.target === filter || event.target === searchMore || event.target.matches("[data-search-key]"))) {
      const items = [...searchResults.querySelectorAll("[data-search-key]:not(:disabled)")].filter(row=>
        !row.closest("[hidden]"));
      if (event.key === "Enter" && event.target === filter) {
        event.preventDefault();
        if (items.length) {
          if (openInTab && items[0].openInTab) items[0].openInTab();
          else items[0].click();
        } else if (filter.value.trim() && !searchResult) openFirst = {workspaceKey,query:filter.value.trim(),openInTab};
        return;
      }
      if (items.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const cycle = searchMore.hidden ? [filter,...items] : [filter,...items,searchMore];
        const step = event.key === "ArrowDown" ? 1 : -1;
        cycle[(cycle.indexOf(event.target) + step + cycle.length) % cycle.length].focus();
        return;
      }
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (!searchOptions.hidden && (event.target === searchFilters || searchOptions.contains(event.target))) {
      showSearchFilters(false);
      searchFilters.focus();
      return;
    }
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
      if (treeRepository === selectedRepository && row.dataset.path === selectedFile) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
    treeSplit.reveal();
  }
  const splitSelection=by("sideSplitSelection");
  function inspectParts(start,end) {
    const folder=treePicker.options.length>1 ? [...treePicker.options].find(option=>option.value===selectedRepository)?.text : "";
    quickOpen.open((folder ? folder+"::" : "")+selectedFile+":"+start+"-"+end);
  }
  function updateSelection() {
    splitSelection.hidden=true;
    const existing=by("sideViewSelection");
    const alternate=by("sideConsolidate"), columns=by("sideSelectionColumns");
    existing.hidden=alternate.hidden=columns.hidden=true;
    existing.textContent="View in draft";
    const start=filePreview.selectionStart, end=filePreview.selectionEnd;
    let message=previewId ? "Highlight text to attach · 0 of 256 lines" : "";
    let valid=false, selectedRows=0, label="", reference="", separate=false, extend=false;
    const slots=Math.max(0,8-by("attachment").childElementCount);
    if (previewId && highlighted && start < end && previewLines) {
      const {first,offsets}=previewLines;
      const firstIndex=offsets.findLastIndex(offset=>offset<=start), lastIndex=offsets.findLastIndex(offset=>offset<end);
      const count=lastIndex-firstIndex+1;
      selectedRows=count;
      previewInk.style.setProperty("--selection-row",firstIndex);
      if (filePreview.wrap === "soft") {
        const top = linePosition(firstIndex);
        previewInk.style.setProperty("--wrapped-top",top+"px");
        previewInk.style.setProperty("--wrapped-height",(linePosition(lastIndex+1)-top)+"px");
      }
      message=count===1 ? "Line "+(first+firstIndex)+" selected" : "Lines "+(first+firstIndex)+"–"+(first+lastIndex)+" · "+count+" of 256 lines";
      label=(selectedRepositoryLabel && selectedRepository ? selectedRepositoryLabel+" / " : "")+
        selectedFile+" · lines "+(first+firstIndex)+"–"+(first+lastIndex);
      valid=count<=256;
      if (valid && first+lastIndex<=previewLines.last) {
        const folder=treePicker.options.length>1 ? [...treePicker.options].find(option=>option.value===selectedRepository)?.text : "";
        reference=(folder ? folder+"::" : "")+selectedFile+":"+(first+firstIndex)+(count>1 ? "-"+(first+lastIndex) : "");
        {
          const full=start===offsets[firstIndex] && (end===offsets[lastIndex+1] ||
            end===filePreview.value.length || filePreview.value[end]==="\n");
          const from=first+firstIndex, to=first+lastIndex;
          if (!rangeForm.contains(document.activeElement) && (rangeStart.value!==String(from) || rangeEnd.value!==String(to))) {
            rangeStart.value=from;
            rangeEnd.value=to;
            validateRange();
          }
          const overlap=full && quickOpen.overlap(selectedFile,selectedRepository,previewLines.revision,from,to);
          const col=start-offsets[firstIndex]+1, lastCol=end===filePreview.value.length ||
            filePreview.value[end]==="\n" || filePreview.value[end-1]==="\n" ? undefined : end-offsets[lastIndex];
          if (!full) {
            columns.hidden=false;
            columns.textContent="Partial text · "+from+":"+col+"–"+to+":"+(lastCol??"end");
          }
          const duplicate=!full && quickOpen.exactSpan(selectedFile,selectedRepository,previewLines.revision,from,to,
            col,lastCol,filePreview.value[end-1]==="\n");
          if (full && overlap?.gaps.length) {
            const missing=overlap.gaps.reduce((sum,gap)=>sum+gap.last-gap.first+1,0);
            message+=" · "+(count-missing)+" already attached";
            if (overlap.last-overlap.first<256) {
              extend=true;
              alternate.hidden=false;
              alternate.disabled=locked || addingSelection || !by("promptRecall").hidden;
              alternate.textContent="Extend to "+overlap.first+"–"+overlap.last;
              alternate.onclick=()=>attachHighlight(false,false,true,"combine");
            }
          } else if (full && !overlap && quickOpen.containedPartials(selectedFile,selectedRepository,previewLines.revision,from,to).length) {
            extend=true;
            message+=" · Contains attached text";
            alternate.hidden=false;
            alternate.disabled=locked || addingSelection || !by("promptRecall").hidden;
            alternate.textContent=count===1?"Replace with full line":"Replace with full lines";
            alternate.onclick=()=>attachHighlight(false,false,true,"expandPartial");
          }
          const id=quickOpen.covered({path:selectedFile,repository:selectedRepository,revision:previewLines.revision,
            startLine:first+firstIndex,endLine:first+lastIndex});
          if (duplicate || !id && overlap && !overlap.gaps.length) {
            const ids=duplicate?[duplicate]:overlap.ids;
            message+=duplicate?" · Already in draft":" · Covered by "+ids.length+" excerpts";
            existing.hidden=false;
            existing.onclick=()=>quickOpen.review(ids[0]);
            if (ids.length>1) {
              existing.textContent="Inspect excerpts";
              existing.onclick=()=>selectionStatus.replaceChildren(...ids.map((entry,i)=>button("View excerpt "+(i+1),()=>quickOpen.review(entry))));
            }
            valid=false;
            alternate.hidden=duplicate?!slots:overlap.last-overlap.first>=256;
            alternate.textContent=duplicate?"Add another copy":"Combine "+overlap.first+"–"+overlap.last+" into one slot";
            alternate.disabled=locked || addingSelection;
            alternate.onclick=()=>attachHighlight(false,false,true,duplicate?"copy":"combine");
          } else if (id) {
            existing.hidden=false;
            existing.onclick=()=>quickOpen.review(id);
            separate=!full;
            valid=separate;
            message+=full ? " · Already in draft" : " · Included in attached lines";
          }
        }
      }
      if (count>256) {
        message+=" · Review "+Math.ceil(count/256)+" parts to attach complete lines.";
        splitSelection.hidden=false;
        splitSelection.onclick=()=>inspectParts(first+firstIndex,first+lastIndex);
      }
      else {
        const source=filePreview.textContent;
        const excerpt=source.slice(sourceOffset(source,start),sourceOffset(source,end));
        const bytes=new TextEncoder().encode(excerpt).length;
        if (excerpt.isWellFormed() && bytes<=64*1024) message+=" · ≈"+Math.ceil(bytes/4)+" text tokens";
        else {
          valid=false;
          message+=" · Select complete characters within 64 KiB.";
        }
      }
    }
    const capacity=by("sideSelectionSlots");
    capacity.hidden=!selectedRows || slots===8;
    capacity.textContent=slots ? slots+" slots left" : extend ? "Draft full · Extend in place" : "Draft full · Remove an attachment to add more";
    if (!slots && !extend && valid) { valid=false; message+=" · No slots left"; }
    by("sideKeepReading").textContent=separate ? "Add just this text separately" : "Add and keep reading";
    const comparison=by("sideRecordedCompare");
    if (!comparison.hidden) {
      const current=by("sideRecordedCurrent");
      current.textContent=selectedRows ? message+"\n"+filePreview.value.slice(start,Math.min(end,start+4096))+
        (end-start>4096 ? "…" : "") : "Highlight the corresponding current lines below to compare.";
    }
    syncCsv?.(selectedRows ? start : 0,selectedRows ? end : 0);
    if (csvBatch) {
      label=message=csvBatch.label+" · "+csvBatch.attach.textContent;
      reference="";
      valid=!csvBatch.attach.disabled;
      existing.hidden=alternate.hidden=columns.hidden=true;
    }
    previewInk.style.setProperty("--selection-lines",selectedRows);
    if (!selectedRows) previewInk.style.removeProperty("--wrapped-height");
    by("sidePreviewPane").toggleAttribute("data-selection",selectedRows>0);
    by("sideSelectionCount").textContent=message;
    const reason = !by("promptRecall").hidden ? "Return to your draft to attach files." :
      locked ? "Wait for the current turn to finish." : addingSelection ? "Attaching the selection…" :
      !previewId || !conversationKey || !selectedRows ? "Select lines in a file first." : valid ? "" : message;
    attachHighlighted.disabled = Boolean(reason);
    attachHighlighted.hidden = by("attachHighlightDetail").hidden = !previewId || !selectedRows;
    attachHighlighted.dataset.unavailableReason = reason;
    attachHighlighted.dataset.selectionLabel = label;
    by("attachHighlightDetail").textContent = reason || label;
    addSelection.disabled = fileReader.hidden || attachHighlighted.disabled;
    askSelection.disabled = addSelection.disabled || !!csvBatch;
    const csvCaption=by("sideCsvTable").hidden || by("sideCsvInclude").hidden ? "" :
      csvBatch ? (by("sideCsvSharedHeader").checked && by("sideCsvHeader").checked ? "Add with header" : "Add without header") : "Add without header · 1 slot";
    addSelection.textContent=csvCaption || "Add to message";
    addSelection.setAttribute("aria-label",csvCaption || "Add selected lines to message");
    by("sideKeepReading").hidden=addSelection.disabled;
    if (copyReference.dataset.reference!==reference) {
      selectionStatus.textContent="";
      copyReference.dataset.reference=reference;
    }
    copyReference.disabled=!reference || fileReader.hidden;
    copyReference.title=reference ? "Copy "+reference+" to reopen in Quick Open (Ctrl+P)" : "Select up to 256 complete lines";
  }
  copyReference.onclick=async()=>{
    const {reference}=copyReference.dataset;
    if (!reference) return;
    const id=previewId;
    let message;
    try {
      await api.copyText(reference);
      message="Copied "+reference+" · Paste in Quick Open (Ctrl+P)";
    } catch (error) { message=errorText(error); }
    if (id===previewId && reference===copyReference.dataset.reference) selectionStatus.textContent=message;
  };
  const lastRequestedLine=()=>rangeEnd.value || rangeEnd.validity.badInput ? rangeEnd.valueAsNumber : rangeStart.valueAsNumber;
  function validateRange() {
    const start=rangeStart.valueAsNumber, end=lastRequestedLine();
    let error="";
    if (Number.isSafeInteger(end) && end>=1 && start>end) error="First and last line are reversed.";
    else if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<1 || end<start)
      error="Start at line 1 or later. Leave Last line blank or enter a line at or after First line.";
    else if (previewLines?.eof && end>previewLines.last)
      error=previewLines.last ? "This file ends at line "+previewLines.last+"." : "This file is empty.";
    rangeForm.querySelector("button").disabled=!!error || !previewId;
    const help=by("sideRangeHelp");
    const paged=end-start>=256 && (start<previewLines?.first || end>previewLines?.last);
    help.textContent=rangeStart.value || rangeEnd.value ? error ||
      (paged ? "Read this range in parts of up to 256 lines." : "") : "";
    const last=previewLines?.last;
    if (start>end && end>=1) offerLineRange(end,start);
    else if (previewLines?.eof && last && start>last && end>=start) offerLineRange(Math.max(1,last-(end-start)),last);
    else if (previewLines?.eof && start>0 && start<=last && end>last) {
      const use=document.createElement("button");
      use.type="button";
      use.textContent="Use lines "+start+"–"+last;
      use.onclick=()=>{rangeEnd.value=last;validateRange();rangeForm.requestSubmit();};
      help.append(" ",use);
    }
    return !error && !!previewId;
  }
  function offerLineRange(first,last) {
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first<1 || last<first) return;
    const use=document.createElement("button");
    use.type="button";
    use.textContent="Use lines "+first+"–"+last;
    use.onclick=()=>{
      rangeStart.value=first;
      rangeEnd.value=last;
      if (validateRange()) rangeForm.requestSubmit();
    };
    by("sideRangeHelp").append(" ",use);
  }
  function highlightLines(start,end,direction) {
    if (!previewLines || start<previewLines.first || end>previewLines.last) return false;
    const {first,offsets}=previewLines;
    const top=filePreview.scrollTop, left=filePreview.scrollLeft;
    filePreview.focus({preventScroll:true});
    filePreview.setSelectionRange(offsets[start-first],offsets[end-first+1] ?? filePreview.value.length,direction);
    if (direction) filePreview.scrollTo(left,top);
    else scrollToSourceLine(start-first);
    selectionChanged();
    return true;
  }
  lineNumbers.onclick=event=>{
    if (!previewId || !previewLines) return;
    const y=event.clientY-lineNumbers.getBoundingClientRect().top+lineNumbers.scrollTop-
      parseFloat(getComputedStyle(lineNumbers).paddingTop);
    if (y<0 || y>=linePosition(previewLines.last-previewLines.first+1)) return;
    // Wrapped continuation rows share one source number, including after resizing.
    let low=0, high=previewLines.last-previewLines.first+1;
    while (low+1<high) {
      const mid=Math.floor((low+high)/2);
      if (linePosition(mid)<=y) low=mid;
      else high=mid;
    }
    const line=previewLines.first+low;
    // The native selection anchors both a manual selection and repeated Shift-clicks.
    // Its upper offset is exclusive, including when a whole line ends with CRLF.
    let anchor=line;
    if (event.shiftKey && highlighted && filePreview.selectionStart<filePreview.selectionEnd) {
      const offset=filePreview.selectionDirection==="backward" ? filePreview.selectionEnd-1 : filePreview.selectionStart;
      anchor=previewLines.first+previewLines.offsets.findLastIndex(start=>start<=offset);
    }
    const start=Math.min(anchor,line), end=Math.max(anchor,line);
    rangeStart.value=start;
    rangeEnd.value=start===end ? "" : end;
    validateRange();
    highlightLines(start,end,line<anchor ? "backward" : "forward");
  };
  rangeForm.oninput=()=>{ clearHighlight(); validateRange(); };
  rangeForm.onsubmit=event=>{
    event.preventDefault();
    if (!validateRange()) return;
    const start=rangeStart.valueAsNumber, end=lastRequestedLine();
    if (highlightLines(start,end)) return;
    if (end-start>=256) return inspectParts(start,end);
    void preview(selectedFile,{page:{startLine:start,endLine:end},highlightRange:true,
      repository:selectedRepository,repositoryLabel:selectedRepositoryLabel});
  };
  let pickerPosition;
  const inFilePicker = element => element?.closest?.("#quickOpenDialog, #fileTextDialog, #sideSearchCurrentFile, #commandPalette, #toolsToggle, #openCommandPalette");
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
      else if (documentDisplay.contains(e.target) || by("sideDocumentSource").contains(e.target)) return;
      else if (readerChanges.contains(e.target) || readerHunk.contains(e.target) || by("sideFilesRefresh").contains(e.target) ||
          by("sideMovedSelection").contains(e.target) || e.target===by("sideActiveFile")) return;
      else if (e.target===by("sideConsolidate") || e.target===by("sideViewSelection") || e.target===by("sideKeepReading") || by("sideCsvTools").contains(e.target) || by("sideCsvTable").contains(e.target)) return;
      else if (selectionStatus.contains(e.target) || lineNumbers.contains(e.target) || by("fileCompareDialog").contains(e.target) || e.target===by("backToComparison")) return;
      else if (!fileReader.hidden && e.target !== splitSelection && e.target !== addSelection && e.target !== askSelection && e.target !== copyReference && !by("sidePinFile").contains(e.target) &&
          !backToChat.contains(e.target) && !wrapButton.contains(e.target) && !viewToggle.contains(e.target) && !viewActions.contains(e.target) &&
          e.target !== by("fileTreeDivider") &&
          !by("centralTabs").contains(e.target) &&
          !inFilePicker(e.target) && !by("sideFindFile").contains(e.target) &&
          !by("sideFileTabs").contains(e.target) && !by("sideRange").contains(e.target) && !pageControls.contains(e.target) &&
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
  function recoverSelection(original,first,last,exact) {
    if (!previewLines || fileReader.hidden) return;
    const matches=quickRelocation(original,filePreview.value.split("\n"),previewLines.first)
      .filter(n=>n+original.length-1<=previewLines.last);
    const choose=(from,to,whole=false)=>{
      rangeStart.value=from;
      rangeEnd.value=to;
      highlightLines(from,to);
      if (whole || !exact) return;
      const start=previewLines.offsets[from-previewLines.first]+exact.offset;
      if (filePreview.value.slice(start,start+exact.text.length)!==exact.text) {
        clearHighlight();
        selectionStatus.textContent="The original characters no longer match.";
        return;
      }
      filePreview.setSelectionRange(start,start+exact.text.length);
      updateSelection();
    };
    selectionStatus.textContent=matches.length ? "Found the selected text. " : "The text changed in this preview. ";
    const lines=filePreview.value.split("\n");
    if (!matches.length && exact?.text) {
      const stops=previewLines.offsets, text=filePreview.value;
      for (let i=text.indexOf(exact.text), count=0;i!==-1 && count<8;i=text.indexOf(exact.text,i+1),count++) {
        const index=stops.findLastIndex(offset=>offset<=i);
        const line=previewLines.first+index, column=i-stops[index]+1;
        const candidate=button("Follow text to "+line+":"+column,()=>{
          highlightLines(line,previewLines.first+stops.findLastIndex(offset=>offset<i+exact.text.length));
          filePreview.setSelectionRange(i,i+exact.text.length);
          updateSelection();
        });
        candidate.title=lines[index];
        selectionStatus.append(candidate);
      }
    }
    for (const n of matches.slice(0,8)) {
      if (n===first && !exact) continue;
      const end=n+original.length-1;
      const move=button("Follow to "+n+"–"+end,()=>choose(n,end));
      move.title=lines.slice(Math.max(0,n-previewLines.first-1),end-previewLines.first+2).join("\n");
      selectionStatus.append(move);
      if (exact) selectionStatus.append(button("Whole lines "+n+"–"+end,()=>choose(n,end,true)));
    }
    if (first>=previewLines.first && last<=previewLines.last)
      selectionStatus.append(button("Keep lines "+first+"–"+last,()=>choose(first,last,true)));
  }
  async function attachHighlight(ask,savedSnapshot=false,stay=false,choice) {
    updateSelection();
    if (choice==="copy" || choice==="combine" || choice==="expandPartial") {
      const alternate=by("sideConsolidate");
      if (alternate.hidden || alternate.disabled) return;
      if (choice==="combine") choice="extend";
    } else if (attachHighlighted.disabled) return;
    if (csvBatch) return csvBatch.attach.click();
    const source = filePreview.textContent;
    const request = {workspaceKey,previewId,conversationKey,
      start:sourceOffset(source,filePreview.selectionStart),end:sourceOffset(source,filePreview.selectionEnd)};
    const {offsets,first:base,revision}=previewLines;
    const first=base+offsets.findLastIndex(offset=>offset<=filePreview.selectionStart);
    const last=base+offsets.findLastIndex(offset=>offset<filePreview.selectionEnd);
    const full=filePreview.selectionStart===offsets[first-base] && (filePreview.selectionEnd===(offsets[last-base+1] ?? filePreview.value.length) ||
      filePreview.value[filePreview.selectionEnd]==="\n");
    const partials=choice==="expandPartial" && full && quickOpen.containedPartials(selectedFile,selectedRepository,revision,first,last);
    if (choice==="expandPartial" && !partials?.length) return;
    const overlap=partials ? {first,last,ids:partials,gaps:[]} :
      full && !savedSnapshot ? quickOpen.overlap(selectedFile,selectedRepository,revision,first,last) : undefined;
    if (partials) choice="extend";
    const coordinates=by("sideSelectionColumns").textContent.replace(/^Partial text · /,"");
    const gaps=overlap?.gaps.map(({first,last})=>first===last?String(first):first+"–"+last).join(", ");
    const exact=full?undefined:{offset:filePreview.selectionStart-offsets[first-base],
      text:filePreview.value.slice(filePreview.selectionStart,filePreview.selectionEnd)};
    if (!choice && overlap?.gaps.length) {
      const missing=overlap.gaps.reduce((n,r)=>n+r.last-r.first+1,0);
      const choose=mode=>()=>{
        if (request.previewId===previewId && request.conversationKey===conversationKey) void attachHighlight(ask,false,stay,mode);
      };
      selectionStatus.textContent=(last-first+1-missing)+" lines already attached. Missing "+gaps+". ";
      const option=(name,mode,cost)=>{
        const total=by("attachment").childElementCount+cost;
        const action=button(name+" · "+total+"/8",choose(mode));
        if (total>8) {
          action.disabled=true;
          action.title="Remove "+(total-8)+" attachments first.";
        }
        selectionStatus.append(action);
      };
      if (overlap.last-overlap.first<256)
        option("Extend to "+overlap.first+"–"+overlap.last,"extend",1-overlap.ids.length);
      option("Add "+missing+" missing lines","missing",overlap.gaps.length);
      option("Keep separate","separate",1);
      return;
    }
    addingSelection = true;
    updateSelection();
    try {
      let result;
      if (overlap && (choice==="extend" || choice==="missing")) {
        const parts=choice==="extend"?[overlap]:overlap.gaps;
        await draftExcerpts(parts.map(({first:startLine,last:endLine})=>({
          path:selectedFile,repository:selectedRepository,revision,startLine,endLine,padding:0,
          lines:Array.from({length:endLine-startLine+1},(_,i)=>startLine+i)
        })),true,choice==="extend"?{extend:overlap.ids,expandPartial:!!partials}:undefined);
      } else result=await api.addFileSelection({...request,savedSnapshot});
      if (request.conversationKey === conversationKey && request.previewId === previewId) {
        if (result?.changed) {
          const reload=document.createElement("button"), keep=document.createElement("button");
          reload.type=keep.type="button";
          reload.textContent="Reload and reselect";
          keep.textContent="Attach saved snapshot";
          reload.onclick=async()=>{
            const path=selectedFile, repository=selectedRepository;
            const original=filePreview.value.split("\n").slice(first-base,last-base+1);
            await preview(path,{repository,repositoryLabel:selectedRepositoryLabel,refresh:true});
            if (request.conversationKey===conversationKey && path===selectedFile && repository===selectedRepository &&
                request.previewId!==previewId) recoverSelection(original,first,last,exact);
          };
          keep.onclick=()=>{
            if (request.previewId===previewId && request.conversationKey===conversationKey &&
                request.start===sourceOffset(source,filePreview.selectionStart) && request.end===sourceOffset(source,filePreview.selectionEnd))
              attachHighlight(ask,true);
            else selectionStatus.textContent="The selection changed. Review it again before attaching.";
          };
          selectionStatus.replaceChildren("The file changed or is unavailable. The saved selection may be out of date. ",reload," ",keep);
          reload.focus();
          return;
        }
        clearHighlight();
        if (stay) {
          const span=choice==="missing"?gaps:choice==="extend"?overlap.first+"–"+overlap.last:full?first+"–"+last:coordinates;
          selectionStatus.textContent="Attached "+span+" · "+Math.max(0,8-by("attachment").childElementCount)+" slots left. ";
          selectionStatus.append(button("Return to draft",()=>{setReader(false,true);by("prompt").focus();}));
          return;
        }
        const origin=pickerOrigin;
        setReader(false,true);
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
        (fileReader.hidden ? by("status") : selectionStatus).textContent = errorText(error);
    } finally { addingSelection = false; updateSelection(); }
  }
  addSelection.onclick = () => attachHighlight(false);
  by("sideKeepReading").onclick=()=>attachHighlight(false,false,true);
  attachHighlighted.onclick = () => attachHighlight(false);
  askSelection.onclick = () => attachHighlight(true);
  function closeTurnReview() {
    recordedFile = undefined;
    turnReview.hidden = true;
    turnDiff.replaceChildren();
    by("sideOpenCurrent").disabled = false;
    by("sideOpenCurrent").textContent = "Open current file";
    by("sideTurnStatus").textContent = "";
  }
  function rememberFileLocation() {
    if (!shownLocation) return;
    if (!shownLocation.file && fileDocument.visible) {
      fileDocument.rememberPosition();
      fileTabs.savePosition();
      return;
    }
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
    const copy=by("sideCopyRecorded"), status=by("sideTurnStatus");
    copy.textContent="Copy patch";
    copy.onclick=async()=>{
      try { await api.copyText(file.diffs.join("\n")); copy.textContent="Copied"; }
      catch { copy.textContent="Copy failed · Retry"; }
    };
    status.textContent="Checking current path…";
    api.files({action:"peek",path:file.path,workspaceKey,...searchScope("")}).then(()=>{
      if (recordedFile===file && !by("sideOpenCurrent").disabled) status.textContent="";
    }).catch(error=>{
      if (recordedFile===file && !by("sideOpenCurrent").disabled) showMissingPath(errorText(error));
    });
    setReader(true);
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
    const origin = by("sideChangedList").querySelector('[aria-current="true"]') || by("sideFilesRefresh");
    (isPaneVisible("files") ? origin : by("prompt")).focus();
  };
  function showMissingPath(message) {
    by("sideOpenCurrent").textContent="Retry original path";
    const find=document.createElement("button");
    find.type="button";
    find.textContent="Find by filename";
    find.onclick=()=>quickOpen.open(recordedFile.path.split("/").at(-1));
    by("sideTurnStatus").replaceChildren(message+" ",find);
  }
  by("sideOpenCurrent").onclick = () => preview(recordedFile.path,{diff:recordedFile.diffs[0]});
  let syncCsv, rememberTable, csvBatch, snapshotRecords, restoreRecords;
  const csvViews=new Map();
  function setupTable(path,paged) {
    const tools=by("sideCsvTools"),toggle=by("sideTableToggle"), pane=by("sideCsvTable");
    const header=by("sideCsvHeader"),pin=by("sideCsvPin"),issue=by("sideCsvIssue"),status=by("sideCsvStatus");
    rememberTable?.();
    rememberTable=undefined;
    const delimiter=by("sideCsvDelimiter"),pages=by("sideCsvPage"), expand=by("sideCsvExpand");
    const include=by("sideCsvInclude"), attach=include.querySelector(":scope > button");
    const spaces=by("sideCsvSpaces"), shared=by("sideCsvSharedHeader");
    const filter=by("sideCsvMissing"), outside=by("sideCsvHidden");
    const reason=by("sideCsvReason"), interval=by("sideCsvInterval");
    reason.parentElement.hidden=interval.hidden=true;
    snapshotRecords=restoreRecords=undefined;
    filter.parentElement.hidden=true;
    outside.textContent="";
    const restoreRows=by("sideCsvRestore"), enlarge=by("sideCsvEnlarge");
    restoreRows.hidden=true;
    function enlargeRecords(enabled) {
      include.toggleAttribute("data-expanded",enabled);
      enlarge.textContent=enabled?"Return to table":"Expand preview";
      enlarge.setAttribute("aria-expanded",String(enabled));
    }
    enlargeRecords(false);
    enlarge.onclick=()=>enlargeRecords(!include.hasAttribute("data-expanded"));
    include.ontoggle=()=>{if (!include.open) enlargeRecords(false);};
    spaces.parentElement.hidden=shared.parentElement.hidden=true;
    shared.checked=true;
    const another=button("Add another copy",()=>saveBatch(true));
    another.hidden=true;
    include.querySelector("[data-another]")?.remove();
    another.dataset.another="";
    include.append(another);
    let saveBatch;
    include.open=false;
    include.hidden=expand.hidden=pages.hidden=delimiter.parentElement.hidden=true;
    tools.hidden=toggle.hidden=pane.hidden=header.parentElement.hidden=pin.parentElement.hidden=true;
    issue.replaceChildren();
    status.textContent="";
    pane.replaceChildren();
    syncCsv=csvBatch=undefined;
    toggle.onclick=header.onchange=pin.onchange=null;
    if (!/\.(?:csv|tsv)$/i.test(path)) return;
    tools.hidden=false;
    if (paged) { issue.textContent="Table view unavailable for a partial file.";return; }
    const key=JSON.stringify([workspaceKey,selectedRepository,path]);
    const state=csvViews.get(key) || {};
    const detected=/\.tsv$/i.test(path)?"\t":csvDelimiter(filePreview.value);
    let skipBlank=!!state.skipBlank, chosen=!!state.chosen, decided=!!state.decided;
    const picked=new Set();
    let pickedAt, fieldName="", rangeEnd;
    spaces.checked=!!state.spaces;
    delimiter.parentElement.hidden=false;
    delimiter.value=state.delimiter ?? (detected==="\t"?"tab":detected);
    let anchor,links=[],selection,rows=[],moving,firstPicked=false,currentDelimiter=delimiter.value;
    const parses=new Map();
    const activeRows=()=>picked.size ? [...picked] : anchor===undefined || rangeEnd===undefined ? [] :
      Array.from({length:Math.abs(rangeEnd-anchor)+1},(_,i)=>Math.min(anchor,rangeEnd)+i);
    const missingKind=(row,col)=>{
      const value=row.cells[col];
      if (value===undefined) return "Absent column";
      if (value==="") return "Empty";
      return value.trim() ? "" : "Whitespace";
    };
    const matches=i=>{
      if (!filter.value) return true;
      const kind=missingKind(rows[i],Number(filter.value)-1);
      return !!kind && (!reason.value || kind===reason.value);
    };
    function updateReasons(saved) {
      reason.replaceChildren(new Option("All missing",""));
      reason.parentElement.hidden=!filter.value || pane.hidden;
      if (!filter.value) return;
      const counts=new Map();
      for (let i=firstRecord();i<rows.length;i++) {
        const name=missingKind(rows[i],Number(filter.value)-1);
        if (name) counts.set(name,(counts.get(name)||0)+1);
      }
      for (const [name,n] of counts) reason.add(new Option(name+" · "+n,name));
      if (counts.has(saved)) reason.value=saved;
    }
    const headingsForTable=()=>{
      const labels=csvHeadings(rows[0].cells,header.checked);
      const width=rows.reduce((n,r)=>Math.max(n,r.cells.length),0);
      while (labels.length<width) labels.push("Extra "+(labels.length+1));
      return labels;
    };
    const filterKey=()=>filter.value && filter.selectedOptions[0]?.dataset.heading;
    snapshotRecords=()=>{
      if (!rows || pane.hidden || !picked.size) return;
      return {checked:shared.checked, expanded:include.open,
        spans:[...picked].map(i=>{
          const {start,end,fields}=rows[i];
          return {start,end,text:filePreview.value.slice(fields[0].first,fields.at(-1).last)};
        })};
    };
    restoreRecords=saved=>{
      if (!saved || pane.hidden || !rows) return;
      const chosen=[];
      const byLine=new Map(rows.map((r,i)=>[r.start,i]));
      const skipped=[];
      for (const {start,end,text} of saved.spans) {
        const i=byLine.get(start),r=rows[i];
        if (i>=firstRecord() && r.end===end && text===filePreview.value.slice(r.fields[0].first,r.fields.at(-1).last)) chosen.push(i);
        else skipped.push(start);
      }
      if (skipped.length) {
        clearHighlight();
        issue.append("Check changed records before adding · lines "+skipped.join(", "));
      }
      restore(chosen,saved.checked,saved.expanded);
    };
    function restore(records,checked,expanded) {
      picked.clear();
      anchor=rangeEnd=undefined;
      if (!records.length) {clearHighlight();return;}
      shared.checked=checked;
      for (const i of records) picked.add(i);
      selectSavedRow();
      include.open=expanded;
    }
    const filteredPage=i=>Math.floor(rows.slice(firstRecord(),i).filter((_,at)=>matches(firstRecord()+at)).length/limit);
    const limit=250;
    let page=state.page||0;
    header.checked=state.header??true;
    pin.checked=!!state.pin;
    pane.toggleAttribute("data-pin",pin.checked);
    rememberTable=()=>{
      csvViews.delete(key);
      csvViews.set(key,{header:header.checked,spaces:spaces.checked,decided,pin:pin.checked,delimiter:delimiter.value,skipBlank,chosen,
        filter:filterKey(),reason:reason.value,open:!pane.hidden,page,top:pane.scrollTop,left:pane.scrollLeft});
      if (csvViews.size>48) csvViews.delete(csvViews.keys().next().value);
    };
    const firstRecord=()=>header.checked?1:0;
    function select(index,extend,toggle=false) {
      interval.hidden=true;
      if (!toggle && !extend) firstPicked=false;
      fieldName="";
      restoreRows.hidden=true;
      if (toggle) {
        if (!picked.size && anchor!==undefined) {
          const last=rangeEnd??anchor;
          for (let i=Math.min(anchor,last);i<=Math.max(anchor,last);i++) picked.add(i);
        }
        if (picked.has(index)) picked.delete(index);
        else picked.add(index);
        if (!picked.size) {anchor=undefined;selection=undefined;clearHighlight();return;}
        if (!picked.has(index)) index=[...picked].at(-1);
      } else picked.clear();
      selection=undefined;
      if (!extend || anchor===undefined) anchor=index;
      rangeEnd=index;
      let start=rows[Math.min(index,anchor)].start,end=rows[Math.max(index,anchor)].end;
      if (extend && filter.value) {
        for (let i=Math.min(index,anchor);i<=Math.max(index,anchor);i++) if (matches(i)) picked.add(i);
        if (picked.size<Math.abs(index-anchor)+1) {
          const from=start,to=end;
          interval.hidden=false;
          interval.textContent="Include all source lines "+from+"–"+to;
          interval.onclick=()=>{interval.hidden=true;picked.clear();pickedAt=undefined;selection=undefined;highlightLines(from,to);};
          start=rows[index].start;
          end=rows[index].end;
        } else picked.clear();
      }
      moving=index;
      if (!links[index]) {
        page=filteredPage(index);
        render();
      }
      pickedAt=[previewLines.offsets[start-1],previewLines.offsets[end]??filePreview.value.length].join(":");
      highlightLines(start,end);
      moving=undefined;
      links[index]?.focus({preventScroll:true});
    }
    function markPickedLines() {
      if (!lineNumbers.children.length && picked.size && previewLines && filePreview.wrap==="off") {
        const marks=Array.from({length:previewLines.lineCount},(_,i)=>{
          const line=document.createElement("span");
          line.textContent=String(i+1);
          return line;
        });
        lineNumbers.replaceChildren(...marks);
        lineNumbers.scrollTop=filePreview.scrollTop;
      }
      for (const el of lineNumbers.querySelectorAll("[data-picked]")) delete el.dataset.picked;
      for (const i of picked) for (let j=rows[i].start;j<=rows[i].end;j++) {
        const mark=lineNumbers.children[j-1];
        if (mark) mark.dataset.picked=i===rangeEnd?"current":"other";
      }
    }
    function drawCell(node,value,field,from,to) {
      node.replaceChildren();
      const lines=value.split("\n");
      for (const [i,line] of lines.entries()) {
        const part=document.createElement("span");
        part.textContent=line;
        if (spaces.checked && line.trim()==="") part.dataset.blank=line ? line.replaceAll(" ","·").replaceAll("\t","⇥") : "∅";
        if (from<=field.line+i && field.line+i<=to) part.dataset.included="";
        if (i) node.append("\n");
        node.append(part);
      }
    }
    function render() {
      const table=document.createElement("table");
      links=[];
      selection=undefined;
      const indexes=rows.map((_,i)=>i).filter(i=>i>=firstRecord() && matches(i));
      const total=indexes.length;
      page=Math.max(0,Math.min(page,Math.ceil(total/limit)-1));
      const first=page*limit,last=Math.min(first+limit,total);
      pages.hidden=total<=limit;
      pages.querySelector("span").textContent=(first+1)+"–"+last+" of "+total;
      by("sideCsvPrevious").disabled=!page;
      by("sideCsvNext").disabled=last===total;
      const addRow=(labels,index)=>{
        const tr=table.insertRow();
        for (const value of ["Lines",...Array.from({length:headings.length},(_,i)=>labels[i])]) {
          const td=document.createElement(index===undefined?"th":"td");
          if (index!==undefined && !tr.cells.length) {
            const {start,end}=rows[index];
            const action=button(start===end?String(start):start+"–"+end,e=>select(index,e.shiftKey,e.ctrlKey||e.metaKey));
            action.title="Shift+click extends. Ctrl+click or Ctrl+Space toggles records.";
            action.setAttribute("aria-keyshortcuts","Control+Space");
            action.onkeydown=e=>{
              if (e.ctrlKey && e.code==="Space") {e.preventDefault();select(index,false,true);return;}
              if (!e.shiftKey || !["ArrowUp","ArrowDown"].includes(e.key)) return;
              e.preventDefault();
              const delta=e.key==="ArrowUp"?-1:1;
              let next=index+delta;
              while (next>=firstRecord() && next<rows.length && !matches(next)) next+=delta;
              if (next>=firstRecord() && next<rows.length) select(next,true);
            };
            links[index]=action;
            td.append(action);
          } else if (index!==undefined) {
            const col=tr.cells.length-1, field=rows[index].fields[col];
            if (value===undefined) {
              td.textContent="Absent";
              td.dataset.irregular="";
              td.title="No source field in this record";
              tr.append(td);
              continue;
            }
            if (col>=rows[0].cells.length) {td.dataset.irregular="";td.title="Extra field";}
            const action=button("",()=>{
              const prior=activeRows();
              if (prior.length>1) {
                const wasOpen=include.open,hadHeader=shared.checked;
                restoreRows.hidden=false;
                restoreRows.textContent="Restore "+prior.length+" records";
                restoreRows.onclick=()=>{
                  const valid=prior.filter(i=>i>=firstRecord() && rows[i]);
                  if (!valid.length) return;
                  restore(valid,hadHeader,wasOpen);
                };
              }
              picked.clear();
              rangeEnd=undefined;
              fieldName="Line "+field.line+" · "+headings[col]+(field.first===field.last?" · Empty field":"");
              filePreview.focus({preventScroll:true});
              filePreview.setSelectionRange(field.first,field.last);
              scrollToSourceLine(field.line-1,field.first-previewLines.offsets[field.line-1]);
              selection=undefined;
              selectionChanged();
              status.textContent=fieldName;
              if (field.first===field.last) {
                expand.hidden=false;
                expand.onclick=()=>select(index,false);
              }
            });
            action.className="csv-field";
            td.onclick=event=>{if (event.target===td) action.click();};
            action.title="Select "+headings[col]+" on line "+field.line;
            action.setAttribute("aria-label",action.title+" · "+(value||"Empty field"));
            drawCell(action,value,field);
            td.append(action);
          } else td.textContent=value;
          tr.append(td);
        }
      };
      const headings=headingsForTable();
      addRow(headings);
      for (const i of indexes.slice(first,last)) addRow(rows[i].cells,i);
      pane.replaceChildren(table);
      pane.style.setProperty("--lines-width",table.rows[0].cells[0].offsetWidth+"px");
      pane.scrollTop=0;
    }
    function changePage(delta) {
      page+=delta;
      render();
      syncCsv(filePreview.selectionStart,filePreview.selectionEnd,true);
    }
    by("sideCsvPrevious").onclick=()=>changePage(-1);
    by("sideCsvNext").onclick=()=>changePage(1);
    syncCsv=(start,end,changingPage=false)=>{
      if (pane.hidden || !previewLines || selection===start+":"+end+":"+by("attachment").childElementCount) return;
      csvBatch=undefined;
      const {offsets,revision}=previewLines;
      const first=start<end ? rows.findIndex(row=>(offsets[row.end]??filePreview.value.length)>start) : -1;
      const last=first<0?-1:rows.findLastIndex(row=>offsets[row.start-1]<end);
      if (moving===undefined && !changingPage) {
        anchor=first>=firstRecord()?first:undefined;
        rangeEnd=last>=firstRecord()?last:undefined;
      }
      const target=moving??first;
      if (!changingPage && target>=firstRecord() && !links[target]) {
        page=filteredPage(target);
        render();
      }
      selection=start+":"+end+":"+by("attachment").childElementCount;
      if (pickedAt!==start+":"+end) picked.clear();
      const hiddenCount=filter.value ? activeRows().filter(i=>!matches(i)).length : 0;
      outside.replaceChildren();
      if (hiddenCount) {
        const prior=activeRows(),hidden=prior.filter(i=>!matches(i)), visible=prior.filter(matches);
        const hadHeader=shared.checked, wasOpen=include.open;
        const details=document.createElement("details"),summary=document.createElement("summary");
        summary.textContent=hiddenCount+" selected outside filter";
        details.append(summary,"Hidden lines "+hidden.map(i=>rows[i].start).join(", ")+" ",button("Keep visible only",()=>{
          restore(visible,hadHeader,wasOpen);
          restoreRows.textContent="Undo · restore "+prior.length+" records";
          restoreRows.hidden=false;
          restoreRows.onclick=()=>{restoreRows.hidden=true;restore(prior,hadHeader,wasOpen);};
        }));
        outside.append(details);
      }
      markPickedLines();
      links.forEach((action,i)=>{
        const tr=action.closest("tr"), row=rows[i];
        const active=picked.size ? picked.has(i) : first>=0 && i>=first && i<=last;
        const stop=offsets[row.end]??filePreview.value.length;
        const partial=active && !picked.size && (start>offsets[row.start-1] || end<stop-(filePreview.value[stop-1]==="\n"?1:0));
        action.setAttribute("aria-pressed",String(active));
        tr.toggleAttribute("data-selected",active && !partial);
        if (partial || tr.hasAttribute("data-partial")) {
          const from=partial?offsets.findLastIndex(n=>n<=start)+1:undefined, to=offsets.findLastIndex(n=>n<end)+1;
          row.fields.forEach((field,col)=>{
            const cell=tr.cells[col+1].firstChild;
            const overlaps=partial && field.first<end && field.last>start;
            drawCell(cell,row.cells[col],field,overlaps?from:undefined,to);
            cell.toggleAttribute("data-current-field",overlaps && field.first===start && field.last===end);
          });
          tr.toggleAttribute("data-partial",partial);
        }
      });
      if (!changingPage && links[target]) {
        const node=links[target],rect=node.getBoundingClientRect(),box=pane.getBoundingClientRect();
        const top=box.top+pane.querySelector("th").offsetHeight;
        if (rect.top<top || rect.bottom>box.bottom-18) pane.scrollTop+=rect.top-(top+box.bottom)/2;
      }
      status.textContent="";
      expand.hidden=include.hidden=true;
      if (first<0 || last<first) return;
      const from=rows[first].start,to=rows[last].end;
      const total=last-Math.max(first,firstRecord())+1;
      const visible=links.filter((node,i)=>node && i>=first && i<=last).length;
      if (visible<total && !filter.value) {
        const target=!links[first] && first>=firstRecord()?first:last;
        status.append(visible+" of "+total+" selected records on this page · ",
          button("Show line "+rows[target].start,()=>{
            changePage(Math.floor((target-firstRecord())/limit)-page);
            links[target]?.scrollIntoView({block:"center"});
          }));
      }
      const stop=offsets[to]??filePreview.value.length;
      if (start>offsets[from-1] || stop>end && !(stop===end+1 && filePreview.value[end]==="\n")) {
        status.textContent=(fieldName?fieldName+" · ":"")+"Partial record · only highlighted text will be attached";
        expand.hidden=false;
        expand.onclick=()=>highlightLines(from,to);
        return;
      }
      const multi=picked.size>1, withHeader=header.checked && (!multi || shared.checked);
      if (!previewId || !multi && (!header.checked || !first) || to-from>=256 || rows[0].end>256) return;
      const records=multi?[...picked].sort((a,b)=>a-b).map(i=>[rows[i].start,rows[i].end]):[[from,to]];
      if (multi) status.textContent=records.length+" records · "+records.map(([a,b])=>a===b?a:a+"–"+b).join(", ");
      include.querySelector("summary").textContent=multi?"Preview records · "+(withHeader?"one header":"no header"):"Include column names";
      shared.parentElement.hidden=!multi || !header.checked;
      const grouped=csvRecordRanges(records);
      const ranges=[...(withHeader?[[rows[0].start,rows[0].end]]:[]),...grouped].map(([startLine,endLine])=>({
        path,repository:selectedRepository,revision,startLine,endLine,padding:0,
        lines:Array.from({length:endLine-startLine+1},(_,i)=>startLine+i)
      }));
      const covered=ranges.map(range=>quickOpen.covered(range)), missing=ranges.filter((_,i)=>!covered[i]);
      const text=items=>items.map(({startLine,endLine})=>filePreview.value.slice(offsets[startLine-1],offsets[endLine])).join("");
      const slots=8-by("attachment").childElementCount;
      include.hidden=false;
      const preview=include.querySelector("pre");
      preview.replaceChildren();
      const bounds=(a,b)=>a===b ? String(a) : a+"–"+b;
      ranges.forEach(({startLine,endLine},n)=>{
        const gap=n && ranges[n-1].endLine+1;
        if (gap && startLine>gap) preview.append("… omitted "+bounds(gap,startLine-1)+" …\n");
        preview.append((covered[n] ? "In draft" : "Slot "+ranges.slice(0,n+1).filter((_,i)=>!covered[i]).length)+
          (withHeader && !n ? " · Header" : " · Lines "+bounds(startLine,endLine))+"\n");
        for (const row of rows) {
          if (row.start<startLine) continue;
          if (row.end>endLine) break;
          const jump=button(bounds(row.start,row.end),()=>{
            enlargeRecords(false);
            scrollToSourceLine(row.start-1);
            status.textContent="Showing source lines "+bounds(row.start,row.end)+" · Selection unchanged";
          });
          jump.title="Reveal source lines "+jump.textContent;
          preview.append(jump," "+filePreview.value.slice(offsets[row.start-1],offsets[row.end]).trimEnd()+"\n");
        }
      });
      if (!multi) preview.append("Without header · Lines "+bounds(from,to)+" · 1 slot");
      const label=!withHeader?"Add records without header":covered[0]?"Reuse header · Add records":covered.slice(1).every(Boolean)?"Add header only":"Add header and records";
      attach.textContent=!missing.length?"Already in draft · View in draft":
        label+" · "+missing.length+(missing.length===1?" slot":" slots")+" · ≈"+Math.ceil(new TextEncoder().encode(text(missing)).length/4)+" text tokens";
      attach.disabled=slots<missing.length || addingSelection || locked;
      if (multi) csvBatch={label:status.textContent,attach};
      another.hidden=!!missing.length;
      another.disabled=slots<ranges.length || addingSelection || locked;
      if (slots<missing.length) attach.textContent+=" · Free "+(missing.length-slots)+" more";
      attach.onclick=()=>missing.length ? saveBatch(false) : quickOpen.review(covered.at(-1));
      saveBatch=async copy=>{
        const id=previewId, chat=conversationKey;
        if (addingSelection || (copy ? another : attach).disabled) return;
        addingSelection=attach.disabled=another.disabled=true;
        try {
          await draftExcerpts(copy?ranges:missing,true);
          if (previewId!==id || chat!==conversationKey) return;
          clearHighlight();
          picked.clear();
          selectionStatus.textContent=multi ? "Attached "+records.length+" records." : (!copy && covered[0]?"Reused column names and attached records ":"Attached column names and records ")+from+"–"+to+".";
        } catch (error) {
          if (id===previewId && chat===conversationKey) selectionStatus.textContent=errorText(error);
        } finally {addingSelection=false;selection=undefined;updateSelection();}
      };
    };
    function show(open) {
      csvBatch=undefined;
      pane.hidden=!open;
      toggle.textContent=open?"Source only":"Table view";
      toggle.setAttribute("aria-pressed",String(open));
      pages.hidden=expand.hidden=include.hidden=true;
      spaces.parentElement.hidden=header.parentElement.hidden=pin.parentElement.hidden=status.hidden=!open;
      filter.parentElement.hidden=!open;
      reason.parentElement.hidden=!open || !filter.value;
      if (!open) interval.hidden=true;
      outside.hidden=!open;
      if (!open) restoreRows.hidden=true;
      if (open) render();
      if (open || picked.size) updateSelection();
    }
    function parse(open) {
      issue.replaceChildren();
      const separator=delimiter.value==="tab"?"\t":delimiter.value;
      rows=csvRecords(filePreview.value,(line,reason,uneven)=>{
        issue.append(reason+" · ",button("Go to line "+line,()=>highlightLines(line,line)));
        if (uneven?.length>1) {
          let current=0;
          const item=document.createElement("span"),go=button("",()=>highlightLines(uneven[current].start,uneven[current].end));
          const move=step=>{
            current=(current+step+uneven.length)%uneven.length;
            const row=uneven[current];
            item.textContent=(current+1)+" of "+uneven.length+" inconsistent rows · "+reason.replace(/found \d+$/,"found "+row.cells.length);
            go.textContent="Go to line "+row.start;
            if (step) highlightLines(row.start,row.end);
          };
          issue.replaceChildren(item,go,button("Previous issue",()=>move(-1)),button("Next issue",()=>move(1)));
          move(0);
        }
        if (!skipBlank && uneven && csvRecords(filePreview.value,()=>{},separator,true))
          issue.append(button("Skip blank rows",()=>{skipBlank=true;parse(true);}));
      },separator,skipBlank,true,true);
      if (rows && !decided && header.checked && csvLikelyData(rows))
        issue.append("First row looks like data. ",button("Treat first row as data",()=>{header.checked=false;header.onchange();}));
      if (skipBlank) issue.append(button("Show blank rows",()=>{skipBlank=false;parse(open);}));
      if (rows && !chosen) for (const option of delimiter.options) {
        if (option.selected) continue;
        const alternate=csvRecords(filePreview.value,()=>{},option.value==="tab"?"\t":option.value,skipBlank);
        if (!alternate) continue;
        issue.append(" Check delimiter ",button("Use "+option.text+" · "+alternate[0].cells.slice(0,3).join(" / ").slice(0,64),()=>{
          delimiter.value=option.value;
          delimiter.onchange();
        }));
      }
      toggle.hidden=!rows;
      const priorFilter=filterKey(),priorReason=reason.value;
      filter.replaceChildren(new Option("All records",""));
      if (rows) headingsForTable().forEach((name,col)=>{
        const count=rows.filter((row,index)=>index>=firstRecord() && missingKind(row,col)).length;
        if (count) {
          const option=new Option(name+" · "+count,String(col+1));
          option.dataset.heading=name;
          filter.add(option);
        }
      });
      const heading=initialParse?state.filter:priorFilter;
      if (heading) {
        const match=[...filter.options].find(o=>o.dataset.heading===heading);
        if (match) filter.value=match.value;
        else issue.append(" Missing-value filter cleared · "+heading+" is absent or complete.");
      }
      updateReasons(initialParse?state.reason:priorReason);
      initialParse=false;
      show(!!rows && open);
    }
    header.onchange=()=>{
      decided=true;
      if (header.checked) {
        const records=activeRows();
        firstPicked=records.includes(0);
        if (firstPicked) {
          picked.clear();
          records.filter(Boolean).forEach(i=>picked.add(i));
          if (picked.size) selectSavedRow();
          else {anchor=rangeEnd=undefined;clearHighlight();}
        }
      } else if (firstPicked) {
        activeRows().forEach(i=>picked.add(i));
        picked.add(0);
        selectSavedRow();
        firstPicked=false;
      }
      parse(true);
    };
    function selectSavedRow() {
      const current=[...picked].at(-1);
      picked.delete(current);
      anchor=undefined;
      select(current,false,true);
    }
    shared.onchange=()=>{selection=undefined;updateSelection();};
    spaces.onchange=()=>show(true);
    pin.onchange=()=>pane.toggleAttribute("data-pin",pin.checked);
    toggle.onclick=()=>show(pane.hidden);
    filter.onchange=()=>{interval.hidden=true;updateReasons();changePage(-page);};
    reason.onchange=()=>{interval.hidden=true;changePage(-page);};
    delimiter.onchange=()=>{
      if (rows) parses.set(currentDelimiter,{records:activeRows(),firstPicked,header:header.checked,shared:shared.checked,open:include.open});
      page=0;
      anchor=rangeEnd=undefined;
      picked.clear();
      clearHighlight();
      restoreRows.hidden=true;
      chosen=true;
      currentDelimiter=delimiter.value;
      const previous=parses.get(currentDelimiter);
      firstPicked=!!previous?.firstPicked;
      header.checked=previous?.header??true;
      shared.checked=previous?.shared??true;
      parse(true);
      if (!rows || !previous) return;
      const restored=previous.records.filter(i=>i>=firstRecord() && rows[i]);
      restored.forEach(i=>picked.add(i));
      if (picked.size) selectSavedRow();
      include.open=previous.open;
      const unavailable=previous.records.length-restored.length;
      if (unavailable) issue.append(" "+unavailable+" records no longer available.");
    };
    let initialParse=true;
    parse(state.open);
    if (state.open) requestAnimationFrame(()=>{
      if (!pane.hidden && path===selectedFile && rows) pane.scrollTo(state.left||0,state.top||0);
    });
  }
  function setPreviewText(text, path = "",paged=false) {
    filePreview.textContent = text;
    setupTable(path,paged);
    // The overlay follows the textarea's normalized line endings and scroll position.
    // Selection offsets and attachments continue to use the original source above.
    const language = /\.([\w+]+)$/.exec(path)?.[1] || "";
    const painted = desktopSyntax.paint(syntaxText, filePreview.value, language);
    if (!painted) syntaxText.replaceChildren();
    filePreview.classList.toggle("syntax-visible", painted);
    alignPreviewInk();
  }
  function alignChanges() {
    if (!previewLines || !readerChanges.childElementCount) return;
    readerOverview.hidden=filePreview.scrollHeight<=filePreview.clientHeight;
    const height=parseFloat(getComputedStyle(filePreview).lineHeight);
    const extent=Math.max(1,linePosition(previewLines.lineCount));
    for (const mark of readerChanges.children) {
      const start=Number(mark.dataset.line)-previewLines.first;
      const y=linePosition(start);
      mark.style.top=(8+y)+"px";
      const size=mark.dataset.end ? linePosition(Number(mark.dataset.end)-previewLines.first+1)-y : height;
      mark.style.height=size+"px";
      const tick=readerOverview.children[mark.dataset.index];
      tick.style.top="min(calc(100% - 3px), "+(100*y/extent)+"%)";
      tick.style.height=(100*size/extent)+"%";
    }
  }
  let markerGeneration=0;
  async function loadReaderChanges() {
    const id=previewId, ticket=++markerGeneration;
    readerChanges.replaceChildren();
    readerOverview.replaceChildren();
    if (!id || !previewLines || fileReader.hidden) return;
    const known=treeRequested && !gitPending && selectedRepository===treeRepository;
    const kinds=known ? gitEdits.get(selectedFile) : ["unstaged","staged"];
    if (!kinds?.some(kind=>kind==="staged" || kind==="unstaged")) return;
    let patches;
    try {
      patches=await api.files({action:"previewChanges",previewId:id,workspaceKey,kinds,
        repository:selectedRepository,sessionId:fileSessionId});
    } catch { return; } // A file remains readable without a Git worktree.
    if (ticket!==markerGeneration || id!==previewId || !previewLines || !patches?.length) return;
    const marks=readerChangeMarks(patches,filePreview.value.split("\n"),previewLines.first,previewLines.last,previewLines.eof);
    for (const {kind,hunk,line,end,deletion} of marks) {
      const mark=document.createElement("button");
      mark.type="button";
      mark.dataset.kind=kind;
      mark.dataset.line=line;
      if (deletion) mark.setAttribute("data-deletion","");
      if (end) mark.dataset.end=end;
      const label=(kind==="staged" ? "Staged" : "Unstaged")+" · "+(deletion ?
        (line>previewLines.last ? "Deletion at end of file" : "Deletion before line "+line) :
        line===end ? "Line "+line : "Lines "+line+"–"+end);
      mark.setAttribute("aria-label",mark.title=label);
      mark.setAttribute("aria-haspopup","dialog");
      mark.onfocus=()=>{
        readerChanges.parentElement.dataset.changeHint=label;
        const bounds=mark.getBoundingClientRect(), view=readerChanges.getBoundingClientRect();
        if (bounds.bottom<=view.top || bounds.top>=view.bottom) scrollToSourceLine(line-previewLines.first);
      };
      mark.onblur=()=>{delete readerChanges.parentElement.dataset.changeHint;};
      mark.onclick=()=>{
        by("readerHunkTitle").textContent=label;
        const patch=readerHunk.querySelector("pre");
        patch.textContent=hunk;
        readerHunk.showModal();
        patch.scrollTop=patch.scrollLeft=0;
      };
      const tick=document.createElement("span");
      tick.dataset.kind=kind;
      mark.dataset.index=readerOverview.childElementCount;
      readerOverview.append(tick);
      readerChanges.append(mark);
    }
    for (const key of by("sidePreviewPane").querySelectorAll(".reader-key")) {
      const kind=key.dataset.kind;
      const targets=[...readerChanges.querySelectorAll('[data-kind="'+kind+'"]')];
      const only=targets.length===1 && targets[0];
      key.replaceChildren();
      if (!targets.length) continue;
      if (!only) key.append(targets.length+" "+kind+" edits");
      let current=-1;
      for (const step of only ? [1] : [-1,1]) {
        const jump=document.createElement("button");
        jump.type="button";
        if (only) {
          const {line,end}=only.dataset;
          const location=only.hasAttribute("data-deletion") ?
            (Number(line)>previewLines.last ? "Deleted at EOF" : "Deleted before L"+line) :
            "L"+line+(end && end!==line ? "–"+end : "");
          jump.textContent=(kind==="staged" ? "Staged" : "Unstaged")+" · "+location;
          jump.title="Jump to "+only.title;
        } else {
          jump.textContent=step===1 ? "↓" : "↑";
          jump.title=(step===1 ? "Next " : "Previous ")+kind+" change in loaded lines";
        }
        jump.setAttribute("aria-label",jump.title);
        jump.onclick=()=>{
          current=current===-1 && step===-1 ? targets.length-1 : (current+step+targets.length)%targets.length;
          targets[current].focus({preventScroll:true});
          scrollToSourceLine(Number(targets[current].dataset.line)-previewLines.first);
        };
        key.append(jump);
      }
    }
    alignChanges();
  }
  function renderGutter() {
    if (!previewLines) { lineNumbers.replaceChildren(); return; }
    const {first,lineCount} = previewLines;
    if (filePreview.wrap === "off") {
      lineNumbers.textContent = Array.from({length:lineCount},(_,i)=>first+i).join("\n");
      alignChanges();
      return;
    }
    // Let Chromium lay out each source line at exactly the textarea's text width.
    // This also handles tabs, wide glyphs and continuation rows after resizing.
    const lines = filePreview.value.split("\n");
    const rows = lines.slice(0,lineCount).map((text,index) => {
      const row = document.createElement("span");
      row.className = "wrapped-line";
      row.dataset.number = first+index;
      row.textContent = text;
      return row;
    });
    lineNumbers.replaceChildren(...rows);
    syncWrapWidth();
  }
  function syncWrapWidth() {
    if (filePreview.wrap !== "soft") { alignChanges(); return; }
    filePreview.parentElement.style.setProperty("--wrap-width",filePreview.clientWidth+"px");
    alignChanges();
    updateSelection();
    alignPreviewInk();
  }
  new ResizeObserver(syncWrapWidth).observe(filePreview);
  function linePosition(index) {
    const first = lineNumbers.firstElementChild;
    if (!first) return index * parseFloat(getComputedStyle(filePreview).lineHeight);
    const row = lineNumbers.children[index], last = lineNumbers.lastElementChild;
    return (row ? row.offsetTop : last.offsetTop+last.offsetHeight) - first.offsetTop;
  }
  function scrollToSourceLine(index,column) {
    let top = linePosition(index);
    // A column near the end of a wrapped line can be several screens below its start.
    const row = lineNumbers.children[index];
    if (row?.firstChild && column > 0) {
      const caret = document.createRange();
      caret.setStart(row.firstChild,Math.min(column,row.firstChild.length));
      caret.collapse(true);
      const rect = caret.getClientRects()[0];
      if (rect) top += rect.top - row.getBoundingClientRect().top;
    }
    filePreview.scrollTop=Math.max(0,top-parseFloat(getComputedStyle(filePreview).lineHeight));
  }
  function applyWrap(docked) {
    const preference = draftStorage.getItem(wrapPreference(docked));
    const wrap = preference === null ? docked : preference === "on";
    wrapButton.setAttribute("aria-checked",String(wrap));
    if ((filePreview.wrap === "soft") === wrap) return;
    // Keep the first visible source line in view when preceding lines reflow.
    let first = 0, end = previewLines?.lineCount || 0;
    while (first+1 < end) {
      const mid = Math.floor((first+end)/2);
      if (linePosition(mid) <= filePreview.scrollTop) first = mid;
      else end = mid;
    }
    filePreview.wrap = wrap ? "soft" : "off";
    filePreview.parentElement.toggleAttribute("data-wrapped",wrap);
    renderGutter();
    filePreview.scrollTop = linePosition(first);
    updateSelection();
    alignPreviewInk();
  }
  by("sideCopyFilePath").onclick=async()=>{
    const request=previewRequest;
    if (!selectedFile) return;
    try {
      await api.copyText(selectedFile);
      if (request===previewRequest) showDesktopConfirmation(by("sideCopyPathStatus"),"Relative path copied.","file");
    } catch (error) {
      if (request===previewRequest) showDesktopConfirmation(by("sideCopyPathStatus"),errorText(error),"file");
    }
  };
  wrapButton.onclick = () => {
    const docked = fileReader.hasAttribute("data-docked");
    draftStorage.setItem(wrapPreference(docked),filePreview.wrap === "soft" ? "off" : "on");
    applyWrap(docked);
  };
  function updateFileFocusControls() {
    const sidebarOpen = !focusOrigin && sidebarContentVisible();
    toggle.setAttribute("aria-expanded",String(sidebarOpen));
    label(toggle,sidebarOpen ? "Hide sidebar" : "Show sidebar");
    focusFile.hidden = !expanded && !projectTool;
    focusFile.setAttribute("aria-pressed",String(!!focusOrigin));
    label(focusFile,focusOrigin ? "Restore side panes" : "Focus file");
    railButtons[projectTool]?.setAttribute("aria-expanded",String(!focusOrigin));
  }
  function setFileFocus(on) {
    if (on === !!focusOrigin) return;
    // Keep both panes mounted so widths, selections and tree expansion survive.
    // Restore scroll only if widening the reader clamped it and the user hasn't moved.
    if (on) {
      focusOrigin = {request:previewRequest,left:filePreview.scrollLeft,top:filePreview.scrollTop};
      document.body.classList.add("file-focused");
      focusOrigin.wideLeft = filePreview.scrollLeft;
      focusOrigin.wideTop = filePreview.scrollTop;
    } else {
      const current = focusOrigin.request === previewRequest;
      const restoreLeft = current && filePreview.scrollLeft === focusOrigin.wideLeft;
      const restoreTop = current && filePreview.scrollTop === focusOrigin.wideTop;
      document.body.classList.remove("file-focused");
      if (restoreLeft) filePreview.scrollLeft = focusOrigin.left;
      if (restoreTop) filePreview.scrollTop = focusOrigin.top;
      focusOrigin = undefined;
    }
    updateFileFocusControls();
    updateBrowserBounds();
  }
  focusFile.onclick = () => setFileFocus(!focusOrigin);
  function setDocked(docked) {
    if (docked) setFileFocus(false);
    treeSplit.set(docked);
    by("sidePreviewPane").setAttribute("aria-labelledby",docked ? "readerFilename" : "sideFileTitle");
    applyWrap(docked);
    const button = by("toggleFileDock");
    button.setAttribute("aria-pressed",String(docked));
    by("previewCenter").setAttribute("aria-checked",String(!docked));
    by("previewBelow").setAttribute("aria-checked",String(docked));
    label(button,docked ? "Return preview to center" : "Preview below tree");
    fileTabs.setVisible(!fileReader.hidden && !docked);
  }
  by("toggleFileDock").onclick = () => placePreview(!fileReader.hasAttribute("data-docked"));
  by("previewCenter").onclick = () => placePreview(false);
  by("previewBelow").onclick = () => placePreview(true);
  function placePreview(dock) {
    if (dock === fileReader.hasAttribute("data-docked")) return;
    if (dock) {
      showWorkspaceFiles();
      if (changedFiles.active()) {
        rememberFileLocation();
        const location = shownLocation;
        if (!location) return;
        changedFiles.all();
        void preview(location.path,{saved:location});
      }
    }
    if (!dock) fileTabs.openCurrentTab();
    setDocked(dock);
    updateLayout();
  }
  function setReader(open, focus = false) {
    if (!open && viewActions.matches(":popover-open")) viewActions.hidePopover();
    if (!open) setFileFocus(false);
    if (!open && !backToDiff.hidden) {
      backToDiff.hidden=true;
      projectDiffs.discardReturn();
    }
    if (open) {
      if (toolOverlays() && !drawer.contains(fileReader)) setProjectTool(undefined);
      if (narrow.matches) expanded = false;
      applyWrap(fileReader.hasAttribute("data-docked"));
    } else {
      rememberFileLocation();
      fileHistory.hide();
      setDocked(false);
    }
    fileReader.hidden = !open;
    fileTabs.setVisible(open && !fileReader.hasAttribute("data-docked"));
    updateLayout();
    if (focus) (open ? (fileDocument.visible ? documentDisplay : filePreview) : by("prompt")).focus({preventScroll:true});
  }
  backToChat.onclick = () => {
    if (narrow.matches && drawer.contains(fileReader)) closeProjectTool();
    setReader(false,true);
  };
  window.addEventListener("codefactory:show-conversation", () => {
    if (diffReaderOpen()) closeProjectTool();
    if (!fileReader.hidden) setReader(false,true);
  });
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
    readerChanges.replaceChildren();
    readerOverview.replaceChildren();
    clearHighlight();
    selectedFile = undefined;
    by("sideRevealFile").hidden = true;
    selectedRepository = selectedRepositoryLabel = "";
    previewAtLine = undefined;
    filePage = undefined;
    pagePositions = new Map();
    largeFile = false;
    by("sidePreviewPane").hidden = true;
    fileDocument.set();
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
  // Keep the most recent missing reader in memory only. Reattach a pin
  // only after explicit confirmation and a second read of the chosen file.
  let missingReader;
  function locateReader(status,entry,request) {
    const {path,repository,repositoryLabel}=entry.location;
    const valid=()=>request===previewRequest && entry===missingReader && entry.workspace===workspaceKey;
    const peek=ref=>api.files({action:"peek",path:ref,workspaceKey,...searchScope(repository||"")});
    const same=file=>!file.truncated && typeof file.text==="string" && file.text.replace(/\r\n?/g,"\n")===entry.value;
    const candidates=document.createElement("span");
    const locate=button("Locate file",async()=>{
      candidates.textContent=" Checking project files…";
      try {
        const name=path.split("/").at(-1);
        const query=name.replace(/\.[^.]+$/,"").slice(0,8)||name;
        const result=await api.files({action:"find",query,workspaceKey,...searchScope(repository||"")});
        if (!valid()) return;
        const files=(result.files || result.paths.map(path=>({path})))
          .filter(f=>f.path!==path && (!f.repository || f.repository===repository)).slice(0,12);
        const choices=await Promise.all(files.map(async candidate=>{
          try {
            const file=await peek(candidate.path);
            return {path:candidate.path,exact:same(file),revision:file.revision};
          } catch {return undefined;}
        }));
        if (!valid()) return;
        candidates.replaceChildren();
        for (const file of choices.filter(Boolean).sort((a,b)=>Number(b.exact)-Number(a.exact))) {
          const choice=button(file.path+(file.exact?" · Exact text match":" · Text differs"),()=>{
            const confirm=button("Confirm reconnect",async()=>{
              if (!valid()) return;
              try {
                const current=await peek(file.path);
                if (!valid()) return;
                if (current.revision!==file.revision || file.exact && !same(current)) {
                  candidates.textContent=" The file changed. Locate it again.";
                  return;
                }
                if (fileTabs.pinned(file.path,repository)) {
                  candidates.textContent=" That file is already pinned.";
                  return;
                }
                const change={from:path,to:file.path,repository};
                fileTabs.relocate(change);
                fileHistory.relocate(change);
                entry.location.path=file.path;
                await preview(file.path,{refresh:true,fromTab:true,repository,repositoryLabel});
              } catch (error) {if (valid()) candidates.textContent=errorText(error);}
            });
            candidates.replaceChildren(" Reconnect "+path+" to "+file.path+"? ",confirm);
            confirm.focus();
          });
          candidates.append(" ",choice);
        }
        if (!candidates.childElementCount) candidates.textContent=" No similar filenames found in this project.";
      } catch (error) {if (valid()) candidates.textContent=errorText(error);}
    });
    status.append(" ",locate,candidates);
  }
  async function preview(path, {diff, line, column, endLine, endColumn, match, focus = false, refresh = false, page, saved,fromTab=false,highlightRange=false,
    fromChatLink=false,fromHistory=false,diffSource,comparisonSource,savedText,repository=saved?.repository || "",repositoryLabel=saved?.repositoryLabel || ""} = {}) {
    if (!backToDiff.hidden && diffSource===undefined && !refresh && !page) {
      backToDiff.hidden=true;
      projectDiffs.discardReturn();
    }
    if (pickerOrigin && (pickerOrigin.path!==path || pickerOrigin.repository!==repository)) pickerOrigin=undefined;
    const candidateBack=by("backToCandidate");
    if (candidateBack.dataset.path!==path || candidateBack.dataset.repository!==repository || diff!==undefined || comparisonSource) candidateBack.hidden=true;
    if (repository && !previewRoots.has(repository)) return;
    if (!saved && !refresh && !page && diff===undefined && line===undefined) saved=fileTabs.pinned(path,repository);
    rememberFileLocation();
    const missing=missingReader?.workspace===workspaceKey && missingReader.location.path===path &&
      (missingReader.location.repository||"")===repository ? missingReader : undefined;
    const previous = shownLocation;
    fileDocument.set();
    // A tab or recent file starts a new visit. Its selections and page positions
    // can now change without overwriting an earlier stop in Back/Forward.
    if (saved && saved !== previous && !fromHistory) saved={...saved,pagePositions:new Map(saved.pagePositions)};
    shownLocation = undefined;
    const paging = !!page && !refresh && !saved;
    // Following Back/Forward inside a docked preview keeps the center tab intact.
    const openTab = !fromChatLink && !refresh && !paging && !(fromHistory && fileReader.hasAttribute("data-docked"));
    if (!refresh) ++linkRequest;
    const reopening = fromTab && previous?.path === path && (previous.repository || "") === repository;
    if (!match && !refresh && !page && !reopening) textSearch.leavePreview();
    if (focus) changedFiles.all();
    if (saved && !refresh) fileHistory.visit(saved);
    else if (!refresh && !paging && diff === undefined) fileHistory.hide();
    const request = ++previewRequest;
    treeNotice.hidden = true;
    const historical = diff !== undefined;
    const comparison=by("sideRecordedCompare");
    if (!highlightRange) {
      comparison.hidden=true;
      by("sideRecordedPatch").replaceChildren();
      by("sideRecordedCurrent").textContent="";
    }
    const anchor = historical && recordedChangeAnchor(diff);
    const atLine = saved ? saved.atLine : refresh ? previewAtLine : line ?? anchor?.line;
    // Quick Open starts a fresh visit, even when the selection requires a bounded page.
    if (endLine!==undefined) page={startLine:line,endLine};
    if (saved) page = saved.page;
    if (refresh && filePage) page = {startLine:filePage.startLine,endLine:filePage.endLine,refresh:true};
    if (!paging && !refresh) pagePositions = saved?.pagePositions ?? new Map();
    const previousPage = filePage;
    const previousId = previewId, wasLarge = largeFile;
    const previousLines=previewLines;
    const moved=by("sideMovedSelection");
    moved.hidden=true;
    moved.replaceChildren();
    const priorRecords=refresh?snapshotRecords?.():undefined;
    const selectionClearedBeforeRefresh=selectionCleared;
    const pending=missing || (refresh && previous?.path===path && previousLines &&
      (previous.repository||"")===repository && {workspace:workspaceKey,location:{...previous},
        value:filePreview.value,lines:previousLines,selected:highlighted && !selectionCleared && previous.end>previous.start});
    const before=refresh && previousLines && highlighted && previous?.end>previous.start &&
      previous.path===path && (previous.repository||"")===repository ? filePreview.value : "";
    if (selectedFile!==path || selectedRepository!==repository) {
      by("sideRange").open=false;
      rangeStart.value=rangeEnd.value="";
    }
    previewLines=undefined;
    readerChanges.replaceChildren();
    readerOverview.replaceChildren();
    filePage = undefined;
    largeFile = false;
    by("sideRevealFile").hidden = by("sideSearchCurrentFile").hidden = true;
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
      fileTabs.show(fileTabs.pinned(path,repository) || saved || {path,repository,repositoryLabel},openTab);
      previewAtLine = atLine;
      markSelected();
      by("sidePreviewPane").hidden = false;
      if (!refresh && !paging) setReader(true);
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
      if (missing) missingReader=undefined;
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
      by("sideRevealFile").hidden = false;
      const imageOnly = result.display?.kind === "image" && typeof result.text !== "string";
      by("sideSearchCurrentFile").hidden = imageOnly;
      function recordVisit() {
        shownLocation = saved || ((refresh || paging) && previous) || {path};
        if (paging || pageMoved || shownLocation.revision !== result.revision) {
          shownLocation.documentTop = shownLocation.documentLeft = 0;
          delete shownLocation.reading;
        }
        Object.assign(shownLocation,{repository,repositoryLabel:selectedRepositoryLabel,atLine:previewAtLine,page:filePage,pagePositions,
          revision:result.revision,status:status.textContent,changed:changedFiles.active(),image:imageOnly});
        rememberFileLocation();
        if (!refresh || !fileReader.hidden) fileHistory.visit(shownLocation);
        fileTabs.show(shownLocation,openTab);
      }
      if (imageOnly) {
        setPreviewText("");
        lineNumbers.textContent = status.textContent = "";
        recordVisit();
        fileDocument.set(result,path,false,shownLocation);
        if (focus && !fileReader.hidden) documentDisplay.focus({preventScroll:true});
        return;
      }
      if (result.truncated && result.firstLine !== undefined) {
        filePage = {startLine:result.firstLine,endLine:result.lastLine,revision:result.revision};
        by("sidePreviousLines").disabled = result.firstLine <= 1;
        by("sideNextLines").disabled = !result.hasNext;
        pageControls.hidden = false;
      }
      status.textContent = result.truncated ? (result.firstLine > 1 ? "Partial preview" : "Showing the beginning of this file.") : result.text ? "" : "Empty file.";
      const top = refresh && !pageMoved ? filePreview.scrollTop : 0, left = refresh && !pageMoved ? filePreview.scrollLeft : 0;
      setPreviewText(result.text, path,result.truncated || result.firstLine>1 || result.hasNext);
      const lines = filePreview.value.split("\n");
      const lineCount = result.lastLine ? result.lastLine-result.firstLine+1 : lines.length;
      const firstLine = result.firstLine ?? 1;
      const offsets=[0];
      for (let i=0;i<lines.length-1;i++) offsets.push(offsets[i]+lines[i].length+1);
      const lastComplete=result.lastLine ?? (filePreview.value ? lines.length-Number(!lines.at(-1) || result.truncated) : 0);
      previewLines={first:firstLine,revision:result.revision,last:lastComplete,lineCount,offsets,eof:!result.truncated || result.hasNext===false};
      lineNumbers.parentElement.style.setProperty("--number-gutter", Math.max(4, String(firstLine + lineCount - 1).length + 2) + "ch");
      renderGutter();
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
          comparison.hidden=false;
          comparison.open=!range;
          by("sideRecordedPatch").replaceChildren(recordedDiffBlock(diff));
        } else if (endLine!==undefined) {
          if (line>=firstLine && endLine<=lastComplete) {
            range={start:offsets[line-firstLine],end:offsets[endLine-firstLine+1] ?? filePreview.value.length,line:line-firstLine+1};
            status.textContent=filePage ? "Partial preview" : "Lines "+line+"–"+endLine;
            if (endColumn) {
              if (column>lines[line-firstLine].length || endColumn>lines[endLine-firstLine].length) {
                range=undefined;
                status.textContent="Columns outside the current file. Check the range.";
              } else {
                range.start+=column-1;
                range.end=offsets[endLine-firstLine]+endColumn;
                range.prefix=lines[line-firstLine].slice(0,column-1);
                if (savedText!==undefined && filePreview.value.slice(range.start,range.end)!==savedText) {
                  range=undefined;
                  status.textContent="The stored text no longer matches these columns. Check the original location.";
                }
              }
            }
          } else status.textContent="Lines "+line+"–"+endLine+" are outside this "+(previewLines.eof ? "file." : "preview.");
        } else if (line !== undefined) {
          const index = line - firstLine;
          if (index >= 0 && index < lineCount && !(result.truncated && !result.firstLine && index === lineCount-1)) {
            const start = lines.slice(0,index).reduce((sum,text) => sum + text.length + 1,0);
            range = {start,end:start + lines[index].length,line:index+1};
            status.textContent = "Line " + line + (result.truncated ? " · Partial preview" : "");
            if (comparisonSource!==undefined && lines[index]!==comparisonSource) {
              range=undefined;
              status.textContent="The line changed. Compare the files again.";
            } else if (typeof diffSource==="string" && lines[index]!==diffSource) {
              range=undefined;
              status.textContent="The working line changed. Return to the diff and refresh it.";
            } else if (column !== undefined) {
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
        if (!fileReader.hidden) filePreview.focus();
        if (range) {
          filePreview.setSelectionRange(range.start,range.end);
          highlighted = range.end > range.start;
          scrollToSourceLine(range.line-1,range.prefix?.length);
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
      if (paging && !fileReader.hidden) {
        const position = pagePositions.get(result.firstLine);
        filePreview.focus();
        if (position && position.revision === result.revision) {
          filePreview.setSelectionRange(position.start,position.end,position.direction);
          highlighted = position.end > position.start;
          filePreview.scrollTop = lineNumbers.scrollTop = position.top;
          filePreview.scrollLeft = position.left;
        }
      }
      let verifyReturned;
      if (missing && previewLines && missing.selected) {
        const {start,end}=missing.location, original=missing.value.slice(start,end);
        if (original && filePreview.value.slice(start,end)===original) {
          saved={...missing.location,revision:result.revision,status:"Selected text verified and restored."};
        } else {
          saved=undefined;
          const first=missing.lines.offsets.findLastIndex(offset=>offset<=start);
          const last=missing.lines.offsets.findLastIndex(offset=>offset<end);
          verifyReturned=()=>recoverSelection(missing.value.split("\n").slice(first,last+1),
            first+missing.lines.first,last+missing.lines.first,{text:original,offset:start-missing.lines.offsets[first]});
        }
      }
      if (refresh && previous && result.revision===previous.revision && !pageMoved && !selectionClearedBeforeRefresh)
        saved=previous;
      if (saved) {
        if (!fromTab && !fileReader.hidden) filePreview.focus();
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
      if (before && previewLines && result.revision!==previous.revision) {
        const {start,end,direction}=previous, text=before.slice(start,end);
        const value=filePreview.value, at=value.indexOf(text);
        if (at!==-1 && at!==start && value.indexOf(text,at+1)===-1) {
          const index=(table,n)=>table.offsets.findLastIndex(offset=>offset<=n);
          const first=index(previousLines,start), last=index(previousLines,end-1);
          const old=previousLines.first+first, target=previewLines.first+index(previewLines,at);
          const bounds=n=>n+(first===last?"":"–"+(n+last-first));
          const offer=(caption,a,b)=>{
            const button=document.createElement("button");
            button.type="button";
            button.className="side-small";
            button.textContent=caption;
            button.onclick=()=>{
              moved.hidden=true;
              filePreview.focus();
              filePreview.setSelectionRange(a,b,direction);
              highlighted=b>a;
              scrollToSourceLine(index(previewLines,a));
              rememberFileLocation();
              updateSelection();
            };
            moved.append(button);
          };
          moved.hidden=false;
          offer("Follow text · "+bounds(target),at,at+text.length);
          const from=old-previewLines.first,to=from+last-first, offsets=previewLines.offsets;
          const clamp=(i,delta)=>Math.min((offsets[i+1]??value.length),offsets[i]+delta);
          if (offsets[from]!==undefined && offsets[to]!==undefined)
            offer("Keep lines "+bounds(old),clamp(from,start-previousLines.offsets[first]),
              end===(previousLines.offsets[last+1]??before.length) ? offsets[to+1]??value.length : clamp(to,end-previousLines.offsets[last]));
        }
      }
      selectionCleared = false;
      recordVisit();
      void loadReaderChanges();
      if (highlightRange && !highlightLines(page.startLine,page.endLine)) {
        if (previewLines.eof) validateRange();
        else by("sideRangeHelp").textContent="The requested lines exceed the preview limit. Choose a smaller range.";
      }
      alignPreviewInk();
      updateSelection();
      verifyReturned?.();
      if (priorRecords) restoreRecords?.(priorRecords);
      const restored = saved || (refresh || paging ? previous : undefined);
      const source = historical || highlightRange || line !== undefined || !!match || !!endLine ||
        (restored?.sourceMode ?? (restored?.atLine !== undefined || restored?.end > restored?.start));
      shownLocation.sourceMode = source;
      fileDocument.set(result,path,source,shownLocation);
      if (fileDocument.visible && !fileReader.hidden && (focus || document.activeElement === filePreview))
        documentDisplay.focus({preventScroll:true});
    } catch (error) {
      if (request !== previewRequest) return;
      fileDocument.set();
      const message = errorText(error);
      if (historical) {
        shownLocation = previous;
        by("sideOpenCurrent").disabled = false;
        showMissingPath(message);
        if (!fileReader.hidden) by("sideOpenCurrent").focus();
      } else if (paging && previousPage) {
        shownLocation = previous;
        filePage = previousPage;
        previewId = previousId;
        largeFile = wasLarge;
        previewLines=previousLines;
        by("sideRevealFile").hidden = by("sideSearchCurrentFile").hidden = !previewId;
        validateRange();
        pageControls.hidden = false;
        status.textContent = "Lines " + filePage.startLine + "–" + filePage.endLine + " · " + message;
      } else {
        if (!saved) fileHistory.hide();
        setPreviewText("");
        lineNumbers.textContent = "";
        status.textContent = message;
        if (pending) {
          missingReader=pending;
          if (fileTabs.pinned(path,repository)) locateReader(status,pending,request);
        }
      }
      if (highlightRange) {
        by("sideRangeHelp").textContent=message;
        const last=Number(/Range starts beyond the end of the file \((\d+) lines\)/.exec(message)?.[1]);
        if (last>0) offerLineRange(Math.max(1,last-(lastRequestedLine()-rangeStart.valueAsNumber)),last);
      }
    }
  }
  by("sideCloseFile").onclick = () => {
    const selected = fileTree.querySelector('[aria-current="true"]');
    const remaining=fileTabs.close();
    closePreview();
    if (remaining) { changedFiles.all(); void preview(remaining.path,{saved:remaining}); return; }
    (isPaneVisible("files") ? selected || by("sideFilesRefresh") : by("prompt")).focus();
  };
  function attachedInTree(path) {
    return draftItems.flatMap(item=>{
      const source=item.coverage || item.partial || item.excerpt || item.diffSource;
      if ((source?.repository || "")!==treeRepository || (source?.path || item.workspacePath || item.sourcePath)!==path) return [];
      const patch=item.diffSource && diffChipNames([item]).get(item.id);
      if (patch) return [{icon:"diff",description:patch.stage+" · "+patch.location}];
      const revision=source?.revision;
      const range=source?.lines;
      const location=range?.length ? (range.length===1 ? "line "+range[0] : "lines "+range[0]+"–"+range.at(-1))
        : item.label || item.name || path;
      return [{icon:item.kind==="selection" ? "file-code" : "paperclip",
        description:location+(revision ? " · version "+revision.slice(0,8) : "")}];
    });
  }
  function markEdited(row) {
    const path = row.dataset.path;
    if (row.hasAttribute("aria-expanded")) {
      const counts=folderEdits.get(path);
      row.querySelector(".tree-folder-changes")?.remove();
      row.setAttribute("aria-description",path);
      if (!counts) return;
      const badge=document.createElement("span"), labels=[];
      badge.className="tree-folder-changes";
      badge.setAttribute("aria-hidden","true");
      for (const [kind,glyph] of [["staged","icon-staged"],["unstaged","icon-rename"],["untracked","icon-untracked"]]) {
        if (!counts[kind]) continue;
        const cell=document.createElement("span");
        cell.dataset.kind=kind;
        cell.append(sidebarGlyph(glyph),counts[kind]+(partialEdits ? "+" : ""));
        badge.append(cell);
        labels.push(counts[kind]+" "+kind);
      }
      if (partialEdits) labels.push("Partial results");
      row.setAttribute("aria-description",[path,...labels].join(" · "));
      row.append(badge);
      return;
    }
    const kinds = gitEdits.get(path) || [];
    const inChat = !treeRepository && chatEdits.has(path);
    const attached=attachedInTree(path);
    const clip=row.querySelector(".tree-attached");
    const icon=attached.find(entry=>entry.icon==="diff")?.icon || attached[0]?.icon;
    if (icon && clip?.dataset.attachment!==icon) {
      clip?.remove();
      const glyph=sidebarGlyph("icon-"+icon);
      glyph.dataset.attachment=icon;
      glyph.classList.add("tree-attached");
      row.querySelector(".tree-entry-name").after(glyph);
    } else if (!attached.length) clip?.remove();
    const description=attached.length ? path+" · Attached to draft · "+attached.map(entry=>entry.description).join(", ") : path;
    row.title=description;
    if (row===document.activeElement) by("treeFocusPath").textContent=description;
    if (!kinds.length && !inChat) {
      if (row.dataset.change) row.querySelector(".tree-change")?.remove();
      delete row.dataset.change;
      row.setAttribute("aria-description",description);
      return;
    }
    const staged=kinds.includes("staged"), unstaged=kinds.includes("unstaged");
    const change=kinds.includes("untracked") ? "New" : staged && unstaged ? "Both" :
      staged ? "Staged" : unstaged ? "Unstaged" : "Chat";
    const state = change==="Both" ? "Staged and unstaged" : change==="New" ? "Untracked" : change;
    if (row.dataset.change !== change) {
      row.querySelector(".tree-change")?.remove();
      const marker = document.createElement("span");
      if (change==="New") marker.append(sidebarGlyph("icon-untracked"));
      else if (change==="Chat") marker.append(sidebarGlyph("icon-conversations"));
      else {
        if (staged) marker.append(sidebarGlyph("icon-staged"));
        if (unstaged) marker.append(sidebarGlyph("icon-rename"));
      }
      marker.setAttribute("aria-hidden","true");
      marker.classList.add("tree-change");
      row.append(marker);
      row.dataset.change = change;
    }
    // The shared help popover reads the same description on hover and keyboard focus.
    row.setAttribute("aria-description",[state,change==="Both" && "Right-click to view the staged changes or the remaining unstaged edits.",
      inChat && "changed in this chat",description].filter(Boolean).join(" · "));
  }
  function markEditedRows() {
    for (const row of fileTree.querySelectorAll("button[data-path]")) markEdited(row);
  }
  function updateGitKey(changes) {
    const key=by("treeGitKey");
    key.toggleAttribute("data-counts",!!changes?.files.length);
    key.querySelector("small").hidden=!changes?.truncated;
    for (const badge of key.querySelectorAll("b[data-kind]")) {
      const kind=badge.dataset.kind;
      let count=0;
      for (const kinds of gitEdits.values()) if (kinds.includes(kind)) count++;
      badge.textContent=changes ? " "+count : "";
      badge.parentElement.toggleAttribute("data-empty",!count);
    }
  }
  async function refreshFileChanges() {
    void changedFiles.refresh();
    const generation = ++changeGeneration, scope = workspaceKey, repository=treeRepository;
    gitPending = true;
    let changes;
    try {
      changes = await api.files({action:"treeChanges",workspaceKey:scope,repository,sessionId:fileSessionId});
    } catch { /* Non-Git folders still show edits recorded in the chat. */ }
    if (generation !== changeGeneration || scope !== workspaceKey || treeRepository!==repository) return;
    gitPending = false;
    gitEdits = new Map();
    for (const {path,kind} of changes?.files || []) {
      if (!gitEdits.has(path)) gitEdits.set(path,[]);
      gitEdits.get(path).push(kind);
    }
    folderEdits=changedFolders(gitEdits);
    partialEdits=!!changes?.truncated;
    markEditedRows();
    updateGitKey(changes);
    treeMenu.finishChanges(gitEdits);
    if (treeRepository===selectedRepository) void loadReaderChanges();
  }
  const treeMenu = createTreeMenu(by);
  let treeClipboard, treeEditClosing, draftSources=[], draftFiles=[], draftItems=[];
  function offerReconnect({from,to,directory},token) {
    const count=draftSources.filter(path=>path===from || directory && path.startsWith(from+"/")).length;
    if (!token || !count) return;
    const chat=conversationKey, scope=workspaceKey;
    const button=document.createElement("button");
    button.type="button";
    button.className="side-small";
    button.textContent="Reconnect "+count+" draft source"+(count===1?"":"s");
    button.onclick=async()=>{
      if (chat!==conversationKey || scope!==workspaceKey) return;
      button.disabled=true;
      try {
        const result=await api.files({action:"reconnectExcerpts",token,conversationKey,workspaceKey});
        if (chat!==conversationKey || scope!==workspaceKey) return;
        by("status").textContent="Reconnected to "+to+". Captured text preserved.";
        if (result.changed) quickOpen.review(result.id);
      } catch (error) { by("status").textContent=errorText(error); }
    };
    by("status").replaceChildren(from+" → "+to+" ",button);
  }
  function followFileMove(change) {
    treeMenu.close();
    rememberFileLocation();
    fileTabs.relocate(change);
    fileHistory.relocate(change);
    quickOpen.changeScope();
    textSearch.relocate(change);
    if (treeClipboard?.scope===workspaceKey) treeClipboard.ref=movedFilePath(treeClipboard.ref,change);
    const path=movedFilePath(selectedFile,change);
    if (!selectedRepository && path!==selectedFile) {
      // Re-read through the host so a subsequent "Add to message" uses the new
      // path, and the normal revision check rejects an out-of-date selection.
      void preview(path,{saved:shownLocation,refresh:true,fromTab:true,repositoryLabel:selectedRepositoryLabel});
    }
    if (!treeRepository && treeRequested) {
      void reloadTree(false);
      void refreshFileChanges();
    }
  }
  function showTreeActions(trigger, ref = "", directory = true, {shortcut} = {}) {
    const scope = workspaceKey, repository = treeRepository, sessionId = fileSessionId;
    const valid = () => scope === workspaceKey && repository === treeRepository && sessionId === fileSessionId;
    const base = ref.split("/").pop();
    const folder = directory ? ref : ref.split("/").slice(0,-1).join("/");
    const source = treeClipboard;
    const canPaste = !!source && source.scope === scope;
    async function run(command) {
      if (!valid()) return;
      try {
        switch (command) {
          case "stageDiff":
          case "workDiff":
          case "newDiff": {
            const kind={stageDiff:"staged",workDiff:"unstaged",newDiff:"untracked"}[command];
            // Save the Files pane, not a path lookup: equal paths can belong to
            // different repositories, and a menu need not target the preview.
            diffOrigin={trigger,valid,right:projectTool==="files",expanded,previewId,
              docked:fileReader.hasAttribute("data-docked"),
              location:!fileReader.hidden && previewId && shownLocation && {...shownLocation}};
            backToDiff.hidden=true;
            setProjectTool("diffs");
            projectDiffs.setVisible(true,{path:ref,kind});
            updateLayout();
            by("closeProjectTool").focus();
            return;
          }
          case "cut":
          case "copy":
            treeClipboard = {scope,ref,directory,command:command === "cut" ? "move" : "copy"};
            return;
          case "paste":
            if (canPaste) await edit(source.command,source.ref.split("/").pop(),source);
            return;
          case "newFile":
          case "newFolder":
          case "delete":
          case "rename":
            await edit(command,command === "rename" ? base : "");
            return;
          case "find":
            by("sideFindText").click();
            by("fileTextRepository").value=repository;
            by("fileTextFolder").value=folder;
            by("fileTextFolder").dispatchEvent(new Event("input"));
            return;
          default:
            await perform(command);
        }
      } catch (error) {
        if (valid()) { treeNotice.hidden=false; treeNotice.textContent=errorText(error); }
      }
    }
    async function perform(command,extra={}) {
      if (!valid()) return;
      await api.files({action:"treeOperation",command,ref,directory,workspaceKey:scope,repository,sessionId,
        conversationKey,...extra});
      // Moves notify all open tabs for this workspace, including this one.
      if (valid() && command!=="move" && command!=="rename") {
        await reloadTree(false);
        if (valid() && (command==="newFile" || command==="newFolder" || command==="copy")) {
          void refreshFileChanges();
          const created=[folder,extra.name.replaceAll("\\","/")].filter(Boolean).join("/");
          const row=await revealTreePath(created,valid,false);
          if (row && command==="newFile") {
            const open=document.createElement("button");
            open.type="button";
            open.className="side-small";
            open.textContent="Open";
            open.setAttribute("aria-label","Open "+created);
            open.onclick=()=>{if (valid()) openWorkspaceFile(created);};
            treeNotice.hidden=false;
            treeNotice.replaceChildren("Created "+created+" ",open);
            row.scrollIntoView({block:"nearest"});
          }
        }
      }
    }
    async function edit(command,value="",source) {
      const dialog=by("treeEdit"), input=by("treeName"), confirm=by("treeConfirm"), notice=by("treeEditNotice");
      // A closed dialog becomes hidden before its close event runs. Let the
      // previous action clean up its listeners and checks before reusing it.
      if (dialog.open) return;
      if (treeEditClosing) await treeEditClosing;
      if (!valid() || dialog.open) return;
      const deleting=command==="delete", origin=by("treeOrigin"), destination=by("treeDestination");
      let verb={copy:"Copy",move:"Move",rename:"Rename",delete:"Move to Trash",newFile:"Create file",newFolder:"Create folder"}[command];
      let renaming=command==="rename";
      const target=source?.ref || (deleting || renaming ? ref : "");
      let parent=renaming ? ref.split("/").slice(0,-1).join("/") : folder;
      const moveFolder=by("treeMoveFolder");
      by("treeMoveFolderLabel").hidden=true;
      let moveTo;
      const pathOptions=()=>moveTo!==undefined ? {ref:moveTo,directory:true} : {};
      const button=(container,label,fn)=>{
        const item=document.createElement("button");
        item.type="button";
        item.className="side-small";
        item.textContent=label;
        item.onclick=fn;
        container.append(" ",item);
        return item;
      };
      by("treeEditLabel").textContent=deleting ? "Move "+(directory ? "folder" : "file")+" to Trash?" : verb;
      by("treeEditScope").textContent=renaming ? [treeWorkspace.textContent,parent].filter(Boolean).join(" / ") :
        [by("activeProjectName").textContent,primaryPath].filter(Boolean).join(" · ");
      origin.hidden=!target;
      origin.querySelector("small").textContent=deleting ? "Selected path" : "Source";
      origin.querySelector("bdi").textContent=target;
      input.hidden=by("treeNameLabel").hidden=destination.hidden=deleting;
      input.required=!deleting;
      input.value=value;
      notice.textContent="";
      confirm.textContent=verb;
      confirm.disabled=false;
      confirm.classList.toggle("danger",deleting);
      dialog.returnValue="";
      const summary=by("treeEditSummary");
      summary.hidden=true;
      summary.replaceChildren();
      let revision=0,timer,folders,impact;
      function checkName() {
        folders=undefined;
        summary.hidden=true;
        confirm.textContent=verb;
        const name=input.value, ticket=++revision;
        clearTimeout(timer);
        destination.hidden = renaming && (!name || name === base);
        destination.querySelector("bdi").textContent=destination.hidden ? "" : [parent,name].filter(Boolean).join("/");
        confirm.disabled=true;
        notice.textContent="";
        if (!name || destination.hidden) return;
        if (renaming && /[\\/]/.test(name)) {
          notice.textContent="Rename accepts one name. To change folders, use Move.";
          const parts=name.split(/[\\/]/), leaf=parts.pop();
          if (leaf && parts.every(p=>p && p!=="." && p!==".." && !p.includes(":"))) {
            button(notice,"Move to "+parts.join("/"),()=>{
              by("treeMoveFolderLabel").hidden=false;
              moveFolder.value=moveTo=parent=parts.join("/");
              moveFolder.oninput=()=>{
                parent=moveTo=moveFolder.value.trim().replaceAll("\\","/").replace(/\/+$/,"");
                checkName();
              };
              by("treeEditLabel").textContent=verb="Move";
              by("treeEditScope").textContent=primaryPath;
              command="move";
              source={ref,directory};
              renaming=false;
              input.value=leaf;
              checkName();
              input.focus();
            });
          }
          return;
        }
        const suffix=n=>n.lastIndexOf(".")>0 ? n.slice(n.lastIndexOf(".")) : "none";
        if (renaming && !directory && suffix(name)!==suffix(base))
          notice.textContent="Extension changes from "+suffix(base)+" to "+suffix(name)+".";
        timer=setTimeout(async()=>{
          try {
            const result=await api.files({action:"treeOperation",command,checkOnly:true,name,source,ref,directory,
              ...pathOptions(),suggestRename:renaming,suggestCopy:command==="copy" && ticket===1,workspaceKey:scope,repository,sessionId});
            if (ticket!==revision || !valid()) return;
            if (result?.alternative) {
              notice.textContent="A file or folder with that name already exists.";
              button(notice,"Use "+result.alternative,()=>{
                input.value=result.alternative;
                checkName();
                input.focus();
              });
              return;
            }
            if (result?.suggestion) {
              input.value=result.suggestion;
              const dot=source.directory ? -1 : input.value.lastIndexOf(".");
              input.setSelectionRange(0,dot>0 ? dot : input.value.length);
              checkName();
              return;
            }
            folders=result?.folders;
            if (folders?.length) {
              summary.hidden=false;
              summary.textContent="Also create "+(folders.length===1 ? "folder " : "folders ")+folders.join(", ");
              confirm.textContent=folders.length===1 ? "Create folder and file" : "Create folders and file";
            }
            confirm.disabled=false;
          } catch (error) {
            if (ticket===revision) notice.textContent=moveTo!==undefined && /ENOENT|no longer exists/i.test(errorText(error)) ?
              "Folder “"+parent+"” was not found. Enter an existing destination folder." : errorText(error);
          }
        },120);
      }
      input.oninput=checkName;
      dialog.showModal();
      treeEditClosing=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
      if (deleting) {
        by("treeCancel").focus();
        summary.hidden=false;
        summary.textContent="Checking contents…";
        confirm.disabled=true;
        let needsReview=false, reviewed;
        const showImpact=({paths,partial,changes,limited})=>{
          const open=summary.querySelector(".trash-list")?.open;
          const affected=draftFiles.filter(({workspacePath:path})=>path===ref || directory && path.startsWith(ref+"/"));
          const kinds=(rows,path)=>rows.filter(r=>r.path===path).map(r=>r.kind).sort();
          const delta=reviewed && trashChanges(reviewed,{paths,changes});
          summary.textContent=[paths.length+(paths.length===1 ? " file total" : " files total"),
            partial && "Partial list",limited && "Git status incomplete"].filter(Boolean).join(" · ");
          if (affected.length) {
            const panel=document.createElement("div");
            panel.hidden=true;
            const inspect=button(summary,affected.length+" draft source"+(affected.length===1?"":"s"),()=>{
              panel.hidden=!panel.hidden;
              inspect.setAttribute("aria-expanded",String(!panel.hidden));
            });
            inspect.setAttribute("aria-expanded","false");
            panel.textContent=heading.textContent+" · Saved copies stay in this draft";
            for (const item of affected) {
              const line=document.createElement("div");
              line.textContent=item.label || item.workspacePath;
              panel.append(line);
            }
            button(panel,"Back to confirmation",()=>{inspect.click();inspect.focus();});
            summary.append(panel);
          }
          if (needsReview) {
            const changesBox=document.createElement("div");
            changesBox.className="trash-changes";
            for (const {path,reason} of delta || []) {
              const link=button(changesBox,reason+" · "+path,()=>{
                summary.querySelector(".trash-all")?.click();
                const row=[...summary.querySelectorAll("[data-trash-path]")].find(node=>node.dataset.trashPath===path);
                row?.focus();
              });
              if (directory && paths.includes(path)) link.title="Show in list";
              else link.disabled=true;
            }
            summary.append(changesBox);
            const acknowledge=button(summary,"I reviewed the changes",()=>{
              needsReview=false;
              reviewed=impact;
              notice.textContent="";
              showImpact(impact);
              confirm.disabled=false;
              by("treeCancel").focus();
            });
            acknowledge.id="trashAcknowledge";
          }
          if (!directory) {
            for (const {kind} of changes) {
              const inspect=document.createElement("button");
              inspect.type="button";
              inspect.textContent="Review "+kind;
              inspect.onclick=()=>{
                dialog.close("cancel");
                void run({staged:"stageDiff",unstaged:"workDiff",untracked:"newDiff"}[kind]);
              };
              summary.append(" ",inspect);
            }
          } else if (paths.length) {
            const details=document.createElement("details"), label=document.createElement("summary");
            details.className="trash-list";
            label.textContent="Inspect files";
            const filters=document.createElement("div");
            filters.className="trash-filters";
            summary.append(filters);
            for (const kind of ["All","staged","unstaged","untracked","draft"]) {
              const matches=path=>kind==="All" || (kind==="draft" ? affected.some(i=>i.workspacePath===path) : kinds(changes,path).includes(kind));
              const n=paths.filter(matches).length;
              if (!n) continue;
              const filter=button(filters,kind==="All" ? "All" : n+" "+kind,()=>{
                details.open=true;
                for (const b of filters.children) b.setAttribute("aria-pressed",String(filter===b));
                for (const row of details.querySelectorAll("[data-trash-path]")) row.hidden=!matches(row.dataset.trashPath);
                details.scrollTop=0;
              });
              filter.setAttribute("aria-pressed",String(kind==="All"));
              if (kind==="All") filter.classList.add("trash-all");
            }
            details.open=!!open;
            details.append(label);
            for (const path of paths) {
              const entry=document.createElement("div");
              entry.dataset.trashPath=path;
              entry.tabIndex=-1;
              entry.textContent=[path,...kinds(changes,path)].join(" · ");
              details.append(entry);
            }
            summary.append(details);
          }
        };
        async function recount(check=false) {
          clearTimeout(timer);
          const ticket=++revision;
          if (!dialog.open || !valid()) return;
          if (check) confirm.disabled=true;
          try {
            const current=await api.files({action:"treeOperation",command:"inspectTrash",ref,directory,workspaceKey:scope,repository,sessionId});
            if (ticket!==revision || !valid() || !dialog.open) return;
            const changed=JSON.stringify(impact)!==JSON.stringify(current);
            if (changed) {
              if (impact || reviewed) {
                needsReview=true;
                notice.textContent="Contents or Git status changed. Review the refreshed list before confirming.";
              } else reviewed=current;
              showImpact(current);
              impact=current;
            }
            confirm.disabled=needsReview;
            if (check && !changed && !needsReview) {dialog.close("ok");return;}
          } catch (error) {
            if (ticket!==revision || !dialog.open) return;
            notice.textContent=errorText(error);
            confirm.disabled=true;
            impact=undefined;
          }
          if (ticket===revision && dialog.open) timer=setTimeout(()=>recount(),1400);
        }
        confirm.onclick=event=>{event.preventDefault();void recount(true);};
        void recount();
      } else {
        input.focus();
        const dot = renaming && !directory ? base.lastIndexOf(".") : -1;
        input.setSelectionRange(0,dot > 0 ? dot : value.length);
        checkName();
      }
      await treeEditClosing;
      confirm.onclick=null;
      clearTimeout(timer);
      revision++;
      input.oninput=null;
      treeEditClosing=undefined;
      if (dialog.returnValue!=="ok" || confirm.disabled || !valid()) return;
      await perform(command,{name:input.value,source,folders,impact,...pathOptions()});
      if (command==="move" && moveTo===undefined) treeClipboard=undefined;
    }
    // Secondary repositories are read-only. Keep keyboard dispatch independent
    // of translated captions and shortcut hints.
    if (shortcut) {
      if (!repository && ref) void run(shortcut);
      return;
    }
    const parentName = folder.split("/").pop() || treeWorkspace.textContent;
    const suffix = directory ? "…" : " in "+parentName+"…";
    const create = [["newFile","New file"+suffix,"new-file"],["newFolder","New folder"+suffix,"new-folder"]];
    const paste = ["paste","Paste…","paste",{shortcut:"Control+V",disabled:!canPaste}];
    const attach = ["attach",directory ? "Add folder path to chat" : "Add file to draft","add-chat"];
    const explore = [
      ["reveal","Reveal in File Explorer","reveal"],
      ["terminal","Open in terminal","terminal",{tooltip:terminalHint([repository || primaryPath,folder].filter(Boolean).join("/"))}],
      ["find","Find in folder…","search"]
    ];
    const root=repository || primaryPath;
    const full=root && ref ? root.replace(/[\\/]+$/,"")+(root.includes("\\") ? "\\"+ref.replaceAll("/","\\") : "/"+ref) : root;
    const paths = [["relative","Copy relative path","relative",{sample:ref || "."}],["path","Copy full path","link",{sample:full}]];
    const editItems = [["cut","Cut","cut",{shortcut:"Control+X"}],["copy","Copy","copy",{shortcut:"Control+C"}],paste,["rename","Rename…","rename",{shortcut:"F2"}]];
    const remove = [["delete","Move to Trash…","delete",{shortcut:"Delete"}]];
    let groups;
    if (directory) {
      groups = [[attach,...explore],paths];
      if (!ref) {
        const history = [];
        if (by("sideFileBack").disabled) history.push(["back","Back in Files","back",{disabled:true}]);
        if (by("sideFileForward").disabled) history.push(["forward","Forward in Files","forward",{disabled:true}]);
        if (history.length) groups.push(history);
      }
      if (!repository) {
        groups.unshift(ref ? create : [...create,paste]);
        if (ref) groups.push(editItems,remove);
      }
    } else {
      groups = [[attach],[["location","Location","folder",{children:explore}],["paths","Copy path","link",{children:paths}]]];
      if (!repository) groups.push([...editItems,["create","New in "+parentName,"new-folder",{children:create}]],remove);
    }
    treeMenu.open(trigger,ref || treeWorkspace.textContent,directory,groups,run,gitPending ? null : gitEdits.get(ref));
  }
  by("treeRootActions").onclick=event=>{
    event.preventDefault();
    if (by("treeActions").matches(":popover-open")) treeMenu.close(true);
    else showTreeActions(event.currentTarget);
  };
  function fileEntry(entry,neighbors) {
    const item = document.createElement("li");
    const directory = entry.kind === "directory";
    const repository = treeRepository, repositoryLabel = treePicker.selectedOptions[0]?.text;
    let children;
    const row = button("", () => {
      if (!directory) return preview(entry.path,{focus:true,repository,repositoryLabel});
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
    row.dataset.path = entry.path;
    row.setAttribute("aria-haspopup","menu");
    row.addEventListener("keydown",event=>{
      if (event.altKey || event.isComposing) return;
      const key=event.key.toLowerCase();
      const modified=event.ctrlKey || event.metaKey;
      if (!modified && (key === "contextmenu" || (key === "f10" && event.shiftKey))) {
        event.preventDefault();
        showTreeActions(row,entry.path,directory);
        return;
      }
      const shortcut=modified ? ({x:"cut",c:"copy",v:"paste"})[key] :
        ({f2:"rename",delete:"delete"})[key];
      if (!shortcut || event.shiftKey) return;
      event.preventDefault();
      showTreeActions(row,entry.path,directory,{shortcut});
    });
    row.addEventListener("contextmenu",event=>{
      event.preventDefault();
      showTreeActions(row,entry.path,directory);
    });
    if (directory) row.setAttribute("aria-expanded", "false");
    if (!directory && repository === selectedRepository && entry.path === selectedFile) row.setAttribute("aria-current", "true");
    const glyph = directory ? by("sideDirectoryGlyph").content.cloneNode(true) : fileGlyph(entry.path);
    const name=document.createElement("span");
    name.className="tree-entry-name";
    row.title=entry.path;
    row.addEventListener("focus",()=>by("treeFocusPath").textContent=row.title || row.getAttribute("aria-description") || entry.path);
    row.addEventListener("blur",()=>by("treeFocusPath").textContent="");
    const stem=document.createElement("span");
    const extension=directory ? undefined : fileExtension(entry.name);
    const keep=extension ? Math.min(4,Math.max(0,extension.index-4)) + extension[0].length : 0;
    const distinct=!directory && distinctiveFilename(entry.name,neighbors);
    if (distinct) {
      row.setAttribute("aria-label",entry.name);
      stem.textContent=entry.name.slice(0,entry.name.indexOf(distinct.slice(0,-extension[0].length)));
      name.append(stem,"…"+distinct);
    } else {
      stem.textContent=entry.name.slice(0,entry.name.length-keep);
      name.append(stem);
      if (keep) name.append(entry.name.slice(-keep));
    }
    row.append(glyph,name);
    markEdited(row);
    item.append(row);
    return item;
  }
  function listDirectory(list,path,cursor) {
    const active = directoryReads.get(list);
    if (active?.generation === treeGeneration) return active.pending;
    const pending = readDirectory(list,path,cursor);
    directoryReads.set(list,{generation:treeGeneration,pending});
    return pending.finally(()=>{ if (directoryReads.get(list)?.pending === pending) directoryReads.delete(list); });
  }
  async function readDirectory(list, path, cursor) {
    const generation = treeGeneration;
    const loadedPages = Number(list.dataset.pages || 0);
    delete list.dataset.cursor;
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
        page = await api.files({action:"list",path,workspaceKey,cursor:next,repository:treeRepository,sessionId:fileSessionId});
        if (generation !== treeGeneration || !note.isConnected) return;
        entries.push(...page.entries);
        next = page.nextCursor;
        pageCount++;
      } while (!cursor && next && pageCount < loadedPages);
      list.dataset.pages = String(cursor ? loadedPages + pageCount : pageCount);
      const names=entries.map(item=>item.name);
      if (cursor) {
        note.before(...entries.map(entry=>fileEntry(entry,names)));
      } else {
        const existing = new Map(Array.from(list.children, item => [item.firstElementChild?.dataset.path, item]));
        const items = entries.map(entry => {
          const item = existing.get(entry.path);
          const sameKind = item && item.firstElementChild.hasAttribute("aria-expanded") === (entry.kind === "directory");
          return sameKind ? item : fileEntry(entry,names);
        });
        // Keep surviving rows connected. Detaching and refocusing a folder
        // fires focusin, which can clear the selection just restored by a move.
        const keep = new Set(items);
        for (const item of Array.from(list.children)) if (item!==note && !keep.has(item)) item.remove();
        let next=list.firstElementChild;
        for (const item of items) {
          if (item===next) next=item.nextElementSibling;
          else if (item.isConnected) list.moveBefore(item,next);
          else list.insertBefore(item,next);
        }
      }
      if (page.nextCursor) {
        list.dataset.cursor = page.nextCursor;
        note.replaceChildren(button("Load more", () => listDirectory(list, path, page.nextCursor)));
      } else if (page.truncated || list.childElementCount === 1) {
        note.textContent = page.truncated ? "Directory listing limited." : "Empty folder.";
      } else note.remove();
    } catch (error) {
      if (generation === treeGeneration && note.isConnected) note.textContent = errorText(error);
    }
  }
  function updateTreeWorkspace() {
    const secondary = treeRepository && !changedFiles.active();
    treeWorkspace.textContent = secondary ? treePicker.selectedOptions[0]?.text || treeRepository : treeWorkspace.dataset.primaryLabel || "";
    treeWorkspace.title = secondary ? treeRepository : primaryPath || treeWorkspace.textContent;
  }
  function changeTreeRepository(repository) {
    treeMenu.close();
    ++changeGeneration;
    gitPending = false;
    gitEdits.clear();
    folderEdits.clear();
    updateGitKey();
    treeRepository = treePicker.value = diffPicker.value = repository;
    projectDiffs.setScope(workspaceKey,treeRepository,fileSessionId);
    updateTreeWorkspace();
    ++treeGeneration;
    treeRequested = false;
    fileTree.replaceChildren();
    delete fileTree.dataset.pages;
    delete fileTree.dataset.cursor;
    treeNotice.hidden = true;
    if (workspaceKey && isPaneVisible("files")) {
      void reloadTree(false);
      void refreshFileChanges();
    }
  }
  treePicker.onchange = () => changeTreeRepository(treePicker.value);
  by("sideRevealFile").onclick = async () => {
    const path = selectedFile, repository = selectedRepository, ticket = ++revealRequest;
    if (!path || !previewId) return;
    if (treeRepository !== repository) changeTreeRepository(repository);
    changedFiles.all(true);
    showWorkspaceFiles();
    const generation = treeGeneration;
    const current = () => ticket === revealRequest && generation === treeGeneration &&
      selectedFile === path && selectedRepository === repository && isPaneVisible("files");
    await revealTreePath(path,current,true);
  };
  async function revealTreePath(path,current,mark) {
    treeNotice.hidden = true;
    let list = fileTree, relative = "";
    for (const name of path.split("/")) {
      relative = relative ? relative + "/" + name : name;
      let row, refreshed = false;
      do {
        await directoryReads.get(list)?.pending;
        if (!current() || !list.isConnected) return;
        row = [...list.children].map(item=>item.firstElementChild).find(button=>button?.dataset.path === relative);
        if (row) break;
        // A preview can originate outside the tree after this directory was loaded.
        // Refresh a missing path once to pick up newly added files or expired pages.
        const cursor = list.dataset.cursor;
        if (!cursor && refreshed) break;
        if (!cursor) refreshed = true;
        await listDirectory(list,list.dataset.directory || "",cursor);
      } while (current());
      if (!row) {
        treeNotice.textContent = "Could not reveal this path. Refresh Files and try again.";
        treeNotice.hidden = false;
        return;
      }
      if (relative === path) {
        if (mark) row.setAttribute("aria-current","true");
        row.focus({preventScroll:true});
        row.scrollIntoView({block:"nearest"});
        return row;
      }
      if (row.getAttribute("aria-expanded") !== "true") row.click();
      list = row.nextElementSibling;
      if (!list) return;
    }
  }
  async function reloadTree(refreshPreview = true) {
    const generation = ++treeGeneration;
    treeRequested = true;
    if (!workspaceKey) return;
    if (refreshPreview && !fileReader.hidden && selectedFile !== undefined) void preview(selectedFile,{refresh:true,repository:selectedRepository,repositoryLabel:selectedRepositoryLabel});
    for (const list of [fileTree, ...fileTree.querySelectorAll("ul")]) {
      if (generation !== treeGeneration) return;
      if (list.isConnected) await listDirectory(list, list.dataset.directory || "");
    }
  }
  by("sideFilesRefresh").onclick = () => {
    void refreshFileChanges();
    if (!changedFiles.active()) void reloadTree();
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
  let addressDraft=false;
  const interrupted=by("sideAddressDrafts"), addresses=[];
  const note=by("sideAddressNote"), restoreTyped=by("sideRestoreTyped");
  const draftFold=by("sideDraftFold"),pins=new Set(),undoAddress=by("sideUndoAddress");
  const shortBrowser=matchMedia("(max-height:680px)");
  function fitBrowserPanels() {
    const links=by("sidePopup");
    if (links.hidden || draftFold.hidden || !shortBrowser.matches) return;
    if (draftFold.open && links.open) links.open=false;
  }
  shortBrowser.addEventListener("change",fitBrowserPanels);
  for (const [panel,other] of [[draftFold,by("sidePopup")],[by("sidePopup"),draftFold]]) {
    panel.ontoggle=()=>{
      if (panel.open && !panel.hidden && shortBrowser.matches && !other.hidden) other.open=false;
    };
  }
  const loaded=by("sideShowLoaded"), previewURL=by("sideDraftPreview");
  function describeDrafts(values) {
    // Compare literal segments so the preview remains identical to the text
    // Restore will put in the address bar, including repeated URL parameters.
    const parts=values.map(value=>value.split(/([/?&#])/));
    const differs=(part,index)=>part && !/^[/?&#]$/.test(part) && parts.some(other=>other[index]!==part);
    if (JSON.stringify(values)!==JSON.stringify(Array.from(interrupted.options,o=>o.value))) {
      interrupted.replaceChildren(...values.map((value,i)=>new Option(parts[i].filter(differs).join(" · ") || value,value)));
    }
    previewURL.replaceChildren();
    const selected=parts[interrupted.selectedIndex];
    selected?.forEach((part,index)=>{
      if (!differs(part,index)) previewURL.append(part);
      else {
        const highlight=document.createElement("mark");
        highlight.textContent=part;
        previewURL.append(highlight);
      }
    });
    previewURL.title=interrupted.value;
  }
  function describeAddress() {
    note.hidden=!addressDraft;
    loaded.hidden=!addressDraft || !currentURL;
    note.textContent=addressDraft ? "Draft address · "+(currentURL ? "Loaded "+currentURL : "Press Go to open") : "";
    note.title=note.textContent;
    const available=addresses.filter(value=>value.trim()!==currentURL);
    restoreTyped.hidden=!available.length || addressDraft;
    interrupted.hidden=restoreTyped.hidden || available.length<2;
    previewURL.hidden=restoreTyped.hidden;
    draftFold.hidden=restoreTyped.hidden;
    if (!restoreTyped.hidden) {
      describeDrafts(available);
      draftFold.querySelector("summary").textContent="Draft addresses · "+addresses.length+" of 5"+(pins.size ? " · "+pins.size+" protected" : "");
      const pin=by("sidePinDraft");
      pin.textContent=pins.has(interrupted.value) ? "Unprotect" : "Protect";
      pin.disabled=pins.size>=4 && !pins.has(interrupted.value);
      pin.title=pin.disabled ? "Leave one place for the next draft" : "Keep this address when adding another draft";
      fitBrowserPanels();
    }
    restoreTyped.title=restoreTyped.hidden ? "" : interrupted.value;
    if (!loading) reload.title=addressDraft && currentURL ? "Reload "+currentURL : "Reload";
  }
  function removableIndex() {
    return addresses.findLastIndex(url=>!pins.has(url));
  }
  function removeDraft(index,evicted) {
    const [url]=addresses.splice(index,1);
    const protectedDraft=pins.delete(url);
    undoAddress.title=url;
    undoAddress.textContent=(evicted ? "Oldest unprotected draft replaced" : "Draft removed")+" · Undo";
    undoAddress.hidden=false;
    undoAddress.onclick=()=>{
      if (!addresses.includes(url)) {
        if (addresses.length===5) addresses.shift();
        addresses.splice(index,0,url);
        if (protectedDraft && pins.size<4) pins.add(url);
      }
      undoAddress.hidden=true;
      draftFold.open=true;
      describeAddress();
    };
  }
  by("sidePinDraft").onclick=()=>{
    if (!pins.delete(interrupted.value)) pins.add(interrupted.value);
    describeAddress();
  };
  by("sideRemoveDraft").onclick=()=>{
    removeDraft(addresses.indexOf(interrupted.value),false);
    describeAddress();
  };
  function rememberAddress() {
    if (!addressDraft || !address.value.trim()) return;
    const index=addresses.indexOf(address.value);
    if (index!==-1) addresses.splice(index,1);
    if (addresses.length===5) removeDraft(removableIndex(),true);
    addresses.unshift(address.value);
    draftFold.open=true;
  }
  interrupted.onchange=describeAddress;
  loaded.onclick=()=>{
    rememberAddress();
    address.value=currentURL;
    address.dispatchEvent(new Event("input"));
    address.focus();
    address.select();
    api.browser({action:"restoreAddress"});
  };
  restoreTyped.onclick=()=>{
    address.value=interrupted.value;
    // Keep the draft until navigation succeeds or it is explicitly removed.
    address.dispatchEvent(new Event("input"));
    address.focus();
    address.select();
  };
  address.addEventListener("input",()=>{
    // Escape only cancels this edit. A previously interrupted address stays recoverable.
    addressDraft=address.value!==currentURL;
    describeAddress();
    by("sideBrowserStatus").textContent="";
    by("sideRetryHttp").hidden=true;
  });
  address.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || (!addressDraft && address.value===currentURL) || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    addressDraft=false;
    address.value=currentURL;
    describeAddress();
    address.select();
    api.browser({action:"restoreAddress"});
    by("sideBrowserStatus").textContent="Loaded address restored."+(addresses.length ? " Drafts retained." : "");
  });
  function openAddress() {
    const url = address.value.trim();
    if (!url) return address.focus();
    ++linkRequest;
    addressDraft=false;
    describeAddress();
    navigating = true;
    api.browser({ action:"navigate", url });
  }
  by("sideAddressForm").onsubmit=event=>{event.preventDefault();openAddress(true);};
  // Use only visible chat turns. Keep no URL history across conversations,
  // and wait for an explicit click before handing a URL to the browser.
  const browserLinks=by("sideBrowserLinks");
  function showBrowserLinks() {
    if (currentURL || !isPaneVisible("browser")) {
      if (browserLinks.childElementCount) browserLinks.replaceChildren();
      return;
    }
    const links=new Set();
    for (const link of Array.from(by("chat").querySelectorAll(".chat-turn a[href]")).reverse()) {
      const url=conversationWebURL(link.getAttribute("href"));
      if (url) links.add(url);
      if (links.size===4) break;
    }
    const urls=[...links];
    if (browserLinks.childElementCount===urls.length && urls.every((url,i)=>browserLinks.children[i].title===url)) return;
    browserLinks.replaceChildren(...urls.map(url=>{
      const button=document.createElement("button");
      button.type="button";
      button.title=url;
      button.textContent=url.replace(/^https?:\/\//i,"");
      button.onclick=()=>{
        rememberAddress();
        address.value=url;
        openAddress();
      };
      return button;
    }));
  }
  const linkUpdates=new MutationObserver(changes=>{
    if (!currentURL && isPaneVisible("browser") && changes.some(change=>
      [...change.addedNodes,...change.removedNodes].some(node=>node.nodeType===Node.ELEMENT_NODE &&
        (node.matches("a[href]") || node.querySelector("a[href]"))))) showBrowserLinks();
  });
  linkUpdates.observe(by("chat"),{childList:true,subtree:true});
  async function openConversationLink(event) {
    const request = ++linkRequest;
    let url;
    try { url = await api.openConversationLink(event.detail); }
    catch (error) { if (request === linkRequest) by("status").textContent = errorText(error); return; }
    if (!url || request !== linkRequest) return;
    if (by("planDialog").contains(event.target)) by("planDialog").close();
    if (projectTool !== "browser") {
      setProjectTool("browser");
      updateLayout();
    }
    rememberAddress();
    navigating = true;
    api.browser({action:"navigate", url});
    address.focus();
  }
  by("chat").addEventListener("open-chat-link", openConversationLink);
  by("planDialog").addEventListener("open-chat-link", openConversationLink);
  const reload=by("sideReload"), pageQuery=by("sidePageQuery"), pageFind=by("sidePageFind");
  const retry=by("sideRetryHttp"), popup=by("sidePopup");
  let popupRequest, loading=false;
  const pendingLinks=by("sidePendingLinks");
  function showPending() {
    popup.hidden=!pendingLinks.length;
    popup.querySelector("summary").textContent="Pending links · "+pendingLinks.length;
    fitBrowserPanels();
    pendingLinks.hidden=pendingLinks.length<2;
    by("sidePopupLink").textContent=pendingLinks.value;
    const source=pendingLinks.selectedOptions[0]?.dataset, back=by("sidePopupReturn");
    const earlier=source?.url && source.url!==currentURL;
    back.hidden=!earlier;
    by("sidePopupSource").textContent=source?.url ?
      [earlier ? "Earlier page" : "Requested by",source.title,new URL(source.url).origin].filter(Boolean).join(" · ") : "";
    back.onclick=()=>{
      if (!source?.url) return;
      rememberAddress();
      address.value=source.url;
      openAddress();
    };
  }
  pendingLinks.onchange=showPending;
  function dismissPending() {
    pendingLinks.remove(pendingLinks.selectedIndex);
    showPending();
  }
  const reloadIcon=reload.firstElementChild;
  reload.onclick=()=>api.browser({action:loading ? "stop" : "reload"});
  function openPageFind() {
    const wasHidden=pageFind.hidden;
    pageFind.hidden=false;
    pageQuery.focus();
    pageQuery.select();
    if (wasHidden && pageQuery.value) findPage();
  }
  const pageWord=by("sidePageWord"), pageCase=by("sidePageCase");
  let wrapTimer,fromHit,forwardSearch;
  function findPage(forward=true) {
    fromHit=by("sidePageMatches").textContent;
    forwardSearch=forward;
    by("sideWrap").textContent="";
    api.browser({action:"find",text:pageQuery.value,forward,wholeWord:pageWord.checked,matchCase:pageCase.checked});
  }
  by("sidePageFindOpen").onclick=openPageFind;
  function showPageMatches(count,alternative=0) {
    const relax=by("sideRelaxCase");
    relax.hidden=!(pageCase.checked && count==="No matches" && (alternative || !pageWord.checked));
    relax.textContent="Ignore case"+(alternative ? " · "+alternative+" matches" : "");
    relax.onclick=()=>{pageCase.click();pageQuery.focus();};
    const [at,total]=(fromHit || "").split(" of ").map(Number);
    if (total>1 && (forwardSearch && at===total && count==="1 of "+total ||
        !forwardSearch && at===1 && count===total+" of "+total)) {
      by("sideWrap").textContent=forwardSearch ? "Back at first match" : "Back at last match";
      fromHit="";
      clearTimeout(wrapTimer);
      wrapTimer=setTimeout(()=>by("sideWrap").textContent="",2400);
    }
    by("sidePageMatches").textContent=count || "";
    const disabled=!count || count==="No matches";
    by("sidePageNext").disabled=by("sidePagePrevious").disabled=disabled;
  }
  showPageMatches("");
  pageWord.onchange=pageCase.onchange=pageQuery.oninput=()=>{showPageMatches("");findPage();};
  by("sidePageNext").onclick=()=>findPage();
  by("sidePagePrevious").onclick=()=>findPage(false);
  by("sidePageClose").onclick=()=>{
    pageFind.hidden=true;api.browser({action:"closeFind"});
  };
  pageFind.addEventListener("keydown",event=>{
    if (event.key==="Escape") by("sidePageClose").click();
    else if (event.key==="Enter" && event.target===pageQuery) findPage(!event.shiftKey);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  retry.onclick=()=>{address.value=retry.dataset.url;by("sideAddressForm").requestSubmit();};
  by("sideOpenLink").onclick=()=>{
    rememberAddress();
    address.value=by("sidePopupLink").textContent;
    dismissPending();
    openAddress(false);
  };
  by("sideCopyLink").onclick=async()=>{
    try {
      await api.copyText(by("sidePopupLink").textContent);
      by("sideBrowserStatus").textContent="Link copied.";
    } catch {by("sideBrowserStatus").textContent="Select the link and copy it manually.";}
  };
  by("sideHideLink").onclick=()=>{
    const index=pendingLinks.selectedIndex, item=pendingLinks.options[index],undo=by("sideUndoLink");
    undo.hidden=false;
    undo.title=item.value;
    undo.onclick=()=>{
      pendingLinks.add(item,Math.min(index,pendingLinks.length));
      item.selected=true;
      undo.hidden=true;
      if (shortBrowser.matches) draftFold.open=false;
      popup.open=true;
      showPending();
    };
    dismissPending();
    by("sideBrowserStatus").textContent="";
  };
  for (const action of ["back", "forward"]) {
    by("side" + action[0].toUpperCase() + action.slice(1)).onclick = () => api.browser({ action });
  }
  function browserState(m) {
    if (m.openPageFind) return openPageFind();
    if (m.restorePageQuery!==undefined) {
      pageQuery.value=m.restorePageQuery;
      pageWord.checked=m.wholeWord;
      pageCase.checked=m.matchCase;
      showPageMatches("");
      return;
    }
    if (loading!==!!m.loading) {
      loading=!!m.loading;
      reload.title=loading ? "Stop loading" : "Reload";
      reload.setAttribute("aria-label",reload.title);
      reload.replaceChildren(loading ? "■" : reloadIcon);
    }
    by("sidePageFindOpen").disabled=!m.url;
    showPageMatches(m.findText===pageQuery.value ? m.findCount : "",m.caseHits);
    retry.hidden=!m.retry;
    retry.dataset.url=retry.title=m.retry || "";
    if (m.popup && popupRequest!==m.popupRequest) {
      popupRequest=m.popupRequest;
      const link=new Option(m.popup,m.popup);
      link.dataset.url=m.requestingUrl || "";
      link.dataset.title=m.requestingTitle || "";
      pendingLinks.add(link,0);
      if (pendingLinks.length>5) pendingLinks.remove(5);
      pendingLinks.selectedIndex=0;
      showPending();
    }
    const url = m.url || "";
    const editing = document.hasFocus() && document.activeElement === address && address.value !== currentURL;
    if (url !== currentURL && (!editing || navigating)) {
      if (!navigating) rememberAddress();
      address.value = url;
      addressDraft=false;
    }
    if (navigating && !m.rejected && addresses.includes(url)) {
      addresses.splice(addresses.indexOf(url),1);
      pins.delete(url);
    }
    currentURL = url;
    if (pendingLinks.length) showPending();
    if (navigating && m.rejected) {
      addressDraft=true;
      address.focus();
    }
    if (!m.loading && (m.url || m.error)) navigating = false;
    by("sideBack").disabled = !m.canGoBack;
    by("sideForward").disabled = !m.canGoForward;
    by("sideReload").disabled = !url;
    by("annotationRetry").disabled=by("annotatePreview").disabled = !m.canAnnotate;
    describeAddress();
    by("sidePageTitle").textContent = m.title || "";
    by("sidePageTitle").title = m.title || "";
    by("sideBrowserStatus").textContent = ((!addressDraft || m.rejected) && (!m.popup || !popup.hidden) && m.error) || (m.loading ? "Loading page…" : m.notice || "");
    by("sideBrowserHint").hidden = !!url || !!m.loading;
    showBrowserLinks();
    by("sideBrowserSelectionHint").hidden = !url;
  }
  let batchQuote;
  function openSelectionPreview(target) {
    if (target.conversationKey!==conversationKey) return;
    const origin={view,expanded,path:target.path,repository:target.repository || ""};
    openWorkspaceFile(target.path,undefined,undefined,{repository:target.repository,
      repositoryLabel:target.repositoryLabel || by("fileTextRepository").options[0]?.dataset.repositoryLabel});
    if (selectedFile===origin.path && selectedRepository===origin.repository) pickerOrigin=origin;
  }
  api.onMessage(m => {
    if (m.type === "showArchivedReference" && m.workspaceKey === workspaceKey) {
      openArchive({...m.group,matches:[],reference:true});
    } else if (m.type === "showRowAction" && m.sessionId === activeId && m.workspaceKey === workspaceKey) {
      const control = {report:"troubleshoot",remove:"deleteChat",fork:"restart"}[m.action];
      if (control) by(control).click();
      else if (m.action === "forkLatest") api.postMessage({type:"forkLatest",conversationKey});
      else if (m.action === "archivePrompt" || m.action === "deletePrompt")
        api.postMessage({type:"deleteChat",conversationKey,removalDecision:m.removalDecision,removalChoice:m.action === "archivePrompt" ? "archive" : "delete"});
    } else if (m.type === "showProjects") {
      showProjects();
      by("newProject").focus();
    } else if (m.type === "workspacePathChanged" && m.workspaceKey === workspaceKey) {
      followFileMove(m.change);
      offerReconnect(m.change,m.token);
    } else if (m.type === "openQuickFile") {
      quickOpen.open();
    } else if (m.type === "openSelectionPreview") {
      openSelectionPreview(m);
    } else if (m.type === "batchCost") {
      batchQuote?.(m);
    } else if (m.type === "chooseBatch") {
      const dialog=by("batchChooser"), target=by("batchTarget"), confirm=by("acceptBatch");
      target.replaceChildren(new Option("Keep all existing files",""),...m.items.map(item=>new Option(item.label,item.id)));
      target.parentElement.hidden=!m.items.length;
      let request=0;
      const checks=[], incoming=by("batchIncoming");
      incoming.replaceChildren();
      const more=by("batchAddSwap"), extra=by("batchSwaps"), swaps=[{target,incoming}];
      extra.replaceChildren();
      more.onclick=()=>{
        if (!target.value) target.value=m.items[0].id;
        const row=document.createElement("div"), outgoing=document.createElement("select"), add=document.createElement("select");
        const remove=button("Remove",()=>{
          swaps.splice(swaps.indexOf(pair),1);
          row.remove();
          update();
          target.focus();
        });
        const pair={target:outgoing,incoming:add};
        for (const item of m.items) outgoing.add(new Option(item.label,item.id));
        outgoing.value=m.items.find(item=>swaps.every(pair=>pair.target.value!==item.id)).id;
        outgoing.setAttribute("aria-label","Replace another attachment");
        add.setAttribute("aria-label","Replacement file");
        outgoing.onchange=update;
        add.onchange=remap;
        row.append(outgoing," → ",add,remove);
        extra.append(row);
        swaps.push(pair);
        update();
        outgoing.focus();
      };
      // Choosing a file already assigned to a different replacement swaps the
      // two assignments, even when the changed control is further down the list.
      function remap(event) {
        const chosen=event.currentTarget;
        const prior=swaps.find(pair=>pair.incoming!==chosen && pair.incoming.value===chosen.value);
        if (prior) prior.incoming.value=chosen.dataset.assigned;
        update();
      }
      function selected() { return checks.flatMap((check,i)=>check.checked ? [i] : []); }
      function update() {
        if (!target.value) {swaps.splice(1);extra.replaceChildren();}
        const total=target.value ? swaps.length : 0;
        const room=m.room+total, indices=selected(), count=indices.length;
        more.hidden=Math.max(1,total)>=Math.min(m.items.length,m.files.length);
        more.textContent=total ? "Replace another file" : "Replace multiple files";
        by("batchRoom").textContent=room+" of 8 slots available · "+count+" selected · "+(m.files.length-count)+" skipped";
        confirm.disabled=!count || count>room || count<total;
        for (const [i,check] of checks.entries()) check.disabled=!!m.warnings?.[i] || (!check.checked && count>=room);
        const used=new Set(), plan=[];
        for (const pair of swaps) {
          for (const option of pair.target.options)
            option.disabled=swaps.some(other=>other!==pair && other.target.value===option.value);
          const select=pair.incoming, previous=select.value;
          select.replaceChildren(...indices.map(i=>new Option(m.files[i],String(i))));
          const chosen=indices.find(i=>String(i)===previous && !used.has(i)) ?? indices.find(i=>!used.has(i));
          select.dataset.assigned=select.value=chosen===undefined ? "" : String(chosen);
          if (pair.target.value && chosen!==undefined) {
            used.add(chosen);
            plan.push(pair.target.selectedOptions[0].textContent+" → "+m.files[chosen]);
          }
        }
        incoming.parentElement.hidden=!target.value || count<2;
        const added=indices.filter(i=>!used.has(i)).map(i=>m.files[i]);
        const kept=m.items.flatMap((item,i)=>swaps.some(pair=>pair.target.value===item.id) ? [] : [i]);
        const estimate=costs=>"≈"+Math.ceil(costs.reduce((sum,cost)=>sum+(cost||0),0)).toLocaleString()+
          (costs.includes(null) ? " + unknown" : "");
        const estimateLabel=by("batchEstimate");
        estimateLabel.textContent="Estimating…";
        batchQuote=quote=>{
          if (quote.request!==request || quote.token!==m.token) return;
          estimateLabel.textContent="Tokens · Before "+estimate(quote.before)+" → After "+estimate(quote.after);
        };
        api.postMessage({type:"estimateBatch",conversationKey,token:m.token,request:++request,indices,kept});
        by("batchRoom").textContent+=" · Final "+(kept.length+count)+"/8";
        by("batchPlan").textContent=[...plan,plan.length && kept.length ? "Keep "+kept.map(i=>m.items[i].label).join(", ") : "",added.length ? "Add "+added.join(", ") : "", count>room ?
          "Uncheck "+(count-room)+(count-room===1 ? " file" : " files")+" to fit." :
          count<total ? "Choose "+(total-count)+(total-count===1 ? " more file." : " more files.") :
          !room ? "Choose an attachment to replace first." : ""].filter(Boolean).join(" · ");
      }
      by("batchFiles").replaceChildren(...m.files.map((file,i)=>{
        const label=document.createElement("label"), check=document.createElement("input");
        check.type="checkbox";
        check.onchange=update;
        checks.push(check);
        label.append(check,file);
        if (m.warnings?.[i]) {
          const note=document.createElement("small");
          note.textContent=m.warnings[i];
          label.append(note);
        }
        return label;
      }));
      incoming.onchange=remap;
      target.onchange=update;
      update();
      by("cancelBatch").onclick=()=>dialog.close();
      let indices, replacements;
      confirm.onclick=()=>{
        indices=selected();
        if (target.value) {
          replacements=swaps.map(pair=>pair.target.value);
          const first=swaps.map(pair=>Number(pair.incoming.value));
          indices=[...first,...indices.filter(i=>!first.includes(i))];
        }
        dialog.close();
      };
      dialog.onclose=()=>api.postMessage({type:"acceptBatch",conversationKey,token:m.token,indices,replacements});
      dialog.showModal();
    } else if (m.type === "batchAttached") {
      const status=by("status");
      const revisit=by("retrySkippedFiles");
      revisit.hidden=!m.retryToken;
      revisit.onclick=m.retryToken ? ()=>{
        by("attachMenu").hidePopover();
        api.postMessage({type:"reviewSkippedBatch",conversationKey,token:m.retryToken});
      } : null;
      if (m.skippedCount) status.textContent=m.summary;
      else showDesktopConfirmation(status,m.summary,"attachment");
      if (m.omitted?.length) {
        const details=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Skipped files";
        details.append(summary,m.omitted.join(", "));
        status.append(details);
        if (m.retryToken) {
          const retry=document.createElement("button");
          retry.type="button";
          retry.textContent="Review skipped";
          retry.onclick=()=>api.postMessage({type:"reviewSkippedBatch",conversationKey,token:m.retryToken});
          status.append(retry);
        }
      }
      for (const target of m.previews || []) {
        if (target.conversationKey!==conversationKey) continue;
        const button=document.createElement("button");
        button.type="button";
        const file=[target.repositoryLabel,target.path].filter(Boolean).join(" / ");
        button.textContent=m.previews.length===1 ? "Choose lines from this file" : "Choose lines from "+file;
        button.title=file;
        button.onclick=()=>openSelectionPreview(target);
        status.append(" ",button);
      }
    } else if (m.type === "ready") {
      by("retrySkippedFiles").hidden=true;
      loadTextDrafts();
      for (const id of m.savedTabTextDrafts || []) textDrafts.add(id);
      attachmentDrafts = new Set(m.attachmentDrafts);
      if (conversationKey !== m.conversationKey) {
        fileComparison.close();
        document.dispatchEvent(new Event("forget-annotation"));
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
      if (fileSessionId !== m.sessionId) treeMenu.close();
      fileSessionId = m.sessionId;
      const changedSearchScope = setSearchRepositories(m.fileRepositories);
      projectDiffs.setScope(workspaceKey,treeRepository,fileSessionId);
      setPreviewRepositories(m.state.projectRoots || []);
      if (changedSearchScope) quickOpen.changeScope();
      restartOrigin = m.state.forkedFrom;
      returnToRestart = m.returnToRestart;
      showRestartLinks();
    } else if (m.type === "savedTabDraft") {
      updateDraft(textDrafts,m.draftKey,m.hasText);
      updateDraft(attachmentDrafts,m.draftKey,m.hasAttachments);
    } else if (m.type === "sidebarSessions" && m.workspaceKey === workspaceKey) {
      refreshSessions(m.sessions);
    } else if (m.type === "attached") {
      if (!m.retryToken) by("retrySkippedFiles").hidden=true;
      projectDiffs.setAttached(m.diffKeys);
      draftItems=(m.items || []).map((item,i)=>({...item,sourcePath:m.draftPaths?.[i]}));
      draftFiles=draftItems.filter(item=>item.workspacePath);
      draftSources=draftFiles.map(item=>item.workspacePath);
      markEditedRows();
      quickOpen.attachments(m.items || []);
      if (previewId && !fileReader.hidden) updateSelection();
      textSearch.attachmentBatches(m.items || []);
      updateDraft(attachmentDrafts,m.draftKey,!!m.items?.length);
    } else if (m.type === "deletedChatDraft") {
      updateDraft(textDrafts,m.draftKey,false);
      updateDraft(attachmentDrafts,m.draftKey,false);
    } else if (m.type === "location" && (m.workspaceChanged || workspaceKey !== m.workspaceKey)) {
      ++linkRequest;
      if (projectTool === "linkedFile" || projectTool === "replyDetail") closeProjectTool();
      fileComparison.close();
      workspaceKey = m.workspaceKey;
      for (const button of [railButtons.diffs, railButtons.files, by("railTerminal")]) button.disabled = !m.hasWorkspace;
      if (!m.hasWorkspace && (projectTool === "files" || projectTool === "diffs")) closeProjectTool();
      hierarchy.setWorkspace(workspaceKey,m.projectId);
      fileSessionId = undefined;
      treeWorkspace.dataset.primaryLabel = m.workspace;
      searchFolderKey = undefined;
      setSearchRepositories();
      projectDiffs.setScope(m.hasWorkspace ? workspaceKey : undefined,treeRepository,fileSessionId);
      textDrafts.clear();
      attachmentDrafts.clear();
      textSearch.changeWorkspace(!!workspaceKey);
      by("sideFindFile").disabled = !workspaceKey;
      conversationMenu.reset();
      treeMenu.close();
      if (renameDialog.open) closeRename();
      by("sideOrganizeStatus").textContent = "";
      updateTreeWorkspace();
      sessionItems = [];
      restartOrigin = returnToRestart = undefined;
      showRestartLinks();
      activeId = undefined;
      changedFiles.setScope(workspaceKey,undefined);
      closeFilter();
      recentQueries=[];
      renderRecentSearches();
      ++treeGeneration;
      closePreview();
      fileTabs.scope(workspaceKey);
      setPreviewRepositories([]);
      fileHistory.scope(workspaceKey,undefined);
      quickOpen.changeScope();
      gitEdits.clear();
      folderEdits.clear();
      updateGitKey();
      ++changeGeneration;
      gitPending = false;
      fileTree.replaceChildren();
      treeNotice.hidden = true;
      delete fileTree.dataset.cursor;
      delete fileTree.dataset.pages;
      treeRequested = false;
      if (isPaneVisible("files") && workspaceKey) { refreshFileChanges(); reloadTree(); }
    } else if (m.type === "resumed" || m.type === "clear") {
      ++linkRequest;
      if (projectTool === "linkedFile" || projectTool === "replyDetail") closeProjectTool();
      if (m.type==="clear") {
        draftFiles=draftSources=draftItems=[];
        markEditedRows();
        quickOpen.attachments([]);
        textSearch.attachmentBatches([]);
      }
      pickerOrigin=undefined;
      fileSessionId = undefined;
      quickOpen.changeScope(true);
      setSearchRepositories();
      projectDiffs.setScope(workspaceKey,treeRepository,fileSessionId);
      clearSearchHit();
      if (m.type === "resumed" && Number.isSafeInteger(m.focusIndex) && m.focusText)
        selectedMatch = {sessionId:m.sessionId,index:m.focusIndex,text:m.focusText};
      by("returnToFailure").hidden=true;
      by("returnToFailure").onclick=null;
      CSS.highlights.delete("review-line");
      if (m.searchContext?.reviewFocus) {
        requestAnimationFrame(()=>{
          if (by("sessions").value===m.sessionId) hierarchy.revealReviewFailure(m.searchContext.reviewFocus);
        });
      } else if (m.searchContext?.projectId) {
        readingSearch={...m.searchContext,index:m.focusIndex};
        searchNavigation.hidden=false;
        if (narrow.matches) collapse();
        projectPane.resume(readingSearch);
      } else if (m.searchContext) {
        const context=m.searchContext;
        const refresh=filter.value!==context.query || chatScope.value!==context.scope || chatMatch.value!==context.matchIn ||
          searchQueue?.label!==context.queue?.label || !searchResult || JSON.stringify(searchFlags())!==JSON.stringify(context.flags);
        restoreFlags(context.flags);
        thisChat.checked=!!context.local;
        readingSearch={...context,index:m.focusIndex};
        searchQueue=context.queue;
        filter.value=context.query;
        chatScope.value=context.scope;
        chatMatch.value=context.matchIn || "all";
        // A newly opened workspace keeps its normal sidebar until Back to search.
        expandedSearchGroups.clear();
        for (const key of context.expanded) expandedSearchGroups.add(key);
        searchNavigation.hidden=false;
        if (narrow.matches) collapse();
        if (refresh) updateSearch();
      } else if (m.type==="resumed" && search.hidden && filter.value) closeFilter();
      if (recordedFile) closePreview();
      else if (!fileReader.hidden) setReader(false);
      setPreviewRepositories([]);
      document.dispatchEvent(new Event("forget-annotation"));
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
      if (m.type === "finished" && m.work?.files.length && isPaneVisible("files")) {
        void refreshFileChanges();
        if (!changedFiles.active()) void reloadTree();
      }
      if (locked) {conversationKey = m.conversationKey;clearHighlight();}
      else updateSelection();
      renderSessions();
    } else if (m.type === "reportJump") {
      fileDocument.jump(m);
      linkedDocument.jump(m);
    } else if (m.type === "browserState") browserState(m);
  });
  updateLayout();
})();
