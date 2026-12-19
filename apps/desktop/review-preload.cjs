const {contextBridge, ipcRenderer} = require("electron");
contextBridge.exposeInMainWorld("fileReview", {
  receive(callback) {
    ipcRenderer.once("codefactory:review-file", (_event, file) => callback(file));
  }
});
