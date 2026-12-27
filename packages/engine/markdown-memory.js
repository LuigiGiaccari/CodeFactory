import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { publishFile, withFileLock } from "./private-json.js";

const digest=text=>createHash("sha256").update(text).digest("hex");
const scopeOf=file=>({personal:"user",project:"project"})[path.basename(file,".md")] ?? "workspace";
const indexOf=file=>file.slice(0,-3)+".json";
const marker=/^<!-- codefactory-note (.+) -->\r?$/gm;

export function decodeMemoryMarkdown(file,raw) {
  const scope=scopeOf(file), notes=[];
  const plainIds=new Set();
  let start=0, meta;
  function append(body) {
    const text=body.trim().replace(/^\\(\\*<!-- codefactory-note )/gm,"$1");
    if (!text) return;
    if (meta) notes.push({...meta,scope,text});
    else {
      for (const paragraph of text.split(/\r?\n\s*\r?\n/)) {
        const id=digest(scope+" "+paragraph);
        if (!plainIds.has(id)) notes.push({id,scope,text:paragraph,applyMode:"relevant"});
        plainIds.add(id);
      }
    }
  }
  for (const match of raw.matchAll(marker)) {
    let data;
    try { data=JSON.parse(match[1]); } catch { /* Treat text under an edited marker as ordinary Markdown. */ }
    append(raw.slice(start,match.index));
    meta=typeof data?.id==="string" ? data : undefined;
    start=match.index+match[0].length;
  }
  append(raw.slice(start));
  return notes;
}

function encode(entries) {
  return entries.filter(note=>!note.suppressed).map(({scope,text,...metadata})=>{
    const body=text.replace(/^(\\*<!-- codefactory-note )/gm,"\\$1");
    return "<!-- codefactory-note "+JSON.stringify(metadata).replaceAll(">","\\u003e")+" -->\n"+body+"\n";
  }).join("\n");
}

async function optionalText(file) {
  try {
    if ((await fs.lstat(file)).isSymbolicLink()) throw Error("Choose a regular memory file.");
    return await fs.readFile(file,"utf8");
  } catch (error) { if (error.code!=="ENOENT") throw error; }
}

async function publish(file,text) {
  const tmp=file+"."+randomUUID()+".tmp";
  try {
    await fs.writeFile(tmp,text,{flag:"wx",mode:0o600});
    await publishFile(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

// Markdown owns all note text. The legacy JSON path becomes a text-free index of
// learned fingerprints, so an editor can remove a note or the whole Markdown file.
async function snapshot(file) {
  const raw=await optionalText(file), index=JSON.parse(await optionalText(indexOf(file)) ?? "{}");
  const legacy=Array.isArray(index);
  const entries=raw!==undefined ? decodeMemoryMarkdown(file,raw) : [];
  if (legacy) {
    const ids=new Set(entries.map(note=>note.id));
    entries.push(...index.filter(note=>!ids.has(note.id)));
  }
  const seen=new Set(legacy ? index.map(n=>n.suppressed || n.origin?.key).filter(Boolean) : index.seen);
  return {raw,entries,seen,legacy};
}

export async function readNotes(file) {
  // Reading an empty scope does not create files. Migrating an old scope uses
  // the same writer lock as concurrent saves from other clients.
  const previous=await optionalText(indexOf(file));
  if (previous && Array.isArray(JSON.parse(previous))) return changeNotes(file,entries=>entries.filter(note=>!note.suppressed));
  const raw=await optionalText(file);
  return raw===undefined ? [] : decodeMemoryMarkdown(file,raw);
}

export async function changeNotes(file,change,onPublished) {
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  return withFileLock(file,"Memory",async()=>{
    const {raw,entries,seen,legacy}=await snapshot(file);
    const before=encode(entries);
    const result=change(entries,seen);
    const after=encode(entries);
    if (after!==before || (legacy && after!==raw)) {
      if (await optionalText(file)!==raw) throw Error("The Markdown file changed. Refresh memory.");
      await publish(file,after);
      onPublished?.(result);
    }
    const count=seen.size;
    for (const note of entries) {
      const key=note.suppressed || note.origin?.key;
      if (key) seen.add(key);
    }
    if (legacy || seen.size!==count) await publish(indexOf(file),JSON.stringify({seen:[...seen]}));
    return result;
  },3000);
}
