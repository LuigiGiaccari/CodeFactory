const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomBytes } = require("node:crypto");
const {createEditorContext}=require("./language.cjs");
const {updateExtension}=require("./update.cjs");
const {revealPanel}=require("./panel-activation.cjs");
const {openConversationLink}=require("./conversation-browser.cjs");

exports.activate = (context) => {
  const panels = new Map();
  const panelTitles = new WeakMap();
  const starting = new Map();
  let sourceEditor=vscode.window.activeTextEditor;
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor=>{
    if (editor && editor.document.uri.scheme==="file") sourceEditor=editor;
  }));
  const load = (name) => import(pathToFileURL(path.join(context.extensionPath, name)).href);
  const language=Promise.all([load("engine/workspace.js"),load("engine/attachments.js")]).then(
    ([{targetFile},{selection}])=>createEditorContext(vscode,targetFile,()=>sourceEditor,selection));
  let current, tabNumber = 0;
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
  async function open(newTab=false, initialWorkspace) {
    if (!newTab && current) {
      const target=current;
      await revealPanel(target);
      return starting.get(target) || panels.get(target);
    }
    const assets = vscode.Uri.joinPath(context.extensionUri, "media");
    const number = ++tabNumber;
    const untitled = number === 1 ? "CodeFactory" : "CodeFactory · Conversation " + number;
    const currentPanel = vscode.window.createWebviewPanel(
      "codefactory.chat",
      untitled,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [assets] },
    );
    currentPanel.iconPath = {
      light: vscode.Uri.joinPath(assets, "factory-c-light.svg"),
      dark: vscode.Uri.joinPath(assets, "factory-c.svg"),
    };
    current=currentPanel;
    panels.set(currentPanel,null);
    currentPanel.onDidChangeViewState(({webviewPanel})=>{if(webviewPanel.active) current=currentPanel;});
    const initialized=initialize(currentPanel,assets,initialWorkspace,newTab,untitled);
    starting.set(currentPanel,initialized);
    try {return await initialized;} finally {starting.delete(currentPanel);}
  }
  async function selectionKey(host) {
    if (!host) throw Error("The conversation was closed before the selection was attached.");
    if (host.isRunning()) throw Error("Wait for the current response to finish before attaching a selection.");
    if (!host.activeWorkspace()) await host.handle({type:"ready"});
    const key=host.selectionTarget();
    if (!key) throw Error("The conversation changed. Select the text again.");
    return key;
  }
  async function initialize(currentPanel,assets,initialWorkspace,newTab,untitled) {
    let panelHost, publishedWorkspaceKey;
    currentPanel.onDidDispose(() => {
      panelHost?.cancel();
      panels.delete(currentPanel);
      if (current===currentPanel) current=Array.from(panels.keys()).at(-1);
    });
    const [{ createChatHost }, { createEngine }] = await Promise.all([
      load("host.mjs"),
      load("engine/index.js"),
    ]);
    if (!panels.has(currentPanel)) return;
    let workspace = initialWorkspace || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const canAct = (_proposal, signal) => vscode.workspace.isTrusted && panels.has(currentPanel) && !signal?.aborted &&
      vscode.workspace.workspaceFolders?.some(folder => folder.uri.fsPath === workspace) === true;
    const canEdit = (change, signal) => {
      if (!canAct(change, signal)) return false;
      const files = (change.paths || [change.path]).map(name=>path.resolve(change.workspace,name));
      if (vscode.workspace.textDocuments.some(doc =>
        doc.isDirty && doc.uri.scheme === "file" && files.some(file=>path.relative(file,doc.uri.fsPath) === "")))
        throw Error("Save or discard the open editor changes before approving this edit.");
      return true;
    };
    const trees=new Map();
    async function saveMarkdown(text,title,filename) {
      const uri = await vscode.window.showSaveDialog({
        defaultUri:vscode.Uri.file(path.join(workspace || "",filename)),title,filters:{Markdown:["md"]},
      });
      if (!uri) return;
      await vscode.workspace.fs.writeFile(uri,Buffer.from(text,"utf8"));
      return path.basename(uri.fsPath);
    }
    panelHost = createChatHost({
      createEngine,
      promptDrafts:newTab ? undefined : context.workspaceState.get("codefactory.promptDrafts"),
      savePromptDrafts:newTab ? undefined : drafts => context.workspaceState.update("codefactory.promptDrafts",drafts),
      getSetupPermissions:newTab ? undefined : key => context.workspaceState.get("codefactory.setupPermissions."+key),
      setSetupPermissions:newTab ? undefined : (key,value) => context.workspaceState.update("codefactory.setupPermissions."+key,value),
      editorContext:await language,
      workspaceMentions:await load("engine/workspace-mentions.js"),
      chooseImage:async()=> (await vscode.window.showOpenDialog({canSelectMany:false,canSelectFolders:false,
        openLabel:"Attach image",filters:{Images:["png","jpg","jpeg","webp"]}}))?.[0]?.fsPath,
      post: msg => {
        if (msg.type === "location") publishedWorkspaceKey = msg.workspaceKey;
        if (panels.has(currentPanel) && (msg.type === "ready" || msg.type === "conversationList")) {
          const row = msg.sessions.find(item => item.sessionId === msg.sessionId);
          const title = row?.title;
          currentPanel.title = title ? "CodeFactory · " + title : untitled;
          panelTitles.set(currentPanel,{sessionId:msg.sessionId,title:row && !row.firstDraft && !row.promptDraft && title});
        }
        return currentPanel.webview.postMessage(msg);
      },
      listOpenConversations: () => ({scope:"CodeFactory in this VS Code window",titles:Array.from(panels,([panel,host])=>{
        const row=panelTitles.get(panel);
        return (row?.sessionId===host?.activeSession({includeRunning:true}) && row?.title) || "New conversation";
      })}),
      getProfile: () => context.globalState.get("codefactory.profile"),
      canManageProfile: () => vscode.workspace.isTrusted && panels.has(currentPanel),
      getTree: root => {
        if (!trees.has(root)) trees.set(root,context.workspaceState.get("codefactory.tree."+root));
        return trees.get(root);
      },
      openWorkspaces: () => [...(vscode.workspace.workspaceFolders || []).map(folder=>folder.uri.fsPath),
        ...Array.from(panels.values(),value=>value?.activeWorkspace()).filter(Boolean)],
      setTree: (root,id) => {trees.set(root,id); return context.workspaceState.update("codefactory.tree."+root,id || undefined);},
      checkRestore: (root,files) => {
        if (!vscode.workspace.isTrusted || !panels.has(currentPanel)) throw Error("Open a trusted workspace to restore files.");
        if (files.some(file=>vscode.workspace.textDocuments.some(doc=>doc.isDirty && doc.uri.scheme==="file" &&
            path.relative(path.resolve(root,file.path),doc.uri.fsPath)===""))) throw Error("Save or discard unsaved editor changes before restoring these files.");
      },
      copyUsageSummary: text => vscode.env.clipboard.writeText(text),
      copyPrompt: text => vscode.env.clipboard.writeText(text),
      saveUsageSummary: text => saveMarkdown(text,"Export conversation summary","conversation-usage.md"),
      saveTranscript: text => saveMarkdown(text,"Export conversation as Markdown","Conversation.md"),
      deleteConversationDraft: async draftKey => {
        for (const [panel,host] of panels) {
          if (!host || host === panelHost) continue;
          host.discardAttachmentDraft(draftKey);
          await panel.webview.postMessage({type:"deletedChatDraft",draftKey});
        }
      },
      conversationListChanged: root => {
        for (const host of panels.values()) {
          if (host && host!==panelHost && host.activeWorkspace() && path.relative(root,host.activeWorkspace())==="")
            void host.handle({type:"reloadConversationList"});
        }
      },
      checkDeleteConversation: ({workspace:root,sessionId}) => {
        if (Array.from(panels.values()).some(host=>host && host!==panelHost && host.activeSession()===sessionId &&
            host.activeWorkspace() && path.relative(root,host.activeWorkspace())===""))
          throw Error("Close the other panel displaying this conversation before deleting it.");
      },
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
      openMemoryFile: async filename => vscode.window.showTextDocument(await vscode.workspace.openTextDocument(filename)),
      showReport: async (filename) =>
        vscode.window.showTextDocument(await vscode.workspace.openTextDocument(filename)),
      issueAttachmentAction: vscode.env.remoteName ? "Save to computer…" : "Show in folder",
      showIssueAttachment: async filename => {
        if (!vscode.env.remoteName) return vscode.commands.executeCommand("revealFileInOS",vscode.Uri.file(filename));
        const document=await vscode.workspace.openTextDocument(filename);
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand("workbench.action.files.saveLocalFile");
      },
      openIssue: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
      openGitReviewLine:async (root,name,line,expected)=>{
        const uri=vscode.Uri.joinPath(vscode.Uri.file(root),...name.split("/"));
        const document=await vscode.workspace.openTextDocument(uri);
        const range=document.lineAt(line-1).range;
        if (document.getText(range)!==expected) throw Error("The current editor line differs from the reviewed line.");
        await vscode.window.showTextDocument(document,{viewColumn:vscode.ViewColumn.Beside,preserveFocus:true,selection:range});
      },
      copyIssueBody: text => vscode.env.clipboard.writeText(text),
      canAutoAct: canAct,
      canAutoEdit: canEdit,
      approveTool: async (title, proposal, signal) => {
        if (!canAct(proposal, signal)) return false;
        const answer = await vscode.window.showWarningMessage(title,
          {modal:true,detail:JSON.stringify(proposal, null, 2)},
          {title:"Decline",isCloseAffordance:true}, {title:"Allow once"});
        return canAct(proposal, signal) && answer?.title === "Allow once";
      },
      approveCommand: async (proposal, signal) => {
        const { command, args, workspace: directory } = proposal;
        if (!canAct(proposal,signal)) return false;
        const selection = await vscode.window.showWarningMessage(
          "Run this command?",
          { modal: true, detail: "Workspace: " + JSON.stringify(directory) +
            "\nExecutable: " + JSON.stringify(command) + "\nArguments: " + JSON.stringify(args) },
          { title: "Cancel", isCloseAffordance: true },
          { title: "Run command" },
        );
        return canAct(proposal,signal) && selection?.title === "Run command";
      },
      approve: async (change,signal) => {
        if (!canEdit(change,signal)) return false;
        const {path:filename, content, exists, diff} = change;
        const rename=change.kind==="rename";
        const proposal = "/"+randomBytes(12).toString("hex")+"/"+(rename ? "rename-preview.txt" : path.basename(filename));
        const uri = vscode.Uri.from({scheme:"codefactory-proposal",path:proposal});
        const patch = uri.with({path:proposal+".diff"});
        previews.set(uri.toString(), content);
        if (diff) previews.set(patch.toString(),diff);
        try {
          let showDiff = Boolean(diff);
          while (panels.has(currentPanel)) {
            const document = await vscode.workspace.openTextDocument(showDiff ? patch : uri);
            await vscode.window.showTextDocument(document, {
              viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true,
            });
            const toggle = showDiff ? "View full proposal" : "View changes";
            const answer = await vscode.window.showWarningMessage(
              rename ? "Rename to "+JSON.stringify(change.newName)+" in "+change.paths.length+" files?" : (diff ? "Edit " : exists ? "Replace " : "Create ") + filename + "?",
              {modal:true,detail:rename ? content : showDiff ? diff : "The proposed contents are open in the preview editor."},
              "Apply", ...(diff ? [toggle] : []));
            if (diff && answer === toggle) { showDiff = !showDiff; continue; }
            return answer === "Apply" && canEdit(change,signal);
          }
          return false;
        } finally {
          previews.delete(uri.toString());
          previews.delete(patch.toString());
        }
      },
    });
    panels.set(currentPanel,panelHost);
    async function openConversationFile(request) {
      const workspace = panelHost.activeWorkspace();
      const current = () => panels.has(currentPanel) && publishedWorkspaceKey === request.workspaceKey &&
        panelHost.activeWorkspace() === workspace;
      if (!current()) return;
      const {conversationFileLocation,checkConversationFile} = await load("engine/conversation-file.js");
      const target = conversationFileLocation(workspace,request);
      if (target.relative === undefined) {
        const answer = await vscode.window.showInformationMessage("Open this local file?",
          {modal:true,detail:target.file},"Open");
        if (answer !== "Open" || !current()) return;
      }
      await checkConversationFile(target);
      if (!current()) return;
      const selection = target.line && new vscode.Range(target.line-1,0,target.line-1,0);
      await vscode.commands.executeCommand("vscode.open",vscode.Uri.file(target.file),
        {viewColumn:vscode.ViewColumn.Beside,preview:true,selection});
    }
    currentPanel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type==="openConversationFile") return openConversationFile(msg)
        .catch(error=>vscode.window.showErrorMessage(error.message));
      if (msg?.type==="newConversationTab") return open(true,workspace);
      if (msg?.type==="openConversationLink") return openConversationLink(vscode,msg.url,msg.choose === true)
        .catch(error=>vscode.window.showErrorMessage(error.message));
      return panelHost.handle(msg);
    });
    const [template, css, script, actions, editorActions, transcript, transcriptCss, modelPicker, actPermissions, mcpSettings, routerSettings, insights, contextHelp, subagents, timeline] = await Promise.all(
      ["chat.html", "chat.css", "chat.js","actions.js","context.js","transcript.js","transcript.css","model-picker.js","act-permissions.js","mcp-settings.js","router-settings.js","insights.js","context-help.js","subagents.js","turn-timeline.js"].map((name) =>
        fs.readFile(path.join(context.extensionPath, "media", name), "utf8"),
      ),
    );
    const nonce = randomBytes(18).toString("base64");
    if (!panels.has(currentPanel)) return;
    currentPanel.webview.html = template
      .replaceAll("{{source}}", "'nonce-" + nonce + "'")
      .replace('<script src="{{timeline}}"></script>',()=>'<script nonce="'+nonce+'">'+timeline+'</script>')
      .replace('<script src="{{subagents}}"></script>',()=>'<script nonce="'+nonce+'">'+subagents+'</script>')
      .replace('<script src="{{contextHelp}}"></script>',()=>'<script nonce="'+nonce+'">'+contextHelp+'</script>')
      .replace('<script src="{{context}}"></script>',()=>'<script nonce="'+nonce+'">'+editorActions+'</script>')
      .replace('<script src="{{actions}}"></script>',()=>'<script nonce="'+nonce+'">'+actions+'</script>')
      .replace('<script src="{{transcript}}"></script>',()=>'<script nonce="'+nonce+'">'+transcript+'</script>')
      .replace('<script src="{{modelPicker}}"></script>',()=>'<script nonce="'+nonce+'">'+modelPicker+'</script>')
      .replace('<script src="{{actPermissions}}"></script>',()=>'<script nonce="'+nonce+'">'+actPermissions+'</script>')
      .replace('<script src="{{mcpSettings}}"></script>',()=>'<script nonce="'+nonce+'">'+mcpSettings+'</script>')
      .replace('<script src="{{routerSettings}}"></script>',()=>'<script nonce="'+nonce+'">'+routerSettings+'</script>')
      .replace('<script src="{{insights}}"></script>',()=>'<script nonce="'+nonce+'">'+insights+'</script>')
      .replace('<link rel="stylesheet" href="{{transcriptCss}}">',()=>'<style nonce="'+nonce+'">'+transcriptCss+'</style>')
      .replace(
        '<link rel="stylesheet" href="{{css}}">',
        () => '<style nonce="' + nonce + '">' + css + "</style>",
      )
      .replace(
        '<script src="{{js}}"></script>',
        () => '<script nonce="' + nonce + '">' + script + "</script>",
      );
    return panelHost;
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("codefactory.checkForUpdates", async () =>
      updateExtension(vscode, context.extension.packageJSON.version, await load("engine/updates.js"))),
    vscode.commands.registerCommand("codefactory.open", () => open()),
    vscode.commands.registerCommand("codefactory.newConversationTab", () => {
      const selected = panels.get(current);
      return open(true, selected?.activeTree()?.sourceWorkspace || selected?.activeWorkspace());
    }),
    vscode.commands.registerCommand("codefactory.attachSelection",async()=>{
      const editor=vscode.window.activeTextEditor;
      if (!editor) throw Error("Select source code in the editor first.");
      const target=current, selected=panels.get(target);
      const root=selected?.activeWorkspace() || vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath;
      const binding=selected ? selectionKey(selected) : starting.get(target)?.then(selectionKey);
      const [key,attachment]=await Promise.all([binding,language.then(adapter=>adapter.selection(root,editor))]);
      if (current!==target) throw Error("The conversation changed. Select the text again.");
      const host=await open(false,root);
      if (!host) throw Error("The conversation was closed before the selection was attached.");
      await host.attachSelection(attachment,root,key ?? await selectionKey(host));
    }),
    vscode.commands.registerCommand("codefactory.chooseProfile", async () => {
      if (current) await panels.get(current)?.handle({ type: "setup" });
      else if (await pickProfile()) await open();
    }),
    { dispose: () => {for (const panel of panels.keys()) panel.dispose();} },
  );
};
