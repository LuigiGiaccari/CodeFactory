const fs = require("node:fs/promises");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");

// The helper and installer come from the running app. The release archive supplies only application files.
async function prepareInstaller({ archive, update, directory, destination, resultFile, currentVersion }) {
  for (const name of ["launch-update.vbs", "apply-update.ps1", "update-worker.ps1", "install.ps1"])
    await fs.copyFile(path.join(__dirname, name), path.join(directory, name));
  await fs.writeFile(path.join(directory, "request.json"), JSON.stringify({ archive, digest: update.asset.sha256,
    version: update.version, currentVersion, destination, resultFile, parentProcessId: process.pid }), { flag: "wx" });
  const shell = path.join(process.env.SystemRoot, "System32/wscript.exe");
  const child = spawn(shell, ["//B", "//NoLogo", path.join(directory, "launch-update.vbs")],
    { cwd: path.dirname(directory), windowsHide: true, detached: true, stdio: "ignore" });
  let failure;
  child.once("error", error => { failure = error; });
  child.once("exit", () => { failure ??= Error("Windows could not start the update helper. Check Windows Script Host and PowerShell permissions."); });
  child.unref();
  for (const deadline = Date.now() + 120_000; ; ) {
    try { await fs.access(path.join(directory, "ready")); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (failure) {
      const message = await fs.readFile(path.join(directory, "error.txt"), "utf8").catch(() => "");
      throw message ? Error(message) : failure;
    }
    if (Date.now() >= deadline) throw Error("The Windows update helper did not become ready.");
    await delay(100);
  }
  return restart => writeFileSync(path.join(directory, "install-on-exit"), restart ? "restart" : "", { flag: "wx" });
}

async function hasUpdateWorker(destination) {
  const shell = path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
  const {stdout} = await promisify(execFile)(shell,["-NoProfile","-NonInteractive","-File",
    path.join(__dirname,"update-worker.ps1"),"-Destination",destination],{windowsHide:true,timeout:30000});
  const state = stdout.trim();
  if (state === "active") return true;
  if (state === "idle") return false;
  throw Error("Windows could not determine whether a CodeFactory job is running.");
}

// Inspect tab-local state in its renderer. Draft content stays in that tab.
function rendererRestartBlocker() {
  const dialog = document.activeElement?.closest("dialog[open]") || document.querySelector("dialog[open]");
  if (dialog) {
    const name = dialog.getAttribute("aria-label") || dialog.querySelector("h1, h2")?.textContent.trim();
    return `Close ${name ? `the “${name}” dialog` : "the open dialog in the conversation window"}, then retry the update.`;
  }
  if (globalThis.codefactory?.secondary && Object.keys(sessionStorage).some(key =>
    /^codefactory\.draft\.[a-f0-9]{64}\.[^.]+(?:\.pending|\.queueEdit)?$/.test(key) && sessionStorage.getItem(key)?.trim()))
    return "Save the draft or queued follow-up in its conversation tab before restarting.";
}

const turns = new Set(["run", "executePlan", "takeScheduled"]);

function createDesktopActivity() {
  const pending = new Map();
  const draftWindows = new Map(), closeAfterDrafts = new Map();
  let jobRevision = 0, draining = false;

  async function track(type, action, win) {
    // A turn may launch a detached job and finish while the native worker probe is pending.
    if (turns.has(type) || type === "jobStart") jobRevision++;
    pending.set(action, type);
    if (type === "closeSavedConversationTab") draftWindows.set(action,win);
    try { return await action; }
    catch (error) {
      // Keep the editor that owns a failed save available for retry, even
      // if this tab began saving after the user requested the window close.
      if (type === "closeSavedConversationTab") closeAfterDrafts.delete(win);
      throw error;
    } finally {
      pending.delete(action);
      draftWindows.delete(action);
      if (closeAfterDrafts.has(win) && !hasPendingDraftSave(win)) {
        const close = closeAfterDrafts.get(win);
        closeAfterDrafts.delete(win);
        close();
      }
    }
  }

  function hasPendingDraftSave(win) {
    return [...draftWindows.values()].includes(win);
  }

  function willCloseWindow(event, close, closing, win) {
    if (!hasPendingDraftSave(win)) return closing();
    event.preventDefault();
    closeAfterDrafts.set(win,close);
  }

  function willQuit(event, quit, exiting) {
    if (draining) return event.preventDefault();
    // Closing the windows aborts their hosts. Let the cancelled turn publish its
    // terminal journal and release its lock before Electron exits or installs.
    const writes = [...pending].filter(([, type]) => turns.has(type) ||
      ["suggest","jobStart","createSchedule","editSchedule","cancelSchedule","manageSchedule","unreadReply","readReply"].includes(type));
    if (!writes.length) return exiting();
    event.preventDefault();
    draining = true;
    Promise.allSettled(writes.map(([action]) => action)).then(() => {
      draining = false;
      quit();
    });
  }

  return {pending, track, willCloseWindow, willQuit, jobRevision: () => jobRevision};
}

function pendingActionMessage(type) {
  if (turns.has(type))
    return "A conversation is running. Wait for the reply or select Stop, then retry the update.";
  if (typeof type !== "string" || !/^[a-z][a-zA-Z0-9]{0,60}$/.test(type))
    return "CodeFactory is processing a conversation request. Retry the update when it finishes.";
  const names = {ready: "Load conversation", resume: "Open conversation", suggest: "Generate prompt suggestion",
    compact: "Summarize conversation", jobList: "Refresh background jobs", inbox: "Refresh inbox"};
  const words = type.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const name = Object.hasOwn(names, type) ? names[type] : words.charAt(0).toUpperCase() + words.slice(1);
  return `“${name}” is in progress. Retry the update when it finishes.`;
}

async function checkRestartBlocker(conversations, pendingActions, checkWorker) {
  const tabs = [...conversations.values()];
  function windowBlocker() {
    if (!tabs.length || tabs.some(tab=>tab.win.isDestroyed()))
      return "The main conversation window is closed. Close the remaining Desktop windows to install on exit.";
    if (tabs.length !== conversations.size || tabs.some(tab=>![...conversations.values()].includes(tab)))
      return "The open conversation tabs changed. Retry the update.";
    if (tabs.some(tab=>tab.secondary && tab.hasDraft)) return "Save the draft in its conversation tab before restarting.";
    for (const win of new Set(tabs.map(tab=>tab.win))) {
      const child = win.getChildWindows().find(child => !tabs.some(tab=>tab.host.isRunning() && tab.reviews?.has(child)));
      if (child) return `Finish or close the “${child.getTitle()}” window, then retry the update.`;
      if (!win.isEnabled()) return "A system dialog is open in CodeFactory. Complete or cancel it, then retry the update.";
    }
    for (const type of pendingActions.values()) {
      if (!turns.has(type) && !["jobList","inbox","estimateContext","ready","getSchedule","jobStart"].includes(type))
        return pendingActionMessage(type);
    }
  }
  let blocker = windowBlocker();
  if (blocker) return blocker;
  if ([...pendingActions.values()].includes("jobStart") || await checkWorker()) return {waitingForJobs:true};
  // Both the worker probe and the renderer round trip can race with opening a window or starting a turn.
  blocker = windowBlocker();
  if (blocker) return blocker;
  const renderers = tabs.map(tab=>tab.contents || tab.win.webContents);
  const messages = await Promise.all(renderers.map(contents=>contents.executeJavaScript(`(${rendererRestartBlocker})()`)));
  blocker = windowBlocker();
  if (blocker) return blocker;
  const message = messages.find(Boolean);
  if (message) return message;
  for (const session of new Set(renderers.map(contents=>contents.session))) session.flushStorageData();
}

function createDesktopUpdater({ currentVersion, destination, data, checkUpdate, downloadUpdate, publish,
  restartBlocker, jobRevision = () => 0, quit, schedule = prepareInstaller, retryMs = 5000 }) {
  const resultFile = path.join(data, "update-result.json");
  let state = { phase: "idle", message: "", canInstall: Boolean(destination) };
  let onExit, pending, restarting = false;
  let retryTimer, restartRequest = 0;
  const set = (phase, message) => { state = { ...state, phase, message }; publish(state); };
  const problem = error => set("error", error.message.includes("contact your administrator") ? error.message :
    `Update failed. ${error.message} Retry the update or contact your administrator.`);
  function run(action) {
    if (!pending) pending = action().catch(problem).finally(() => { pending = undefined; });
    return pending;
  }
  function check(automatic = false) {
    if (onExit) return;
    return run(async () => {
      set("checking", automatic ? "" : "Checking GitHub Releases…");
      const update = await checkUpdate("desktop-windows", currentVersion);
      state={...state,checkedAt:Date.now()};
      if (!update.available) return set("current", automatic ? "" : `CodeFactory ${currentVersion} is up to date.`);
      state={...state,offeredVersion:update.version};
      if (!destination) return set("available", `CodeFactory ${update.version} is available. Automatic installation requires the packaged Windows x64 Desktop.`);
      const relative = path.relative(destination, data);
      if (!relative || (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep) && relative !== ".."))
        throw Error("Move the Desktop data directory outside the application installation before updating.");
      set("downloading", `Downloading and verifying CodeFactory ${update.version}…`);
      const directory = await fs.mkdtemp(path.join(data, "update-"));
      try {
        const archive = await downloadUpdate(update, directory);
        onExit = await schedule({ archive, update, directory, destination, resultFile, currentVersion });
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        throw error;
      }
      set("staged", `CodeFactory ${update.version} is ready. Restart now or install on your next exit.`);
    });
  }
  async function start() {
    try {
      const result = JSON.parse((await fs.readFile(resultFile, "utf8")).replace(/^\uFEFF/, ""));
      await fs.unlink(resultFile);
      if (result.deferred) return check(true);
      if (!result.ok) {
        const detail = result.message || "Check for updates to try again.";
        const target = result.version ? `CodeFactory ${result.version}` : "CodeFactory";
        return set("error", `The ${target} update reported a problem. ${detail}`);
      }
      if (result.version !== currentVersion) throw Error(`The installer reported CodeFactory ${result.version}, but this copy is running ${currentVersion}.`);
      set("current", `Updated to CodeFactory ${currentVersion}.`);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") { problem(error); return; }
    }
    await check(true);
  }
  function cancelRestart() {
    clearTimeout(retryTimer);
    restartRequest++;
    restarting = false;
    if (onExit) set("staged","The update is ready. Restart when convenient.");
  }
  function act(automatic = false) {
    if (!automatic && state.phase === "waiting") return;
    if (pending || restarting) return pending;
    if (!onExit) return check();
    return run(async () => {
      try {
        const request = restartRequest, revision = jobRevision();
        const blocker = await restartBlocker();
        if (request !== restartRequest) return;
        if (blocker?.waitingForJobs || revision !== jobRevision() || (automatic && blocker)) {
          set("waiting",typeof blocker === "string" ? "Restart is scheduled. " + blocker.replace(/, then retry the update\.$| Retry the update when it finishes\.$/,".") :
            "Desktop will restart automatically when background jobs finish. You can keep working.");
          retryTimer = setTimeout(()=>act(true),retryMs);
          retryTimer.unref();
          return;
        }
        if (blocker) return set("staged", blocker);
        restarting = true;
        set("restarting", "Restarting CodeFactory to install the update…");
        quit();
      } catch (error) {
        restarting = false;
        set("staged", `Restart could not begin. ${error.message}`);
      }
    });
  }
  return { start, check, act, cancelRestart, getState: () => state, exiting: () => {clearTimeout(retryTimer); onExit?.(restarting);} };
}
module.exports = { createDesktopActivity, createDesktopUpdater, prepareInstaller, hasUpdateWorker, checkRestartBlocker };
