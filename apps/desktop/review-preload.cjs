const {contextBridge, ipcRenderer} = require("electron");
contextBridge.exposeInMainWorld("fileReview", {
  decide(approved) {
    ipcRenderer.send("codefactory:review-decision", approved === true);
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
