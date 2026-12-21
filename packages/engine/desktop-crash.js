// Shared by the synchronous Desktop crash recorder and the GitHub issue preview.
const reasons = new Set([
  "unexpected-shutdown", "uncaught-exception", "startup-failure", "initialization-failed",
  "preload-failure", "blank-window", "crashed", "oom", "failed-to-load", "killed", "abnormal-exit",
  "launch-failed", "integrity-failure", "memory-eviction",
]);
const modules = new Set([
  "main.cjs", "preload.cjs", "review-preload.cjs", "browser.cjs", "workspace-files.cjs",
  "updates.cjs", "projects.cjs", "menu.cjs", "review-revisions.cjs", "crash-records.cjs",
]);

export function isCrashReason(value) {
  return reasons.has(value);
}

export function isCrashFrame(value) {
  if (typeof value !== "string") return false;
  const match = /^([a-z-]+\.cjs):[1-9]\d{0,6}:[1-9]\d{0,6}$/.exec(value);
  return Boolean(match && modules.has(match[1]));
}

export function crashDiagnostics(record, id) {
  if (!record || record.kind !== "desktop-crash" || record.product !== "CodeFactory" || record.reportId !== id ||
      typeof id !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) ||
      record.formatVersion !== 1 || !["main","renderer"].includes(record.processType) || !isCrashReason(record.reason)) {
    throw new Error("Invalid desktop crash report.");
  }
  // Only these fields may leave the local crash store. Do not copy the raw record.
  const details = {reportId:id, processType:record.processType, reason:record.reason};
  if (typeof record.createdAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(record.createdAt))
    details.createdAt = record.createdAt;
  if (typeof record.version === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)(?:\.\d{1,5})?)?$/.test(record.version))
    details.version = record.version;
  if (["win32","darwin","linux"].includes(record.platform)) details.platform = record.platform;
  if (["x64","arm64","ia32","arm"].includes(record.architecture)) details.architecture = record.architecture;
  if (Number.isSafeInteger(record.exitCode)) details.exitCode = record.exitCode;
  if (Array.isArray(record.frames)) {
    const frames = record.frames.filter(isCrashFrame).slice(0,8);
    if (frames.length) details.frames = frames;
  }
  return details;
}
