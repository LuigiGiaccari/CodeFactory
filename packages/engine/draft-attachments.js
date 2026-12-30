import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { reviewImage, selection } from "./attachments.js";
import { outsideWorkspace } from "./private-directory.js";
import { publishFile } from "./private-json.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = value => createHash("sha256").update(value).digest("hex");

function draftSourcePath({sourcePath,name}) {
  if (typeof sourcePath==="string" && !/[:\\\p{Cc}]/u.test(sourcePath) &&
      sourcePath.split("/").every(part=>part && part!=="." && part!=="..") &&
      (sourcePath.split("/").at(-1)===name || sourcePath===name)) return sourcePath;
}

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
  // The desktop process shares this store across its tabs. Reads also prune
  // orphan payloads, so serialize them with manifest publication and moves.
  let pending=Promise.resolve();
  function serialize(operation) {
    const result=pending.then(operation);
    pending=result.catch(()=>{});
    return result;
  }
  async function directory(key, workspace, reading=false) {
    const root=path.join(home,"draft-attachments"), separator=".followup.", split=key.lastIndexOf(separator);
    const id=split<0 ? "" : key.slice(split+separator.length);
    const folders=[root];
    if (uuid.test(id)) folders.push(path.join(root,digest(key.slice(0,split))+"-followups"));
    const dir=path.join(folders.at(-1),uuid.test(id) ? id : digest(key));
    for (const folder of [...folders,dir]) {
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
  async function readManifest(dir) {
    try { return JSON.parse(await boundedRead(path.join(dir,"items.json"),4*1024*1024)); }
    catch (error) {
      if (error.code !== "ENOENT") throw Error("Unable to read the saved draft attachment list.");
    }
  }
  async function load(key, workspace, onComposer) {
    const dir = await directory(key,workspace,true);
    if (!dir) return new Map();
    const manifest=await readManifest(dir);
    if (manifest===undefined) {
      await prune(dir,new Map()).catch(()=>{});
      return new Map();
    }
    const entries=manifest?.version===1 ? manifest.items : manifest;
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
        if (kind === "image") {
          item = reviewImage(name,bytes,entry.caption);
          if (item.caption && typeof entry.captureLabel==="string" && /^[^\\/?#\p{Cc}]{1,60}\.png$/u.test(entry.captureLabel))
            item.captureLabel=entry.captureLabel;
          imageBytes += bytes.length;
        }
        else {
          const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
          item = kind === "selection" ? selection(name,startLine,endLine,text) : {kind,name,text};
        }
      } catch {
        item = {kind:"missing",originalKind:kind,name,startLine,endLine,digest:entry.digest};
      }
      const sourcePath=draftSourcePath(entry);
      if (sourcePath) item.sourcePath=sourcePath;
      const range=entry.sourceRange;
      if (kind==="selection" && typeof range?.path==="string" && (range.path===name || range.path===sourcePath || name.endsWith("/"+range.path)) &&
          (range.repository===undefined || typeof range.repository==="string") &&
          Number.isSafeInteger(range.startColumn) && range.startColumn>=0 &&
          (range.endColumn===undefined || Number.isSafeInteger(range.endColumn) && range.endColumn>=0))
        item.sourceRange=range;
      if (item.kind==="text" && name.endsWith(" · excerpts") && Array.isArray(entry.excerptParts) &&
          entry.excerptParts.length>0 && entry.excerptParts.length<=8 && entry.excerptParts.every((part,i,rows)=>
            part && [part.at,part.start,part.end].every(Number.isSafeInteger) && part.at>1 && part.start>0 &&
            part.end>=part.start && part.end-part.start<256 && (!i || part.at>rows[i-1].at+rows[i-1].end-rows[i-1].start)))
        item.excerptParts=entry.excerptParts;
      const source=entry.excerptSource;
      if (item.excerptParts && source && (source.repository===undefined || typeof source.repository==="string") &&
          draftSourcePath({sourcePath:source.path,name:name.slice(0,-" · excerpts".length).split("/").at(-1)}))
        item.excerptSource={path:source.path,repository:source.repository};
      const diff=entry.sourceDiff;
      if (kind==="text" && name.startsWith("Diff · ") && typeof diff?.path==="string" &&
          ["staged","unstaged","untracked"].includes(diff.kind) &&
          (diff.repository===undefined || typeof diff.repository==="string") &&
          (diff.subfolder===undefined || typeof diff.subfolder==="string"))
        item.sourceDiff=diff;
      if (typeof entry.keptRevision==="string") item.keptRevision=entry.keptRevision;
      items.set(id,item);
    }
    await prune(dir,items).catch(()=>{});
    if (manifest.composer) onComposer?.(manifest.composer);
    return items;
  }
  async function save(key, workspace, items, previous, composer) {
    const dir = await directory(key,workspace);
    if (!items.size && !composer) {
      await fs.rm(path.join(dir,"items.json"),{force:true});
      await prune(dir,items).catch(()=>{});
      if (uuid.test(path.basename(dir))) await fs.rmdir(path.dirname(dir)).catch(error=>{
        if (!["ENOENT","ENOTEMPTY","EEXIST"].includes(error.code)) throw error;
      });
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
        const entry = {id,kind,name,startLine,endLine,digest:item.digest,sourcePath:item.sourcePath,
          sourceRange:item.sourceRange,excerptParts:item.excerptParts,excerptSource:item.excerptSource,sourceDiff:item.sourceDiff,keptRevision:item.keptRevision};
        if (kind === "image" && item.caption) {
          entry.caption = item.caption;
          if (item.captureLabel) entry.captureLabel=item.captureLabel;
        }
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
      const manifest=JSON.stringify(composer ? {version:1,composer,items:entries} : entries);
      if (Buffer.byteLength(manifest)>4*1024*1024) throw Error("This draft is too large to save. Keep editing and shorten the message.");
      await fs.writeFile(temp,manifest,{flag:"wx",mode:0o600});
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
  async function discardFollowups(key,workspace) {
    const group=path.join(home,"draft-attachments",digest(key)+"-followups");
    try {
      for (const dir of [path.dirname(group),group])
        if (!(await fs.lstat(dir)).isDirectory()) throw Error("Invalid follow-up attachment folder.");
      if (workspace) await outsideWorkspace(group,workspace);
      for (const item of await fs.readdir(group)) {
        if (uuid.test(item)) await save(key+".followup."+item,workspace,new Map());
      }
      await fs.rmdir(group);
    } catch (error) {if (error.code!=="ENOENT") throw error;}
  }
  // List composer metadata without opening, pruning or adopting the snapshots.
  // Only check keys derived by the host from accessible, non-archived journals.
  async function summaries(candidates,tabSavesOnly) {
    const result = new Map(), root = path.join(home,"draft-attachments");
    let names;
    try {
      if (!(await fs.lstat(root)).isDirectory()) return result;
      names = new Set((await fs.readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name));
    } catch (error) {
      if (error.code === "ENOENT") return result;
      throw error;
    }
    for (const [key,{workspace}] of candidates) {
      if (!names.has(digest(key))) continue;
      const dir = await directory(key,workspace,true);
      if (!dir) continue;
      const file = path.join(dir,"items.json");
      const stat = await fs.lstat(file).catch(()=>undefined);
      if (!stat?.isFile()) continue;
      const manifest = await readManifest(dir).catch(()=>undefined);
      const items = manifest?.version===1 ? manifest.items : manifest;
      if (!Array.isArray(items) || items.length>8 || (tabSavesOnly && !manifest.composer)) continue;
      const files = items.filter(item=>typeof item?.name==="string")
        .map(item=>({id:item.id,name:item.name,sourcePath:draftSourcePath(item),
          ...(item.kind==="selection" && Number.isSafeInteger(item.startLine) && Number.isSafeInteger(item.endLine) &&
            {range:"lines "+item.startLine+"–"+item.endLine})}));
      const text = typeof manifest.composer?.text==="string" ? manifest.composer.text : "";
      const queued=manifest.composer?.pending && manifest.composer.pending!=="[]";
      if (files.length || text.trim() || queued) result.set(key,{files,text,revision:manifest.composer?.id,edited:stat.mtimeMs,...(queued && {queued:true})});
    }
    return result;
  }
  async function withAttachments(prefix,ids,workspace,markText,tabSavesOnly) {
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
      if (!names.has(dir)) continue;
      const manifest=await readManifest(path.join(root,dir)).catch(()=>undefined);
      if (!manifest || (tabSavesOnly && !manifest.composer)) continue;
      if ((typeof manifest.composer?.text==="string" && manifest.composer.text.trim()) || manifest.composer?.pending) markText?.(id);
      if ((manifest.items || manifest).length) found.push(id);
    }
    return found;
  }
  function updateTab(key,workspace,expectedId,items,composer) {
    return serialize(async()=>{
      let existing;
      const previous=await load(key,workspace,value=>{existing=value;});
      if (existing?.id!==expectedId || (!existing && previous.size))
        throw Error("Another draft was saved for this conversation. Your tab remains open.");
      await save(key,workspace,items,previous,composer);
    });
  }
  return {
    summaries:(...args)=>serialize(()=>summaries(...args)),
    load:(...args)=>serialize(()=>load(...args)),
    save:(key,workspace,items,previous)=>serialize(async()=>{
      // An existing primary view cannot replace a newer tab handoff until it
      // has adopted that revision. Deleting the conversation clears all drafts.
      if (previous) {
        const dir=await directory(key,workspace,true);
        const removingUnreadable=!items.size && [...previous.values()].some(item=>item.kind==="missing" && item.name==="Unreadable draft attachment list");
        const manifest=dir && await readManifest(dir).catch(error=>{if (!removingUnreadable) throw error;});
        if (manifest?.composer)
          throw Error("This conversation has a newer saved tab draft. Reopen it before updating attachments.");
      }
      return save(key,workspace,items,previous);
    }),
    move:(...args)=>serialize(()=>move(...args)),
    discardFollowups:(...args)=>serialize(()=>discardFollowups(...args)),updateTab,withAttachments,
  };
}
