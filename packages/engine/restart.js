import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readSession, renamedConversationTitle, withSession } from "./sessions.js";
import { outsideWorkspace } from "./private-directory.js";
import { lockEdit, NonRegularWorkspacePath, targetFile } from "./workspace.js";
import { withWorktreeRun } from "./worktrees.js";
import { replacementFileLimit, unchanged, validText } from "./text-file.js";
import { hunk } from "./replacement.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const key = name => process.platform === "win32" ? name.toLowerCase() : name;
const modeOf = mode => process.platform === "win32" ? 0 : mode & 0o777;
const same = (left,right) => left?.hash === right?.hash && left?.mode === right?.mode;

async function blobPath(home,root,hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid private checkpoint.");
  return outsideWorkspace(path.join(home,"checkpoints",hash),root);
}

async function storeBlob(home,root,bytes) {
  const hash=digest(bytes), file=await blobPath(home,root,hash);
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+"."+randomUUID();
  async function verifyExisting() {
    if (digest(await fs.readFile(file))!==hash) throw Error("The existing private checkpoint is damaged.");
  }
  try {
    await verifyExisting();
  } catch (error) {
    if (error.code!=="ENOENT") throw error;
    try {
      await fs.writeFile(tmp,bytes,{flag:"wx",mode:0o600});
      try { await fs.link(tmp,file); }
      catch (race) {
        if (race.code!=="EEXIST") throw race;
        await verifyExisting();
      }
    } finally { await fs.rm(tmp,{force:true}); }
  }
  return hash;
}

async function blob(home,root,ref) {
  if (!ref) return null;
  const file=await blobPath(home,root,ref.hash);
  const data=await fs.readFile(file);
  if (digest(data)!==ref.hash) throw Error("The private checkpoint is damaged.");
  return data;
}

async function fileBytes(file,stat) {
  if (!stat) return null;
  if (stat.size>replacementFileLimit || stat.nlink!==1) throw Error("File is too large or has multiple hard links.");
  const handle=await fs.open(file,"r");
  try {
    if (!unchanged(await handle.stat(),stat)) throw Error("File changed while reading a checkpoint.");
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw Error("File changed while reading a checkpoint.");
      offset+=bytesRead;
    }
    if (!unchanged(await handle.stat(),stat)) throw Error("File changed while reading a checkpoint.");
    return bytes;
  } finally { await handle.close(); }
}

// Persist the intended change before replacing the workspace file. An
// interrupted edit remains explicitly unverified rather than authorizing a restore.
async function prepareEdit({home,root,start,recordChange,clean,session},{file,stat,content,mode}) {
  const edit={start,path:path.relative(root,file).split(path.sep).join("/"),root:digest(key(root)),pending:true};
  let bytes;
  if (stat && (stat.size>replacementFileLimit || stat.nlink!==1)) {
    edit.unavailable=true;
    edit.writtenHash=digest(content);
  }
  else {
    bytes=await fileBytes(file,stat);
    // Binary content overwritten by a full write can still be recovered exactly.
    edit.before=bytes && {hash:await storeBlob(home,root,bytes),mode:modeOf(stat.mode)};
    edit.after={hash:await storeBlob(home,root,Buffer.from(content)),mode:modeOf(mode)};
  }
  return {edit,async finish() {
    delete edit.pending;
    edit.ownerSessionId = session.sessionId;
    if (!edit.unavailable && same(edit.before,edit.after)) edit.lineChanges={added:0,removed:0};
    if (recordChange && (edit.unavailable || !same(edit.before,edit.after))) {
      const preview=edit.unavailable ? "Diff unavailable for this file." : diff(bytes,Buffer.from(content),clean,edit);
      await recordChange(edit.path,preview,edit.lineChanges);
    }
  }};
}

export async function captureEdits(context,files) {
  const prepared=[];
  for (const file of files) prepared.push(await prepareEdit(context,file));
  const edits=prepared.map(item=>item.edit);
  (context.session.checkpointEdits ??= []).push(...edits);
  await context.save();
  return {
    finish:async()=>{
      for (const item of prepared) await item.finish();
      await context.save();
    },
    cancel:async()=>{
      context.session.checkpointEdits=context.session.checkpointEdits.filter(edit=>!edits.includes(edit));
      await context.save();
    },
  };
}

export async function captureEdit(context,file) {
  return (await captureEdits(context,[file])).finish;
}

// Each finished checkpoint identifies the exact bytes written by the assistant.
// Compare only the newest write per path in this workspace. The separate
// observation cache can advance without altering the immutable restart data.
export async function inspectExternalChanges(root,session,signal,fingerprints) {
  const latest=new Map(), rootKey=digest(key(root));
  for (const [index,edit] of (session.checkpointEdits ?? []).entries()) {
    if (edit.root===rootKey) latest.set(key(edit.path),{index,edit});
  }
  if (!latest.size) return;
  const observations={}, changes=[];
  for (const {index,edit} of latest.values()) {
    signal?.throwIfAborted();
    const written=edit.after?.hash ?? edit.writtenHash;
    if (edit.pending || !written) continue;
    const previous=session.fileObservations?.[index];
    let stamp,hash;
    try {
      const {file,stat}=await targetFile(root,edit.path);
      if (stat) {
        stamp=[stat.dev,stat.ino,stat.size,stat.ctimeMs,stat.mtimeMs,stat.nlink].join("/");
        if (previous?.stamp===stamp) hash=previous.hash;
        else if (stat.size>replacementFileLimit || stat.nlink!==1) hash="unavailable";
        else {
          // Keystrokes and overlapping draft estimates can observe the same
          // version before a completed request acknowledges the change.
          let cached=fingerprints.get(file);
          if (cached?.stamp!==stamp) {
            cached={stamp,hash:fileBytes(file,stat).then(digest)};
            fingerprints.set(file,cached);
            if (fingerprints.size>1024) fingerprints.delete(fingerprints.keys().next().value);
          }
          try { hash=await cached.hash; }
          catch (error) {
            if (fingerprints.get(file)===cached) fingerprints.delete(file);
            throw error;
          }
        }
      }
    } catch (error) {
      if (error instanceof NonRegularWorkspacePath) hash="unavailable";
      else if (!["ENOENT","ENOTDIR"].includes(error.code)) {
        // A locked or concurrently replaced file may become readable next turn.
        if (previous) observations[index]=previous;
        continue;
      }
    }
    hash ??= "missing";
    if (hash!==(previous?.hash ?? written))
      changes.push({path:edit.path,status:hash==="missing" ? "deleted" : hash==="unavailable" ? "unavailable" : "changed"});
    observations[index]={stamp,hash};
  }
  return {observations,changes};
}

export function turnPoints(session) {
  const result=[];
  const drafts=new Map((session.restartTurns || []).filter(mark=>typeof mark.draft==="string").map(mark=>[mark.start,mark.draft]));
  session.messages.forEach((m,index)=>{
    if (m.role==="user" && !m.sideQuestion && !m.steering) result.push({start:index,turn:result.length+1,text:drafts.get(index) ?? m.content});
  });
  return result;
}

function pointAt(session,turn) {
  const point=turnPoints(session)[turn-1];
  if (!Number.isSafeInteger(turn) || !point) throw Error("Select an existing user turn.");
  return point;
}

// Count complete lines in the exact before/after text, independently of clipped review excerpts.
function changedLineCounts(before,after) {
  if (before.length + after.length > 512 * 1024) return;
  const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const old = lines(before), next = lines(after);
  let start = 0, end = old.length, nextEnd = next.length;
  while (start < end && start < nextEnd && old[start] === next[start]) start++;
  while (end > start && nextEnd > start && old[end-1] === next[nextEnd-1]) { end--; nextEnd--; }
  const removed = end-start, added = nextEnd-start;
  if (!added || !removed) return {added,removed};
  // Bound the longest-common-subsequence calculation on large replacements.
  if (added * removed > 250000) return;
  const matches = new Uint32Array(added+1);
  for (let i=start;i<end;i++) {
    let diagonal = 0;
    for (let j=1;j<=added;j++) {
      const previous = matches[j];
      matches[j] = old[i] === next[start+j-1] ? diagonal+1 : Math.max(previous,matches[j-1]);
      diagonal = previous;
    }
  }
  return {added:added-matches[added],removed:removed-matches[added]};
}

export function diff(current,desired,clean,edit) {
  let before=current?.toString("utf8") ?? "", after=desired?.toString("utf8") ?? "";
  if (!validText(before) || !validText(after) || current && !current.equals(Buffer.from(before)) ||
      desired && !desired.equals(Buffer.from(after))) {
    if (clean) return "Binary file changed.";
    let offset=0;
    while (current && desired && offset<current.length && offset<desired.length && current[offset]===desired[offset]) offset++;
    const describe=bytes=>bytes ? bytes.length+" bytes (SHA-256 "+digest(bytes)+")" : "absent";
    return ["Binary change at byte "+offset+".","- "+describe(current),"+ "+describe(desired),
      "- "+(current?.subarray(offset,offset+24).toString("hex") || "(end)"),
      "+ "+(desired?.subarray(offset,offset+24).toString("hex") || "(end)")].join("\n");
  }
  if (clean) {
    const sameText=before===after;
    const cleanBefore=clean(before), cleanAfter=clean(after);
    if (edit && before === cleanBefore && after === cleanAfter) edit.lineChanges=changedLineCounts(before,after);
    before=cleanBefore;
    after=cleanAfter;
    if (!sameText && before===after) return "The change affects redacted text.";
  } else if (edit) edit.lineChanges=changedLineCounts(before,after);
  if (before===after) return "File metadata or existence changes; text is identical.";
  let offset=0;
  while (offset<before.length && offset<after.length && before[offset]===after[offset]) offset++;
  return hunk(before,after,offset);
}

// A metered suggestion updates the ledger and timestamp without changing the
// transcript or the fork. Hash the restart inputs independently of those saves.
function restartSourceRevision(source) {
  const hash=createHash("sha256");
  for (const entries of [source.messages,source.restartTurns,source.checkpointEdits,source.projectRoots]) {
    for (const entry of entries ?? []) hash.update(JSON.stringify(entry)).update("\n");
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function inspect(home,root,source,turn,sourceRevision) {
  const point=pointAt(source,turn);
  const unavailable=new Set();
  const changes=new Map();
  const checkpointed=(source.restartTurns || []).some(entry=>entry.start===point.start);
  if (!checkpointed)
    unavailable.add("This turn predates file checkpoints.");
  for (const edit of source.checkpointEdits || []) {
    if (edit.start<point.start) continue;
    if (edit.pending || edit.unavailable || edit.root!==digest(key(root))) { unavailable.add(edit.path); continue; }
    const name=key(edit.path), previous=changes.get(name);
    if (previous && !same(previous.after,edit.before)) unavailable.add(edit.path);
    changes.set(name,{path:edit.path,before:previous ? previous.before : edit.before,after:edit.after});
  }
  const files=[];
  const remaining=[];
  const revisionParts=[source.sessionId,sourceRevision,turn,key(root)];
  const unavailablePaths=new Set([...unavailable].map(key));
  for (const edit of changes.values()) {
    if (same(edit.before,edit.after)) continue;
    let current, desired, conflict=false, satisfied=false, detail;
    try {
      const {file,stat}=await targetFile(root,edit.path);
      current=await fileBytes(file,stat);
      const observed=current && {hash:digest(current),mode:modeOf(stat.mode)};
      satisfied=same(observed,edit.before);
      conflict=!satisfied && !same(observed,edit.after);
      revisionParts.push(edit,observed);
      desired=await blob(home,root,edit.before);
      detail=satisfied ? "Already at the checkpoint. No write is needed." : diff(current,desired);
    } catch { conflict=true; detail="Cannot safely read this file or its private checkpoint."; }
    files.push({path:edit.path,action:edit.before?"restore":"remove",diff:detail,conflict,alreadyRestored:satisfied,
      selectable:checkpointed && !unavailablePaths.has(key(edit.path)) && !conflict && !satisfied});
    if (!satisfied) remaining.push(edit);
  }
  const preview={turn,prompt:point.text,files,unavailable:[...unavailable],
    canRestore:unavailable.size===0 && files.every(file=>!file.conflict),
    revision:digest(JSON.stringify([revisionParts,files,[...unavailable]]))};
  return {point,preview,remaining};
}

function selectedRestoreFiles(preview,paths) {
  if (!Array.isArray(paths) || !paths.length) throw Error("Select at least one available file from the preview.");
  const chosen=new Set(paths);
  const files=preview.files.filter(file=>file.selectable && chosen.has(file.path));
  if (files.length!==paths.length) throw Error("The selection contains an unavailable or repeated file. Review the current files.");
  return files;
}

async function apply(home,root,edit,reverse=false) {
  const {file,stat}=await targetFile(root,edit.path);
  const actual=await fileBytes(file,stat);
  const observed=actual && {hash:digest(actual),mode:modeOf(stat.mode)};
  const expected=reverse?edit.before:edit.after, desired=reverse?edit.after:edit.before;
  if (!same(observed,expected)) throw Error("A file changed after review: "+edit.path);
  const tmp=path.join(path.dirname(file),".codefactory-"+randomUUID());
  try {
    if (desired) {
      await fs.writeFile(tmp,await blob(home,root,desired),{flag:"wx",mode:0o600});
      if (process.platform!=="win32") await fs.chmod(tmp,desired.mode);
    }
    const checked=await targetFile(root,edit.path);
    if (checked.file!==file || !unchanged(checked.stat,stat)) throw Error("A file changed after review: "+edit.path);
    if (!desired) await fs.unlink(file);
    else if (stat) await fs.rename(tmp,file);
    else await fs.link(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

export function restartActions(home,preferencesHome=home) {
  async function saveFork(root,source,point,{end,mode,title,latest=false}) {
    return withSession(home,root,undefined,async (fork,_root,save)=>{
      fork.messages=source.messages.slice(0,end);
      fork.mode=mode ?? "act";
      fork.title=title.slice(0,100);
      fork.outcome="ready";
      fork.forkedFrom={sessionId:source.sessionId,turn:point.turn,index:point.start};
      if (source.projectRoots) fork.projectRoots = [...source.projectRoots];
      fork.restartTurns=(source.restartTurns || []).filter(mark=>mark.start<end);
      if (source.subagentTurns) fork.subagentTurns=Object.fromEntries(
        Object.entries(source.subagentTurns).filter(([start])=>Number(start)<end));
      fork.checkpointEdits=(source.checkpointEdits || []).filter(edit=>edit.start<end);
      // Earlier turns may predate the current context projection or configuration.
      // A fork at the end can carry forward the settings in effect there.
      if (latest) {
        for (const key of ["actPermissions","spendingBudget","conversationModel","customizations","compaction"]) {
          if (source[key] !== undefined) fork[key] = source[key];
        }
      }
      // Billing, jobs, schedules and writable plans belong to the source session.
      await save();
      return fork.sessionId;
    },false,preferencesHome);
  }
  return {
    selectedRestoreFiles,
    async forkLatest({workspace,sessionId}) {
      if (!sessionId) throw Error("Select a saved conversation to fork.");
      return withWorktreeRun(home,workspace,()=>withSession(home,workspace,sessionId,async (source,root)=>{
        const point=turnPoints(source).at(-1);
        if (!point) throw Error("Send a message before forking this conversation.");
        const title=await renamedConversationTitle(home,root,sessionId) || source.title || point.text;
        const forkId=await saveFork(root,source,point,{end:source.messages.length,mode:source.mode,title:"Fork: "+title,latest:true});
        return {sessionId:forkId};
      }));
    },
    async restartPoints({workspace,sessionId,includeIndices=false,includeMessages=false}) {
      const session=await readSession(home,workspace,sessionId), points=turnPoints(session);
      return points.map(({turn,start,text},i)=>{
        const point={turn,text:includeMessages || text.length<=160?text:text.slice(0,159)+"…",...(includeIndices && {index:start})};
        if (includeMessages) {
          const messages=session.messages.slice(start+1,points[i+1]?.start);
          point.answer=messages.filter(m=>m.role==="assistant" && !m.sideQuestion && typeof m.content==="string")
            .map(m=>m.content).join("\n\n");
        }
        return point;
      });
    },
    async previewRestart({workspace,sessionId,turn}) {
      const root=await fs.realpath(workspace || process.cwd());
      const source=await readSession(home,root,sessionId);
      return (await inspect(home,root,source,turn,restartSourceRevision(source))).preview;
    },
    async restart({workspace,sessionId,turn,restore=false,revision,selectedPaths}) {
      if (!sessionId || typeof restore!=="boolean" || !restore && selectedPaths!==undefined)
        throw Error("Select a conversation and restart option.");
      return withWorktreeRun(home,workspace,()=>withSession(home,workspace,sessionId,async (source,root)=>{
        const point=pointAt(source,turn), restored=[], locks=[];
        try {
          if (restore) {
            const sourceRevision=restartSourceRevision(source);
            const review=await inspect(home,root,source,turn,sourceRevision);
            if (!revision || revision!==review.preview.revision || selectedPaths===undefined && !review.preview.canRestore)
              throw Error("Restore is unavailable or the preview changed. Review the current files.");
            const files=selectedPaths===undefined ? review.preview.files : selectedRestoreFiles(review.preview,selectedPaths);
            const chosen=new Set(files.map(file=>file.path));
            for (const file of files) locks.push(await lockEdit((await targetFile(root,file.path)).file));
            const checked=await inspect(home,root,source,turn,sourceRevision);
            if (checked.preview.revision!==revision) throw Error("Files changed during review.");
            for (const edit of checked.remaining) {
              if (!chosen.has(edit.path)) continue;
              await apply(home,root,edit);
              restored.push(edit);
            }
          }
          const forkId=await saveFork(root,source,point,{end:point.start,
            mode:(source.restartTurns || []).find(mark=>mark.start===point.start)?.mode,title:"Restart: "+String(point.text).trim()});
          return {sessionId:forkId,prompt:point.text,restored:restored.map(edit=>edit.path)};
        } catch (error) {
          const failed=[];
          for (const edit of restored.reverse()) {
            try { await apply(home,root,edit,true); } catch { failed.push(edit.path); }
          }
          if (failed.length) throw Error("Restore interrupted. Inspect these files before retrying: "+failed.join(", "),{cause:error});
          throw error;
        } finally { for (const unlock of locks.reverse()) await unlock(); }
      }));
    },
  };
}
