const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { openProjectTerminal } = require("../terminal.cjs");

async function projectFolder(t) {
  const workspace = await mkdtemp(path.join(tmpdir(), "CodeFactory [project] & (test) "));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  return workspace;
}

test("Windows opens each terminal in the project without interpreting the folder name", async t => {
  const workspace = await projectFolder(t);
  const launches = t.mock.method(childProcess, "execFile", (file, args, options, done) => {
    assert.match(file, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    assert.equal(options.cwd, workspace);
    assert.equal(options.windowsHide, true);
    assert.equal(args.includes("-NonInteractive"), true);
    const command = args.at(-1);
    assert.equal(command.includes(workspace), false);
    assert.ok(command.includes("-WorkingDirectory ([Management.Automation.WildcardPattern]::Escape([Environment]::CurrentDirectory))"));
    done(null);
  });
  await openProjectTerminal(workspace, "win32");
  await openProjectTerminal(workspace, "win32");
  assert.equal(launches.mock.callCount(), 2);
});

test("Linux falls back when the default emulator is missing and retains the project root", async t => {
  const workspace = await projectFolder(t);
  const calls = [];
  t.mock.method(childProcess, "spawn", (file, args, options) => {
    calls.push(file);
    assert.equal(options.cwd, workspace);
    const child = new EventEmitter();
    child.unref = () => {};
    if (file === "x-terminal-emulator") {
      queueMicrotask(() => child.emit("error", Object.assign(Error("Missing"), { code: "ENOENT" })));
    } else {
      assert.deepEqual(args, ["--working-directory", workspace]);
      queueMicrotask(() => child.emit("spawn"));
    }
    return child;
  });
  await openProjectTerminal(workspace, "linux");
  assert.deepEqual(calls, ["x-terminal-emulator", "gnome-terminal"]);
});

test("reports a project folder that has disappeared before launching", async t => {
  const workspace = await projectFolder(t);
  await assert.rejects(openProjectTerminal(path.join(workspace, "removed")), /no longer available/);
});

test("a missing or unrecognized Windows terminal never falls back to another executable",async t=>{
  const workspace=await projectFolder(t);
  await assert.rejects(openProjectTerminal(workspace,"win32","custom.exe"),/unavailable/);
});
