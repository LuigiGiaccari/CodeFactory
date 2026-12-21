import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { reviewImage, selection } from "./attachments.js";
import { outsideWorkspace } from "./private-directory.js";
import { publishFile } from "./private-json.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = value => createHash("sha256").update(value).digest("hex");

async function boundedRead(file, limit) {
  const handle = await fs.open(file,"r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw Error("Invalid draft snapshot size.");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw Error("Incomplete draft snapshot.");
      offset += bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

// Each primary-window draft has a private manifest. Immutable snapshots keep the
// reviewed content independent of the original file, browser page or clipboard.
export function draftAttachmentStore(home) {
  async function directory(key, workspace, reading=false) {
    const dir = path.join(home,"draft-attachments",digest(key));
    for (const folder of [path.dirname(dir),dir]) {
      try { if (!(await fs.lstat(folder)).isDirectory()) throw Error("Invalid draft folder."); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (reading) return;
      }
    }
    if (workspace) await outsideWorkspace(dir,workspace);
    return dir;
  }
  // A crash between publishing the manifest and removing unused payloads can
  // leave orphans. Retry cleanup when the draft next opens or changes.
  async function prune(dir,items) {
    for (const name of await fs.readdir(dir)) {
      if ((uuid.test(name) && !items.has(name)) || (name.endsWith(".tmp") && uuid.test(name.slice(0,-4))))
        await fs.rm(path.join(dir,name),{force:true});
    }
    if (!items.size) await fs.rmdir(dir);
  }
  async function load(key, workspace) {
    const dir = await directory(key,workspace,true);
    if (!dir) return new Map();
    let entries;
    try { entries = JSON.parse(await boundedRead(path.join(dir,"items.json"),64*1024)); }
    catch (error) {
      if (error.code !== "ENOENT") throw Error("Unable to read the saved draft attachment list.");
      await prune(dir,new Map()).catch(()=>{});
      return new Map();
    }
    if (!Array.isArray(entries) || entries.length > 8) throw Error("Invalid draft attachment list.");
    const items = new Map();
    let imageBytes = 0;
    for (const entry of entries) {
      const {id,kind,name,startLine,endLine} = entry;
      if (typeof id !== "string" || !uuid.test(id) || items.has(id) || typeof name !== "string" || !["text","image","selection"].includes(kind))
        throw Error("Invalid draft attachment entry.");
      let item;
      try {
        const limit = kind === "image" ? Math.min(4*1024*1024,8*1024*1024-imageBytes) : 64*1024;
        const bytes = await boundedRead(path.join(dir,id),limit);
        if (digest(bytes) !== entry.digest) throw Error("Draft snapshot changed.");
        if (kind === "image") { item = reviewImage(name,bytes,entry.caption); imageBytes += bytes.length; }
        else {
          const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
          item = kind === "selection" ? selection(name,startLine,endLine,text) : {kind,name,text};
        }
      } catch {
        item = {kind:"missing",originalKind:kind,name,startLine,endLine,digest:entry.digest};
      }
      if (typeof entry.sourcePath==="string" && !/[:\\\p{Cc}]/u.test(entry.sourcePath) &&
          entry.sourcePath.split("/").every(part=>part && part!=="." && part!=="..") &&
          entry.sourcePath.split("/").at(-1)===name) item.sourcePath=entry.sourcePath;
      items.set(id,item);
    }
    await prune(dir,items).catch(()=>{});
    return items;
  }
  async function save(key, workspace, items, previous) {
    const dir = await directory(key,workspace);
    if (!items.size) {
      await fs.rm(path.join(dir,"items.json"),{force:true});
      await prune(dir,items).catch(()=>{});
      return;
    }
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const entries = [];
    const added = [];
    const temp = path.join(dir,randomUUID()+".tmp");
    try {
      for (const [id,item] of items) {
        const {name,startLine,endLine} = item;
        const kind = item.originalKind || item.kind || "text";
        const entry = {id,kind,name,startLine,endLine,digest:item.digest,sourcePath:item.sourcePath};
        if (kind === "image" && item.caption) entry.caption = item.caption;
        if (item.kind !== "missing") {
          const bytes = kind === "image" ? item.bytes : Buffer.from(item.text);
          entry.digest = digest(bytes);
          if (!previous.has(id)) {
            const file = path.join(dir,id);
            await fs.writeFile(file,bytes,{flag:"wx",mode:0o600});
            added.push(file);
          }
        }
        entries.push(entry);
      }
      await fs.writeFile(temp,JSON.stringify(entries),{flag:"wx",mode:0o600});
      await publishFile(temp,path.join(dir,"items.json"));
    } catch (error) {
      await Promise.all(added.map(file=>fs.rm(file,{force:true})));
      throw error;
    } finally { await fs.rm(temp,{force:true}); }
    await prune(dir,items).catch(()=>{});
  }
  async function move(from, fromWorkspace, to, toWorkspace) {
    const src = await directory(from,fromWorkspace), dest = await directory(to,toWorkspace);
    await fs.rename(src,dest);
  }
  async function withAttachments(prefix,ids,workspace) {
    const root = path.join(home,"draft-attachments");
    let names;
    try {
      if (!(await fs.lstat(root)).isDirectory()) return [];
      if (workspace) await outsideWorkspace(root,workspace);
      names = new Set((await fs.readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    const found = [];
    for (const id of ids) {
      const dir = digest(prefix+id);
      if (names.has(dir) && await fs.lstat(path.join(root,dir,"items.json")).then(s=>s.isFile(),()=>false)) found.push(id);
    }
    return found;
  }
  return {load,save,move,withAttachments};
}
