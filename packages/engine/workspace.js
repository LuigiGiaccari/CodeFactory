import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { commandTool, runCommand } from "./command.js";
import { searchTool, searchWorkspace } from "./search.js";

const limit = 512 * 1024;
export const workspaceTools = [
  searchTool,
  commandTool,
  { type: "function", function: { name: "read_file", description: "Read a UTF-8 text file in the user's workspace.", parameters: {
    type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false,
  } } },
  { type: "function", function: { name: "write_file", description: "Propose creating or replacing a UTF-8 file in the workspace. Requires user approval.", parameters: {
    type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false,
  } } },
];

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function targetFile(root, ref) {
  if (typeof ref !== "string" || !ref.trim() || path.isAbsolute(ref) || /[:\0]/.test(ref)) throw new Error("Use a relative workspace file path.");
  const parts = ref.split(/[\\/]/);
  if (parts.some(part => part === ".." || part.toLowerCase() === ".git")) throw new Error("File path is outside the editable workspace.");
  const target = path.resolve(root, ref);
  const parent = await fs.realpath(path.dirname(target));
  if (!isWithin(root, parent) || !isWithin(root, target) || target === root) throw new Error("File path is outside the workspace.");
  const file = path.join(parent, path.basename(target));
  let stat;
  try { stat = await fs.lstat(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error("Select a regular workspace file.");
  return { file, stat };
}

export async function workspaceCall(call, root, approveEdit, signal, approveCommand) {
  const args = JSON.parse(call.arguments);
  if (call.name === "search_workspace") return searchWorkspace(args, root, signal);
  if (call.name === "run_command") return runCommand(args, root, approveCommand, signal);
  if (call.name !== "read_file" && call.name !== "write_file") throw new Error("Unknown workspace tool.");
  const { file, stat } = await targetFile(root, args.path);
  if (call.name === "read_file") {
    if (!stat || stat.size > limit) throw new Error("File is missing or exceeds the text limit.");
    return await fs.readFile(file, "utf8");
  }
  if (typeof args.content !== "string" || Buffer.byteLength(args.content) > limit) throw new Error("Edit exceeds the text limit.");
  if (!approveEdit || !(await approveEdit({ path: args.path, content: args.content, exists: Boolean(stat) }))) return "The user did not approve this edit.";
  signal?.throwIfAborted();
  const check = await targetFile(root, args.path);
  if (check.file !== file || stat?.mtimeMs !== check.stat?.mtimeMs || stat?.ino !== check.stat?.ino) throw new Error("The file changed during approval. Request a new edit.");
  const tmp = path.join(path.dirname(file), ".codefactory-" + randomUUID());
  try {
    await fs.writeFile(tmp, args.content, { flag: "wx", mode: stat?.mode ?? 0o600 });
    if (stat) await fs.rename(tmp, file);
    else await fs.link(tmp, file);
  } finally { await fs.rm(tmp, { force: true }); }
  return "Wrote " + args.path;
}
