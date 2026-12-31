const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Only the chat's own main frame participates. Browser previews and child
// frames can fail independently of the conversation window.
function monitorChatWindow(contents, store) {
  let recorded, ready = false, closing = false, timer;
  function record(reason, details = {}) {
    clearTimeout(timer);
    if (!closing && !recorded)
      recorded = store.record({processType:"renderer", reason, ...details});
    return recorded;
  }
  contents.on("did-start-navigation", event => {
    if (!event.isMainFrame || event.isSameDocument) return;
    clearTimeout(timer);
    ready = false;
    recorded = undefined;
  });
  contents.on("did-finish-load", () => {
    // The local controller sends ready as soon as it wires up the chat,
    // before waiting for a provider, workspace, or session.
    if (!ready && !recorded && !closing) {
      clearTimeout(timer);
      timer = setTimeout(() => record("initialization-failed"), 5000);
      timer.unref();
    }
  });
  contents.on("preload-error", (_event, _file, error) => record("preload-failure", {error}));
  contents.on("did-fail-load", (_event, code, _message, _url, mainFrame) => {
    if (mainFrame && code !== -3) record("failed-to-load", {exitCode:code}); // ERR_ABORTED during navigation or close
  });
  contents.on("render-process-gone", (_event, {reason, exitCode}) => {
    if (reason === "clean-exit" || closing) return;
    clearTimeout(timer);
    // A renderer dying during navigation can emit did-fail-load first. Keep
    // one report for the window and replace the symptom with the exit reason.
    recorded = store.record({processType:"renderer", reason, exitCode}, recorded?.reportId) || recorded;
  });
  const stop = () => { closing = true; clearTimeout(timer); };
  contents.once("destroyed",stop);
  return {
    stop,
    ready() { ready = true; clearTimeout(timer); },
    blank() { return record("blank-window"); },
  };
}

async function crashReportingConfig(userData) {
  const {defaultProfilePath} = await import(pathToFileURL(path.join(__dirname, "engine/profile.js")).href);
  let settings = {};
  try { settings = JSON.parse(await fs.readFile(path.join(userData,"settings.json"), "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw Error("Cannot read the Desktop settings to confirm the GitHub destination.");
  }
  const selected = settings?.profile || process.env.CODEFACTORY_PROFILE;
  try {
    const raw = await fs.readFile(selected || defaultProfilePath(), "utf8");
    return JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error.code === "ENOENT" && !selected) return {};
    throw Error("Cannot read the provider profile to confirm the GitHub destination. You can keep this report locally.");
  }
}

async function reviewPendingCrashes(userData, store, reports, parent) {
  if (!reports.length) return;
  const {reviewCrash} = require("./crash-review.cjs");
  for (const report of reports) {
    if (parent?.isDestroyed()) break;
    const id = report.reportId;
    const result = await reviewCrash({
      parent, report, file:path.join(store.root,"reports",id + ".json"),
      presented() { store.keep(id); },
      defer(description) {
        store.setDescription(id,description);
        store.defer(id);
      },
      keep(description) {
        store.setDescription(id,description);
        store.keep(id);
      },
      async preview(description) {
        store.setDescription(id,description);
        const {prepareCrashIssue} = await import(pathToFileURL(path.join(__dirname, "engine/issues.js")).href);
        return prepareCrashIssue(store.root, await crashReportingConfig(userData), id);
      },
      async publish(previewId) {
        const {publishCrashIssue} = await import(pathToFileURL(path.join(__dirname, "engine/issues.js")).href);
        const result = await publishCrashIssue(store.root, await crashReportingConfig(userData), id, previewId);
        store.keep(id);
        return result;
      },
    });
    if (result === "later") break;
  }
}

module.exports = { monitorChatWindow, reviewPendingCrashes };
