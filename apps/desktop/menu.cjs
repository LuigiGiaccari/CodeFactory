const { app, dialog, Menu } = require("electron");

function installApplicationMenu(isConversationWindow) {
  function command(id, label, accelerator) {
    return { id, label, accelerator, click(_item, win) {
      if (isConversationWindow(win)) win.webContents.send("codefactory:response", { type: "desktopMenu", id });
    } };
  }

  const menu = Menu.buildFromTemplate([
    { label: "&File", submenu: [
      command("newProject", "New Project…", "CmdOrCtrl+Shift+N"),
      command("new", "New Conversation", "CmdOrCtrl+N"),
      command("chooseWorkspace", "Open Folder…", "CmdOrCtrl+O"),
      { type: "separator" },
      command("settingsToggle", "Settings…", "CmdOrCtrl+,"),
      { type: "separator" },
      { role: "close" },
    ] },
    { label: "&Edit", submenu: [
      { role: "undo" }, { role: "redo" }, { type: "separator" },
      { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
    ] },
    { label: "&View", submenu: [
      command("openCommandPalette", "Find an Action…", "CmdOrCtrl+Shift+P"),
      command("sideToggle", "Toggle Sidebar", "CmdOrCtrl+B"),
      { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
      { type: "separator" }, { role: "togglefullscreen" },
    ] },
    { label: "&Help", submenu: [
      command("report", "Report a Conversation Problem…"),
      command("desktop-update", "Check for Updates"),
      { id: "about", label: "About CodeFactory", click(_item, win) {
        if (isConversationWindow(win)) void dialog.showMessageBox(win, {
          type: "info", title: "About CodeFactory", message: "CodeFactory", detail: "Version " + app.getVersion(),
        });
      } },
    ] },
  ]);
  Menu.setApplicationMenu(menu);
}

module.exports = { installApplicationMenu };
