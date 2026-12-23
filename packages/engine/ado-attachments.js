import fs from "node:fs/promises";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {targetFile} from "./workspace.js";
import {segment,byteLimit} from "./ado-transport.js";

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function attachmentRef(raw, name, collection) {
  let url;
  try {url=new URL(raw.replaceAll("&amp;","&"),collection+"/");} catch {return;}
  const base = new URL(collection);
  const match = /\/_apis\/wit\/attachments\/([^/]+)\/?$/i.exec(url.pathname);
  if (!match || !guid.test(match[1]) || url.origin !== base.origin || url.username || url.password ||
      !url.pathname.toLowerCase().startsWith(base.pathname.replace(/\/$/,"").toLowerCase()+"/")) return;
  return {id:match[1].toLowerCase(),name:name || url.searchParams.get("fileName") || match[1]};
}

export function inventory(item,collection) {
  const refs = new Map();
  const add = (url,name)=>{
    const ref=attachmentRef(url,name,collection);
    if (ref && !refs.has(ref.id)) refs.set(ref.id,ref);
  };
  for (const rel of item.relations || []) if (rel.rel === "AttachedFile") add(rel.url,rel.attributes?.name);
  for (const value of Object.values(item.fields || {})) {
    if (typeof value !== "string") continue;
    for (const attr of value.matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)) add(attr[2]);
    for (const match of value.matchAll(/https:\/\/[^\s"'<>]+\/_apis\/wit\/attachments\/[a-f0-9-]+(?:\?[^\s"'<>]*)?/gi)) add(match[0]);
  }
  return [...refs.values()];
}

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
async function sourceFile(root,ref) {
  const {file,stat} = await targetFile(root,ref);
  if (!stat || stat.size > byteLimit || stat.nlink !== 1) throw Error("Choose a regular workspace file up to 16 MiB.");
  const handle = await fs.open(file,"r");
  try {
    const opened=await handle.stat();
    if (!opened.isFile() || opened.dev!==stat.dev || opened.ino!==stat.ino || opened.size>byteLimit)
      throw Error("The selected file changed. Select it again.");
    const bytes=Buffer.alloc(opened.size);
    let offset=0;
    while (offset<bytes.length) {
      const result=await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!result.bytesRead) throw Error("The selected file changed.");
      offset+=result.bytesRead;
    }
    return bytes;
  } finally {await handle.close();}
}

function portableName(name) {
  return typeof name==="string" && name.length<=200 && name.trim() && !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) && !/[. ]$/.test(name);
}

export async function attachmentOperation(api,a) {
  const {action,id}=a;
  if (["upload_pr_file","verify_pr_file","upload_item_file"].includes(action)) {
    const bytes = await sourceFile(api.root,a.file);
    const name=a.filename || path.basename(a.file);
    if (!portableName(name)) throw Error("Choose a portable attachment filename.");
    const detail={file:a.file,size:bytes.length,sha256:digest(bytes)};
    if (action !== "upload_item_file") {
      const route=await api.pullPath(id)+"/attachments/"+segment(name);
      if (action==="upload_pr_file") await api.write(route,"POST",bytes,{contentType:"application/octet-stream"},detail);
      const saved=await api.get(route,{}, {binary:true});
      if (!saved.equals(bytes)) throw Error("The server attachment differs from the selected file.");
      return {...detail,verified:true,name};
    }
    const route="_apis/wit/workitems/"+id;
    const item=await api.get(route);
    const uploaded=await api.write("_apis/wit/attachments","POST",bytes,{query:{fileName:name},contentType:"application/octet-stream"},detail);
    const ref=attachmentRef(uploaded.url,name,api.connection.collection);
    if (!ref) throw Error("The uploaded attachment did not return a valid collection attachment URL.");
    try {
      await api.write(route,"PATCH",[{op:"test",path:"/rev",value:item.rev},{op:"add",path:"/relations/-",
        value:{rel:"AttachedFile",url:uploaded.url}}],{contentType:"application/json-patch+json"});
      const linked=await api.get(route,{"$expand":"relations"});
      if (!inventory(linked,api.connection.collection).some(r=>r.id===ref.id)) throw Error("Link missing.");
    } catch (error) {throw Error("Uploaded attachment "+ref.id+". Inspect the item's relations before linking again. "+error.message);}
    const saved=await api.get("_apis/wit/attachments/"+ref.id,{download:true},{binary:true});
    if (!saved.equals(bytes)) throw Error("The linked attachment differs from the selected file.");
    return {...ref,workItem:id,verified:true};
  }
  const item=await api.get("_apis/wit/workitems/"+id,{"$expand":"all"});
  const refs=inventory(item,api.connection.collection);
  if (action==="item_files") return refs;
  const selected=a.attachment ? refs.filter(ref=>ref.id===a.attachment.toLowerCase()) : refs;
  if (a.attachment && !selected.length) throw Error("The selected work item does not reference that attachment.");
  const results=[];
  for (const ref of selected) {
    const name=portableName(ref.name) ? ref.name : "attachment";
    const relative=path.join(a.directory || ".",ref.id+"-"+name);
    try {
      const {file,stat}=await targetFile(api.root,relative);
      if (stat) throw Error("Destination exists.");
      await api.approval({action:"download attachment",attachment:ref.id,workItem:id,destination:relative});
      const bytes=await api.get("_apis/wit/attachments/"+ref.id,{download:true},{binary:true});
      const temp=path.join(path.dirname(file),".ado-"+randomUUID()+".tmp");
      try {
        await fs.writeFile(temp,bytes,{flag:"wx",mode:0o600});
        await fs.link(temp,file);
      } finally {await fs.rm(temp,{force:true});}
      results.push({id:ref.id,path:relative,bytes:bytes.length});
    } catch(error) {
      api.signal?.throwIfAborted();
      results.push({id:ref.id,error:error.message});
      if (error.declined) break;
    }
  }
  return {selected:selected.length,results};
}
