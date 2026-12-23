function createProjectsPane(by, api, showProjects, openChat, renameButton, actionsButton) {
  const projectList = by("projectList"), folders = by("projectFolders"), chats = by("projectChats");
  const dialog = by("newProjectDialog"), name = by("newProjectName");
  const status = by("projectChatStatus");
  const multiDialog = by("multiFolderDialog");
  const primary=by("projectPrimary"), choices=by("projectReadFolders");
  const undoFolder = by("undoProjectFolder"), folderStatus = by("projectFolderStatus");
  const search = by("projectChatSearch");
  const searchScope = by("projectSearchScope"), more = by("projectSearchMore");
  let continuation;
  let project, workspace, sessionId, historyRequest = 0, visible = false, running = false;
  let searchTimer, pendingSearch, openFirst = false;
  let missing = new Set();

  function row(list, title, action, selected) {
    const item = document.createElement("li"), button = document.createElement("button");
    const text = document.createElement("span");
    text.textContent = title;
    button.append(text);
    button.type = "button";
    button.onclick = action;
    button.disabled = running;
    if (selected) button.setAttribute("aria-current","true");
    item.append(button);
    list.append(item);
    return button;
  }
  function folderName(path) {
    return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  }
  function folderLabel(path) {
    const short = folderName(path);
    return project.folders.some(other => other !== path && folderName(other) === short) ? path : short;
  }
  function openProject(fields) {
    if (project && (!running || fields.sessionId)) api.postMessage({type:"openProject",id:project.id,...fields});
  }
  function locationLabel(location) {
    const folder = folderLabel(location.folder);
    return location.treeId ? folder + " · " + location.treeLabel : folder;
  }
  function updateSearchLocations(locations) {
    const selected = searchScope.value;
    const options = locations.map(location => new Option(locationLabel(location),
      JSON.stringify({folder:location.folder,treeId:location.treeId})));
    searchScope.replaceChildren(new Option("All project folders",""),...options);
    if (selected && !options.some(option => option.value === selected))
      searchScope.add(new Option("Unavailable location",selected));
    searchScope.value = selected;
    by("projectSearchLocation").hidden = locations.length <= 1 && !locations.some(location => location.treeId) && !selected;
  }
  function updateNewChatControls() {
    const unavailable = !workspace || missing.has(workspace);
    by("projectNewChat").disabled = unavailable;
    by("projectMultiChat").disabled = (project?.folders.filter(path=>!missing.has(path)).length ?? 0)<2;
  }
  function snippetText(node,snippet) {
    const mark = document.createElement("mark");
    mark.textContent = snippet.match;
    node.replaceChildren(snippet.prefix,mark,snippet.suffix);
  }
  function cancelSearch() {
    if (pendingSearch) void api.searchProject(pendingSearch.id,"").catch(() => {});
    pendingSearch = undefined;
  }
  function renderFolders() {
    const focused = document.activeElement.dataset;
    const undoFocused = document.activeElement === undoFolder;
    const previousRemoval = undoFolder.dataset.path;
    folders.replaceChildren();
    for (const path of project?.folders || []) {
      const disconnected = missing.has(path);
      const button = row(folders,disconnected ? "Locate folder…" : folderLabel(path),() => {
        if (disconnected) api.postMessage({type:"reconnectProjectFolder",id:project.id,folder:path});
        else openProject({folder:path});
      },path === workspace);
      button.dataset.key = path;
      button.title = path;
      if (disconnected) {
        const label = document.createElement("small");
        label.className = "missing-project-folder";
        label.textContent = "Unavailable · " + path;
        button.append(label);
        button.setAttribute("aria-label","Locate folder: " + path);
      } else {
        button.prepend(by("projectFolderGlyph").content.cloneNode(true));
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "project-remove-folder";
      remove.textContent = "Remove";
      remove.dataset.removeFolder = path;
      remove.disabled = running;
      remove.setAttribute("aria-label","Remove " + folderLabel(path) + " from project");
      remove.setAttribute("aria-description","Remove this folder from the project. Its files and saved chats stay on disk. Add the folder back to reopen its chats.");
      remove.onclick = () => api.postMessage({type:"removeProjectFolder",id:project.id,folder:path});
      button.parentElement.append(remove);
      if (path === focused.key || (undoFocused && path === previousRemoval)) button.focus({preventScroll:true});
      if (path === focused.removeFolder) remove.focus({preventScroll:true});
    }
    const removed = project?.removedFolder;
    undoFolder.hidden = !removed;
    undoFolder.disabled = running;
    undoFolder.dataset.path = removed?.path || "";
    let message = removed ? "Removed " + folderName(removed.path) + ". Files and saved chats are kept." : "";
    if (project && !project.folders.length) message += (message ? " " : "") + "Add a folder to start a conversation.";
    folderStatus.textContent = message;
    if (removed && focused.removeFolder === removed.path) undoFolder.focus({preventScroll:true});
    updateNewChatControls();
    if (multiDialog.open) {
      const available=project.folders.filter(path=>!missing.has(path));
      const shown=Array.from(primary.options,option=>option.value);
      if (available.length!==shown.length || available.some((path,i)=>path!==shown[i]))
        setFolderChoices(available,primary.value,readFolders());
    }
  }
  more.onclick = () => {
    if (continuation && !pendingSearch) void refreshHistory(true);
  };
  async function refreshHistory(append = false) {
    if (!append) { more.hidden = true; continuation = undefined; }
    more.setAttribute("aria-disabled",String(append));
    const ticket = ++historyRequest;
    clearTimeout(searchTimer);
    searchTimer = undefined;
    if (!project || !visible) { cancelSearch(); return; }
    const query = search.value.trim();
    const scope = searchScope.value ? JSON.parse(searchScope.value) : undefined;
    if (!query) cancelSearch();
    try {
      if (query) pendingSearch = {id:project.id,ticket};
      const result = query ? await api.searchProject(project.id,query,scope,append ? continuation : undefined) : await api.projectSessions(project.id);
      if (ticket !== historyRequest) return;
      updateSearchLocations(result.locations);
      let sessions = query ? result.rows : result.sessions;
      if (!query && scope) sessions = sessions.filter(chat =>
        chat.folder === scope.folder && (!scope.treeId || chat.treeId === scope.treeId));
      if (result.missing.length !== missing.size || result.missing.some(path=>!missing.has(path))) {
        missing = new Set(result.missing);
        renderFolders();
      }
      const focused = chats.contains(document.activeElement) && document.activeElement.dataset;
      const nextIndex = append ? chats.childElementCount : 0;
      const focusNext = append && document.activeElement === more;
      if (!append) chats.replaceChildren();
      const prefixes = !query && conversationTitlePrefixes(sessions.map(chat=>chat.title || "Untitled conversation"));
      // The Folders section above already identifies a project's only location.
      const sharedFolder = project.folders.length === 1 && result.locations.length === 1 ? project.folders[0] : undefined;
      for (const chat of sessions) {
        const title = chat.title || "Untitled conversation";
        const owner = chat.projectId === undefined ? project.id : chat.projectId;
        const button = row(chats,title,() => {
          api.postMessage({type:owner ? "openProject" : "openSidebarConversation",id:owner,folder:chat.folder,sessionId:chat.sessionId,treeId:chat.treeId,
            focusIndex:chat.index,focusText:chat.snippet?.match});
          openChat();
        },owner === project.id && chat.sessionId === sessionId && chat.folder === workspace);
        button.disabled = false;
        if (prefixes) {
          setSidebarTitle(button.firstChild,title,prefixes.get(title));
          button.firstChild.className = "side-title";
        }
        button.dataset.chat = chat.sessionId;
        button.dataset.key = JSON.stringify([owner,chat.folder,chat.treeId,chat.sessionId,chat.index]);
        button.title = title + "\n" + chat.folder;
        if (chat.folder !== sharedFolder || chat.treeId) {
          const folder = document.createElement("small");
          folder.textContent = locationLabel(chat);
          button.append(folder);
        }
        showSidebarPin(button,chat.pinned);
        showSidebarUnread(button,chat.unread);
        const actions = actionsButton({...chat,projectId:owner},"project");
        button.parentElement.append(actions);
        const moreActions = actions.querySelector("[data-action-key]");
        if (moreActions.dataset.actionKey === focused?.actionKey) moreActions.focus({preventScroll:true});
        if (chat.snippet) {
          if (chat.index === undefined) snippetText(button.firstChild,chat.snippet);
          else {
            const snippet = document.createElement("span");
            snippet.className = "project-snippet";
            snippetText(snippet,chat.snippet);
            button.append(snippet);
          }
        }
        if (button.dataset.key === focused?.key) button.focus({preventScroll:true});
      }
      continuation = result.continuation;
      more.hidden = !continuation;
      if (focusNext) chats.children[nextIndex]?.firstElementChild?.focus({preventScroll:true});
      const count = chats.childElementCount;
      if (!count && (scope ? missing.has(scope.folder) : missing.size)) status.textContent = "Reconnect an unavailable folder to see its conversations.";
      else if (!query) status.textContent = sessions.length ? "" : scope ? "No conversations in this location." : "No conversations in this project yet.";
      else if (result.truncated) status.textContent = count + " matches shown.";
      else status.textContent = count ? count + (count === 1 ? " match" : " matches") :
        "No matching conversations in this project.";
      if (query && openFirst && document.activeElement === search) chats.querySelector("button:enabled")?.click();
    } catch (error) {
      if (ticket === historyRequest) status.textContent = error.message || "Could not load project conversations.";
    } finally {
      if (pendingSearch?.ticket === ticket) pendingSearch = undefined;
      if (ticket === historyRequest) { openFirst = false; more.removeAttribute("aria-disabled"); }
    }
  }
  search.oninput = () => {
    more.hidden = true; continuation = undefined;
    ++historyRequest;
    openFirst = false;
    clearTimeout(searchTimer);
    cancelSearch();
    chats.replaceChildren();
    status.textContent = search.value.trim() ? "Searching…" : "";
    searchTimer = setTimeout(refreshHistory,140);
  };
  searchScope.onchange = () => {
    cancelSearch();
    openFirst = false;
    chats.replaceChildren();
    status.textContent = search.value.trim() ? "Searching…" : "Loading conversations…";
    void refreshHistory();
  };
  by("projectContents").addEventListener("keydown",event => {
    if (event.isComposing || !search.value.trim() || (event.target !== search && event.target !== more && !chats.contains(event.target))) return;
    const buttons = [...chats.querySelectorAll("button[data-chat]:enabled")];
    if (!more.hidden) buttons.push(more);
    const index = buttons.indexOf(event.target);
    if (event.key === "Enter" && event.target === search) {
      if (buttons.length) buttons[0].click();
      else openFirst = Boolean(searchTimer || pendingSearch);
    } else if (event.key === "ArrowDown" && buttons.length) buttons[Math.min(index+1,buttons.length-1)].focus();
    else if (event.key === "ArrowUp" && index >= 0) (buttons[index-1] || search).focus();
    else return;
    event.preventDefault();
  });
  function setSetup(message) {
    const items = message.projects || [];
    const previousId = project?.id;
    project = items.find(item => item.id === message.projectId);
    workspace = message.workspace;
    const focus = projectList.contains(document.activeElement) && document.activeElement.dataset;
    projectList.replaceChildren();
    for (const item of items) {
      const button = row(projectList,item.name,() => api.postMessage({type:"openProject",id:item.id}),item.id === project?.id);
      button.dataset.key = item.id;
      button.title = item.name;
      const edit = renameButton({projectId:item.id},item.name);
      const add = newProjectConversationButton(item.id,openChat);
      labelProjectConversationButton(add,item.name);
      button.parentElement.append(add,edit);
      if (focus?.newProjectChat === item.id) add.focus({preventScroll:true});
      if (focus?.renameKey === edit.dataset.renameKey) edit.focus({preventScroll:true});
      if (focus?.key === item.id) button.focus({preventScroll:true});
    }
    by("projectEmpty").hidden = items.length > 0;
    by("projectContents").hidden = !project;
    by("projectMultiChat").hidden = !(project?.folders.length > 1);
    if (previousId !== project?.id) missing.clear();
    if (previousId!==project?.id && multiDialog.open) multiDialog.close("cancel");
    renderFolders();
    if (previousId !== project?.id) {
      by("projectChatActionStatus").textContent = "";
      search.value = "";
      searchScope.replaceChildren(new Option("All project folders",""));
      by("projectSearchLocation").hidden = true;
      openFirst = false;
      chats.replaceChildren();
      status.textContent = project ? "Loading conversations…" : "";
    }
    void refreshHistory();
  }
  by("newProject").onclick = () => {
    if (running) return;
    showProjects();
    if (dialog.open) return;
    name.value = "";
    by("newProjectChoose").disabled = true;
    dialog.showModal();
    name.focus();
  };
  name.oninput = () => { by("newProjectChoose").disabled = !name.value.trim(); };
  by("newProjectCancel").onclick = () => dialog.close();
  by("newProjectForm").onsubmit = event => {
    event.preventDefault();
    if (!name.value.trim() || running) return;
    dialog.close();
    api.postMessage({type:"createProject",name:name.value.trim()});
  };
  by("projectAddFolder").onclick = () => api.postMessage({type:"addProjectFolder",id:project.id});
  undoFolder.onclick = () => {
    if (!running && project?.removedFolder) api.postMessage({type:"undoProjectFolderRemoval",id:project.id,token:project.removedFolder.token});
  };
  by("projectNewChat").onclick = () => {
    startProjectDraft({id:project.id,folder:workspace},openChat);
  };

  function showReadFolders(selected) {
    by("projectPrimaryParent").textContent=parentPath(primary.value);
    primary.title=primary.value;
    for (const label of choices.querySelectorAll("label")) label.remove();
    for (const path of project.folders.filter(path => path !== primary.value && !missing.has(path))) {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox";
      input.value = path;
      input.checked=selected.includes(path);
      input.setAttribute("aria-label",path);
      label.title=path;
      const name=document.createElement("strong"), parent=document.createElement("small");
      name.textContent=folderName(path);
      parent.className="scope-parent";
      parent.textContent=parentPath(path);
      label.append(input,name,parent);
      choices.append(label);
    }
    choices.onchange();
  }
  const readFolders=()=>Array.from(choices.querySelectorAll(":checked"),input=>input.value);
  choices.onchange=()=>{
    const count=readFolders().length;
    by("projectScopeCount").textContent=count+" read folder"+(count===1 ? "" : "s")+" selected";
    by("startMultiChat").disabled=!primary.value || !count;
  };
  primary.onchange=()=>showReadFolders(readFolders());
  function parentPath(path) {
    const base=path.replace(/[\\/]+$/,"");
    const end=Math.max(base.lastIndexOf("/"),base.lastIndexOf("\\"));
    if (end<0) return "";
    return end===2 && /^[A-Za-z]:/.test(base) ? base.slice(0,3) : base.slice(0,end) || base[0];
  }
  function setFolderChoices(available,selected,reads) {
    primary.replaceChildren(...available.map(path=>{
      const name=folderName(path);
      const duplicate=available.some(other=>other!==path && folderName(other)===name);
      return new Option(duplicate ? name+" · "+parentPath(path) : name,path);
    }));
    primary.value=selected;
    showReadFolders(reads);
  }
  by("projectMultiChat").onclick = () => {
    if (!project) return;
    const available=project.folders.filter(path=>!missing.has(path));
    setFolderChoices(available,available.includes(workspace) ? workspace : available[0],[]);
    multiDialog.returnValue = "";
    multiDialog.showModal();
  };
  multiDialog.addEventListener("close",() => {
    if (multiDialog.returnValue !== "start") return;
    startProjectDraft({id:project.id,folder:primary.value,readFolders:readFolders()},openChat);
  });
  api.onMessage(message => {
    if (message.type === "clear" || message.type === "workflowState") {
      const roots = message.state?.projectRoots;
      by("projectChatScope").hidden = !roots?.length;
      by("projectChatScope").textContent = roots?.length ? "This chat can also read " + roots.join(", ") : "";
    }
    if (message.type === "desktopSetup") setSetup(message);
    if (message.type === "sidebarHistoryChanged" && project) void refreshHistory();
    if (message.type === "ready" || message.type === "clear" || message.type === "resumed") {
      sessionId = message.sessionId;
      void refreshHistory();
    }
    if (message.type === "running" || message.type === "finished" || (message.type === "error" && !message.background)) {
      running = message.type === "running";
      for (const button of by("sideProjectsPane").querySelectorAll("button:not([data-chat],[data-new-project-chat])")) button.disabled = running;
      updateNewChatControls();
    }
  });
  window.addEventListener("focus",() => void refreshHistory());
  return function setVisible(next) {
    if (visible === next) return;
    visible = next;
    void refreshHistory();
  };
}
