const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomBytes } = require("node:crypto");

exports.activate = (context) => {
  let panel, host, workspace;
  async function pickProfile() {
    const [uri] =
      (await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        openLabel: "Use profile",
        filters: { Configuration: ["json"] },
      })) || [];
    if (!uri) return false;
    await context.globalState.update("codefactory.profile", uri.fsPath);
    return true;
  }
  async function open() {
    if (panel) {
      panel.reveal();
      return;
    }
    const assets = vscode.Uri.joinPath(context.extensionUri, "media");
    panel = vscode.window.createWebviewPanel(
      "codefactory.chat",
      "CodeFactory",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [assets] },
    );
    const currentPanel = panel;
    const load = (name) => import(pathToFileURL(path.join(context.extensionPath, name)).href);
    const [{ createChatHost }, { createEngine }] = await Promise.all([
      load("host.mjs"),
      load("engine/index.js"),
    ]);
    workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    host = createChatHost({
      createEngine,
      post: (msg) => currentPanel.webview.postMessage(msg),
      getProfile: () => context.globalState.get("codefactory.profile"),
      chooseProfile: pickProfile,
      getWorkspace: () => workspace,
      chooseWorkspace: async () => {
        const folders = vscode.workspace.workspaceFolders || [];
        if (!folders.length) {
          await vscode.window.showInformationMessage(
            "Open a workspace folder to use it in a conversation.",
          );
          return false;
        }
        const item = await vscode.window.showQuickPick(
          folders.map((f) => ({ label: f.name, folder: f })),
          { title: "Select workspace" },
        );
        if (item) workspace = item.folder.uri.fsPath;
        return !!item;
      },
      chooseAttachment: async () =>
        (
          await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            openLabel: "Attach text file",
          })
        )?.[0]?.fsPath,
      showReport: async (filename) =>
        vscode.window.showTextDocument(await vscode.workspace.openTextDocument(filename)),
      openIssue: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
      approve: async ({ path: filename, content, exists }) => {
        const document = await vscode.workspace.openTextDocument({
          content: String(content),
          language: "plaintext",
        });
        await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true });
        return (
          (await vscode.window.showWarningMessage(
            (exists ? "Replace " : "Create ") + filename + "?",
            { modal: true, detail: "The proposed contents are open in the preview editor." },
            "Apply",
          )) === "Apply"
        );
      },
    });
    currentPanel.webview.onDidReceiveMessage((msg) => void host?.handle(msg));
    currentPanel.onDidDispose(() => {
      host?.cancel();
      host = undefined;
      panel = undefined;
    });
    const [template, css, script] = await Promise.all(
      ["chat.html", "chat.css", "chat.js"].map((name) =>
        fs.readFile(path.join(context.extensionPath, "media", name), "utf8"),
      ),
    );
    const nonce = randomBytes(18).toString("base64");
    currentPanel.webview.html = template
      .replaceAll("{{source}}", "'nonce-" + nonce + "'")
      .replace(
        '<link rel="stylesheet" href="{{css}}">',
        () => '<style nonce="' + nonce + '">' + css + "</style>",
      )
      .replace(
        '<script src="{{js}}"></script>',
        () => '<script nonce="' + nonce + '">' + script + "</script>",
      );
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("codefactory.open", open),
    vscode.commands.registerCommand("codefactory.chooseProfile", async () => {
      if (panel) await host?.handle({ type: "setup" });
      else if (await pickProfile()) await open();
    }),
    { dispose: () => panel?.dispose() },
  );
};
