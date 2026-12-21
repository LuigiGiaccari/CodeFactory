import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readJson } from "./private-json.js";
import { publishJournal } from "./sessions.js";

export const terminal = state => ["succeeded","failed","cancelled","interrupted"].includes(state);
export const tailBytes = 32 * 1024;
export const read = async file => JSON.parse(await fs.readFile(file,"utf8"));

export function relativeJobFolder(folder = "") {
  if (typeof folder !== "string" || /^[\\/]/.test(folder) || /[:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(folder) ||
      folder.split(/[\\/]/).includes("..")) {
    throw Error("Enter a folder relative to the workspace, without '..'.");
  }
  const parts=folder.split(/[\\/]/).filter(part=>part && part!==".");
  if (parts.some(part => part.toLowerCase()===".git"))
    throw Error("Choose a working folder outside Git metadata.");
  if (process.platform==="win32" && parts.some(part=>/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))
    throw Error("Choose a working folder without Windows path aliases.");
  return parts.join("/");
}

export async function jobDirectory(workspace, folder = "") {
  const cwd = path.join(workspace,relativeJobFolder(folder));
  let actual;
  try {
    actual = await fs.realpath(cwd);
    if (!(await fs.stat(actual)).isDirectory()) throw Error();
  } catch {
    throw Error("The working folder must be an existing directory in this workspace.");
  }
  if (path.relative(cwd,actual)) throw Error("Choose a working folder without redirected path components.");
  return {cwd:actual,folder:path.relative(workspace,actual).split(path.sep).join("/")};
}

export async function publish(dir, state) {
  const file = path.join(dir,"state.json");
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp,JSON.stringify(state),{flag:"wx",mode:0o600});
    await publishJournal(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

export async function snapshot(dir, request) {
  const file = path.join(dir,"state.json");
  const starting = {state:"starting",updatedAt:request.startedAt};
  const state = await readJson(file,starting);
  if (!terminal(state.state)) {
    // The worker refreshes every five seconds. Never signal a PID from disk.
    // A vanished worker or stale lease after a restart is reported explicitly.
    let interrupted = Date.now() - Date.parse(state.updatedAt) > 60_000;
    if (state.pid && !interrupted) {
      try { process.kill(state.pid,0); }
      catch (error) { if (error.code === "ESRCH") interrupted=true; }
    }
    if (interrupted) {
      // The worker can publish its final state and exit between the file read
      // and the PID check. A renewed heartbeat also supersedes a stale lease.
      const latest = await readJson(file,state);
      if (latest.state !== state.state || latest.updatedAt !== state.updatedAt || latest.pid !== state.pid) return latest;
      return {...latest,state:"interrupted"};
    }
  }
  return state;
}
