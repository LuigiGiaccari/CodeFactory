const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { createDesktopUpdater, hasUpdateWorker } = require("../updates.cjs");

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

test("consuming a failed or successful update receipt does not stage or restart again at launch", async t => {
  const paths = await fixture(t);
  const updater = createDesktopUpdater({...paths,currentVersion:"1.0.1",publish(){},
    checkUpdate:()=>assert.fail("Unexpected check"),quit:()=>assert.fail("Unexpected restart")});
  for (const ok of [false,true]) {
    await fs.writeFile(path.join(paths.data,"update-result.json"),JSON.stringify({ok,version:"1.0.1",message:"Prior update failed"}));
    await updater.start();
    assert.equal(updater.getState().phase,ok ? "current" : "error");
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

for (const mode of ["exit","restart","background job"]) test("Windows update handoff on " + mode, {
  skip: process.platform !== "win32", timeout: 60_000,
}, async t => {
  const { root, data, destination } = await fixture(t);
  const restart = mode === "restart";
  const app = path.join(destination, "resources/app");
  await fs.mkdir(app, { recursive: true });
  await fs.writeFile(path.join(app, "package.json"), JSON.stringify({ name: "codefactory-desktop", version: "1.0.0" }));
  const executable = path.join(destination,"CodeFactory.exe");
  let worker, workerExit;
  if (mode === "background job") {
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
  // A tiny GUI executable records its launch from the updated installation without opening a window.
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -OutputType WindowsApplication -OutputAssembly $env:CF_TEST_EXE -TypeDefinition 'using System; using System.IO; public class UpdatedDesktop { public static void Main() { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,\"reopened.txt\"), Environment.CurrentDirectory); } }'"],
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
    assert.equal(await hasUpdateWorker(destination),!!worker);
    await Promise.race([once(owner.stdout, "data"), closed.then(async () => {
      const result = await fs.readFile(resultFile, "utf8").catch(() => "");
      throw Error(failures.join("") + result);
    })]);
    if (!worker) assert.equal(await fs.readFile(executable, "utf8"), "old application");
    owner.stdin.end(restart ? "restart" : "exit");
    assert.equal((await closed)[0], 0);
    let result;
    for (let i = 0; i < 200; ++i) {
      try { result = JSON.parse(await fs.readFile(resultFile, "utf8")); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await delay(50);
    }
    if (worker) {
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
    assert.equal(await fs.readFile(path.join(root, backup, "CodeFactory.exe"), "utf8"), "old application");
  } finally {
    owner.stdin.destroy();
    if (worker) { worker.stdin.end(); await workerExit; }
  }
});
