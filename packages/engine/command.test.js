import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { runCommand } from "./command.js";

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-command-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test("requires explicit approval of each executable, argument list and workspace", async t => {
  const root = await workspace(t);
  const request = { command: "node", args: ["-e", "require('node:fs').writeFileSync('executed','yes')"] };
  for (const decision of [undefined, false, "yes", 1]) {
    const approval = decision === undefined ? undefined : proposal => {
      assert.deepEqual(proposal, { ...request, workspace: root });
      return decision;
    };
    assert.match(await runCommand(request, root, approval), /did not approve/);
  }
  await assert.rejects(fs.stat(path.join(root, "executed")), { code: "ENOENT" });
  let count = 0;
  for (const invalid of [{...request, env:{}}, {command:"node",args:["x\u202ey"]}, {command:"node",args:[1]}])
    await assert.rejects(runCommand(invalid, root, () => { count++; return true; }), /literal arguments/);
  assert.equal(count, 0);
});

test("runs exact argv without shell expansion, captures both streams, status and workspace", async t => {
  const root = await workspace(t);
  await fs.writeFile(path.join(root, "probe.cjs"), [
    "console.log(JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), credential:process.env.CF_TEST_SECRET, startup:process.env.NODE_OPTIONS}));",
    "console.error('test diagnostic');",
    "process.exitCode = 7;",
  ].join("\n"));
  const argv = ["", "two words", "a\"b", "x\\", "trailing slash \\", "x\\\"y", "x&y", "$HOME", "100%", "雪"];
  const previous = [process.env.CF_TEST_SECRET, process.env.NODE_OPTIONS];
  process.env.CF_TEST_SECRET = "fixture-only";
  process.env.NODE_OPTIONS = "--no-warnings";
  t.after(() => {
    for (const [i,key] of ["CF_TEST_SECRET","NODE_OPTIONS"].entries())
      if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i];
  });
  const command = { command: "node", args: ["probe.cjs", ...argv] };
  let approvals = 0;
  const result = JSON.parse(await runCommand(command, root, proposal => {
    assert.deepEqual(proposal, { ...command, workspace: root });
    approvals++;
    return true;
  }));
  assert.equal(approvals, 1);
  assert.deepEqual(JSON.parse(result.stdout), { args: argv, cwd: root });
  assert.match(result.stderr, /test diagnostic/);
  assert.equal(result.exitCode, 7);
  assert.equal(result.timedOut, false);
  assert.equal(result.truncated, false);
});

test("limits the combined output from both streams and drains the process", async t => {
  const root = await workspace(t);
  const args = ["-e", "process.stdout.write('a'.repeat(100000));process.stderr.write('b'.repeat(100000));"];
  const result = JSON.parse(await runCommand({ command: "node", args }, root, () => true));
  assert.equal(result.exitCode, 0);
  assert.equal(result.truncated, true);
  assert.equal(result.stdout.length + result.stderr.length, 32 * 1024);
});

async function childFixture(t, stayAlive) {
  const root = await workspace(t);
  await fs.writeFile(path.join(root, "worker.cjs"), [
    "const fs = require('node:fs');",
    "fs.writeFileSync('started', String(process.pid));",
    "setInterval(() => {}, 100);",
  ].join("\n"));
  await fs.writeFile(path.join(root, "parent.cjs"), [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const worker = spawn(process.execPath, ['worker.cjs'], {stdio:'ignore'});",
    "worker.unref();",
    "const wait = setInterval(() => { if (fs.existsSync('started')) clearInterval(wait); }, 20);",
    stayAlive ? "setInterval(() => {}, 100);" : "",
  ].join("\n"));
  return root;
}

async function workerPid(root) {
  for (let i = 0; i < 200; i++) {
    const contents = await fs.readFile(path.join(root, "started"), "utf8").catch(() => "");
    if (Number(contents) > 0) return Number(contents);
    await delay(50);
  }
  assert.fail("Worker never started");
}

async function exited(pid) {
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === "ESRCH") return; throw error; }
    // A reaped process can briefly be a zombie in minimal Linux containers.
    if (process.platform === "linux" && /\) Z /.test(await fs.readFile("/proc/" + pid + "/stat", "utf8").catch(() => ""))) return;
    await delay(30);
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
  assert.fail("Background worker remained alive after its command finished");
}

test("cancelling an active command also terminates its workers", async t => {
  const root = await childFixture(t, true);
  const ac = new AbortController();
  let review;
  const command={ command: "node", args: ["parent.cjs"] };
  const result = runCommand(command, root, () => true, ac.signal, undefined, (proposal,receipt,cancelled)=>{
    review={proposal,receipt,cancelled};
  });
  try {
    const pid = await workerPid(root);
    ac.abort(new Error("Cancelled by operator"));
    await assert.rejects(result, /Cancelled by operator/);
    assert.deepEqual(review.proposal,{...command,workspace:root});
    assert.equal(review.cancelled,true);
    assert.equal(review.receipt.timedOut,false);
    await exited(pid);
  } finally { ac.abort(); await result.catch(() => {}); }
});

test("a successful foreground command also cleans up its remaining workers", async t => {
  const root = await childFixture(t, false);
  const result = JSON.parse(await runCommand({ command: "node", args: ["parent.cjs"] }, root, () => true));
  assert.equal(result.exitCode, 0);
  await exited(await workerPid(root));
});

test("enforces a time limit and checks cancellation after the approval dialog", async t => {
  const root = await workspace(t);
  const command = { command: "node", args: ["-e", "setInterval(()=>{},1000)"] };
  const result = JSON.parse(await runCommand(command, root, () => true, undefined, 250));
  assert.equal(result.timedOut, true);
  const ac = new AbortController();
  await assert.rejects(runCommand(command, root, () => { ac.abort(); return true; }, ac.signal), {name:"AbortError"});
});
