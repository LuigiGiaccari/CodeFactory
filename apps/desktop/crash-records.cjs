const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fileURLToPath } = require("node:url");
const schema = fs.existsSync(path.join(__dirname, "engine", "desktop-crash.js"))
  ? require("./engine/desktop-crash.js") : require("../../packages/engine/desktop-crash.js");

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const retention = 20;
const reminderDelay = 7 * 24 * 60 * 60 * 1000;
const header = { formatVersion: 1, product: "CodeFactory", kind: "desktop-crash" };

function applicationFrames(error) {
  const frames = [];
  try {
    const stack = error?.stack;
    if (typeof stack !== "string") return frames;
    for (const line of stack.slice(0, 16384).split("\n").slice(1)) {
      const location = /^\s*at (?:[^\n]*? \()?(.+):([1-9]\d{0,6}):([1-9]\d{0,6})\)?\s*$/.exec(line);
      if (!location) continue;
      const file = location[1].startsWith("file:") ? fileURLToPath(location[1]) : location[1];
      if (path.dirname(file) !== __dirname) continue;
      const frame = path.basename(file) + ":" + location[2] + ":" + location[3];
      if (schema.isCrashFrame(frame)) frames.push(frame);
      if (frames.length === 8) break;
    }
  } catch { /* An exception can have a custom stack getter. */ }
  return frames;
}

function readJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 32768) throw Error("Invalid local crash record.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, record) {
  // Only the Desktop singleton writes these files. Reuse its temporary path
  // across launches so an interrupted write can be replaced on retry.
  const tmp = file + ".writing";
  fs.rmSync(tmp, { force: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function createCrashStore(userData, { version }) {
  const root = path.join(userData, "crashes");
  const reports = path.join(root, "reports");
  const active = path.join(root, "active-run.json");
  let runId;

  function reportPath(id) {
    if (typeof id !== "string" || !uuid.test(id)) throw Error("Invalid crash report ID.");
    return path.join(reports, id + ".json");
  }

  function readReport(id) {
    const value = readJson(reportPath(id));
    const record = { ...header, ...schema.crashDiagnostics(value, id) };
    if (typeof value.description === "string" && value.description.trim())
      record.description = value.description.trim().slice(0, 2000);
    return record;
  }

  function discardFiles(id) {
    const file = reportPath(id);
    fs.rmSync(file, { force: true });
    for (const suffix of [".kept", ".deferred", ".submission.json"]) {
      fs.rmSync(path.join(reports, id + suffix), { force: true });
    }
  }

  function records() {
    let names;
    try { names = fs.readdirSync(reports); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    const result = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!name.endsWith(".json") || !uuid.test(id)) continue;
      try { result.push(readReport(id)); } catch { /* Skip damaged files individually. */ }
    }
    return result.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }

  function prune(currentId) {
    const previous = records().filter(record => record.reportId !== currentId);
    for (const record of previous.slice(retention - 1)) discardFiles(record.reportId);
  }

  function isPending({ reportId }) {
    if (fs.existsSync(path.join(reports, reportId + ".kept"))) return false;
    try {
      const { remindAfter } = readJson(path.join(reports, reportId + ".deferred"));
      return !Number.isFinite(remindAfter) || Date.now() >= remindAfter;
    } catch { return true; } // A missing or unreadable reminder leaves the report available.
  }

  function newRecord(id, processType, reason) {
    const record = { ...header, reportId: id, createdAt: new Date().toISOString(), version,
      platform: process.platform, architecture: process.arch, processType, reason };
    return { ...header, ...schema.crashDiagnostics(record, id) };
  }

  // The caller must own Electron's single-instance lock before beginning a
  // run. Consequently a previous marker is stale even when the OS reuses a PID.
  function beginRun() {
    if (runId) return true;
    try {
      fs.mkdirSync(reports, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(reports)) {
        const suffix = name.endsWith(".deferred.writing") ? ".deferred.writing" : ".json.writing";
        if (name.endsWith(suffix) && uuid.test(name.slice(0, -suffix.length)))
          fs.rmSync(path.join(reports, name), { force: true });
      }
      let previous;
      try {
        const value = readJson(active);
        if (value?.processType === "main" && value.reason === "unexpected-shutdown" && uuid.test(value.reportId))
          previous = schema.crashDiagnostics(value, value.reportId);
      } catch (error) {
        if (error.code && error.code !== "ENOENT") throw error;
      }
      if (previous) {
        const id = previous.reportId;
        const file = reportPath(id);
        if (!fs.existsSync(file)) {
          writeJson(file, { ...header, ...previous, createdAt: new Date().toISOString() });
          prune(id);
        }
      }
      const next = newRecord(randomUUID(), "main", "unexpected-shutdown");
      writeJson(active, next);
      runId = next.reportId;
      return true;
    } catch { return false; }
  }

  function endRun() {
    if (!runId) return;
    try {
      fs.rmSync(active, { force: true });
      runId = undefined;
    } catch { /* Crash tracking must never block exit. */ }
  }

  function record({ processType, reason, exitCode, error }, priorRendererId) {
    if (!["main", "renderer"].includes(processType) || !schema.isCrashReason(reason)) return null;
    try {
      fs.mkdirSync(reports, { recursive: true, mode: 0o700 });
      const fatal = processType === "main" && ["startup-failure", "uncaught-exception"].includes(reason);
      const id = processType === "renderer" && priorRendererId ? priorRendererId :
        fatal && runId ? runId : randomUUID();
      const value = newRecord(id, processType, reason);
      if (Number.isSafeInteger(exitCode) && exitCode >= -2147483648 && exitCode <= 4294967295) value.exitCode = exitCode;
      const frames = applicationFrames(error);
      if (frames.length) value.frames = frames;
      writeJson(reportPath(id), value);
      if (fatal) endRun();
      try { prune(id); } catch { /* The new report is already durable. */ }
      return value;
    } catch { return null; }
  }

  return {
    root, beginRun, endRun, record,
    listPending() {
      try { return records().filter(isPending); }
      catch { return []; }
    },
    keep(id) {
      readReport(id);
      try { fs.writeFileSync(path.join(reports, id + ".kept"), "", { flag: "wx", mode: 0o600 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    },
    defer(id) {
      readReport(id);
      writeJson(path.join(reports, id + ".deferred"), { remindAfter: Date.now() + reminderDelay });
      fs.rmSync(path.join(reports, id + ".kept"), { force: true });
    },
    setDescription(id, description) {
      if (typeof description !== "string" || description.trim().length > 2000)
        throw Error("Enter up to 2000 characters for the crash report description.");
      const value = readReport(id);
      if (description.trim()) value.description = description.trim();
      else delete value.description;
      writeJson(reportPath(id), value);
      return value;
    },
  };
}

module.exports = { createCrashStore };
