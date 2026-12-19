(() => {
  const api = window.codefactory;
  const by = id => document.getElementById(id);
  const toggle = by("sideToggle");
  const narrow = matchMedia("(max-width:760px)");
  const header = document.querySelector("header");
  const heading = by("conversationTitle");
  const selectResizablePane = createPaneResizer(updateBrowserBounds);
  header.prepend(toggle);
  const select = by("sessions");

  const views = {
    conversations: [by("sideConversations"), by("sideConversationPane")],
    files: [by("sideFiles"), by("sideFilesPane")],
    browser: [by("sideBrowser"), by("sideBrowserPane")],
  };
  let view = "conversations";
  let expanded = !narrow.matches;
  let workspaceKey, activeId, sessionItems = [], locked = false;
  let treeGeneration = 0, previewRequest = 0, selectedFile, treeRequested = false;
  let nativeBounds = "", navigating = false, currentURL = "";
  const filter = by("sideSessionFilter");
  const search = by("sideSearch");
  const filterToggle = by("sideFilterToggle");
  const dateFormat = new Intl.DateTimeFormat(undefined, { month:"short", day:"numeric" });
  const fileTree = by("sideTree");
  const filePreview = by("sideFilePreview");
  const lineNumbers = by("sideLineNumbers");
  filePreview.addEventListener("scroll", () => { lineNumbers.scrollTop = filePreview.scrollTop; });
  const addSelection = by("sideAddSelection");
  const askSelection = by("sideAskSelection");
  const selectionStatus = by("sideSelectionStatus");
  let previewId, conversationKey, addingSelection = false, highlighted = false;
  const address = by("sideAddress");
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
    return error?.message || "The request could not be completed.";
  }
  function updateLayout() {
    document.body.dataset.sideView = view;
    document.body.classList.toggle("side-collapsed", !expanded);
    toggle.setAttribute("aria-expanded", String(expanded));
    label(toggle, expanded ? "Hide sidebar" : "Show sidebar");
    by("sideScrim").hidden = !expanded || !narrow.matches;
    header.inert = document.querySelector("main").inert = expanded && narrow.matches;
    for (const [name, [tab, pane]] of Object.entries(views)) {
      pane.hidden = name !== view;
      if (name === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    if (expanded && view === "files" && !treeRequested && workspaceKey) reloadTree();
    if (!expanded || view !== "files") clearHighlight();
    selectResizablePane(expanded && !narrow.matches ? view : null);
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
    views[view][0].focus();
  };
  by("sideScrim").onclick = by("sideClose").onclick = collapse;
  narrow.addEventListener("change", () => { expanded = !narrow.matches; updateLayout(); });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && narrow.matches && expanded && !document.querySelector("dialog[open]")) collapse();
  });
  for (const [name, [tab]] of Object.entries(views)) {
    tab.onclick = () => {
      view = name;
      if (view !== "conversations") clearSearchHit();
      updateLayout();
      if (view === "browser") api.browser({ action:"state" });
    };
  }

  let searchTicket = 0, searchTimer, pendingSearch, searchResult, searchNotice = "";
  function clearSearchHit() {
    by("chat").querySelector(".search-hit")?.classList.remove("search-hit");
  }
  function resumeSession(sessionId,focusIndex) {
    if (select.disabled || locked) return;
    api.postMessage({type:"resume",sessionId,focusIndex,workspaceKey});
    if (narrow.matches) collapse();
  }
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
      const heading = group.titleMatch ? button("",() => resumeSession(group.sessionId)) : document.createElement("span");
      heading.className = "side-match-heading";
      heading.title = name;
      if (group.titleMatch) {
        matchText(heading,group.titleMatch);
        heading.disabled = locked;
        heading.dataset.searchKey = group.sessionId;
        if (group.sessionId === oldFocus) refocus = heading;
      } else heading.textContent = name;
      item.append(heading);
      for (const hit of group.matches) {
        const row = button("",() => resumeSession(group.sessionId,hit.index));
        row.className = "side-match";
        row.disabled = locked;
        row.dataset.searchKey = group.sessionId+"."+hit.index;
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
    renderSessions();
    if (!query || !workspaceKey) {
      if (pendingSearch && pendingSearch.workspaceKey === workspaceKey)
        void api.searchConversations({workspaceKey,query:""}).catch(() => {});
      return;
    }
    searchTimer = setTimeout(async () => {
      const request = {workspaceKey,query};
      pendingSearch = request;
      try {
        const results = await api.searchConversations(request);
        if (ticket !== searchTicket) return;
        searchResult = results;
        searchNotice = results.truncated ? "Showing the first 60 matches. Refine your search to see others."
          : results.groups.length ? "" : "No matching conversations.";
      } catch {
        if (ticket !== searchTicket) return;
        searchNotice = "Could not search saved conversations.";
      } finally {
        if (pendingSearch === request) pendingSearch = undefined;
      }
      renderSessions();
    },140);
  }
  function refreshSessions(items) {
    const changed = items.length !== sessionItems.length || items.some((item,index) =>
      item.sessionId !== sessionItems[index]?.sessionId || item.updatedAt !== sessionItems[index]?.updatedAt);
    sessionItems = items;
    if (changed && filter.value.trim()) updateSearch();
    else renderSessions();
  }
  function renderSessions() {
    const title = sessionItems.find(item => item.sessionId === activeId)?.title;
    heading.textContent = title || (activeId ? "Conversation" : "New conversation");
    heading.title = heading.textContent;
    const list = by("sideSessionList");
    const oldFocus = document.activeElement?.dataset.sessionId;
    const query = filter.value.trim();
    const fragment = document.createDocumentFragment();
    let refocus;
    if (query) refocus = renderSearch(fragment,document.activeElement?.dataset.searchKey);
    else for (const session of sessionItems) {
      const name = session.title || "Untitled conversation";
      const item = document.createElement("li");
      const row = button("", () => resumeSession(session.sessionId));
      label(row, name);
      row.dataset.sessionId = session.sessionId;
      row.disabled = locked;
      if (session.sessionId === activeId) row.setAttribute("aria-current", "true");
      if (session.sessionId === oldFocus) refocus = row;
      const text = document.createElement("span");
      text.className = "side-title";
      text.textContent = name;
      row.append(text);
      const date = new Date(session.updatedAt);
      if (Number.isFinite(date.getTime())) {
        const time = document.createElement("time");
        time.dateTime = date.toISOString();
        time.textContent = dateFormat.format(date);
        time.title = date.toLocaleString();
        row.append(time);
      }
      item.append(row);
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    const notice = query ? searchNotice : list.childElementCount ? "" : "No conversations yet.";
    by("sideSessionEmpty").hidden = !notice;
    by("sideSessionEmpty").textContent = notice;
    refocus?.focus({ preventScroll:true });
  }
  filter.oninput = () => { clearSearchHit(); updateSearch(); };
  function closeFilter() {
    clearSearchHit();
    search.hidden = true;
    filterToggle.setAttribute("aria-expanded", "false");
    filter.value = "";
    updateSearch();
  }
  filterToggle.onclick = () => {
    if (!search.hidden) return closeFilter();
    search.hidden = false;
    filterToggle.setAttribute("aria-expanded", "true");
    filter.focus();
  };
  by("sideConversationPane").addEventListener("keydown",event => {
    if (event.key !== "Escape" || search.hidden) return;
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
      if (row.dataset.path === selectedFile) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
  }
  function updateSelection() {
    addSelection.disabled = !expanded || view !== "files" || !previewId || !conversationKey ||
      locked || addingSelection || !highlighted || filePreview.selectionStart === filePreview.selectionEnd;
    askSelection.disabled = addSelection.disabled;
  }
  function clearHighlight() {
    highlighted = false;
    if (filePreview.selectionStart !== filePreview.selectionEnd) filePreview.setSelectionRange(0,0);
    selectionStatus.textContent = "";
    updateSelection();
  }
  for (const event of ["pointerdown","focusin"]) {
    document.addEventListener(event, e => {
      if (e.target !== filePreview && e.target !== addSelection && e.target !== askSelection) clearHighlight();
    });
  }
  function selectionChanged() {
    // Chromium can restore its cached range after the control loses focus.
    // Only a selection made in the preview can enable a new attachment.
    if (document.activeElement === filePreview) highlighted = filePreview.selectionStart !== filePreview.selectionEnd;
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
        if (ask) {
          if (narrow.matches) collapse();
          const prompt = by("prompt");
          if (!prompt.value.trim()) {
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
  function closePreview() {
    ++previewRequest;
    previewId = undefined;
    clearHighlight();
    selectedFile = undefined;
    by("sidePreviewPane").hidden = true;
    filePreview.textContent = "";
    lineNumbers.textContent = "";
    markSelected();
  }
  async function preview(path, refresh = false) {
    const request = ++previewRequest;
    previewId = undefined;
    clearHighlight();
    selectedFile = path;
    markSelected();
    by("sidePreviewPane").hidden = false;
    by("sideFileTitle").textContent = path;
    if (!refresh) {
      filePreview.textContent = "";
      lineNumbers.textContent = "";
    }
    const status = by("sidePreviewStatus");
    status.textContent = "Loading file…";
    try {
      const result = await api.files({ action:"preview", path, workspaceKey });
      if (request !== previewRequest) return;
      status.textContent = result.truncated ? "Showing the beginning of this file." : result.text ? "" : "Empty file.";
      const top = refresh ? filePreview.scrollTop : 0, left = refresh ? filePreview.scrollLeft : 0;
      filePreview.textContent = result.text;
      const lineCount = filePreview.value.split("\n").length;
      lineNumbers.textContent = Array.from({length:lineCount}, (_, index) => index + 1).join("\n");
      filePreview.scrollTop = lineNumbers.scrollTop = top;
      filePreview.scrollLeft = left;
      previewId = result.previewId;
      updateSelection();
    } catch (error) {
      if (request !== previewRequest) return;
      filePreview.textContent = "";
      lineNumbers.textContent = "";
      status.textContent = errorText(error).replace(/^Error invoking remote method 'codefactory:files': Error: /, "");
    }
  }
  by("sideCloseFile").onclick = () => {
    const selected = fileTree.querySelector('[aria-current="true"]');
    closePreview();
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
    if (!directory && entry.path === selectedFile) row.setAttribute("aria-current", "true");
    const glyph = document.createElement("span");
    glyph.className = "file-glyph";
    glyph.setAttribute("aria-hidden", "true");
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
    if (selectedFile !== undefined) void preview(selectedFile, true);
    for (const list of [fileTree, ...fileTree.querySelectorAll("ul")]) {
      if (generation !== treeGeneration) return;
      if (list.isConnected) await listDirectory(list, list.dataset.directory || "");
    }
  }
  by("sideFilesRefresh").onclick = reloadTree;

  function updateBrowserBounds() {
    if (!expanded || view !== "browser" || document.body.classList.contains("side-resizing") ||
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
  for (const menu of document.querySelectorAll(".workbench-menu"))
    menu.addEventListener("toggle", updateBrowserBounds);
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
    by("sidePageTitle").textContent = m.title || "";
    by("sidePageTitle").title = m.title || "";
    by("sideBrowserStatus").textContent = m.error || (m.loading ? "Loading page…" : m.notice || "");
    by("sideBrowserHint").hidden = !!url;
    by("sideBrowserSelectionHint").hidden = !url;
  }
  api.onMessage(m => {
    if (m.type === "ready") {
      if (conversationKey !== m.conversationKey) clearHighlight();
      conversationKey = m.conversationKey;
      updateSelection();
      activeId = m.sessionId;
      refreshSessions(m.sessions);
    } else if (m.type === "sidebarSessions" && m.workspaceKey === workspaceKey) {
      refreshSessions(m.sessions);
    } else if (m.type === "location" && workspaceKey !== m.workspaceKey) {
      workspaceKey = m.workspaceKey;
      by("sideFileWorkspace").textContent = m.workspace;
      sessionItems = [];
      activeId = undefined;
      closeFilter();
      ++treeGeneration;
      closePreview();
      fileTree.replaceChildren();
      delete fileTree.dataset.pages;
      treeRequested = false;
      if (expanded && view === "files" && workspaceKey) reloadTree();
    } else if (m.type === "resumed" || m.type === "clear") {
      conversationKey = undefined;
      clearHighlight();
      activeId = m.sessionId;
      renderSessions();
    } else if (m.type === "running" || m.type === "finished" || (m.type === "error" && !m.background)) {
      locked = m.type === "running";
      if (locked) {conversationKey = m.conversationKey;clearHighlight();}
      else updateSelection();
      for (const row of by("sideSessionList").querySelectorAll("button")) row.disabled = locked;
    } else if (m.type === "browserState") browserState(m);
  });
  updateLayout();
})();
