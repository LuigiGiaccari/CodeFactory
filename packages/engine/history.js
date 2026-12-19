import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";

// Seal append-only prefixes before replacing the small journal manifest.
// Linked manifests in another workspace retain access through the private home.
const recordsPerPart = 128;
const bytesPerPart = 512 * 1024;
const digest = data => createHash("sha256").update(data).digest("hex");
const partFile = (home, hash) => path.join(home, "history-parts", hash.slice(0, 2), hash + ".json");

async function storePart(home,workspace,records) {
  const data = JSON.stringify(records);
  const hash = digest(data), file = partFile(home,hash);
  await outsideWorkspace(path.dirname(file),workspace);
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp,data,{mode:0o600,flag:"wx"});
    try { await fs.link(tmp,file); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (digest(await fs.readFile(file)) !== hash) throw Error("Stored conversation segment differs from its manifest.");
    }
  } finally { await fs.rm(tmp,{force:true}); }
  return {hash,count:records.length};
}

function descriptors(manifest,key) {
  const parts = manifest.historyParts?.[key] ?? [];
  if (!Array.isArray(parts) || !parts.every(part => /^[a-f0-9]{64}$/.test(part?.hash) &&
      Number.isInteger(part.count) && part.count > 0 && part.count <= recordsPerPart))
    throw Error("Invalid conversation segment index.");
  return parts;
}

async function readPart(home,part) {
  const data = await fs.readFile(partFile(home,part.hash));
  if (digest(data) !== part.hash) throw Error("Stored conversation segment differs from its manifest.");
  const records = JSON.parse(data);
  if (!Array.isArray(records) || records.length !== part.count) throw Error("Incomplete conversation segment.");
  return records;
}

export async function expandJournal(home,manifest,fields=["messages","ledger"]) {
  if (!manifest.historyParts) return manifest;
  const {historyParts:_,...record} = manifest;
  for (const key of fields) {
    const parts = descriptors(manifest,key);
    if (!parts.length) continue;
    const complete = [];
    for (const part of parts) complete.push(...await readPart(home,part));
    record[key] = complete.concat(manifest[key]);
  }
  return record;
}

export async function packJournal(home,workspace,record,previous = {}) {
  const manifest = {...record};
  const historyParts = {};
  for (const key of ["messages","ledger"]) {
    const entries = record[key];
    if (!Array.isArray(entries)) continue;
    const parts = [...descriptors(previous,key)];
    let start = parts.reduce((sum,part) => sum + part.count,0), size = 0;
    if (start > entries.length) throw Error("Cannot truncate archived history in the source conversation.");
    for (let i=start;i<entries.length;i++) {
      size += Buffer.byteLength(JSON.stringify(entries[i]));
      if (i - start + 1 < recordsPerPart && size < bytesPerPart) continue;
      parts.push(await storePart(home,workspace,entries.slice(start,i+1)));
      start = i+1;
      size = 0;
    }
    if (parts.length) {
      historyParts[key] = parts;
      manifest[key] = entries.slice(start);
    }
  }
  if (Object.keys(historyParts).length) manifest.historyParts = historyParts;
  return manifest;
}

export async function historyPage(home,manifest,{before,limit=50}) {
  const parts = descriptors(manifest,"messages");
  let end = parts.reduce((sum,part) => sum + part.count,0) + manifest.messages.length;
  if (before === undefined) before = end;
  if (!Number.isSafeInteger(before) || before < 0 || before > end ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Error("Choose a valid history cursor and a limit between 1 and 200.");
  const entries = [];
  let pageBytes = 0;
  for (let i=parts.length;i>=0;i--) {
    const start = end - (i === parts.length ? manifest.messages.length : parts[i].count);
    if (before > start) {
      const rows = i === parts.length ? manifest.messages : await readPart(home,parts[i]);
      for (let index=Math.min(before,end)-1;index>=start;index--) {
        const {role,content} = rows[index-start];
        if ((role !== "assistant" && role !== "user") || typeof content !== "string" || !content) continue;
        const bytes = Buffer.byteLength(content);
        // Keep individual messages intact and keep the first paint bounded
        // even when a session contains many large attachments or replies.
        if (entries.length === limit || (entries.length && pageBytes+bytes>1024*1024)) {
          const cursor = entries.at(-1).index;
          return {entries:entries.reverse(),before:cursor};
        }
        entries.push({index,role,text:content});
        pageBytes += bytes;
      }
    }
    end = start;
  }
  return {entries:entries.reverse(),before:null};
}
