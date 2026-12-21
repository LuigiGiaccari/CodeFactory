const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crashReview", {
  load: () => ipcRenderer.invoke("crash-review", "load"),
  preview: description => ipcRenderer.invoke("crash-review", "preview", description),
  publish: previewId => ipcRenderer.invoke("crash-review", "publish", previewId),
  keep: description => ipcRenderer.invoke("crash-review", "keep", description),
  close: () => ipcRenderer.invoke("crash-review", "close"),
});
