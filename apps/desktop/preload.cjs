const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("codefactory", {
  observeTheme(callback) {
    ipcRenderer.on("codefactory:theme-changed",(_event,theme) => callback(theme));
    callback(ipcRenderer.sendSync("codefactory:current-theme"));
  },
  currentVersion: process.argv.find(arg => arg.startsWith("--codefactory-version="))?.split("=")[1],
  platform: ({win32:"Windows",linux:"Linux",darwin:"macOS"}[process.platform] || process.platform) + " " + process.arch,
  secondary: process.argv.includes("--codefactory-secondary"),
  copyText: text => ipcRenderer.invoke("codefactory:copy-text", text),
  installation: () => ipcRenderer.invoke("codefactory:installation"),
  openTerminal: workspaceKey => ipcRenderer.invoke("codefactory:open-terminal", workspaceKey),
  settingsFile: (kind,openFile) => ipcRenderer.invoke("codefactory:settings-file",kind,openFile),
  pickJobFolder: () => ipcRenderer.invoke("codefactory:pick-job-folder"),
  deliveryEvidence: () => ipcRenderer.invoke("codefactory:delivery-evidence"),
  setTheme: (theme) => ipcRenderer.invoke("codefactory:theme", theme),
  updateState: () => ipcRenderer.invoke("codefactory:update-state"),
  checkForUpdates: () => ipcRenderer.invoke("codefactory:update", "check"),
  installUpdate: () => ipcRenderer.invoke("codefactory:update", "install"),
  onUpdateState: fn => ipcRenderer.on("codefactory:update-state", (_event, state) => fn(state)),
  files: request => ipcRenderer.invoke("codefactory:files", request),
  searchConversations: request => ipcRenderer.invoke("codefactory:search-conversations", request),
  projectSessions: id => ipcRenderer.invoke("codefactory:project-sessions", id),
  sidebarConversations: () => ipcRenderer.invoke("codefactory:sidebar-conversations"),
  workspaceSchedules: request => ipcRenderer.invoke("codefactory:workspace-schedules",request),
  workspaceJobs: request => ipcRenderer.invoke("codefactory:workspace-jobs",request),
  focusSidebarConversation: windowId => ipcRenderer.invoke("codefactory:focus-sidebar-conversation", windowId),
  prWatches: request => ipcRenderer.invoke("codefactory:pr-watches",request),
  searchProject: (id,query,scope,continuation) => ipcRenderer.invoke("codefactory:search-project",id,query,scope,continuation),
  organizeConversation: request => ipcRenderer.invoke("codefactory:organize-conversation", request),
  renameProject: (id,name) => ipcRenderer.invoke("codefactory:rename-project",id,name),
  addFileSelection: request => ipcRenderer.invoke("codefactory:add-file-selection", request),
  queueFiles: request => ipcRenderer.invoke("codefactory:queue-files", request),
  addJobSelection: request => ipcRenderer.invoke("codefactory:add-job-selection", request),
  pasteImages: request => ipcRenderer.invoke("codefactory:paste-images", request),
  dropFiles: (files, key) => ipcRenderer.invoke("codefactory:drop-files", key, files.map(file=>webUtils.getPathForFile(file))),
  browser: request => ipcRenderer.send("codefactory:browser", request),
  chooseConversationBrowser: url => ipcRenderer.invoke("codefactory:conversation-link", url),
  annotatePreview: request => ipcRenderer.invoke("codefactory:annotate-preview", request),
  postMessage: (value) => ipcRenderer.send("codefactory:request", value),
  onMessage: (fn) => {
    ipcRenderer.on("codefactory:response", (_event, value) => fn(value));
  },
});
