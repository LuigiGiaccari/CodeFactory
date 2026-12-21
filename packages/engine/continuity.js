import { createHash } from "node:crypto";

// Small, verbatim anchors survive repeated compactions. Message numbers refer
// to the complete local transcript, including tool calls and responses.
const groups = ["Goal","Constraint","Decision","Check","Action","Result","Open","Worker"];
const weights = {Goal:1,Constraint:4,Decision:3,Check:2,Action:3,Result:3,Open:2,Worker:4};

export function excerpt(text, max) {
  if (max<=0) return "";
  if (text.length <= max) return text;
  const head = Math.ceil((max-1)*0.65);
  return text.slice(0,head).replace(/[\uD800-\uDBFF]$/u,"") + "…" +
    text.slice(text.length-(max-head-1)).replace(/^[\uDC00-\uDFFF]/u,"");
}

const longLabelHash = text => text.length>220 ? createHash("sha256").update(text).digest("hex") : undefined;
const taskKey = (text,hash) => hash ? "long:"+hash : "label:"+text;

function matchingTask(tasks, label) {
  const exact = tasks.get(taskKey(label,longLabelHash(label)));
  if (exact) return exact;
  // A worker or summarizer may cite the message that introduced a task.
  // Keep literal labels unless both the underlying text and its citation match.
  const cited = /^(.+?)\s+\[m([1-9]\d*)\]$/.exec(label);
  if (!cited) return;
  const task = tasks.get(taskKey(cited[1],longLabelHash(cited[1])));
  const source = Number(cited[2]);
  if (task && (task.number===source || task.firstNumber===source)) return task;
}

// Keep the latest explicit state of a task. Completed items give up their
// slots first so a long sequence of completions cannot bury unfinished work.
function recordTask(tasks, {text,done,number,labelHash,firstNumber}, overflow) {
  if (!text) return;
  labelHash ??= longLabelHash(text);
  const key = taskKey(text,labelHash);
  const previous = tasks.get(key);
  firstNumber ??= previous?.firstNumber ?? previous?.number ?? number;
  tasks.delete(key);
  tasks.set(key,{text:excerpt(text,220),done,number,...(firstNumber!==number && {firstNumber}),...(labelHash && {labelHash})});
  if (tasks.size > 64) {
    const [oldKey,dropped] = Array.from(tasks).find(([,item])=>item.done) ?? tasks.entries().next().value;
    tasks.delete(oldKey);
    overflow.first = Math.min(overflow.first ?? dropped.number,dropped.number);
    overflow.last = Math.max(overflow.last ?? dropped.number,dropped.number);
  }
}

function mapTaskLines(body, visit) {
  if (!/\[[ xX]\]/.test(body)) return body;
  let fence = "";
  return body.replace(/([^\r\n]+)(\r\n|[\r\n]|$)/g,(entry,line,ending)=>{
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
    }
    const item = !fence && /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([ xX])\]\s+(.+)$/.exec(line);
    if (!item) return entry;
    const replacement = visit(line,item[2].trim(),item[1]!==" ");
    return replacement===null ? "" : replacement+ending;
  });
}

export function reconcileChecklist(summary, tasks) {
  if (!tasks?.length) return summary;
  const states = new Map(tasks.map(task=>[taskKey(task.text,task.labelHash),task]));
  return mapTaskLines(summary,(line,label,checked)=>{
    const done = matchingTask(states,label)?.done;
    if (done===undefined || done===checked) return line;
    return line.replace(/\[[ xX]\]/,done ? "[x]" : "[ ]");
  });
}

function workerFindings(name, body, clean) {
  let receipt;
  try { receipt=JSON.parse(body); } catch { return []; }
  if (name==="consult_model")
    return typeof receipt?.model==="string" && typeof receipt.text==="string"
      ? [excerpt(clean(receipt.model),60)+": "+receipt.text] : [];
  if (!Array.isArray(receipt)) return [];
  const findings=[];
  for (const report of receipt) {
    if (typeof report?.question!=="string") continue;
    const heading=excerpt(clean(report.question),70);
    if (report.status==="completed" && typeof report.answer==="string") findings.push(heading+" — "+report.answer);
    if (report.status==="failed" && typeof report.error==="string") findings.push(heading+" — failed: "+report.error);
  }
  return findings;
}

export function continuityNotes(previous, messages, start, end, clean=text=>text, offset=0) {
  const notes = Object.fromEntries(groups.map(name=>[name,[]]));
  const tasks = new Map();
  const overflow = {...previous?.checklistOverflow};
  for (const task of previous?.Checklist ?? []) recordTask(tasks,{...task,text:clean(task.text)},overflow);
  function remember(group, number, value) {
    if (!value) return;
    const text = excerpt(clean(value.trim()),220);
    if (!text || notes[group].some(n => n.text === text)) return;
    const entries = notes[group];
    if (group==="Goal" && entries.length) return;
    entries.push({number,text});
    // Keep an early invariant and rotate newer observations independently.
    if (entries.length>weights[group]) entries.splice(group==="Worker" ? 0 : 1,1);
  }
  for (const group of groups)
    for (const {number,text} of previous?.[group] ?? []) remember(group,number,text);
  const callNames = new Map();
  for (let i=start;i<end;i++) {
    const message = messages[i], number = offset+i+1;
    if (message.sideQuestion) continue;
    const dialogue = message.role === "user" || message.role === "assistant";
    const body = dialogue && typeof message.content === "string" ? mapTaskLines(message.content,(_line,label,done)=>{
      const text = clean(label);
      const known = message.role==="assistant" ? matchingTask(tasks,text) : undefined;
      recordTask(tasks,{...known,text:known?.text ?? text,done,number},overflow);
      return null;
    }) : message.content;
    if (message.role !== "tool") callNames.clear();
    if (typeof body === "string" && body.trim()) {
      if (message.role === "user") remember("Goal",number,body);
      if (message.role === "assistant") remember("Result",number,body);
      if (message.role === "tool") {
        const name = callNames.get(message.tool_call_id);
        if (/^(?:Tool failed|Exit code|Command |Wrote |Replaced )/i.test(body)) remember("Result",number,body);
        else if (name==="investigate" || name==="consult_model") {
          for (const finding of workerFindings(name,body,clean)) remember("Worker",number,finding);
        } else if (name==="run_command" && body.startsWith('{"exitCode":')) {
          // The command runner returns a JSON receipt. Retain the exit status
          // and diagnostic even after the surrounding command output is archived.
          try {
            const receipt=JSON.parse(body);
            if (Number.isInteger(receipt.exitCode) || receipt.timedOut || receipt.terminationSignal) {
              const status=receipt.timedOut ? "timed out" : receipt.terminationSignal ? "signal "+receipt.terminationSignal : "exit code "+receipt.exitCode;
              remember("Check",number,"Command "+status+": "+(receipt.stderr || receipt.stdout || ""));
            }
          } catch { /* Legacy tool text may begin with an incomplete receipt. */ }
        }
      }
      if (message.role === "user" || message.role === "assistant") {
        for (const line of body.matchAll(/[^\r\n]+?(?:[.!?](?=\s|$)|(?=\r?$))/gm)) {
          if (message.role === "user" && /\b(must|never|required?|preserve|do not|only|without|avoid|keep)\b/i.test(line[0]))
            remember("Constraint",number,line[0]);
          if (/\b(decided|decision|chosen|agreed|selected|use instead)\b/i.test(line[0]) ||
              (message.role==="user" && /\b(instead|actually|correction)\b/i.test(line[0])))
            remember("Decision",number,line[0]);
          if (/\b(todo|pending|remaining|blocked|unresolved|next step|still need)\b/i.test(line[0]))
            remember("Open",number,line[0]);
        }
      }
    }
    for (const call of message.tool_calls ?? []) {
      callNames.set(call.id,call.function.name);
      let args;
      try { args = JSON.parse(call.function.arguments); } catch { /* malformed requests may be journaled */ }
      const target = typeof args?.path === "string" ? " " + args.path : "";
      remember("Action",number,call.function.name + target);
    }
  }
  if (tasks.size) notes.Checklist = Array.from(tasks.values());
  if (overflow.first) notes.checklistOverflow = overflow;
  return notes;
}

function renderChecklist(tasks, overflow, max) {
  if (!tasks?.length) return "";
  const ordered = [...tasks.filter(item=>!item.done),...tasks.filter(item=>item.done).reverse()];
  const rows = ordered.map(task=>"Task [m"+task.number+"]: ["+(task.done ? "x" : " ")+"] "+task.text);
  const all = rows.join("\n");
  if (!overflow && all.length<=max) return all;
  const sources = tasks.map(item=>item.number);
  if (overflow) sources.push(overflow.first,overflow.last);
  const notice = "More task entries in transcript m"+Math.min(...sources)+"–m"+Math.max(...sources)+".";
  const lines = [];
  let room = max - notice.length - 1;
  for (const row of rows) {
    if (row.length>room && lines.length) continue;
    if (room<Math.min(24,row.length)) break;
    const line = excerpt(row,room);
    lines.push(line);
    room -= line.length+1;
  }
  if (notice.length<=max) lines.push(notice);
  return lines.join("\n");
}

export function renderNotes(notes, max) {
  const rows = [];
  // Give each category one line before spending the rest on alternatives.
  for (let depth=0;depth<4;depth++) for (const group of groups) {
    const entries = notes[group] ?? [];
    const item = depth===0 ? entries[0] : entries[entries.length-depth];
    if (depth>=entries.length || !item) continue;
    rows.push(group+" [m"+item.number+"]: "+item.text);
  }
  const noteSize = rows.reduce((total,row)=>total+row.length+1,0);
  const checklist = renderChecklist(notes.Checklist,notes.checklistOverflow,max-Math.min(Math.floor(max/2),noteSize));
  if (!rows.length) return checklist;
  const available = max - (checklist ? checklist.length+1 : 0);
  const lineLimit = Math.max(36,Math.floor(available/Math.min(rows.length,groups.length))-1);
  const lines = [];
  let size = 0;
  for (const row of rows) {
    const line = excerpt(row,lineLimit);
    if (size+line.length+1>available) break;
    lines.push(line);
    size+=line.length+1;
  }
  if (checklist) lines.push(checklist);
  return lines.join("\n");
}
