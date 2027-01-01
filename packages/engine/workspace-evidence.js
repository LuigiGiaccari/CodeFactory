import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { targetFile } from "./workspace.js";
import { git } from "./worktrees.js";
import { unchanged } from "./text-file.js";

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
import { privatePath } from "./private-path.js";
const bounds={maxBuffer:2*1024*1024,timeout:10000};

// Keep file bytes in memory only for the duration of a foreground command.
// The durable receipt contains the commit and fingerprints of dirty paths.
export async function workspaceEvidence(root,{contents=false,signal}={}) {
  const options={...bounds,signal};
  const statusArgs=["status","--porcelain=v2","--branch","--no-ahead-behind","--no-renames","-z","--untracked-files=all","--","."];
  const data=new Map(),files=[];
  let head,complete=true,bytes=0;
  try {
    const [prefix,status]=await Promise.all([
      git(root,["rev-parse","--show-prefix"],options).then(value=>value.replace(/\r?\n$/,"")),
      git(root,statusArgs,options),
    ]);
    for (const entry of status.split("\0").filter(Boolean)) {
      if (entry.startsWith("# branch.oid ")) {head=entry.slice(13);continue;}
      if (entry.startsWith("#")) continue;
      const tracked=/^1 (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) ([\s\S]+)$/.exec(entry);
      const name=tracked?.[8] ?? (entry.startsWith("? ") ? entry.slice(2) : undefined);
      if (!name || !name.startsWith(prefix) || files.length>=256) {complete=false;continue;}
      const path=name.slice(prefix.length);
      if (privatePath(path)) {complete=false;continue;}
      let digest;
      try {
        const {file,stat}=await targetFile(root,path,{literalGitPath:true,allowMissingParents:true});
        if (!stat) {digest="absent";data.set(path,null);}
        else {
          if (stat.nlink!==1 || stat.size>8*1024*1024 || bytes+stat.size>32*1024*1024) throw Error();
          bytes+=stat.size;
          const handle=await fs.open(file,"r");
          try {
            if (!unchanged(await handle.stat(),stat)) throw Error();
            const buffer=Buffer.alloc(stat.size);
            let offset=0;
            while (offset<buffer.length) {
              const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
              if (!bytesRead) throw Error();
              offset+=bytesRead;
            }
            if (!unchanged(await handle.stat(),stat)) throw Error();
            digest=hash(buffer);
            if (contents && stat.size<=256*1024) data.set(path,buffer);
          } finally {await handle.close();}
        }
      } catch {complete=false;}
      const kind=!tracked || tracked[1].includes("A") ? "new" : digest==="absent" ? "deleted" : "modified";
      files.push({path,kind,stamp:hash(JSON.stringify([tracked?.slice(1,8),digest]))});
    }
    if (await git(root,statusArgs,options)!==status) complete=false;
  } catch {complete=false;}
  signal?.throwIfAborted();
  return {receipt:{head,complete:complete && !!head,files},data};
}

export function compareEvidence(before,after) {
  const old=new Map((before?.files || []).map(file=>[file.path,file.stamp]));
  const changes=[];
  for (const file of after?.files || []) {
    if (old.get(file.path)!==file.stamp) changes.push(file.path);
    old.delete(file.path);
  }
  changes.push(...old.keys());
  const status=!before?.complete || !after?.complete ? "Workspace evidence incomplete" :
    before.head!==after.head || changes.length ? "Workspace changed since this run" : "Matches current workspace";
  return {status,changes};
}

export async function observedCommandChanges(root,before,after,render) {
  const comparison=compareEvidence(before.receipt,after.receipt);
  const prior=new Map(before.receipt.files.map(file=>[file.path,file]));
  const dirty=new Map(after.receipt.files.map(file=>[file.path,file]));
  const sameCommit=before.receipt.head===after.receipt.head;
  const paths=new Set(comparison.changes);
  let partial=!before.receipt.complete || !after.receipt.complete;
  if (!sameCommit) {
    try {
      const names=await git(root,["diff","--relative","--name-only","--no-renames","-z",before.receipt.head,after.receipt.head,"--","."],bounds);
      for (const name of names.split("\0").filter(Boolean)) {
        if (privatePath(name)) partial=true;
        else paths.add(name);
      }
    } catch {partial=true;}
  }
  const changes=[];
  async function bytes(snapshot,files,path) {
    if (files.has(path)) return snapshot.data.get(path);
    if (!snapshot.receipt.complete) return;
    if (snapshot.receipt.head==="(initial)") return null;
    try {return await git(root,["cat-file","blob",snapshot.receipt.head+":./"+path],{...bounds,maxBuffer:256*1024,binary:true});}
    catch (error) {if (error.code===128 && /does not exist|not exist|exists on disk/i.test(error.message)) return null;}
  }
  for (const path of [...paths].slice(0,32)) {
    const [left,right]=await Promise.all([bytes(before,prior,path),bytes(after,dirty,path)]);
    const note=["Observed during command",prior.has(path) && "previously dirty","concurrent edits may be included"].filter(Boolean).join(" · ");
    const diff=left===undefined || right===undefined ? "Text comparison unavailable." : render(left,right);
    changes.push({path,diff,note});
  }
  return {changes,partial:partial || paths.size>32};
}
