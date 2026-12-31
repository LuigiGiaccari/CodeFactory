import fs from "node:fs/promises";
import path from "node:path";
import { workspaceStorageKey } from "./workspace-storage.js";
import { workspaceCall, workspaceTools } from "./workspace.js";
import { findExecutable } from "./program.js";
import { runCommand } from "./command.js";
import { outsideWorkspace } from "./private-directory.js";
import { relativeRulePath } from "./rules.js";
import { projectRootPaths } from "./workspace-storage.js";
import { sessionPermissions } from "./act-permissions.js";
import { lastProviderReportId } from "./fallback-diagnostics.js";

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

export function workspaceToolTarget(call, mode) {
  const edit = call.name === "write_file" || call.name === "replace_text";
  if ((!edit && call.name !== "read_file") || (edit && mode === "ask")) return null;
  let name;
  try { name = JSON.parse(call.arguments).path; } catch { return null; }
  if (typeof name !== "string") return null;
  if (mode === "plan" && (name.toLowerCase() === "plan.md" || (edit && !markdown.test(name)))) return null;
  if (name.startsWith("plan/") && (!edit || mode === "plan")) return null;
  return {path:relativeRulePath(name),edit};
}

function planDirectory(home, root, session) {
  const key = workspaceStorageKey(home,root);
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

export function resumableFailureIndex(session) {
  const last = session.restartTurns?.at(-1);
  if (session.outcome !== "failed" || last?.metrics?.outcome !== "failed" || !Number.isSafeInteger(last.start) || last.start < 0) return;
  if (session.failure?.receivedRefusal || last.lastFailedCompletion?.receivedRefusal ||
      [last.lastFailedCompletion?.finishReason,last.providerFinishReasons?.at(-1)].some(reason => reason === "refusal" || reason === "content_filter")) return;
  return last.start;
}

export function stateOf(home, root, session) {
  const planPath = privateName(session.planFile) ? path.join(planDirectory(home, root, session), session.planFile) : null;
  const last = session.restartTurns?.at(-1);
  const resumeIndex = resumableFailureIndex(session);
  const providerReportId = lastProviderReportId(session);
  return { mode: validMode(session.mode ?? "act"), planPath,
    ...(providerReportId && {lastProviderReportId:providerReportId}),
    ...(session.forkedFrom && {forkedFrom:session.forkedFrom}),
    ...(session.projectRoots?.length && {projectRoots:projectRootPaths(home,session.projectRoots)}),
    compactionCount: session.compaction?.count ?? 0, compaction: session.compaction ?? null,
    ...(last?.metrics && {lastTurn:last.metrics}),
    ...(resumeIndex !== undefined && {resumableFailureIndex:resumeIndex}),
    ...(last?.metrics?.outcome === "failed" && Number.isSafeInteger(last.start) && {lastFailedTurnIndex:last.start}) };
}

export async function planCompanions(home, root, session) {
  const dir = await safeDirectory(home, root, session);
  return (await fs.readdir(dir,{withFileTypes:true}))
    .filter(entry=>entry.isFile() && privateName(entry.name) && entry.name.toLowerCase()!=="plan.md")
    .map(entry=>entry.name);
}

export async function planContents(home, root, session, companion) {
  if (companion!==undefined && (!privateName(companion) || companion.toLowerCase()==="plan.md"))
    throw new Error("Choose a Markdown companion in this plan folder.");
  if (!privateName(session.planFile)) throw new Error("Save a private Markdown plan before executing it.");
  const dir = await safeDirectory(home, root, session);
  const read = {name:"read_file", arguments:JSON.stringify({path:companion ?? session.planFile})};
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
  const edits = new Set(["write_file","replace_text"]);
  return workspaceTools.filter(tool => mode === "plan" || !edits.has(tool.function.name)).map(tool => {
    const name = tool.function.name;
    if (!edits.has(name) && name !== "run_command") return tool;
    const description = edits.has(name) ? tool.function.description + " In Plan mode, only Markdown can be edited. PLAN.md and plan/<filename>.md are private to the conversation." :
      "Request a read-only Git inspection: git status --short, git ls-files, or git rev-parse HEAD.";
    return {...tool, function:{...tool.function,description}};
  });
}

async function inspectCommand(args, root, approveCommand, signal, onCommand) {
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
  return runCommand({command:git,args:[...options,...tail]}, root, approveCommand, signal, undefined, onCommand);
}

export async function modeCall(call, {home, root, session, approveEdit, approveCommand, signal, checkpoint, onCommand, observeCommand}) {
  const mode = session.mode;
  if (call.name === "run_command") {
    const args=JSON.parse(call.arguments);
    return mode === "act" ? runCommand(args,root,approveCommand,signal,undefined,onCommand,observeCommand)
      : inspectCommand(args,root,approveCommand,signal,onCommand);
  }
  if (call.name === "write_file" || call.name === "replace_text") {
    if (mode === "ask") throw new Error("Ask mode is read-only.");
    if (mode === "plan") {
      const {path:name} = JSON.parse(call.arguments);
      if (typeof name !== "string" || !markdown.test(name)) throw new Error("Plan mode can write only Markdown.");
      const file = name.toLowerCase() === "plan.md" ? "PLAN.md" : name.startsWith("plan/") ? name.slice(5) : null;
      if (file !== null) {
        if (!privateName(file)) throw new Error("Use a Markdown filename for a private plan.");
        const dir = await safeDirectory(home, root, session, call.name === "write_file");
        const approval = (change,compare) => approveEdit?.({...change, path:path.join(dir,file)},compare);
        const args = {...JSON.parse(call.arguments),path:file};
        const result = await workspaceCall({...call,arguments:JSON.stringify(args)}, dir, approval, signal);
        if (result === "Wrote " + file && file === "PLAN.md") session.planFile = file;
        return result;
      }
    }
  }
  if (call.name === "read_file") {
    const {path:ref,revision} = JSON.parse(call.arguments);
    const name = revision !== undefined ? null : typeof ref === "string" && ref.startsWith("plan/") ? ref.slice(5) :
      mode === "plan" && ref?.toLowerCase?.() === "plan.md" ? "PLAN.md" : null;
    if (name !== null) {
      if (!privateName(name)) throw new Error("Use a private plan filename.");
      const dir = await safeDirectory(home, root, session);
      return workspaceCall({...call,arguments:JSON.stringify({...JSON.parse(call.arguments),path:name})},dir,undefined,signal);
    }
  }
  return workspaceCall(call, root, approveEdit, signal, approveCommand, checkpoint,sessionPermissions(session).read);
}
