const fs = require("node:fs/promises");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

// The helper and installer come from the running app. The release archive supplies only application files.
async function prepareInstaller({ archive, update, directory, destination, resultFile, currentVersion }) {
  for (const name of ["launch-update.vbs", "apply-update.ps1", "install.ps1"])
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
  return () => writeFileSync(path.join(directory, "install-on-exit"), "", { flag: "wx" });
}

function createDesktopUpdater({ currentVersion, destination, data, checkUpdate, downloadUpdate, publish, schedule = prepareInstaller }) {
  const resultFile = path.join(data, "update-result.json");
  let state = { phase: "idle", message: "", canInstall: Boolean(destination) };
  let release, onExit, pending;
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
      release = undefined;
      set("checking", automatic ? "" : "Checking GitHub Releases…");
      const update = await checkUpdate("desktop-windows", currentVersion);
      if (update.available) {
        release = update;
        const installNote = destination ? "" : " Automatic installation requires the packaged Windows x64 Desktop.";
        set("available", `CodeFactory ${update.version} is available.${installNote}`);
      } else set("current", automatic ? "" : `CodeFactory ${currentVersion} is up to date.`);
    });
  }
  async function start() {
    try {
      const result = JSON.parse((await fs.readFile(resultFile, "utf8")).replace(/^\uFEFF/, ""));
      await fs.unlink(resultFile);
      if (!result.ok || result.version !== currentVersion) throw Error(result.message || "The last installation did not finish.");
      set("current", `Updated to CodeFactory ${currentVersion}.`);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") { problem(error); return; }
    }
    await check(true);
  }
  function act(confirm) {
    if (onExit || pending) return pending;
    if (!destination || !release || state.phase !== "available") return check();
    return run(async () => {
      const update = release;
      if (!await confirm(update.version)) return;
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
      set("scheduled", `CodeFactory ${update.version} will install when you close all Desktop windows. Reopen Desktop after installation.`);
    });
  }
  return { start, check, act, getState: () => state, exiting: () => onExit?.() };
}
module.exports = { createDesktopUpdater, prepareInstaller };
