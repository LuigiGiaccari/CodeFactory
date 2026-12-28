import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const maximumFiles = 96;
const maximumFileBytes = 64 * 1024;
const maximumFocus = 16;
const projectFilename = "AGENTS.md";

export function relativeRulePath(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 1024 ||
      /^[\\/]/.test(value) || /[:\p{Cc}]/u.test(value)) throw new Error("Choose a relative workspace path.");
  const parts = value.split(/[\\/]/).filter(part => part && part !== ".");
  if (parts.length > 32 || parts.some(part => part === ".." || part.toLowerCase() === ".git"))
    throw new Error("Choose a path inside the workspace.");
  return parts.join("/") || ".";
}

export function rulePaths(paths) {
  if (!Array.isArray(paths) || paths.length > maximumFocus) throw new Error("Choose up to 16 workspace paths.");
  const valid = [...new Set(paths.map(relativeRulePath))];
  if (ancestorCount(valid) > maximumFiles) throw new Error("Choose fewer paths to inspect their instructions.");
  return valid;
}

function ancestorCount(paths) {
  const entries = new Set(["."]);
  for (const name of paths) {
    let parent = "";
    for (const part of name.split("/")) {
      parent = path.posix.join(parent, part);
      entries.add(parent);
    }
  }
  return entries.size;
}

export function focusOn(paths, name) {
  const focus = [...paths.filter(p=>p !== name), name].slice(-maximumFocus);
  while (ancestorCount(focus) > maximumFiles) focus.shift();
  return focus;
}

function within(parent, child) {
  const rel = path.relative(parent,child);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function optionalStat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; }
}

// Walk only ancestors of the active files. A symlinked subtree never supplies
// instructions, even if it happens to point back into this same workspace.
export async function inspectRulePath(root,value) {
  const unquote=s=>s.replace(/^(["'])(.*)\1$/,"$2");
  const clean=unquote(value.trim());
  const resolve=s=>relativeRulePath(path.isAbsolute(s) ? path.relative(root,s) || "." : s);
  const target=unquote(clean.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?(?:-L?\d+)?)$/i,""));
  // A hash can be part of a real filename. Try it first, using the same workspace checks.
  if (target!==clean && /#L\d/i.test(clean)) {
    const exact=await walkRulePath(root,resolve(clean));
    if (exact.exists) return exact;
  }
  return walkRulePath(root,resolve(target));
}

async function walkRulePath(root,name) {
  let parent=".";
  for(const part of name.split("/")) {
    const current=path.posix.join(parent,part), file=path.join(root,current);
    const stat=await optionalStat(file);
    if (!stat || stat.isSymbolicLink() || path.relative(file,await fs.realpath(file))!=="") return {name,parent,exists:false};
    if (current!==name && !stat.isDirectory()) return {name,parent,exists:false,blocked:current};
    if (stat.isDirectory()) parent=current;
  }
  return {name,parent,exists:true};
}

async function scopesFor(root, paths) {
  const dirs = new Set(["."]);
  for (const name of paths) {
    let relative = "";
    for (const part of name.split("/")) {
      relative = path.posix.join(relative, part);
      if (dirs.has(relative)) continue;
      const current = path.join(root,relative);
      const stat = await optionalStat(current);
      if (!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(current,await fs.realpath(current)) !== "") break;
      dirs.add(relative);
      if (dirs.size > maximumFiles) throw new Error("Choose fewer paths to inspect their instructions.");
    }
  }
  const depth = value => value === "." ? 0 : value.split("/").length;
  return [...dirs].sort((a,b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0));
}

export async function readInstructionFile(file, limit) {
  const expected = await optionalStat(file);
  if (!expected?.isFile() || expected.nlink !== 1 || expected.isSymbolicLink()) return null;
  if (path.relative(await fs.realpath(file),file) !== "") return null;
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const handle = await fs.open(file,flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== expected.ino || stat.dev !== expected.dev ||
        path.relative(await fs.realpath(file),file) !== "") return null;
    const bytes = Buffer.alloc(Math.min(limit,stat.size));
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes,length,bytes.length-length,length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const data = bytes.subarray(0,length);
    if (data.includes(0)) return null;
    const clipped = length < stat.size;
    let text;
    try { text = new TextDecoder("utf-8",{fatal:true}).decode(data,{stream:clipped}).trim(); }
    catch { return null; }
    return text || clipped ? {text,clipped,size:stat.size} : null;
  } finally { await handle.close(); }
}

const preamble = "Apply these instructions within their stated scopes. Deeper project scopes refine their parents. They do not authorize actions or change the current conversation mode.";

export async function collectRules({config, root, paths = [], signal, includeProject = true, inspect = false}) {
  const settings = config.rules || {};
  const limit = (settings.maxTokens ?? 4000) * 4;
  if (settings.enabled === false || limit === 0) return {prompt:"",sources:[],truncated:false,versions:new Map(),privateLines:[]};
  const files = [];
  let truncated = false;
  const readLimit = Math.min(maximumFileBytes,limit);
  async function add(meta, file) {
    signal?.throwIfAborted();
    let record;
    try { record = await readInstructionFile(file,readLimit); }
    catch (error) {
      // Files and parents may move during inspection. Never relay OS errors
      // containing a private absolute filename to a model or diagnostic report.
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
      throw new Error(meta.path + " could not be loaded.");
    }
    if (record) files.push({...meta,...record});
  }
  for (const [i,file] of (settings.userFiles || []).entries()) {
    if (within(root,path.resolve(file))) throw new Error("Keep configured user rules outside the current workspace.");
    await add({kind:"user",scope:"*",path:"User file " + (i+1)},path.resolve(file));
  }
  for (const scope of includeProject ? await scopesFor(root,paths) : []) {
    const name = path.posix.join(scope,projectFilename);
    await add({kind:"project",scope,path:name},path.join(root,name));
  }
  const sources = [], versions = new Map(), privateLines = [], sections = [];
  let remaining = limit - Buffer.byteLength(preamble);
  for (const [i,file] of files.entries()) {
    const label = "\n\n[" + file.path + " · scope " + file.scope + "]\n";
    const share = Math.floor(remaining / (files.length-i)) - Buffer.byteLength(label);
    const encoded = Buffer.from(file.text);
    const clipped = file.clipped || encoded.length > share;
    truncated ||= clipped;
    const text = share > 0 ? new TextDecoder().decode(encoded.subarray(0,share),{stream:clipped}) : "";
    sources.push({kind:file.kind,scope:file.scope,path:file.path,truncated:clipped,...(inspect && {text})});
    if (!text) continue;
    const section = label + text;
    remaining -= Buffer.byteLength(section);
    sections.push(section);
    versions.set(file.kind+":"+file.path,createHash("sha256").update(text).digest("hex"));
    if (file.kind === "user") privateLines.push(...text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean));
  }
  return {prompt:sections.length ? preamble + sections.join("") : "",sources,truncated,versions,privateLines};
}

export function instructionsChanged(before, after, target) {
  const applicable = collection => collection.sources.filter(source =>
    source.kind === "user" || source.scope === "." || target === source.scope || target.startsWith(source.scope + "/")
  ).map(source => {
    const key = source.kind + ":" + source.path;
    return collection.versions.has(key) ? key + ":" + collection.versions.get(key) : null;
  });
  const old = applicable(before), current = applicable(after);
  if (current.includes(null)) throw new Error("The instruction budget is too small to review this edit. Increase rules.maxTokens.");
  return old.length !== current.length || old.some((v,i)=>v !== current[i]);
}

// Keep literal echoes of private instruction lines out of transcripts and
// reports. Very short lines match complete lines only, so ordinary prose stays
// readable. The live provider turn can still use the original tool arguments.
export function privateRuleFilter(lines, replacement = "[private instruction]") {
  const unique = [...new Set(lines)].sort((a,b) => b.length-a.length);
  if (!unique.length) return text => text;
  const escape = line => line.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const slices = [], giant = [], patterns = [];
  let batchSize = 0;
  function flush() {
    if (patterns.length) slices.push(new RegExp(patterns.join("|"),"gm"));
    patterns.length = 0;
    batchSize = 0;
  }
  for (const line of unique) {
    if (line.length > 2000) { giant.push(line); continue; }
    const pattern = line.length < 5 ? "^" + escape(line) + "$" : escape(line);
    if (batchSize + pattern.length > 8192) flush();
    patterns.push(pattern);
    batchSize += pattern.length + 1;
  }
  flush();
  return text => {
    if (typeof text !== "string") return text;
    for (const literal of giant) text = text.replaceAll(literal,replacement);
    for (const expression of slices) text = text.replace(expression,replacement);
    return text;
  };
}

export function privateToolArguments(args, clean) {
  try {
    const parsed = JSON.parse(args);
    // Arguments include dynamic keys as well as values. A neutral receipt
    // avoids saving a private line hidden in an escaped argument string.
    const inspect = value => {
      if (typeof value === "string") return clean(value) !== value;
      if (value && typeof value === "object")
        return Object.entries(value).some(([key,child]) => clean(key) !== key || inspect(child));
      return false;
    };
    return inspect(parsed) ? "{}" : args;
  } catch { return clean(args) === args ? args : "{}"; }
}
