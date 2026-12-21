const {contextBridge, ipcRenderer} = require("electron");
contextBridge.exposeInMainWorld("fileReview", {
  observeTheme(callback) {
    ipcRenderer.on("codefactory:theme-changed",(_event,theme) => callback(theme));
    callback(ipcRenderer.sendSync("codefactory:current-theme"));
  },
  decide(approved) {
    ipcRenderer.send("codefactory:review-decision", approved === true);
  },
  reviewLater() {
    ipcRenderer.send("codefactory:review-later");
  },
  requestChanges(note,comments) {
    ipcRenderer.send("codefactory:review-decision", {revision:note,comments});
  },
  receive(callback) {
    ipcRenderer.once("codefactory:proposal", (_event, proposal) => callback(proposal));
  },
  onCloseRequest(callback) {
    ipcRenderer.on("codefactory:review-close", () => callback());
  }
});
