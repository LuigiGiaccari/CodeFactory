import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { outsideWorkspace } from "./private-directory.js";
import { accumulateCosts, inferenceModel, inferenceUsage, inferenceCause, matchesInferenceCause } from "./accounting.js";
import { visibleReplyText } from "./visible-reply.js";

// Seal append-only prefixes before replacing the small journal manifest.
// Linked manifests in another workspace retain access through the private home.
const recordsPerPart = 128;
const bytesPerPart = 512 * 1024;
const digest = data => createHash("sha256").update(data).digest("hex");
const partFile = (home, hash) => path.join(home, "history-parts", hash.slice(0, 2), hash + ".json");

async function storePart(home,workspace,records) {
  const data = JSON.stringify(records);
  const hash = digest(data), file = partFile(home,hash);
  await outsideWorkspace(path.dirname(file),workspace);
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp,data,{mode:0o600,flag:"wx",flush:true});
    try { await fs.link(tmp,file); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (digest(await fs.readFile(file)) !== hash) throw Error("Stored conversation segment differs from its manifest.");
    }
  } finally { await fs.rm(tmp,{force:true}); }
  return {hash,count:records.length};
}

function descriptors(manifest,key) {
  const parts = manifest.historyParts?.[key] ?? [];
  if (!Array.isArray(parts) || !parts.every(part => /^[a-f0-9]{64}$/.test(part?.hash) &&
      Number.isInteger(part.count) && part.count > 0 && part.count <= recordsPerPart))
    throw Error("Invalid conversation segment index.");
  return parts;
}

async function readPart(home,part) {
  if (!/^[a-f0-9]{64}$/.test(part?.hash)) throw Error("Invalid conversation segment hash.");
  const data = await fs.readFile(partFile(home,part.hash));
  if (digest(data) !== part.hash) throw Error("Stored conversation segment differs from its manifest.");
  const records = JSON.parse(data);
  if (!Array.isArray(records) || records.length !== part.count) throw Error("Incomplete conversation segment.");
  return records;
}

export function lastMessageIndex(session) {
  return (session.messageOffset ?? 0) + session.messages.length - 1;
}

export async function saveSubagent(home,root,session,start,agent,messages) {
  const part = await storePart(home,root,[messages]);
  const turns = session.subagentTurns ??= {};
  (turns[start] ??= []).push({...agent,part});
}

export async function subagentConversation(home,manifest,start,id) {
  const agent = Number.isSafeInteger(start) && manifest.subagentTurns?.[start]?.find(item=>item.id===id);
  if (!agent) throw Error("This sub-agent conversation is unavailable.");
  const [messages] = await readPart(home,agent.part);
  return messages;
}

// Keep review evidence out of model context and the frequently rewritten
// manifest. Forked histories share the immutable proof with their parent.
export async function saveTurnWork(home,root,session,work) {
  if (!work.files.length && !work.commands.length && !work.timeline?.length) return;
  if (work.timeline?.length) work.elapsedMs = session.restartTurns.at(-1)?.metrics?.elapsedMs;
  const index=lastMessageIndex(session);
  const part=await storePart(home,root,[work]);
  session.restartTurns.at(-1).work={index,part,bytes:Buffer.byteLength(JSON.stringify(work)),
    paths:work.files.map(file=>file.path)};
  return {replyIndex:index,work};
}

// Turn labels count user prompts, including imported prompts and turns before
// work summaries existed. A raw journal index also counts tool calls and replies.
export async function changedFilesInChat(home,manifest,signal) {
  const marks = new Map((manifest.restartTurns ?? []).filter(mark=>mark.work).map(mark=>[mark.start,mark.work]));
  const files = new Map();
  if (!marks.size) return [];
  let start = 0, number = 0;
  for (const part of [...descriptors(manifest,"messages"),null]) {
    signal?.throwIfAborted();
    if (part?.hasUser === false) { start += part.count; continue; }
    const messages = part ? await readPart(home,part) : manifest.messages;
    for (const message of messages) {
      const index = start++;
      if (message.role !== "user" || message.sideQuestion || message.steering) continue;
      number++;
      const work = marks.get(index);
      if (!work) continue;
      // Older records keep paths only inside the immutable turn evidence.
      const paths = work.paths ?? (await readPart(home,work.part))[0].files.map(file=>file.path);
      for (const path of paths) {
        const key = process.platform === "win32" ? path.toLowerCase() : path;
        if (!files.has(key)) files.set(key,{path,turns:[]});
        files.get(key).turns.push({start:index,number});
      }
    }
  }
  return [...files.values()].sort((a,b)=>a.path.localeCompare(b.path));
}

export async function recordedFileAtTurn(home,manifest,start,path) {
  const mark = manifest.restartTurns?.find(turn=>turn.start === start);
  if (!Number.isSafeInteger(start) || typeof path !== "string" || !mark?.work)
    throw Error("This recorded change is unavailable.");
  const [work] = await readPart(home,mark.work.part);
  const file = work.files.find(file=>process.platform === "win32" ?
    file.path.toLowerCase() === path.toLowerCase() : file.path === path);
  if (!file) throw Error("This file did not change at the selected turn.");
  return file;
}

const partCount = parts => parts.reduce((count,part) => count + part.count,0);

export function inferenceMetric(order) {
  if (order === "duration") return call => call.durationMs;
  if (order === "tokens") return call => call.usage?.totalTokens ?? call.usage?.inputTokens + call.usage?.outputTokens;
  if (/^cost:[A-Z]{3}$/.test(order)) {
    const currency = order.slice(5);
    return call => call.cost.currency === currency ? call.cost.amount : null;
  }
  throw Error("Choose a valid inference order.");
}

// Keep a bounded page while scanning the ledger. The original upper bound
// excludes later appends, and the absolute call index breaks ties across pages.
function rankedPage(order, cursor, upper) {
  const metric = inferenceMetric(order), rows = [], preceding = [];
  const limit = 10;
  // A direct jump knows the target's score and index. Keep at most one
  // page on either side while counting its rank, even across tied scores.
  const seek = cursor?.seek === true, reverse = cursor?.reverse === true;
  let count = 0, higher = 0;
  function retain(list,score,call,ascending) {
    const position = list.findIndex(row => ascending ? row.score > score ||
      (row.score === score && row.call.index > call.index) : row.score < score);
    if (position === -1 && list.length === limit) return;
    list.splice(position === -1 ? list.length : position,0,{score,call});
    if (list.length > limit) list.pop();
  }
  if (cursor !== undefined && (!Number.isFinite(cursor?.score) || !Number.isSafeInteger(cursor?.index) ||
      cursor.index < 1 || cursor.index > upper)) throw Error("Choose a valid inference history cursor.");
  return {
    add(call) {
      const score = metric(call);
      if (!Number.isFinite(score)) return;
      count++;
      if (cursor && (score > cursor.score || (score === cursor.score && call.index > cursor.index))) {
        higher++;
        if (seek || reverse) retain(preceding,score,call,true);
      } else if (cursor && !seek && score === cursor.score && call.index === cursor.index) {
        if (!reverse) higher++;
      } else if (!reverse) retain(rows,score,call,false);
    },
    result() {
      const prefix=reverse ? preceding.length : seek ? higher%limit : 0;
      const page=preceding.slice(0,prefix).reverse().concat(rows.slice(0,limit-prefix));
      const rankStart=higher-prefix+1;
      const boundary=row=>({upper,score:row.score,index:row.call.index});
      const before=page.length && rankStart+page.length<=count ? boundary(page.at(-1)) : null;
      const rankPrevious=page.length && rankStart>1 ? {...boundary(page[0]),reverse:true} : null;
      return {inferences:page.map(row=>row.call),before,rankedCount:count,rankStart,rankPrevious};
    }
  };
}

// Accumulate the same recorded calls as the filtered export while scanning
// the journal. Keep the page, currency subtotals and duration counts for an exact median.
function inferenceTotals(order) {
  const score=order && inferenceMetric(order);
  const costs=new Map(), durations=new Map();
  let durationMs=0, timed=0;
  const totals={calls:0,failed:0,tokens:0,missingTokens:0,unpriced:0};
  return {
    add(call) {
      if (score && !Number.isFinite(score(call))) return;
      totals.calls++;
      if (Number.isFinite(call.durationMs) && call.durationMs>=0) {
        durations.set(call.durationMs,(durations.get(call.durationMs) || 0)+1);
        durationMs+=call.durationMs;
        timed++;
      }
      if (call.status==="failed") totals.failed++;
      const tokens=call.usage?.totalTokens ?? call.usage?.inputTokens+call.usage?.outputTokens;
      if (Number.isFinite(tokens)) totals.tokens+=tokens;
      else totals.missingTokens++;
      const {amount,currency,source}=call.cost;
      if (!Number.isFinite(amount)) {totals.unpriced++;return;}
      const row=costs.get(currency) || {currency,amount:0,estimated:false};
      row.amount+=amount;
      row.estimated ||= source==="estimated";
      costs.set(currency,row);
    },
    result() {
      let median, count=0, lower;
      for (const ms of [...durations.keys()].sort((a,b)=>a-b)) {
        count+=durations.get(ms);
        if (count>=timed/2) lower??=ms;
        if (count>timed/2) { median=(lower+ms)/2;break; }
      }
      return {...totals,costs:[...costs.values()],durationMs,medianMs:median,missingDuration:totals.calls-timed};
    }
  };
}

export async function inferencePage(home,manifest,before,failures,model=failures?.model,order,includeTotals=false,cause) {
  const parts = descriptors(manifest,"ledger"), tail = manifest.ledger ?? [];
  let end = partCount(parts) + tail.length;
  const ledgerSize=end;
  const upper = before === undefined ? end : order ? before?.upper : before;
  if (!Number.isSafeInteger(upper) || upper < 0 || upper > end) throw Error("Choose a valid inference history cursor.");
  const ranking = order && rankedPage(order,before,upper);
  const totals=includeTotals && (ranking || failures || model!==undefined) ? inferenceTotals(order) : null;
  const groups=totals && failures ? new Map() : null;
  let next;
  const lower = ranking || failures || model !== undefined ? 0 : Math.max(0,upper - 100), inferences = [];
  for (let i=parts.length;i>=0 && end>lower;i--) {
    const part = parts[i], start = end - (part?.count ?? tail.length);
    const skipModel = model !== undefined && Array.isArray(part?.models) && !part.models.includes(model);
    if ((totals || start < upper) && !skipModel && !(failures && part?.hasFailures === false)) {
      const entries = part ? await readPart(home,part) : tail;
      for (let j=(totals ? end : Math.min(end,upper))-1;j>=Math.max(lower,start);j--) {
        const entry = entries[j-start];
        if (entry.kind === "import-total") continue;
        if (failures && entry.status !== "failed") continue;
        if (model !== undefined && inferenceModel(entry) !== model) continue;
        const call=inferenceUsage(entry,j+1);
        if (groups) {
          const key=inferenceCause(call);
          if (!groups.has(key)) groups.set(key,inferenceTotals(order));
          groups.get(key).add(call);
        }
        if (!matchesInferenceCause(call,cause)) continue;
        totals?.add(call);
        if (j>=upper) continue;
        if (ranking) {
          ranking.add(call);
          continue;
        }
        if (inferences.length === 100) {
          // The next page includes this older matching call, even across a long gap.
          if (!totals) return {inferences:inferences.reverse(),before:j+1};
          next??=j+1;
          continue;
        }
        inferences.push(call);
      }
    }
    end = start;
  }
  const page=ranking ? ranking.result() : {inferences:inferences.reverse(),before:next || lower || null};
  return {ledgerSize,...page,...(totals && {matchingTotals:totals.result()}),
    ...(groups && {failureGroups:Array.from(groups,([key,group])=>({key,...group.result()}))})};
}

function visibleText(row) {
  return (row?.role === "assistant" || row?.role === "user") && typeof row.content === "string" && row.content.length > 0;
}

function savedPrompt(entry,turn) {
  const text=turn?.draft ?? entry.text;
  const length=(turn?.attachments ?? entry.attachments)?.promptLength;
  return Number.isSafeInteger(length) && length>=0 ? text.slice(0,length) : text;
}

export async function conversationDialogue(home,manifest,before,signal) {
  const turns = new Map((manifest.restartTurns ?? []).map(turn=>[turn.start,turn]));
  const messages = [];
  let cursor = null;
  for await (const entry of visibleMessages(home,manifest,before,signal)) {
    if (entry.thinking || entry.sideQuestion) continue;
    if (messages.length === 8) { cursor = messages.at(-1).index; break; }
    const value = entry.role === "user" ? savedPrompt(entry,turns.get(entry.index)) : entry.text;
    messages.push({index:entry.index,role:entry.role,text:value.slice(0,2400),...(value.length>2400 && {truncated:true})});
  }
  return {messages:messages.reverse(),before:cursor};
}

// Match visible prompt and reply indexes to the same chronological turn number.
// Most sealed segments have a prompt count and need no disk read.
export async function journalTurns(home,manifest,indexes,signal) {
  const wanted=new Set(indexes), numbers=new Map();
  const sorted=[...wanted].sort((a,b)=>a-b);
  let start=0, number=0, i=0;
  for (const part of [...descriptors(manifest,"messages"),null]) {
    if (i===sorted.length) break;
    signal?.throwIfAborted();
    if (part && start+part.count<=sorted[i] && (part.hasUser===false || Number.isSafeInteger(part.promptCount))) {
      number+=part.promptCount || 0;
      start+=part.count;
      continue;
    }
    const entries=part ? await readPart(home,part) : manifest.messages;
    for (const row of entries) {
      if (row.role==="user" && visibleText(row)) number++;
      if (sorted[i]===start) {
        numbers.set(start,number);
        if (++i===sorted.length) break;
      }
      start++;
    }
  }
  return indexes.map(index=>numbers.get(index));
}

// Page through sent prompts independently of the visible transcript. Bound both
// the number of entries and the text transferred from long conversations.
export async function promptHistory(home,manifest,before,replyQuery,wholeWord=false,allWords=false,across=false) {
  const turns=new Map((manifest.restartTurns ?? []).map(turn=>[turn.start,turn]));
  const prompts=[], messageIndexes=[];
  const term=typeof replyQuery==="string" && replyQuery.length<=512 ? replyQuery.trim().toLowerCase() : "";
  const word="[\\p{L}\\p{M}\\p{N}_]";
  const words=allWords ? [...new Set(term.split(/\s+/))] : [term];
  const patterns=wholeWord ? words.map(value=>new RegExp("(?<!"+word+")"+value.replace(/[.*+?^\$\{\}()|[\]\\]/g,"\\$&")+"(?!"+word+")","iu")) : undefined;
  const replySnippets=[];
  let splitMatches=0;
  const page=async cursor=>{
    return {prompts,messageIndexes,before:cursor,...(term && {replyQuery,replySnippets,replyBefore:before,...(splitMatches && {splitMatches}),...(across && {across}),...(wholeWord && {wholeWord}),...(allWords && {allWords})}),
      promptNumbers:await journalTurns(home,manifest,messageIndexes)};
  };
  let length=0, cursor, reply="";
  for await (const entry of visibleMessages(home,manifest,before)) {
    if (entry.role!=="user") {
      // Reverse traversal leaves the first visible answer after this prompt.
      if (term && !entry.thinking) reply=entry.text;
      continue;
    }
    const text=savedPrompt(entry,turns.get(entry.index));
    if (!text.trim() || text.length>200000) { reply=""; continue; }
    if (prompts.length===20 || prompts.length && length+text.length>200000) return page(cursor);
    if (term) {
      // A split match may use the paired prompt, never a different turn.
      const lower=!wholeWord && reply.toLowerCase();
      const positions=patterns ? patterns.map(pattern=>reply.search(pattern)) : words.map(word=>lower.indexOf(word));
      let at=Math.min(...positions);
      if (at<0 && allWords && words.length>1) {
        const prompt=text.toLowerCase();
        if (positions.every((p,i)=>p>=0 || (patterns ? patterns[i].test(text) : prompt.includes(words[i])))) {
          const hits=positions.filter(p=>p>=0);
          if (hits.length) {
            if (across) at=Math.min(...hits);
            else splitMatches++;
          }
        }
      }
      const prefix=at>32 ? reply.slice(at-32,at).replace(/^\S*\s+/,"") : at>0 ? reply.slice(0,at) : "";
      let snippet=at<0 ? "" : prefix+reply.slice(at,at+term.length+160);
      if (at>=0 && allWords) {
        let end=at+term.length+160;
        for (const pos of positions.filter(pos=>pos>=end).sort((a,b)=>a-b)) {
          if (pos<end) continue;
          snippet+=" … "+reply.slice(Math.max(end,pos-24),pos+term.length+32);
          end=pos+term.length+32;
        }
      }
      replySnippets.push(snippet);
      reply="";
    }
    prompts.push(text);
    messageIndexes.push(entry.index);
    length+=text.length;
    cursor=entry.index;
  }
  return page(null);
}

// Use the original journal position, even for identical prompts. Read forward
// across sealed parts only until the reply or the next question.
export async function promptExchange(home,manifest,index,includeIndex=false) {
  if (!Number.isSafeInteger(index) || index<0) throw Error("Choose a saved prompt.");
  let end=0, prompt;
  for (const part of [...descriptors(manifest,"messages"),null]) {
    const start=end;
    end+=part?.count ?? manifest.messages.length;
    if (end<=index || part?.hasVisibleText===false) continue;
    const rows=part ? await readPart(home,part) : manifest.messages;
    for (let i=Math.max(start,index);i<end;i++) {
      const row=rows[i-start];
      if (i===index && row.role==="user" && visibleText(row)) {
        const turn=manifest.restartTurns?.find(mark=>mark.start===index);
        prompt=savedPrompt({text:row.content,attachments:row.sideQuestion && row.attachments},turn);
        if (!prompt.trim() || prompt.length>200000) throw Error("Choose a saved prompt.");
        continue;
      }
      if (!prompt) throw Error("Choose a saved prompt.");
      if (row.role==="user") return {prompt};
      if (row.role!=="assistant" || row.tool_calls?.length || !visibleText(row)) continue;
      const reply=visibleReplyText(row.content);
      if (reply) return {prompt,reply:reply.slice(0,200000),truncated:reply.length>200000,...(includeIndex && {replyIndex:i})};
    }
  }
  if (!prompt) throw Error("Choose a saved prompt.");
  return {prompt};
}

// Read the opening prompt even when it has scrolled out of the loaded history.
export async function openingPrompt(home,manifest) {
  let start=0;
  for (const part of [...descriptors(manifest,"messages"),null]) {
    if (part?.hasUser===false) { start+=part.count; continue; }
    const rows=part ? await readPart(home,part) : manifest.messages;
    const index=rows.findIndex(row=>row.role==="user" && !row.sideQuestion && !row.steering && visibleText(row));
    if (index!==-1) {
      const turn=manifest.restartTurns?.find(mark=>mark.start===start+index);
      const prompt=savedPrompt({text:rows[index].content},turn);
      if (!prompt) throw Error("The opening message has no prompt text to copy.");
      return prompt;
    }
    start+=rows.length;
  }
  throw Error("This conversation has no opening prompt to copy.");
}

// Keep the newest evidence plus both sides of the latest exchange, even when
// their message numbers are separated by many segments of raw tool output.
export async function suggestionEntries(session,followup,signal,home) {
  const parts=descriptors(session,"messages");
  const recent=[], dialogue=new Map();
  let openingRows;
  let end=(session.messageOffset ?? 0)+partCount(parts)+session.messages.length;
  for (let i=parts.length;i>=0;i--) {
    signal?.throwIfAborted();
    const part=parts[i], start=end-(part?.count ?? session.messages.length);
    end=start;
    const enough=recent.length===16;
    if (enough && dialogue.size===2) break;
    if ((enough || followup) && part?.hasVisibleText===false) continue;
    if (enough && (dialogue.has("user") || part?.hasUser===false) &&
        (dialogue.has("assistant") || part?.hasAssistantText===false)) continue;
    const rows=part ? await readPart(home,part) : session.messages;
    if (i===0) openingRows=rows;
    for (let j=rows.length-1;j>=0;j--) {
      if (signal && rows.length>recordsPerPart && j%512===0) { await yieldToIO(); signal.throwIfAborted(); }
      if (rows[j].sideQuestion) continue;
      const {role,content}=rows[j];
      if (typeof content!=="string" || !content) continue;
      const visible=role==="user" || role==="assistant";
      if (followup && !visible) continue;
      const text = role === "assistant" ? visibleReplyText(content) : content;
      if (!text) continue;
      const entry={message:start+j+1,role,content:text};
      if (recent.length<16) recent.push(entry);
      if (visible && !dialogue.has(role)) dialogue.set(role,entry);
      if (recent.length===16 && dialogue.size===2) break;
    }
  }
  if (!dialogue.has("user") && session.earlierUser && Number.isSafeInteger(session.earlierUserIndex))
    dialogue.set("user",{message:session.earlierUserIndex+1,role:"user",content:session.earlierUser.content});
  let firstUser;
  if (followup && !session.compaction?.evidence?.Goal?.length) {
    // At most one extra segment recovers the opening goal of an uncompacted chat.
    if (!openingRows && parts[0] && parts[0].hasUser!==false) openingRows=await readPart(home,parts[0]);
    const index=openingRows?.findIndex(row=>row.role==="user" && !row.sideQuestion && typeof row.content==="string" && row.content.trim());
    if (index>=0) firstUser={message:(session.messageOffset ?? 0)+index+1,role:"user",content:openingRows[index].content};
  }
  return {dialogue,recent,firstUser};
}

// Yield only the records shown in chat. Both paging and search use the raw
// journal index so links survive segmentation and skipped tool messages.
// Load recorded output only for an explicit command search. No tools run.
export async function* recordedCommands(home,manifest,before=Infinity,signal) {
  const turns=Array.from(terminalTurnsByIndex(manifest)).sort(([a],[b])=>b-a);
  for (const [index,turn] of turns) {
    if (!turn.work || index>=before) continue;
    signal?.throwIfAborted();
    const [work]=await readPart(home,turn.work.part);
    if (work.commands?.length) yield {index,commands:work.commands};
  }
}

export async function* visibleMessages(home,manifest,before,signal,terminalTurns,first=0) {
  const parts = descriptors(manifest,"messages");
  let end = partCount(parts) + manifest.messages.length;
  if (before === undefined) before = end;
  if (!Number.isSafeInteger(before) || before < 0 || before > end) throw Error("Choose a valid history cursor.");
  for (let i=parts.length;i>=0 && end>first;i--) {
    signal?.throwIfAborted();
    const start = end - (i === parts.length ? manifest.messages.length : parts[i].count);
    // Archive segments filled with tool output can be much larger than the
    // conversation on screen. Older descriptors have no hint and are read.
    const hidden = i < parts.length && parts[i].hasVisibleText === false;
    if (before > start && (!hidden || terminalTurns?.size)) {
      const rows = i === parts.length ? manifest.messages : hidden ? [] : await readPart(home,parts[i]);
      for (let index=Math.min(before,end)-1;index>=Math.max(start,first);index--) {
        // Legacy unsegmented journals may have no disk reads between thousands
        // of entries. Let the desktop process receive cancellation during a scan.
        if (signal && rows.length > recordsPerPart && index % 512 === 0) {
          await yieldToIO();
          signal.throwIfAborted();
        }
        const row = rows[index-start];
        const text = visibleText(row) && (row.role === "assistant" ? visibleReplyText(row.content) : row.content);
        if (text)
          yield {index,role:row.role,text,...(row.role === "assistant" && row.tool_calls?.length && {thinking:true}),
            ...(row.sideQuestion && {sideQuestion:true}),
            ...(row.steering && {steering:true}),
            ...(row.sideQuestion && row.attachments && {attachments:row.attachments}),
            ...(row.sideQuestion && row.promptStamp && {promptStamp:row.promptStamp}),
            ...(row.sideQuestion && row.sideWork && {sideWork:row.sideWork}),
            ...(row.sideQuestion && row.memoryOutcome && {memoryOutcome:row.memoryOutcome}),
            ...(row.sideQuestion && row.turnEnd && {turnEnd:row.turnEnd})};
        else if (terminalTurns?.has(index)) {
          // A turn may stop on a hidden tool result. Keep its outcome after
          // any earlier commentary, even if it made no recorded edits.
          const outcome = terminalTurns.get(index).metrics?.outcome;
          yield {index,role:"assistant",text:outcome === "cancelled" ? "Turn stopped." :
            outcome === "complete" ? "Turn finished." : "Turn failed."};
        }
      }
    }
    end = start;
  }
}

// Keep the cursor in journal coordinates. Even an old citation needs only
// the segments near its target, including segments sealed after the lookup.
export async function evidenceWindow(home,manifest,index,signal) {
  const total = partCount(descriptors(manifest,"messages")) + manifest.messages.length;
  if (!Number.isSafeInteger(index) || index < 0 || index >= total)
    throw Error("Choose a message returned by conversation search.");
  const rows = [];
  for await (const row of visibleMessages(home,manifest,Math.min(total,index+17),signal,undefined,Math.max(0,index-16))) {
    if (row.sideQuestion) continue;
    rows.push(row);
  }
  rows.reverse();
  const at = rows.findIndex(row => row.index === index);
  if (at < 0) throw Error("Choose a message returned by conversation search.");
  return rows.slice(Math.max(0,at-2),at+3);
}

function costPrefix(manifest, parts, count) {
  const checkpoint = manifest.ledgerCheckpoint;
  // Replay older checkpoints that lack failure counts, per-model totals or the
  // sources of imported costs. A zero charge may be measured or estimated.
  return checkpoint?.count === count && checkpoint.through === parts.at(-1)?.hash &&
    Array.isArray(checkpoint.costs?.models) && checkpoint.costs.tokenMix &&
    Number.isSafeInteger(checkpoint.costs.failedCalls) &&
    !checkpoint.costs.currencies.some(group => group.importedTotal && !group.importedSources) ? checkpoint.costs : undefined;
}

async function loadActiveMessages(home, manifest, parts, record) {
  // Old projections without evidence may still need the full prefix to
  // rebuild verbatim anchors. They migrate on their next compaction.
  const covered = manifest.compaction?.evidence && manifest.compaction.covered;
  let first = 0, offset = 0;
  if (Number.isSafeInteger(covered) && covered > 0) {
    while (first < parts.length && offset + parts[first].count <= covered)
      offset += parts[first++].count;
  }
  const tail = [];
  for (let i=first;i<parts.length;i++) tail.push(...await readPart(home,parts[i]));
  record.messages = tail.concat(manifest.messages);
  Object.defineProperty(record,"messageOffset",{value:offset});
  const boundary = covered - offset;
  const firstActive = record.messages.slice(boundary).find(message => !message.sideQuestion);
  if (!offset || !firstActive || firstActive.role === "user" ||
      record.messages.slice(0,boundary).some(message => message.role === "user" && !message.sideQuestion)) return;
  // A projection beginning between tool cycles also carries the original
  // user request. Older descriptors lack a user index and can be read here.
  let partStart = offset;
  for (let i=first-1;i>=0;i--) {
    const part = parts[i];
    partStart -= part.count;
    if (part.hasUser === false) continue;
    const records = await readPart(home,part);
    const index = records.findLastIndex(message => message.role === "user" && !message.sideQuestion);
    if (index >= 0) {
      Object.defineProperties(record,{
        earlierUser:{value:records[index]},earlierUserIndex:{value:partStart+index}
      });
      break;
    }
  }
}

export async function expandJournal(home,manifest,fields=["messages","ledger"],active=false) {
  if (!manifest.historyParts) return manifest;
  const {historyParts,ledgerCheckpoint,...record} = manifest;
  for (const key of fields) {
    const parts = descriptors(manifest,key);
    if (!parts.length) continue;
    if (active === "suggestion" && key === "messages") {
      // Suggestions append only accounting. Keep the unsealed tail intact for
      // the writer and fetch immutable message segments on demand for the prompt.
      Object.defineProperties(record,{
        messageOffset:{value:partCount(parts)},
        readSuggestionEntries:{value:(followup,signal)=>suggestionEntries(manifest,followup,signal,home)},
      });
      continue;
    }
    if (active && key === "messages") {
      await loadActiveMessages(home,manifest,parts,record);
      continue;
    }
    if (active && key === "ledger") {
      const count = partCount(parts), costs = costPrefix(manifest,parts,count);
      if (costs) {
        Object.defineProperties(record,{ledgerOffset:{value:count},archivedCosts:{value:costs}});
        continue;
      }
    }
    const complete = [];
    for (const part of parts) complete.push(...await readPart(home,part));
    record[key] = complete.concat(manifest[key]);
  }
  return record;
}

export async function packJournal(home,workspace,record,previous = {}) {
  const manifest = {...record};
  const historyParts = {};
  for (const key of ["messages","ledger"]) {
    const entries = record[key];
    if (!Array.isArray(entries)) continue;
    const parts = [...descriptors(previous,key)];
    const sealed = partCount(parts);
    const offset = (key === "messages" ? record.messageOffset : record.ledgerOffset) ?? 0;
    const previousCosts = key === "ledger" && costPrefix(previous,parts,sealed);
    let start = sealed - offset, size = 0;
    if (start < 0 || start > entries.length) throw Error("Cannot truncate archived history in the source conversation.");
    for (let i=start;i<entries.length;i++) {
      size += Buffer.byteLength(JSON.stringify(entries[i]));
      if (i - start + 1 < recordsPerPart && size < bytesPerPart) continue;
      // Metering saves a failed completion before routing records its fallback.
      // Keep that last row durable in the manifest until the next call or turn
      // completion. Sealing it now would freeze an incomplete failure record.
      if (key==="ledger" && record.outcome==="in_progress" && i===entries.length-1 &&
          entries[i].kind==="completion" && entries[i].failure && !entries[i].failure.fallbackDecision) break;
      const rows = entries.slice(start,i+1);
      const part = await storePart(home,workspace,rows);
      if (key === "ledger") {
        part.models=[...new Set(rows.map(inferenceModel))];
        if (!rows.some(entry=>entry.status==="failed")) part.hasFailures=false;
      }
      if (key === "messages") {
        part.hasUser = rows.some(message => message.role === "user");
        if (part.hasUser) part.promptCount=rows.filter(row=>row.role==="user" && visibleText(row)).length;
        if (!rows.some(visibleText)) part.hasVisibleText = false;
        else if (!rows.some(row=>row.role==="assistant" && visibleText(row))) part.hasAssistantText=false;
      }
      parts.push(part);
      start = i+1;
      size = 0;
    }
    if (parts.length) {
      historyParts[key] = parts;
      manifest[key] = entries.slice(start);
      if (key === "ledger") {
        const from = previousCosts ? sealed - offset : 0;
        const costs = previousCosts && from === start ? previousCosts : accumulateCosts(entries.slice(from,start),previousCosts);
        manifest.ledgerCheckpoint = {count:offset + start,through:parts.at(-1).hash,costs};
      }
    }
  }
  if (Object.keys(historyParts).length) manifest.historyParts = historyParts;
  return manifest;
}

export function terminalTurnsByIndex(manifest) {
  const terminalTurns = new Map();
  for (const turn of manifest.restartTurns ?? []) {
    if (turn.work || turn.metrics?.endedAt)
      terminalTurns.set(turn.endIndex ?? turn.work?.index ?? turn.start,turn);
  }
  return terminalTurns;
}

// Read the saved result in place. Never return a prompt, an earlier turn's
// work, or command output unless the user explicitly opens the failure.
export async function reviewResultPreview(home,manifest,updatedAt,{showOutput=false,showFiles=false,countFailures=false}={}) {
  if (!["complete","cancelled","failed"].includes(manifest.outcome) ||
      !updatedAt || (manifest.attentionAt ?? manifest.updatedAt) !== updatedAt)
    throw Error("This conversation changed. Review the latest result.");
  const turns=terminalTurnsByIndex(manifest);
  for await (const entry of visibleMessages(home,manifest,undefined,undefined,turns)) {
    if (entry.sideQuestion) continue;
    const ref=turns.get(entry.index)?.work;
    const [work]=ref ? await readPart(home,ref.part) : [];
    const text=entry.role==="assistant" && !entry.thinking ? entry.text : "";
    const preview={reply:text.slice(0,12000),truncated:text.length>12000,fileCount:work?.files.length ?? 0};
    if (showFiles) preview.files=(work?.files || []).map(({path,diffs=[]})=>({path,diffs}));
    const failures=(work?.commands || []).filter(cmd=>!cmd.cancelled && (cmd.timedOut || cmd.terminationSignal ||
      (Number.isInteger(cmd.exitCode) && cmd.exitCode!==0)));
    if (countFailures) preview.failureCount=failures.length;
    const describe=failed=>{
      const command=[failed.command,...failed.args].map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ");
      const record={command:command.length>1000 ? command.slice(0,1000)+"…" : command,
        reason:failed.timedOut ? "Timed out" : failed.terminationSignal ? "Signal "+failed.terminationSignal : "Exit "+failed.exitCode};
      if (showOutput) {
        const output=[failed.stderr,failed.stdout].filter(text=>typeof text==="string" && text.trim()).join("\n");
        record.messageIndex=entry.index;
        record.output=output.length>6000 ? output.slice(0,6000)+"\n… Open chat for more." :
          output || "No output was recorded for this command.";
      }
      return record;
    };
    if (showOutput) preview.failures=failures.map(describe);
    if (failures.length) preview.failure=preview.failures?.[0] ?? describe(failures[0]);
    return preview;
  }
  return {reply:"",truncated:false,fileCount:0};
}

export async function historyPage(home,manifest,{before,limit=50}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Error("Choose a valid history cursor and a limit between 1 and 200.");
  const entries = [];
  const promptTurns=new Map((manifest.restartTurns ?? []).filter(turn=>turn.attachments || turn.promptStamp || typeof turn.draft==="string").map(turn=>[turn.start,turn]));
  const terminalTurns = terminalTurnsByIndex(manifest);
  let pageBytes = 0;
  for await (const entry of visibleMessages(home,manifest,before,undefined,terminalTurns)) {
    const turn = terminalTurns.get(entry.index);
    const work = entry.sideWork ?? turn?.work;
    delete entry.sideWork;
    const bytes = Buffer.byteLength(entry.text) + (work?.bytes ?? 0);
    // Keep individual messages intact and first paint bounded.
    if (entries.length === limit || (entries.length && pageBytes+bytes>1024*1024)) {
      const cursor = entries.at(-1).index;
      return {entries:entries.reverse(),before:cursor};
    }
    if (work) [entry.work]=await readPart(home,work.part);
    const promptTurn=promptTurns.get(entry.index);
    if (promptTurn?.promptStamp) entry.promptStamp=promptTurn.promptStamp;
    if (promptTurn?.attachments) entry.attachments=promptTurn.attachments;
    else if (typeof promptTurn?.draft==="string" && entry.text.startsWith(promptTurn.draft))
      entry.promptLength=promptTurn.draft.length;
    const agents = manifest.subagentTurns?.[entry.index];
    if (agents?.length) entry.subagents = agents.map(({part,...summary})=>summary).sort((a,b)=>a.sequence-b.sequence);
    if (turn?.metrics?.endedAt) entry.turnEnd = {endedAt:turn.metrics.endedAt,outcome:turn.metrics.outcome};
    if (turn?.memoryOutcome) entry.memoryOutcome=turn.memoryOutcome;
    entries.push(entry);
    pageBytes += bytes;
  }
  return {entries:entries.reverse(),before:null};
}
