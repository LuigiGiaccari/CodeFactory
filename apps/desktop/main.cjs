const { app, BrowserWindow, WebContentsView, clipboard, dialog, ipcMain, nativeTheme, Notification, protocol, session, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { homedir } = require("node:os");
const {createHash,randomUUID} = require("node:crypto");
const {createCrashStore} = require("./crash-records.cjs");
const {monitorChatWindow, reviewPendingCrashes} = require("./crash-monitor.cjs");
const {clipboardMenuItems} = require("./browser.cjs");
const {openProjectTerminal,terminalChoices} = require("./terminal.cjs");
const {closeOptions,backgroundTargets} = require("./conversation-tabs.cjs");

protocol.registerSchemesAsPrivileged([{scheme:"cf-preview",privileges:{standard:true,secure:true}}]);

app.on("web-contents-created", (_event, contents) => {
  contents.on("context-menu", (event, params) => {
    if (!contents.getURL().startsWith("file:") || (!params.isEditable && !params.selectionText)) return;
    const items = clipboardMenuItems(params);
    event.preventDefault();
    require("electron").Menu.buildFromTemplate(items).popup({window:BrowserWindow.getFocusedWindow()});
  });
});

app.setName("CodeFactory");
const dataRoot = process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
const data = path.resolve(
  process.env.CODEFACTORY_HOME ||
    path.join(dataRoot || path.join(homedir(), ".local", "share"), "CodeFactory"),
  "desktop",
);
app.setPath("userData", data);
const appId = "tools.codefactory.desktop";
app.setAppUserModelId(appId);
const colors = { dark: "#171b20", light: "#f7f9fa" };
nativeTheme.themeSource = "dark";
const resolvedTheme=()=>nativeTheme.shouldUseDarkColors ? "dark" : "light";
ipcMain.on("codefactory:current-theme",event => { event.returnValue = resolvedTheme(); });
ipcMain.on("codefactory:theme-preference",event => { event.returnValue = nativeTheme.themeSource; });
let mainWindow;
const currentVersion = require("./package.json").version;
const crashStore = createCrashStore(data, {version:currentVersion});

const reviewPage = path.join(__dirname, "media", "review.html");
const windowIcon = path.join(__dirname, "media", process.platform === "win32" ? "factory-c.ico" : "factory-c.png");

function createReviewWindow(parent, title) {
  const window = new BrowserWindow({
    parent, show:false, width: 730, height: 560, title,
    icon: windowIcon,
    backgroundColor: colors[resolvedTheme()],
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "review-preload.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  return window;
}

async function reviewProposal(parent, title, proposal, signal, onReady) {
  const {hunkFeedback,reviewLimits} = require("./media/review-anchors.js");
  if (parent.isDestroyed() || signal?.aborted) return false;
  const window = createReviewWindow(parent, title);
  let outcome = false;
  const close = () => { if (!window.isDestroyed()) window.destroy(); };
  const fromReview = event => !window.isDestroyed() && window.isVisible() && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === pathToFileURL(reviewPage).href;
  const defer = event => {
    if (!fromReview(event)) return;
    window.hide();
    parent.focus();
  };
  const decide = (event, decision) => {
    if (!fromReview(event)) return;
    outcome = decision === true;
    if (title === "Review file change" && typeof decision?.revision === "string") {
      const revision = decision.revision.trim();
      const comments = hunkFeedback(proposal,decision.comments ?? []);
      if (comments === undefined || revision.length > reviewLimits.general || (!revision && !comments)) return;
      outcome = comments ? {revision,changeNotes:comments,comments:decision.comments} : {revision};
    }
    close();
  };
  const closed = new Promise(resolve => window.once("closed", resolve));
  ipcMain.on("codefactory:review-decision", decide);
  ipcMain.on("codefactory:review-later", defer);
  signal?.addEventListener("abort", close, { once: true });
  window.webContents.once("render-process-gone", close);
  try {
    await window.loadFile(reviewPage);
    if (window.isDestroyed()) return false;
    if (title === "Review file change") window.on("close", event => {
      event.preventDefault();
      window.webContents.send("codefactory:review-close");
    });
    window.webContents.send("codefactory:proposal", proposal);
    onReady(window);
    await closed;
    return signal?.aborted || parent.isDestroyed() ? false : outcome;
  } catch (error) {
    if (window.isDestroyed() || parent.isDestroyed() || signal?.aborted) return false;
    throw error;
  } finally {
    ipcMain.off("codefactory:review-decision", decide);
    ipcMain.off("codefactory:review-later", defer);
    signal?.removeEventListener("abort", close);
    close();
  }
}

async function initialize() {
  const {createBrowserPane,openConversationLink} = require("./browser.cjs");
  const {revisionReviews} = require("./review-revisions.cjs");
  const {projectById, displayName, selectedFolders, createProject, extendProject, availableFolder, projectHome,
    workspaceIdentity, projectLocations, projectSessions, conversationSearchPage, searchProjectSessions, filedProjectHistory, publicLocations, sameFolder, unavailableFolders, reconnectProjectFolder,
    removeProjectFolder, undoProjectFolderRemoval} = require("./projects.cjs");
  const {listDirectory, previewFile, previewForDisplay, displayDocument, documentResponse, previewStillCurrent, findFiles, findText, resolveLocations,searchRepositories,findInRepositories,
    attachmentRange,attachmentSource,discoverDiffRepositories,diffRepositoryRoot,searchExcerpt} = require("./workspace-files.cjs");
  await fs.mkdir(data, { recursive: true });
  const settingsFile = path.join(data, "settings.json");
  const {publishFile} = await import(pathToFileURL(path.join(__dirname,"engine/private-json.js")).href);
  let settings = {};
  try {
    settings = JSON.parse(await fs.readFile(settingsFile, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error("Cannot read desktop settings.");
  }
  nativeTheme.themeSource = ["light","system"].includes(settings.theme) ? settings.theme : "dark";
  let writing = Promise.resolve();
  const save = (updates) => {
    const change = writing.then(async () => {
      const next = { ...settings, ...(typeof updates==="function" ? updates(settings) : updates) };
      const tmp = settingsFile + "." + process.pid + ".tmp";
      try {
        await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
        await publishFile(tmp,settingsFile);
      } catch (error) {
        await fs.rm(tmp,{force:true}).catch(() => {});
        throw error;
      }
      settings = next;
    });
    writing = change.catch(() => {});
    return change;
  };
  const page = path.join(__dirname, "media", "index.html");
  const conversations = new Map();
  function findDocument(id) {
    for (const chat of conversations.values()) {
      if (chat.readerDocument?.id === id) return chat.readerDocument;
      if (chat.linkedDocument?.id === id) return chat.linkedDocument;
    }
  }
  protocol.handle("cf-preview",async request => {
    const url = new URL(request.url);
    const document = findDocument(url.hostname);
    if (!document || request.method !== "GET") return new Response(null,{status:404});
    try {
      const response = await documentResponse(document,url);
      return document === findDocument(url.hostname) ? response : new Response(null,{status:404});
    } catch { return new Response("File unavailable. Reopen the preview.",{status:404}); }
  });
  const activeByWindow = new Map();
  // Window-local navigation only. Drafts and reading positions stay in their
  // existing stores, so reopening cannot replay a turn or revive discarded text.
  const closedTabs = new WeakMap();
  const tabsIn = win => [...conversations.values()].filter(chat => chat.win === win);
  function sameSavedChat(chat,other) {
    const id = chat.host.activeSession({includeRunning:true});
    return chat !== other && id && id === other.host.activeSession({includeRunning:true}) &&
      chat.workspaceKey && chat.workspaceKey === other.workspaceKey;
  }
  function replyKey(projectId,{folder,treeId},sessionId) {
    const project = settings.projects?.find(item => item.id === projectId);
    return JSON.stringify([workspaceIdentity(project,folder),treeId || null,sessionId]);
  }
  function withReadState(row,projectId=row.projectId,location=row) {
    const state = settings.unreadReplies?.[replyKey(projectId,location,row.sessionId)];
    return {...row,unread:state === "manual" ? "manual" : Number.isSafeInteger(state)};
  }
  function storeReadState(projectId,location,sessionId,state,expected) {
    const key = replyKey(projectId,location,sessionId);
    return save(current => {
      const unreadReplies = {...current.unreadReplies};
      if (state !== undefined) unreadReplies[key] = state;
      else if (expected === undefined || unreadReplies[key] === expected) delete unreadReplies[key];
      return {unreadReplies};
    }).then(async () => {
      attentionChanged();
      announceProjectHistory(undefined,true);
      await Promise.all([...conversations.values()].filter(chat=>replyKey(chat.projectId(),chatLocation(chat),sessionId) === key)
        .map(chat=>chat.refreshHistory()));
    });
  }
  function describeTab(chat,openKeys) {
    const sessionId = chat.host.activeSession({includeRunning:true});
    const location = chatLocation(chat), projectId = chat.projectId();
    const key = replyKey(projectId,location,sessionId);
    if (sessionId) openKeys?.add(key);
    const result = chat.tabResult?.key === key ? chat.tabResult : undefined;
    const state = settings.unreadReplies?.[key];
    const savedTitle = chat.title || chat.attention?.title;
    const tab = {id:chat.contents.id, title:savedTitle || chat.draftTitle || "New conversation",draft:chat.hasDraft,parkedCount:chat.parkedCount,privateCount:chat.privateCount,queued:chat.queued,
      outcome:result?.outcome,reviewed:result?.reviewed,closeToken:chat.closeToken,
      status:chat.reviews.size ? "Approval needed" : chat.attention?.status, running:chat.host.isRunning(),sessionId,
      windowId:chat.win.id,project:settings.projects?.find(item=>item.id===projectId)?.name,
      folder:location.folder,tree:location.treeLabel,projectId,treeId:location.treeId,
      unreadIndex:Number.isSafeInteger(state) ? state : undefined,markedUnread:state === "manual"};
    return {...tab,...closeOptions(tab,{
      current:activeByWindow.get(chat.win) === chat,
      updating:chat.initialSession || chat.closingSavedTab || chat.tabSessionId !== sessionId,
      queued:chat.queued || [...pendingPrompts.values()].some(item=>item.owner===chat),
      editing:chat.editing || chat.firstDraft
    })};
  }
  function openChats() {
    return [...conversations.values()].filter(chat=>activeByWindow.has(chat.win) && !chat.contents.isDestroyed());
  }
  function listOpenConversations() {
    const titles=openChats().map(chat=>{
      const current=chat.host.activeSession({includeRunning:true});
      const title=chat.tabSessionId===current && !chat.firstDraft && chat.title;
      return title || chat.attention?.title || "New conversation";
    });
    return {scope:"CodeFactory Desktop, all windows",titles};
  }
  function publishTabs() {
    const openKeys = new Set();
    const all = openChats().map(chat=>describeTab(chat,openKeys));
    for (const [win,active] of activeByWindow) {
      const members = tabsIn(win);
      const tabs = all.filter(tab=>tab.windowId===win.id);
      const otherTabs = all.filter(tab=>tab.windowId!==win.id);
      // Only a window-local token is accepted back from the renderer. The
      // saved location, including the project and worktree IDs, stays here.
      const recent = (closedTabs.get(win) || []).filter(item=>!openKeys.has(item.key)).reverse()
        .map(({id,title,folder,tree,projectId})=>({id,title,folder,tree,
          project:settings.projects?.find(item=>item.id===projectId)?.name}));
      for (const chat of members) {
        const peerRunning = [...conversations.values()].some(other => other.host.isRunning() && sameSavedChat(chat,other));
        chat.send({type:"conversationTabs",tabs,otherTabs,current:chat.contents.id,active:active.contents.id,peerRunning,recent});
      }
    }
  }
  require("./menu.cjs").installApplicationMenu(win => activeByWindow.get(win)?.contents, win => {
    const report = activeByWindow.get(win).crashMonitor.blank();
    void dialog.showMessageBox(win,{type:report ? "info" : "error", message:report
      ? "The blank-window report is saved. You can review it when you next open CodeFactory."
      : "CodeFactory could not save the blank-window report."});
  });
  const fromChat = event => {
    const chat = conversations.get(event.sender);
    if (chat && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === pathToFileURL(page).href) return chat;
  };
  const packagedWindows = process.platform === "win32" && process.arch === "x64" && app.isPackaged &&
    path.basename(process.execPath).toLowerCase() === "codefactory.exe" &&
    path.resolve(__dirname) === path.join(path.dirname(process.execPath), "resources", "app");
  const { checkUpdate, downloadUpdate } = await import(pathToFileURL(path.join(__dirname, "engine/updates.js")).href);
  const {createDesktopActivity,createDesktopUpdater,checkRestartBlocker,hasUpdateWorker} = require("./updates.cjs");
  const activity = createDesktopActivity();
  const trackAction = activity.track;
  let preparingShutdown, suspended = [];
  function prepareShutdown(event, finish) {
    if (preparingShutdown) { event.preventDefault(); return; }
    const running = [...conversations.values()].filter(chat => chat.host.isRunning());
    if (!running.length && !suspended.length) return;
    event.preventDefault();
    preparingShutdown = (async () => {
      await Promise.all(running.map(async chat => {
        const location = {projectId:chat.projectId(),...chatLocation(chat),primary:!chat.secondary};
        const turn = await chat.host.suspendForShutdown();
        if (turn) suspended.push({...location,...turn,id:randomUUID()});
      }));
      if (suspended.length) {
        await save(current => ({interruptedTurns:[...(current.interruptedTurns || []),...suspended]}));
        suspended = [];
      }
    })().then(() => {
      preparingShutdown = undefined;
      finish();
    },error => {
      preparingShutdown = undefined;
      updater.cancelRestart();
      dialog.showErrorBox("Could not save conversations for restart",error.message);
    });
  }
  app.on("before-quit",event => prepareShutdown(event,() => app.quit()));
  async function restartBlocker() {
    await writing;
    return checkRestartBlocker(conversations, activity.pending, () => hasUpdateWorker(path.dirname(process.execPath)));
  }
  const updater = createDesktopUpdater({
    currentVersion, destination: packagedWindows ? path.dirname(process.execPath) : null,
    data, checkUpdate, downloadUpdate, restartBlocker, jobRevision:activity.jobRevision, quit:() => app.quit(),
    publish: state => {
      for (const { contents } of conversations.values())
        if (!contents.isDestroyed()) contents.send("codefactory:update-state", state);
    },
  });
  app.on("will-quit", event => activity.willQuit(event, () => app.quit(), () => {
    if (packagedWindows) {
      try { updater.exiting(); }
      catch (error) { dialog.showErrorBox("CodeFactory update", error.message + " Retry the update or contact your administrator."); }
    }
  }));
  ipcMain.handle("codefactory:update-state", event => fromChat(event) ? updater.getState() : undefined);
  // Read only the current user's launcher. Do not execute it or follow remote targets.
  async function startMenuBuild() {
    if(process.platform!=="win32" || !process.env.APPDATA) return null;
    try {
      const shortcut=path.join(process.env.APPDATA,"Microsoft","Windows","Start Menu","Programs","CodeFactory.lnk");
      const {target}=shell.readShortcutLink(shortcut);
      if(!/^[a-z]:\\/i.test(target) || path.basename(target).toLowerCase()!=="codefactory.exe") return null;
      const manifest=path.join(path.dirname(target),"resources","app","package.json");
      const {name,version}=JSON.parse(await fs.readFile(manifest,"utf8"));
      if(name==="codefactory-desktop" && /^\d+\.\d+\.\d+/.test(version))
        return {target,version,same:target.toLowerCase()===process.execPath.toLowerCase()};
    } catch { /* Missing or outdated shortcut. The runtime information is still useful. */ }
    return null;
  }
  ipcMain.handle("codefactory:installation", async event => {
    const chat = fromChat(event);
    if (!chat) throw Error("Open About in a conversation window.");
    return {executable:process.execPath, startMenu:await startMenuBuild(), updateHere:packagedWindows, dataFolder:app.getPath("userData"), profile:await chat.settingsFile("profile")};
  });
  ipcMain.handle("codefactory:update", (event, action) => {
    const chat = fromChat(event);
    if (!chat) return;
    if (action === "check") return updater.check();
    if (action === "cancelRestart" && updater.getState().phase === "waiting") return updater.cancelRestart();
    if (action !== "install" || !packagedWindows) return;
    return updater.act();
  });
  ipcMain.handle("codefactory:copy-text", (event, text) => {
    if (!fromChat(event) || typeof text !== "string") throw Error("Invalid clipboard request.");
    clipboard.writeText(text);
  });
  ipcMain.handle("codefactory:mcp-program",async event=>{
    const chat=fromChat(event);
    if (!chat) throw Error("Open MCP settings in a conversation window.");
    const result=await dialog.showOpenDialog(chat.win,{title:"Choose MCP executable",properties:["openFile"]});
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("codefactory:settings-file", async (event,kind,openFile) => {
    const chat = fromChat(event);
    if (!chat) throw Error("Open Settings in a conversation window.");
    const target = await chat.settingsFile(kind);
    try {
      const file = await fs.realpath(target);
      if (!(await fs.stat(file)).isFile()) throw Error("Choose a settings file.");
      const canOpen = path.extname(file).toLowerCase() === (kind==="profile" ? ".json" : ".md");
      if (openFile !== undefined) {
        if (!canOpen || openFile !== file) throw Error("The file selection changed. Open the file again.");
        const error = await shell.openPath(file);
        if (error) throw Error("Could not open the default app. "+error);
        return;
      }
      const text=await fs.readFile(file,"utf8");
      return {file,text,canOpen,...(kind!=="profile" && {notes:decodeMemoryMarkdown(file,text)})};
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (openFile !== undefined) throw Error("This file is no longer available.");
      return {file:target,missing:true};
    }
  });
  function publishedWorkspace(chat) {
    const root=chat?.host.activeWorkspace();
    return chat && root===chat.publishedRoot && chat.projectId()===chat.publishedProject ? root : undefined;
  }
  ipcMain.handle("codefactory:terminal-options", async (event,choice) => {
    if (!fromChat(event)) throw Error("Open a conversation first.");
    const choices=await terminalChoices();
    if (choice!==undefined) {
      if (!choices.some(item=>item.id===choice)) throw Error("Choose an installed terminal.");
      await save({terminal:choice});
      for (const {contents} of conversations.values()) if (!contents.isDestroyed())
        contents.send("codefactory:response",{type:"terminalChanged",choices,current:choice});
    }
    return {choices,current:settings.terminal || "powershell"};
  });
  const launchTerminal=workspace=>openProjectTerminal(workspace,process.platform,settings.terminal);
  ipcMain.handle("codefactory:open-terminal", (event, workspaceKey) => {
    const chat = fromChat(event), workspace = publishedWorkspace(chat);
    if (!workspace || !workspaceKey || workspaceKey !== chat.workspaceKey)
      throw Error("Choose a project to open a terminal.");
    return launchTerminal(workspace);
  });
  const {jobActions,listWorkspaceJobs}=await import(pathToFileURL(path.join(__dirname,"engine/jobs.js")).href);
  ipcMain.handle("codefactory:workspace-jobs",async (event,request)=>{
    const chat=fromChat(event), workspace=publishedWorkspace(chat), home=chat?.sessionHome();
    if (!workspace || !request?.workspaceKey || request.workspaceKey!==chat.workspaceKey)
      throw Error("Open a workspace to inspect its background jobs.");
    let result;
    if (request.action==="list") result=await listWorkspaceJobs(home,workspace);
    else if (request.action==="output")
      result=await jobActions(home).jobOutput({workspace,sessionId:request.sessionId,id:request.id,
        includeRetainedLog:request.includeRetainedLog===true});
    else throw Error("Choose a background job.");
    if (publishedWorkspace(chat)!==workspace || chat.sessionHome()!==home || request.workspaceKey!==chat.workspaceKey)
      throw Error("The workspace changed. Open Background jobs again.");
    return result;
  });
  ipcMain.handle("codefactory:pick-job-folder", async event => {
    const chat=fromChat(event), workspace=publishedWorkspace(chat), sessionId=chat?.host.activeSession();
    if (!workspace || !sessionId) throw Error("Open a saved conversation to choose a working folder.");
    const picked=await dialog.showOpenDialog(chat.win,{title:"Choose a working folder",defaultPath:workspace,
      properties:["openDirectory"],buttonLabel:"Use folder"});
    if (picked.canceled || publishedWorkspace(chat)!==workspace || chat.host.activeSession()!==sessionId) return;
    const relative=path.relative(workspace,picked.filePaths[0]);
    if (path.isAbsolute(relative) || relative===".." || relative.startsWith(".."+path.sep))
      throw Error("Choose a folder inside this workspace.");
    return relative.split(path.sep).join("/");
  });
  const { deliveryEvidence } = await import(pathToFileURL(path.join(__dirname,"engine/delivery.js")).href);
  const {createPullWatchlist,readWatchedPull} = await import(pathToFileURL(path.join(__dirname,"engine/pr-watchlist.js")).href);
  const watchlist = createPullWatchlist({
    initial:settings.pinnedPullRequests,
    read:url=>readWatchedPull(url,conversations.values().next().value?.workspace() || settings.workspace || data),
    save:pins=>save({pinnedPullRequests:pins}),
    changed:()=>{ for (const chat of conversations.values()) chat.send({type:"pullWatchlistChanged"}); },
    notify:(url,alerts)=>{
      if (Notification.isSupported()) {
        const label = new URL(url).pathname.slice(1).replace(/\/(?:pull|pullrequest)\//i,"#");
        new Notification({title:label,body:alerts.join("\n")}).show();
      }
    },
  });
  const pollWatches = () => { void watchlist.refresh().catch(error=>console.error("PR watchlist:",error.message)); };
  const pollTimer = setInterval(pollWatches,90000);
  pollTimer.unref();
  app.once("will-quit",()=>clearInterval(pollTimer));
  if (watchlist.list().length) pollWatches();
  ipcMain.handle("codefactory:pr-watches",async (event,request) => {
    if (!fromChat(event)) throw Error("Open a Desktop window to manage watched pull requests.");
    switch (request?.action) {
      case "list": return watchlist.list();
      case "refresh": return watchlist.refresh();
      case "pin": return watchlist.pin(request.url);
      case "remove": return watchlist.remove(request.url);
      case "open": {
        const pin = watchlist.list().find(row=>row.url===request.url);
        const link = request.checkId ? pin?.snapshot?.checks.find(check=>check.id===request.checkId)?.url : pin?.url;
        if (!link || new URL(link).protocol !== "https:") throw Error("This link is no longer available. Refresh the watchlist.");
        await shell.openExternal(link);
        return;
      }
      default: throw Error("Choose a watchlist action.");
    }
  });
  ipcMain.handle("codefactory:delivery-evidence", async event => {
    const chat = fromChat(event), workspace = publishedWorkspace(chat);
    if (!workspace) throw Error("Open a workspace to inspect its pull request.");
    const sessionId = chat.host.activeSession();
    const result = await deliveryEvidence(workspace);
    if (publishedWorkspace(chat) !== workspace || chat.host.activeSession() !== sessionId)
      throw Error("The conversation changed. Refresh the current conversation.");
    return result;
  });
  const {listSessionSchedules} = await import(pathToFileURL(path.join(__dirname,"engine/sessions.js")).href);
  const {nextCronTime}=await import(pathToFileURL(path.join(__dirname,"engine/cron.js")).href);
  const {scheduledFollowup,editScheduledFollowup,cancelScheduledFollowup,holdDueFollowup,setFollowupPaused,nextResumeTime} =
    await import(pathToFileURL(path.join(__dirname,"engine/scheduled-followups.js")).href);
  // Match by physical worktree, project and journal id. Older settings can
  // reach a running chat via a different alias than its schedule's folder.
  async function openScheduleTabs() {
    const open = new Map();
    await Promise.all([...conversations.values()].map(async chat => {
      const workspace = publishedWorkspace(chat);
      if (!workspace) return;
      const physical = await physicalWorkspace(workspace);
      const id = chat.host.activeSession({includeRunning:true});
      if (!physical || !id || chat.win.isDestroyed() || publishedWorkspace(chat)!==workspace) return;
      const key = rowKey(chat.projectId() ?? null,physical,id);
      if (!open.has(key) || chat.host.isRunning()) open.set(key,chat);
    }));
    return open;
  }
  async function workspaceScheduleList(includeReadiness=false) {
    const rows = [], unavailable = [];
    const open=includeReadiness ? await openScheduleTabs() : new Map();
    for (const project of [null,...(settings.projects || [])]) {
      const home = projectHome(dataHome(),project);
      const group = project?.name || "Standalone chats";
      try {
        const {locations,missing} = await sidebarLocations(project,location => unavailable.push(group+" · "+location));
        unavailable.push(...missing.map(folder => group+" · "+folder));
        const folders=project?.folders || standaloneFolders();
        const labels=new Map(folders.length ? searchRepositories(folders[0],folders.slice(1))
          .map((item,index)=>[folders[index],item.repositoryLabel]) : []);
        for (const {folder,treeId,treeLabel,workspace,physical} of locations) {
          const location = [group,folder,treeLabel].filter(Boolean).join(" · ");
          try {
            const result = await listSessionSchedules(home,workspace);
            const label=[group,labels.get(folder) || folder,treeLabel].filter(Boolean).join(" · ");
            const projectId=project?.id ?? null;
            for (const row of result.rows) {
              const owner=open.get(rowKey(projectId,physical,row.sessionId));
              const readiness=!owner ? "closed" : owner.host.isRunning() ? "busy" : "ready";
              rows.push({...row,projectId,projectName:group,folder,treeId,location,label,readiness});
            }
            if (result.unavailable.length) unavailable.push(location+" ("+result.unavailable.length+" unreadable)");
          } catch { unavailable.push(location); }
        }
      } catch { unavailable.push(group); }
    }
    rows.sort((a,b) => a.nextAt-b.nextAt || a.title.localeCompare(b.title));
    return {rows,unavailable};
  }
  function notifyScheduleChange(home,workspace,sessionId,source) {
    for (const other of conversations.values()) {
      other.send({type:"workspaceSchedulesChanged"});
      const current=publishedWorkspace(other);
      if (other === source || !current || other.sessionHome() !== home || other.host.activeSession() !== sessionId) continue;
      // Older settings can name the same workspace through two filesystem aliases.
      async function refreshPeer() {
        if (!sameFolder(workspace,current)) {
          const [target,peer]=await Promise.all([physicalWorkspace(workspace),physicalWorkspace(current)]);
          if (!target || target!==peer) return;
        }
        if (other.sessionHome()===home && publishedWorkspace(other)===current && other.host.activeSession()===sessionId)
          await other.host.refreshSchedule();
      }
      void refreshPeer().catch(error => console.error("Refresh scheduled follow-up:",error.message));
    }
  }
  ipcMain.handle("codefactory:workspace-schedules", async (event,request) => {
    const chat=fromChat(event);
    if (!chat) throw Error("Open a Desktop window to manage scheduled follow-ups.");
    if (request?.action === "list") return workspaceScheduleList(true);
    if (request?.action === "summary") {
      const {rows,unavailable}=await workspaceScheduleList();
      return {times:rows.filter(row=>!row.paused).map(row=>row.nextAt),partial:unavailable.length>0};
    }
    if (request?.action==="previewCron") {
      const {cron,nextAt,remaining}=request;
      if (!Number.isSafeInteger(nextAt) || nextAt<0 || nextAt>8640000000000000 ||
          remaining!==null && (!Number.isInteger(remaining) || remaining<1 || remaining>10))
        throw Error("Choose a valid next run and occurrence count.");
      const times=[nextAt];
      while (times.length<(remaining ?? 3)) times.push(nextCronTime(cron,times.at(-1)));
      return times;
    }
    if (!["open","run","edit","reschedule","cancel","pause","resume","resumeTime"].includes(request?.action) || !request.expected?.id)
      throw Error("Choose a scheduled follow-up.");
    const {home,workspace} = await sidebarConversationLocation(request);
    const scope = {workspace,sessionId:request.sessionId}, expected=request.expected;
    if (request.action==="resumeTime") {
      const saved=await scheduledFollowup(home,scope);
      if (!saved?.paused || saved.id!==expected.id || saved.nextAt!==expected.nextAt || saved.remaining!==expected.remaining)
        throw Error("The schedule changed. Open it again.");
      return nextResumeTime(saved);
    }
    if (request.action==="open" || request.action==="run") {
      const [open,physical,current]=await Promise.all([openScheduleTabs(),physicalWorkspace(workspace),scheduledFollowup(home,scope)]);
      if (!current || current.id!==expected.id || current.nextAt!==expected.nextAt ||
          current.remaining!==expected.remaining || (!current.paused && current.nextAt<=Date.now())!==request.due ||
          (request.action==="run" && !request.due))
        throw Error("This follow-up changed. Review its updated time before opening the chat.");
      const {projectId,sessionId}=request;
      const owner=open.get(rowKey(projectId,physical,sessionId));
      const {folder,treeId}=owner ? chatLocation(owner) : request;
      const hold=async value=>{
        await withWorktreeRun(home,workspace,()=>holdDueFollowup(home,scope,expected,value));
        notifyScheduleChange(home,workspace,sessionId);
      };
      if (request.due) await hold(true);
      await trackAction("openScheduledConversation",navigateSavedConversation(chat,{
        type:projectId ? "openProject" : "openSidebarConversation",id:projectId,folder,treeId,sessionId,openInTab:true
      }));
      if (request.action==="run") await hold(false);
      if (request.action==="open" && request.returnToAgenda===true && conversations.has(chat.contents)) focusChat(chat);
      return;
    }
    let movedId;
    try { await trackAction("manageSchedule",withWorktreeRun(home,workspace,async () => {
      if (request.action === "cancel") return cancelScheduledFollowup(home,scope,expected.id,expected);
      if (request.action==="pause" || request.action==="resume")
        return setFollowupPaused(home,scope,expected,request.action==="pause",request.nextAt);
      const fields=request.action==="reschedule" ? await scheduledFollowup(home,scope) :
        {prompt:request.prompt,remaining:request.remaining,intervalMinutes:request.intervalMinutes,
          run:request.run,preserveExceptions:request.preserveExceptions===true,replaceExceptions:request.replaceExceptions===true,changeRecurringTime:request.changeRecurringTime===true};
      const updated=await editScheduledFollowup(home,{...fields,...scope,expected,nextAt:request.nextAt});
      if (request.action==="reschedule") movedId=updated.id;
    })); } catch (error) {
      if (request.action==="edit" && error.code==="SCHEDULE_CHANGED") return {changed:true,latest:error.latest};
      throw error;
    }
    notifyScheduleChange(home,workspace,scope.sessionId);
    if (movedId) return {id:movedId};
  });
  function searchContinuation(chat,slot,key,token) {
    if (!token) { delete chat[slot]; return; }
    const page = chat[slot];
    if (!page || page.key !== key || page.token !== token) throw Error("The search results changed. Search again.");
    return page.cursor;
  }
  function finishSearchPage(chat,slot,key,result) {
    const {nextCursor,...page} = result;
    const continuation = nextCursor && randomUUID();
    chat[slot] = continuation && {key,token:continuation,cursor:nextCursor};
    return {...page,truncated:!!continuation,continuation};
  }
  ipcMain.handle("codefactory:search-conversations", async (event, request) => {
    const chat = fromChat(event);
    const workspace = publishedWorkspace(chat);
    if (!chat || !request || request.workspaceKey !== chat.workspaceKey)
      throw Error("Choose a workspace to search its conversations.");
    chat.searchController?.abort();
    if (request.query === "") return {groups:[],truncated:false};
    const controller = new AbortController();
    chat.searchController = controller;
    try {
      const currentProject = settings.projects?.find(item => item.id === chat.projectId());
      const scope = request.scope ?? "folder";
      const matchIn = request.matchIn ?? "all";
      if (!["all","title","user","assistant","turn","work"].includes(matchIn)) throw Error("Choose where to match the search text.");
      if (!["all","project","folder","archived","inclusive"].includes(scope) || (scope === "project" && !currentProject))
        throw Error("Choose an available conversation search scope.");
      const locationsToSearch = [];
      const queue = scope !== "archived" && scope !== "inclusive" && request.queue?.map(row=>replyKey(row.projectId,row,row.sessionId));
      const filters={wholeWord:request.wholeWord===true,exactNumbers:request.exactNumbers===true,matchCase:request.matchCase===true,titleWords:request.titleWords===true,messageWords:request.messageWords===true,
        includeArchived:scope==="inclusive"};
      const key = JSON.stringify([request.workspaceKey,chat.projectId(),scope,matchIn,request.query,queue,filters]);
      const cursor = searchContinuation(chat,"chatSearchPage",key,request.continuation);
      const projects = scope === "all" || scope === "archived" || scope === "inclusive" ? [null,...(settings.projects || [])] : [currentProject];
      const current = await physicalWorkspace(workspace);
      if (scope === "project") {
        const catalog = filedProjectHistory(await sidebarGroups(),currentProject.id);
        for (const location of catalog.locations) {
          locationsToSearch.push({...location,projectName:currentProject.name,
            folderLabel:path.basename(location.folder),currentWorkspace:location.projectId === currentProject.id &&
            current === await physicalWorkspace(location.workspace)});
        }
      }
      for (const project of scope === "project" ? [] : projects) {
        controller.signal.throwIfAborted();
        const home = projectHome(dataHome(),project);
        const folders = project?.folders || standaloneFolders();
        const labels = new Map(folders.length ? searchRepositories(folders[0],folders.slice(1))
          .map((item,index)=>[folders[index],item.repositoryLabel]) : []);
        const locations = scope === "folder" ? (workspace ? [{...chatLocation(chat),workspace,physical:current}] : []) :
          (await sidebarLocations(project)).locations;
        for (const location of locations) {
          locationsToSearch.push({home,workspace:location.workspace,projectId:project?.id ?? null,projectName:project?.name,
            folder:location.folder,folderLabel:labels.get(location.folder) || location.folder,treeId:location.treeId,treeLabel:location.treeLabel,
            currentWorkspace:current === location.physical && (project?.id ?? null) === (chat.projectId() ?? null)});
        }
      }
      if (queue) {
        // Intersect the queue with the location's filing rules before applying
        // the page limit, including when the selected queue is empty.
        const members = new Set(queue);
        for (const location of locationsToSearch) {
          const {includeSession} = location;
          location.includeSession = row => members.has(replyKey(location.projectId,location,row.sessionId)) &&
            (!includeSession || includeSession(row));
        }
      }
      const result = await conversationSearchPage(locationsToSearch,request.query,controller.signal,searchSessions,cursor,scope === "archived",matchIn,filters);
      controller.signal.throwIfAborted();
      result.groups = result.groups.map(row=>withReadState(row));
      return finishSearchPage(chat,"chatSearchPage",key,result);
    } catch (error) {
      if (controller.signal.aborted) return {groups:[],truncated:false};
      throw error;
    } finally {
      if (chat.searchController === controller) chat.searchController = undefined;
    }
  });
  ipcMain.handle("codefactory:organize-conversation", async (event, request) => {
    const chat = fromChat(event);
    if (!chat || !request) throw Error("Open a Desktop window to organize conversations.");
    const scoped = Object.hasOwn(request,"projectId");
    const projectId = scoped ? request.projectId : chat.publishedProject;
    let home, workspace;
    if (scoped) {
      ({home,workspace} = await sidebarConversationLocation(request));
    } else {
      workspace = publishedWorkspace(chat);
      if (!workspace || request.workspaceKey !== chat.workspaceKey)
        throw Error("Choose a workspace to organize its conversations.");
      home = chat.sessionHome();
    }
    if (request.action === "openWindow") {
      const {sessionId} = request;
      if (!(await listSessions(home,workspace)).some(row => row.sessionId === sessionId))
        throw Error("This conversation is no longer available in the selected folder.");
      const {folder,treeId} = scoped ? request : chatLocation(chat);
      if (!scoped && (chat.workspaceKey !== request.workspaceKey || publishedWorkspace(chat) !== workspace))
        throw Error("The selected conversation changed.");
      await openConversation(folder,true,projectId ?? undefined,{treeId,sessionId});
      return;
    }
    if (["previewResult","reviewCommandStatus","reviewCommandOutput","reviewFiles"].includes(request.action)) {
      const manifest = await readManifest(home,workspace,request.sessionId);
      const result = await reviewResultPreview(home,manifest,request.updatedAt,
        {showOutput:request.action==="reviewCommandOutput",showFiles:request.action==="reviewFiles",countFailures:true});
      if (request.action==="reviewFiles") return result.files || [];
      if (request.action==="reviewCommandStatus") return result.failureCount || 0;
      if (request.action==="reviewCommandOutput") return result.failures || [];
      return result;
    }
    if (request.action==="inspectConversation") {
      const project=projectId && projectById(settings,projectId);
      const key=createHash("sha256").update(workspaceIdentity(project,workspace)).digest("hex")+"."+request.sessionId;
      const preview=await inspectConversation(home,{workspace,sessionId:request.sessionId});
      return {...preview,key,project:project?.name || "Standalone",folder:workspace,
        open:[...conversations.values()].some(other=>other.draftKey===key)};
    }
    if (request.action === "readArchive") {
      const page = await readHistoryPage(home,{workspace,sessionId:request.sessionId,before:request.before,includeTurns:true});
      return {before:page.before,entries:page.entries.map(({index,role,text,turn})=>({index,role,turn,text:role === "assistant" ? replySearchBlocks(text).join("\n\n") : text}))};
    }
    if (request.action === "copyTitle" || request.action === "copyId" || request.action === "copyLink") {
      const {sessionId} = request;
      const manifest = await readManifest(home,workspace,sessionId);
      if (request.action === "copyLink") {
        clipboard.writeText("codefactory://chat/"+sessionId);
        return "Copied CodeFactory conversation link.";
      }
      if (request.action === "copyId") {
        clipboard.writeText(sessionId);
        return "Copied conversation ID.";
      }
      const title = await renamedConversationTitle(home,workspace,sessionId);
      clipboard.writeText(title || manifest.firstDraftTitle || manifest.title || "Untitled conversation");
      return "Copied conversation title.";
    }
    if (request.action === "copy" || request.action === "export" || request.action === "exportLink") {
      const markdown = await exportConversation(home,{workspace,sessionId:request.sessionId,includeSource:request.action==="exportLink",clean:request.clean===true,range:request.range});
      if (request.action === "copy") {
        clipboard.writeText(markdown);
        return request.clean ? "Copied clean Markdown." : "Copied conversation as Markdown.";
      }
      if (request.action === "exportLink")
        return await chat.saveTranscriptLink(markdown) && "Copied transcript file link.";
      const name = await chat.saveTranscript(markdown);
      return name && "Saved conversation as "+name+".";
    }
    if (["report","remove","archivePrompt","deletePrompt","fork","forkLatest"].includes(request.action)) {
      const navigation = scoped ? {type:projectId ? "openProject" : "openSidebarConversation",
        id:projectId,folder:request.folder,treeId:request.treeId} : {type:"resume",workspaceKey:request.workspaceKey};
      const sessionId = request.sessionId;
      if (request.reviewedRevision!==undefined) {
        const manifest=await readManifest(home,workspace,sessionId);
        if (manifest.updatedAt!==request.reviewedRevision) throw Error("The selected conversation changed. Review it again.");
      }
      const selected = await navigateSavedConversation(chat,{...navigation,sessionId});
      if (!selected || selected.sessionHome() !== home) throw Error("The selected conversation changed.");
      const action = {action:request.action,sessionId,workspace,removalDecision:request.removalDecision};
      if (selected.initialSession?.sessionId === sessionId) selected.initialSession.rowAction = action;
      else showRowAction(selected,action);
      return;
    }
    if (request.action === "moveProject" && request.destinationProjectId !== null) projectById(settings,request.destinationProjectId);
    if (request.action === "markUnread" || request.action === "markRead") {
      const location = scoped ? request : chatLocation(chat);
      const key = replyKey(projectId,location,request.sessionId);
      const expected = settings.unreadReplies?.[key];
      await withSessionMetadata(home,workspace,request.sessionId,()=>storeReadState(projectId,location,request.sessionId,
        request.action === "markUnread" ? "manual" : undefined,expected));
      return;
    }
    await withWorktreeRun(home,workspace,() => ["reviewed","returnToReview"].includes(request.action)
      ? acknowledgeAttention(home,workspace,request) : organizeSession(home,workspace,request));
    announceProjectHistory(projectId,true);
    attentionChanged();
    await Promise.all([...conversations.values()].filter(other => other.sessionHome() === home && publishedWorkspace(other) === workspace)
      .map(other => other.refreshHistory()));
  });
  ipcMain.handle("codefactory:rename-project",async (event,id,value) => {
    if (!fromChat(event)) throw Error("Open a Desktop window to rename a project.");
    const name = displayName(value);
    await save(current => {
      const project = projectById(current,id);
      return {projects:current.projects.map(item => item.id === project.id ? {...item,name} : item)};
    });
    for (const other of conversations.values()) other.reportSetup();
    publishTabs();
  });
  async function checkReadRoot(root) {
    if (path.relative(await fs.realpath(root),root) !== "") throw Error("The selected repository has moved.");
    await outsideWorkspace(dataHome(),root);
  }
  async function permittedRepositories(chat,workspace,request,allowPrimaryOnly=false) {
    const id = request.sessionId;
    if (id !== chat.host.activeSession()) throw Error("Choose a repository from the active conversation.");
    const home = chat.sessionHome();
    const manifest = id && await readManifest(home,workspace,id);
    const scope = chat.fileScope;
    let roots = projectRootPaths(home,manifest?.projectRoots);
    if ((!manifest || manifest.promptDraft && !manifest.projectRoots) && chat.projectId() &&
        scope?.workspace === workspace && scope.sessionId === id && scope.home === home) {
      const current = projectById(settings,chat.projectId());
      roots = scope.roots.filter(folder => current.folders.includes(folder));
    }
    if (chat.host.activeSession() !== id || chat.sessionHome() !== home || publishedWorkspace(chat) !== workspace || (!allowPrimaryOnly && !roots.length))
      throw Error("This conversation has no additional read folders.");
    return searchRepositories(workspace,roots).map(entry => ({...entry,root:entry.repository || workspace}));
  }
  async function readRepository(chat,workspace,request) {
    const entry = (await permittedRepositories(chat,workspace,request)).find(item=>item.repository === request.repository);
    if (!entry) throw Error("This repository is outside the active conversation.");
    if (entry.repository) await checkReadRoot(entry.root);
    return entry;
  }
  function diffLabel(entry,request) {
    return [entry?.repositoryLabel,request.subfolder,request.path].filter(Boolean).join("/");
  }
  function diffSnapshot(entry,request,hunk) {
    const {path:name,kind,repository,subfolder}=request;
    const range=typeof hunk==="string" && /^@@ (-\d+(?:,\d+)? \+\d+(?:,\d+)?) @@/.exec(hunk);
    if (typeof name !== "string" || !name || !range || !["staged","unstaged","untracked"].includes(kind))
      throw Error("Reopen the change to add it.");
    const label=diffLabel(entry,request);
    const text=label+" ("+kind+")\n"+(request.excerpt||hunk);
    if (Buffer.byteLength(text)>64*1024) throw Error("This change exceeds the 64 KiB text attachment limit.");
    if (request.excerpt) return {kind:"text",name:"Requested edits · "+label+" · "+kind+" · "+range[1],text};
    return {kind:"text",name:"Diff · "+label+" · "+kind+" · "+range[1],text,
      sourceDiff:{path:name,kind,repository,subfolder}};
  }
  ipcMain.handle("codefactory:files", async (event, request) => {
    const chat = fromChat(event);
    const workspace = publishedWorkspace(chat);
    if (!workspace || !request || request.workspaceKey !== chat.workspaceKey)
      throw Error("Choose a workspace to browse its files.");
    if (request.action==="reconnectExcerpts") {
      const offer=chat.reconnect;
      if (!offer || offer.token!==request.token || offer.workspace!==workspace || request.conversationKey!==offer.key)
        throw Error("The rename or draft changed. Review the current attachments.");
      chat.reconnect=undefined;
      return chat.host.reconnectExcerpts(offer.key,offer.change);
    }
    if (request.action === "treeOperation") {
      const entry = request.repository && await readRepository(chat,workspace,request);
      if (publishedWorkspace(chat)!==workspace || request.workspaceKey!==chat.workspaceKey) throw Error("The workspace changed.");
      const tree=require("./workspace-files.cjs");
      if (request.command==="inspectTrash" || request.command==="delete") {
        const [inventory,git]=await Promise.all([
          tree.treeOperation(workspace,{...request,command:"inspectTrash"},{}),
          listProjectDiffs(workspace).catch(()=>undefined)
        ]);
        if (publishedWorkspace(chat)!==workspace || request.workspaceKey!==chat.workspaceKey) throw Error("The workspace changed.");
        const names=new Set(inventory.paths);
        const changes=git?.files.filter(row=>names.has(row.path)).map(({path,kind})=>({path,kind})) || [];
        const impact={...inventory,changes,limited:!git || git.truncated};
        if (request.command==="inspectTrash") return impact;
        if (JSON.stringify(request.impact)!==JSON.stringify(impact))
          throw Error("Files or Git status changed. Review the Trash preview again.");
      }
      const change = await tree.treeOperation(entry?.root || workspace,request,{
        trash:file=>shell.trashItem(file), reveal:file=>shell.showItemInFolder(file),
        terminal:launchTerminal, copyText:value=>clipboard.writeText(value),
        attach:file=>request.directory
          ? chat.host.attachSelection({kind:"text",name:"Folder · "+path.basename(file),text:file},workspace,request.conversationKey,true)
          : chat.host.attachDroppedFiles([file],request.conversationKey)
      });
      if (request.checkOnly || request.command==="inspectTrash") return change;
      if (change && (request.command === "rename" || request.command === "move")) {
        for (const other of conversations.values()) {
          if (publishedWorkspace(other) === workspace)
          {
            const key=other.host.selectionTarget(), token=randomUUID();
            other.reconnect=key && {key,token,workspace,change};
            other.send({type:"workspacePathChanged",workspaceKey:other.workspaceKey,change,token:key && token});
          }
        }
      }
      return;
    }
    if (request.action === "addDiffHunk") {
      if (!request.conversationKey || request.conversationKey !== chat.host.selectionTarget() ||
          request.sessionId !== chat.host.activeSession())
        throw Error("Return to the conversation and reopen this change.");
      const entry = request.repository && await readRepository(chat,workspace,request);
      if (request.subfolder) await diffRepositoryRoot(entry?.root || workspace,request.subfolder);
      await chat.host.attachSelection(diffSnapshot(entry,request,request.hunk),workspace,request.conversationKey,true);
      return;
    }
    if (request.action==="previewChanges") {
      // A read-only decoration belongs to the displayed revision, even if a
      // later selection or Git refresh overtakes these bounded patch reads.
      const preview=chat.preview;
      if (!preview || !chat.previewId || chat.previewId!==request.previewId ||
          (preview.repository || "")!==(request.repository || "")) return [];
      const entry=request.repository && await readRepository(chat,workspace,request);
      const root=entry?.root || workspace;
      if (chat.preview!==preview || chat.previewId!==request.previewId) return [];
      chat.readerDiffRequest?.abort();
      const controller=chat.readerDiffRequest=new AbortController();
      try {
        const patches=[];
        for (const kind of ["unstaged","staged"]) {
          if (!request.kinds?.includes(kind)) continue;
          controller.signal.throwIfAborted();
          try {
            const result=await readProjectDiff(root,kind,preview.path,controller.signal);
            if (result.revision) patches.push({kind,hunks:projectDiffHunks(result),workingChanges:result.workingChanges});
          } catch { controller.signal.throwIfAborted(); } // Unavailable or no longer changed.
        }
        if (entry) await readRepository(chat,workspace,request);
        if (!patches.length || !await previewStillCurrent(root,preview) || controller.signal.aborted ||
            chat.preview!==preview || publishedWorkspace(chat)!==workspace || request.workspaceKey!==chat.workspaceKey) return [];
        return patches;
      } finally {
        if (chat.readerDiffRequest===controller) chat.readerDiffRequest=undefined;
      }
    }
    if (["projectDiffs","projectDiff","projectDiffSearch","treeChanges"].includes(request.action)) {
      const verifying = request.action === "projectDiff" && request.checkReview === true;
      const searching = request.action === "projectDiffSearch";
      const slot = searching ? "diffSearchRequest" : request.action === "treeChanges" ? "treeChangesRequest" :
        verifying ? "reviewCheckRequest" : "projectDiffRequest";
      chat[slot]?.abort();
      const controller = new AbortController();
      chat[slot] = controller;
      try {
        const entry = request.repository && await readRepository(chat,workspace,request);
        const folder = entry?.root || workspace;
        const root = request.subfolder ? await diffRepositoryRoot(folder,request.subfolder) : folder;
        let result;
        if (searching) {
          // Use the reader's existing path and byte limits. Four complete
          // patches bound the IPC payload and the number of concurrent Git reads.
          if (!Array.isArray(request.items) || request.items.length>4) throw Error("Invalid patch search batch.");
          result=await Promise.all(request.items.map(async ({kind,path})=>{
            try {
              const {diff,revision,notice}=await readProjectDiff(root,kind,path,controller.signal,{complete:true,workingLines:false});
              return revision ? {diff,revision} : {notice};
            } catch {
              controller.signal.throwIfAborted();
              return {notice:"Missing or unreadable change.",retry:true};
            }
          }));
        } else if (request.action === "projectDiffs") {
          try { result = await listProjectDiffGroups(root,controller.signal,{lineCounts:true}); }
          catch (error) {
            if (request.subfolder || error.code !== "NOT_A_WORK_TREE") throw error;
            result = await discoverDiffRepositories(folder,controller.signal);
          }
        } else result = request.action === "treeChanges" ? await listProjectDiffs(root,controller.signal) :
          await readProjectDiff(root,request.kind,request.path,controller.signal,
            {complete:verifying,expandedRevision:request.expandedRevision,sourceLength:!verifying && request.sourceLength===true});
        if (request.action === "projectDiffs" && !result.repositories)
          result.reviewScope=createHash("sha256").update(root).digest("hex");
        if (request.action === "projectDiff" && result.diff && !verifying) {
          const label=diffLabel(entry,request)+" ("+request.kind+")\n";
          // Use the same normalized snapshot that the review sends, including its repository and line range.
          result.hunkKeys=projectDiffHunks(result).map(hunk=>
            createHash("sha256").update(label+hunk).digest("hex"));
        }
        if (entry) await readRepository(chat,workspace,request);
        if (request.subfolder) await diffRepositoryRoot(folder,request.subfolder);
        controller.signal.throwIfAborted();
        if (workspace !== publishedWorkspace(chat) || request.workspaceKey !== chat.workspaceKey)
          throw Error("The project changed. Open the diff again.");
        return verifying ? {revision:result.revision} : result;
      } finally {
        if (chat[slot] === controller) chat[slot] = undefined;
      }
    }
    if (request.action === "chatChanges" || request.action === "turnFile") {
      if (!request.sessionId || request.sessionId !== chat.host.activeSession())
        throw Error("Open this conversation again to review its changes.");
      chat.changeRequest?.abort();
      const controller = new AbortController();
      chat.changeRequest = controller;
      try {
        const home = chat.sessionHome(), manifest = await readManifest(home,workspace,request.sessionId);
        const result = request.action === "chatChanges" ? await changedFilesInChat(home,manifest,controller.signal) :
          await recordedFileAtTurn(home,manifest,request.start,request.path);
        controller.signal.throwIfAborted();
        if (workspace !== chat.host.activeWorkspace() || request.sessionId !== chat.host.activeSession())
          throw Error("The conversation changed. Select a file again.");
        return result;
      } finally {
        if (chat.changeRequest === controller) chat.changeRequest = undefined;
      }
    }
    if (request.action === "resolveLocations") {
      const pairs = await resolveLocations(workspace,request.paths);
      return workspace === chat.host.activeWorkspace() && request.workspaceKey === chat.workspaceKey ? pairs : [];
    }
    if (request.action === "searchExcerpts") {
      const {ranges,conversationKey,sessionId,replacing}=request;
      const valid=()=>conversationKey && conversationKey===chat.host.selectionTarget() &&
        sessionId===chat.host.activeSession() && workspace===publishedWorkspace(chat) && request.workspaceKey===chat.workspaceKey;
      if (!valid()) throw Error("Return to the active draft after the current turn finishes.");
      if (!Array.isArray(ranges) || ranges.length>8 || (!ranges.length && !(request.undo && request.attach && replacing)))
        throw Error("Choose up to eight excerpts.");
      const excerpts=[], failures=[], batch=randomUUID();
      for (const range of ranges) {
        const scope={sessionId,repository:range.repository};
        let excerpt;
        try {
          const entry=(range.repository || request.qualifyRepository) && await readRepository(chat,workspace,scope);
          excerpt=await searchExcerpt(entry?.root || workspace,range,readTextPage,selectionFromPreview,entry?.repositoryLabel);
          if (entry) await readRepository(chat,workspace,scope);
        } catch (error) {
          if (!valid()) throw Error("The conversation changed. Search again.");
          failures.push({path:[range.repository,range.path].filter(Boolean).join(" / "),error});
          continue;
        }
        if (request.attach) {
          const {lines,padding,revision}=range;
          if (![0,1,2,3,5].includes(padding) || !Array.isArray(lines) || !lines.length || lines.length>256 ||
              !lines.every(line=>Number.isSafeInteger(line) && line>=excerpt.startLine && line<=excerpt.endLine))
            throw Error("Review your selected lines again.");
          const excluded=range.excluded;
          if (excluded!==undefined && (!Array.isArray(excluded) || excluded.length>10 ||
              !excluded.every(line=>Number.isSafeInteger(line) && line>0 && (line<range.startLine || line>range.endLine))))
            throw Error("Invalid excerpt exclusions.");
          if (range.endColumn!==undefined) excerpt.sourceRange.revision=revision;
          else excerpt.sourceRange.excerpt={batch,lines,padding,revision,...(excluded?.length && {excluded})};
        }
        excerpts.push(excerpt);
      }
      if (!valid()) throw Error("The conversation changed. Search again.");
      if (new Set(failures.map(item=>item.path)).size===1) throw failures[0].error;
      if (failures.length) throw Error("Changed or unavailable files · "+[...new Set(failures.map(item=>item.path))].join(", ")+". Refresh results to review.");
      if (!request.attach) return excerpts;
      // One host operation validates the entire batch before replacing the draft.
      await trackAction("attachSelectedLines",chat.host.attachSelection(excerpts,workspace,conversationKey,false,replacing));
      return batch;
    }
    if (request.action === "find" || request.action === "findText") {
      chat.fileSearch?.abort();
      const controller = new AbortController();
      chat.fileSearch = controller;
      try {
        const qualified = !!request.query && (request.allRepositories || request.repository || request.qualifyRepository);
        const catalog = qualified && await permittedRepositories(chat,workspace,request);
        const scope = JSON.stringify([chat.workspaceKey,chat.host.activeSession(),request.query,request.folder,request.fileGlob,
          request.matchCase,request.wholeWord,request.selectedPath,request.repository,request.allRepositories,catalog && catalog.map(entry=>entry.root)]);
        // Ctrl+F parks the workspace results while searching the preview.
        // Keep only the latest continuation for each of those two views.
        const view = request.selectedPath === undefined ? "workspace" : "file";
        const previous = chat.textSearchPages?.[view];
        if (request.continuation && (request.action !== "findText" || !previous || previous.id !== request.continuation || previous.scope !== scope))
          throw Error("The search results changed. Search again.");
        const cursor = request.continuation ? previous.cursor : undefined;
        const found = qualified ? await findInRepositories(request,catalog,searchWorkspace,controller.signal,checkReadRoot,cursor)
          : request.action === "findText" ? await findText(workspace,request.query,searchWorkspace,controller.signal,request.selectedPath,request,cursor)
          : await findFiles(workspace,request.query,searchWorkspace,controller.signal);
        controller.signal.throwIfAborted();
        if (qualified) {
          const current = await permittedRepositories(chat,workspace,request);
          if (current.length!==catalog.length || current.some((item,i)=>item.root!==catalog[i].root))
            throw Error("A chat folder changed. Search again.");
          controller.signal.throwIfAborted();
        }
        // An empty query cancels pending work without replacing either page.
        if (request.action === "findText" && request.query !== "") {
          found.continuation = found.nextCursor ? randomUUID() : undefined;
          chat.textSearchPages ??= {};
          chat.textSearchPages[view] = found.continuation && {id:found.continuation,scope,cursor:found.nextCursor};
          delete found.nextCursor;
        }
        return found;
      } finally {
        if (chat.fileSearch === controller) chat.fileSearch = undefined;
      }
    }
    if (request.action === "compare") {
      const folders=await permittedRepositories(chat,workspace,request,true);
      const result=await require("./workspace-files.cjs").compareFiles(request,folders,checkReadRoot,replacementDiff,readTextPage);
      const current=await permittedRepositories(chat,workspace,request,true);
      if (request.workspaceKey!==chat.workspaceKey || current.length!==folders.length ||
          current.some((item,index)=>item.root!==folders[index].root)) throw Error("A chat folder changed. Compare again.");
      return result;
    }
    if (!["list","preview","peek"].includes(request.action) || typeof request.path !== "string") throw Error("Invalid file request.");
    // Quick Open reads the same bounded page without replacing the editor's
    // attachment target, even when the editor has a pending read.
    const previewId = request.action === "preview" ? randomUUID() : undefined;
    if (previewId) {
      chat.readerDiffRequest?.abort();
      chat.pendingPreview = previewId;
      chat.readerDocument = undefined;
      if (!request.page || request.path !== chat.preview?.path || request.repository !== chat.preview?.repository)
        chat.previewId = chat.preview = undefined;
    }
    let entry;
    if (request.repository || request.qualifyRepository) {
      entry = await readRepository(chat,workspace,request);
    }
    const readPreview = previewId ? previewForDisplay : previewFile;
    const result = request.action !== "list" ? await readPreview(entry?.root || workspace,request.path,request.atLine,readTextPage,request.page) :
      await listDirectory(entry?.root || workspace,request.path,request.cursor);
    if (entry) {
      await readRepository(chat,workspace,request);
      Object.assign(result,{repository:entry.repository,repositoryLabel:entry.repositoryLabel,sessionId:request.sessionId});
    }
    if (chat.host.activeWorkspace() !== workspace || chat.workspaceKey !== request.workspaceKey)
      throw Error("The workspace changed. Open the file again.");
    if (previewId) {
      if (chat.pendingPreview !== previewId) throw Error("Another file is open. Highlight its text again.");
      chat.readerDocument = displayDocument(entry?.root || workspace,result,true);
      if (chat.readerDocument) chat.readerDocument.repository = entry?.repository;
      chat.previewId = typeof result.text === "string" ? previewId : undefined;
      chat.preview = chat.previewId ? result : undefined;
      return {...result,previewId:chat.previewId,display:chat.readerDocument?.display};
    }
    return result;
  });
  ipcMain.handle("codefactory:queue-files", (event,request) => {
    const chat=fromChat(event);
    if (!chat || !request) throw Error("Open a conversation to manage its queued attachments.");
    return trackAction("followupAttachments",chat.host.queueFiles(request));
  });
  ipcMain.handle("codefactory:add-file-selection", async (event, request) => {
    const chat=fromChat(event);
    if (!chat?.preview || request?.previewId!==chat.previewId || request.workspaceKey!==chat.workspaceKey)
      throw Error("Open the file preview and highlight the text again.");
    if (!request.conversationKey || request.conversationKey!==chat.host.selectionTarget())
      throw Error("The conversation is busy or has changed. Highlight the text again.");
    const root=publishedWorkspace(chat);
    if (!root) throw Error("The workspace changed. Open the file again.");
    const {path:name,text,firstLine,repository,repositoryLabel,sessionId}=chat.preview;
    if (repository && sessionId !== chat.host.activeSession()) throw Error("Select the file in the active conversation.");
    const excerpt=selectionFromPreview(repositoryLabel ? repositoryLabel+"/"+name : name,text,request.start,request.end,firstLine);
    excerpt.sourceRange=attachmentRange(chat.preview,request.start,request.end);
    if (!(chat.preview.truncated && request.end===text.length && chat.preview.lastLine===undefined))
      excerpt.sourceRange.revision=chat.preview.revision;
    const entry=repository && await readRepository(chat,root,{repository,sessionId});
    if (request.savedSnapshot!==true) {
      const current=await previewFile(entry?.root || root,name,undefined,readTextPage,
        {startLine:excerpt.startLine,endLine:excerpt.endLine}).catch(()=>undefined);
      if (current?.revision!==chat.preview?.revision || !current) return {changed:true};
    }
    if (request.previewId!==chat.previewId || request.workspaceKey!==chat.workspaceKey ||
        request.conversationKey!==chat.host.selectionTarget()) throw Error("Open the file preview and highlight the text again.");
    await trackAction("attachSelectedLines", chat.host.attachSelection(excerpt,root,request.conversationKey));
  });
  ipcMain.handle("codefactory:add-job-selection", async (event, request) => {
    const chat=fromChat(event), workspace=publishedWorkspace(chat);
    if (!workspace || !request?.sessionId || !request.conversationKey ||
        request.workspaceKey!==chat.workspaceKey || request.sessionId!==chat.host.activeSession() ||
        request.conversationKey!==chat.host.selectionTarget())
      throw Error("The conversation is busy or has changed. Select the job output again.");
    if (typeof request.text!=="string" || !request.text.trim() || Buffer.byteLength(request.text)>64*1024)
      throw Error("Select up to 64 KiB of job output.");
    // The tail can roll over while the reader is selecting. Keep their snapshot,
    // and read only the command and its latest exit status from the owning job.
    const job=await jobActions(chat.sessionHome()).jobStatus({workspace,sessionId:request.sessionId,id:request.id});
    const command=formatJobCommand(job);
    const result=job.exitCode!=null ? "exit "+job.exitCode : job.signal || job.state;
    const label=command.length<=90 ? command : command.slice(0,89)+"…";
    const text=command+" · "+result+"\n\n"+request.text;
    if (Buffer.byteLength(text)>64*1024) throw Error("Select fewer lines so the command and output fit within 64 KiB.");
    await trackAction("attachJobOutput", chat.host.attachSelection({kind:"text",name:"Job output · "+label+" · "+result,text},workspace,request.conversationKey));
  });
  ipcMain.handle("codefactory:drop-files", async (event, key, paths) => {
    const chat=fromChat(event);
    if (!chat || typeof key!=="string" || !Array.isArray(paths) || !paths.length ||
        !paths.every(file=>typeof file==="string" && path.isAbsolute(file)))
      throw Error("Drop files from Explorer onto the message.");
    await trackAction("attachFiles", chat.host.attachDroppedFiles(paths,key));
  });
  ipcMain.handle("codefactory:paste-images", async (event, request) => {
    const chat=fromChat(event);
    const images=request?.images;
    if (!chat || typeof request?.conversationKey!=="string" || !Array.isArray(images) || !images.length || images.length>8)
      throw Error("Paste up to eight images into the message.");
    let total=0;
    for (const image of images) {
      if (typeof image?.name!=="string" || !image.name.length || image.name.length>255 ||
          !(image.bytes instanceof Uint8Array) || !image.bytes.length || image.bytes.length>4*1024*1024)
        throw Error("Paste a named image of up to 4 MiB.");
      total+=image.bytes.length;
    }
    if (total>8*1024*1024) throw Error("The attached images exceed 8 MiB.");
    const items=images.map(({name,bytes})=>reviewImage(name,bytes));
    await trackAction("attachImages", chat.host.attachPastedImages(items,request.conversationKey));
  });
  ipcMain.handle("codefactory:conversation-link", (event, request) => {
    const chat = fromChat(event);
    if (chat) return openConversationLink(chat.win, request, dialog, shell);
  });
  ipcMain.on("codefactory:browser", (event, request) => {
    const chat = fromChat(event);
    if (chat) chat.browser.handle(request);
  });
  ipcMain.handle("codefactory:annotate-preview", (event, request) => {
    const chat = fromChat(event);
    if (!chat) throw Error("Open a workspace conversation to annotate its preview.");
    return trackAction("annotatePreview", chat.browser.annotate(request));
  });
  function broadcastTheme() {
    const theme=resolvedTheme(), preference=nativeTheme.themeSource;
    for (const win of BrowserWindow.getAllWindows()) {
      win.setBackgroundColor(colors[theme]);
      win.webContents.send("codefactory:theme-changed",theme,preference);
    }
    for (const {view,contents} of conversations.values()) if (view) contents.send("codefactory:theme-changed",theme,preference);
  }
  nativeTheme.on("updated",()=>{ if (nativeTheme.themeSource==="system") broadcastTheme(); });
  ipcMain.handle("codefactory:theme", async (event, theme) => {
    if (!fromChat(event) || !["dark","light","system"].includes(theme)) throw Error("Invalid theme.");
    await save({theme});
    nativeTheme.themeSource=theme;
    // The preference may have changed without changing the resolved color.
    broadcastTheme();
  });
  ipcMain.on("codefactory:request", (event,msg) => {
    const chat = fromChat(event);
    if (!chat || preparingShutdown || updater.getState().phase === "restarting") return;
    if (msg?.type === "ready") {
      chat.crashMonitor.ready();
      if (chat.initialSession) msg = {...msg,focusIndex:chat.initialSession.focusIndex,focusText:chat.initialSession.focusText};
    }
    if (msg?.type === "ready") publishTabs();
    if (msg?.type === "peerPromptResult") {
      const delivery = pendingPrompts.get(msg.id);
      if (delivery?.owner === chat) delivery.finish(msg.queued === true ? undefined : "The recipient could not queue the prompt. Check the chat and its queue.");
    } else if (msg?.type === "parkedDraftKeys") {
      if (Array.isArray(msg.keys) && msg.keys.every(key=>typeof key==="string" && /^[a-f0-9]{64}\.[a-zA-Z0-9_-]{1,128}$/.test(key))) {
        chat.parkedDraftKeys=msg.keys;
        announceProjectHistory();
      }
    } else if (msg?.type === "draftTabTitle") {
      if (msg.conversationKey === chat.tabLocation && typeof msg.title === "string" && msg.title.length <= 160 &&
          typeof msg.hasDraft === "boolean" && typeof msg.queued === "boolean" && typeof msg.editing === "boolean" &&
          Number.isSafeInteger(msg.parkedCount) && msg.parkedCount>=0 &&
          (!chat.closeToken || msg.privateCount!==chat.privateCount || msg.parkedCount!==chat.parkedCount || msg.title !== chat.draftTitle || msg.hasDraft !== chat.hasDraft ||
            msg.queued !== chat.queued || msg.editing !== chat.editing)) {
        const draftChanged = !!chat.hasDraft !== msg.hasDraft;
        chat.closeToken = randomUUID();
        chat.queued = msg.queued;
        chat.editing = msg.editing;
        chat.parkedCount = msg.parkedCount;
        chat.privateCount=Number.isSafeInteger(msg.privateCount) && msg.privateCount>=0 && msg.privateCount<=msg.parkedCount ? msg.privateCount : undefined;
        chat.draftTitle = msg.title;
        chat.hasDraft = msg.hasDraft;
        publishTabs();
        if (draftChanged && chat.host.activeSession()) announceProjectHistory();
      }
    } else if (msg?.type === "readReply") {
      if (chat === activeByWindow.get(chat.win) && chat.win.isFocused() && chat.host.activeSession() === msg.sessionId &&
          Number.isSafeInteger(msg.index) && settings.unreadReplies?.[replyKey(chat.projectId(),chatLocation(chat),msg.sessionId)] === msg.index)
        void trackAction("readReply",storeReadState(chat.projectId(),chatLocation(chat),msg.sessionId,undefined,msg.index)).catch(error =>
          chat.send({type:"error",background:true,message:error.message}));
    } else if (msg?.type === "newConversationTab") {
      void trackAction("openConversationTab",openConversation(chat.workspace(),true,chat.projectId(),chatLocation(chat),chat.win)).catch(error =>
        chat.send({type:"error",background:true,message:error.message}));
    } else if (msg?.type === "reopenConversationTab") {
      if (chat !== activeByWindow.get(chat.win)) return;
      const recent = closedTabs.get(chat.win);
      const index = recent?.findIndex(item=>item.id===msg.id) ?? -1;
      if (index<0) return;
      const [target] = recent.splice(index,1);
      publishTabs();
      void trackAction("reopenConversationTab",reopenTab(chat,target)).catch(error =>
        chat.send({type:"error",background:true,message:error.message}));
    } else if (msg?.type === "selectConversationTab") {
      const target = Array.from(conversations.values()).find(item => item.contents.id === msg.id);
      if (target?.win === chat.win) {
        focusChat(target);
        void readOpenedChat(target,target.host.activeSession()).catch(error=>target.send({type:"error",background:true,message:error.message}));
      }
    } else if (msg?.type === "closeSavedConversationTab") {
      if (chat.closingSavedTab) return;
      const finish = async () => {
        if (!chat.secondary || chat!==activeByWindow.get(chat.win) || tabsIn(chat.win).length<2 || chat.host.isRunning())
          throw Error("Return to the saved conversation before closing it.");
        let composer;
        if (msg.composer) {
          if (!["text","pastes","mentions","model"].every(key=>typeof msg.composer[key]==="string" && msg.composer[key].length<=2000000))
            throw Error("Unable to save this draft. Keep editing and try again.");
          for (const other of conversations.values()) {
            if (msg.sessionId && other!==chat && other.workspaceKey===chat.workspaceKey && other.host.activeSession()===msg.sessionId)
              throw Error("This conversation is open in another tab. Keep editing to preserve both drafts.");
          }
          const {text,pastes,mentions,model,pending="",queuePaused="",queueEdit="",sideQuestion=""}=msg.composer;
          if (typeof pending!=="string" || typeof queueEdit!=="string" || !["","1"].includes(queuePaused) || !["","1"].includes(sideQuestion))
            throw Error("Unable to save the follow-up queue.");
          composer={text,pastes,mentions,model,pending,queuePaused,queueEdit,sideQuestion};
        }
        // Discarding a first message removes the row during the awaited save.
        const discardedFirst = !composer && chat.firstDraft;
        const saved=await chat.host.closeSavedTab(msg.conversationKey,msg.sessionId,composer,msg.discardQueue);
        if (saved) for (const other of conversations.values()) {
          other.send({type:"savedTabDraft",...saved});
          if (!msg.sessionId && other!==chat && other.workspaceKey===chat.workspaceKey) void other.refreshHistory();
        }
        if (saved && !msg.sessionId) announceProjectHistory(chat.projectId(),true);
        if (conversations.has(chat.contents)) closeTab(chat,msg.sessionId || saved?.sessionId,discardedFirst);
      };
      chat.closingSavedTab=true;
      void trackAction("closeSavedConversationTab",finish(),chat.win).catch(error=>
        chat.send({type:"closeTabFailed",message:error.message})).finally(()=>{chat.closingSavedTab=false;});
    } else if (msg?.type === "closeBackgroundTabs") {
      if (chat !== activeByWindow.get(chat.win)) return;
      const targets = backgroundTargets(tabsIn(chat.win),msg,describeTab);
      if (!targets.length) {
        publishTabs();
        chat.send({type:"backgroundCloseFailed"});
        return;
      }
      for (const target of targets) closeTab(target,target.tabSessionId,false,targets.length);
    } else if (msg?.type === "closeConversationTab") {
      if (chat === activeByWindow.get(chat.win) && !chat.host.isRunning() && tabsIn(chat.win).length > 1) closeTab(chat);
    } else if (msg?.sessionId && ["resume","openProject","openSidebarConversation","openConversationReference"].includes(msg.type)) {
      void trackAction("openConversation",navigateSavedConversation(chat,msg).then(opened=>readOpenedChat(opened,msg.sessionId))).catch(error =>
        chat.send({type:"error",background:true,message:error.message}));
    } else if (msg?.type === "new" || (msg?.type === "openProject" && msg.newChat)) {
      // Restore editing even when the host declines a stale request or setup is incomplete.
      const start = chat.host.isRunning() || msg.openInTab ? openDraftTab(chat,msg) : chat.host.handle(msg);
      void trackAction("newConversation",start).catch(error =>
        chat.send({type:"error",background:true,message:error.message})).finally(() => chat.send({type:"newDraftSettled"}));
    } else void trackAction(msg?.type, chat.host.handle(msg));
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  const engineMod = await import(pathToFileURL(path.join(__dirname, "engine/index.js")).href);
  const {replacementDiff} = await import(pathToFileURL(path.join(__dirname,"engine/review-diff.js")).href);
  const reviewRevision = revisionReviews(replacementDiff);
  const {formatJobCommand} = require("./media/actions.js");
  const {defaultProfilePath} = await import(pathToFileURL(path.join(__dirname, "engine/profile.js")).href);
  const {privateActions} = await import(pathToFileURL(path.join(__dirname,"engine/private-state.js")).href);
  const {decodeMemoryMarkdown} = await import(pathToFileURL(path.join(__dirname,"engine/markdown-memory.js")).href);
  const {withWorktreeRun,worktreeActions} = await import(pathToFileURL(path.join(__dirname, "engine/worktrees.js")).href);
  const {selectionFromPreview,reviewImage,readImage} = await import(pathToFileURL(path.join(__dirname, "engine/attachments.js")).href);
  const {readTextPage} = await import(pathToFileURL(path.join(__dirname,"engine/text-file.js")).href);
  const {conversationFileLocation,checkConversationFile,isConversationDocument} = await import(pathToFileURL(path.join(__dirname,"engine/conversation-file.js")).href);
  ipcMain.handle("codefactory:conversation-file",async (event,request) => {
    const chat = fromChat(event), workspace = publishedWorkspace(chat);
    if (!chat) return;
    const ticket = chat.documentRequest = Symbol();
    function checkScope() {
      if (chat.contents.isDestroyed() || chat.documentRequest !== ticket || request?.workspaceKey !== chat.workspaceKey || publishedWorkspace(chat) !== workspace)
        throw Error("The workspace changed. Open the link again.");
    }
    checkScope();
    const target = conversationFileLocation(workspace,request);
    const document = /\.pdf$/i.test(target.file);
    if (target.relative !== undefined) {
      const [found] = await resolveLocations(workspace,[target.relative]);
      checkScope();
      if (!found) throw Error("This workspace file is unavailable.");
      if (!document) return {relative:found[1],line:target.line};
    } else {
      const {response} = await dialog.showMessageBox(chat.win,{type:"question",message:"Open this local file?",
        detail:target.file,buttons:["Open","Cancel"],defaultId:0,cancelId:1});
      checkScope();
      if (response !== 0) return;
    }
    const stat = await checkConversationFile(target);
    checkScope();
    if (document) {
      if (!await isConversationDocument(target.file,stat)) {
        checkScope();
        shell.showItemInFolder(target.file);
        return;
      }
      checkScope();
      const error = await shell.openPath(target.file);
      if (error) throw Error(error);
      return;
    }
    try {
      const root = path.dirname(target.file);
      const result = await previewForDisplay(root,path.basename(target.file),target.line,readTextPage);
      checkScope();
      chat.linkedDocument = displayDocument(root,result,false);
      return {file:target.file,text:result.text,firstLine:result.firstLine || 1,truncated:result.truncated,display:chat.linkedDocument?.display};
    } catch (error) {
      if (!error.message.includes("UTF-8 text files only")) throw error;
      checkScope();
      shell.showItemInFolder(target.file);
    }
  });
  const {searchWorkspace} = await import(pathToFileURL(path.join(__dirname,"engine/search.js")).href);
  const {replySearchBlocks} = require("./media/markdown.js");
  const {dataHome,listSessions,searchSessions:searchStoredSessions,organizeSession,withSessionMetadata,readManifest,readHistoryPage,renamedConversationTitle,acknowledgeAttention,withSession} = await import(pathToFileURL(path.join(__dirname, "engine/sessions.js")).href);
  const searchSessions=(home,workspace,query,signal,options)=>
    searchStoredSessions(home,workspace,query,signal,{...options,replyBlocks:replySearchBlocks});
  const {exportConversation,inspectConversation} = await import(pathToFileURL(path.join(__dirname,"engine/transcript.js")).href);
  const {createProjectConversation,selectedProjectRoots} = await import(pathToFileURL(path.join(__dirname,"engine/project-context.js")).href);
  const {setWorkspaceStorageAliases,projectRootPaths} = await import(pathToFileURL(path.join(__dirname,"engine/workspace-storage.js")).href);
  const {outsideWorkspace} = await import(pathToFileURL(path.join(__dirname,"engine/private-directory.js")).href);
  function bindFolderIdentities(project) {
    setWorkspaceStorageAliases(projectHome(dataHome(),project),project.folderIdentities);
  }
  for (const project of settings.projects || []) bindFolderIdentities(project);
  const {listProjectDiffs,listProjectDiffGroups,readProjectDiff,projectDiffHunks,matchProjectHunk} =
    await import(pathToFileURL(path.join(__dirname,"engine/git-review.js")).href);
  const {changedFilesInChat,recordedFileAtTurn} = await import(pathToFileURL(path.join(__dirname,"engine/history.js")).href);
  const {conversationDialogue,reviewResultPreview} = await import(pathToFileURL(path.join(__dirname,"engine/history.js")).href);
  const { createChatHost } = await import(pathToFileURL(path.join(__dirname, "host.mjs")).href);
  const { attachmentNames } = await import(pathToFileURL(path.join(__dirname, "context-panel.mjs")).href);
  const workspaceMentions = await import(pathToFileURL(path.join(__dirname,"engine/workspace-mentions.js")).href);
  const {draftAttachmentStore} = await import(pathToFileURL(path.join(__dirname,"engine/draft-attachments.js")).href);
  const primaryAttachments = draftAttachmentStore(data);
  function standaloneFolders() {
    const folders = [];
    const candidates = [...(settings.standaloneWorkspaces || []), ...(settings.recentWorkspaces || []),
      settings.workspace, ...Object.keys(settings.selectedSessions || {}), ...Object.keys(settings.taskTrees || {}),
      ...Array.from(conversations.values(),chat => !chat.projectId() && chat.workspace())];
    for (const dir of candidates) {
      if (typeof dir === "string" && path.isAbsolute(dir) && !dir.includes("\0") &&
          !folders.some(folder => sameFolder(folder,dir))) folders.push(dir);
    }
    return folders;
  }
  async function sidebarConversationLocation(target) {
    const project = target.projectId == null ? null : projectById(settings,target.projectId);
    const folders = project?.folders || standaloneFolders();
    const folder = typeof target.folder === "string" && path.isAbsolute(target.folder) &&
      folders.find(dir => sameFolder(dir,target.folder));
    if (!folder) throw Error("Choose a folder shown in the sidebar.");
    const home = projectHome(dataHome(),project);
    let workspace = folder;
    if (target.treeId != null) {
      const trees = await worktreeActions({home}).worktrees({workspace});
      const tree = trees.find(item => item.id === target.treeId);
      if (!tree) throw Error("This worktree is no longer available.");
      workspace = tree.workspace;
    }
    return {home,workspace};
  }
  async function physicalWorkspace(dir) {
    if (!dir) return;
    const resolved = await fs.realpath(dir).catch(error => {
      if (!["ENOENT","ENOTDIR","EACCES","EPERM"].includes(error.code)) throw error;
    });
    return process.platform === "win32" ? resolved?.toLowerCase() : resolved;
  }
  async function sidebarLocations(project,onUnavailable) {
    const home = projectHome(dataHome(),project);
    const {worktrees} = worktreeActions({home});
    const {locations,missing} = await projectLocations(project || {folders:standaloneFolders()},onUnavailable
      ? async input => {
        try { return await worktrees(input); }
        catch { onUnavailable(input.workspace+" (worktrees unavailable)"); return []; }
      } : worktrees);
    // Older selection tables can contain both a checkout and its managed worktree.
    // Keep the source folder + worktree identifier as the navigation target.
    const byWorkspace = new Map();
    const keys = await Promise.all(locations.map(loc => physicalWorkspace(loc.workspace)));
    for (const [index,loc] of locations.entries()) {
      const key = keys[index];
      if (!key) onUnavailable?.(loc.workspace);
      if (key && (!byWorkspace.has(key) || (loc.treeId && !sameFolder(loc.folder,loc.workspace))))
        byWorkspace.set(key,{...loc,physical:key});
    }
    return {locations:[...byWorkspace.values()],missing};
  }
  // Match a stored source against known workspaces only. Folder captions and
  // user-edited Markdown metadata are not file paths or navigation authority.
  async function openNoteSource(chat,source) {
    const {sessionId,index,location}=source;
    if (typeof sessionId!=="string" || !Number.isSafeInteger(index) || index<0 || typeof location!=="string")
      throw Error("The note has no valid source turn.");
    const key=chat.workspaceKey;
    const projects=[null,...(settings.projects || [])];
    projects.sort((a,b)=>Number(b?.id===chat.projectId())-Number(a?.id===chat.projectId()));
    for (const project of projects) {
      const home=projectHome(dataHome(),project);
      const {memoryLocation}=privateActions({home,config:{}});
      const {locations}=await sidebarLocations(project,()=>{});
      const origin=locations.find(row=>memoryLocation(row.workspace)===location);
      if (!origin) continue;
      const {folder,treeId,workspace}=origin;
      const page=await readHistoryPage(home,{workspace,sessionId,before:index+1,limit:1}).catch(()=>null);
      if (page?.entries[0]?.index!==index || page.entries[0].role!=="user")
        throw Error("The original conversation or turn is no longer available.");
      if (chat.workspaceKey!==key) throw Error("The workspace changed. Reopen Memory.");
      await navigateSavedConversation(chat,{type:project ? "openProject" : "openSidebarConversation",
        id:project?.id,folder,treeId,sessionId,focusIndex:index,openInTab:true});
      return;
    }
    throw Error("Source folder unavailable. Reconnect "+source.folder+" in its original project to open this turn.");
  }
  async function sidebarGroup(project) {
    const home = projectHome(dataHome(),project);
    const {locations,missing} = await sidebarLocations(project);
    let unreadable = 0;
    const sessions = await projectSessions(project,home,(h,w) => listSessions(h,w,undefined,true,undefined,{
      includeArchived:true,onInvalidSession:() => { unreadable++; }
    }),undefined,locations);
    return {id:project?.id ?? null,name:project?.name,missing,sessions,locations,home,unreadable};
  }
  function chatLocation(chat) {
    const tree = chat.host.activeTree();
    return {folder:chat.workspace(),...(tree && {treeId:tree.id,treeLabel:tree.branch || tree.title || path.basename(tree.workspace)})};
  }
  async function multiFolderDraft(project,folder,request) {
    if (request.readFolders === undefined) return;
    if (!request.newChat || request.sessionId || request.treeId || !Array.isArray(request.readFolders) ||
        !request.readFolders.length || request.readFolders.some(dir => dir===folder || !project.folders.includes(dir)))
      throw Error("Choose additional folders from this project for a new conversation.");
    return createProjectConversation({home:projectHome(dataHome(),project),
      preferencesHome:dataHome(),workspace:folder,folders:request.readFolders});
  }
  async function openDraftTab(origin,request) {
    if (request.workspaceKey && request.workspaceKey !== origin.workspaceKey) return;
    if (request.type === "new") {
      const folder = origin.workspace();
      if (origin.projectId() && folder) await save(s => standaloneHistory(s,folder));
      return openConversation(folder,true,undefined,origin.projectId() ? {} : chatLocation(origin),origin.win);
    }
    const project = projectById(settings,request.id);
    const folder = await availableFolder(project,request.folder);
    if (!folder) throw Error("Reconnect this project folder before opening a conversation.");
    const sessionId = await multiFolderDraft(project,folder,request);
    return openConversation(folder,true,project.id,{sessionId},origin.win);
  }
  function recentFolders(saved, current) {
    const recent = [];
    for (const dir of [current, saved.workspace, ...(Array.isArray(saved.recentWorkspaces) ? saved.recentWorkspaces : [])]) {
      if (typeof dir === "string" && path.isAbsolute(dir) && !recent.some(item => sameFolder(item,dir))) recent.push(dir);
    }
    return recent.slice(0,8);
  }
  function standaloneHistory(saved,folder) {
    return {standaloneWorkspaces:[...new Set([...(saved.standaloneWorkspaces || []),folder])],
      recentWorkspaces:recentFolders(saved,folder)};
  }
  const rowKey = (projectId,physical,id) => JSON.stringify([projectId,physical,id]);
  let sidebarRead;
  function sidebarGroups() {
    // Share the scan across simultaneous Chats and Projects pane refreshes.
    if (!sidebarRead) {
      const read = Promise.all([null,...(settings.projects || [])].map(sidebarGroup)).finally(() => {
        if (sidebarRead === read) sidebarRead = undefined;
      });
      sidebarRead = read;
    }
    return sidebarRead;
  }
  ipcMain.handle("codefactory:sidebar-conversations",async event => {
    const origin = fromChat(event);
    if (!origin) throw Error("Open a Desktop window to view conversations.");
    const workspaceKey = origin.workspaceKey, projectId = origin.publishedProject ?? null;
    const peers = [...conversations.values()];
    const [groups,roots] = await Promise.all([sidebarGroups(),Promise.all(peers.map(chat =>
      physicalWorkspace(chat === origin ? origin.publishedRoot : publishedWorkspace(chat))))]);
    const saved = new Map();
    const current = roots[peers.indexOf(origin)];
    const parked=new Map(), localTabs=tabsIn(origin.win);
    const filingKey=({projectId,folder,treeId,sessionId})=>JSON.stringify([projectId,folder,treeId,sessionId]);
    origin.sidebarDrafts=new Map();
    for (const [index,tab] of localTabs.entries()) {
      if (tab===origin || !tab.parkedDraftKeys?.length) continue;
      const candidates=draftCandidates(tab,groups);
      for (const key of tab.parkedDraftKeys) {
        const entry=candidates.get(key);
        if (!entry?.sessionId || tab.draftKey===key) continue;
        const id=tab.contents.id, targetId="parked/"+id+"/"+key;
        origin.sidebarDrafts.set(targetId,{...entry,key,owner:id});
        parked.set(filingKey(entry),{id,number:index+1,targetId});
      }
    }
    const archived = [];
    const [standalone,...projects] = groups.map(group => ({id:group.id,name:group.name,missing:group.missing,sessions:group.sessions.flatMap(({physical,...session}) => {
      const row = {...withReadState(session,group.id),projectId:group.id,currentWorkspace:group.id === projectId &&
        current === physical};
      if (row.archived) {
        archived.push({...row,projectName:group.name});
        return [];
      }
      row.draftTab=parked.get(filingKey(row));
      saved.set(rowKey(group.id,physical,row.sessionId),row);
      return [row];
    })}));
    const active = new Map();
    let tabsChanged = false;
    for (const [index,chat] of peers.entries()) {
      if (chat.win.isDestroyed()) continue;
      const location = {...chatLocation(chat),projectId:chat.projectId() ?? null,sessionId:chat.host.activeSession({includeRunning:true})};
      const key = rowKey(location.projectId,roots[index],location.sessionId), row = saved.get(key);
      if (!row && !chat.attention) continue;
      if (row) {
        row.open = true;
        if (chat.win===origin?.win && chat!==origin) row.openTab={id:chat.contents.id,number:tabsIn(chat.win).indexOf(chat)+1};
        // Reuse the sidebar's saved outcome and review marker. Plain history
        // snapshots only carry titles and cannot distinguish these states.
        const key = replyKey(location.projectId,location,location.sessionId);
        const {outcome,reviewed} = row;
        const previous = chat.tabResult;
        if (previous?.key !== key || previous.outcome !== outcome || previous.reviewed !== reviewed) {
          chat.tabResult = {key,outcome,reviewed};
          tabsChanged = true;
        }
      }
      if (row && chat.attention) row.status = chat.attention.status;
      if (row && chat.hasDraft) {
        row.hasDraft = true;
        if (chat!==origin && chat.win===origin?.win)
          row.draftTab={id:chat.contents.id,number:tabsIn(chat.win).indexOf(chat)+1};
      }
      const activeKey = row ? key : chat.contents.id;
      const previous = active.get(activeKey);
      // When two windows show the same chat, focus the one running the turn.
      // Among idle windows, prefer the one whose sidebar was clicked.
      if (previous && !chat.attention && (previous.status !== "Open" || chat !== origin)) continue;
      if (row) row.currentWindow = chat === origin;
      active.set(activeKey,{...location,...row,sessionId:row?.sessionId,windowId:chat.contents.id,currentWindow:chat === origin,
        title:row?.title || chat.attention?.title || "New conversation",status:chat.attention?.status || "Open"});
    }
    if (tabsChanged) publishTabs();
    const unreadable = groups.reduce((count,group) => count + group.unreadable,0);
    return {workspaceKey,unassigned:standalone.sessions,projects,active:[...active.values()],archived,unreadable};
  });
  // Read other composers only on an explicit All open tabs request. Responses
  // are scoped to one window and ticket, never copied into another draft store.
  const pendingDrafts=new Map();
  ipcMain.on("codefactory:tab-drafts",(event,ticket,rows)=>{
    const request=pendingDrafts.get(ticket);
    if (request && request.owner===fromChat(event)) request.finish(rows);
  });
  function readTabDrafts(owner,search) {
    return new Promise((resolve,reject)=>{
      const ticket=randomUUID();
      const timeout=setTimeout(()=>finish(),4000);
      function finish(rows) {
        clearTimeout(timeout);
        pendingDrafts.delete(ticket);
        if (Array.isArray(rows)) resolve(rows);
        else reject(Error("A tab could not share its drafts. Try All open tabs again."));
      }
      pendingDrafts.set(ticket,{owner,finish});
      owner.send({type:"requestTabDrafts",ticket,search});
    });
  }
  const pendingPrompts = new Map();
  function offerPeerPrompt(delivery) {
    const {owner,row,signal} = delivery;
    if (delivery.offered || owner.initialSession || signal.aborted) return;
    if (owner.closingSavedTab || owner.host.activeSession({includeRunning:true}) !== row.sessionId ||
        owner.sessionHome() !== row.home || owner.projectId() !== (row.projectId ?? undefined) ||
        !sameFolder(owner.workspace(),row.folder) || owner.host.activeTree()?.id !== row.treeId) {
      delivery.finish("The recipient conversation changed before delivery.");
      return;
    }
    delivery.offered = true;
    owner.send({type:"peerPrompt",id:delivery.id,draftKey:owner.workspaceKey+"."+row.sessionId,
      prompt:delivery.prompt,expires:delivery.expires});
  }
  async function queuePeerPrompt(origin,row,prompt,signal) {
    const owner = await navigateSavedConversation(origin,{type:row.projectId ? "openProject" : "openSidebarConversation",
      id:row.projectId,folder:row.folder,treeId:row.treeId,sessionId:row.sessionId,openInTab:true});
    signal.throwIfAborted();
    if (!owner || owner.contents.isDestroyed()) throw Error("The recipient tab has closed.");
    return new Promise((resolve,reject)=>{
      const id = randomUUID(), expires = Date.now()+30000;
      const timer = setTimeout(()=>finish("Delivery was not confirmed. Check the recipient chat before trying again."),30000);
      const closed = ()=>finish("The recipient tab closed before confirming delivery.");
      const aborted = ()=>finish("Delivery was interrupted. Check the recipient chat.");
      function finish(error) {
        clearTimeout(timer);
        signal.removeEventListener("abort",aborted);
        owner.contents.removeListener("destroyed",closed);
        pendingPrompts.delete(id);
        if (error) reject(Error(error));
        else resolve({queued:true,conversation:row.title});
      }
      const delivery = {id,owner,row,prompt,signal,expires,finish};
      pendingPrompts.set(id,delivery);
      signal.addEventListener("abort",aborted,{once:true});
      owner.contents.once("destroyed",closed);
      offerPeerPrompt(delivery);
    });
  }
  async function savedConversation(conversation,origin) {
    const groups = await sidebarGroups();
    const rows = groups.flatMap(group=>group.sessions.filter(row=>(origin || !row.archived) && !row.firstDraft && !row.promptDraft)
      .map(row=>({...row,home:group.home,projectId:group.id,project:group.name})));
    const needle = conversation.toLowerCase();
    const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(needle);
    const exact = rows.filter(row=>id ? row.sessionId.toLowerCase() === needle : row.title.toLowerCase() === needle);
    const matches = id || exact.length ? exact : rows.filter(row=>row.title.toLowerCase().includes(needle));
    if (origin && matches.length>1) {
      const {folder,treeId}=chatLocation(origin);
      const current=matches.find(row=>row.home===origin.sessionHome() && sameFolder(row.folder,folder) && row.treeId===treeId);
      if (current) return current;
    }
    if (matches.length !== 1) throw Error(matches.length ? "Multiple chats match. Ask for the exact title or conversation ID." : "No saved chat matches that title or ID.");
    return matches[0];
  }
  async function peerConversation(origin,request,signal,approve) {
    const {conversation,sessionId,prompt,before} = request;
    const row=await savedConversation(conversation);
    if (row.home === origin.sessionHome() && row.sessionId === sessionId) throw Error("Choose a different conversation.");
    signal.throwIfAborted();
    const target = {conversation:row.title,project:row.project,folder:row.folder,worktree:row.treeLabel,sessionId:row.sessionId};
    const approved = await approve(prompt === undefined ? "Read messages from this conversation?" : "Send this prompt to the conversation?",
      {...target,...(prompt === undefined ? {before} : {prompt})});
    signal.throwIfAborted();
    if (!approved) throw Error("The user declined the conversation request.");
    const {home,workspace} = await sidebarConversationLocation(row);
    if (home !== row.home || !sameFolder(await fs.realpath(workspace),row.physical) ||
        !(await listSessions(home,workspace,signal)).some(item=>item.sessionId===row.sessionId && !item.firstDraft))
      throw Error("The recipient conversation changed. Select it again.");
    signal.throwIfAborted();
    if (prompt !== undefined) return queuePeerPrompt(origin,row,prompt,signal);
    return {conversation:row.title,...await conversationDialogue(home,await readManifest(home,workspace,row.sessionId),before,signal)};
  }
  function draftCandidates(chat,groups) {
    const candidates = new Map();
    for (const group of groups) {
      const project = group.id && projectById(settings,group.id);
      const roots = new Map();
      for (const {workspace,physical,folder,treeId,treeLabel} of group.locations) {
        const hash = createHash("sha256").update(workspaceIdentity(project,workspace)).digest("hex");
        const info = {workspace,projectId:group.id,projectName:group.name,folder,treeId,treeLabel};
        roots.set(physical,{info,hash});
        const promptId = chat.secondary ? chat.newDraftIds.get(hash) : settings.promptDrafts?.[hash];
        candidates.set(hash+"."+(promptId || "new"),{...info,first:true});
      }
      for (const row of group.sessions) {
        if (row.archived) continue;
        const {info,hash} = roots.get(row.physical);
        candidates.set(hash+"."+row.sessionId,{...info,title:row.title,sessionId:row.sessionId,first:!!row.firstDraft});
      }
    }
    return candidates;
  }
  // Keep the search in this window only. Never persist search text to disk.
  const draftViews=new WeakMap();
  ipcMain.handle("codefactory:draft-view",(event,view)=>{
    const win=fromChat(event)?.win;
    if (!win) return;
    if (view && typeof view.query==="string" && typeof view.all==="boolean")
      draftViews.set(win,{query:view.query,all:view.all});
    return draftViews.get(win);
  });
  // A comparison can request bounded text from an existing draft in this window.
  // Never read from the paths supplied by the UI or open the live source files.
  function draftFileRevision(item) {
    if (!item || item.kind==="missing" || !(item.bytes || typeof item.text==="string")) return;
    return createHash("sha256").update(item.bytes || item.text).digest("hex");
  }
  ipcMain.handle("codefactory:draft-snapshots",async (event,key,tab)=>{
    const origin=fromChat(event);
    if (!origin || !Number.isSafeInteger(tab)) return [];
    const owner=tabsIn(origin.win)[tab-1];
    if (!owner) return [];
    const entry=draftCandidates(owner,await sidebarGroups()).get(key);
    if (!entry || !conversations.has(owner.contents)) return [];
    const items=owner.host.draftSnapshots(key) || (!owner.secondary && await primaryAttachments.load(key,entry.workspace));
    if (!items) return [];
    return [...items].map(([id,item])=>[id,!draftFileRevision(item) ? null :
      {text:item.text?.slice(0,8000) ?? "Image snapshot",truncated:item.text?.length>8000,revision:draftFileRevision(item)}]);
  });
  ipcMain.handle("codefactory:check-draft-destinations",async (event,keys)=>{
    const chat=fromChat(event);
    if (!chat?.secondary || !Array.isArray(keys)) throw Error("Open a private tab to compare drafts.");
    const candidates=draftCandidates(chat,await sidebarGroups());
    const selected=new Map([...new Set(keys)].filter(key=>candidates.has(key)).map(key=>[key,candidates.get(key)]));
    const saved=await primaryAttachments.summaries(selected,false);
    return [...selected].map(([key,row])=>{
      const active=!!row.sessionId && [...conversations.values()].some(other=>other!==chat && other.draftKey===key);
      return [key,{active,folder:row.folder,projectName:row.projectName,treeLabel:row.treeLabel,
        tab:tabsIn(chat.win).findIndex(tab=>!tab.secondary)+1,sourceTab:tabsIn(chat.win).indexOf(chat)+1,
        ...(row.sessionId && saved.get(key))}];
    });
  });
  ipcMain.handle("codefactory:save-private-draft",async (event,key,composer,copyName)=>{
    const chat=fromChat(event);
    if (!chat?.secondary || chat!==activeByWindow.get(chat.win) || chat.host.isRunning())
      throw Error("Return to an idle tab before saving its drafts.");
    const entry=draftCandidates(chat,await sidebarGroups()).get(key);
    if (!entry || !composer || !["text","pastes","mentions","model","pending","queuePaused","queueEdit"]
      .every(name=>typeof composer[name]==="string" && composer[name].length<=2000000) || !["","1"].includes(composer.queuePaused) || !["","1",undefined].includes(composer.sideQuestion))
      throw Error("This draft cannot be saved. Return to its conversation and try again.");
    if (copyName!==undefined) {
      if (!entry.sessionId || typeof copyName!=="string" || !copyName.trim() || copyName.length>100 || /[\r\n]/.test(copyName) || copyName.trim()===entry.title)
        throw Error("Choose a different name for the separate draft.");
      if (composer.pending && composer.pending!=="[]" || composer.queueEdit)
        throw Error("Resolve queued messages before creating a separate copy.");
    }
    for (const other of conversations.values()) {
      if (!copyName && entry.sessionId && other!==chat && other.draftKey===key)
        throw Error("This conversation is open in another tab. Keep editing to preserve both drafts.");
    }
    const {combineFiles,...draft}=composer;
    let snapshots;
    if (combineFiles!==undefined) {
      if (!copyName || !Array.isArray(combineFiles) || combineFiles.length>8) throw Error("Choose up to eight attachments.");
      snapshots=new Map();
      const sources=new Map(), tabs=tabsIn(chat.win);
      let bytes=0;
      for (const {tab,id,revision} of combineFiles) {
        const owner=Number.isSafeInteger(tab) && tabs[tab-1];
        if (!owner || !conversations.has(owner.contents)) throw Error("Reopen the comparison to refresh the source tabs.");
        if (!sources.has(owner)) sources.set(owner,owner.host.draftSnapshots(key) ||
          (!owner.secondary && await primaryAttachments.load(key,entry.workspace)));
        const item=sources.get(owner)?.get?.(id);
        if (!revision || draftFileRevision(item)!==revision) throw Error("An attachment changed. Reopen the comparison.");
        bytes+=item.bytes?.length || 0;
        if (bytes>8*1024*1024) throw Error("The attached images exceed 8 MiB.");
        snapshots.set(randomUUID(),item);
      }
    }
    const saved=await trackAction("closeSavedConversationTab",chat.host.savePrivateDraft(key,{...entry,snapshots,copyName:copyName?.trim()},draft),chat.win);
    if (!entry.sessionId) chat.newDraftIds.delete(key.split(".")[0]);
    for (const other of conversations.values()) {
      other.send({type:"savedTabDraft",...saved});
      if ((!entry.sessionId || copyName) && other.workspaceKey===key.split(".")[0]) void other.refreshHistory();
    }
    if (!entry.sessionId || copyName) announceProjectHistory(entry.projectId,true);
    return {draftKey:saved.draftKey,revision:saved.revision};
  });
  ipcMain.handle("codefactory:list-drafts",async (event,keys,allTabs,search) => {
    const chat=fromChat(event);
    if (!chat || !Array.isArray(keys)) throw Error("Open a Desktop tab to find drafts.");
    const all=allTabs===true;
    const tabs=all ? tabsIn(chat.win) : [chat];
    const primary=tabs.find(tab=>!tab.secondary) || chat;
    // A live search may finish while an earlier matching preview is open.
    // Reuse a target only for the same tab, draft and optional edited turn.
    const request=chat.draftTargetRequest=Symbol();
    const previous=new Map(), targets=new Map();
    const identity=(owner,key,editIndex)=>JSON.stringify([owner,key,editIndex]);
    if (all) for (const [id,target] of chat.draftTargets || []) {
      if (id!==target.key) previous.set(identity(target.owner,target.key,target.editIndex),id);
    }
    const targetFor=(owner,key,editIndex)=>previous.get(identity(owner,key,editIndex)) || randomUUID();
    const groups=await sidebarGroups();
    const drafts=await Promise.all(tabs.map(async (owner,index)=>{
      const remote=chat!==owner;
      const local=new Map(remote ? await readTabDrafts(owner,search) : keys.map(key=>[key,{}]));
      const candidates=draftCandidates(owner,groups);
      // Include saved handoffs once, even when multiple tabs see them.
      const saved=owner===primary ? await primaryAttachments.summaries(candidates,owner.secondary) : new Map();
      const rows=[];
      for (const [key,{workspace,...entry}] of candidates) {
        if (!local.has(key) && !saved.has(key)) continue;
        const targetId=all ? targetFor(owner.contents.id,key) : key;
        targets.set(targetId,{...entry,key,owner:owner.contents.id});
        const {files=[],text="",edited=0}=saved.get(key) || {};
        const names=attachmentNames(files), snapshot=local.get(key);
        for (const edit of snapshot?.edits || []) {
          if (!Number.isSafeInteger(edit.messageIndex)) continue;
          const targetId=targetFor(owner.contents.id,key,edit.messageIndex);
          targets.set(targetId,{...entry,key,owner:owner.contents.id,editIndex:edit.messageIndex});
          rows.push({...entry,key,targetId,remote,tab:index+1,edit,private:!edit.saved,edited:edit.edited || 0,files:[],text:""});
        }
        rows.push({...entry,key,targetId,remote,tab:all ? index+1 : undefined,ownerTab:tabsIn(chat.win).indexOf(owner)+1,
          pendingMentions:snapshot?.pendingMentions,copyKey:snapshot?.copyKey,sideQuestion:!!(snapshot?.sideQuestion || saved.get(key)?.sideQuestion==="1"),
          revision:snapshot?.revision || (!snapshot?.text && !snapshot?.files && saved.get(key)?.revision),
          private:owner.secondary && !!snapshot && !snapshot.saved,queued:!!(snapshot?.queued || saved.get(key)?.queued),
          text:snapshot?.text || text,edited:Math.max(snapshot?.edited || 0,edited),
          files:snapshot?.files || files.map((file,i)=>({id:file.id,name:names[i],range:file.range,path:file.sourcePath}))});
      }
      return rows;
    }));
    if (request===chat.draftTargetRequest) chat.draftTargets=targets;
    return drafts.flat();
  });
  ipcMain.handle("codefactory:resume-draft",async (event,targetId,match) => {
    const origin=fromChat(event), target=origin?.draftTargets?.get(targetId) || origin?.sidebarDrafts?.get(targetId);
    const chat=target && tabsIn(origin.win).find(tab=>tab.contents.id===target.owner);
    if (!chat) throw Error("This tab or draft is no longer available. Reopen Drafts.");
    const {folder,treeId,projectId,sessionId,key}=target;
    // The composer belongs to this tab. The normal conversation switcher
    // may redirect to a different open tab with its own private composer.
    if (chat.draftKey!==key) {
      if (chat.host.isRunning()) throw Error("Wait for this turn to finish before switching drafts in this tab.");
      await trackAction("resumeDraft",chat.host.handle({type:projectId ? "openProject" : "openSidebarConversation",
        id:projectId,folder,treeId,sessionId,newChat:!sessionId,workspaceKey:chat.workspaceKey}));
      if (chat.draftKey!==key) throw Error("This draft is unavailable. Reopen Drafts to refresh the list.");
    }
    if (chat!==origin && conversations.has(chat.contents)) {
      focusChat(chat);
      chat.send({type:"focusDraft",draftKey:key,match,editIndex:target.editIndex});
    }
  });
  function layoutActiveTab(win) {
    const activeTab = activeByWindow.get(win);
    if (!activeTab?.view || activeTab.win.isMinimized()) return;
    const [width,height] = activeTab.win.getContentSize();
    activeTab.view.setBounds({x:0,y:0,width,height});
  }
  function focusChat(chat) {
    const activeTab = activeByWindow.get(chat.win);
    if (chat.win.isMinimized()) chat.win.restore();
    if (activeTab !== chat) {
      if (activeTab) {
        for (const review of activeTab.reviews) review.hide();
        activeTab.browser.setActive(false);
        if (activeTab.view) chat.win.contentView.removeChildView(activeTab.view);
      }
      activeByWindow.set(chat.win,chat);
      chat.win.setTitle(chat.conversationTitle());
      if (chat.view) {
        chat.win.contentView.addChildView(chat.view);
        layoutActiveTab(chat.win);
      }
      chat.browser.setActive(true);
      publishTabs();
    }
    chat.win.show();
    for (const review of chat.reviews) review.show();
    const child = chat.win.getChildWindows().find(child => child.isVisible());
    if (child) child.focus();
    else chat.contents.focus();
    chat.send({type:"showConversationTab"});
    void chat.refreshHistory();
  }
  function closeTab(chat,sessionId=chat.tabSessionId,discarded=false,batchSize=1) {
    const location = chatLocation(chat), projectId = chat.projectId();
    if (location.folder && (sessionId || (!chat.secondary && chat.hasDraft))) {
      const key = replyKey(projectId,location,sessionId);
      const history = (closedTabs.get(chat.win) || []).filter(entry=>entry.key!==key);
      if (!discarded) history.push({key,projectId,folder:location.folder,treeId:location.treeId,sessionId,primary:!chat.secondary,
        id:randomUUID(),tree:location.treeLabel,title:chat.title || chat.draftTitle || (sessionId ? "Untitled conversation" : "Unsent draft")});
      closedTabs.set(chat.win,history.slice(-Math.max(12,batchSize)));
    }
    if (chat === activeByWindow.get(chat.win)) {
      const tabs = tabsIn(chat.win), index = tabs.indexOf(chat);
      focusChat(tabs[index+1] || tabs[index-1]);
    }
    chat.dispose();
    if (chat.view) chat.contents.close();
    else void chat.contents.loadURL("about:blank").catch(() => {});
  }
  async function reopenTab(origin,target) {
    const {projectId,folder,treeId,sessionId} = target;
    // Only the main tab can restore its own auto-saved, unsent first message.
    const primary = target.primary && ![...conversations.values()].some(chat=>!chat.secondary);
    if (!sessionId) {
      if (!primary) throw Error("Open this draft from Drafts in the main tab.");
      await sidebarConversationLocation(target);
      return openConversation(folder,false,projectId,{treeId},origin.win);
    }
    const chat = await navigateSavedConversation(origin,{
      type:projectId ? "openProject" : "openSidebarConversation",id:projectId,folder,treeId,sessionId,openInTab:true
    },primary);
    await readOpenedChat(chat,sessionId);
  }
  const openingConversations = new Map();
  function showRowAction(chat,{action,workspace,sessionId,removalDecision}) {
    const currentWorkspace = publishedWorkspace(chat);
    if (!currentWorkspace || chat.host.activeSession() !== sessionId || !sameFolder(currentWorkspace,workspace))
      throw Error("The selected conversation changed.");
    if (["remove","archivePrompt","deletePrompt"].includes(action) && chat.host.isRunning())
      throw Error("Finish or stop the turn before archiving or deleting this conversation.");
    if (["fork","forkLatest"].includes(action) && chat.host.isRunning())
      throw Error("Finish or stop the turn before forking this conversation.");
    chat.send({type:"showRowAction",action,sessionId,removalDecision,workspaceKey:chat.workspaceKey});
  }
  async function navigateSavedConversation(origin,request,restorePrimary=false) {
    if (request.workspaceKey && request.workspaceKey !== origin.workspaceKey) return;
    if (request.type === "openConversationReference") {
      const row=await savedConversation(request.sessionId,origin);
      if (request.workspaceKey !== origin.workspaceKey) return;
      // Archived chats are excluded from normal resume. Follow their links
      // in the read-only reader without changing the current conversation.
      if (row.archived) {
        const {sessionId,title,projectId,project,folder,treeId,treeLabel}=row;
        origin.send({type:"showArchivedReference",workspaceKey:request.workspaceKey,
          group:{sessionId,title,projectId,projectName:project,folder,treeId,treeLabel,focusIndex:request.focusIndex}});
        return;
      }
      request={...request,type:row.projectId ? "openProject" : "openSidebarConversation",
        id:row.projectId,folder:row.folder,treeId:row.treeId};
    }
    const local = request.type === "resume";
    const projectId = local ? origin.projectId() : request.type === "openProject" ? request.id : undefined;
    const {folder,treeId} = local ? chatLocation(origin) : request;
    if (request.focusUnread) {
      // Resolve the reply at navigation time. Mark as unread can also refer
      // to a saved conversation with no assistant message.
      const index = settings.unreadReplies?.[replyKey(projectId,{folder,treeId},request.sessionId)];
      if (Number.isSafeInteger(index)) request = {...request,focusIndex:index};
    }
    const {sessionId,focusIndex,focusText} = request;
    if (!folder || typeof folder !== "string") throw Error("Choose a folder shown in the sidebar.");
    const busy = origin.host.isRunning();
    // Each Desktop window owns its streaming host, Stop control and approval dialogs.
    // Return to that window when selecting a live chat from elsewhere.
    const matches = [...conversations.values()].filter(chat =>
      !chat.win.isDestroyed() && chat.workspace() && sameFolder(chat.workspace(),folder) &&
      chat.projectId() === projectId && (chat.host.activeTree()?.id ?? chat.initialSession?.treeId) === treeId &&
      (chat.host.activeSession({includeRunning:true}) ?? chat.initialSession?.sessionId) === sessionId);
    const peer = matches.find(chat => chat.host.isRunning()) || matches.find(chat => chat === origin) ||
      matches.find(chat => chat.win === origin.win) || matches[0];
    if (request.reviewAdvance && (busy || peer?.host.isRunning()))
      throw Error("Chat activity changed. Choose the next result in Review.");
    if (peer && (peer !== origin || busy || request.openInTab)) {
      peer.send({type:"showAttentionConversation",reviewAdvance:request.reviewAdvance});
      focusChat(peer);
      if (Number.isSafeInteger(focusIndex) && !peer.host.isRunning()) {
        peer.sidebarSearchRequest=request;
        await peer.host.handle({type:"resume",sessionId,focusIndex,focusText});
      }
      return peer;
    }
    if (!busy && !request.openInTab) {
      origin.send({type:"showConversationTab"});
      origin.sidebarSearchRequest=request;
      await origin.host.handle(request);
      return origin;
    }
    const target = {projectId,folder,treeId,sessionId,focusIndex,focusText,searchContext:request.searchContext};
    const key = JSON.stringify([projectId,folder,treeId,sessionId]);
    if (openingConversations.has(key)) return openingConversations.get(key);
    const open = async () => {
      const {home,workspace} = await sidebarConversationLocation(target);
      if (!(await listSessions(home,workspace)).some(row => row.sessionId === sessionId))
        throw Error("This conversation is no longer available in the selected folder.");
      return openConversation(folder,!restorePrimary,projectId,target,origin.win);
    };
    const pending = open().finally(() => openingConversations.delete(key));
    openingConversations.set(key,pending);
    return pending;
  }
  async function readOpenedChat(chat,sessionId) {
    if (!chat || !sessionId) return;
    if (!publishedWorkspace(chat) || chat.host.activeSession({includeRunning:true}) !== sessionId) return;
    const projectId = chat.projectId(), location = chatLocation(chat);
    if (settings.unreadReplies?.[replyKey(projectId,location,sessionId)] === "manual")
      await storeReadState(projectId,location,sessionId,undefined,"manual");
  }
  ipcMain.handle("codefactory:focus-sidebar-conversation",async (event,windowId,reviewDrafts) => {
    if (!fromChat(event)) throw Error("Open a Desktop window to select a conversation.");
    const chat = [...conversations.values()].find(item => item.contents.id === windowId);
    if (!chat || chat.win.isDestroyed()) throw Error("This conversation tab has closed.");
    focusChat(chat);
    if (reviewDrafts===true || reviewDrafts==="private") chat.send({type:"reviewParkedDrafts",privateOnly:reviewDrafts==="private"});
    await readOpenedChat(chat,chat.host.activeSession({includeRunning:true}));
  });
  ipcMain.handle("codefactory:project-sessions", async (event, id) => {
    if (!fromChat(event)) throw Error("Open a Desktop window to view project conversations.");
    const project = projectById(settings,id);
    const {sessions,locations,missing} = filedProjectHistory(await sidebarGroups(),project.id);
    return {sessions:sessions.map(row=>withReadState(row)),locations:publicLocations(locations),missing};
  });
  ipcMain.handle("codefactory:search-project", async (event, id, query, scope, continuation, options) => {
    const chat = fromChat(event);
    if (!chat) throw Error("Choose a project to search its conversations.");
    chat.projectSearch?.abort();
    if (!query) return {rows:[],missing:[],truncated:false};
    const project = projectById(settings,id), home = projectHome(dataHome(),project);
    const controller = new AbortController();
    chat.projectSearch = controller;
    try {
      const flags={matchIn:["title","user","assistant","turn","work"].includes(options?.matchIn) ? options.matchIn : "all",
        wholeWord:options?.wholeWord===true,allWords:options?.allWords===true,
        numberPrefixes:options?.numberPrefixes===true,
        sameRow:options?.allWords===true && options.sameRow===true && /\s/.test(query.trim()),archivedOnly:options?.archivedOnly===true};
      const key = JSON.stringify([id,query,scope,flags]);
      const cursor = searchContinuation(chat,"projectSearchPage",key,continuation);
      const catalog = filedProjectHistory(await sidebarGroups(),id,flags.archivedOnly);
      const results = await searchProjectSessions(project,home,query,controller.signal,searchSessions,worktreeActions({home}).worktrees,scope,cursor,catalog,flags);
      controller.signal.throwIfAborted();
      results.rows = results.rows.map(row=>withReadState(row));
      return finishSearchPage(chat,"projectSearchPage",key,results);
    } finally { if (chat.projectSearch === controller) chat.projectSearch = undefined; }
  });
  function announceProjectHistory(id,metadataChanged=false) {
    if (metadataChanged) sidebarRead = undefined;
    for (const other of conversations.values()) {
      other.send({type:"sidebarHistoryChanged",metadataChanged});
      if (id) other.send({type:"projectHistoryChanged",id});
    }
  }
  function attentionChanged() {
    publishTabs();
    for (const other of conversations.values()) other.send({type:"attentionChanged"});
  }
  const initialProject = settings.projects?.find(item => item.id === settings.projectId);
  const initialWorkspace = initialProject ?
    await availableFolder({...initialProject,lastFolder:settings.workspace}) : settings.workspace;
  const interrupted = settings.interruptedTurns || [];
  let primary;
  const forgetInterrupted = id => save(current => ({interruptedTurns:current.interruptedTurns.filter(turn=>turn.id!==id)}));
  const openInitial = async () => primary ??= await openConversation(initialWorkspace,false,initialProject?.id);
  const restoreProblems = [];
  for (const turn of [...interrupted].sort((a,b)=>Number(!!b.primary)-Number(!!a.primary))) {
    try {
      const {home,workspace} = await sidebarConversationLocation(turn);
      if (!(await fs.stat(workspace)).isDirectory()) throw Error("The workspace is unavailable.");
      if (!(await listSessions(home,workspace)).some(row=>row.sessionId===turn.sessionId)) {
        await forgetInterrupted(turn.id);
        continue;
      }
      if (!turn.primary) await openInitial();
      const chat = await openConversation(turn.folder,!!primary,turn.projectId,{...turn,interrupted:turn},primary?.win);
      primary ??= chat;
    } catch (error) {
      restoreProblems.push(turn.folder + " — " + error.message);
    }
  }
  await openInitial();
  if (restoreProblems.length) void dialog.showMessageBox(primary.win,{type:"warning",message:"Some interrupted conversations could not reopen.",
    detail:restoreProblems.join("\n")});
  if (packagedWindows) {
    void updater.start();
    const checks = setInterval(() => { void updater.check(true); }, 4*60*60*1000);
    checks.unref();
    app.once("will-quit", () => clearInterval(checks));
  }

  async function openConversation(initialWorkspace,secondary,currentProjectId,initialSession,ownerWindow) {
    let currentWorkspace=initialWorkspace;
    const currentProject = () => currentProjectId ? projectById(settings,currentProjectId) : undefined;
    const sessionHome = () => projectHome(dataHome(),currentProject());
    const locationIdentity = root => workspaceIdentity(currentProject(),root);
    let activeProfile;
    const trees=new Map(Object.entries(settings.taskTrees || {}));
    const selectedSessions=new Map(Object.entries(secondary ? {} : settings.selectedSessions || {}));
    let newDraftModes = new Map(Object.entries(secondary ? {} : settings.newDraftModes || {}));
    if (initialSession) {
      trees.set(locationIdentity(initialWorkspace),initialSession.treeId || null);
      let sessionRoot = initialWorkspace;
      if (initialSession.treeId) {
        const tree = (await worktreeActions({home:sessionHome()}).worktrees({workspace:initialWorkspace})).find(t => t.id === initialSession.treeId);
        if (!tree) throw Error("The worktree is unavailable.");
        sessionRoot = tree.workspace;
      }
      selectedSessions.set(locationIdentity(sessionRoot),initialSession.sessionId);
    }
    function conversationTitle() {
      const project = currentProject()?.name;
      const folder = currentWorkspace && (path.basename(currentWorkspace) || currentWorkspace);
      return ["CodeFactory " + currentVersion, project, folder !== project && folder].filter(Boolean).join(" — ");
    }
    const webPreferences = {
      preload:path.join(__dirname,"preload.cjs"), contextIsolation:true, nodeIntegration:false, sandbox:true,
      additionalArguments:["--codefactory-version="+currentVersion,...(secondary ? ["--codefactory-secondary"] : [])],
    };
    if (ownerWindow?.isDestroyed()) throw Error("The conversation window has closed.");
    const view = ownerWindow ? new WebContentsView({webPreferences}) : undefined;
    const win = ownerWindow || new BrowserWindow({
      title:conversationTitle(), icon:windowIcon, minWidth:430, minHeight:420, width:1180, height:720,
      backgroundColor:colors[resolvedTheme()], autoHideMenuBar:false, webPreferences,
    });
    const contents = view?.webContents || win.webContents;
    if (!ownerWindow) {
      mainWindow ??= win;
      win.on("page-title-updated", event => event.preventDefault());
      win.on("resize",() => layoutActiveTab(win));
      // Windows can restore its content size without issuing another resize event.
      win.on("restore",() => layoutActiveTab(win));
      win.on("focus",() => { void activeByWindow.get(win)?.refreshHistory(); });
      win.on("close", event => activity.willCloseWindow(event, () => {
        if (!win.isDestroyed()) win.close();
      }, () => {
        if (activeByWindow.size === 1) {
          prepareShutdown(event,() => { if (!win.isDestroyed()) win.close(); });
          if (event.defaultPrevented) return;
        }
        for (const tab of tabsIn(win)) tab.crashMonitor.stop();
      },win));
      win.once("closed",() => {
        activeByWindow.delete(win);
        if (mainWindow === win) mainWindow = activeByWindow.keys().next().value;
        for (const tab of tabsIn(win)) {
          tab.dispose();
          if (tab.view && !tab.contents.isDestroyed()) tab.contents.close();
        }
      });
      if (process.platform === "win32") {
        win.once("session-end",() => crashStore.endRun());
        win.setAppDetails({appId,appIconPath:windowIcon,relaunchCommand:'"' + process.execPath + '"',relaunchDisplayName:app.getName()});
      }
    }
    contents.setWindowOpenHandler(() => ({action:"deny"}));
    contents.on("will-navigate",e => e.preventDefault());
    contents.on("will-frame-navigate",event => {
      if (event.isMainFrame) return;
      const destination = event.url.split("#")[0];
      if (![chat.readerDocument,chat.linkedDocument].some(doc => doc?.display.kind === "html" && doc.display.url === destination))
        event.preventDefault();
    });
    const pick = async (label, properties, filters) => {
      const res = await dialog.showOpenDialog(win, { buttonLabel: label, properties, filters });
      return res.canceled ? undefined : res.filePaths[0];
    };
    const send = msg => {
      if (msg.type === "location" && msg.conversationKey !== chat.tabLocation) {
        chat.tabLocation = msg.conversationKey;
        chat.closeToken = undefined;
        chat.draftTitle = "";
        chat.hasDraft = false;
      }
      if (msg.type === "ready" || msg.type === "sidebarSessions") {
        if (msg.sessions) msg = {...msg,sessions:msg.sessions.map(row=>withReadState(row,chat.projectId(),chatLocation(chat)))};
        const id = msg.type === "ready" ? msg.sessionId : host.activeSession({includeRunning:true});
        const selected = msg.sessions?.find(row => row.sessionId === id);
        chat.firstDraft = selected?.firstDraft;
        const title = selected?.title;
        if (title !== chat.title || id !== chat.tabSessionId) {
          chat.title = title;
          chat.tabSessionId = id;
          publishTabs();
        }
      }
      if (!contents.isDestroyed()) contents.send("codefactory:response",msg);
    };
    // Only the two scriptless document frames may follow an in-page link.
    contents.on("did-navigate-in-page",(_event,target,main)=>{
      if (main) return;
      const url=target.split("#")[0];
      if ([chat.readerDocument,chat.linkedDocument].some(doc=>doc?.display.kind==="html" && doc.display.url===url))
        send({type:"reportJump",url,canReturn:target.includes("#") && contents.navigationHistory.canGoBack()});
    });
    async function pickFolders() {
      const result = await dialog.showOpenDialog(win,{buttonLabel:"Add folders",properties:["openDirectory","multiSelections"]});
      return result.canceled || !result.filePaths.length ? undefined : selectedFolders(result.filePaths);
    }
    async function addProjectFolder(id) {
      projectById(settings,id);
      const folders = await pickFolders();
      if (!folders) return;
      await save(s => ({projects:s.projects.map(project => project.id===id ? extendProject(project,folders) : project)}));
      bindFolderIdentities(projectById(settings,id));
      for (const other of conversations.values()) other.reportSetup();
    }
    async function chooseProject(request) {
      if (["removeProjectFolder","undoProjectFolderRemoval","reconnectProjectFolder"].includes(request.type)) {
        const project = projectById(settings,request.id);
        const removing = request.type === "removeProjectFolder";
        const reconnecting = request.type === "reconnectProjectFolder";
        let replacement, updated;
        if (reconnecting) {
          if (!(await unavailableFolders(project)).includes(request.folder)) throw Error("That folder is already available.");
          const selected = await pick("Reconnect folder",["openDirectory"]);
          if (!selected) return false;
          [replacement] = await selectedFolders([selected]);
          updated = reconnectProjectFolder(project,request.folder,replacement);
        } else {
          updated = removing ? removeProjectFolder(project,request.folder) : undoProjectFolderRemoval(project,request.token);
        }
        const active = currentProjectId === project.id;
        const folder = active && (replacement || (updated.folders.includes(currentWorkspace) ? currentWorkspace : await availableFolder(updated)));
        const affected = [...conversations.values()].filter(other => (removing || reconnecting) && other !== chat &&
          other.projectId() === project.id && other.workspace() === request.folder);
        await save(s => {
          if (projectById(s,project.id) !== project) throw Error("The project changed. Try again.");
          if (affected.some(other => other.attention || (other.host.activeWorkspace() && !other.host.selectionTarget())))
            throw Error("Finish the turn in the other tab before changing its folder.");
          return {projects:s.projects.map(item=>item.id === project.id ? updated : item),
            ...(active && !secondary && {workspace:folder})};
        });
        const changed = active && currentWorkspace !== folder;
        if (active) currentWorkspace = folder;
        if (reconnecting) bindFolderIdentities(updated);
        for (const other of affected) void other.host.handle({type:"openProject",id:project.id,folder:replacement});
        for (const other of conversations.values()) other.reportSetup();
        announceProjectHistory(project.id);
        return changed;
      }
      if (request.type === "openSidebarConversation") {
        const {folder,treeId,sessionId} = request;
        const {home,workspace} = await sidebarConversationLocation({projectId:null,folder,treeId});
        if (!(request.newChat && sessionId===undefined) && !(await listSessions(home,workspace)).some(row => row.sessionId === sessionId))
          throw Error("This conversation is no longer available in the selected folder.");
        await save(s => ({recentWorkspaces:recentFolders(s,folder),...(!secondary && {projectId:null,workspace:folder,
          taskTrees:{...s.taskTrees,[folder]:treeId || null},selectedSessions:{...s.selectedSessions,[workspace]:sessionId}})}));
        currentProjectId = undefined;
        currentWorkspace = folder;
        trees.set(folder,treeId || null);
        selectedSessions.set(workspace,sessionId);
        return true;
      }
      let project;
      const creating = request.type === "createProject";
      if (creating) {
        const name = displayName(request.name);
        const folders = await pickFolders();
        if (!folders) return false;
        project = createProject(name,folders);
      } else {
        project = projectById(settings,request.id);
      }
      const folder = await availableFolder(project,request.folder);
      const choosingChat = request.sessionId !== undefined || request.newChat === true;
      if (!folder && choosingChat) throw Error("Reconnect this project folder before opening a conversation.");
      const createdSession = await multiFolderDraft(project,folder,request);
      const key = workspaceIdentity(project,folder);
      const home = projectHome(dataHome(),project);
      let sessionRoot = folder;
      if (choosingChat && request.treeId) {
        const managed = await worktreeActions({home}).worktrees({workspace:folder});
        const tree = managed.find(item=>item.id===request.treeId);
        if (!tree) throw Error("This project worktree is unavailable.");
        sessionRoot = tree.workspace;
      }
      if (request.sessionId !== undefined &&
          !(await listSessions(home,sessionRoot)).some(item=>item.sessionId===request.sessionId))
        throw Error("This conversation is unavailable in the selected project folder.");
      const sessionKey = workspaceIdentity(project,sessionRoot);
      const selected = createdSession || request.sessionId || null;
      const treeId = request.treeId || null;
      await save(s => ({
        projects:creating ? [...(s.projects || []),project] :
          s.projects.map(item=>item.id===project.id ? {
            ...item,lastFolder:folder ?? item.lastFolder
          } : item),
        ...(!secondary && {projectId:project.id,workspace:folder}),
        ...(!secondary && choosingChat && {
          taskTrees:{...s.taskTrees,[key]:treeId},selectedSessions:{...s.selectedSessions,[sessionKey]:selected}
        })
      }));
      currentProjectId = project.id;
      currentWorkspace = folder;
      bindFolderIdentities(currentProject());
      if (choosingChat) {
        trees.set(key,treeId);
        selectedSessions.set(sessionKey,selected);
      }
      for (const other of conversations.values()) if (other !== chat) {
        other.reportSetup();
      }
      reportSetup();
      return true;
    }
    function reportSetup() {
      if (activeByWindow.get(win) === chat && !win.isDestroyed()) win.setTitle(conversationTitle());
      send({type:"desktopSetup", profileName:activeProfile ? path.basename(activeProfile.file) : "",
        projectMemoryAvailable:!!currentProjectId && activeProfile?.scope === sessionHome(),
        workspace:currentWorkspace, activePath:host.activeWorkspace(),
        projects:settings.projects || [], projectId:currentProjectId || null,
        recentWorkspaces:recentFolders(settings,currentWorkspace).map(dir => ({
          path:dir, name:path.basename(dir) || dir, parent:path.dirname(dir)
        }))});
    }
    const browser = createBrowserPane(win, state => send({type:"browserState",...state}), () => {
      const key=host.selectionTarget(), workspace=host.activeWorkspace();
      if (key) return text=>host.attachSelection({kind:"text",name:"Web selection",text},workspace,key);
    }, () => send({type:"openQuickFile"}), () => {
      const key=host.selectionTarget(), workspace=host.activeWorkspace();
      if (key) return (bytes, caption, id, name) => host.attachSelection(bytes ?
        {...reviewImage("Preview region.png",bytes,caption),captureLabel:name} : {kind:"text",name:"Preview comment",text:caption},
        workspace,key,false,{annotation:true,id});
    },contents);
    let revision = 0, locationRevision = 0;
    async function refreshHistory() {
      const workspace = publishedWorkspace(chat), key = chat.workspaceKey, ticket = ++revision;
      if (!workspace || !key || win.isDestroyed()) return;
      try {
        const sessions = await listSessions(sessionHome(),workspace);
        if (ticket === revision && key === chat.workspaceKey && workspace===publishedWorkspace(chat))
          send({type:"sidebarSessions",workspaceKey:key,sessions});
      } catch {
        // The conversation host reports a missing or inaccessible workspace.
      }
    }
    async function saveReport(content, title, defaultPath, csv=false, copyLink=false) {
      const {canceled,filePath} = await dialog.showSaveDialog(win,{title,defaultPath,
        filters:[csv ? {name:"CSV",extensions:["csv"]} : {name:"Markdown",extensions:["md"]}]});
      if (canceled || !filePath) return;
      const temporary = path.join(path.dirname(filePath),".codefactory-"+randomUUID()+".tmp");
      try {
        await fs.writeFile(temporary,content,{flag:"wx",mode:0o600});
        await fs.rename(temporary,filePath);
      } finally { await fs.rm(temporary,{force:true}); }
      if (copyLink) clipboard.writeText(pathToFileURL(filePath).href);
      return path.basename(filePath);
    }
    async function draftProjectRoots(scope,projectId,workspace) {
      const project=projectById(settings,projectId), missing=await unavailableFolders(project);
      return selectedProjectRoots({home:scope,preferencesHome:dataHome(),workspace,
        folders:project.folders.filter(folder=>!missing.includes(folder))});
    }
    function createScopedEngine(profilePath,scope) {
      const projectId = currentProjectId;
      return engineMod.createEngine({profilePath,home:scope,preferencesHome:dataHome(),
        ...(projectId && {projectMemory:true,defaultProjectRoots:workspace=>draftProjectRoots(scope,projectId,workspace)})});
    }
    async function publishFirstDraft({workspace,sessionId,title,mode,actPermissions,customizations,projectId=currentProjectId},stage) {
      const home=projectHome(dataHome(),projectId ? projectById(settings,projectId) : undefined);
      return withWorktreeRun(home,workspace,()=>withSession(home,workspace,sessionId,async(session,root,save)=>{
        if (sessionId && !session.promptDraft) throw Error("This conversation changed. Keep editing and try again.");
        if (projectId && !session.projectRoots) session.projectRoots=await draftProjectRoots(home,projectId,root);
        if (actPermissions) session.actPermissions=actPermissions;
        if (customizations) session.customizations=customizations;
        if (mode) session.mode=mode;
        session.firstDraftTitle=title;
        delete session.promptDraft;
        return {...await stage(session.sessionId,save),sessionId:session.sessionId};
      },false,dataHome()));
    }
    async function setFirstDraftVisibility(workspace,id,visible) {
      const home=sessionHome(), projectId=currentProjectId, key=chat.workspaceKey;
      const changed=await withWorktreeRun(home,workspace,()=>withSession(home,workspace,id,async(session,_root,save)=>{
        if (!session.firstDraftTitle || !!session.firstDraftEmpty===!visible) return false;
        if (visible) delete session.firstDraftEmpty;
        else session.firstDraftEmpty=true;
        await save();
        return true;
      }));
      if (changed) {
        await Promise.all([...conversations.values()].filter(other=>other.workspaceKey===key).map(other=>other.refreshHistory()));
        announceProjectHistory(projectId,true);
      }
    }
    const reviews = new Set();
    function review(title,proposal,signal) {
      return reviewProposal(win,title,proposal,signal,window => {
        reviews.add(window);
        window.once("closed",() => { reviews.delete(window); publishTabs(); });
        if (activeByWindow.get(win) === chat) window.show();
        publishTabs();
      });
    }
    async function selectionFilePreview(workspace,file,key,sessionId) {
      if (!file || !key || host.selectionTarget()!==key || publishedWorkspace(chat)!==workspace) return;
      const relativeTo = root => {
        const name=path.relative(root,file);
        if (name && !path.isAbsolute(name) && name!==".." && !name.startsWith(".."+path.sep))
          return name.split(path.sep).join("/");
      };
      const primary=relativeTo(workspace);
      if (primary) return {path:primary,conversationKey:key};
      const repositories=await permittedRepositories(chat,workspace,{sessionId},true);
      for (const entry of repositories) {
        const name=relativeTo(entry.root);
        if (name && host.selectionTarget()===key) return {path:name,repository:entry.repository,
          repositoryLabel:entry.repositoryLabel,conversationKey:key};
      }
      throw Error("Choose a file inside this conversation’s workspace or one of its additional read folders.");
    }
    const host = createChatHost({
      listOpenConversations,
      peerConversation:(request,signal,approve)=>peerConversation(chat,request,signal,approve),
      scheduleChanged: (home,workspace,id) => notifyScheduleChange(home,workspace,id,chat),
      themedChatRemoval:true,
      workspaceMentions,
      promptDrafts:secondary ? undefined : settings.promptDrafts,
      savePromptDrafts:secondary ? undefined : promptDrafts => save({promptDrafts}),
      getSetupPermissions:secondary ? undefined : key => settings.setupActPermissions?.[key],
      setSetupPermissions:secondary ? undefined : (key,value) => save(s=>({setupActPermissions:{...s.setupActPermissions,[key]:value}})),
      publishFirstDraft:secondary ? publishFirstDraft : undefined,
      setFirstDraftVisibility,
      draftAttachments: secondary ? undefined : primaryAttachments,
      savedTabDrafts: secondary ? primaryAttachments : undefined,
      imageDrafts: true,
      compareAttachment: replacementDiff,
      async readAttachmentSource(workspace,item,nearby=false) {
        if (!workspace || workspace!==publishedWorkspace(chat)) throw Error("The workspace changed.");
        const diff=item.sourceDiff;
        const request={repository:diff?.repository ?? item.sourceRange?.repository,sessionId:host.activeSession()};
        const entry=request.repository && await readRepository(chat,workspace,request);
        const folder=entry?.root || workspace;
        let current;
        if (diff) {
          const root=diff.subfolder ? await diffRepositoryRoot(folder,diff.subfolder) : folder;
          const result=await readProjectDiff(root,diff.kind,diff.path,undefined,{complete:true,workingLines:false});
          if (diff.subfolder) await diffRepositoryRoot(folder,diff.subfolder);
          const hunk=matchProjectHunk(result,item.text.slice(item.text.indexOf("\n")+1));
          current=diffSnapshot(entry,diff,hunk);
        } else current=await attachmentSource(folder,item,readTextPage,readImage,nearby);
        if (entry) await readRepository(chat,workspace,request);
        if (workspace!==publishedWorkspace(chat) || host.activeSession()!==request.sessionId)
          throw Error("The conversation changed.");
        return current;
      },
      getEngineScope: sessionHome,
      getWorkspaceIdentity: locationIdentity,
      createEngine: async ({profilePath,scope}) => {
        const file = profilePath || process.env.CODEFACTORY_PROFILE || defaultProfilePath();
        const instance = await createScopedEngine(file,scope);
        activeProfile = {file,engine:instance,scope};
        reportSetup();
        return instance;
      },
      post: (msg) => {
        const rowAction = msg.type === "ready" && chat.initialSession?.rowAction;
        const continuation = msg.type === "ready" && chat.initialSession?.interrupted;
        if (msg.type === "workflowState") {
          chat.fileScope = {workspace:host.activeWorkspace(),sessionId:msg.sessionId,home:sessionHome(),roots:msg.state?.projectRoots || []};
          if (chat.fileScope.roots.length) msg.fileRepositories = searchRepositories(chat.fileScope.workspace,chat.fileScope.roots);
        }
        if (msg.type === "resumed" || msg.type === "clear") {
          if (msg.type==="resumed") {
            const request=chat.sidebarSearchRequest || chat.initialSession;
            if (request?.searchContext && request.sessionId===msg.sessionId && request.focusIndex===msg.focusIndex)
              msg.searchContext=request.searchContext;
            chat.sidebarSearchRequest=undefined;
          }
          chat.fileSearch?.abort();
          chat.textSearchPages = undefined;
          chat.fileScope = undefined;
          chat.documentRequest = chat.linkedDocument = undefined;
          if (chat.readerDocument?.repository) chat.readerDocument = undefined;
          if (chat.preview?.repository) chat.pendingPreview = chat.previewId = chat.preview = undefined;
        }
        if (msg.type === "running") {
          chat.attention = {status:"Running",title:msg.activeTitle,updatedAt:new Date().toISOString()};
          attentionChanged();
        }
        if (msg.type === "turnActivity" && chat.attention) {
          const status = msg.phase === "approval" ? "Approval needed" : msg.phase === "question" ? "Answer needed" : "Running";
          if (status !== chat.attention.status) {
            chat.attention.status = status;
            attentionChanged();
          }
        }
        if (msg.type === "finished") {
          chat.attention = undefined;
          const id = host.activeSession();
          if (id) chat.tabResult = {key:replyKey(chat.projectId(),chatLocation(chat),id),outcome:msg.outcome};
          const index = msg.outcome === "complete" ? msg.replyIndex : undefined;
          if (id && (Number.isSafeInteger(index) || Number.isSafeInteger(settings.unreadReplies?.[replyKey(chat.projectId(),chatLocation(chat),id)])))
            void trackAction("unreadReply",storeReadState(chat.projectId(),chatLocation(chat),id,index)).catch(error =>
              send({type:"error",background:true,message:error.message}));
          attentionChanged();
        }
        if (msg.type === "runSettled") {
          for (const other of conversations.values()) {
            if (!other.host.isRunning() && sameSavedChat(chat,other)) void trackAction("ready",other.host.handle({type:"ready"}));
          }
          publishTabs();
        }
        if (msg.type === "clear") chat.changeRequest?.abort();
        if (msg.type === "location") {
          chat.draftKey = msg.draftKey;
          msg.projectId = currentProjectId || null;
          if (currentProjectId !== chat.publishedProject) chat.projectSearch?.abort();
          locationRevision = revision;
          if (chat.publishedRoot !== host.activeWorkspace()) msg.workspaceChanged = true;
          chat.publishedRoot=host.activeWorkspace();
          msg.hasWorkspace = !!chat.publishedRoot;
          chat.publishedProject=currentProjectId;
        }
        if (msg.type === "location" && (msg.workspaceChanged || msg.workspaceKey!==chat.workspaceKey)) {
          chat.searchController?.abort();
          chat.fileSearch?.abort();
          chat.textSearchPages = undefined;
          chat.projectDiffRequest?.abort();
          chat.diffSearchRequest?.abort();
          chat.reviewCheckRequest?.abort();
          chat.treeChangesRequest?.abort();
          chat.readerDiffRequest?.abort();
          chat.workspaceKey = msg.workspaceKey;
          chat.documentRequest = chat.readerDocument = chat.linkedDocument = undefined;
          chat.pendingPreview = chat.previewId = chat.preview = undefined;
        }
        if (msg.type === "ready") {
          if (secondary) chat.newDraftIds.set(chat.workspaceKey,msg.newDraftSessionId);
          publishTabs();
          if (chat.initialSession?.sessionId === msg.sessionId && msg.sessionId)
            void readOpenedChat(chat,msg.sessionId).catch(error=>send({type:"error",background:true,message:error.message}));
          chat.initialSession = undefined;
          announceProjectHistory(currentProjectId);
          // A peer may have renamed or pinned a conversation while this host
          // was preparing its ready snapshot. Read back the newer metadata.
          if (revision !== locationRevision) void refreshHistory();
          else ++revision;
          for (const other of conversations.values()) {
            if (other !== chat && other.workspaceKey === chat.workspaceKey) void other.refreshHistory();
          }
        }
        send(msg);
        if (continuation && msg.sessionId === continuation.sessionId && !preparingShutdown) {
          const action = host.continueAfterShutdown(continuation);
          if (action) void trackAction("run",action.then(()=>forgetInterrupted(continuation.id)))
            .catch(error=>send({type:"error",background:true,message:error.message}));
        }
        if (msg.type === "ready") {
          for (const delivery of pendingPrompts.values()) if (delivery.owner === chat) offerPeerPrompt(delivery);
        }
        if (rowAction) {
          try { showRowAction(chat,rowAction); }
          catch (error) { send({type:"notice",text:error.message}); }
        }
        if (msg.type === "location") reportSetup();
      },
      getProfile: () => settings.profile,
      canManageProfile: () => !win.isDestroyed(),
      getSelectedSession: root => selectedSessions.get(locationIdentity(root)),
      getNewDraftMode: root => newDraftModes.get(root ? locationIdentity(root) : ""),
      setNewDraftMode: async (root,mode) => {
        const key = root ? locationIdentity(root) : "";
        if (newDraftModes.get(key) === mode) return;
        const next = new Map(newDraftModes);
        if (mode) next.set(key,mode);
        else next.delete(key);
        if (!secondary) await save({newDraftModes:Object.fromEntries(next)});
        newDraftModes = next;
      },
      setSelectedSession: async (root,id) => {
        if (!root) return;
        const key=locationIdentity(root);
        const selected=id || null;
        if (selectedSessions.get(key)===selected) return;
        if (!secondary) await save(s=>({selectedSessions:{...s.selectedSessions,[key]:selected}}));
        selectedSessions.set(key,selected);
      },
      getTree: root => trees.get(locationIdentity(root)),
      setTree: (root,id) => {
        const key=locationIdentity(root);
        trees.set(key,id);
        if (!secondary) return save(s=>({taskTrees:{...s.taskTrees,[key]:id}}));
      },
      openWorkspaces: () => Array.from(conversations.values(),chat=>chat.host.activeWorkspace()).filter(Boolean),
      chooseTranscript: () => pick("Import conversation",["openFile"],[{name:"Conversation",extensions:["json","jsonl","md","markdown"]}]),
      saveTranscript: markdown => chat.saveTranscript(markdown),
      saveTranscriptLink: markdown => chat.saveTranscriptLink(markdown),
      copyPrompt: text => clipboard.writeText(text),
      conversationListChanged: () => announceProjectHistory(currentProjectId,true),
      deleteConversationDraft: async (draftKey,workspace,sessionId) => {
        const key = replyKey(chat.projectId(),chatLocation(chat),sessionId);
        for (const win of activeByWindow.keys()) {
          const recent = closedTabs.get(win);
          if (recent) closedTabs.set(win,recent.filter(entry=>entry.key!==key));
        }
        if (settings.unreadReplies?.[key] !== undefined)
          await storeReadState(chat.projectId(),chatLocation(chat),sessionId,undefined);
        for (const other of conversations.values()) {
          if (other === chat) continue;
          other.host.discardAttachmentDraft(draftKey);
          other.send({type:"deletedChatDraft",draftKey});
        }
        await primaryAttachments.save(draftKey,workspace,new Map());
        await primaryAttachments.discardFollowups(draftKey,workspace);
      },
      checkDeleteConversation: ({workspace,sessionId},action) => {
        for (const other of conversations.values()) {
          if (other !== chat && other.host.activeSession() === sessionId && other.sessionHome() === sessionHome() &&
              sameFolder(other.host.activeWorkspace(),workspace))
            throw Error("Close this conversation in the other tab before "+(action === "archive" ? "archiving" : "deleting")+" it.");
        }
      },
      saveUsageSummary: markdown => saveReport(markdown,"Save conversation usage summary","Conversation usage.md"),
      saveCallReport: (content,csv) => saveReport(content,"Export matching calls","Matching calls."+(csv ? "csv" : "md"),csv),
      copyUsageSummary: markdown => clipboard.writeText(markdown),
      confirmAction: async (message,detail) => (await dialog.showMessageBox(win,{type:"question",message,detail,buttons:["Cancel","Confirm"],defaultId:0,cancelId:0})).response===1,
      chooseProfile: async () => {
        const file = await pick(
          "Use profile",
          ["openFile"],
          [{ name: "Configuration", extensions: ["json"] }],
        );
        if (!file) return false;
        const scope = sessionHome();
        const engine = await createScopedEngine(file,scope);
        await save({profile:file});
        activeProfile = {file,engine,scope};
        for (const other of conversations.values()) {
          if (other !== chat && !other.hasProfile()) void other.host.handle({type:"ready"});
        }
        return {engine};
      },
      getWorkspace: () => currentWorkspace,
      chooseProject,
      startStandalone:async () => {
        if (!currentProjectId) return false;
        const folder = currentWorkspace;
        await save(s => ({...(!secondary && {projectId:null,workspace:folder,
          ...(folder && {taskTrees:{...s.taskTrees,[folder]:null},selectedSessions:{...s.selectedSessions,[folder]:null}})}),
          ...(folder && standaloneHistory(s,folder))}));
        currentProjectId = undefined;
        if (folder) {
          trees.set(folder,null);
          selectedSessions.set(folder,null);
        }
        for (const other of conversations.values()) other.reportSetup();
        return true;
      },
      addProjectFolder,
      chooseWorkspace: async (recent,standaloneProjectId) => {
        const choices = recentFolders(settings,currentWorkspace);
        if (standaloneProjectId !== undefined && (standaloneProjectId !== currentProjectId || recent !== currentWorkspace)) return false;
        if (recent !== undefined && !choices.includes(recent)) throw Error("Choose a listed workspace or browse for a folder.");
        const picked = recent ?? await pick("Use workspace", ["openDirectory"]);
        if (!picked || (standaloneProjectId === undefined && currentWorkspace && sameFolder(currentWorkspace,picked))) return false;
        const folder = [...choices,...[...selectedSessions.keys()].filter(dir=>path.isAbsolute(dir))].find(dir=>sameFolder(dir,picked)) || picked;
        if (!(await fs.stat(folder).catch(() => undefined))?.isDirectory()) throw Error("Workspace unavailable. Browse for its folder.");
        await save(s => ({...(!secondary && {workspace:folder,projectId:null}), recentWorkspaces:recentFolders(s,folder),
          standaloneWorkspaces:[...new Set([...(s.standaloneWorkspaces || []),folder])]}));
        currentProjectId=undefined;
        currentWorkspace=folder;
        for (const other of conversations.values()) if (other !== chat) other.reportSetup();
        return true;
      },
      chooseAttachment: () => pick("Attach text file", ["openFile"]),
      readAttachmentImage: readImage,
      chooseBatchOverflow:true,
      chooseAttachmentFiles: async (imagesOnly,queued=false) => {
        const result=await dialog.showOpenDialog(win,{
          buttonLabel:queued ? "Attach to follow-up" : "Attach to draft",properties:["openFile","multiSelections"],
          ...(imagesOnly && {filters:[{name:"Images",extensions:["png","jpg","jpeg","webp"]}]}),
        });
        return result.canceled ? [] : result.filePaths;
      },
      chooseImage: () => pick("Attach image",["openFile"],[{name:"Images",extensions:["png","jpg","jpeg","webp"]}]),
      chooseSelectionFile: () => pick("Select source file",["openFile"]),
      queueLinePreview:(workspace,name,page)=>previewFile(workspace,name,undefined,readTextPage,page),
      queueLineSearch:(workspace,name,query,cursor)=>findText(workspace,query,searchWorkspace,undefined,name,{matchCase:false},cursor),
      chooseSelectionPreview: async workspace => {
        const key=host.selectionTarget(), sessionId=host.activeSession();
        const file=await pick("Select source file",["openFile"]);
        return selectionFilePreview(workspace,file,key,sessionId);
      },
      skippedFilePreview: async (workspace,file) => {
        const key=host.selectionTarget();
        const preview=await selectionFilePreview(workspace,file,key,host.activeSession());
        if (!preview) return;
        if (preview.repository) await checkReadRoot(preview.repository);
        // Validate that the bounded reader can actually show this skipped file.
        await previewFile(preview.repository || workspace,preview.path,undefined,readTextPage);
        if (host.selectionTarget()===key) return preview;
      },
      manualReportIssues: false,
      memoryProjectName: () => currentProject()?.name,
      openMemorySource: source => openNoteSource(chat,source),
      openMemoryFile: async filename => {
        if (path.extname(filename).toLowerCase()!==".md") throw Error("Choose a Markdown memory file.");
        const error=await shell.openPath(filename);
        if (error) throw Error(error);
      },
      showReport: async filename => {
        if (!(await fs.lstat(filename)).isFile() || path.extname(filename).toLowerCase() !== ".json")
          throw Error("The saved report must be a JSON file.");
        const error = await shell.openPath(filename);
        if (error) throw Error("Could not open the report in the default JSON app. "+error);
      },
      openIssue: (url) => shell.openExternal(url),
      canAutoAct: (_proposal, signal) => !contents.isDestroyed() && !signal?.aborted,
      approveTool: (title,proposal,signal) => review(title,{kind:"tool",title,proposal},signal),
      approveCommand: (proposal, signal) => review("Review command", {...proposal, kind:"command"}, signal),
      approve: async (change, signal, compare) => {
        const proposal = compare ? {...change,comparison:await compare()} : change;
        return reviewRevision(proposal,signal,previous =>
          review("Review file change",{...proposal,previous},signal));
      },
    });
    const crashMonitor = monitorChatWindow(contents, crashStore);
    const chat = {win,view,contents,conversationTitle,host,browser,reviews,crashMonitor,initialSession,secondary,refreshHistory,reportSetup,send,sessionHome,projectId:()=>currentProjectId,
      newDraftIds:new Map(),hasProfile:()=>!!activeProfile,workspace:()=>currentWorkspace,workspaceKey:undefined,
      saveTranscript:markdown => saveReport(markdown,"Save conversation as Markdown","Conversation.md"),
      saveTranscriptLink:markdown => saveReport(markdown,"Save transcript and copy file link","Conversation.md",false,true),
      settingsFile(kind) {
        if (kind === "profile") return path.resolve(activeProfile?.file || settings.profile || process.env.CODEFACTORY_PROFILE || defaultProfilePath());
        const workspace = publishedWorkspace(chat);
        if (kind === "workspace" && !(workspace && activeProfile)) throw Error("Choose a workspace and provider profile to open workspace memory.");
        if (kind === "project" && !(workspace && currentProjectId && activeProfile?.scope === sessionHome()))
          throw Error("Choose a project and provider profile to open project memory.");
        const files = activeProfile?.engine || privateActions({home:dataHome(),config:{}});
        return files.memoryFilePath({workspace,scope:kind});
      }};
    conversations.set(contents,chat);
    chat.dispose = () => {
      chat.projectSearch?.abort();
      chat.changeRequest?.abort();
      chat.projectDiffRequest?.abort();
      chat.diffSearchRequest?.abort();
      chat.reviewCheckRequest?.abort();
      chat.treeChangesRequest?.abort();
      chat.readerDiffRequest?.abort();
      chat.searchController?.abort();
      chat.fileSearch?.abort();
      conversations.delete(contents);
      crashMonitor.stop();
      browser.dispose();
      host.cancel();
      if (activeByWindow.size) attentionChanged();
    };
    focusChat(chat);
    await contents.loadFile(page).catch(() => {});
    return chat;
  }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  crashStore.beginRun();
  const pending = crashStore.listPending();
  process.prependListener("uncaughtException", error => {
    crashStore.record({processType:"main",reason:"uncaught-exception",error});
    process.exit(1);
  });
  app.once("quit", (_event, code) => { if (code === 0) crashStore.endRun(); });
  let failedStartup = false;
  app.on("window-all-closed", () => { if (!failedStartup) app.quit(); });
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    const review = mainWindow.getChildWindows().find(child => child.isVisible());
    (review || mainWindow).focus();
  });
  app.whenReady().then(async () => {
    let startupError;
    try { await initialize(); }
    catch (error) {
      failedStartup = true;
      startupError = error;
      crashStore.record({processType:"main",reason:"startup-failure",error});
    }
    // Review the previous launch even if startup fails again. A new failure
    // remains pending until the next launch.
    try { await reviewPendingCrashes(data, crashStore, pending, mainWindow); }
    catch { dialog.showErrorBox("CodeFactory", "Could not open the crash report. It remains saved for your next launch."); }
    if (failedStartup) {
      dialog.showErrorBox("CodeFactory", startupError?.message || "Desktop failed to start.");
      app.exit(1);
    }
  });
}
