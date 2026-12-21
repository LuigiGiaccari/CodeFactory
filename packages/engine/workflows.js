import fs from "node:fs/promises";
import path from "node:path";
import { targetFile } from "./workspace.js";
import { readText } from "./text-file.js";

const namePattern = /^[a-z][a-z0-9-]{0,63}$/;
const reserved = new Set(["act","ask","compact","cost","execute","exit","model","plan","remember","report","workflows"]);
const folder = ".codefactory/workflows";

export async function listWorkflows({workspace}) {
  const root = await fs.realpath(workspace || process.cwd());
  const directory = path.join(root,folder);
  try {
    if (path.relative(await fs.realpath(directory),directory)) throw Error("Choose a workflow directory without symbolic links.");
    const entries = await fs.readdir(directory,{withFileTypes:true});
    return entries.filter(entry=>entry.isFile() && entry.name.endsWith(".md"))
      .map(entry=>entry.name.slice(0,-3)).filter(name=>namePattern.test(name) && !reserved.has(name)).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export async function expandWorkflow({workspace,prompt}) {
  if (typeof prompt !== "string" || prompt.length>200000) throw Error("Choose a workflow draft within 200,000 characters.");
  const match = /^\/([a-z][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!match || reserved.has(match[1])) return null;
  const root = await fs.realpath(workspace || process.cwd());
  const source = folder+"/"+match[1]+".md";
  let target;
  try { target = await targetFile(root,source); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!target.stat) return null;
  if (target.stat.nlink!==1 || target.stat.size>65536) throw Error("Choose a regular workflow file up to 64 KiB.");
  const template = (await readText(target.file,target.stat,{},undefined,65536)).trim();
  if (!template) throw Error("The selected workflow is empty.");
  const args = match[2] || "";
  const parts = template.split("$ARGUMENTS");
  const length = parts.reduce((total,part)=>total+part.length,0)+(parts.length-1)*args.length;
  if (length>200000) throw Error("Shorten the workflow or its arguments.");
  const draft = parts.length>1 ? parts.join(args) : [template,args].filter(Boolean).join("\n\n");
  if (!draft.trim() || draft.length>200000) throw Error("The expanded workflow must contain 1 to 200,000 characters.");
  return {source,draft};
}
