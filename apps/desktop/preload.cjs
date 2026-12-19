const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("codefactory", {
  initialTheme: process.argv.includes("--codefactory-theme=light") ? "light" : "dark",
  secondary: process.argv.includes("--codefactory-secondary"),
  setTheme: (theme) => ipcRenderer.invoke("codefactory:theme", theme),
  files: request => ipcRenderer.invoke("codefactory:files", request),
  browser: request => ipcRenderer.send("codefactory:browser", request),
  postMessage: (value) => ipcRenderer.send("codefactory:request", value),
  onMessage: (fn) => {
    ipcRenderer.on("codefactory:response", (_event, value) => fn(value));
  },
});
