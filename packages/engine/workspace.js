import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { commandTool, runCommand } from "./command.js";
import { searchTool, searchWorkspace } from "./search.js";
import { inspectRevision } from "./revision.js";
import { readText, replacementFileLimit, textLimit, unchanged, validText } from "./text-file.js";
import { prepareReplacement } from "./replacement.js";
import { replacementDiff } from "./review-diff.js";
import { guardWindowsStagingLink, openWriterLock } from "./private-json.js";

export const workspaceTools = [
  atRevision(searchTool),
  commandTool,
  atRevision({ type: "function", function: { name: "read_file", description: "Read UTF-8 text up to 512 KiB. For larger files, select an inclusive 1-based range of up to 256 lines within the first 64 MiB. With only startLine, returns up to 256 lines from there.", parameters: {
    type: "object", properties: { path: { type: "string" }, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } }, required: ["path"], additionalProperties: false,
  } } }),
  { type: "function", function: { name: "replace_text", description: "Propose replacing one exact, unique text span in an existing UTF-8 file up to 8 MiB. Include surrounding text if ambiguous. Line breaks match across LF and CRLF, and the file keeps its newline style.", parameters: {
    type: "object", properties: { path: { type: "string" }, oldText: { type: "string", minLength: 1 }, newText: { type: "string" } },
    required: ["path","oldText","newText"], additionalProperties: false,
  } } },
  { type: "function", function: { name: "write_file", description: "Propose creating or replacing a UTF-8 file in the workspace. An approved new file can include new parent directories.", parameters: {
    type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false,
  } } },
];

function atRevision(tool) {
  const {parameters,...definition} = tool.function;
  return {...tool,function:{...definition,parameters:{...parameters,properties:{...parameters.properties,
    revision:{type:"string",description:"Read from a locally available Git branch, tag or commit, e.g. origin/stage. Omit for the working tree. Results identify the resolved commit."},
  }}}};
}

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

export class NonRegularWorkspacePath extends Error {}

async function checkDirectory(directory) {
  const resolved = await fs.realpath(directory);
  if (path.relative(resolved,directory) !== "") throw new NonRegularWorkspacePath("Select a regular workspace directory without symbolic links.");
  return resolved;
}

async function missingParentDirectories(root, directory) {
  const missing = [];
  let current = directory;
  while (path.relative(root,current) !== "") {
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new NonRegularWorkspacePath("Select a regular workspace directory without symbolic links.");
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    missing.push(current);
    current = path.dirname(current);
  }
  await checkDirectory(current);
  return missing.reverse();
}

export async function targetFile(root, ref, {literalGitPath=false,allowMissingParents=false}={}) {
  const posixName = literalGitPath && path.sep === "/";
  if (typeof ref !== "string" || (!posixName && !ref.trim()) || !ref || path.isAbsolute(ref) || ref.includes("\0") ||
      (!posixName && (ref.includes(":") || (path.sep === "/" && ref.includes("\\")))))
    throw new Error("Use a relative workspace file path.");
  const parts = posixName ? ref.split("/") : ref.split(/[\\/]/);
  if (parts.some(part => part === ".." || part.toLowerCase() === ".git")) throw new Error("File path is outside the editable workspace.");
  const target = path.resolve(root, ref);
  const parent = path.dirname(target);
  if (!isWithin(root, parent) || !isWithin(root, target) || target === root ||
      path.relative(root,parent).split(path.sep).some(part => part.toLowerCase() === ".git"))
    throw new Error("File path is outside the workspace.");
  let resolvedParent;
  try { resolvedParent = await checkDirectory(parent); }
  catch (error) {
    if (!allowMissingParents || error.code !== "ENOENT") throw error;
    const missingParents = await missingParentDirectories(root,parent);
    if (missingParents.length) return {file:target,missingParents};
    resolvedParent = await checkDirectory(parent);
  }
  const file = path.join(resolvedParent,path.basename(target));
  let stat;
  try { stat = await fs.lstat(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new NonRegularWorkspacePath("Select a regular workspace file.");
  return { file, stat };
}

export async function lockEdit(file) {
  const key = process.platform === "win32" ? file.toLowerCase() : file;
  const lock = path.join(path.dirname(file),".codefactory-edit-" + createHash("sha256").update(key).digest("hex") + ".lock");
  try { return await openWriterLock(lock,{unlinkOnWindows:true}); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("Another edit holds this file's lock. Read the file again before retrying.");
    throw error;
  }
}

export async function workspaceCall(call, root, approveEdit, signal, approveCommand, checkpoint,showMatchText=true) {
  const args = JSON.parse(call.arguments);
  if (args.revision !== undefined && ["read_file","search_workspace"].includes(call.name))
    return inspectRevision(call.name,args,root,signal);
  if (call.name === "search_workspace") return searchWorkspace(args, root, signal);
  if (call.name === "run_command") return runCommand(args, root, approveCommand, signal);
  if (!["read_file","write_file","replace_text"].includes(call.name)) throw new Error("Unknown workspace tool.");
  signal?.throwIfAborted();
  const { file, stat, missingParents = [] } = await targetFile(root, args.path,{allowMissingParents:call.name === "write_file"});
  if (call.name === "read_file") return readText(file,stat,args,signal);
  let original, replacement;
  if (call.name === "replace_text") {
    original = await readText(file,stat,{},signal,replacementFileLimit);
    replacement = prepareReplacement(original,args,showMatchText);
  }
  const content = replacement?.content ?? args.content;
  if (!replacement && (!validText(content) || Buffer.byteLength(content) > textLimit)) throw new Error("Supply valid UTF-8 text within the 512 KiB edit limit.");
  const proposal = {path:args.path,content,exists:Boolean(stat)};
  if (replacement) Object.assign(proposal,{kind:"replace",diff:replacement.diff,anchor:replacement.anchor});
  // Only hosts that display the comparison request it. Read from the same
  // file version checked at commit time, never from a second UI path lookup.
  const compare = !replacement && stat && (async () => {
    if (stat.size > replacementFileLimit) return {notice:"Line comparison is unavailable for originals over 8 MiB."};
    if (stat.nlink !== 1) return {notice:"Line comparison is unavailable for a file with multiple links."};
    try { original = await readText(file,stat,{},signal,replacementFileLimit); }
    catch (error) {
      if (/UTF-8/.test(error.message)) return {notice:"The original is not a UTF-8 text file."};
      if (["EACCES","EPERM"].includes(error.code)) return {notice:"The original file could not be read."};
      throw error;
    }
    return replacementDiff(original,content);
  });
  const decision = await approveEdit?.(proposal,compare || undefined);
  signal?.throwIfAborted();
  if (decision !== true) {
    const note = typeof decision?.revision === "string" ? decision.revision.trim() : "";
    const comments = typeof decision?.changeNotes === "string" ? decision.changeNotes.trim() : "";
    if ((note || comments) && note.length <= 1000 && comments.length <= 8192)
      return "The user requested changes to " + JSON.stringify(args.path) + ". The file was not modified. " +
        "Prepare a revised proposal for review." + (note ? " User feedback: " + JSON.stringify(note) : "") +
        (comments ? "\nComments on " + JSON.stringify(args.path) + ":\n" + comments : "");
    return "The user did not approve this edit.";
  }
  const checkTarget = async () => {
    const check = await targetFile(root,args.path);
    if (path.relative(check.file,file) !== "" || !unchanged(stat,check.stat)) throw new Error("The file changed during approval. Request a new edit.");
  };
  // Create only the directories absent at review, one component at a time.
  // A concurrent edit can create the same directory while approval is pending.
  for (const dir of missingParents) {
    signal?.throwIfAborted();
    await checkDirectory(path.dirname(dir));
    try { await fs.mkdir(dir); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  await checkTarget();
  // Coordinate final writes across hosts. Approvals never hold a lock while a
  // user is reviewing; the second writer checks its reviewed version again.
  const unlock = await lockEdit(file);
  const tmp = path.join(path.dirname(file), ".codefactory-" + randomUUID());
  // Creating a file publishes a second hard link. On Windows, closing this
  // handle removes only the staging name even when an indexer scans the edit.
  // A replacement renames the staged file itself and must keep it after close.
  const deleteOnClose = !stat && process.platform === "win32";
  let removeStaging, created = false;
  try {
    const writer = await fs.open(tmp,"wx",stat?.mode ?? 0o600);
    created = true;
    try {
      if (deleteOnClose) removeStaging = await guardWindowsStagingLink(tmp);
      await writer.writeFile(content);
    } finally { await writer.close(); }
    await checkTarget();
    if (original !== undefined) {
      if (await readText(file,stat,{},signal,replacementFileLimit) !== original) throw new Error("The file changed during approval. Request a new edit.");
      await checkTarget();
    }
    const finish = await checkpoint?.({file,stat,content,mode:(await fs.stat(tmp)).mode});
    await checkTarget();
    signal?.throwIfAborted();
    if (stat) await fs.rename(tmp, file);
    else await fs.link(tmp, file);
    await finish?.();
  } finally {
    try {
      if (removeStaging) await removeStaging();
      else if (created) await fs.rm(tmp,{force:true});
    }
    finally { await unlock(); }
  }
  return replacement ? "Replaced text in " + args.path + " at line " + replacement.line + "." : "Wrote " + args.path;
}
