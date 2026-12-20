function createProjectsPane(by, api, showProjects, openChat) {
  const projectList = by("projectList"), folders = by("projectFolders"), chats = by("projectChats");
  const dialog = by("newProjectDialog"), name = by("newProjectName");
  const status = by("projectChatStatus");
  const multiDialog = by("multiFolderDialog");
  let project, workspace, sessionId, historyRequest = 0, visible = false, running = false;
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
    if (!running && project) api.postMessage({type:"openProject",id:project.id,...fields});
  }
  function updateNewChatControls() {
    const unavailable = running || !workspace || missing.has(workspace);
    by("projectNewChat").disabled = unavailable;
    by("projectMultiChat").disabled = unavailable || !project?.folders.some(path => path !== workspace && !missing.has(path));
  }
  function renderFolders() {
    const focused = folders.contains(document.activeElement) && document.activeElement.dataset.key;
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
        const icon = document.createElement("span");
        icon.className = "side-nav-icon icon-files";
        icon.setAttribute("aria-hidden","true");
        button.prepend(icon);
      }
      if (path === focused) button.focus({preventScroll:true});
    }
    updateNewChatControls();
  }
  async function refreshHistory() {
    const ticket = ++historyRequest;
    if (!project || !visible) return;
    try {
      const result = await api.projectSessions(project.id);
      if (ticket !== historyRequest) return;
      const {sessions} = result;
      if (result.missing.length !== missing.size || result.missing.some(path=>!missing.has(path))) {
        missing = new Set(result.missing);
        renderFolders();
      }
      const focused = chats.contains(document.activeElement) && document.activeElement.dataset.chat;
      chats.replaceChildren();
      for (const chat of sessions) {
        const title = chat.title || "Untitled conversation";
        const button = row(chats,title,() => {
          openProject({folder:chat.folder,sessionId:chat.sessionId,treeId:chat.treeId});
          openChat();
        },chat.sessionId === sessionId && chat.folder === workspace);
        button.dataset.chat = chat.sessionId;
        const folder = document.createElement("small");
        folder.textContent = folderLabel(chat.folder);
        button.title = title + "\n" + chat.folder;
        button.append(folder);
        if (button.dataset.chat === focused) button.focus({preventScroll:true});
      }
      status.textContent = sessions.length ? "" : missing.size ? "Reconnect an unavailable folder to see its conversations." : "No conversations in this project yet.";
    } catch (error) {
      if (ticket === historyRequest) status.textContent = error.message || "Could not load project conversations.";
    }
  }
  function setSetup(message) {
    const items = message.projects || [];
    const previousId = project?.id;
    project = items.find(item => item.id === message.projectId);
    workspace = message.workspace;
    const focus = [...projectList.querySelectorAll("button")]
      .find(button => button === document.activeElement)?.dataset.key;
    projectList.replaceChildren();
    for (const item of items) {
      const button = row(projectList,item.name,() => api.postMessage({type:"openProject",id:item.id}),item.id === project?.id);
      button.dataset.key = item.id;
      button.title = item.name;
      if (focus === item.id) button.focus({preventScroll:true});
    }
    by("projectEmpty").hidden = items.length > 0;
    by("projectContents").hidden = !project;
    by("projectMultiChat").hidden = !(project?.folders.length > 1);
    if (previousId !== project?.id) missing.clear();
    renderFolders();
    if (previousId !== project?.id) {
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
  dialog.addEventListener("close",() => by("newProject").focus());
  by("projectAddFolder").onclick = () => api.postMessage({type:"addProjectFolder",id:project.id});
  by("projectNewChat").onclick = () => {
    openProject({folder:workspace,newChat:true});
    openChat();
  };

  by("projectMultiChat").onclick = () => {
    if (running || !project) return;
    const choices = by("projectReadFolders");
    for (const label of choices.querySelectorAll("label")) label.remove();
    by("projectPrimary").textContent = "Edits and commands use " + workspace;
    for (const path of project.folders.filter(path => path !== workspace && !missing.has(path))) {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox";
      input.value = path;
      label.append(input,document.createTextNode(path));
      choices.append(label);
    }
    by("startMultiChat").disabled = true;
    choices.onchange = () => { by("startMultiChat").disabled = !choices.querySelector(":checked"); };
    multiDialog.returnValue = "";
    multiDialog.showModal();
  };
  multiDialog.addEventListener("close",() => {
    if (multiDialog.returnValue !== "start" || running) return;
    const readFolders = Array.from(by("projectReadFolders").querySelectorAll(":checked"),input => input.value);
    openProject({folder:workspace,newChat:true,readFolders});
    openChat();
  });
  api.onMessage(message => {
    if (message.type === "clear" || message.type === "workflowState") {
      const roots = message.state?.projectRoots;
      by("projectChatScope").hidden = !roots?.length;
      by("projectChatScope").textContent = roots?.length ? "This chat can also read " + roots.join(", ") : "";
    }
    if (message.type === "desktopSetup") setSetup(message);
    if (message.type === "projectHistoryChanged" && message.id === project?.id) void refreshHistory();
    if (message.type === "ready" || message.type === "clear" || message.type === "resumed") {
      sessionId = message.sessionId;
      void refreshHistory();
    }
    if (message.type === "running" || message.type === "finished" || (message.type === "error" && !message.background)) {
      running = message.type === "running";
      for (const button of by("sideProjectsPane").querySelectorAll("button")) button.disabled = running;
      updateNewChatControls();
    }
  });
  window.addEventListener("focus",refreshHistory);
  return function setVisible(next) {
    if (visible === next) return;
    visible = next;
    void refreshHistory();
  };
}
