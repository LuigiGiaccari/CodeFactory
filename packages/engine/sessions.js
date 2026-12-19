import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { outsideWorkspace } from "./private-directory.js";
import { expandJournal, historyPage, packJournal, visibleMessages } from "./history.js";

export function dataHome() {
  const native = process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
  return process.env.CODEFACTORY_HOME || path.join(native || path.join(os.homedir(), ".local", "share"), "CodeFactory");
}

async function location(home, workspace) {
  const root = await fs.realpath(workspace || process.cwd());
  if (!(await fs.stat(root)).isDirectory()) throw new Error("Choose a workspace directory.");
  const canonical = process.platform === "win32" ? root.toLowerCase() : root;
  const key = createHash("sha256").update(canonical).digest("hex");
  return { root, dir: path.join(home, "sessions", key) };
}

export async function listSessions(home, workspace, signal) {
  const { dir } = await location(home, workspace);
  let names;
  try { names = await fs.readdir(dir); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const items = [];
  const entries = new Set(names);
  for (const name of names.filter(entry => entry.endsWith(".json"))) {
    signal?.throwIfAborted();
    const { sessionId, title, updatedAt } = JSON.parse(await fs.readFile(path.join(dir, name), "utf8"));
    const stem = name.slice(0,-5);
    const displayTitle = entries.has(stem+".title") ? await fs.readFile(path.join(dir,stem+".title"),"utf8") : title;
    items.push({ sessionId, title:displayTitle, updatedAt, ...(entries.has(stem+".pin") && {pinned:true}) });
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function searchSessions(home,workspace,query,signal) {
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
    const titleMatch = match(title || "");
    const group = {sessionId,title,titleMatch,matches:[]};
    if (titleMatch) {
      if (count === 60) return {groups,truncated:true};
      count++;
      groups.push(group);
    }
    const manifest = await readManifest(home,workspace,sessionId);
    for await (const {index,role,text} of visibleMessages(home,manifest,undefined,signal)) {
      const snippet = match(text);
      if (!snippet) continue;
      if (count === 60) return {groups,truncated:true};
      count++;
      if (!titleMatch && !group.matches.length) groups.push(group);
      group.matches.push({index,role,snippet});
    }
  }
  return {groups,truncated:false};
}

const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Keep each sidebar preference independent of the conversation writer. An
// active turn can save its journal without overwriting a rename or a pin.
export async function organizeSession(home, workspace, {sessionId,action,title}) {
  if (typeof sessionId !== "string" || !validId.test(sessionId)) throw Error("Choose a valid session ID.");
  if (!["rename","pin","unpin"].includes(action)) throw Error("Unknown conversation action.");
  if (action === "rename" && (typeof title !== "string" || !title.trim() ||
      title.trim().length > 100 || /[\p{Cc}]/u.test(title))) throw Error("Enter a title of 1 to 100 characters on one line.");
  const {root,dir} = await location(home,workspace);
  await outsideWorkspace(dir,root);
  const stem = path.join(dir,sessionId);
  try { await fs.access(stem+".json"); }
  catch (error) { if (error.code === "ENOENT") throw Error("Session not found in this workspace."); throw error; }
  const file = stem+(action === "rename" ? ".title" : ".pin");
  if (action === "unpin") return fs.rm(file,{force:true});
  const tmp = file+"."+randomUUID()+".tmp";
  try {
    await fs.writeFile(tmp,action === "rename" ? title.trim() : "",{mode:0o600,flag:"wx"});
    await publishJournal(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

export async function publishJournal(tmp, file) {
  // Windows can deny the atomic replacement while another program reads the
  // destination without sharing delete access. Keep the same snapshot and
  // writer lock during the bounded retry; readers always see complete JSON.
  for (let pause = 10; ; pause *= 2) {
    try { await fs.rename(tmp,file); return; }
    catch (error) {
      if (process.platform !== "win32" || error.code !== "EPERM" || error.syscall !== "rename" || pause > 320) throw error;
      await delay(pause);
    }
  }
}

export async function readManifest(home, workspace, id) {
  if (typeof id !== "string" || !validId.test(id)) throw new Error("Choose a valid session ID.");
  const { dir } = await location(home, workspace);
  try { return JSON.parse(await fs.readFile(path.join(dir, id + ".json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") throw new Error("Session not found in this workspace."); throw error; }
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
export async function insertImportedSession(home, workspace, key, record) {
  const { dir } = await location(home, workspace);
  const hash = createHash("sha256").update(key).digest("hex");
  await outsideWorkspace(dir,workspace);
  const id = [hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20,32)].join("-");
  const file = path.join(dir,id+".json");
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const tmp = file+"."+randomUUID()+".tmp";
  try {
    const manifest = await packJournal(home,workspace,{...record,sessionId:id,updatedAt:new Date().toISOString()});
    await fs.writeFile(tmp,JSON.stringify(manifest),{mode:0o600,flag:"wx"});
    try { await fs.link(tmp,file); }
    catch (error) { if (error.code === "EEXIST") return {sessionId:id,imported:false}; throw error; }
    return {sessionId:id,imported:true};
  } finally { await fs.rm(tmp,{force:true}); }
}

export function withActiveSession(home, workspace, requested, callback) {
  return withSession(home,workspace,requested,callback,true);
}

export async function withSession(home, workspace, requested, callback, active=false) {
  const { root, dir } = await location(home, workspace);
  await outsideWorkspace(dir,root);
  const id = requested ?? randomUUID();
  if (!validId.test(id)) throw new Error("Invalid session ID.");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, id + ".json");
  let lock;
  try { lock = await fs.open(file + ".lock", "wx", 0o600); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("This session is in use. If the previous process exited, use a new session or remove the abandoned session lock.");
    throw error;
  }
  try {
    let session = { sessionId: id, title: "", messages: [], updatedAt: "", ledger: [] };
    let manifest = {};
    if (requested) {
      try {
        manifest = JSON.parse(await fs.readFile(file, "utf8"));
        session = await expandJournal(home,manifest,["messages","ledger"],active);
      }
      catch (error) { if (error.code === "ENOENT") throw new Error("Session not found in this workspace."); throw error; }
    }
    const save = async () => {
      session.updatedAt = new Date().toISOString();
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        const next = await packJournal(home,root,session,manifest);
        await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        await publishJournal(tmp,file);
        manifest = next;
      } finally { await fs.rm(tmp, { force: true }); }
    };
    return await callback(session, root, save);
  } finally { await lock.close(); await fs.unlink(file + ".lock"); }
}
