import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {targetFile,lockEdit} from "./workspace.js";
import {readText,unchanged,validText,replacementFileLimit} from "./text-file.js";
import {relativeRulePath} from "./rules.js";

function renderFile(plan,original) {
  let offset=0, content="", preview="\n"+JSON.stringify(plan.path)+"\n";
  for (const {start,end,line,column,newText} of plan.spans) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<offset || end<start ||
        end>plan.original.length || !validText(newText))
      throw Error("The rename contains an invalid or overlapping edit.");
    const before=plan.original.slice(start,end);
    preview+="  "+line+":"+column+"  "+JSON.stringify(before)+" → "+JSON.stringify(newText)+"\n";
    if (Buffer.byteLength(preview)>96*1024) throw Error("The complete rename preview exceeds 96 KiB.");
    content+=plan.original.slice(offset,start)+newText;
    offset=end;
  }
  content+=plan.original.slice(offset);
  // VS Code omits a UTF-8 byte order mark from the TextDocument it returns.
  if (original!==plan.original) {
    if (original!=="\uFEFF"+plan.original) throw Error("Editor contents and saved file differ. Request a fresh preview.");
    content="\uFEFF"+content;
  }
  if (!validText(content) || Buffer.byteLength(content)>replacementFileLimit) throw Error("Rename result exceeds the text edit limit.");
  return {content,preview};
}

export async function applySemanticRename({root,plan,approve,verifyRules,checkpoint,signal}) {
  const files=[], names=new Set();
  let preview="", total=0;
  for (const item of plan.files) {
    const name=relativeRulePath(item.path), {file,stat}=await targetFile(root,name);
    const key=process.platform==="win32" ? file.toLowerCase() : file;
    if (!stat || stat.nlink!==1 || names.has(key)) throw Error("Choose distinct regular files inside the workspace.");
    names.add(key);
    total+=stat.size;
    if (total>replacementFileLimit) throw Error("Rename source files together exceed 8 MiB.");
    const original=await readText(file,stat,{},signal,replacementFileLimit);
    const rendered=renderFile(item,original);
    if (rendered.content===original) continue;
    preview+=rendered.preview;
    if (Buffer.byteLength(preview)>96*1024) throw Error("The complete rename preview exceeds 96 KiB.");
    const stage=path.join(path.dirname(file),".codefactory-"+randomUUID());
    files.push({path:name,file,stat,original,content:rendered.content,mode:stat.mode,stage});
  }
  if (!files.length) throw Error("The rename would leave every file unchanged.");
  const paths=files.map(f=>f.path);
  await verifyRules(paths);
  plan.verifyEditor();
  if (await approve?.({kind:"rename",path:paths[0],paths,newName:plan.newName,content:preview})!==true)
    return "The user did not approve this rename.";
  const locks=[], staged=[], applied=[];
  let receipt;
  async function check(f) {
    const now=await targetFile(root,f.path);
    if (now.file!==f.file || !unchanged(f.stat,now.stat) || now.stat.nlink!==1)
      throw Error("A file changed during rename review: "+f.path);
  }
  try {
    for (const f of [...files].sort((a,b)=>a.file.localeCompare(b.file))) locks.push(await lockEdit(f.file));
    for (const f of files) {
      await check(f);
      if (await readText(f.file,f.stat,{},signal,replacementFileLimit)!==f.original) throw Error("A rename source changed: "+f.path);
      const handle=await fs.open(f.stage,"wx",f.mode);
      staged.push(f.stage);
      try { await handle.writeFile(f.content); await handle.chmod(f.mode); }
      finally { await handle.close(); }
    }
    await verifyRules(paths);
    plan.verifyEditor();
    receipt=await checkpoint(files);
    for (const f of files) {
      await check(f);
      plan.verifyEditor(applied.map(done=>done.path));
      signal?.throwIfAborted();
      await fs.rename(f.stage,f.file);
      applied.push(f);
    }
  } catch (error) {
    // Roll back only our own bytes. Retain the pending checkpoint if a later
    // external edit or a filesystem error prevents complete recovery.
    for (const f of applied.reverse()) {
      const now=await targetFile(root,f.path);
      if (!now.stat || now.stat.nlink!==1 || await readText(now.file,now.stat,{},undefined,replacementFileLimit)!==f.content)
        throw Error("Rename interrupted by a concurrent change. Inspect "+f.path+" before retrying.",{cause:error});
      await fs.writeFile(f.stage,f.original,{flag:"wx",mode:f.mode});
      await fs.chmod(f.stage,f.mode);
      const again=await targetFile(root,f.path);
      if (!unchanged(now.stat,again.stat)) throw Error("Rename rollback interrupted: "+f.path,{cause:error});
      await fs.rename(f.stage,f.file);
    }
    await receipt?.cancel();
    throw error;
  } finally {
    try { await Promise.all(staged.map(file=>fs.rm(file,{force:true}))); }
    finally { await Promise.all(locks.map(release=>release())); }
  }
  await receipt.finish();
  return "Renamed the symbol in "+paths.length+" file(s): "+paths.map(name=>JSON.stringify(name)).join(", ")+".";
}

