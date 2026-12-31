const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { watch } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { createDesktopActivity, createDesktopUpdater, hasUpdateWorker, checkRestartBlocker } = require("../updates.cjs");

test("restart identifies the blocking window, dialog, job, or action and rechecks after async work", async () => {
  let flushed = 0, dialog = null, child, enabled = true, worker = false, onDialogCheck = () => {};
  const win = {
    isDestroyed: () => false, isEnabled: () => enabled, getChildWindows: () => child ? [child] : [],
    webContents: {
      async executeJavaScript(script) {
        onDialogCheck();
        return require("node:vm").runInNewContext(script, {document: {querySelector: () => dialog}});
      },
      session: {flushStorageData: () => flushed++},
    },
  };
  let running = false;
  const host = {isRunning: () => running};
  const conversations = new Map([[1, {win, host}]]);
  const pending = new Map();
  const check = () => checkRestartBlocker(conversations, pending, () => worker);
  conversations.set(2, {win, host});
  running = true;
  assert.equal(await check(), undefined);
  assert.equal(flushed,1);
  running = false;
  conversations.delete(2);
  enabled = false;
  child = {getTitle: () => "Review file change"};
  assert.match(await check(), /“Review file change”/);
  child = undefined;
  assert.match(await check(), /system dialog/);
  enabled = true;
  pending.set(1, "attachJobOutput");
  assert.match(await check(), /“Attach job output”/);
  pending.set(1, "run");
  assert.equal(await check(), undefined);
  pending.clear();
  worker = true;
  assert.deepEqual(await check(), {waitingForJobs:true});
  worker = false;
  dialog = {getAttribute: () => null, querySelector: () => ({textContent: "Saved plan"})};
  assert.match(await check(), /Close the “Saved plan” dialog/);
  dialog = null;
  assert.match(await checkRestartBlocker(conversations, pending, async () => {
    conversations.set(2, {win, host});
    return false;
  }), /tabs changed/);
  conversations.delete(2);
  onDialogCheck = () => pending.set(1, "attachFiles");
  assert.match(await check(), /Attach files/);
  assert.equal(flushed, 2);
  pending.clear();
  onDialogCheck = () => {};
  assert.equal(await check(), undefined);
  assert.equal(flushed, 3);
});

test("normal quit drains turn writes across tabs and arms install-on-exit only after cleanup", async () => {
  const activity = createDesktopActivity();
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const writes = [activity.track("run", first.promise), activity.track("executePlan", second.promise)];
  let prevented = 0, quits = 0, installs = 0;
  const event = { preventDefault() { prevented++; } };
  const willQuit = () => activity.willQuit(event, () => { quits++; willQuit(); }, () => installs++);
  willQuit();
  willQuit();
  first.resolve();
  await writes[0];
  assert.deepEqual([prevented, quits, installs], [2,0,0]);
  second.reject(Error("cancelled after saving the journal"));
  await assert.rejects(writes[1], /after saving/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([prevented, quits, installs], [2,1,1]);
});

test("window close waits for tab draft publication and keeps a failed draft editable", async () => {
  const activity = createDesktopActivity();
  let prevented = 0, closed = 0;
  const close = () => activity.willCloseWindow({preventDefault: () => prevented++}, close, () => closed++);
  const first = Promise.withResolvers();
  const failed = activity.track("closeSavedConversationTab", first.promise);
  close();
  close();
  first.reject(Error("Unable to publish draft"));
  await assert.rejects(failed, /publish draft/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([prevented, closed], [2,0]);

  const retry = Promise.withResolvers();
  const saved = activity.track("closeSavedConversationTab", retry.promise);
  close();
  close();
  assert.equal(closed, 0);
  retry.resolve();
  await saved;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([prevented, closed], [4,1]);
});

test("a later failing tab save cancels a close waiting on another tab", async () => {
  const activity = createDesktopActivity();
  const first = Promise.withResolvers(), later = Promise.withResolvers();
  let closed = 0;
  const close = () => activity.willCloseWindow({preventDefault() {}}, close, () => closed++);
  const firstSave = activity.track("closeSavedConversationTab", first.promise);
  close();
  const laterSave = activity.track("closeSavedConversationTab", later.promise);
  later.reject(Error("The second draft could not be saved"));
  await assert.rejects(laterSave, /second draft/);
  first.resolve();
  await firstSave;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 0);
});

test("pending tab drafts only defer closing their own window", async () => {
  const activity = createDesktopActivity();
  const first = {}, second = {}, closed = [];
  const draft = Promise.withResolvers();
  const save = activity.track("closeSavedConversationTab",draft.promise,first);
  const close = win => activity.willCloseWindow({preventDefault() {}},() => close(win),() => closed.push(win),win);
  close(first);
  close(second);
  assert.deepEqual(closed,[second]);
  draft.resolve();
  await save;
  assert.deepEqual(closed,[second,first]);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-desktop-update-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const data = path.join(root, "profile");
  await fs.mkdir(data);
  return { root, data, destination: path.join(root, "install") };
}

test("packaged checks stage a verified release and restart only on request when the window is ready", async t => {
  const paths = await fixture(t);
  let downloads = 0, checks = 0, quits = 0, blocker = "A conversation is running.";
  const exits = [];
  const update = { available: true, version: "1.0.1" };
  const updater = createDesktopUpdater({
    ...paths, currentVersion: "1.0.0", publish() {},
    async checkUpdate(client, installed) {
      assert.equal(client, "desktop-windows");
      assert.equal(installed, "1.0.0");
      if (!checks++) throw Error("Missing release.");
      return update;
    },
    async downloadUpdate() {
      if (!downloads++) throw Error("Missing download.");
      return "verified.zip";
    },
    async schedule() { return restart => exits.push(restart); },
    async restartBlocker() { return blocker; }, quit() { quits++; },
  });
  await updater.start();
  assert.match(updater.getState().message, /Missing release.*contact your administrator/);
  await updater.check();
  assert.match(updater.getState().message, /Missing download.*contact your administrator/);
  assert.deepEqual(await fs.readdir(paths.data), []);
  await updater.check(true);
  assert.equal(updater.getState().phase, "staged");
  await updater.check(true);
  await updater.act();
  assert.equal(downloads, 2);
  assert.equal(updater.getState().message, blocker);
  assert.equal(quits, 0);
  blocker = "";
  await updater.act();
  await updater.act();
  assert.equal(updater.getState().phase, "restarting");
  assert.equal(quits, 1);
  assert.deepEqual(exits, []);
  updater.exiting();
  assert.deepEqual(exits, [true]);
});

test("restart rechecks work that began and settled during the native activity probe", async t => {
  const paths = await fixture(t);
  const activity = createDesktopActivity();
  let duringCheck = true, quits = 0;
  const restarted = Promise.withResolvers();
  const updater = createDesktopUpdater({...paths,currentVersion:"1.0.0",publish(){},jobRevision:activity.jobRevision,retryMs:10,
    checkUpdate:async () => ({available:true,version:"1.0.1"}),downloadUpdate:async () => "verified.zip",
    schedule:async () => () => {},quit:() => { quits++; restarted.resolve(); },
    async restartBlocker() { if (duringCheck) await activity.track("jobStart", Promise.resolve()); },
  });
  await updater.check();
  await updater.act();
  assert.equal(quits,0);
  assert.equal(updater.getState().phase,"waiting");
  updater.cancelRestart();
  await delay(25);
  assert.equal(updater.getState().phase,"staged");
  assert.equal(quits,0);
  await updater.act();
  assert.equal(updater.getState().phase,"waiting");
  duringCheck = false;
  await Promise.race([restarted.promise,delay(500).then(()=>{throw Error("Automatic restart timed out");})]);
  assert.equal(quits,1);
});

test("consuming a failed or successful update receipt does not stage or restart again at launch", async t => {
  const paths = await fixture(t);
  const updater = createDesktopUpdater({...paths,currentVersion:"1.0.1",publish(){},
    checkUpdate:()=>assert.fail("Unexpected check"),quit:()=>assert.fail("Unexpected restart")});
  for (const ok of [false,true]) {
    await fs.writeFile(path.join(paths.data,"update-result.json"),JSON.stringify({ok,version:"1.0.1",message:"Prior update failed"}));
    await updater.start();
    assert.equal(updater.getState().phase,ok ? "current" : "error");
    if (!ok) assert.match(updater.getState().message,/1\.0\.1.*Prior update failed/);
  }
});

test("development builds can recheck releases without offering installation", async t => {
  const { data } = await fixture(t);
  let checks = 0;
  const updater = createDesktopUpdater({
    currentVersion: "1.0.0", data, destination: null, publish() {},
    async checkUpdate() { checks++; return { available: true, version: "1.0.1" }; },
  });
  await updater.check();
  assert.equal(updater.getState().canInstall, false);
  assert.match(updater.getState().message, /1\.0\.1.*packaged Windows x64 Desktop/);
  await updater.act();
  assert.equal(checks, 2);
});

test("Windows PowerShell installs from the extracted ZIP layout without an explicit source", {
  skip: process.platform !== "win32",
}, async t => {
  const { root, data, destination } = await fixture(t);
  const extracted = path.join(root, "unpacked release");
  await fs.mkdir(path.join(extracted, "application"), { recursive: true });
  await fs.writeFile(path.join(extracted, "application/CodeFactory.exe"), "packaged application");
  const script = path.join(extracted, "install.ps1");
  await fs.copyFile(path.join(__dirname, "../install.ps1"), script);
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, "-Destination", destination, "-NoShortcut"],
    { windowsHide: true, cwd: data });
  assert.equal(await fs.readFile(path.join(destination, "CodeFactory.exe"), "utf8"), "packaged application");
});

test("Windows installer reports a persistent process and waits for a closing process", {
  skip: process.platform !== "win32", timeout: 30_000,
}, async t => {
  const { root, destination } = await fixture(t);
  const source = path.join(root, "new");
  await fs.mkdir(source);
  await fs.mkdir(destination);
  await fs.writeFile(path.join(source, "CodeFactory.exe"), "updated");
  const exe = path.join(destination, "CodeFactory.exe");
  await fs.copyFile(process.execPath, exe);
  const child = spawn(exe, ["-e", 'process.stdout.write("ready"); process.stdin.resume()'], { windowsHide: true });
  const closed = once(child, "close");
  try {
    await once(child.stdout, "data");
    const install = (...extra) => promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File",
      path.join(__dirname, "../install.ps1"), "-Source", source, "-Destination", destination, "-NoShortcut", ...extra],
      { windowsHide: true });
    await assert.rejects(install("-WaitForExitSeconds", "1"), error => {
      assert.match(error.stderr, new RegExp(`process IDs:\\s*${child.pid}\\b`));
      assert.ok(error.stderr.includes(destination));
      return true;
    });
    const changes = watch(root, (_event, name) => {
      if (name?.startsWith("install.staging-")) {
        changes.close();
        setTimeout(() => child.stdin.end(), 350);
      }
    });
    try { await install("-WaitForExitSeconds", "5"); }
    finally { changes.close(); }
    assert.equal(await fs.readFile(exe, "utf8"), "updated");
  } finally { child.stdin.end(); await closed; }
});

test("Windows installer retries the backup rename while a file handle closes", {
  skip: process.platform !== "win32", timeout: 30_000,
}, async t => {
  const {root, destination} = await fixture(t);
  const source = path.join(root,"new"), exe = path.join(destination,"CodeFactory.exe");
  await Promise.all([fs.mkdir(source),fs.mkdir(destination)]);
  await fs.writeFile(exe,"old");
  await fs.writeFile(path.join(source,"CodeFactory.exe"),"updated");
  // Hold a non-delete-sharing handle without any named CodeFactory process.
  const holder = spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",
    "$f=[IO.File]::OpenRead($env:CF_TEST_EXE); [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null; $f.Dispose()"],
    {windowsHide:true,env:{...process.env,CF_TEST_EXE:exe}});
  const closed = once(holder,"close");
  const changes = watch(root,(_event,name)=>{
    if (name?.startsWith("install.staging-")) {
      changes.close();
      setTimeout(()=>holder.stdin.end(),1000);
    }
  });
  try {
    await once(holder.stdout,"data");
    await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-File",path.join(__dirname,"../install.ps1"),
      "-Source",source,"-Destination",destination,"-NoShortcut","-WaitForExitSeconds","5"],{windowsHide:true});
    assert.equal(await fs.readFile(exe,"utf8"),"updated");
    const backups=(await fs.readdir(root)).filter(name=>name.startsWith("install.previous-"));
    assert.equal(backups.length,1);
    assert.equal(await fs.readFile(path.join(root,backups[0],"CodeFactory.exe"),"utf8"),"old");
  } finally { changes.close(); holder.stdin.end(); await closed; }
});

for (const wait of [0,5]) test("Windows installer "+(wait ? "retries a locked staged application" : "restores the original when staging stays locked"), {
  skip: process.platform !== "win32", timeout: 30_000,
}, async t => {
  const {root,destination}=await fixture(t);
  const source=path.join(root,"new"), exe=path.join(destination,"CodeFactory.exe");
  await Promise.all([fs.mkdir(source),fs.mkdir(destination)]);
  await fs.writeFile(exe,"old");
  await fs.writeFile(path.join(source,"CodeFactory.exe"),"updated");
  // Hold a real non-delete-sharing handle from the end of the copy until the
  // first retry after backup. This avoids racing a watcher against the rename.
  const script=`
    function Copy-Item {
      param($LiteralPath,$Destination,[switch]$Recurse)
      Microsoft.PowerShell.Management\\Copy-Item @PSBoundParameters
      $global:held = [IO.File]::OpenRead((Join-Path $Destination 'CodeFactory.exe'))
    }
    function Start-Sleep {
      param([int]$Milliseconds)
      if ($global:held -and !(Test-Path -LiteralPath $env:CF_TEST_DESTINATION)) {
        $global:held.Dispose()
        $global:held = $null
        Write-Output 'released staged file'
      }
      Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds $Milliseconds
    }
    try {
      & $env:CF_TEST_INSTALL -Source $env:CF_TEST_SOURCE -Destination $env:CF_TEST_DESTINATION -NoShortcut -WaitForExitSeconds ${wait}
    } finally { if ($global:held) { $global:held.Dispose() } }
  `;
  const install=promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
    {windowsHide:true,env:{...process.env,CF_TEST_INSTALL:path.join(__dirname,"../install.ps1"),CF_TEST_SOURCE:source,CF_TEST_DESTINATION:destination}});
  if (wait) assert.match((await install).stdout,/released staged file/);
  else await assert.rejects(install,error=>{
    // PowerShell wraps long paths at the console width. Cleanup must not mask the failed move.
    assert.match(error.stderr.replace(/\s+/g,""),/install\.staging-/);
    assert.doesNotMatch(error.stderr,/Remove-Item/);
    return true;
  });
  assert.equal(await fs.readFile(exe,"utf8"),wait?"updated":"old");
  const files=await fs.readdir(root), backups=files.filter(name=>name.startsWith("install.previous-"));
  assert.equal(backups.length,wait?1:0);
  if (wait) {
    assert.equal(await fs.readFile(path.join(root,backups[0],"CodeFactory.exe"),"utf8"),"old");
    assert.equal(files.some(name=>name.startsWith("install.staging-")),false);
  }
});

for (const mode of ["exit","restart","background job","restart with late job"]) test("Windows update handoff on " + mode, {
  skip: process.platform !== "win32", timeout: 60_000,
}, async t => {
  const { root, data, destination } = await fixture(t);
  const restart = mode.startsWith("restart");
  const app = path.join(destination, "resources/app");
  await fs.mkdir(app, { recursive: true });
  await fs.writeFile(path.join(app, "package.json"), JSON.stringify({ name: "codefactory-desktop", version: "1.0.0" }));
  const executable = path.join(destination,"CodeFactory.exe");
  let worker, workerExit;
  if (mode === "background job" || mode === "restart with late job") {
    await fs.copyFile(process.execPath,executable);
    await fs.mkdir(path.join(app,"engine"));
    const script = path.join(app,"engine/job-worker.js");
    await fs.writeFile(script,'process.stdout.write("running"); process.stdin.resume();');
    worker = spawn(executable,[script],{windowsHide:true});
    workerExit = once(worker,"close");
    await once(worker.stdout,"data");
  } else await fs.writeFile(executable, "old application");
  await fs.writeFile(path.join(data, "settings.json"), "private settings");
  const archive = path.join(root, "release.zip");
  const contents = path.join(root, "contents");
  await fs.mkdir(path.join(contents, "application/resources/app"), { recursive: true });
  await fs.writeFile(path.join(contents, "application/resources/app/package.json"), JSON.stringify({ name: "codefactory-desktop", version: "1.0.1" }));
  const updatedExe = path.join(contents,"application/CodeFactory.exe");
  // Publish the launch receipt only after closing the file. The reader polls for its existence.
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Add-Type -OutputType WindowsApplication -OutputAssembly $env:CF_TEST_EXE -TypeDefinition '
      using System;
      using System.IO;
      public class UpdatedDesktop {
        public static void Main() {
          var receipt = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "reopened.txt");
          File.WriteAllText(receipt + ".tmp", Environment.CurrentDirectory);
          File.Move(receipt + ".tmp", receipt);
        }
      }'`],
    { windowsHide:true, env:{...process.env, CF_TEST_EXE:updatedExe} });
  await fs.writeFile(path.join(contents, "install.ps1"), "throw 'The updater must use the installed helper.'");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:CF_TEST_CONTENTS,$env:CF_TEST_ARCHIVE)"],
  { windowsHide: true, env: { ...process.env, CF_TEST_CONTENTS: contents, CF_TEST_ARCHIVE: archive } });
  const digest = createHash("sha256").update(await fs.readFile(archive)).digest("hex");
  const ownerScript = `
    const [modulePath, directory, source, digest, destination, resultFile] = process.argv.slice(1);
    const fs = require("node:fs/promises");
    const path = require("node:path");
    const archive = path.join(directory, "release.zip");
    (async () => {
      await fs.copyFile(source, archive);
      const onExit = await require(modulePath).prepareInstaller({
        directory, archive, update: { asset: { sha256: digest }, version: "1.0.1" },
        destination, currentVersion: "1.0.0", resultFile,
      });
      process.stdout.write("ready");
      process.stdin.once("data", value => { onExit(value.toString() === "restart"); process.stdin.destroy(); });
    })().catch(error => { console.error(error.message); process.exitCode = 1; });`;
  const resultFile = path.join(data, "update-result.json");
  const directory = await fs.mkdtemp(path.join(data, "update-"));
  const owner = spawn(process.execPath, ["-e", ownerScript, require.resolve("../updates.cjs"), directory, archive, digest, destination, resultFile],
    { windowsHide: true });
  const failures = [];
  owner.stderr.on("data", chunk => failures.push(chunk));
  const closed = once(owner, "close");
  try {
    await Promise.race([once(owner.stdout, "data"), closed.then(async () => {
      const result = await fs.readFile(resultFile, "utf8").catch(() => "");
      throw Error(failures.join("") + result);
    })]);
    assert.equal(await hasUpdateWorker(destination),!!worker);
    if (!worker) assert.equal(await fs.readFile(executable, "utf8"), "old application");
    owner.stdin.end(restart ? "restart" : "exit");
    assert.equal((await closed)[0], 0);
    if (worker && restart) {
      await delay(2500);
      assert.equal(worker.exitCode,null);
      await assert.rejects(fs.access(resultFile),{code:"ENOENT"});
      worker.stdin.end();
      await workerExit;
    }
    let result;
    // The installer can wait 15 seconds for Electron children before publishing the receipt.
    const receiptDeadline = performance.now() + 30_000;
    while (performance.now() < receiptDeadline) {
      try { result = JSON.parse(await fs.readFile(resultFile, "utf8")); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await delay(50);
    }
    if (worker && !restart) {
      assert.equal(result?.deferred,true,result?.message);
      assert.equal(worker.exitCode,null);
      assert.equal(JSON.parse(await fs.readFile(path.join(app,"package.json"),"utf8")).version,"1.0.0");
      worker.stdin.end();
      await workerExit;
      assert.equal(await hasUpdateWorker(destination),false);
      let checks=0;
      const updater=createDesktopUpdater({data,destination,currentVersion:"1.0.0",publish(){},
        checkUpdate:async () => {checks++;return {available:false};}});
      await updater.start();
      assert.equal(checks,1);
      return;
    }
    assert.ok(result?.ok, result?.message || "Windows helper did not finish");
    assert.deepEqual(await fs.readFile(path.join(destination, "CodeFactory.exe")),await fs.readFile(updatedExe));
    const reopened = path.join(destination,"reopened.txt");
    for (let i = 0; restart && i < 100; ++i) {
      try { await fs.access(reopened); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await delay(50);
    }
    if (restart) assert.equal(await fs.readFile(reopened,"utf8"),destination);
    else await assert.rejects(fs.access(reopened), {code:"ENOENT"});
    assert.equal(await fs.readFile(path.join(data, "settings.json"), "utf8"), "private settings");
    const backup = (await fs.readdir(root)).find(name => name.startsWith("install.previous-"));
    if (worker) assert.deepEqual(await fs.readFile(path.join(root,backup,"CodeFactory.exe")),await fs.readFile(process.execPath));
    else assert.equal(await fs.readFile(path.join(root, backup, "CodeFactory.exe"), "utf8"), "old application");
  } finally {
    owner.stdin.destroy();
    if (worker) { worker.stdin.end(); await workerExit; }
  }
});
