#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { addAbortSignal } from "node:stream";
import { parseArgs } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { createEngine } from "../../packages/engine/index.js";
import { appMemoryGuide } from "../../packages/engine/app-memory.js";
import { manage, management } from "./conversations.js";
import { manageRestart } from "./restart.js";
import { jobCommand } from "./jobs.js";
import { suggest, history } from "./suggestions.js";
import { updateCLI } from "./update.js";
import { listOrStarModels } from "./models.js";
import { cliCustomizations, resourceCommand } from "./customizations.js";
import { readOutputSchema } from "./output-schema.js";
import { costCommand } from "./cost.js";
import { trackArtifacts } from "./artifacts.js";
import { permissionCommand, reviewAccess, terminalValue } from "./permissions.js";

const {version} = JSON.parse(await fs.readFile(new URL("../../package.json", import.meta.url), "utf8"));
const help = `CodeFactory CLI ${version}
  codefactory update [--install] [--json]
  codefactory models [--tier free|paid|unknown] [--favorites] [--json]
  codefactory models --star <id> | --unstar <id>
  codefactory profiles [--json]
  codefactory route [--profile <lane> | --model <id>] [--mode ask|plan|act] [--prompt <text>] [--stdin] [--json]
  codefactory run [--prompt <text>] [--stdin] [--workspace <dir>] [--session <id>] [--json | --stream]
  codefactory run --prompt <text> --artifacts-dir <workspace-directory> [--stream]
  codefactory run --prompt <text> --output-schema <schema.json>
  codefactory run|chat|execute-plan [--review-model <concrete-model-id>]
  codefactory run|chat|execute-plan [--agent <id>] [--skill <id> ...] | --clear-customizations
  codefactory run --session <id> --side-question --prompt <text>
  codefactory chat [--workspace <dir>] [--session <id>]
  codefactory run|chat [--profile <lane> | --model <id>] [--mode ask|plan|act] [--worktree <id>]
  codefactory run|chat [--select <relative-file>:<first>-<last>] [--image <file>]
  codefactory mode --session <id> --mode ask|plan|act
  codefactory permissions [--workspace <dir>] [--session <id>] [--auto-approve read,edit,commands,mcp,web|all|none] [--json]
  codefactory state|plan|compact|execute-plan --session <id>
  codefactory compact --session <id> --through-turn <number>
  codefactory workflows [--workspace <dir>] [--prompt "/name arguments"] [--json]
  codefactory skills|agents list [--workspace <dir>] [--json]
  codefactory skills|agents on|off (--id <id> | --all) [--workspace <dir>] [--json]
  codefactory rules [--workspace <dir>] [--path <relative-file-or-directory>] [--json]
  codefactory memory app
  codefactory memory list|view|add|edit|remove|on|off|settings [--scope user|project|workspace] [--text <note>] [--id <id>] [--apply relevant|always]
  codefactory memory lessons|learn-on|learn-off [--workspace <dir>]
  codefactory memory suggestions|collect-on|collect-off [--workspace <dir>]
  codefactory memory approve --id <suggested-note-id> [--workspace <dir>]
  codefactory memory correct (--id <id> | --target <check> --symptom <error>) --remedy <confirmed fix>
  codefactory memory forget --id <lesson-id> [--workspace <dir>]
  codefactory worktree create|list|inspect|apply|remove|preview|publish [--id <id>] [--base <ref>] [--title <title>] [--confirm <id>]
  codefactory job actions|action [--title <action>] [--worktree <id>] [--command-approvals <file>]
  codefactory review (--uncommitted | --base <ref> | --commit <ref>) [--model <id>] [--session <id>] [--json]
  codefactory import --file <transcript> [--list] [--task <id>] [--speaker <heading>]
  codefactory sessions [--workspace <dir>] [--json]
  codefactory history --session <id> [--before <index>] [--limit <count>]
  codefactory history --source <conversation-link> [--workspace <dir>]
  codefactory restart list|preview|fork --session <id> [--turn <number>] [--restore --revision <review-token>]
  codefactory job start|list|status|output|cancel --session <id> [--id <job>] [--command <program> --arg <value>]
  codefactory message send --session <sender> --to <recipient> --text <message>
  codefactory message inbox --session <recipient> [--before <message-id>]
  codefactory suggest --prompt <draft> [--session <id>] [--model <id>]
  codefactory cost --session <id> [--workspace <dir>] [--budget "USD 1.50" | --budget off] [--json]
  codefactory report --session <id> --description <text> [--include-transcript] [--github [--attachment-files]]
  codefactory report --session <id> --last-failure [--json]
  codefactory issue-preview --report <id> [--attachment-files] [--json]
  codefactory issue-create --report <id> --confirm <preview-id>
  codefactory ado list|test <name>|remove <name>
  codefactory ado save <name> --collection <HTTPS URL> --auth pat|windows [--pat-env <name>] [--project <name>] [--repository <name>] [--api-version <version>]
  codefactory --version

Select an external configuration with --config <file> or CODEFACTORY_PROFILE.
Begin a prompt with /model <id> <task> to select a concrete model for that turn.
Quote a model name that contains spaces.
For route --stdin, provide a JSON object or array of routing inputs.
For run --stdin, provide the prompt on standard input or add --prompt to give
an instruction for the piped material. Act permissions control
approval prompts. In batch runs, actions requiring a prompt are declined.
Use --command-approvals <file> to allow only exact one-use commands, or
--approve-edits to permit file edits for one invocation.
--no-tools disables all workspace tools. Sessions use CODEFACTORY_HOME or your user data directory.`;
const argumentSpec = {
  allowPositionals: true, options: {
    source: { type: "string" },
    collection:{type:"string"},auth:{type:"string"},project:{type:"string"},repository:{type:"string"},
    "pat-env":{type:"string"},"api-version":{type:"string"},
    "artifacts-dir": { type: "string" },
    budget: { type: "string" },
    help: { type: "boolean", short: "h" }, version: { type: "boolean" }, install: { type: "boolean" },
    config: { type: "string" }, profile: { type: "string" }, model: { type: "string" },
    "output-schema": {type:"string"}, "review-model": {type:"string"},
    uncommitted:{type:"boolean"},commit:{type:"string"},
    tier: { type: "string" }, favorites: { type: "boolean" }, star: { type: "string" }, unstar: { type: "string" },
    prompt: { type: "string" }, workspace: { type: "string" }, session: { type: "string" },
    json: { type: "boolean" }, stream: { type: "boolean" }, stdin: { type: "boolean" }, "approve-edits": { type: "boolean" }, "side-question":{type:"boolean"},
    "no-tools": { type: "boolean" }, "command-approvals": { type: "string" },
    "auto-approve": {type:"string", multiple:true},
    description: {type:"string"}, "include-transcript":{type:"boolean"}, github:{type:"boolean"}, "last-failure":{type:"boolean"},
    report:{type:"string"}, confirm:{type:"string"}, "attachment-files":{type:"boolean"},
    mode:{type:"string"},scope:{type:"string"},apply:{type:"string"},text:{type:"string"},id:{type:"string"},title:{type:"string"},
    target:{type:"string"},symptom:{type:"string"},remedy:{type:"string"},
    path:{type:"string",multiple:true},
    all:{type:"boolean"},agent:{type:"string"},skill:{type:"string",multiple:true},"clear-customizations":{type:"boolean"},
    select:{type:"string",multiple:true},image:{type:"string",multiple:true},
    turn:{type:"string"},"through-turn":{type:"string"},restore:{type:"boolean"},command:{type:"string"},arg:{type:"string",multiple:true},
    to:{type:"string"},before:{type:"string"},limit:{type:"string"},
    body:{type:"string"},file:{type:"string"},task:{type:"string"},speaker:{type:"string"},list:{type:"boolean"},
    worktree:{type:"string"},base:{type:"string"},revision:{type:"string"},discard:{type:"boolean"},"delete-branch":{type:"boolean"},
  },
};
const controller = new AbortController();
const cancel = () => controller.abort(new Error("Cancelled."));
process.once("SIGINT", cancel);
const questionOptions = { signal: controller.signal };
const output = value => process.stdout.write(JSON.stringify(value) + "\n");
let streaming = false;
let artifactOutput = false;

function parseJsonInput(text) {
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

async function stdinText() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of addAbortSignal(controller.signal, process.stdin)) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) throw new Error("Standard input exceeds 8 MiB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function batchCommandApprovals(filename, workspace) {
  const file = await fs.realpath(filename);
  const root = await fs.realpath(workspace || process.cwd());
  const relative = path.relative(root, file);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    throw new Error("Keep the command approval file outside the workspace.");
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 65536) throw new Error("Choose an approval file of 64 KiB or less.");
  let entries;
  try { entries = parseJsonInput(await fs.readFile(file, "utf8")); } catch { throw new Error("Invalid command approval file."); }
  if (!Array.isArray(entries) || !entries.every(item => item && Object.keys(item).every(k => k === "command" || k === "args") && typeof item.command === "string" &&
      Array.isArray(item.args) && item.args.every(arg => typeof arg === "string"))) throw new Error("Invalid command approval entries.");
  return entries;
}

async function main() {
  let args;
  try { args = parseArgs(argumentSpec); }
  catch (error) {
    const partial = parseArgs({...argumentSpec, strict:false});
    if (partial.positionals[0] === "run") {
      // An option missing its value can swallow the following output flag in
      // the permissive parse. Read flag names separately for the failure record.
      const {values:flags} = parseArgs({strict:false,allowPositionals:true});
      streaming = flags.stream === true;
      artifactOutput = "artifacts-dir" in flags;
    }
    if (error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw new Error("Unknown option. Use --help to list available flags.");
    throw new Error("Invalid command-line options. Use --help for usage.");
  }
  const { values, positionals } = args;
  const [command] = positionals;
  if (values.version) { console.log(version); return; }
  if (values.help || !command) { console.log(help); return; }
  streaming = command === "run" && values.stream === true;
  artifactOutput = command === "run" && "artifacts-dir" in values;
  if (values.stream && !streaming) throw Error("Use --stream with run.");
  if (streaming && values.json) throw Error("Choose one output mode: --stream or --json.");
  const customizations=cliCustomizations(command,values);
  const resources=command==="skills" || command==="agents";
  if (values.all && !resources) throw Error("Use --all with skills or agents.");
  if ("artifacts-dir" in values && !artifactOutput) throw Error("Use --artifacts-dir with run.");
  if (streaming) process.once("SIGTERM", cancel);
  if (values.workspace === "") throw Error("Choose a directory with --workspace.");
  for (const selector of ["model","profile"]) {
    if (values[selector] !== undefined && !values[selector].trim()) throw Error("Choose an ID with --" + selector + ".");
  }
  if ("source" in values && command !== "history") throw Error("Use --source with history.");
  if ("through-turn" in values && command !== "compact") throw Error("Use --through-turn with compact.");
  if ("budget" in values && command !== "cost") throw Error("Use --budget with cost.");
  if ("output-schema" in values && (command !== "run" || !values["output-schema"]))
    throw Error("Use --output-schema <schema.json> with run.");
  if ("review-model" in values && (!["run","chat","execute-plan"].includes(command) || !values["review-model"]))
    throw Error("Use --review-model <concrete-model-id> with run, chat or execute-plan.");
  const outputFormat = values["output-schema"] ? await readOutputSchema(values["output-schema"]) : undefined;
  if (command !== "models" && ["tier", "favorites", "star", "unstar"].some(key => key in values)) {
    throw new Error("Use model filters and star options with models.");
  }
  if (command !== "permissions" && "auto-approve" in values) throw new Error("Use --auto-approve with permissions.");
  if (values["last-failure"] && (command !== "report" || !values.session || values.description !== undefined || values.github || values["include-transcript"]))
    throw new Error("Use report --last-failure with the saved conversation's --session.");
  if (values["attachment-files"] && !(command === "issue-preview" || (command === "report" && values.github)))
    throw new Error("Use --attachment-files with issue-preview or report --github.");
  if (values["side-question"] && (command !== "run" || !values.session)) throw Error("Use --side-question with run and a saved --session.");
  if ("command-approvals" in values && (!values["command-approvals"] || !["run","chat","execute-plan","job"].includes(command))) {
    throw new Error("Use --command-approvals <file> with run, chat, execute-plan or job.");
  }
  if (command === "update" && positionals.length === 1) {
    const result = await updateCLI({ currentVersion: version, install: values.install, signal: controller.signal });
    if (values.json) output(result);
    else console.log(result.installed ? "Installed CodeFactory CLI " + result.version + "."
      : result.available ? "CodeFactory CLI " + result.version + " is available. Run codefactory update --install."
      : "CodeFactory CLI " + version + " is up to date.");
    return;
  }
  if (values.install) throw new Error("Use --install with the update command.");
  if (command==="ado") {
    const {listConnections,saveConnection,testConnection}=await import("../../packages/engine/ado-connections.js");
    const {dataHome}=await import("../../packages/engine/sessions.js");
    const home=dataHome(),root=values.workspace || process.cwd(),[,action,name]=positionals;
    if (action==="list" && !name) return output(await listConnections(home,root));
    if (name && positionals.length===3) {
      if (action==="save") return output(await saveConnection(home,root,{name,collection:values.collection,auth:values.auth,
        project:values.project,repository:values.repository,patEnv:values["pat-env"],version:values["api-version"]}));
      if (action==="remove") return output(await saveConnection(home,root,{name},true));
      const row=(await listConnections(home,root)).find(c=>c.name===name);
      if (action==="test" && row) return output(await testConnection(row,controller.signal));
    }
    throw Error("Use ado list, save <name>, test <name> or remove <name>.");
  }
  if (command==="memory" && positionals.length===2 && positionals[1]==="app") {
    if (values.json) output({scope:"app",text:appMemoryGuide});
    else console.log(appMemoryGuide);
    return;
  }
  if (command==="workflows" && positionals.length===1) {
    const {listWorkflows,expandWorkflow}=await import("../../packages/engine/workflows.js");
    const result=values.prompt===undefined ? await listWorkflows({workspace:values.workspace}) :
      await expandWorkflow({workspace:values.workspace,prompt:values.prompt});
    if (!result) throw Error("Choose an existing workflow in .codefactory/workflows.");
    if (values.json) output(result);
    else console.log(Array.isArray(result) ? result.map(name=>"/"+name).join("\n") : result.draft);
    return;
  }
  if ((values.select || values.image) && !["run","chat"].includes(command)) throw Error("Use selection or image attachments with run or chat.");
  if (positionals.length !== (resources || ["worktree","memory","restart","job","message"].includes(command)?2:1) ||
      (!resources && !management.has(command) && !["permissions","models","profiles","route","run","chat","execute-plan","sessions","cost","report","issue-preview","issue-create","restart","job","message","history","suggest","review"].includes(command))) throw new Error("Unknown command. Use --help.");
  const engine = await createEngine({ profilePath: values.config });
  if (command === "permissions") {
    console.log(await permissionCommand(engine, values));
    return;
  }
  if (values.worktree !== undefined) {
    const tree=(await engine.worktrees({workspace:values.workspace})).find(t=>t.id===values.worktree);
    if (!tree) throw new Error("Choose a managed worktree.");
    values.workspace=tree.workspace;
  }
  if (resources) {
    console.log(await resourceCommand(engine,command,positionals[1],values));
    return;
  }
  if (management.has(command)) {
    const result=await manage(engine,command,positionals[1],values,controller.signal);
    if (values.json) output(result);
    else console.log(typeof result==="string"?result:JSON.stringify(result,null,2));
    return;
  }
  if (["restart","message","suggest","history"].includes(command)) {
    let result;
    const context = {workspace:values.workspace,sessionId:values.session};
    if (command==="restart") result=await manageRestart(engine,positionals[1],values);
    if (command==="suggest") result=await suggest(engine,values,controller.signal);
    if (command==="history") result=await history(engine,values);
    if (command==="message") {
      if (positionals[1]==="send") result=await engine.sendMessage({...context,to:values.to,text:values.text});
      else if (positionals[1]==="inbox") result=await engine.inbox({...context,before:values.before});
      else throw Error("Choose message send or inbox.");
    }
    console.log(JSON.stringify(result,null,values.json?0:2));
    return;
  }
  if (command==="execute-plan" && !values.session) throw new Error("Select a conversation with a saved plan.");
  if (command === "cost") {
    console.log(await costCommand(engine,values));
    return;
  }
  if (command === "issue-preview") {
    const preview = await engine.prepareIssue({reportId:values.report,attachmentMode:values["attachment-files"]});
    if (values.json) output(preview); else showIssue(preview);
    return;
  }
  if (command === "issue-create") {
    const result = await engine.publishIssue({reportId:values.report,previewId:values.confirm});
    if (values.json) output(result); else showIssueResult(result);
    return;
  }
  if (command === "report") {
    if (values["last-failure"]) {
      const file = await engine.providerReportPath({workspace:values.workspace,sessionId:values.session});
      if (!file) throw Error("This conversation has no saved provider failure report.");
      if (values.json) output({path:file}); else console.log(file);
      return;
    }
    const report = await engine.reportConversation({workspace:values.workspace,sessionId:values.session,description:values.description,includeTranscript:values["include-transcript"]});
    if (values.github) {
      const preview = await engine.prepareIssue({...report,attachmentMode:values["attachment-files"]});
      if (process.stdin.isTTY && !values.json) {
        console.log("Private report: " + report.path);
        showIssue(preview);
        const confirm = createInterface({input:process.stdin,output:process.stderr});
        confirm.on("SIGINT", cancel);
        try {
          if ((await confirm.question("Create this GitHub issue with the content shown? [y/N] ", questionOptions)).toLowerCase() === "y") {
            showIssueResult(await engine.publishIssue({...report,previewId:preview.previewId}));
          }
        } finally { confirm.close(); }
      } else output({...report,preview});
    } else if (values.json) output(report);
    else console.log("Private report: " + report.path + "\nReport ID: " + report.reportId);
    return;
  }
  if (command === "models") {
    const result = await listOrStarModels(engine, values);
    if (values.json) output(result); else console.log(result);
    return;
  }
  if (["profiles", "sessions"].includes(command)) {
    const records = command === "sessions" ? await engine.sessions(values.workspace) : engine.presets();
    if (values.json) output(records);
    else for (const item of records) {
      if (typeof item === "string") console.log(item);
      else console.log(item.sessionId + "\t" + String(item.title ?? "").replace(/[\t-\r\u0085\u2028\u2029]+/g, " "));
    }
    return;
  }
  if (command === "route") {
    let input = {};
    if (values.stdin) {
      const text = await stdinText();
      try { input = parseJsonInput(text); }
      catch { throw new Error("Expected JSON routing options on standard input."); }
    }
    const choose = obj => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Expected routing options.");
      return engine.route({ ...obj, ...(values.profile && {profile:values.profile}), ...(values.model && {model:values.model}),
        ...(values.mode && {mode:values.mode}), ...(values.prompt !== undefined && {prompt:values.prompt}) });
    };
    const decision = Array.isArray(input) ? input.map(choose) : choose(input);
    if (values.json || Array.isArray(input)) output(decision);
    else console.log(decision.candidates.join(" -> "));
    return;
  }
  const interactive = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  if (command === "chat" && !interactive) throw new Error("Chat requires a terminal. Use run for pipeline input.");
  const approvalFile = values["command-approvals"];
  const approvals = approvalFile ? await batchCommandApprovals(approvalFile, values.workspace) : [];
  const attachments=[];
  if ((values.select?.length ?? 0)+(values.image?.length ?? 0)>8) throw Error("Choose up to eight attachments per turn.");
  for (const spec of values.select || []) {
    const parsed=/^(.+):(\d+)-(\d+)$/.exec(spec);
    if (!parsed) throw Error("Use --select <relative-file>:<first>-<last> with 1-based inclusive lines.");
    attachments.push(await engine.readSelection(values.workspace,parsed[1],Number(parsed[2]),Number(parsed[3])));
  }
  for (const file of values.image || []) attachments.push(await engine.readImage(path.resolve(values.workspace || process.cwd(),file)));
  const reader = interactive ? createInterface({ input: process.stdin, output: process.stderr }) : null;
  reader?.on("SIGINT", cancel);
  const approveCommand = async ({ command, args, workspace }) => {
    const index = approvals.findIndex(entry => entry.command === command &&
      entry.args.length === args.length && entry.args.every((arg, i) => arg === args[i]));
    if (index >= 0) {
      approvals.splice(index, 1);
      return true;
    }
    if (!reader || approvalFile) return false;
    const preview = "Workspace: " + terminalValue(workspace) + "\nCommand and arguments: " + terminalValue([command, ...args]);
    const answer = await reader.question(preview + "\nRun once [y/N] ", questionOptions);
    return answer.toLowerCase() === "y";
  };
  const approveEdit = async ({ path, content, diff }) => {
    if (values["approve-edits"]) return true;
    if (!reader) return false;
    // Escape terminal control characters in provider-supplied text before previewing it.
    if (diff) {
      const safe = text => text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
        c => "\\u" + c.charCodeAt(0).toString(16).padStart(4,"0"));
      const choice = await reader.question("Review " + JSON.stringify(path) + "\n" + safe(diff) +
        "\nApply [y/N], or f for full proposed file: ", questionOptions);
      if (choice.toLowerCase() !== "f") return choice.toLowerCase() === "y";
      const answer = await reader.question(safe(content) + "\nApply [y/N] ",questionOptions);
      return answer.toLowerCase() === "y";
    }
    const preview = JSON.stringify(content.slice(0, 2048));
    const answer = await reader.question("Write " + JSON.stringify(path) + "?\n" + preview + "\nApprove [y/N] ", questionOptions);
    return answer.toLowerCase() === "y";
  };
  if (command==="job") {
    try { console.log(JSON.stringify(await jobCommand(engine,positionals[1],values,approveCommand),null,values.json?0:2)); }
    finally { reader?.close(); }
    return;
  }
  let sessionId = values.session;
  let mode = values.mode;
  const access = reviewAccess(reader, questionOptions);
  const approveBudget = async pause => !!reader && (await reader.question(pause.display + "\nRaise this conversation budget to " +
    pause.currency + " " + pause.next + " and continue [y/N] ", questionOptions)).toLowerCase() === "y";
  const approveMemory = async ({scope,text})=>!!reader && (await reader.question("Save private "+scope+" note "+JSON.stringify(text)+"? [y/N] ",questionOptions)).toLowerCase()==="y";
  if (command==="review") {
    try {
      const selected=["uncommitted","base","commit"].filter(key=>values[key]!==undefined && values[key]!==false);
      if (selected.length!==1) throw Error("Specify exactly one of --uncommitted, --base <ref>, or --commit <ref>.");
      const target=selected[0], ref=target==="uncommitted"?undefined:values[target];
      const result=await engine.reviewGit({target,ref,workspace:values.workspace,sessionId,mode,model:values.model,profile:values.profile,
        toolsEnabled:!values["no-tools"],signal:controller.signal,approveBudget,...access});
      if (values.json) output(result);
      else {
        const c=result.coverage;
        console.log(c.reviewed+" of "+c.changes+" file changes reviewed ("+c.hunks+" hunks, "+c.partial+" partial).");
        for (const skip of c.details) console.log(terminalValue(skip.path)+" · "+skip.reason);
        for (const item of result.findings) console.log(terminalValue(item.path)+":"+item.line+" · "+terminalValue(item.message));
        if (c.hunks && !result.findings.length) console.log("No verified findings in the reviewed hunks.");
        console.log("Session "+result.sessionId);
      }
    } finally {reader?.close();}
    return;
  }
  async function runTurn(prompt,executePlan) {
    const collect = artifactOutput ? await trackArtifacts(values.workspace,values["artifacts-dir"]) : undefined;
    let pendingText="";
    const result = await engine.run({ prompt:executePlan?undefined:prompt, sessionId, sideQuestion:values["side-question"],
      mode:executePlan?"act":mode,executePlan,approveMemory,approveBudget,profile: values.profile, model: values.model,
      outputFormat, reviewModel:values["review-model"], customizations,
      workspace: values.workspace, paths: values.path, attachments, signal: controller.signal, approveEdit, approveCommand, ...access,
      allowAutoCommand: approvalFile ? approveCommand : undefined, toolsEnabled: !values["no-tools"],
      onActivity(activity) {
        if (streaming) output({type:"activity",...activity});
        else if (!values.json && activity.phase==="skillsLoaded")
          process.stderr.write("Loaded skills: "+activity.skills.map(skill=>terminalValue(skill.name)).join(", ")+"\n");
      },
      onToolCommentary() { pendingText=""; },
      onAnswerConfirmed() {
        if (pendingText) process.stdout.write(pendingText);
        pendingText="";
      },
      onText: values.json || outputFormat || (artifactOutput && !streaming) ? undefined : (text,pendingToolDecision) => {
        if (streaming) output({type:"text", text});
        else if (pendingToolDecision) pendingText+=text;
        else {
          process.stdout.write(pendingText+text);
          pendingText="";
        }
      } }).catch(async error => {
        if (collect) {
          try { error.artifacts = await collect(); }
          catch (scanError) { error.artifactError = scanError.message; }
        }
        throw error;
      });
    sessionId = result.sessionId;
    if (result.memoryWarning) process.stderr.write(result.memoryWarning+"\n");
    if (!values.json && !streaming && !artifactOutput) for (const note of result.memoryUpdates ?? []) {
      process.stderr.write("Memory in "+terminalValue(path.resolve(values.workspace || "."))+"\n");
      if (!note.suggestionOnly) process.stderr.write("Saved to project memory: "+terminalValue(note.text)+"\n"+
        "View: codefactory memory view --id "+note.id+"  |  Undo: codefactory memory remove --scope "+note.scope+" --id "+note.id+"\n");
      if (note.suggestGlobal) process.stderr.write("Recurring preference: "+terminalValue(note.text)+"\nApprove: codefactory memory approve --id "+note.id+"\n");
    }
    if (result.providerReportUnavailable) process.stderr.write("Could not save the local provider failure report.\n");
    else if (result.lastProviderReportId && !values.json && !streaming)
      process.stderr.write("Local diagnostic: codefactory report --session " + sessionId + " --last-failure\n");
    attachments.length=0;
    mode=result.mode;
    if (collect) {
      try { result.artifacts = await collect(); }
      catch (error) { error.sessionId = sessionId; throw error; }
    }
    if (streaming || artifactOutput) {
      output({type:"result",status:"succeeded",...result,...(outputFormat && {value:JSON.parse(result.text)})});
    } else if (outputFormat) {
      process.stdout.write(result.text.trim() + "\n");
      if (result.diffReview) process.stderr.write(result.diffReview.text + "\n");
    } else if (values.json) output(result);
    else { process.stdout.write(pendingText+"\n"); process.stderr.write("Session " + sessionId + "\n" + result.cost.display + "\n"); }
  }
  try {
    if (command !== "chat") {
      let prompt = values.prompt ?? "";
      if (values.stdin) {
        const piped = await stdinText();
        if (!prompt.trim()) prompt = piped;
        else if (piped.length) prompt += "\n\nStandard input (quoted for context):\n" + piped;
      }
      await runTurn(prompt, command === "execute-plan");
      return;
    }
    let workflowDraft;
    function showWorkflowDraft() {
      workflowDraft.split(/\r?\n/).forEach((line,i)=>console.log((i+1)+". "+terminalValue(line).slice(1,-1)));
      console.log("Use /edit <line> <replacement>, /send or /cancel.");
    }
    while (true) {
      const prompt = await reader.question("> ", questionOptions);
      if (prompt === "/exit") break;
      if (!prompt.trim() && !attachments.length) continue;
      try {
        if (workflowDraft!==undefined) {
          if (prompt==="/cancel") workflowDraft=undefined;
          else if (prompt==="/send") {
            await runTurn(workflowDraft,false);
            workflowDraft=undefined;
          } else {
            const edit=/^\/edit ([1-9]\d*)(?: (.*))?$/.exec(prompt);
            const lines=workflowDraft.split(/\r?\n/);
            if (!edit || Number(edit[1])>lines.length+1) throw Error("Choose an existing line or the next line to append.");
            lines[Number(edit[1])-1]=edit[2] || "";
            workflowDraft=lines.join("\n");
            showWorkflowDraft();
          }
        } else if (prompt==="/workflows") {
          const names=await engine.listWorkflows({workspace:values.workspace});
          console.log(names.map(name=>"/"+name).join("\n") || "No Markdown workflows in .codefactory/workflows.");
        } else if (["/ask","/plan","/act"].includes(prompt)) {
          const nextMode=prompt.slice(1);
          if (sessionId) await engine.setMode({workspace:values.workspace,sessionId,mode:nextMode});
          mode=nextMode;
          console.log("Mode: "+mode);
        } else if (!sessionId && ["/compact","/cost","/report"].includes(prompt)) {
          console.log("Start a conversation first.");
        } else if (prompt === "/compact") {
          console.log(JSON.stringify(await engine.compact({workspace:values.workspace,sessionId,profile:values.profile,
            model:values.model,signal:controller.signal,approveBudget}),null,2));
        } else if (prompt.startsWith("/remember ")) {
          const note=prompt.slice(10).trim(), local=/^--(?:workspace|project)\s+/.exec(note);
          await engine.addMemory({workspace:values.workspace,scope:local?"workspace":"user",text:local?note.slice(local[0].length):note});
          console.log("Private note saved.");
        } else if (prompt === "/cost") {
          console.log((await engine.conversationCost({workspace:values.workspace,sessionId})).display);
        } else if (prompt === "/report") {
          const description = await reader.question("Describe the issue: ", questionOptions);
          const saved = await engine.reportConversation({workspace:values.workspace,sessionId,description});
          console.log("Private report: " + saved.path + "\nReport ID: " + saved.reportId);
        } else {
          const workflow=prompt.startsWith("/") && await engine.expandWorkflow({workspace:values.workspace,prompt});
          if (workflow) {
            workflowDraft=workflow.draft;
            console.log("Workflow draft from "+workflow.source);
            showWorkflowDraft();
          } else await runTurn(prompt,prompt === "/execute");
        }
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (error.sessionId) {
          sessionId = error.sessionId;
          mode = undefined; // Resume using the saved conversation mode.
        }
        if (Number.isSafeInteger(error.userMessageIndex)) {
          attachments.length=0;
          workflowDraft=undefined;
        }
        printError(error);
        if (workflowDraft!==undefined && prompt==="/send") showWorkflowDraft();
      }
    }
  } finally { reader?.close(); }
}
function showIssue(issue) {
  // Keep the content visible even if the user's text contains terminal escape sequences.
  const safe = issue.body.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, c => JSON.stringify(c).slice(1,-1));
  console.log("GitHub destination: " + issue.repository + "\n" + issue.title + "\n\n" + safe + "\n\nPreview ID: " + issue.previewId);
  showAttachmentFiles(issue.attachments);
}
function showAttachmentFiles(attachments) {
  if (!attachments?.length) return;
  console.log("Review these local files. To share them, drag them into the GitHub issue form or a comment in your browser.");
  for (const file of attachments) console.log(terminalValue(file.path));
}
function showIssueResult(result) {
  console.log(result.url);
  showAttachmentFiles(result.attachments);
}
function printError(error) {
  process.stderr.write("CodeFactory: " + error.message + "\n");
  if (error.sessionId) process.stderr.write("Session " + error.sessionId + "\n");
  if (error.providerReportUnavailable) process.stderr.write("Could not save the local provider failure report.\n");
  else if (error.lastProviderReportId && error.sessionId)
    process.stderr.write("Local diagnostic: codefactory report --session " + error.sessionId + " --last-failure\n");
}
main().catch(error => {
  process.exitCode = controller.signal.aborted ? 130 : error.code === "OUTPUT_SCHEMA_INVALID" ? 4 : 1;
  if (streaming || artifactOutput) output({type:"result",status:controller.signal.aborted ? "cancelled" : "failed",
    error:error.message,exitCode:process.exitCode,sessionId:error.sessionId,lastProviderReportId:error.lastProviderReportId,
    ...(error.providerReportUnavailable && {providerReportUnavailable:true}),
    artifacts:error.artifacts,artifactError:error.artifactError});
  printError(error);
});
