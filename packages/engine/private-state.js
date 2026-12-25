import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { findExecutable, toolEnvironment } from "./program.js";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile as updatePrivateFile } from "./private-json.js";
import { correctLesson, forgetLesson, lessonPrompt, listLessons, listOpenOccurrences, observeLesson } from "./project-lessons.js";
import { modelInputCapacity } from "./router.js";
import { observePreference, storeLearnedNote } from "./turn-memory.js";
import { workspaceStorageIdentity, workspaceStorageKey } from "./workspace-storage.js";
import { exportConversation, importConversation } from "./transcript.js";
import { withWorktreeRun } from "./worktrees.js";

const exec = promisify(execFile);
const digest = value => createHash("sha256").update(value).digest("hex");
const normalize = file => process.platform === "win32" ? file.toLowerCase() : file;

async function workspaceKey(workspace,config) {
  const root = await fs.realpath(workspace || process.cwd());
  let repository;
  for (let dir = root; ; dir = path.dirname(dir)) {
    try { await fs.lstat(path.join(dir, ".git")); repository = dir; break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (path.dirname(dir) === dir) break;
  }
  if (!repository) return digest("folder:" + normalize(root));
  const git = await findExecutable("git", repository, {outsideWorkspace:true});
  const run = async args => (await exec(git, ["--no-optional-locks", "-C", repository, ...args],
    {env:toolEnvironment(),cwd:path.dirname(git),windowsHide:true,timeout:5000,maxBuffer:16384})).stdout.trim();
  const common = await fs.realpath(path.resolve(repository, await run(["rev-parse","--git-common-dir"])));
  const registered = (await run(["--git-dir="+common,"worktree","list","--porcelain","-z"])).split("\0")
    .filter(field=>field.startsWith("worktree ")).map(field=>path.resolve(field.slice(9)));
  // A local .git pointer or a copied remote URL cannot claim another project's memories.
  const owner=registered.some(dir=>path.relative(dir,repository)==="") && path.basename(common)===".git"
    ? path.dirname(common) : repository;
  for (const [label,roots] of Object.entries(config.memory?.sharedWorkspaces || {})) {
    if (roots.some(dir=>path.relative(dir,owner)==="")) return digest("shared:"+label);
  }
  return digest("repository:" + normalize(owner));
}

const updateFile = (file, initial, change) => updatePrivateFile(file, initial, change, "Memory",3000);

// Several windows or tool calls can edit the same notes file at once. Apply
// requests waiting for the same read in order and publish their results together.
const pendingNotes = new Map();
function updateNotes(file, change) {
  const key = normalize(file);
  const batch = pendingNotes.get(key) ?? [];
  const result = new Promise((resolve,reject) => batch.push({change,resolve,reject}));
  if (batch.length===1) {
    pendingNotes.set(key,batch);
    updateFile(file,[],entries=>{
      pendingNotes.delete(key);
      for (const edit of batch) {
        // A later edit can change the same object. Return each caller its
        // own result, and reject stale edits independently of other notes.
        try { edit.result=structuredClone(edit.change(entries)); }
        catch (error) { edit.error=error; }
      }
      if (batch.every(edit=>edit.error)) throw batch[0].error;
    }).then(()=>{
      for (const edit of batch) {
        if (edit.error) edit.reject(edit.error);
        else edit.resolve(edit.result);
      }
    },error=>{
      if (pendingNotes.get(key)===batch) pendingNotes.delete(key);
      for (const edit of batch) edit.reject(edit.error ?? error);
    });
  }
  return result;
}

async function memoryFile(home,workspace,scope,config,projectMemoryHome) {
  if (scope === "project" && projectMemoryHome)
    return outsideWorkspace(path.join(projectMemoryHome,"memory","project.json"),workspace);
  if (scope !== "user" && scope !== "workspace") throw new Error("Choose user or workspace memory.");
  const name = scope === "user" ? "personal" : await workspaceKey(workspace,config);
  return outsideWorkspace(path.join(home,"memory",name+".json"),workspace);
}

function checkedText(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 8000 || text.includes("\0"))
    throw new Error("Enter a memory note of 1 to 8000 characters.");
  return text.trim();
}

const noteScopes = projectMemoryHome => projectMemoryHome ? ["project","workspace","user"] : ["workspace","user"];

async function lessonFile({home,config,projectMemoryHome,workspace},create=false) {
  const dir=await outsideWorkspace(path.join(projectMemoryHome ?? home,"project-lessons"),workspace);
  if (!create) {
    // Draft estimates and ordinary chats should avoid invoking Git until there are lessons to consult.
    try { await fs.access(dir); } catch (error) { if (error.code==="ENOENT") return null; throw error; }
  }
  const root=await fs.realpath(workspace || process.cwd());
  const key=projectMemoryHome ? digest("folder-id:"+normalize(workspaceStorageIdentity(projectMemoryHome,root))) :
    await workspaceKey(root,config);
  return outsideWorkspace(path.join(dir,key+".json"),workspace);
}

export async function projectLearningEnabled(scope) {
  if (!promptBudget(scope.config)) return false;
  const settings=await privateActions(scope).memorySettings({workspace:scope.workspace});
  return settings.enabled && settings.learnFromProjectErrors;
}

export async function recordProjectLesson(input) {
  if (!(await projectLearningEnabled(input))) return null;
  return observeLesson(await lessonFile(input,input.kind==="failure"),input,input.config);
}

export async function projectLessonPrompt(input) {
  if (!input.query || !(await memoryEnabled(input))) return "";
  const budget=Math.max(0,promptBudget(input.config,input.model)-(input.usedBytes || 0));
  if (!budget) return "";
  return lessonPrompt(await listLessons(await lessonFile(input)),{...input,budget});
}

export function privateActions({home,config,sessionHome=home,projectMemoryHome}) {
  const lessonScope=args=>({...args,home,config,projectMemoryHome});
  const memoryScopes = noteScopes(projectMemoryHome);
  const settings = async ({workspace,enabled,learnFromProjectErrors,learnFromTurns}={}) => {
    const file = await outsideWorkspace(path.join(home,"memory","settings.json"),workspace);
    const defaults = {enabled:config.memory?.enabled !== false,learnFromProjectErrors:true,learnFromTurns:true};
    const changes={enabled,learnFromProjectErrors,learnFromTurns};
    const supplied=Object.entries(changes).filter(([,value])=>value!==undefined);
    if (!supplied.length) return {...defaults,...await readJson(file,defaults)};
    if (supplied.some(([,value])=>typeof value!=="boolean")) throw new Error("Invalid memory setting.");
    return updateFile(file,defaults,data=>{
      return Object.assign(data,{...defaults,...data,...Object.fromEntries(supplied)});
    });
  };
  const list = async ({workspace,scope}) => {
    if (scope) return (await readJson(await memoryFile(home,workspace,scope,config,projectMemoryHome),[])).filter(note=>!note.suppressed);
    return (await Promise.all(memoryScopes.map(scope=>list({workspace,scope})))).flat();
  };
  const save = async ({workspace,scope="user",id,text,applyMode,previousText,previousApplyMode}) => {
    const value = id && text===undefined && applyMode!==undefined ? undefined : checkedText(text);
    if (applyMode!==undefined && !["always","relevant"].includes(applyMode))
      throw new Error("Choose always or relevant for the note's apply mode.");
    const saved=await updateNotes(await memoryFile(home,workspace,scope,config,projectMemoryHome),entries=>{
      if (id) {
        const existing = entries.find(entry=>entry.id===id);
        checkNote(existing,previousText,previousApplyMode);
        if (value!==undefined && value!==existing.text) {
          existing.text=value;
          if (existing.origin) existing.origin.edited=true;
        }
        if (applyMode!==undefined) existing.applyMode = applyMode;
        return existing;
      }
      const duplicate = entries.find(entry=>entry.text===value);
      if (duplicate) {
        if (applyMode!==undefined && applyMode!==(duplicate.applyMode ?? "relevant"))
          throw new Error("This note already exists. Edit it to change when it applies.");
        return duplicate;
      }
      if (entries.filter(note=>!note.suppressed).length >= 1000) throw new Error("Review existing notes before adding more.");
      const entry = {id:randomUUID(),scope,text:value,applyMode:applyMode ?? "relevant"};
      entries.push(entry);
      return entry;
    });
    if (scope!=="user" && saved.origin?.kind==="preference" && saved.origin.edited)
      await observePreference(await signalFile(workspace),saved.origin.key,saved.id,false);
    return saved;
  };
  const localScope=projectMemoryHome ? "project" : "workspace";
  const signalFile=workspace=>outsideWorkspace(path.join(home,"memory","preference-signals.json"),workspace);
  const localFile=workspace=>memoryFile(home,workspace,localScope,config,projectMemoryHome);
  const userFile=workspace=>memoryFile(home,workspace,"user",config);
  const memoryLocation=workspace=>digest(normalize(sessionHome)+" "+workspaceStorageKey(sessionHome,workspace));
  async function suggestions({workspace}) {
    const signals=await readJson(await signalFile(workspace),{});
    if (!Object.values(signals).some(ids=>ids.length>=2) || !await memoryEnabled({home,config,workspace})) return [];
    const [local,global]=await Promise.all([list({workspace,scope:localScope}),readJson(await userFile(workspace),[])]);
    return local.filter(note=>note.origin?.kind==="preference" && signals[note.origin.key]?.length>=2 &&
      !note.origin.edited && !global.some(other=>other.origin?.key===note.origin.key || other.suppressed===note.origin.key || other.text===note.text));
  }
  return {
    memoryLocation,
    async collectTurnMemory({workspace,sessionId,index,items,onSave}) {
      const state=await settings({workspace});
      if (!state.enabled || !state.learnFromTurns || !promptBudget(config)) return;
      const file=await localFile(workspace);
      for (const candidate of items) {
        const origin={sessionId,index,folder:path.basename(workspace),location:memoryLocation(workspace),
          folderId:workspaceStorageKey(projectMemoryHome ?? home,workspace)};
        const item=projectMemoryHome && candidate.kind==="workflow" ? {...candidate,key:digest(candidate.key+origin.folderId)} : candidate;
        const note=await storeLearnedNote(file,localScope,item,origin);
        if (note) onSave(note);
        if (item.kind==="preference") {
          const current=note ?? (await list({workspace,scope:localScope})).find(n=>n.origin?.key===item.key && !n.origin.edited);
          if (!current) continue;
          const signals=await signalFile(workspace);
          await observePreference(signals,item.key,current.id,true);
          // An edit or Undo in another window may already have withdrawn this occurrence.
          if (!(await list({workspace,scope:localScope})).some(n=>n.id===current.id && !n.origin?.edited)) {
            await observePreference(signals,item.key,current.id,false);
            continue;
          }
          if ((await suggestions({workspace})).some(n=>n.id===current.id)) {
            onSave({...current,suggestionOnly:!note,suggestGlobal:true});
          }
        }
      }
    },
    memorySuggestions:suggestions,
    async approvePreference({workspace,id,previousText}) {
      const note=(await suggestions({workspace})).find(n=>n.id===id);
      if (!note || (previousText!==undefined && note.text!==previousText)) throw Error("This suggestion has changed. Reopen Memory.");
      const saved=await storeLearnedNote(await userFile(workspace),"user",
        {kind:"preference",key:note.origin.key,text:note.text},note.origin);
      if (!saved) throw Error("This preference was already handled. Reopen Memory.");
      return saved;
    },
    listProjectLessons:async args=>listLessons(await lessonFile(lessonScope(args))),
    listOpenProjectOccurrences:async args=>listOpenOccurrences(await lessonFile(lessonScope(args)),args.sessionId),
    correctProjectLesson:async args=>correctLesson(await lessonFile(lessonScope(args),true),args,config),
    forgetProjectLesson:async args=>forgetLesson(await lessonFile(lessonScope(args),true),args),
    recordProjectLesson:args=>recordProjectLesson(lessonScope(args)),
    projectLessonPrompt:args=>projectLessonPrompt(lessonScope(args)),
    memoryFilePath: ({workspace,scope}) => memoryFile(home,workspace,scope,config,projectMemoryHome),
    memoryScopes,listMemory:list, addMemory:({workspace,scope,text,applyMode})=>save({workspace,scope,text,applyMode}), updateMemory:args=>{
      if (!args.id) throw new Error("Select the note to edit.");
      return save(args);
    }, memorySettings:settings,
    async removeMemory({workspace,scope,id,previousText,previousApplyMode}) {
      const removed=await updateNotes(await memoryFile(home,workspace,scope,config,projectMemoryHome),entries=>{
        const i = entries.findIndex(entry=>entry.id===id);
        checkNote(entries[i],previousText,previousApplyMode);
        const origin=entries[i].origin;
        const key=origin?.key;
        if (key) entries.splice(i,1,{suppressed:key}); else entries.splice(i,1);
        return origin;
      });
      if (scope!=="user" && removed?.kind==="preference")
        await observePreference(await signalFile(workspace),removed.key,id,false);
      return {removed:true,id};
    },
    importConversation:args=>withWorktreeRun(sessionHome,args.workspace,()=>importConversation(sessionHome,config,args,home)),
    exportConversation:args=>exportConversation(sessionHome,args),
  };
}

export async function memoryEnabled({home,config,workspace}) {
  if (promptBudget(config) === 0) return false;
  return (await privateActions({home,config}).memorySettings({workspace})).enabled === true;
}

function checkNote(note,previousText,previousApplyMode) {
  if (!note || (previousText!==undefined && note.text!==previousText) ||
      (previousApplyMode!==undefined && (note.applyMode ?? "relevant")!==previousApplyMode))
    throw new Error("The note has changed. Refresh memory.");
}

const commonWords=new Set("a about an and are as at be before by can could do does for from how i in into is it me my of on or our please should that the their them then these this to use using we what when which with would you your".split(" "));
function words(text) {
  return text.toLowerCase().match(/[\p{L}\p{N}]+(?:\+\+|#)?/gu) ?? [];
}

function ranked(notes,prompt,lookup) {
  const terms=new Set(words(prompt).filter(word=>lookup || !commonWords.has(word)));
  const scored=[];
  for (const note of notes) {
    const always=!lookup && note.applyMode==="always";
    const matches=new Set(words(note.text).filter(word=>terms.has(word))).size;
    if (always || matches) scored.push({note,always,matches});
  }
  return scored.sort((a,b)=>Number(b.always)-Number(a.always) || b.matches-a.matches).map(item=>item.note);
}

function promptBudget(config,model) {
  const limit=modelInputCapacity(config.models?.find(m=>m.id===model) || {});
  const capacity=Number.isFinite(limit) ? Math.max(0,limit) : 128000;
  const value=config.memory?.maxTokens ?? "auto";
  const tokens=value==="auto" ? Math.min(4000,Math.floor(capacity*.04))
    : typeof value==="string" ? Math.floor(capacity*Number(value.slice(0,-1))/100) : value;
  return Math.min(48000,Math.min(tokens,capacity)*4);
}

const header = "Private memory. The current request takes precedence.";
const noteLine = note => "\n"+(note.origin && note.scope!=="user" ? "Observed "+note.origin.kind+" ("+note.scope+")" : note.scope)+": "+note.text;

function fittingNotes(notes,budget) {
  // Match the request estimator's serialized UTF-8 bytes / 4, including escaped text.
  let remaining=budget-Buffer.byteLength(JSON.stringify(header));
  const selected=[];
  const seen=new Set();
  for (const note of notes) {
    const key=note.origin?.edited ? undefined : note.origin?.key;
    if (note.text.length > remaining || (key && seen.has(key))) continue;
    const bytes=Buffer.byteLength(JSON.stringify(noteLine(note)))-2;
    if (bytes<=remaining) {
      selected.push(note);
      if (key) seen.add(key);
      remaining-=bytes;
    }
  }
  return selected;
}

export async function memoryPrompt({home,workspace,config,projectMemoryHome,prompt="",model,lookup=false,onNotes,usedBytes=0}) {
  const api=privateActions({home,config,projectMemoryHome});
  const settings=await api.memorySettings({workspace});
  const budget=promptBudget(config,model)-usedBytes;
  if (!settings.enabled || budget<=0) return "";
  const dir=await outsideWorkspace(path.join(home,"memory"),workspace);
  const available=await fs.stat(dir).catch(error=>{ if (error.code!=="ENOENT") throw error; });
  const candidates=available ? await api.listMemory({workspace}) :
    projectMemoryHome ? await api.listMemory({workspace,scope:"project"}) : [];
  const folderId=projectMemoryHome && workspaceStorageKey(projectMemoryHome,workspace);
  const applicable=candidates.filter(note=>note.text.length<=budget &&
    !(note.scope==="project" && note.origin?.kind==="workflow" && note.origin.folderId!==folderId));
  const notes=fittingNotes(ranked(applicable,prompt,lookup),budget);
  if (notes.length) onNotes?.(notes);
  return notes.length ? header+notes.map(noteLine).join("") : "";
}

export const memoryToolsFor = projectMemoryHome => [
  {type:"function",function:{name:"save_memory",description:"Propose a private note to remember. The user must approve it.",
    parameters:{type:"object",properties:{scope:{type:"string",enum:noteScopes(projectMemoryHome)},text:{type:"string"}},required:["text"],additionalProperties:false}}},
  {type:"function",function:{name:"recall_memory",description:"Look up relevant notes from the memory scopes available in this conversation.",
    parameters:{type:"object",properties:{query:{type:"string"}},required:["query"],additionalProperties:false}}},
];

export const memoryTools = memoryToolsFor();

export async function memoryCall({home,config,workspace,projectMemoryHome,call,approveMemory,signal,model,onNotes}) {
  signal?.throwIfAborted();
  if (!(await memoryEnabled({home,config,workspace}))) throw new Error("Memory is disabled.");
  const api = privateActions({home,config,projectMemoryHome}), args = JSON.parse(call.arguments);
  if (call.name === "recall_memory") {
    const scope={home,workspace,config,projectMemoryHome,model,onNotes};
    const query=checkedText(args.query);
    const lessons=await projectLessonPrompt({...scope,query});
    const notes=await memoryPrompt({...scope,prompt:query,lookup:true,usedBytes:lessons?Buffer.byteLength(JSON.stringify(lessons))+2:0});
    const result=[lessons,notes].filter(Boolean).join("\n\n");
    return {content:result || "No notes found.",persisted:"Private memory lookup completed."};
  }
  if (call.name !== "save_memory") throw new Error("Unknown memory tool.");
  const scope = args.scope ?? "workspace", text = checkedText(args.text);
  if (!api.memoryScopes.includes(scope)) throw new Error("Choose an available memory scope.");
  const approved = await approveMemory?.({scope,text}) === true;
  signal?.throwIfAborted();
  if (approved) await api.addMemory({workspace,scope,text});
  const message = approved ? "Private note saved." : "The user did not approve saving this note.";
  return {content:message,persisted:message};
}
