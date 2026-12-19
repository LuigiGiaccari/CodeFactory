import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { publishJournal } from "./sessions.js";

export const terminal = state => ["succeeded","failed","cancelled","interrupted"].includes(state);
export const tailBytes = 32 * 1024;
export const read = async file => JSON.parse(await fs.readFile(file,"utf8"));

export async function publish(dir, state) {
  const file = path.join(dir,"state.json");
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp,JSON.stringify(state),{flag:"wx",mode:0o600});
    await publishJournal(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

export async function snapshot(dir, request) {
  let state;
  try { state = await read(path.join(dir,"state.json")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    state = {state:"starting",updatedAt:request.startedAt};
  }
  if (!terminal(state.state)) {
    // The worker refreshes every five seconds. Never signal a PID from disk.
    // A vanished worker or stale lease after a restart is reported explicitly.
    let interrupted = Date.now() - Date.parse(state.updatedAt) > 60_000;
    if (state.pid && !interrupted) {
      try { process.kill(state.pid,0); }
      catch (error) { if (error.code === "ESRCH") interrupted=true; }
    }
    if (interrupted) state = {...state,state:"interrupted"};
  }
  return state;
}
