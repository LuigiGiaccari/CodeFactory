const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { createDesktopUpdater } = require("../updates.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-desktop-update-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const data = path.join(root, "profile");
  await fs.mkdir(data);
  return { root, data, destination: path.join(root, "install") };
}

test("startup checks, consent, retries and installation on user exit", async t => {
  const paths = await fixture(t);
  let downloads = 0, installs = 0, checks = 0;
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
    async schedule() { return () => { ++installs; }; },
  });
  await updater.start();
  assert.match(updater.getState().message, /Missing release.*contact your administrator/);
  await updater.act();
  assert.equal(updater.getState().phase, "available");
  await updater.act(async () => false);
  assert.equal(downloads, 0);
  await updater.act(async () => true);
  assert.match(updater.getState().message, /Missing download.*contact your administrator/);
  assert.deepEqual(await fs.readdir(paths.data), []);
  await updater.act();
  await updater.act(async () => true);
  await updater.act();
  assert.equal(downloads, 2);
  assert.equal(updater.getState().phase, "scheduled");
  assert.equal(installs, 0);
  updater.exiting();
  assert.equal(installs, 1);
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
  await updater.act(() => assert.fail("This build must not confirm or download an installer."));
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

test("Windows helper leaves the running install alone until normal exit and preserves private data", {
  skip: process.platform !== "win32", timeout: 60_000,
}, async t => {
  const { root, data, destination } = await fixture(t);
  const app = path.join(destination, "resources/app");
  await fs.mkdir(app, { recursive: true });
  await fs.writeFile(path.join(app, "package.json"), JSON.stringify({ name: "codefactory-desktop", version: "1.0.0" }));
  await fs.writeFile(path.join(destination, "CodeFactory.exe"), "old application");
  await fs.writeFile(path.join(data, "settings.json"), "private settings");
  const archive = path.join(root, "release.zip");
  const contents = path.join(root, "contents");
  await fs.mkdir(path.join(contents, "application/resources/app"), { recursive: true });
  await fs.writeFile(path.join(contents, "application/resources/app/package.json"), JSON.stringify({ name: "codefactory-desktop", version: "1.0.1" }));
  await fs.writeFile(path.join(contents, "application/CodeFactory.exe"), "new application");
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
      process.stdin.once("data", () => { onExit(); process.stdin.destroy(); });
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
    assert.equal(await fs.readFile(path.join(destination, "CodeFactory.exe"), "utf8"), "old application");
    owner.stdin.end("exit");
    assert.equal((await closed)[0], 0);
    let result;
    for (let i = 0; i < 200; ++i) {
      try { result = JSON.parse(await fs.readFile(resultFile, "utf8")); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await delay(50);
    }
    assert.ok(result?.ok, result?.message || "Windows helper did not finish");
    assert.equal(await fs.readFile(path.join(destination, "CodeFactory.exe"), "utf8"), "new application");
    assert.equal(await fs.readFile(path.join(data, "settings.json"), "utf8"), "private settings");
    const backup = (await fs.readdir(root)).find(name => name.startsWith("install.previous-"));
    assert.equal(await fs.readFile(path.join(root, backup, "CodeFactory.exe"), "utf8"), "old application");
  } finally { owner.stdin.destroy(); }
});
