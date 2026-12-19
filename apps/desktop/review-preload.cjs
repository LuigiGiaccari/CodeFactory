const {contextBridge, ipcRenderer} = require("electron");
contextBridge.exposeInMainWorld("fileReview", {
  initialTheme: process.argv.includes("--codefactory-theme=light") ? "light" : "dark",
  decideCommand(approved) {
    ipcRenderer.send("codefactory:command-decision", approved === true);
  },
  receive(callback) {
    ipcRenderer.once("codefactory:review-file", (_event, file) => callback(file));
  }
});
