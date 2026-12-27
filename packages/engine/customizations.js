import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import { readInstructionFile } from "./rules.js";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";
import { workspaceStorageKey } from "./workspace-storage.js";

const folders = [".codefactory",".agents",".github",".cline",".clinerules",".claude",".cursor",".ai"];
const MAX_FILE = 64 * 1024;
const engineRoot=fileURLToPath(new URL(".",import.meta.url));
const builtinDescriptions={
  "open-conversations":"live open chat count and titles",
  "scheduled-followups":"set up and manage a cron job",
  "find-decisions":"find the original exchange behind a past decision",
  "background-jobs":"inspect running commands, logs and exit status or stop a job",
  "trace-memory":"identify the exact saved note, scope, editable file and recorded origin",
};
const builtinNames=Object.keys(builtinDescriptions);
const builtinSource=name=>"skills/"+name+"/SKILL.md";
const builtinId=name=>"builtin:"+builtinSource(name);
export const availableAppSkills=listOpenConversations=>builtinNames.filter(name=>name!=="open-conversations" || listOpenConversations);

export async function readAppSkill(name) {
  if (!builtinNames.includes(name)) throw Error("Choose an available built-in skill.");
  const source=builtinSource(name);
  const item=await readDefinition(engineRoot,source);
  if (!item || item.problem) throw Error("Could not load the installed skill "+name+".");
  return {...item,id:builtinId(name),source};
}

export function appSkillTool(names) {
  return {type:"function",function:{name:"load_app_skill",
    description:"Load CodeFactory guidance on demand. "+names.map(name=>name+": "+builtinDescriptions[name]).join(". ")+".",
    parameters:{type:"object",properties:{name:{type:"string",enum:names}},required:["name"],additionalProperties:false}}};
}
const safeName = name => name.length <= 160 && !name.startsWith(".") && !/[\\/:\p{Cc}]/u.test(name);
const supportedFile = (name,kind) => /\.mdc?$/i.test(name) || (kind==="agent" && /\.ya?ml$/i.test(name));
const trimQuotes = value => value?.trim().replace(/^(["'])(.*)\1$/,"$2");
const families = new Map([
  ["read",["read_file","project_read","editor_context","view_image"]],
  ["search",["search_workspace","project_search"]],
  ["edit",["write_file","replace_text","rename_symbol"]],
  ["execute",["run_command","start_job","list_jobs","job_output","cancel_job"]],
]);
const helpers=["consult_model","investigate"];

export function agentTools(names, available) {
  if (names===undefined) return available;
  const allowed=new Set([...helpers,...names.flatMap(name=>families.get(name) ?? [name])]);
  return available.filter(name=>allowed.has(name));
}

function toolName(value) {
  const name=trimQuotes(value);
  return /^[\w][\w./-]{0,159}$/.test(name) ? name : undefined;
}

// Read the supported metadata subset. Leave
// incompatible profiles visible in the picker without applying partial constraints.
function metadata(header,isAgent) {
  const fields=new Map();
  let blockKey;
  for (const line of header.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (blockKey==="tools") {
      const entry=/^\s*-\s+(.+)$/.exec(line);
      if (entry) {
        const name=toolName(entry[1].replace(/\s+#.*$/,""));
        if (!name) return {problem:"Use a list of tool names."};
        fields.get("tools").push(name);
        continue;
      }
      blockKey=undefined;
    }
    if (blockKey && /^\s/.test(line)) {
      if (blockKey!=="metadata") fields.set(blockKey,fields.get(blockKey)+" "+line.trim());
      continue;
    }
    const field=/^([\w-]+):(?:[ \t]+(.*))?$/.exec(line);
    if (!field) return {problem:"Unsupported frontmatter syntax."};
    const [,key,raw=""]=field;
    if (!["name","description","disabled","metadata","license","compatibility"].includes(key) && !(isAgent && key==="tools"))
      return {problem:"Unsupported frontmatter field: "+key+"."};
    if (fields.has(key)) return {problem:"Repeated frontmatter field: "+key+"."};
    const value=raw.replace(/\s+#.*$/,"").trim();
    if (key==="tools") {
      if (value && !/^\[.*\]$/.test(value)) return {problem:"Use a list of tool names."};
      const contents=value.slice(1,-1).trim();
      const names=contents ? contents.split(",").map(toolName) : [];
      if (names.includes(undefined)) return {problem:"Use a list of tool names."};
      fields.set(key,names);
      blockKey=value ? undefined : key;
      continue;
    }
    blockKey=key==="metadata" || /^[|>][-+]?$/.test(value) ? key : undefined;
    fields.set(key,blockKey ? "" : trimQuotes(value));
  }
  const disabled=fields.get("disabled")?.toLowerCase();
  if (disabled!==undefined && !["true","false"].includes(disabled))
    return {problem:"The disabled field must be true or false."};
  return {name:fields.get("name")?.trim(),description:fields.get("description")?.trim(),tools:fields.get("tools"),
    problem:disabled==="true" ? "Disabled in frontmatter." : undefined};
}

function definition(text, source) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const meta = metadata(front?.[1] || "",source.split("/")[1]==="agents");
  if (!front && (/^---\r?\n/.test(text) || /\.ya?ml$/i.test(source)))
    meta.problem="Use a Markdown prompt body with a complete frontmatter header.";
  const body = text.slice(front?.[0].length || 0).trim();
  const fallback = /\/SKILL\.md$/i.test(source) ? path.posix.basename(path.posix.dirname(source)) :
    path.posix.basename(source).replace(/(?:\.agent)?\.(?:mdc?|ya?ml)$/i,"");
  return {body,name:(meta.name || fallback).slice(0,160),description:meta.description?.slice(0,500) || "",tools:meta.tools,problem:meta.problem};
}

async function children(dir) {
  try {
    if (path.relative(await fs.realpath(dir),dir)) return [];
    return await fs.readdir(dir,{withFileTypes:true});
  } catch (error) {
    if (["ENOENT","ENOTDIR","EACCES","EPERM"].includes(error.code)) return [];
    throw error;
  }
}

function validSource(kind, source) {
  const [folder,type,...parts] = source.split("/");
  if (!folders.includes(folder) || type !== kind+"s" || !parts.length || parts.length>2 ||
      !parts.every(safeName) || !supportedFile(parts.at(-1),kind)) return false;
  return kind==="agent" || parts.length===1 || parts[1]==="SKILL.md";
}

function entryLocation(kind,id) {
  if (typeof id!=="string" || id.length>512) throw Error("Choose an entry from Skills & agents.");
  const split=id.indexOf(":"), scope=id.slice(0,split), source=id.slice(split+1);
  if (!["workspace","personal"].includes(scope) || !validSource(kind,source)) throw Error("Choose an entry from Skills & agents.");
  return {scope,source};
}

async function preferencesFile(home,workspace) {
  const root=await fs.realpath(workspace);
  return outsideWorkspace(path.join(home,"preferences","customizations",workspaceStorageKey(home,root)+".json"),root);
}

function isEnabled(settings,kind,id) {
  return settings[kind]?.overrides?.[id] ?? settings[kind]?.enabled ?? true;
}

export async function setCustomizationEnabled(home,{workspace,kind,id,ids,enabled,expectedEnabled}) {
  if (!["skill","agent"].includes(kind) || typeof enabled!=="boolean") throw Error("Choose whether to enable skills or agents.");
  if (ids!==undefined && (id!==undefined || !Array.isArray(ids) || !ids.length))
    throw Error("Choose matching skills or agents first.");
  // Validate the entire preview before changing any preference. New matches
  // from a later scan must not be added to this selection.
  const selected=ids ?? (id===undefined ? [] : [id]);
  for (const id of selected) {
    if (kind==="skill" && builtinNames.some(name=>builtinId(name)===id)) continue;
    const {scope,source}=entryLocation(kind,id);
    const item=await readDefinition(scope==="workspace" ? await fs.realpath(workspace) : os.homedir(),source);
    if (!item || item.problem) throw Error("Review Skills & agents. "+source+" — "+(item?.problem || "Missing definition."));
  }
  const file=await preferencesFile(home,workspace);
  await updateFile(file,{},settings=>{
    if (!selected.length) {
      settings[kind]={enabled,overrides:{}};
    } else {
      const group=settings[kind] ??= {enabled:true,overrides:{}};
      if (expectedEnabled!==undefined && selected.some(id=>(group.overrides[id] ?? group.enabled)!==expectedEnabled))
        throw Error("Availability changed elsewhere. Rescan Skills & agents before undoing.");
      for (const id of selected) {
        if (enabled===group.enabled) delete group.overrides[id];
        else group.overrides[id]=enabled;
      }
    }
  },"Skills & agents",3000);
  return {kind,id,enabled};
}

async function readDefinition(root,source) {
  const record=await readInstructionFile(path.join(root,source),MAX_FILE);
  if (!record) return;
  const item=definition(record.text,source);
  item.revision=createHash("sha256").update(record.text).digest("hex");
  // Estimate the instruction body using the request meter's serialized UTF-8 bytes.
  // Oversized definitions cannot load, so use their file size without reading the rest.
  item.tokens=Math.ceil((record.clipped ? record.size : Buffer.byteLength(JSON.stringify(item.body))-2)/4);
  if (record.clipped) item.problem="The definition is larger than 64 KiB.";
  else if (!item.body && !item.problem) item.problem="The instruction body is empty.";
  return item;
}

export async function customizationPreview({workspace,id,kind,revision}) {
  const builtin=kind==="skill" && builtinNames.find(name=>builtinId(name)===id);
  let item;
  if (builtin) item=await readAppSkill(builtin);
  else {
    const {scope,source}=entryLocation(kind,id);
    item=await readDefinition(scope==="workspace" ? await fs.realpath(workspace) : os.homedir(),source);
  }
  if (!item || item.revision!==revision) throw Error("This file changed. Rescan files first.");
  return item.body;
}

export async function customizationCatalog({workspace,personal=os.homedir(),preferencesHome,listOpenConversations,includeSummary=false,includeInstructions=false}) {
  const items=[];
  if (!workspace) return items;
  const settings=preferencesHome ? await readJson(await preferencesFile(preferencesHome,workspace),{}) : {};
  for (const key of availableAppSkills(listOpenConversations)) {
    const {id,name,source,description,tokens,revision,body}=await readAppSkill(key);
    items.push({id,kind:"skill",scope:"builtin",source,name,description,tokens,
      ...(includeInstructions && {instructions:body}),
      ...(includeSummary && {revision,summary:description || body.slice(0,350)}),
      onDemand:true,enabled:isEnabled(settings,"skill",id)});
  }
  const roots=[["workspace",await fs.realpath(workspace)],["personal",personal]];
  for (const [scope,root] of roots) {
    for (const folder of folders) {
      for (const kind of ["agent","skill"]) {
        const base=folder+"/"+kind+"s";
        const paths=[];
        for (const entry of await children(path.join(root,base))) {
          if (!safeName(entry.name)) continue;
          const source=base+"/"+entry.name;
          if (entry.isFile() && supportedFile(entry.name,kind)) paths.push(source);
          if (entry.isDirectory()) {
            if (kind==="skill") paths.push(source+"/SKILL.md");
            else for (const nested of await children(path.join(root,source))) {
              if (nested.isFile() && safeName(nested.name) && supportedFile(nested.name,kind)) paths.push(source+"/"+nested.name);
            }
          }
        }
        for (const source of paths) {
          const item=await readDefinition(root,source);
          if (item) {
            const id=scope+":"+source;
            items.push({id,kind,scope,source,name:item.name,description:item.description,tokens:item.tokens,
              ...(includeInstructions && !item.problem && {instructions:item.body}),
              ...(includeSummary && {revision:item.revision,summary:item.description || item.body.slice(0,350)}),
              enabled:!item.problem && isEnabled(settings,kind,id),disabled:Boolean(item.problem),problem:item.problem,tools:item.tools});
          }
        }
      }
    }
  }
  return items.sort((a,b)=>a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function selectedInstructions(workspace,selection,personal=os.homedir(),preferencesHome,appSkills=[]) {
  const sections=[], privateLines=[], loadedSkills=[];
  let tools;
  const agent=selection?.agent ?? "", skills=selection?.skills ?? [];
  if (typeof agent!=="string" || !Array.isArray(skills) || skills.length>16)
    throw Error("Choose one agent and up to 16 skills.");
  const settings=preferencesHome && (agent || skills.length || appSkills.length) ? await readJson(await preferencesFile(preferencesHome,workspace),{}) : {};
  for (const [kind,id] of [...(agent ? [["agent",agent]] : []),...Array.from(new Set(skills),id=>["skill",id])]) {
    const {scope,source}=entryLocation(kind,id);
    if (!isEnabled(settings,kind,id)) continue;
    const item=await readDefinition(scope==="workspace" ? workspace : personal,source);
    if (item?.problem) throw Error("Review Skills & agents. "+source+" — "+item.problem);
    if (!item)
      throw Error("Review Skills & agents. "+source+" is missing, empty, or larger than 64 KiB.");
    if (kind==="agent") tools=item.tools;
    else loadedSkills.push({id,name:item.name,tokens:item.tokens});
    sections.push("Selected "+kind+" — "+item.name+" ("+scope+" "+source+")\n"+item.body);
    if (scope==="personal") privateLines.push(...item.body.split(/\r?\n/).map(line=>line.trim()).filter(Boolean));
  }
  const prompt=sections.join("\n\n");
  if (Buffer.byteLength(prompt)>128*1024) throw Error("Choose fewer skills. Selected instructions exceed 128 KiB.");
  return {prompt,privateLines,tools,loadedSkills,appSkills:appSkills.filter(name=>isEnabled(settings,"skill",builtinId(name))),
    selection:{agent,skills:[...new Set(skills)]}};
}
