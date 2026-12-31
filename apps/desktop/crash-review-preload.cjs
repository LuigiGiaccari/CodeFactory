const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crashReview", {
  observeTheme(callback) {
    ipcRenderer.on("codefactory:theme-changed",(_event,theme) => callback(theme));
    callback(ipcRenderer.sendSync("codefactory:current-theme"));
  },
  load: () => ipcRenderer.invoke("crash-review", "load"),
  preview: description => ipcRenderer.invoke("crash-review", "preview", description),
  publish: previewId => ipcRenderer.invoke("crash-review", "publish", previewId),
  keep: description => ipcRenderer.invoke("crash-review", "keep", description),
  defer: description => ipcRenderer.invoke("crash-review", "defer", description),
  close: () => ipcRenderer.invoke("crash-review", "close"),
});
