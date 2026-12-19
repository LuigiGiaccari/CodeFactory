const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

exports.updateExtension = async function updateExtension(vscode, currentVersion, {checkUpdate, downloadUpdate}) {
  let directory;
  try {
    const release = await checkUpdate("vscode", currentVersion);
    const result = {available: release.available, version: release.version, installed: false};
    if (!release.available) {
      void vscode.window.showInformationMessage("CodeFactory " + currentVersion + " is up to date.");
      return result;
    }
    const choice = await vscode.window.showInformationMessage(
      "Install CodeFactory " + release.version + " from GitHub Releases?", {modal: true}, "Install");
    if (choice !== "Install") return result;
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "codefactory-vsix-"));
    const file = await downloadUpdate(release, directory);
    await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
    void vscode.window.showInformationMessage("CodeFactory " + release.version + " installed. Reload the window to use it.", "Reload Window")
      .then(action => { if (action === "Reload Window") return vscode.commands.executeCommand("workbench.action.reloadWindow"); });
    return {...result, installed: true};
  } catch (error) {
    const message = "CodeFactory update failed. Contact your administrator if it persists. " + error.message;
    void vscode.window.showErrorMessage(message);
    return {installed: false, error: message};
  } finally {
    if (directory) await fs.rm(directory, {recursive: true, force: true});
  }
};
