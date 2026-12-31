import fs from "node:fs/promises";
import { targetFile } from "./workspace.js";
import { commandProposal } from "./command.js";
import { readText } from "./text-file.js";
import { relativeJobFolder } from "./job-store.js";

export async function workspaceCheckSources(workspace) {
  const root=await fs.realpath(workspace);
  const excerpts=[];
  for (const name of [".codefactory/actions.json","package.json","README.md","CONTRIBUTING.md","Makefile","pyproject.toml"]) {
    let lines;
    try {
      const {file,stat}=await targetFile(root,name);
      if (!stat || stat.nlink!==1) continue;
      lines=(await readText(file,stat,{},undefined,256*1024)).split(/\r?\n/);
    } catch {continue;}
    for (const [index,line] of lines.entries()) {
      if (!/\b(?:(?:npm|bun|pnpm|yarn) (?:run )?test|(?:cargo|go|dotnet|make|mvnw?|gradlew?) test|pytest|ctest|node --test|check-pr\.py)\b|^\s*"test"\s*:/i.test(line)) continue;
      if (line.length>500 || excerpts.some(item=>item.name===name && item.text===line)) continue;
      excerpts.push({kind:"selection",name,startLine:index+1,endLine:index+1,text:line});
      if (excerpts.length===8) return excerpts;
    }
  }
  return excerpts;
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
