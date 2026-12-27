import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { changeNotes } from "./markdown-memory.js";

const hash = text => createHash("sha256").update(text).digest("hex");
const normalize = text => text.normalize("NFKC").toLowerCase().replace(/[.!]+$/u,"").replace(/\s+/gu," ").trim();
const preference = /^(?:(?:i|we) (?:generally |usually |always )?prefer(?: to)?|(?:please )?(?:always|by default,?)|my preference is(?: to)?)\s+(.+)/i;
const decision = /^(?:decision\s*:|(?:we(?:'ve| have)?|i(?:'ve| have)?) (?:decided|chose|agreed|settled on)\b|let['’]s (?:use|keep|standardize on|go with|switch to)\b|we(?:'ll| will)? (?:use|standardize on|are standardizing on)\b|(?:for|in) (?:this|our|the) (?:project|repo(?:sitory)?|codebase)[,: ]+\s*(?:we |let['’]s )?(?:use|prefer|keep|adopt|standardize on)\b|(?:use|keep|switch to|adopt) .+ (?:for|in|across) (?:this|our|the) (?:project|repo(?:sitory)?|codebase)\b)/i;
const temporary = /\b(?:just (?:this once|for (?:now|today|this run))|for (?:this (?:run|turn|session) only|now)|temporarily|as an example)\b/i;
const sensitive = /(?:\b(?:password|passwd|secret|credential|bearer|token|api[_ -]?key|private[_ -]?key)s?\b|https?:\/\/\S*[?@]|-----BEGIN |(?:gh[pousr]_|github_pat_|sk-|AKIA)[\w-]{8,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|[A-Za-z0-9+/=_-]{40,}|\[(?:redacted|private)|[\p{Cc}\p{Cf}])/iu;

const projectBound = /\b(?:this|current|our|the) (?:repo(?:sitory)?|codebase|project|folder|module|client)\b|(?:^|\s)(?:\.{0,2}[/\\]|[a-z]:\\)|\b[\w.-]+\.(?:json|py|js|ts|cs|cpp|md|yaml|toml)\b/i;

export function portable(text) {
  return !projectBound.test(text);
}

export function safeSummary(text,clean) {
  return typeof text==="string" && text===text.trim() && text.length>=5 && text.length<=280 &&
    !sensitive.test(text) && !temporary.test(text) && clean(text)===text;
}

export const skipTurnMemory=prompt=>/\b(?:don['’]t|do not|never) (?:save|store|remember|record|learn)\b/i.test(prompt ?? "");

const collectionReasons = {
  toolsDisabled: "Tools were disabled for the entire turn.",
  disabled: "Memory is disabled in the current settings.",
  learningOff: "Automatic collection is turned off.",
  restricted: "This conversation does not allow automatic collection.",
  sideQuestion: "Side questions are excluded from collection.",
  scheduled: "Scheduled prompts are excluded from collection.",
  optedOut: "The prompt asked CodeFactory to skip collection.",
  refused: "The provider declined the request.",
  interrupted: "The turn ended before automatic collection ran.",
  noMatch: "No eligible decision, preference, or verified workflow was found.",
  privateText: "A candidate contained private context and was excluded.",
  duplicate: "Matching notes already exist.",
  removed: "Previously removed notes were left out.",
  full: "The destination has reached its note limit.",
  storageError: "CodeFactory could not finish updating memory storage."
};

// Persist counts and reason codes, never a second copy of editable private note text.
export function memoryOutcome(saved, reasons = []) {
  const counts = {project:0, global:0};
  for (const note of saved) counts[note.scope === "user" ? "global" : "project"]++;
  const total = counts.project + counts.global;
  const failed = reasons.includes("storageError");
  const status = failed ? (total ? "partial" : "failed") : total ? "saved" : "skipped";
  const details = Object.entries(counts).filter(([,n])=>n).map(([scope,n])=>n+" "+scope).join(" and ");
  const summary = total ? "Memory saved · "+details+(total === 1 ? " note." : " notes.") :
    failed ? "Memory save unconfirmed." : "No new memory saved.";
  const notes=saved.map(({id,scope})=>({id,scope}));
  return {status, counts, reasons, notes, summary:[summary,...reasons.map(reason=>collectionReasons[reason])].join(" ")};
}

export function turnDecisions(prompt,clean,choices=new Map(),onFiltered) {
  const found=[];
  if (!prompt || skipTurnMemory(prompt)) return found;
  // Only the user's prose can establish a decision. CLI stdin and quoted examples are evidence.
  let fence;
  for (const line of prompt.split(/\r?\n/)) {
    if (/^Standard input \(quoted for context\):/.test(line)) break;
    const marker=/^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) { if (!fence) fence=marker; else if (marker.startsWith(fence)) fence=undefined; continue; }
    if (fence || /^(?:\s*>| {4}|\t)/.test(line)) continue;
    for (const sentence of line.trim().split(/(?<=[.!?])\s+/u)) {
      if (sentence.length<10 || sentence.length>280 || sentence.includes("?") || temporary.test(sentence) || sensitive.test(sentence)) continue;
      const match=preference.exec(sentence);
      const nominated=choices.get(sentence);
      if (!nominated && !match && !decision.test(sentence) && !/^(?:use|keep|choose|adopt) .+ (?:instead of|rather than) .+/i.test(sentence)) continue;
      const global=portable(sentence) && (nominated ? nominated.scope==="user" && portable(nominated.text) : Boolean(match));
      const kind=match ? "preference" : global ? "guidance" : "decision";
      const subject=match ? match[1].replace(/^(?:using|use)\s+/i,"") : sentence;
      if (subject.trim().split(/\s+/).length<2 && !match) continue;
      if (clean(sentence)!==sentence) { onFiltered?.(sentence); continue; }
      found.push({kind,global,quote:sentence,text:nominated?.text ?? sentence,key:hash(kind+" "+normalize(subject))});
      if (found.length===3) return found;
    }
  }
  return found;
}

// Keep reproducible build/test/package steps. Shell fragments, inline programs, output and arbitrary flags stay out.
export function workflowStep(root,proposal,clean) {
  const tool=path.basename(proposal.command).toLowerCase().replace(/\.(?:exe|cmd|bat)$/,"");
  const args=proposal.args;
  if (!Array.isArray(args) || args.length>12 || args.some(arg=>typeof arg!=="string" ||
      !/^[\w./:@+-]{1,100}$/.test(arg) || path.isAbsolute(arg) || arg.includes("..") || sensitive.test(arg))) return;
  const invocation=[tool,...args].join(" ");
  const recognized=/^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:build|test|check|lint|typecheck|generate|pack|package|format)(?:[: .-]|$)|(?:node|bun|deno) --test(?: |$)|(?:python3?|py) -m (?:pytest|unittest|build)(?: |$)|(?:cargo|go|dotnet|gradlew?|mvn) (?:build|test|check|package)(?: |$)|cmake (?:--build|-S) |(?:ctest|pytest|vitest|make|ninja)(?: |$))/i;
  const projectScript=/^(?:python3?|py(?: -3)?|node|bun) (?:[\w.-]+\/)*(?:build|test|check|package|generate|verify)[\w.-]*\.(?:py|[cm]?js|ts)(?: |$)/i;
  if ((!recognized.test(invocation) && !projectScript.test(invocation)) || sensitive.test(invocation) || clean(invocation)!==invocation) return;
  if (args.some(arg=>/^(?:https?:|@|--(?:help|version|list|dry-run)(?:$|-))|(?:auth|cookie|header|session|secret|cert|private|passw|credential)/i.test(arg))) return;
  const folder=path.relative(root,proposal.workspace ?? path.resolve(root,proposal.folder ?? ".")).replaceAll("\\","/");
  if (folder && (!/^[\w ./-]+$/.test(folder) || folder.startsWith("..") || path.isAbsolute(folder) || sensitive.test(folder) || clean(folder)!==folder)) return;
  return folder ? invocation+" (in "+folder+")" : invocation;
}

export function workflowMemory(steps,prompt,clean) {
  if (!steps.length || steps.length>8) return;
  const goal=prompt?.trim();
  const title=goal && goal.length<=100 && !sensitive.test(goal) && clean(goal)===goal &&
    /^(?:please )?(?:build|test|check|validate|verify|package|generate|compile|lint)\b/i.test(goal) ? goal.replace(/[.!]+$/,"") : "";
  const stepsText=steps.join(" → ");
  const text=(title ? title+" — verified workflow: " : "Verified workflow: ")+stepsText;
  if (text.length<=600) return {kind:"workflow",text,key:hash("workflow "+stepsText)};
}

// A suppressed fingerprint prevents a removed automatic note from reappearing on replay.
// Manual notes keep their existing IDs and edit semantics.
export function storeLearnedNote(file,scope,item,origin,onSave) {
  return changeNotes(file,(entries,seen)=>{
    if (entries.some(note=>note.origin?.key===item.key ||
        (note.text && normalize(note.text)===normalize(item.text)))) return {reason:"duplicate"};
    if (seen.has(item.key) || entries.some(note=>note.suppressed===item.key)) return {reason:"removed"};
    if (entries.filter(note=>!note.suppressed).length>=1000) return {reason:"full"};
    const note={id:randomUUID(),scope,text:item.text,applyMode:"relevant",origin:{...origin,kind:item.kind,key:item.key}};
    entries.push(note);
    return {note};
  },result=>{ if (result.note) onSave(result.note); });
}
