const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("codefactory", {
  postMessage: (value) => ipcRenderer.send("codefactory:request", value),
  onMessage: (fn) => {
    ipcRenderer.on("codefactory:response", (_event, value) => fn(value));
  },
});
