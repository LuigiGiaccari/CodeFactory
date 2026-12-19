const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomBytes } = require("node:crypto");

exports.activate = (context) => {
  let panel, host, workspace;
  const previews = new Map();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider("codefactory-proposal", {
    provideTextDocumentContent: uri => previews.get(uri.toString()) || "",
  }));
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
    let panelHost;
    currentPanel.onDidDispose(() => {
      panelHost?.cancel();
      if (panel === currentPanel) { host = undefined; panel = undefined; }
    });
    const load = (name) => import(pathToFileURL(path.join(context.extensionPath, name)).href);
    const [{ createChatHost }, { createEngine }] = await Promise.all([
      load("host.mjs"),
      load("engine/index.js"),
    ]);
    if (panel !== currentPanel) return;
    workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    panelHost = createChatHost({
      createEngine,
      post: (msg) => currentPanel.webview.postMessage(msg),
      getProfile: () => context.globalState.get("codefactory.profile"),
      getTree: root => context.workspaceState.get("codefactory.tree."+root),
      openWorkspaces: () => (vscode.workspace.workspaceFolders || []).map(folder=>folder.uri.fsPath),
      setTree: (root,id) => context.workspaceState.update("codefactory.tree."+root,id || undefined),
      chooseTranscript: async () => (await vscode.window.showOpenDialog({canSelectMany:false,canSelectFolders:false,
        openLabel:"Import conversation",filters:{Conversation:["json","jsonl","md","markdown"]}}))?.[0]?.fsPath,
      confirmAction: async (message,detail) => (await vscode.window.showWarningMessage(message,{modal:true,detail},"Confirm"))==="Confirm",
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
      approveCommand: async ({ command, args, workspace: directory }, signal) => {
        const canRun = () => vscode.workspace.isTrusted && panel === currentPanel && !signal?.aborted
          && vscode.workspace.workspaceFolders?.some(folder => folder.uri.fsPath === workspace);
        if (!canRun()) return false;
        const selection = await vscode.window.showWarningMessage(
          "Run this command?",
          { modal: true, detail: "Workspace: " + JSON.stringify(directory) +
            "\nExecutable: " + JSON.stringify(command) + "\nArguments: " + JSON.stringify(args) },
          { title: "Cancel", isCloseAffordance: true },
          { title: "Run command" },
        );
        return canRun() && selection?.title === "Run command";
      },
      approve: async ({ path: filename, content, exists, diff, workspace: root }) => {
        const proposal = "/"+randomBytes(12).toString("hex")+"/"+path.basename(filename);
        const uri = vscode.Uri.from({scheme:"codefactory-proposal",path:proposal});
        const patch = uri.with({path:proposal+".diff"});
        const file = path.resolve(root, filename);
        const hasUnsavedChanges = () => vscode.workspace.textDocuments.some(doc =>
          doc.isDirty && doc.uri.scheme==="file" && path.relative(file,doc.uri.fsPath)==="");
        const checkBuffer = () => {
          if (hasUnsavedChanges()) throw Error("Save or discard the open editor changes before approving this edit.");
        };
        checkBuffer();
        previews.set(uri.toString(), content);
        if (diff) previews.set(patch.toString(),diff);
        try {
          let showDiff = Boolean(diff);
          while (panel === currentPanel) {
            const document = await vscode.workspace.openTextDocument(showDiff ? patch : uri);
            await vscode.window.showTextDocument(document, {
              viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true,
            });
            const toggle = showDiff ? "View full proposal" : "View changes";
            const answer = await vscode.window.showWarningMessage(
              (diff ? "Edit " : exists ? "Replace " : "Create ") + filename + "?",
              {modal:true,detail:showDiff ? diff : "The proposed contents are open in the preview editor."},
              "Apply", ...(diff ? [toggle] : []));
            if (diff && answer === toggle) { showDiff = !showDiff; continue; }
            if (answer !== "Apply" || panel !== currentPanel) return false;
            checkBuffer();
            return true;
          }
          return false;
        } finally {
          previews.delete(uri.toString());
          previews.delete(patch.toString());
        }
      },
    });
    host = panelHost;
    currentPanel.webview.onDidReceiveMessage((msg) => void panelHost.handle(msg));
    const [template, css, script] = await Promise.all(
      ["chat.html", "chat.css", "chat.js"].map((name) =>
        fs.readFile(path.join(context.extensionPath, "media", name), "utf8"),
      ),
    );
    const nonce = randomBytes(18).toString("base64");
    if (panel !== currentPanel) return;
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
