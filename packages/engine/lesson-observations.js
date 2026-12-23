import { createHash } from "node:crypto";
import path from "node:path";
import { privateActions, projectLearningEnabled, recordProjectLesson } from "./private-state.js";
import { scrub } from "./reports.js";
import { workspaceStorageIdentity } from "./workspace-storage.js";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const task = /^(?:build|check|compile|lint|test|typecheck|type-check)(?:[:._-][\w.-]+)*$/i;
const sourceFile = /\.(?:[cm]?[jt]sx?|py|rs|go|java|cs|cpp|cxx|cc|c|hpp|h|json|yaml|yml|toml|xml|gradle|cmake|css|html|vue|svelte|rb|sh|md|txt|tmpl|j2|cfg|in)$/i;
const sensitive = /(?:password|private[_-]?key|credential|secret|\btoken\b|auth[_-]?token|api[_-]?key|bearer\s+|github_pat_|gh[pousr]_|sk-|\[redacted\]|\[private|-----BEGIN)/i;
const runner = new Set(["pytest","py.test","ctest","jest","vitest","mocha","tsc","eslint","ruff","flake8","mypy","ninja","make","msbuild","cl","gcc","g++","clang","clang++","javac"]);

function checkTask(tool,args) {
  if (runner.has(tool)) return tool;
  const [first,second,third] = args;
  if (["node","deno","bun"].includes(tool) && args.includes("--test")) return tool+" --test";
  if (["node","python","python3","py"].includes(tool) && first && sourceFile.test(first) &&
      /^(?:test|check|build)(?:[._-]|$)/i.test(path.basename(first))) return tool;
  if (["python","python3","py"].includes(tool) && first==="-m" && ["pytest","unittest","mypy","ruff"].includes(second)) return tool+" -m "+second;
  if (["npm","pnpm","yarn","bun","deno","gradle","gradlew","cargo","dotnet","go","mvn"].includes(tool)) {
    const sub = first==="run" ? second : first;
    if (sub && task.test(sub)) return tool+" "+(first==="run" ? "run " : "")+sub;
    if (first==="exec" && runner.has(second)) return tool+" exec "+second;
  }
  if (tool==="cmake" && ["--build","-S"].includes(first)) return tool+" "+first;
  if (tool==="npx" && runner.has(first)) return tool+" "+first;
  if (tool==="git" && first==="diff" && second==="--check" && !third) return "git diff --check";
}

function relativeFile(root,cwd,value) {
  if (!value || !sourceFile.test(value) || sensitive.test(value)) return;
  const relative = path.relative(root,path.resolve(cwd,value)).split(path.sep).join("/");
  if (!relative || relative.startsWith("../") || path.isAbsolute(relative) || relative.length>180 ||
      /(?:^|\/)[.][^/]|[\p{Cc}\p{Cf}]/u.test(relative) || !/^[\p{L}\p{N}_. /@+()-]+$/u.test(relative)) return;
  return relative;
}

// Keep the full invocation only as a fingerprint. Display safe command names and
// project-relative file arguments. Inline scripts and arbitrary flags can carry secrets.
export function lessonCheck(scope,proposal,clean = text=>text) {
  const tool = path.basename(proposal.command).toLowerCase().replace(/\.(exe|cmd|bat)$/,"");
  const label = checkTask(tool,proposal.args);
  if (!label || clean(label)!==label || sensitive.test(label)) return;
  const cwd = proposal.workspace ?? path.join(scope.workspace,proposal.folder ?? "");
  const folder = path.relative(scope.workspace,cwd).split(path.sep).join("/");
  const paths = proposal.args.map(arg=>relativeFile(scope.workspace,cwd,arg)).filter(name=>name && clean(name)===name);
  const normalize = arg=>path.isAbsolute(arg) && !path.relative(scope.workspace,arg).startsWith("..") ?
    path.relative(scope.workspace,arg).split(path.sep).join("/") : arg;
  const checkKey = hash([normalize(proposal.command),proposal.args.map(normalize),folder]);
  const target = [label,...paths.slice(0,3)].join(" ");
  return {checkKey,target,folder,paths:[...new Set(paths)].slice(0,10),platform:process.platform,
    ...(tool==="node" && proposal.command===process.execPath && {version:process.version})};
}

// Interpret diagnostic categories and reported source paths only. Neither free-form
// command output nor model-supplied descriptions enter the project lesson.
const diagnostics = [
  [/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module/i,"Module not found"],
  [/ENOENT|No such file or directory|FileNotFoundError/i,"File not found"],
  [/AssertionError|ERR_ASSERTION|assertion failed|expected .* (?:equal|match)/i,"Assertion failed"],
  [/SyntaxError|syntax error/i,"Syntax error"], [/TypeError|type mismatch|type error/i,"Type error"],
  [/ReferenceError/i,"Undefined reference"], [/cannot find symbol|undeclared identifier/i,"Unknown symbol"],
  [/undefined reference|unresolved external symbol/i,"Linker error"],
  [/test failed|tests failed|failureType:\s*'testCodeFailure'/i,"Test failed"],
];
function failureDetails(scope,check,result,clean) {
  const output = scrub(clean([result.stderr,result.stdout].filter(Boolean).join("\n")),[])
    .replace(/(["']?\btoken["']?\s*[=:]\s*["']?)\S+/gi,"$1[redacted]");
  const paths = new Set(check.paths);
  const cwd = path.join(scope.workspace,check.folder ?? "");
  // Use stack frames, compiler locations and filenames from the receipt. A missing
  // input can be the cause, so capture does not require opening the reported path.
  const tokens = output.matchAll(/(?:^|[\s('"`=])(?:file:\/\/\/)?((?:\/?[\w@.+:-]+[\\/])*[\w@+-][\w@.+-]*\.[a-z][a-z0-9]{0,5})(?=[.:)'"\s,`]|$)/gim);
  let candidates = 0;
  for (const [,value] of tokens) {
    if (++candidates>160 || paths.size>=12) break;
    const file = relativeFile(scope.workspace,cwd,value);
    if (file) paths.add(file);
  }
  const code = output.match(/\b(?:TS\d{3,5}|CS\d{4}|C\d{4}|E\d{4}|LNK\d{4})\b/i)?.[0].toUpperCase();
  const category = diagnostics.find(([pattern])=>pattern.test(output))?.[1] ?? "Check failed";
  const affected = [...paths].filter(name=>!check.paths.includes(name));
  const symptom = category+(code ? " ("+code+")" : "")+(affected.length ? " in "+affected.slice(0,3).join(", ") : "")+" (exit "+result.exitCode+").";
  return {symptom,paths:[...paths]};
}

function openForSession(scope,sessionId) {
  return privateActions(scope).listOpenProjectOccurrences({workspace:scope.workspace,sessionId});
}
export async function observeCheck(scope,{check,result,sessionId,turnId,eventId,startedAt,at},clean = text=>text) {
  if (!check || result.cancelled || result.timedOut || result.terminationSignal || !Number.isInteger(result.exitCode)) return;
  const source = {...scope,...check,sessionId,turnId,eventId,startedAt,at};
  if (result.exitCode!==0) {
    const detail = failureDetails(scope,check,result,clean);
    await recordProjectLesson({...source,kind:"failure",...detail});
    return check.target+"\n"+detail.symptom;
  }
  if (!await projectLearningEnabled(scope)) return;
  const lessons = await openForSession(scope,sessionId);
  const matching = lessons.filter(item=>item.checkKey===check.checkKey);
  // Several failures from the same check can have different causes. Attribute the
  // pass only to a recorded corrective edit or a single unambiguous recovery.
  const eligible = matching.filter(item=>item.pendingRemedy || matching.length===1);
  for (const lesson of eligible) {
    await recordProjectLesson({...source,kind:"success",eventId:eventId+":"+hash(lesson.eventId).slice(0,24),afterEventId:lesson.eventId,
      symptom:lesson.symptom});
  }
}

function editSummary(file,preview,clean) {
  if (!sourceFile.test(file) || !preview.startsWith("@@ ") || sensitive.test(file)) return;
  const lines = preview.split(/\r?\n/);
  function example(prefix) {
    const line = lines.find(text=>text.startsWith(prefix) && text.slice(1).trim().length>0)?.slice(1).trim();
    if (!line || line.length>140 || sensitive.test(line) || clean(line)!==line ||
        /[\p{Cc}\p{Cf}]|(?:\/\/|\/\*|^#\s|-----)|[\w/+_-]{36,}/u.test(line)) return;
    // Include a single expression or configuration field. Skip prose and truncate
    // arbitrary string values, retaining short enum values useful in a repair.
    if (!/[()=:{},;<>[\]]|^(?:return|throw|import|from)\s/.test(line)) return;
    return line.replace(/(["'`])([^"'\x60]*?)\1/g,(match,_quote,value)=>
      /^[a-zA-Z0-9_.-]{1,28}$/.test(value) || sourceFile.test(value) && /^[\w./-]{1,80}$/.test(value) && !value.startsWith("/") && !value.includes("..") ? match : '"…"');
  }
  const before = example("-"), after = example("+");
  if (after && before && after!==before) return "In "+file+", changed “"+before+"” to “"+after+"”.";
  if (after && !lines.some(line=>line.startsWith("-"))) return "In "+file+", added “"+after+"”.";
  if (before && !lines.some(line=>line.startsWith("+"))) return "In "+file+", removed “"+before+"”.";
}
export async function observeEdit(scope,{file,preview,sessionId,turnId,eventId},clean) {
  if (!await projectLearningEnabled(scope)) return;
  const safeFile = relativeFile(scope.workspace,scope.workspace,file);
  if (!safeFile || safeFile!==file || clean(file)!==file) return;
  const remedy = editSummary(file,preview,clean);
  if (!remedy) return;
  const lessons = await openForSession(scope,sessionId);
  const changed = preview.split(/\r?\n/).filter(line=>/^[+-]/.test(line));
  for (const lesson of lessons) {
    if (lesson.target.startsWith("replace_text ")) continue;
    // A package manifest or build configuration can fix a failed check by naming
    // its missing input. Require the exact reported path in an actual changed line.
    const linked = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|MANIFEST\.in|CMakeLists\.txt|Cargo\.toml)$/.test(file) &&
      lesson.paths?.some(name=>changed.some(line=>line.includes('"'+name+'"') || line.includes("'"+name+"'")));
    if (!lesson.paths?.includes(file) && !linked) continue;
    await recordProjectLesson({...scope,kind:"edit",sessionId,turnId,eventId:hash([eventId,file,lesson.eventId]),
      target:lesson.target,checkKey:lesson.checkKey,afterEventId:lesson.eventId,
      symptom:lesson.symptom,platform:lesson.platform,version:lesson.version,remedy,paths:[file]});
  }
}

// Expanded surrounding context changes the full old/new arguments. Compare their
// actual substitution, without saving either the source span or the replacement.
export async function observeReplacement(scope,call,observation,clean) {
  const {path:name,oldText,newText} = JSON.parse(call.arguments);
  const file=relativeFile(scope.workspace,scope.workspace,name);
  if (!file || clean(file)!==file) return;
  const before=oldText.replace(/\r\n?/g,"\n"), after=newText.replace(/\r\n?/g,"\n");
  let start=0, oldEnd=before.length, newEnd=after.length;
  while (start<oldEnd && start<newEnd && before[start]===after[start]) start++;
  while (start<oldEnd && start<newEnd && before[oldEnd-1]===after[newEnd-1]) { oldEnd--; newEnd--; }
  const checkKey=hash(["replace_text",file,before.slice(start,oldEnd),after.slice(start,newEnd)]);
  const target="replace_text "+file;
  const event={...scope,...observation,target,checkKey,platform:process.platform,paths:[file],spanLength:before.length};
  if (observation.kind==="failure") {
    await recordProjectLesson({...event,symptom:"The proposed replacement matched multiple locations in "+file+"."});
    return target+" ambiguous replacement";
  }
  if (!await projectLearningEnabled(scope)) return;
  const lessons=await openForSession(scope,event.sessionId);
  const prior=lessons.find(lesson=>lesson.target===target && lesson.checkKey===checkKey);
  const failed=prior?.evidence.find(item=>item.eventId===prior.eventId);
  if (failed?.spanLength && before.length>failed.spanLength) {
    await recordProjectLesson({...event,afterEventId:failed.eventId,remedyAt:event.startedAt,
      remedy:"Include surrounding lines in the search text so the replacement in "+file+" matches a single location."});
  }
}

export async function jobLesson(scope,proposal,sessionId,turnId,clean) {
  const check = lessonCheck(scope,proposal,clean);
  if (!check || !await projectLearningEnabled(scope)) return;
  // The detached worker can outlive its client. Supply only the settings involved
  // in resolving private memory; credentials and other profile configuration stay behind.
  const folderIdentity = scope.projectMemoryHome && workspaceStorageIdentity(scope.projectMemoryHome,scope.workspace);
  const {enabled,maxTokens,sharedWorkspaces}=scope.config.memory ?? {};
  return {home:scope.home,projectMemoryHome:scope.projectMemoryHome,folderIdentity,sessionId,turnId,
    config:{memory:{enabled,maxTokens,sharedWorkspaces}},check};
}

export async function observeJob(request,state) {
  if (!request.lesson || !["succeeded","failed"].includes(state.state) || !Number.isInteger(state.exitCode)) return;
  const {check,sessionId,turnId,folderIdentity,...context} = request.lesson;
  return observeCheck({...context,workspace:request.workspace},{check,sessionId,turnId,
    eventId:"job-"+request.id,startedAt:request.startedAt,at:state.updatedAt,
    result:{exitCode:state.exitCode,stdout:state.output,terminationSignal:state.signal}});
}
