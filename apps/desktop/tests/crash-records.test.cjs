const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createCrashStore } = require("../crash-records.cjs");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-crash-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return { dir, store: createCrashStore(dir, { version: "1.2.3" }) };
}

test("the singleton records one unexpected shutdown and preserves the interrupted version", t => {
  const { dir, store } = fixture(t);
  const child = spawnSync(process.execPath, ["-e", `
    const store = require(process.argv[1]).createCrashStore(process.argv[2], { version: "1.2.2" });
    process.exit(store.beginRun() ? 77 : 1);
  `, require.resolve("../crash-records.cjs"), dir], { encoding: "utf8" });
  assert.equal(child.status, 77, child.stderr);
  assert.equal(store.beginRun(), true);
  assert.equal(store.beginRun(), true);
  assert.deepEqual(store.listPending().map(({ reason, version }) => ({ reason, version })), [
    { reason: "unexpected-shutdown", version: "1.2.2" },
  ]);
  // A second instance that did not acquire the Electron lock cannot clear the owner's marker.
  createCrashStore(dir, { version: "1.2.3" }).endRun();
  assert.equal(fs.existsSync(path.join(store.root, "active-run.json")), true);
  store.endRun();
  const next = createCrashStore(dir, { version: "1.2.3" });
  assert.equal(next.beginRun(), true);
  assert.equal(next.listPending().length, 1);
  next.endRun();
});

test("a fatal startup error survives restart with only allowlisted application frames", t => {
  const { dir, store } = fixture(t);
  assert.equal(store.beginRun(), true);
  const app = path.dirname(require.resolve("../crash-records.cjs"));
  const stack = [
    "Error: secret-message", "    at secretFunction (" + path.join(app, "main.cjs") + ":12:3)",
    "    at unknown (" + path.join(dir, "main.cjs") + ":18:4)",
    "    at " + path.join(app, "private-source.cjs") + ":88:9",
    "    at " + path.join(app, "updates.cjs") + ":19:2",
  ].join("\n");
  const recorded = store.record({ processType: "main", reason: "startup-failure", exitCode: 1,
    error: { stack, message: "private-prompt" }, workspace: dir });
  assert.deepEqual(recorded.frames, ["main.cjs:12:3", "updates.cjs:19:2"]);
  const file = path.join(store.root, "reports", recorded.reportId + ".json");
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /secret|private|workspace|cf-crash-store/i);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(store.beginRun(), true);
  assert.deepEqual(store.listPending(), [recorded]);
  store.endRun();
});

test("kept reports and edited notes persist across launches while renderer incidents leave the app running", t => {
  const { dir, store } = fixture(t);
  assert.equal(store.beginRun(), true);
  assert.equal(store.record({ processType: "renderer", reason: "clean-exit" }), null);
  const a = store.record({ processType: "renderer", reason: "oom", exitCode: -9 });
  const b = store.record({ processType: "renderer", reason: "crashed" });
  assert.equal(fs.existsSync(path.join(store.root, "active-run.json")), true);
  assert.throws(() => store.setDescription(a.reportId, "x".repeat(2001)), /2000/);
  assert.equal(store.setDescription(a.reportId, "  Reopened a chat. ").description, "Reopened a chat.");
  assert.throws(() => store.keep("../active-run"), /Invalid/);
  store.keep(b.reportId);
  store.endRun();
  const next = createCrashStore(dir, { version: "1.2.4" });
  next.beginRun();
  assert.deepEqual(next.listPending(), [{ ...a, description: "Reopened a chat." }]);
  next.keep(a.reportId);
  assert.deepEqual(next.listPending(), []);
  assert.equal(fs.existsSync(path.join(next.root, "reports", b.reportId + ".json")), true);
  next.endRun();
});

test("a deferred report becomes due after one week while fresh incidents stay pending", t => {
  const { dir, store } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const old = store.record({ processType: "main", reason: "unexpected-shutdown" });
  store.keep(old.reportId);
  store.defer(old.reportId);
  const fresh = store.record({ processType: "renderer", reason: "crashed" });
  const next = createCrashStore(dir, { version: "1.2.4" });
  assert.deepEqual(next.listPending(), [fresh]);

  t.mock.timers.tick(7 * 24 * 60 * 60 * 1000 - 1);
  assert.deepEqual(next.listPending(), [fresh]);
  t.mock.timers.tick(1);
  assert.ok(next.listPending().some(report => report.reportId === old.reportId));
  next.keep(old.reportId);
  assert.deepEqual(next.listPending(), [fresh]);
});

test("repeated crashes keep at most twenty incident files and prune old acknowledgements", t => {
  const { store } = fixture(t);
  const first = store.record({ processType: "renderer", reason: "crashed" });
  store.defer(first.reportId);
  store.keep(first.reportId);
  let latest;
  for (let i = 0; i < 21; i++) latest = store.record({ processType: "renderer", reason: "oom" });
  const names = fs.readdirSync(path.join(store.root, "reports"));
  assert.equal(names.length, 20);
  assert.ok(names.includes(latest.reportId + ".json"));
  assert.ok(names.every(name => !name.startsWith(first.reportId)));
});

test("a corrupt marker can be replaced; inaccessible storage cannot crash the caller", t => {
  const { store } = fixture(t);
  fs.mkdirSync(store.root);
  fs.writeFileSync(path.join(store.root, "active-run.json"), "{");
  assert.equal(store.beginRun(), true);
  assert.deepEqual(store.listPending(), []);
  store.endRun();
  const file = path.join(store.root, "bad-home");
  fs.writeFileSync(file, "");
  const blocked = createCrashStore(file, { version: "1.2.3" });
  assert.equal(blocked.beginRun(), false);
  assert.equal(blocked.record({ processType: "main", reason: "uncaught-exception" }), null);
  assert.deepEqual(blocked.listPending(), []);
});
