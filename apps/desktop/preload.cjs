const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("codefactory", {
  initialTheme: process.argv.includes("--codefactory-theme=light") ? "light" : "dark",
  currentVersion: process.argv.find(arg => arg.startsWith("--codefactory-version="))?.split("=")[1],
  platform: ({win32:"Windows",linux:"Linux",darwin:"macOS"}[process.platform] || process.platform) + " " + process.arch,
  secondary: process.argv.includes("--codefactory-secondary"),
  copyText: text => ipcRenderer.invoke("codefactory:copy-text", text),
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
  attention: request => ipcRenderer.invoke("codefactory:attention",request),
  searchProject: (id,query) => ipcRenderer.invoke("codefactory:search-project",id,query),
  organizeConversation: request => ipcRenderer.invoke("codefactory:organize-conversation", request),
  addFileSelection: request => ipcRenderer.invoke("codefactory:add-file-selection", request),
  pasteImages: request => ipcRenderer.invoke("codefactory:paste-images", request),
  dropFiles: (files, key) => ipcRenderer.invoke("codefactory:drop-files", key, files.map(file=>webUtils.getPathForFile(file))),
  browser: request => ipcRenderer.send("codefactory:browser", request),
  postMessage: (value) => ipcRenderer.send("codefactory:request", value),
  onMessage: (fn) => {
    ipcRenderer.on("codefactory:response", (_event, value) => fn(value));
  },
});
