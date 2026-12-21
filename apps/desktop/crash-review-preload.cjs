const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crashReview", {
  theme: process.argv.includes("--codefactory-theme=light") ? "light" : "dark",
  load: () => ipcRenderer.invoke("crash-review", "load"),
  preview: description => ipcRenderer.invoke("crash-review", "preview", description),
  publish: previewId => ipcRenderer.invoke("crash-review", "publish", previewId),
  keep: description => ipcRenderer.invoke("crash-review", "keep", description),
  close: () => ipcRenderer.invoke("crash-review", "close"),
});
