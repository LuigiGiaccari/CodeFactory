const { BrowserWindow, nativeTheme } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const page = path.join(__dirname, "media", "crash-review.html");
const pageUrl = pathToFileURL(page).href;

async function reviewCrash({ parent, report, file, preview, publish, keep, presented, defer }) {
  const win = new BrowserWindow({
    ...(parent && { parent, modal: true }),
    width: 680, height: 640, minWidth: 420, minHeight: 360,
    title: "CodeFactory crash report", autoHideMenuBar: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#181d21" : "#fbfcfc",
    webPreferences: {
      preload: path.join(__dirname, "crash-review-preload.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  contents.once("render-process-gone", () => { if (!win.isDestroyed()) win.destroy(); });

  let outcome = "later";
  let reviewedId;
  let working = false;
  const closed = new Promise(resolve => win.once("closed", resolve));
  contents.ipc.handle("crash-review", async (event, action, value) => {
    if (event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url !== pageUrl) throw Error("Invalid crash review window.");
    if (action === "load") return { report, file };
    if (working) throw Error("A report action is already running.");
    if (action === "close") {
      win.close();
      return;
    }
    if (outcome !== "later") throw Error("This report has already been reviewed.");
    working = true;
    try {
      if (action === "preview" || action === "keep" || action === "defer") {
        reviewedId = undefined;
        if (typeof value !== "string" || value.length > 2000) throw Error("Use up to 2,000 characters for your description.");
        if (action !== "preview") {
          if (action === "keep") {
            await keep(value);
            outcome = "kept";
          } else {
            await defer(value);
          }
          if (!win.isDestroyed()) win.close();
          return;
        }
        const issue = await preview(value);
        reviewedId = issue.previewId;
        return issue;
      }
      if (action === "publish" && reviewedId && reviewedId === value) {
        const result = await publish(reviewedId);
        outcome = "sent";
        reviewedId = undefined;
        return result;
      }
      throw Error("Preview the current GitHub issue before sending.");
    } finally {
      working = false;
    }
  });
  try {
    await win.loadFile(page);
    if (!win.isDestroyed()) {
      win.show();
      presented();
    }
    await closed;
    return outcome;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { reviewCrash };
