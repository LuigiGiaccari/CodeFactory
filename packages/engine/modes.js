import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { workspaceCall, workspaceTools } from "./workspace.js";
import { findExecutable } from "./program.js";
import { runCommand } from "./command.js";
import { outsideWorkspace } from "./private-directory.js";

export function validMode(mode) {
  if (!["ask", "plan", "act"].includes(mode)) throw new Error("Choose Ask, Plan or Act.");
  return mode;
}

export function modeInstruction(mode) {
  if (mode === "ask") return "Answer the question using read-only inspection. Describe possible changes in your reply.";
  if (mode === "plan") return "Explore the project and prepare an actionable Markdown plan. Use write_file with PLAN.md for the private plan and plan/<filename>.md for private companion notes. Other Markdown paths refer to the project. The user can review and edit the plan before explicitly executing it. Ask a question if more information is needed.";
  return "";
}

const markdown = /\.(md|markdown)$/i;
const privateName = name => typeof name === "string" && !/[\\/:\x00-\x1f]/.test(name) && !name.startsWith(".") && markdown.test(name);

function planDirectory(home, root, session) {
  const canonical = process.platform === "win32" ? root.toLowerCase() : root;
  const key = createHash("sha256").update(canonical).digest("hex");
  return path.join(home, "plans", key, session.sessionId);
}

async function safeDirectory(home, root, session, create = false) {
  const base = await fs.realpath(home);
  const dir = planDirectory(base, root, session);
  await outsideWorkspace(dir, root);
  let current = base;
  for (const part of path.relative(base, dir).split(path.sep)) {
    current = path.join(current, part);
    if (create) try { await fs.mkdir(current, {mode:0o700}); } catch (e) { if (e.code !== "EEXIST") throw e; }
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid private plan directory.");
  }
  return dir;
}

export function stateOf(home, root, session) {
  const planPath = privateName(session.planFile) ? path.join(planDirectory(home, root, session), session.planFile) : null;
  return { mode: validMode(session.mode ?? "act"), planPath,
    compactionCount: session.compaction?.count ?? 0, compaction: session.compaction ?? null };
}

export async function planContents(home, root, session) {
  if (!privateName(session.planFile)) throw new Error("Save a private Markdown plan before executing it.");
  const dir = await safeDirectory(home, root, session);
  const read = {name:"read_file", arguments:JSON.stringify({path:session.planFile})};
  return workspaceCall(read, dir);
}

export async function revisePlan(home, root, session, text, previousText) {
  if (!privateName(session.planFile) || typeof text !== "string" || !text.trim() || typeof previousText !== "string")
    throw new Error("Open a saved plan and supply the reviewed text.");
  const dir = await safeDirectory(home, root, session);
  const edit = {name:"write_file", arguments:JSON.stringify({path:session.planFile,content:text})};
  await workspaceCall(edit, dir, async () => {
    if (await planContents(home, root, session) !== previousText)
      throw new Error("The plan changed since it was opened. Reopen it before saving.");
    return true;
  });
  return text;
}

export function toolsForMode(mode) {
  if (mode === "act") return workspaceTools;
  return workspaceTools.filter(tool => mode === "plan" || tool.function.name !== "write_file").map(tool => {
    const name = tool.function.name;
    if (name !== "write_file" && name !== "run_command") return tool;
    const description = name === "write_file" ? "Propose Markdown edits. PLAN.md and plan/<filename>.md are private to the conversation. Other paths edit project Markdown." :
      "Request a read-only Git inspection: git status --short, git ls-files, or git rev-parse HEAD.";
    return {...tool, function:{...tool.function,description}};
  });
}

async function inspectCommand(args, root, approveCommand, signal) {
  // Use only fixed, non-extensible Git operations, and suppress repository
  // hooks and optional index writes. The approval displays the actual argv.
  const forms = [["status","--short"],["ls-files"],["rev-parse","HEAD"]];
  if (args.command !== "git" || !Array.isArray(args.args) || !forms.some(form =>
    form.length === args.args.length && form.every((value,i) => value === args.args[i])))
    throw new Error("This mode accepts only read-only Git inspections.");
  const git = await findExecutable("git", root, {outsideWorkspace:true});
  const options = ["--no-pager","--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false"];
  if (args.args[0] === "status") options.push("-c","status.submoduleSummary=false");
  const tail = args.args[0] === "status" ? [...args.args,"--ignore-submodules=all"] : args.args;
  return runCommand({command:git,args:[...options,...tail]}, root, approveCommand, signal);
}

export async function modeCall(call, {home, root, session, approveEdit, approveCommand, signal}) {
  const mode = session.mode;
  if (mode !== "act" && call.name === "run_command")
    return inspectCommand(JSON.parse(call.arguments), root, approveCommand, signal);
  if (call.name === "write_file") {
    if (mode === "ask") throw new Error("Ask mode is read-only.");
    if (mode === "plan") {
      const {path:name} = JSON.parse(call.arguments);
      if (typeof name !== "string" || !markdown.test(name)) throw new Error("Plan mode can write only Markdown.");
      const file = name.toLowerCase() === "plan.md" ? "PLAN.md" : name.startsWith("plan/") ? name.slice(5) : null;
      if (file !== null) {
        if (!privateName(file)) throw new Error("Use a Markdown filename for a private plan.");
        const dir = await safeDirectory(home, root, session, true);
        const approval = change => approveEdit?.({...change, path:path.join(dir,file)});
        const args = {...JSON.parse(call.arguments),path:file};
        const result = await workspaceCall({...call,arguments:JSON.stringify(args)}, dir, approval, signal);
        if (result === "Wrote " + file && file === "PLAN.md") session.planFile = file;
        return result;
      }
    }
  }
  if (call.name === "read_file") {
    const {path:ref} = JSON.parse(call.arguments);
    const name = typeof ref === "string" && ref.startsWith("plan/") ? ref.slice(5) :
      mode === "plan" && ref?.toLowerCase?.() === "plan.md" ? "PLAN.md" : null;
    if (name !== null) {
      if (!privateName(name)) throw new Error("Use a private plan filename.");
      const dir = await safeDirectory(home, root, session);
      return workspaceCall({...call,arguments:JSON.stringify({path:name})},dir);
    }
  }
  return workspaceCall(call, root, approveEdit, signal, approveCommand);
}
