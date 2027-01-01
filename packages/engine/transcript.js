import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { accountCall, readProviderUsage } from "./accounting.js";
import { outsideWorkspace } from "./private-directory.js";
import { insertImportedSession, readManifest, renamedConversationTitle } from "./sessions.js";
import { terminalTurnsByIndex, visibleMessages } from "./history.js";

const limit = 32 * 1024 * 1024;
const money = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
const counted = v => Number.isSafeInteger(v) && v >= 0;
const nativeMarkdown = Symbol("native Markdown");
const textBlock = value => typeof value === "string" ? value : Array.isArray(value)
  ? value.filter(part => part?.type === "text" && typeof part.text === "string").map(part=>part.text).join("\n") : "";

function startsTurn(row) {
  return row.role==="user" && !row.steering && !row.sideQuestion;
}

// Derive display turns from visible prompts rather than raw tool events. Keep
// bounded excerpts in the renderer and revalidate the revision before sharing.
export async function inspectConversation(home,{workspace,sessionId}) {
  const manifest=await readManifest(home,workspace,sessionId);
  const turns=[];
  let reply="";
  for await (const row of visibleMessages(home,manifest,undefined,undefined,terminalTurnsByIndex(manifest))) {
    if (startsTurn(row)) {
      turns.push({prompt:row.text.trim().slice(0,240),reply});
      reply="";
    } else if (!reply && row.role==="assistant") reply=row.text.trim().slice(0,240);
  }
  return {turns:turns.reverse(),revision:manifest.updatedAt};
}

// Invisible, per-document turn boundaries keep Markdown headings and even
// unfinished code fences inside a message unambiguous during a later import.
export async function exportConversation(home,{workspace,sessionId,title,throughIndex,includeSource=false,clean=false,range}) {
  const manifest=await readManifest(home,workspace,sessionId);
  if (throughIndex !== undefined && (!Number.isSafeInteger(throughIndex) || !Number.isSafeInteger(throughIndex+1) || throughIndex<0))
    throw Error("Choose a saved message to export.");
  if (range && (!Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || range.from<1 ||
      range.to<range.from || range.revision!==manifest.updatedAt || throughIndex!==undefined))
    throw Error("The shared selection changed. Reopen Share and choose the turns again.");
  const displayTitle=title || await renamedConversationTitle(home,workspace,sessionId) || manifest.title || "Conversation";
  const heading=displayTitle.replace(/[\r\n]+/g," ").slice(0,160);
  const id=randomUUID(), boundary=clean ? "\n\n" : "\n\n<!-- codefactory-turn "+id+" -->\n\n";
  const source="codefactory://chat/"+sessionId+(throughIndex === undefined ? "" : "/"+throughIndex);
  const header="# "+heading+(clean ? "" : "\n<!-- CodeFactory transcript "+id+" -->")+
    (includeSource ? "\n\n[CodeFactory source]("+source+")" : "");
  const turns=[], starts=[];
  let bytes=Buffer.byteLength(header)+1;
  for await (const row of visibleMessages(home,manifest,throughIndex === undefined ? undefined : throughIndex+1,undefined,terminalTurnsByIndex(manifest))) {
    if (throughIndex !== undefined && !turns.length && (row.index !== throughIndex || row.role !== "user" || row.sideQuestion || row.steering))
      throw Error("The selected restart message is unavailable.");
    const speaker=row.role==="user" ? "User" : "Assistant";
    const qualifier=row.sideQuestion ? " (side question)" : row.steering ? " (steering)" : "";
    const section=boundary+"## "+speaker+qualifier+"\n\n"+row.text;
    bytes+=Buffer.byteLength(section);
    if (bytes>limit) throw Error("The conversation exceeds the 32 MiB transcript limit.");
    turns.push(section);
    if (range && startsTurn(row)) starts.push(turns.length);
  }
  if (!turns.length) throw Error("This conversation has no messages to export.");
  if (range) {
    if (range.to>starts.length) throw Error("Choose a turn in this conversation.");
    return header+turns.slice(starts[starts.length-range.to-1] || 0,starts[starts.length-range.from]).reverse().join("")+"\n";
  }
  return header+turns.reverse().join("")+"\n";
}

function readCodeFactoryMarkdown(raw) {
  const header=/^# ([^\r\n]*)\r?\n<!-- CodeFactory transcript ([a-f0-9-]{36}) -->/.exec(raw);
  if (!header) return;
  // Match whole pairs of line endings so a literal CR at the end of a
  // message remains part of its content in an LF document.
  const boundary=new RegExp("(?:\\r\\n\\r\\n|\\n\\n)<!-- codefactory-turn "+header[2]+" -->\\r?\\n\\r?\\n","g");
  const finalNewline=header[0].includes("\r\n") ? /\r?\n$/ : /\n$/;
  const [prefix,...sections]=raw.slice(header[0].length).replace(finalNewline,"").split(boundary);
  const sourcePrefix=/^\r?\n\r?\n\[CodeFactory source\]\(codefactory:\/\/chat\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\/(?:0|[1-9]\d*))?\)$/i;
  if ((prefix && !sourcePrefix.test(prefix)) || !sections.length) return;
  const messages=[];
  for (const section of sections) {
    const speaker=/^## (User|Assistant)(?: \((side question|steering)\))?\r?\n\r?\n/.exec(section);
    if (!speaker) return;
    messages.push({role:speaker[1].toLowerCase(),content:section.slice(speaker[0].length),
      ...(speaker[2]==="side question" && {sideQuestion:true}),...(speaker[2]==="steering" && {steering:true})});
  }
  return {title:header[1],messages,[nativeMarkdown]:true};
}

function fromMarkdown(raw,aliases) {
  const exported=readCodeFactoryMarkdown(raw);
  if (exported) return exported;
  const rows = [], sections = new Map([["you","user"],["user","user"],["assistant","assistant"],["agent","assistant"],
    ...aliases.map(name=>[name.toLowerCase(),"assistant"]),["activity",null],["error",null],["thinking",null]]);
  let title, role, content = [], fence, started = false;
  const metrics={};
  const unknownHeadings=new Set();
  const flush = () => { if (role && content.join("\n").trim()) rows.push({role,content:content.join("\n").trim()}); content=[]; };
  for (const line of raw.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (fence) {
        if (marker[1][0] === fence[0] && marker[1].length>=fence.length && !marker[2].trim()) fence=undefined;
      } else if (marker[1][0] === "~" || !marker[2].includes("`")) {
        // A backtick fence cannot have backticks in its info string.
        fence=marker[1];
      }
    }
    const heading = !fence && /^##\s+(.+?)\s*$/.exec(line);
    if (heading && sections.has(heading[1].toLowerCase())) {
      flush(); role=sections.get(heading[1].toLowerCase()); started=true;
    } else if (started) { if (heading) unknownHeadings.add(heading[1]); content.push(line); }
    else {
      title ??= /^#\s+(.+)/.exec(line)?.[1];
      const m = /^\|\s*\*\*Cost\*\*\s*\|\s*\$([\d.]+)\s*\|/i.exec(line);
      if (m && money(Number(m[1]))) metrics.cost=Number(m[1]);
      const exporter=/^\|\s*\*\*Exported by\*\*\s*\|\s*([^|]{1,80})\s*\|/i.exec(line);
      if (exporter && !sections.has(exporter[1].trim().toLowerCase())) sections.set(exporter[1].trim().toLowerCase(),"assistant");
      const tokens=/^\|\s*\*\*(Tokens in|Tokens out|Cache reads|Cache writes)\*\*\s*\|\s*([\d,]+)\s*\|/i.exec(line);
      if (tokens) metrics[{"tokens in":"inputTokens","tokens out":"outputTokens","cache reads":"cacheReadTokens","cache writes":"cacheWriteTokens"}[tokens[1].toLowerCase()]]=Number(tokens[2].replaceAll(",",""));
    }
  }
  flush();
  const aggregate=metricEntry(metrics);
  return {title,messages:rows,...(aggregate&&{ledger:[{...aggregate,kind:"import-total"}],partialCostHistory:true}),
    possibleSpeakers: !rows.some(row=>row.role==="assistant") ? [...unknownHeadings] : []};
}

function metricEntry(metrics) {
  if (!metrics || typeof metrics !== "object") return null;
  const usage = {...readProviderUsage(metrics,"USD")};
  for (const [to, keys] of Object.entries({inputTokens:["inputTokens","tokensIn"],outputTokens:["outputTokens","tokensOut"],
    totalTokens:["totalTokens"],cachedInputTokens:["cachedInputTokens","cacheReadTokens","cacheReads"],cacheWriteTokens:["cacheWriteTokens","cacheWrites"]})) {
    const key = keys.find(k=>counted(metrics[k]));
    if (key) usage[to]=metrics[key];
  }
  return Object.keys(usage).length ? accountCall({kind:"import",usage}) : null;
}

function importedLedger(rows) {
  return rows.map(row=>{
    let usage = row?.usage;
    if (counted(usage?.cacheReadTokens) && !counted(usage.cachedInputTokens))
      usage = {...usage,cachedInputTokens:usage.cacheReadTokens};
    const kind=["classification","compaction","completion","import-total"].includes(row?.kind)?row.kind:"import";
    const entry = accountCall({kind,usage,status:row?.status==="failed"?"failed":"success",
      model:typeof row?.model==="string"?row.model.slice(0,200):undefined,durationMs:row?.durationMs});
    const cost=row?.cost;
    if (["measured","estimated"].includes(cost?.source) && money(cost.amount) &&
        typeof cost.currency==="string" && /^[a-z]{3}$/i.test(cost.currency))
      entry.cost = {source:cost.source,amount:cost.amount,currency:cost.currency.toUpperCase()};
    return entry;
  });
}

function normalize(document) {
  const input = Array.isArray(document) ? document : document?.messages;
  if (!Array.isArray(input)) throw new Error("Choose a supported conversation transcript.");
  const messages=[], ledger=[];
  const excluded=new Set(Array.isArray(document.offTheRecordMessageIndices)?document.offTheRecordMessageIndices:[]);
  let skipped=0, assistantTurns=0, meteredTurns=0;
  for (let i=0;i<input.length;i++) {
    const row=input[i];
    if (!row || row.partial === true || excluded.has(i)) { skipped++; continue; }
    let role=row.role, content=textBlock(row.content ?? row.text);
    if (row.type === "say") {
      if (row.say === "api_req_started") {
        try { const entry=metricEntry(JSON.parse(row.text)); if(entry) ledger.push(entry); } catch { /* Incomplete activity. */ }
      }
      role=["task","user_feedback","user_feedback_diff"].includes(row.say)?"user":["text","completion_result"].includes(row.say)?"assistant":null;
    }
    if (role==="assistant") {
      const metric = metricEntry(row.metrics);
      if (metric) { ledger.push(metric); meteredTurns++; }
    }
    if (!["user","assistant"].includes(role) || !(document[nativeMarkdown] ? content.length : content.trim())) { skipped++; continue; }
    if (role==="assistant") assistantTurns++;
    messages.push({role,content,...(row.sideQuestion===true && {sideQuestion:true}),
      ...(role==="user" && row.steering===true && {steering:true})});
  }
  if (!messages.length) throw new Error("The transcript has no visible user or assistant messages.");
  let partialCostHistory=assistantTurns===0 || meteredTurns<assistantTurns;
  if (Array.isArray(document.ledger)) {
    ledger.splice(0,ledger.length,...importedLedger(document.ledger));
    partialCostHistory=document.partialCostHistory===true || (!ledger.length && assistantTurns>0);
  } else if (money(document.totalCost) && ledger.every(entry=>entry.cost.source==="unknown")) {
    ledger.push({...metricEntry({cost:document.totalCost}),kind:"import-total"});
  }
  const title=(typeof document.title==="string" && document.title.trim()) || messages.find(m=>m.role==="user")?.content || messages[0].content;
  return {record:{title:title.slice(0,160),messages,ledger,partialCostHistory,outcome:"complete"},skipped};
}

async function load(file,config,speaker) {
  if (typeof file !== "string" || !file) throw new Error("Choose a transcript file.");
  const handle = await fs.open(file,"r");
  let bytes;
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.size>limit) throw new Error("Choose a transcript file of 32 MiB or less.");
    bytes=Buffer.alloc(stat.size);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw new Error("Transcript changed during import.");
      offset+=bytesRead;
    }
    if ((await handle.stat()).size !== stat.size) throw new Error("Transcript changed during import.");
  } finally { await handle.close(); }
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  const markdown=/\.(md|markdown)$/i.test(file) || /^\s*#/.test(raw);
  let data;
  if (markdown) data=fromMarkdown(raw,[...(config.importing?.assistantHeadings || []),...(speaker?[speaker]:[])]);
  else {
    try {
      data=JSON.parse(raw);
      // One JSONL message is also a complete JSON document.
      if (data && !Array.isArray(data.messages) && !Array.isArray(data.tasks) &&
          (typeof data.role==="string" || data.type==="say")) data=[data];
    }
    catch {
      try { data=raw.split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line)); }
      catch { throw new Error("Could not read the conversation format."); }
    }
  }
  return {data,markdown,key:createHash("sha256").update(bytes).digest("hex")};
}

export async function importConversation(home,config,{workspace,file,task,speaker,preview=false},preferencesHome=home) {
  const {data,markdown,key}=await load(file,config,speaker);
  const tasks=Array.isArray(data?.tasks) ? data.tasks : [data];
  if (!tasks.length || tasks.length>10000) throw new Error("Choose a file containing conversations.");
  // Keep explicit IDs addressable even when another task's positional fallback
  // or repeated ID matches. Generated IDs also appear in the CLI's --list.
  const explicitIds=new Set(tasks.filter(item=>item?.id!=null).map(item=>String(item.id)));
  const assigned=new Set();
  let nextId=tasks.length;
  const choices=tasks.map((item,i)=>{
    let id=String(item?.id ?? i);
    if (assigned.has(id) || (item?.id==null && explicitIds.has(id))) {
      do { id=String(nextId++); } while (explicitIds.has(id));
    }
    assigned.add(id);
    return {id,title:String(item?.title || "Conversation "+(i+1)).slice(0,160)};
  });
  if (preview) return {choices,possibleSpeakers:data?.possibleSpeakers || []};
  // Markdown candidates remain only when the parser still cannot identify an assistant.
  if (data?.possibleSpeakers?.length && (markdown || !speaker))
    throw new Error("Choose a listed assistant heading with --speaker or configure importing.assistantHeadings.");
  if (tasks.length>1 && task===undefined) throw new Error("Select a conversation from this file using its task ID.");
  const index=task===undefined ? 0 : choices.findIndex(item=>item.id===String(task));
  if (index<0) throw new Error("Selected conversation was not found.");
  const {record,skipped}=normalize(tasks[index]);
  // Avoid creating private conversation files in the selected project.
  await outsideWorkspace(path.join(home,"sessions"),workspace);
  const result=await insertImportedSession(home,workspace,key+"#"+index+"#"+createHash("sha256").update(JSON.stringify(record.messages)).digest("hex"),record,preferencesHome);
  return {...result,title:record.title,messageCount:record.messages.length,skipped,partialCostHistory:record.partialCostHistory};
}
