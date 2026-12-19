const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("codefactory", {
  initialTheme: process.argv.includes("--codefactory-theme=light") ? "light" : "dark",
  secondary: process.argv.includes("--codefactory-secondary"),
  setTheme: (theme) => ipcRenderer.invoke("codefactory:theme", theme),
  postMessage: (value) => ipcRenderer.send("codefactory:request", value),
  onMessage: (fn) => {
    ipcRenderer.on("codefactory:response", (_event, value) => fn(value));
  },
});
