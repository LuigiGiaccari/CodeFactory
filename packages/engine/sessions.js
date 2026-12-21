import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { publishFile as publishJournal, readJson, updateFile, withFileLock } from "./private-json.js";
import { outsideWorkspace } from "./private-directory.js";
import { workspaceStorageKey } from "./workspace-storage.js";
import { readActDefaults } from "./act-permissions.js";
import { jobActions } from "./jobs.js";
import { terminal } from "./job-store.js";
import { DEFAULT_CONVERSATION_BUDGET } from "./request-insights.js";
import { expandJournal, historyPage, lastMessageIndex, packJournal, visibleMessages } from "./history.js";

export function dataHome() {
  const native = process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
  return process.env.CODEFACTORY_HOME || path.join(native || path.join(os.homedir(), ".local", "share"), "CodeFactory");
}

async function location(home, workspace) {
  const root = await fs.realpath(workspace || process.cwd());
  if (!(await fs.stat(root)).isDirectory()) throw new Error("Choose a workspace directory.");
  const key = workspaceStorageKey(home,root);
  return { root, dir: path.join(home, "sessions", key) };
}

// Keep the sidebar fields together on the first line of the same atomic JSON
// manifest, so even a cold sidebar can list chats without loading transcripts.
function serializeManifest({sessionId,title,updatedAt,outcome,promptDraft,attentionAt,attentionHeader,...body}) {
  const header = JSON.stringify({sessionId,title,updatedAt,...(outcome && {outcome}),attentionHeader:true,...(attentionAt && {attentionAt}),
    ...(promptDraft && {promptDraft:true})});
  return header.slice(0,-1) + ",\n" + JSON.stringify(body).slice(1);
}

async function readSessionHeader(file, needOutcome) {
  const handle = await fs.open(file,"r");
  try {
    const buffer = Buffer.alloc(1024);
    const {bytesRead} = await handle.read(buffer,0,buffer.length,0);
    const prefix = buffer.toString("utf8",0,bytesRead);
    const end = prefix.indexOf(",\n");
    if (end !== -1 && prefix.startsWith('{"sessionId":')) {
      try {
        const header = JSON.parse(prefix.slice(0,end)+"}");
        if (typeof header.updatedAt === "string" && typeof header.title === "string" && (!needOutcome || header.attentionHeader)) return header;
      } catch { /* A legacy JSON document can wrap inside a nested value. */ }
    }
    // The positional read leaves the handle at byte zero. The fallback reads
    // the same snapshot even if a writer has since replaced the manifest.
    return JSON.parse(await handle.readFile("utf8"));
  } finally { await handle.close(); }
}

export async function listSessions(home, workspace, signal, needOutcome=false, includeDraftId) {
  const { dir } = await location(home, workspace);
  let names;
  try { names = await fs.readdir(dir); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const items = [];
  const entries = new Set(names);
  async function readItem(name) {
    const header = await readSessionHeader(path.join(dir,name),needOutcome);
    const { sessionId, title, outcome, promptDraft } = header;
    const updatedAt = needOutcome ? header.attentionAt ?? header.updatedAt : header.updatedAt;
    if (promptDraft && sessionId!==includeDraftId) return null;
    const stem = name.slice(0,-5);
    const displayTitle = entries.has(stem+".title") ? await fs.readFile(path.join(dir,stem+".title"),"utf8") : title;
    const reviewed = needOutcome && entries.has(stem+".reviewed") &&
      await fs.readFile(path.join(dir,stem+".reviewed"),"utf8") === updatedAt;
    return { sessionId, title:displayTitle, updatedAt, ...(promptDraft && {promptDraft:true}),
      ...(needOutcome && {outcome,reviewed}), ...(entries.has(stem+".pin") && {pinned:true}) };
  }
  const journals = names.filter(entry => entry.endsWith(".json"));
  for (let i=0;i<journals.length;i+=4) {
    signal?.throwIfAborted();
    items.push(...await Promise.all(journals.slice(i,i+4).map(name=>readItem(name).catch(error=>{
      if (error.code === "ENOENT") return null; // Deleted since readdir.
      throw error;
    }))));
  }
  return items.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function searchSessions(home,workspace,query,signal,{evidenceFor,limit=60}={}) {
  if (typeof query !== "string" || query.length > 256) throw Error("Enter up to 256 characters to search.");
  const groups = [];
  query = query.trim();
  if (!query) return {groups,truncated:false};
  const literal = new RegExp(query.replace(/[.*+?^\$\{\}()|[\]\\]/g,"\\$&"),"iu");
  function match(text) {
    const found = literal.exec(text);
    if (!found) return;
    const start = Math.max(0,found.index - 34);
    const end = found.index + found[0].length;
    return {prefix:(start ? "…" : "") + text.slice(start,found.index),match:found[0],
      suffix:text.slice(end,end+72) + (text.length > end+72 ? "…" : "")};
  }
  let count = 0;
  for (const {sessionId,title} of await listSessions(home,workspace,signal)) {
    signal?.throwIfAborted();
    if (sessionId === evidenceFor) continue;
    const manifest = await readManifest(home,workspace,sessionId).catch(error=>{
      if (error.cause?.code !== "ENOENT") throw error;
    });
    if (!manifest) continue;
    const titleMatch = !evidenceFor && match(title || "");
    const group = {sessionId,title,titleMatch,matches:[]};
    if (titleMatch) {
      if (count === limit) return {groups,truncated:true};
      count++;
      groups.push(group);
    }
    for await (const {index,role,text,sideQuestion} of visibleMessages(home,manifest,undefined,signal)) {
      if (evidenceFor && sideQuestion) continue;
      const snippet = match(text);
      if (!snippet) continue;
      if (count === limit) return {groups,truncated:true};
      count++;
      if (!titleMatch && !group.matches.length) groups.push(group);
      group.matches.push({index,role,snippet});
    }
  }
  return {groups,truncated:false};
}

const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function preferenceStem(home,workspace,sessionId) {
  if (typeof sessionId !== "string" || !validId.test(sessionId)) throw Error("Choose a valid session ID.");
  const {root,dir} = await location(home,workspace);
  await outsideWorkspace(dir,root);
  const stem = path.join(dir,sessionId);
  try { await fs.access(stem+".json"); }
  catch (error) { if (error.code === "ENOENT") throw Error("Session not found in this workspace."); throw error; }
  return stem;
}

// Preference and inbox writes can run during a turn. Serialize them with
// deletion separately from the journal writer, then recheck the owner.
export async function withSessionMetadata(home,workspace,sessionId,action) {
  const stem = await preferenceStem(home,workspace,sessionId);
  return withFileLock(stem+".metadata","Conversation settings",async()=>{
    await preferenceStem(home,workspace,sessionId);
    return action(stem);
  },3000);
}

export async function deleteSession(home,workspace,sessionId) {
  const stem = await preferenceStem(home,workspace,sessionId);
  const manifest = stem+".json";
  const dir = path.dirname(stem), key = path.basename(dir);
  const base = await fs.realpath(home);
  const folders = ["jobs","plans","mail"].map(name=>({name,dir:path.join(base,name,key,sessionId)}));
  // Only rename entries at their expected physical location in this home.
  for (const target of [path.join(base,"sessions",key),...folders.map(folder=>folder.dir)]) {
    if (path.relative(target,await outsideWorkspace(target,workspace)))
      throw Error("Cannot delete conversation data through a redirected directory.");
  }
  await withFileLock(manifest,"Conversation",()=>withSessionMetadata(home,workspace,sessionId,async()=>{
    const jobs = await jobActions(home).jobs({workspace,sessionId});
    if (jobs.some(job=>!terminal(job.state)))
      throw Error("Wait for this conversation's background jobs to finish or cancel them before deleting.");
    const sidecar = new RegExp("^"+sessionId+"\\.(title|pin|reviewed|issue-reporting|followup(?:-\\d+)?|schedule)$",
      process.platform==="win32" ? "i" : "");
    const files = (await fs.readdir(dir)).filter(name=>sidecar.test(name));
    // Stage records before removing the manifest. A failed move can be undone
    // without recreating shared history parts or hard-linked worktree records.
    const trash = await fs.mkdtemp(path.join(dir,".delete-"));
    const moved = [];
    async function move(source,name) {
      const target = path.join(trash,name);
      await publishJournal(source,target);
      moved.push({source,target});
    }
    try {
      for (const folder of folders) {
        try { await move(folder.dir,folder.name); }
        catch (error) { if (error.code!=="ENOENT") throw error; }
      }
      for (const name of files) await move(path.join(dir,name),name);
      await move(manifest,path.basename(manifest));
    } catch (error) {
      for (const {source,target} of moved.reverse()) await publishJournal(target,source);
      await fs.rmdir(trash);
      throw error;
    }
    await fs.rm(trash,{recursive:true,force:true,maxRetries:3});
  }));
}

export async function followupPreference(home,{workspace,sessionId,enabled}) {
  if (enabled !== undefined && typeof enabled !== "boolean") throw Error("Choose whether to suggest follow-ups.");
  if (enabled !== undefined) return withSessionMetadata(home,workspace,sessionId,async stem=>{
    const file = stem+".followup";
    const tmp=file+"."+randomUUID()+".tmp";
    try {
      await fs.writeFile(tmp,enabled ? "on" : "off",{mode:0o600,flag:"wx"});
      await publishJournal(tmp,file);
    } finally { await fs.rm(tmp,{force:true}); }
    return enabled;
  });
  const file = (await preferenceStem(home,workspace,sessionId))+".followup";
  // An empty marker from an earlier release also means enabled.
  try { return (await fs.readFile(file,"utf8"))!=="off"; }
  catch (error) { if (error.code === "ENOENT") return true; throw error; }
}

// A reply's suggestion is independent of the conversation writer. A dismissal
// in another window must survive a provider response that arrives afterward.
export async function replyFollowup(home,{workspace,sessionId,replyIndex},change) {
  if (!Number.isSafeInteger(replyIndex) || replyIndex<0) throw Error("Choose a valid reply.");
  const suffix=".followup-"+replyIndex;
  if (!change) return readJson((await preferenceStem(home,workspace,sessionId))+suffix,undefined);
  return withSessionMetadata(home,workspace,sessionId,stem=>updateFile(stem+suffix,{},state=>{
    if (!change.dismissed && state.revision!==change.previousRevision) return state;
    state.revision=randomUUID();
    state.dismissed=change.dismissed===true;
    state.text=state.dismissed ? "" : change.text;
    if (state.text && change.model) state.model=change.model;
    else delete state.model;
    return state;
  },"Follow-up suggestion",3000));
}

// Keep each sidebar preference independent of the conversation writer. An
// active turn can save its journal without overwriting a rename or a pin.
export async function organizeSession(home, workspace, {sessionId,action,title}) {
  if (!["rename","pin","unpin"].includes(action)) throw Error("Unknown conversation action.");
  if (action === "rename" && (typeof title !== "string" || !title.trim() ||
      title.trim().length > 100 || /[\p{Cc}]/u.test(title))) throw Error("Enter a title of 1 to 100 characters on one line.");
  return withSessionMetadata(home,workspace,sessionId,async stem=>{
    const file = stem+(action === "rename" ? ".title" : ".pin");
    if (action === "unpin") return fs.rm(file,{force:true});
    const tmp = file+"."+randomUUID()+".tmp";
    try {
      await fs.writeFile(tmp,action === "rename" ? title.trim() : "",{mode:0o600,flag:"wx"});
      await publishJournal(tmp,file);
    } finally { await fs.rm(tmp,{force:true}); }
  });
}

export async function hasConversationRename(home, workspace, sessionId) {
  const stem = await preferenceStem(home,workspace,sessionId);
  try { await fs.access(stem+".title"); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

export { publishJournal };

export async function acknowledgeAttention(home,workspace,{sessionId,updatedAt}) {
  const stem = await preferenceStem(home,workspace,sessionId);
  const marker = stem+".reviewed";
  await withFileLock(marker,"Conversation review",()=>withSessionMetadata(home,workspace,sessionId,async () => {
    const current = await readSessionHeader(stem+".json",true);
    if (!["complete","failed","cancelled"].includes(current.outcome) || (current.attentionAt ?? current.updatedAt) !== updatedAt)
      throw Error("This conversation changed. Review the latest result.");
    const tmp = marker + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp,updatedAt,{flag:"wx",mode:0o600});
      await publishJournal(tmp,marker);
    } finally { await fs.rm(tmp,{force:true}); }
  }),3000);
}

export async function readManifest(home, workspace, id) {
  if (typeof id !== "string" || !validId.test(id)) throw new Error("Choose a valid session ID.");
  const { dir } = await location(home, workspace);
  try { return JSON.parse(await fs.readFile(path.join(dir, id + ".json"), "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Session not found in this workspace.",{cause:error});
    throw error;
  }
}

export async function readSession(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id));
}

export async function readActiveSession(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id),["messages","ledger"],true);
}

export async function readAccounting(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id),["ledger"],true);
}

export async function readHistoryPage(home,{workspace,sessionId,...page}) {
  return historyPage(home,await readManifest(home,workspace,sessionId),page);
}

// Publish a complete import once. Repeating an import never overwrites later turns.
export async function insertImportedSession(home, workspace, key, record, preferencesHome=home) {
  const { dir } = await location(home, workspace);
  const hash = createHash("sha256").update(key).digest("hex");
  await outsideWorkspace(dir,workspace);
  const id = [hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20,32)].join("-");
  const file = path.join(dir,id+".json");
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  // An import of an existing chat must also work during an active turn.
  try { await fs.access(file); return {sessionId:id,imported:false}; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const tmp = file+"."+randomUUID()+".tmp";
  try {
    const actPermissions = await readActDefaults(preferencesHome,workspace);
    const manifest = await packJournal(home,workspace,{...record,sessionId:id,actPermissions,updatedAt:new Date().toISOString()});
    await fs.writeFile(tmp,serializeManifest(manifest),{mode:0o600,flag:"wx"});
    // Worktree handoff uses the same lock while publishing this ID's sidecars and journal.
    return await withFileLock(file,"Conversation",async()=>{
      try { await fs.link(tmp,file); }
      catch (error) { if (error.code === "EEXIST") return {sessionId:id,imported:false}; throw error; }
      return {sessionId:id,imported:true};
    },3000);
  } finally { await fs.rm(tmp,{force:true}); }
}

export function withActiveSession(home, workspace, requested, callback, preferencesHome=home) {
  return withSession(home,workspace,requested,callback,true,preferencesHome);
}

export function withSuggestionSession(home, workspace, requested, callback, preferencesHome=home) {
  return withSession(home,workspace,requested,callback,"suggestion",preferencesHome);
}

export async function withSession(home, workspace, requested, callback, active=false, preferencesHome=home) {
  const { root, dir } = await location(home, workspace);
  await outsideWorkspace(dir,root);
  const id = requested ?? randomUUID();
  if (!validId.test(id)) throw new Error("Invalid session ID.");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, id + ".json");
  let lock;
  try { lock = await fs.open(file + ".lock", "wx", 0o600); }
  catch (error) {
    if (error.code === "EEXIST") {
      const busy = new Error("This session is in use. If the previous process exited, use a new session or remove the abandoned session lock.");
      busy.code = "SESSION_BUSY";
      throw busy;
    }
    throw error;
  }
  try {
    let session = { sessionId: id, title: "", messages: [], startedAt:new Date().toISOString(), updatedAt: "", ledger: [] };
    let manifest = {};
    if (requested) {
      try {
        manifest = JSON.parse(await fs.readFile(file, "utf8"));
        session = await expandJournal(home,manifest,["messages","ledger"],active);
      }
      catch (error) { if (error.code === "ENOENT") throw new Error("Session not found in this workspace."); throw error; }
    } else {
      session.actPermissions = await readActDefaults(preferencesHome,root);
      session.spendingBudget = {...DEFAULT_CONVERSATION_BUDGET};
    }
    let lastIndex = lastMessageIndex(session), lastOutcome = session.outcome;
    let attentionAt = session.attentionAt ?? session.updatedAt;
    const save = async () => {
      const now = Date.now();
      session.updatedAt = new Date(now).toISOString();
      const index = lastMessageIndex(session);
      // Accounting and chat settings change the journal, but only a new
      // transcript entry or outcome gives the attention inbox a new result.
      if (!attentionAt || index !== lastIndex || session.outcome !== lastOutcome) {
        const previous = Date.parse(attentionAt);
        attentionAt = previous >= now ? new Date(previous + 1).toISOString() : session.updatedAt;
      }
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        const next = await packJournal(home,root,session,manifest);
        if (session.outcome) next.attentionAt = attentionAt;
        await fs.writeFile(tmp, serializeManifest(next), { mode: 0o600, flag: "wx" });
        await publishJournal(tmp,file);
        manifest = next;
        lastIndex = index;
        lastOutcome = session.outcome;
      } finally { await fs.rm(tmp, { force: true }); }
    };
    return await callback(session, root, save);
  } finally { await lock.close(); await fs.unlink(file + ".lock"); }
}
