import fs from "node:fs/promises";
import { targetFile } from "./workspace.js";
import { commandProposal } from "./command.js";
import { readText } from "./text-file.js";
import { relativeJobFolder } from "./job-store.js";

export async function workspaceCheckSources(workspace,{preview=false,guide="",line}={}) {
  const root=await fs.realpath(workspace);
  const documents=new Set([".codefactory/actions.json","package.json","README.md","CONTRIBUTING.md","Makefile","pyproject.toml"]);
  if(guide) {
    if(typeof guide!=="string" || (!documents.has(guide) && !/\.(?:md|txt|rst|markdown)$/i.test(guide)))
      throw Error("Choose a Markdown, text or reStructuredText file inside the workspace.");
    documents.add(guide);
  }
  const sources=[], matches=[], headings={};
  for(const name of documents) {
    const source={name,count:0};
    sources.push(source);
    let lines;
    try {
      const {file,stat}=await targetFile(root,name);
      if(!stat || stat.nlink!==1) {source.status="Missing or unavailable";continue;}
      lines=(await readText(file,stat,{},undefined,256*1024)).split(/\r?\n/);
    } catch {source.status="Unchecked · missing, protected or over 256 KiB";continue;}
    const group=[], seen=new Set();
    if(guide===name && line) {
      if(!Number.isSafeInteger(line) || !lines[line-1]?.trim() || lines[line-1].length>500) {
        let nearest;
        for(const [i,text] of lines.entries()) {
          if(text.trim() && text.length<=500 && (!nearest || Math.abs(i+1-line)<Math.abs(nearest-line))) nearest=i+1;
        }
        const error=Error(name+" · "+(lines.length-Number(lines.at(-1)===""))+" lines. Choose an existing, non-empty line up to 500 characters.");
        error.nearest=nearest;
        throw error;
      }
      group.push({kind:"selection",name,startLine:line,endLine:line,text:lines[line-1]});
      seen.add(lines[line-1]);
    }
    for(const [index,text] of lines.entries()) {
      if(!/\b(?:(?:npm|bun|pnpm|yarn) (?:run )?test|(?:cargo|go|dotnet|make|mvnw?|gradlew?) test|pytest|ctest|node --test|check-pr\.py)\b|^\s*"test"\s*:/i.test(text)) continue;
      if(seen.has(text)) continue;
      if(text.length>500 || group.length===64) {source.status="Partial · up to 64 matches of 500 characters";continue;}
      seen.add(text);
      group.push({kind:"selection",name,startLine:index+1,endLine:index+1,text});
    }
    if(preview && group.length && /\.(md|markdown)$/i.test(name)) {
      let heading="";
      const wanted=new Set(group.map(x=>x.startLine));
      for(const [i,text] of lines.entries()) {
        const title=/^#{1,6}\s+(.+)/.exec(text);
        if(title) heading=title[1].slice(0,100);
        if(heading && wanted.has(i+1)) headings[name+":"+(i+1)]=heading;
      }
    }
    source.count=group.length;
    if(name===guide) matches.unshift(group);
    else matches.push(group);
  }
  const excerpts=[];
  for(let i=0;i<64;i++) for(const group of matches) if(group[i]) excerpts.push(group[i]);
  return preview ? {excerpts,sources,headings} : excerpts.slice(0,8);
}

export async function projectActions({workspace}) {
  const root=await fs.realpath(workspace || process.cwd());
  let manifest;
  try {
    const {file,stat}=await targetFile(root,".codefactory/actions.json");
    if (!stat) return [];
    manifest=JSON.parse(await readText(file,stat,{},undefined,65536));
  } catch (error) {
    if (error.code==="ENOENT") return [];
    throw Error("Cannot load .codefactory/actions.json. "+error.message);
  }
  if (!manifest || typeof manifest!=="object" || Array.isArray(manifest) ||
      Object.keys(manifest).some(key=>!["setup","actions"].includes(key)) ||
      (manifest.actions!==undefined && (!manifest.actions || typeof manifest.actions!=="object" || Array.isArray(manifest.actions))))
    throw Error("Define an optional setup command and an actions object in .codefactory/actions.json.");
  const entries=Object.entries(manifest.actions ?? {});
  if (entries.length>32 || entries.some(([name])=>name.toLowerCase()==="setup" || !name.trim() || name.length>64 || /[\p{Cc}\p{Cf}]/u.test(name)))
    throw Error("Choose up to 32 short action names. Setup is reserved.");
  if (manifest.setup!==undefined) entries.unshift(["Setup",manifest.setup]);
  return entries.map(([name,spec])=>{
    if (!spec || Object.keys(spec).some(key=>!["command","args","folder"].includes(key))) throw Error("Invalid project action "+name);
    const {command,args}=commandProposal({command:spec.command,args:spec.args ?? []},root);
    // Validate the working folder again at launch. Job approval always receives the actual cwd.
    const folder=relativeJobFolder(spec.folder);
    return {name,command,args,folder};
  });
}
