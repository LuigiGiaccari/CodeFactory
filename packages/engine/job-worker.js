import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { killGroup, startProcess } from "./command.js";
import { jobDirectory, publish, read, tailBytes } from "./job-store.js";
import { retainedJobLog } from "./job-log.js";
import { observeJob } from "./lesson-observations.js";
import { setWorkspaceStorageAliases } from "./workspace-storage.js";
import { withWorktreeRun } from "./worktrees.js";
import { compareEvidence, workspaceEvidence } from "./workspace-evidence.js";

// Each worker owns exactly one approved process tree and one private job directory.
const [dir,home] = process.argv.slice(2);
const request = await read(path.join(dir,"request.json"));
if (request.lesson?.folderIdentity)
  setWorkspaceStorageAliases(request.lesson.projectMemoryHome,{[request.workspace]:request.lesson.folderIdentity});
const tails = {stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
const log = retainedJobLog();
// The extra byte distinguishes a clipped stream from one that just fits.
const retainedBytes = tailBytes + 1;
let truncated = false, revision = 0, lastOutputAt = null;
function collect(stream,chunk) {
  // Heartbeats advance updatedAt even while a command is silent.
  if (chunk.length) lastOutputAt = new Date().toISOString();
  log.append(chunk);
  const tail=tails[stream];
  tails[stream]=Buffer.concat([tail.subarray(Math.max(0,tail.length+chunk.length-retainedBytes)),chunk.subarray(-retainedBytes)]);
  revision++;
}
function output() {
  // Keep compiler errors visible even if a buffered stdout pipe drains last.
  const separator=tails.stdout.length && tails.stderr.length ? "\n" : "";
  const available=tailBytes-separator.length;
  const stdoutLimit=available-Math.min(tails.stderr.length,Math.floor(available/2));
  const stderrLimit=available-Math.min(tails.stdout.length,stdoutLimit);
  return last(tails.stdout,stdoutLimit)+separator+last(tails.stderr,stderrLimit);
}
function decodeTail(bytes,limit) {
  let start=Math.max(0,bytes.length-limit);
  if (start) while ((bytes[start]&0xc0)===0x80) start++;
  return bytes.toString("utf8",start);
}
function last(bytes,limit) {
  const text=decodeTail(bytes,limit);
  if (Buffer.byteLength(text)<=limit) return text;
  // Invalid output bytes can expand to three-byte replacement characters.
  truncated=true;
  return decodeTail(Buffer.from(text),limit);
}
async function save(state,detail={}) {
  const receipt = {state,...detail,pid:process.pid,updatedAt:new Date().toISOString(),lastOutputAt,output:output(),
    truncated:truncated || tails.stdout.length+tails.stderr.length+Number(!!tails.stdout.length && !!tails.stderr.length)>tailBytes};
  if (request.lesson && ["succeeded","failed"].includes(state)) {
    try { await observeJob(request,receipt); }
    catch { receipt.lessonPending=true; } // A reader can reconcile this exact result after recovery.
  }
  await publish(dir,receipt);
}
async function cancellationRequested() {
  try { await fs.access(path.join(dir,"cancel")); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function run() {
  if (await cancellationRequested()) return save("cancelled");
  const {cwd} = await jobDirectory(request.workspace,request.folder);
  const child = startProcess(request.executable,request.args,cwd,{monitorOwner:true});
  child.stdout.on("data",chunk=>collect("stdout",chunk));
  child.stderr.on("data",chunk=>collect("stderr",chunk));
  if (process.platform !== "win32") child.once("exit",()=>killGroup(child));
  let ended, cancelled=false;
  child.once("error",error=>{ended={error:error.message};});
  child.once("close",(exitCode,signal)=>{ended ??= {exitCode,signal};});
  let publishedAt=0, publishedRevision=-1;
  let loggedAt=0, loggedRevision=0;
  try {
    while (!ended) {
      if (!cancelled && await cancellationRequested()) { cancelled=true; killGroup(child); }
      if (revision !== loggedRevision && Date.now()-loggedAt >= 1000) {
        loggedRevision=revision;
        await log.save(dir);
        loggedAt=Date.now();
      }
      if (revision !== publishedRevision || Date.now()-publishedAt > 5000) {
        publishedRevision=revision;
        await save("running");
        publishedAt=Date.now();
      }
      await delay(150);
    }
    const state = cancelled ? "cancelled" : ended.exitCode === 0 ? "succeeded" : "failed";
    if (loggedRevision !== revision) await log.save(dir);
    if (request.evidence?.complete && !cancelled) {
      const {receipt}=await workspaceEvidence(request.workspace);
      ended.workspaceAtExit=compareEvidence(request.evidence,receipt);
    }
    await save(state,ended);
  } finally {
    if (!ended) killGroup(child);
  }
}

try { await withWorktreeRun(home,request.workspace,run,request.id); }
catch (error) { await save("failed",{error:error.message}); process.exitCode=1; }
