const { Menu } = require("electron");

function installApplicationMenu(conversationContents, reportBlankWindow) {
  function command(id, label, accelerator) {
    return { id, label, accelerator, click(_item, win) {
      conversationContents(win)?.send("codefactory:response", { type: "desktopMenu", id });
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
      command("workspaceJump", "Jump to Project or Chat…", "CmdOrCtrl+K"),
      command("openCommandPalette", "Find an Action…", "CmdOrCtrl+Shift+P"),
      command("sideToggle", "Toggle Sidebar", "CmdOrCtrl+B"),
      { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
      { type: "separator" }, { role: "togglefullscreen" },
    ] },
    { label: "&Help", submenu: [
      command("report", "Report a Conversation Problem…"),
      { id:"reportBlankWindow", label:"Report a Blank Chat Window…", click(_item, win) {
        if (conversationContents(win)) reportBlankWindow(win);
      } },
      command("desktop-update", "Check for Updates"),
      command("about", "About CodeFactory"),
    ] },
  ]);
  Menu.setApplicationMenu(menu);
}

module.exports = { installApplicationMenu };
