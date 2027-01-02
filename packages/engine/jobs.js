import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { workspaceStorageKey } from "./workspace-storage.js";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { commandProposal } from "./command.js";
import { jobDirectory, publish, read, snapshot, terminal } from "./job-store.js";
import { readJobLog } from "./job-log.js";
import { observeJob } from "./lesson-observations.js";
import { outsideWorkspace } from "./private-directory.js";
import { findExecutable, toolEnvironment } from "./program.js";
import { listSessions, readManifest, withSession } from "./sessions.js";
import { git, reserveWorktreeRun, withWorktreeRun } from "./worktrees.js";
import { compareEvidence, workspaceEvidence } from "./workspace-evidence.js";
import { targetFile } from "./workspace.js";

const defaultWorker = fileURLToPath(new URL("./job-worker.js",import.meta.url));
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function location(home, root, sessionId) {
  const key = workspaceStorageKey(home,root);
  return outsideWorkspace(path.join(home,"jobs",key,sessionId),root);
}
function metadata(request,state) {
  return {
    id:request.id,command:request.command,args:request.args,startedAt:request.startedAt,
    ...(Number.isSafeInteger(request.turnStart) && {turnStart:request.turnStart}),
    ...(request.folder && {folder:request.folder}),
    ...(request.name && {actionName:request.name}),
    ...(request.evidence?.head && {commit:request.evidence.head}),
    state:state.state,updatedAt:state.updatedAt,
    ...(state.lastOutputAt !== undefined && {lastOutputAt:state.lastOutputAt}),
    ...(request.lessonWarning && {lessonWarning:request.lessonWarning}),
    ...(state.lessonPending && {lessonWarning:"Project learning has not saved this job result yet."}),
    ...(state.exitCode != null && {exitCode:state.exitCode}),
    ...(state.signal && {signal:state.signal}),...(state.error && {error:state.error}),
  };
}
function checkMode(session) {
  if ((session.mode ?? "act") !== "act") throw Error("Switch to Act mode before starting a background command.");
}
async function jobsIn(parent) {
  let names;
  try { names=await fs.readdir(parent); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const items=[];
  for (const id of names.filter(id=>validId.test(id))) {
    const dir=path.join(parent,id);
    try {
      const request=await read(path.join(dir,"request.json"));
      items.push(metadata(request,await snapshot(dir,request)));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return items.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
}
export async function listWorkspaceJobs(home,workspace) {
  const root=await fs.realpath(workspace);
  const parent=await location(home,root,".");
  let owners;
  try { owners=new Set(await fs.readdir(parent)); }
  catch (error) { if (error.code==="ENOENT") return []; throw error; }
  // An approved project action can own a job before its conversation has a first message.
  const sessions=await listSessions(home,root,undefined,false,undefined,{includeArchived:true,includeDrafts:true});
  const rows=[];
  for (const {sessionId,title} of sessions) {
    if (!owners.has(sessionId)) continue;
    for (const job of await jobsIn(path.join(parent,sessionId))) rows.push({...job,sessionId,title});
  }
  const active=item=>item.state==="starting" || item.state==="running";
  return rows.sort((a,b)=>Number(active(b))-Number(active(a)) || b.updatedAt.localeCompare(a.updatedAt));
}
// Only retain a specifically requested local text file. workspaceEvidence
// already excludes private paths, links, ignored files and out-of-root paths.
function launchText(name,data) {
  if(!name) return;
  const buffer=data.get(name);
  if(!buffer || buffer.length>16384 || !/\.(txt|md|csv|tsv|js|ts|py|c|cpp|h|css)$/i.test(name))
    return {name,reason:"Excluded or unavailable · choose a changed text file up to 16 KiB"};
  const text=buffer.toString("utf8");
  if(/[\0\uFFFD]|-----BEGIN .*PRIVATE KEY|(?:password|secret|api[_-]?key|token)\s*[:=]|(?:sk-|gh[pousr]_)[a-zA-Z0-9_-]{16,}/i.test(text))
    return {name,reason:"Binary or sensitive text excluded"};
  return {name,text};
}
export function jobActions(home, activeTurn, worker=defaultWorker) {
  async function scope({workspace,sessionId}) {
    const root = await fs.realpath(workspace || process.cwd());
    const session = activeTurn?.root === root && activeTurn.session.sessionId === sessionId
      ? activeTurn.session : await readManifest(home,root,sessionId);
    return {root,session,parent:await location(home,root,session.sessionId)};
  }
  async function selected(input) {
    if (typeof input.id !== "string" || !validId.test(input.id)) throw Error("Choose a valid job ID.");
    const {parent} = await scope(input);
    const dir = path.join(parent,input.id);
    let request;
    try { request=await read(path.join(dir,"request.json")); }
    catch (error) { if (error.code === "ENOENT") throw Error("Job not found in this conversation."); throw error; }
    return {dir,request,state:await snapshot(dir,request)};
  }
  return {
    async checkJobFolder({workspace,folder}) {
      if (!workspace) throw Error("Choose a workspace.");
      const root=await fs.realpath(workspace);
      try {
        await jobDirectory(root,folder);
        return {};
      } catch (error) {
        const parts=folder.split(/[\\/]/).filter(Boolean);
        const suffix=[];
        while (parts.length) {
          const component=parts.pop(), missing=component.toLowerCase();
          try {
            const parent=await jobDirectory(root,parts.join("/"));
            const result={error:error.message,parent:parent.folder || "."};
            const close=name=>{
              // One extra, missing or mistyped character in the first absent component.
              const word=name.toLowerCase();
              if (Math.abs(word.length-missing.length)>1) return false;
              let i=0;
              while(i<word.length && word[i]===missing[i]) i++;
              return word.slice(i+Number(word.length>=missing.length))===missing.slice(i+Number(missing.length>=word.length));
            };
            const names=await fs.readdir(parent.cwd,{withFileTypes:true}).catch(()=>[]);
            const candidates=names.filter(e=>e.isDirectory() && e.name.toLowerCase()!==".git" && close(e.name)).slice(0,3);
            if (candidates.length) {
              const nearby=candidates.map(e=>[...parts,e.name].join("/"));
              const complete=[];
              if (suffix.length) for (const name of nearby) {
                const target=[name,...suffix].join("/");
                if (await jobDirectory(root,target).catch(()=>null)) complete.push(target);
              }
              result.nearby=complete.length?complete:nearby;
              if (complete.length) result.parents=nearby;
            }
            return result;
          } catch { suffix.unshift(component); }
        }
        return {error:error.message};
      }
    },
    async startJob(input) {
      const {root,session,parent} = await scope(input);
      checkMode(session);
      const {cwd,folder} = await jobDirectory(root,input.folder);
      const proposal = commandProposal({command:input.command,args:input.args},cwd);
      if (await input.approveCommand?.(proposal) !== true) throw Error("The user did not approve this background command.");
      const start = async current => {
        // The user can change modes or close the client during approval.
        checkMode(current);
        input.signal?.throwIfAborted();
        await jobDirectory(root,folder);
        const executable = await findExecutable(proposal.command,cwd);
        input.signal?.throwIfAborted();
        const id=randomUUID(), dir=path.join(parent,id);
        const name=typeof input.snapshotPath==="string" && input.snapshotPath.length<=512 ? input.snapshotPath : "";
        const {receipt:evidence,data}=await workspaceEvidence(root,{signal:input.signal,contents:!!name});
        const snapshotFile=launchText(name,data);
        const request={...proposal,workspace:root,evidence,snapshotFile,...(input.name && {name:input.name}),...(folder && {folder}),id,executable,startedAt:new Date().toISOString(),
          ...(Number.isSafeInteger(activeTurn?.start) && {turnStart:activeTurn.start})};
        if (activeTurn?.prepareLesson) {
          try { request.lesson = await activeTurn.prepareLesson(proposal,root,session.sessionId,activeTurn.start); }
          catch { request.lessonWarning="Project learning could not prepare evidence for this job."; }
        }
        await fs.mkdir(parent,{recursive:true,mode:0o700});
        await fs.mkdir(dir,{mode:0o700});
        const draft=path.join(dir,"request.tmp");
        await fs.writeFile(draft,JSON.stringify(request),{flag:"wx",mode:0o600});
        const requestFile=path.join(dir,"request.json");
        await fs.rename(draft,requestFile);
        // A project action may be the first event in a New conversation. Once the
        // validated job request exists, publish its owner before launching the worker.
        if (activeTurn?.saveDraft) {
          try { await activeTurn.saveDraft(); }
          catch (error) {
            await fs.unlink(requestFile);
            await fs.rmdir(dir);
            throw error;
          }
        }
        let child;
        try {
          child=spawn(process.execPath,[worker,dir,path.resolve(home)],{
            detached:true,windowsHide:true,cwd:path.dirname(worker),stdio:"ignore",
            env:{...toolEnvironment(),ELECTRON_RUN_AS_NODE:"1"},
          });
          await once(child,"spawn");
          child.unref();
        } catch (error) {
          await publish(dir,{state:"failed",updatedAt:new Date().toISOString(),error:error.message});
        }
        if (child?.pid) {
          // Keep the worktree busy even when the launcher exits before the worker starts.
          const reserved = await reserveWorktreeRun(home,root,child.pid,id);
          if (reserved) {
            // A fast worker may already have released its own copy of this lease.
            const release = () => fs.rm(reserved.lease,{force:true}).catch(()=>{});
            if (child.exitCode !== null || child.signalCode) await release();
            else child.once("exit",release);
          }
        }
        for (let i=0;i<80;i++) {
          const state=await snapshot(dir,request);
          if (state.state !== "starting") return metadata(request,state);
          if (child?.exitCode != null || child?.signalCode) {
            await publish(dir,{state:"failed",updatedAt:new Date().toISOString(),error:"The background worker could not start."});
            break;
          }
          await delay(50);
        }
        return metadata(request,await snapshot(dir,request));
      };
      // The engine already owns both leases throughout an active tool call.
      if (activeTurn?.root === root && activeTurn.session.sessionId === session.sessionId)
        return start(activeTurn.session);
      return withWorktreeRun(home,root,()=>withSession(home,root,session.sessionId,start));
    },
    async jobs(input) {
      const {parent}=await scope(input);
      return jobsIn(parent);
    },
    async jobStatus(input) {
      const {request,state}=await selected(input);
      return metadata(request,state);
    },
    async jobEvidence(input) {
      const {dir,request,state}=await selected(input);
      if (!terminal(state.state)) throw Error("Wait for this job to finish.");
      const {receipt:current}=await workspaceEvidence(request.workspace);
      const evidence=compareEvidence(request.evidence,current);
      const result={...evidence,commit:request.evidence?.head,currentCommit:current.head};
      if (result.status==="Matches current workspace" && state.state==="succeeded") result.status="Passed on current changes";
      if (state.workspaceAtExit?.status==="Workspace changed since this run") {
        result.status="Workspace changed during this run";
        result.changes=[...new Set([...result.changes,...state.workspaceAtExit.changes])];
      } else if (state.workspaceAtExit?.status==="Workspace evidence incomplete") result.status="Workspace evidence incomplete at exit";
      if (result.commit!==result.currentCommit && [result.commit,result.currentCommit].every(value=>/^[a-f0-9]{40,64}$/.test(value || ""))) {
        try {
          const names=await git(request.workspace,["diff","--relative","--name-only","--no-renames","-z",result.commit,result.currentCommit,"--","."]);
          result.changes=[...new Set([...result.changes,...names.split("\0").filter(Boolean)])];
        } catch {result.status+=" · commit comparison unavailable";}
      }
      if (!request.evidence) result.status="This job predates workspace evidence";
      if (request.evidence) {
        result.launchFiles=request.evidence.files.map(({path,kind})=>({path,kind:kind || "local"}));
        result.incomplete=!request.evidence.complete;
      }
      result.paths=[];
      if(request.snapshotFile) result.snapshotStatus=request.snapshotFile.name+" · "+(request.snapshotFile.reason || "Launch text retained locally");
      for (const name of result.changes.slice(0,128)) {
        let availability="unavailable";
        try {
          const {stat}=await targetFile(request.workspace,name,{literalGitPath:true,allowMissingParents:true});
          availability=!stat ? "deleted" : stat.nlink===1 ? "open" : "unavailable";
        } catch { /* Leave unavailable paths as text. */ }
        result.paths.push({name,availability});
      }
      if (!input.compare || state.state!=="failed") return result;
      const jobs=await listWorkspaceJobs(home,request.workspace);
      const baseline=jobs.filter(job=>job.state==="succeeded" && job.updatedAt<=request.startedAt &&
        (request.name ? job.actionName===request.name : !job.actionName && job.command===request.command &&
          JSON.stringify(job.args)===JSON.stringify(request.args) && job.folder===request.folder))
        .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
      if (!baseline) return {...result,comparison:"No earlier passing run found."};
      const previous=await selected({...input,id:baseline.id,sessionId:baseline.sessionId});
      const logs=await Promise.all([readJobLog(previous.dir,previous.state),readJobLog(dir,state)]);
      const diagnostics=logs.map(log=>log.parts.flatMap(part=>part.split(/\r?\n/))
        .filter(line=>/\b(?:error|fatal|fail(?:ed|ure)?|warning|exception|assertion)\b/i.test(line)));
      const mismatch=Array.from({length:Math.max(...diagnostics.map(lines=>lines.length))})
        .findIndex((_,i)=>diagnostics[0][i]!==diagnostics[1][i]);
      const describe=(job,line)=>[JSON.stringify([job.command,...job.args]),"Folder · "+(job.folder || "."),
        "Commit · "+(job.commit || "unrecorded"),line?.slice(0,2000) || "No differing diagnostic in retained output."].join("\n");
      const difference=compareEvidence(previous.request.evidence,request.evidence);
      const baselineOutput=previous.state.output || "(No output)";
      const preceding=diagnostics[0][mismatch] ?? baselineOutput.trimEnd().split(/\r?\n/).at(-1);
      return {...result,baselineOutput:(previous.state.truncated ? "[Earlier output omitted]\n" : "")+baselineOutput,
        comparisonInfo:{
          passed:{id:baseline.id,snapshot:previous.request.snapshotFile,start:previous.request.startedAt,end:baseline.updatedAt,diagnostic:preceding},
          failed:{id:request.id,snapshot:request.snapshotFile,start:request.startedAt,end:state.updatedAt,diagnostic:diagnostics[1][mismatch]},
          changed:difference.changes,partial:logs.some(log=>log.omittedBytes || log.tailOnly) || !!previous.state.truncated || !!state.truncated,
          sameCommand:previous.request.command===request.command && JSON.stringify(previous.request.args)===JSON.stringify(request.args) &&
            previous.request.folder===request.folder,
          sameCommit:baseline.commit===request.evidence?.head && !!baseline.commit
        },
        comparison:["Last pass · "+baseline.updatedAt+" · "+baseline.id,describe(baseline,preceding),
        "", "Failed run · "+request.startedAt,describe(metadata(request,state),diagnostics[1][mismatch]),
        difference.changes.length && "Different workspace paths · "+difference.changes.join(", "),
        logs.some(log=>log.omittedBytes || log.tailOnly) && "Comparison uses partial retained output."].filter(value=>typeof value==="string").join("\n")};
    },
    async jobOutput(input) {
      const {dir,request,state}=await selected(input);
      const result=metadata(request,state);
      if (state.lessonPending) {
        try {
          await observeJob(request,state);
          const updated={...state};
          delete updated.lessonPending;
          await publish(dir,updated);
          delete result.lessonWarning;
        } catch { /* The warning stays on the receipt; the completed result remains readable. */ }
      }
      return {...result,output:state.output ?? "",truncated:!!state.truncated,
        ...(input.includeRetainedLog && {log:await readJobLog(dir,state)})};
    },
    async cancelJob(input) {
      const {dir,request,state}=await selected(input);
      if (terminal(state.state)) return metadata(request,state);
      await fs.writeFile(path.join(dir,"cancel"),"",{mode:0o600});
      for (let i=0;i<80;i++) {
        const current=await snapshot(dir,request);
        if (terminal(current.state)) return metadata(request,current);
        await delay(50);
      }
      return {...metadata(request,await snapshot(dir,request)),cancelRequested:true};
    },
  };
}
