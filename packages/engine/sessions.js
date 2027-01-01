import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { safeCallFailure, safeFallbackDecision } from "./fallback-diagnostics.js";
import { accountCall } from "./accounting.js";
import { maxReportedFinishReasons } from "./provider-details.js";
import { openWriterLock, publishFile as publishJournal, readJson, updateFile, withFileLock } from "./private-json.js";
import { outsideWorkspace } from "./private-directory.js";
import { workspaceStorageKey } from "./workspace-storage.js";
import { readActDefaults } from "./act-permissions.js";
import { jobActions } from "./jobs.js";
import { terminal } from "./job-store.js";
import { DEFAULT_CONVERSATION_BUDGET } from "./request-insights.js";
import { expandJournal, historyPage, journalTurns, lastMessageIndex, packJournal, recordedCommands, visibleMessages } from "./history.js";

export function dataHome() {
  const native = process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
  return process.env.CODEFACTORY_HOME || path.join(native || path.join(os.homedir(), ".local", "share"), "CodeFactory");
}

async function location(home, workspace) {
  const root = await fs.realpath(workspace || process.cwd());
  if (!(await fs.stat(root)).isDirectory()) throw new Error("Choose a workspace directory.");
  const key = workspaceStorageKey(home,root);
  return { root, dir: path.join(home, "sessions", key) };
}

function recordedLineChanges(edits,sessionId) {
  let added=0, removed=0;
  for (const edit of edits || []) {
    if (edit.ownerSessionId && edit.ownerSessionId !== sessionId) continue;
    if (edit.pending || !edit.lineChanges) return;
    added+=edit.lineChanges.added;
    removed+=edit.lineChanges.removed;
  }
  return added || removed ? {added,removed} : undefined;
}

// Keep sidebar fields in the atomic header so listing never loads a transcript.
function serializeManifest({sessionId,title,updatedAt,outcome,promptDraft,firstDraftTitle,firstDraftEmpty,attentionAt,attentionHeader,replyModel,lineChanges,...body}) {
  const header = JSON.stringify({sessionId,title,updatedAt,replyModel,lineChanges:recordedLineChanges(body.checkpointEdits,sessionId),...(outcome && {outcome}),attentionHeader:true,...(attentionAt && {attentionAt}),
    ...(promptDraft && {promptDraft:true}),...(firstDraftTitle && {firstDraftTitle,...(firstDraftEmpty && {firstDraftEmpty:true})})});
  return header.slice(0,-1) + ",\n" + JSON.stringify(body).slice(1);
}

// Flush the staged contents before publishing the name a future launch will read.
function writeManifest(file,manifest) {
  return fs.writeFile(file,serializeManifest(manifest),{mode:0o600,flag:"wx",flush:true});
}

async function readSessionHeader(file, needOutcome) {
  const handle = await fs.open(file,"r");
  try {
    const buffer = Buffer.alloc(1024);
    const {bytesRead} = await handle.read(buffer,0,buffer.length,0);
    const prefix = buffer.toString("utf8",0,bytesRead);
    const end = prefix.indexOf(",\n");
    if (end !== -1 && prefix.startsWith('{"sessionId":')) {
      try {
        const header = JSON.parse(prefix.slice(0,end)+"}");
        if (typeof header.updatedAt === "string" && typeof header.title === "string" && (!needOutcome || header.attentionHeader)) return header;
      } catch { /* A legacy JSON document can wrap inside a nested value. */ }
    }
    // The positional read leaves the handle at byte zero. The fallback reads
    // the same snapshot even if a writer has since replaced the manifest.
    return JSON.parse(await handle.readFile("utf8"));
  } finally { await handle.close(); }
}

async function sessionDirectorySnapshot(home,workspace) {
  const { dir } = await location(home, workspace);
  try { return {dir,entries:new Set(await fs.readdir(dir))}; }
  catch (error) { if (error.code === "ENOENT") return {dir,entries:new Set()}; throw error; }
}

async function reviewMatches(marker,updatedAt) {
  try { return await fs.readFile(marker,"utf8") === updatedAt; }
  // Undo can remove the marker after a listing took its directory snapshot.
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function sidebarFields({dir,entries},stem,title) {
  if (entries.has(stem+".title")) title = await fs.readFile(path.join(dir,stem+".title"),"utf8");
  const {section,sidebarProjectId} = entries.has(stem+".sidebar") ? await readJson(path.join(dir,stem+".sidebar"),{}) : {};
  return {title,...(entries.has(stem+".pin") && {pinned:true}),...(section && {section}),
    ...(sidebarProjectId !== undefined && {sidebarProjectId})};
}

export async function listSessions(home, workspace, signal, needOutcome=false, includeDraftId, {includeArchived=false,includeDrafts=false,onInvalidSession}={}) {
  const snapshot = await sessionDirectorySnapshot(home,workspace);
  const {dir,entries} = snapshot;
  const items = [];
  async function readItem(name) {
    const stem = name.slice(0,-5);
    const archived = entries.has(stem+".archived");
    if (archived && !includeArchived) return null;
    const header = await readSessionHeader(path.join(dir,name),needOutcome);
    if (header?.sessionId !== stem || typeof header?.title !== "string" || typeof header?.updatedAt !== "string" ||
        (header.attentionAt != null && typeof header.attentionAt !== "string")) {
      throw new SyntaxError("Invalid saved conversation header.");
    }
    const { sessionId, title, outcome, promptDraft } = header;
    const updatedAt = needOutcome ? header.attentionAt ?? header.updatedAt : header.updatedAt;
    if ((promptDraft || header.firstDraftEmpty) && sessionId!==includeDraftId && !includeDrafts) return null;
    const display = await sidebarFields(snapshot,stem,header.firstDraftTitle || title);
    const reviewed = needOutcome && entries.has(stem+".reviewed") &&
      await reviewMatches(path.join(dir,stem+".reviewed"),updatedAt);
    return { sessionId, ...display, updatedAt, ...(header.replyModel && {replyModel:header.replyModel}), ...(header.lineChanges && {lineChanges:header.lineChanges}), ...(header.firstDraftTitle && {firstDraft:true}), ...(header.firstDraftEmpty && {firstDraftEmpty:true}),
      ...(promptDraft && {promptDraft:true}), ...(archived && {archived:true}),
      ...(needOutcome && {outcome,reviewed}) };
  }
  const journals = [...entries].filter(entry => entry.endsWith(".json"));
  for (let i=0;i<journals.length;i+=4) {
    signal?.throwIfAborted();
    items.push(...await Promise.all(journals.slice(i,i+4).map(name=>readItem(name).catch(error=>{
      if (error.code === "ENOENT") return null; // Deleted since readdir.
      if (error instanceof SyntaxError) {
        onInvalidSession?.(name.slice(0,-5));
        return null;
      }
      throw error;
    }))));
  }
  return items.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function searchSessions(home,workspace,query,signal,{evidenceFor,limit=60,paged=false,cursor,archivedOnly=false,includeArchived=false,includeSession,replyBlocks,matchIn="all",matchCase=false,wholeWord=false,exactNumbers=false,titleWords=false,allWords=false,messageWords=false,sameRow=false,numberPrefixes=false}={}) {
  if (typeof query !== "string" || query.length > 256) throw Error("Enter up to 256 characters to search.");
  const groups = [];
  query = query.trim();
  if (!query) return {groups,truncated:false};
  function pattern(value,whole=wholeWord,numbers=exactNumbers) {
    const escape=value=>value.replace(/[.*+?^\$\{\}()|[\]\\]/g,"\\$&");
    const word="[\\p{L}\\p{M}\\p{N}_]";
    const term=numbers ? value.split(/((?<![\p{L}\p{M}\p{N}_])\d+(?![\p{L}\p{M}\p{N}_]))/u).map((token,i)=>
      i%2 ? "(?<!"+word+")"+token+"(?!"+word+")" : escape(token)).join("") : escape(value);
    return new RegExp(whole ? "(?<!"+word+")"+term+"(?!"+word+")" : term,matchCase ? "u" : "iu");
  }
  // Quoting binds one phrase in a multi-term search. Only the explicit
  // quoted alternative form changes a Same turn search from AND to OR.
  const eitherIds=sameRow && allWords && /^"\d+"(?: OR "\d+"){1,15}$/.test(query);
  const either=eitherIds || matchIn==="turn" && /^"[^"]+"(?: OR "[^"]+")+$/.test(query);
  const tokens=either ? Array.from(query.matchAll(/"([^"]+)"/g)) :
    allWords || matchIn==="turn" ? Array.from(query.matchAll(/"([^"]+)"|\S+/g)) : Array.from(query.matchAll(/\S+/g));
  const terms=tokens.map(match=>match[1] || match[0]);
  const literal=pattern(query), words=(titleWords || allWords || messageWords || matchIn==="turn") &&
    terms.map(value=>pattern(value,wholeWord || either,exactNumbers || sameRow && !numberPrefixes));
  const numbered=matchIn==="turn" && /\d/.test(query) && pattern(query,true);
  const numbers=numbered && terms.filter(term=>/^\d+$/.test(term)).map(term=>pattern(term,true));
  function matchTitle(title) {
    if (!words) return match(title);
    if (!words.every(term=>term.test(title))) return;
    const first=words[0].exec(title);
    return snippetAt(title,first.index,first[0]);
  }
  function snippetAt(text,index,value) {
    const start = Math.max(0,index - 34);
    const end = index + value.length;
    return {prefix:(start ? "…" : "") + text.slice(start,index),match:value,
      suffix:text.slice(end,end+72) + (text.length > end+72 ? "…" : "")};
  }
  function match(text) {
    const found=literal.exec(text);
    if (found) return snippetAt(text,found.index,found[0]);
  }
  // In all-words mode each message must contain every term. The first
  // term anchors result navigation, just as it does for title searches.
  const anchor=eitherIds ? new RegExp(words.map(term=>term.source).join("|"),words[0].flags) :
    allWords || messageWords ? words[0] : literal;
  const occurrences = new RegExp(anchor.source,"g"+anchor.flags);
  let outsideTables=0;
  function rowSnippet(blocks,rows,index,found) {
    const key=rows[index];
    const label=i=>rows.labels?.[i]?.trim().slice(0,40);
    const rest=[];
    rows.forEach((row,i)=>{
      if (row!==key || i===index) return;
      const field=(label(i) ? label(i)+": " : "")+blocks[i].slice(0,72);
      if (words && words.some(word=>word.test(blocks[i]))) rest.unshift(field);
      else if (rest.length<5) rest.push(field);
    });
    const lead=label(index) ? label(index)+": " : "";
    const text=lead+blocks[index]+(rest.length ? " · "+rest.join(" · ") : "");
    return snippetAt(text,lead.length+found.index,found[0]);
  }
  function matchMessage(role,text) {
    if (!replyBlocks) return allWords || messageWords ? matchTitle(text) : match(text);
    const rows=[];
    const blocks = role === "assistant" ? replyBlocks(text,rows) : [text];
    const hasTerms=values=>eitherIds ? values.some(value=>anchor.test(value)) : words.every(term=>values.some(value=>term.test(value)));
    if ((allWords || messageWords) && !hasTerms(blocks)) return;
    let splitRows=false, matchingRows, matchedIds;
    if (allWords && (sameRow || words.length>1) && rows.length) {
      // Use the rendered table structure so inline Markdown, empty cells and
      // escaped pipes cannot move a term into another record.
      const cells=new Map();
      rows.forEach((key,i)=>{
        if (!cells.has(key)) cells.set(key,[]);
        cells.get(key).push(blocks[i]);
      });
      matchingRows=new Set([...cells.keys()].filter(key=>hasTerms(cells.get(key))));
      if (eitherIds) matchedIds=terms.filter((term,i)=>blocks.some((block,j)=>matchingRows.has(rows[j]) && words[i].test(block)));
      splitRows=!matchingRows.size && hasTerms(blocks.filter((_,i)=>rows[i]));
    }
    if (sameRow && !matchingRows?.size) {
      if (hasTerms(blocks.filter((_,i)=>!rows[i]))) outsideTables++;
      return;
    }
    let offset=0, snippet, count=0;
    for (const [i,block] of blocks.entries()) {
      if (sameRow && !matchingRows.has(rows[i])) { offset+=block.length+1; continue; }
      for (const found of block.matchAll(occurrences)) {
        if (!snippet) snippet=rows[i] ? rowSnippet(blocks,rows,i,found) :
          snippetAt(blocks.join(" "),offset+found.index,found[0]);
        count++;
        if (sameRow) {
          // One stop per record, even when the anchor repeats in that row.
          // The archive reader joins blocks with two newlines instead of a space.
          if (eitherIds && !archivedOnly) (snippet.rowKeys??=[]).push(found[0]);
          if (archivedOnly) (snippet.rowAnchors??=[]).push(offset+i+found.index);
          matchingRows.delete(rows[i]);
          break;
        }
      }
      offset+=block.length+1;
    }
    // Keep result paging bounded by messages, even for a frequent term in a long log.
    if (matchedIds) snippet.matchedIds=matchedIds;
    if (splitRows) snippet.splitRows=true;
    if (count>1) snippet.occurrences=count;
    return snippet;
  }
  let count = 0;
  // Pair messages before applying the page limit, so a continuation never
  // separates a prompt from its replies. One navigation stop per exchange.
  async function* findExchanges(manifest,before) {
    let parts=[];
    for await (const row of visibleMessages(home,manifest,before,signal)) {
      const rows=[];
      const blocks=row.role==="assistant" && replyBlocks ? replyBlocks(row.text,rows) : [row.text];
      parts.push({...row,blocks,rows});
      if (row.role!=="user") continue;
      const turn=parts.reverse();
      parts=[];
      const presentInTurn=term=>turn.some(part=>part.blocks.some(text=>term.test(text)));
      if (!(either ? words.some(presentInTurn) : words.every(presentInTurn))) continue;
      const excerpts=[], covered=new Set();
      let exactPhrase=false;
      const exactNumbersMatched=numbers && numbers.length && numbers.every(presentInTurn);
      for (const {blocks,rows,index,role} of turn) {
        const present=words.filter(word=>blocks.some(text=>word.test(text)));
        if (!present.length) continue;
        // Prefer complete phrases over incidental numbers in timestamps,
        // identifiers, or a different row. Keep the actual matched text as
        // the navigation anchor, separate from display-only field labels.
        const exact=numbered && blocks.some(text=>numbered.test(text));
        if (exact) exactPhrase=true;
        const phrase=exact ? numbered : blocks.some(text=>literal.test(text)) && literal;
        const term=phrase || present.find(word=>!covered.has(word)) || present[0];
        const at=blocks.findIndex(text=>term.test(text));
        const found=term.exec(blocks[at]);
        const excerpt=snippetAt(blocks[at],found.index,found[0]);
        for (const word of present) if (word.test(excerpt.prefix+excerpt.match+excerpt.suffix)) covered.add(word);
        if (rows[at]) {
          const order=[...new Set(rows.filter(Boolean))];
          const label=i=>"Row "+(order.indexOf(rows[i])+1)+(rows.labels?.[i] ? " · "+rows.labels[i].slice(0,40) : "");
          excerpt.field=label(at);
          const shown=new Set(present.filter(word=>word.test(blocks[at])));
          for (const word of present) if (!shown.has(word)) {
            let i=blocks.findIndex((text,i)=>rows[i]===rows[at] && word.test(text));
            if (i<0) i=blocks.findIndex((text,i)=>rows[i] && word.test(text));
            if (i<0) continue;
            const hit=word.exec(blocks[i]);
            (excerpt.cells??=[]).push({field:label(i),...snippetAt(blocks[i],hit.index,hit[0])});
            for (const other of present) if (other.test(blocks[i])) {
              shown.add(other);
              covered.add(other);
            }
          }
        }
        excerpts.push({index,role,...excerpt});
      }
      const {index,role,...snippet}=excerpts[0];
      snippet.exchange=excerpts;
      if (exactPhrase || exactNumbersMatched) snippet.exactPhrase=true;
      if (turn.some(({rows,blocks})=>rows.some((key,i)=>key && words.some(word=>word.test(blocks[i]))) &&
          !blocks.some(text=>words.every(word=>word.test(text))))) snippet.splitCells=true;
      yield {index,role,snippet,before:turn.at(-1).index+1};
    }
  }
  async function* findCommands(manifest,before) {
    // Match explicit status queries. A standalone digit in an ordinary
    // output search must not add every successful command to its results.
    const exitQuery=/^exit(?:\s+(?:code|status))?\s+(-?\d+)$/i.exec(query);
    const failedOnly=/^status:failed$/i.test(query);
    const outputOnly=/^output:(.+)$/i.exec(query);
    const commandPattern=exitQuery ? pattern("Exit "+exitQuery[1],true) : outputOnly ? pattern(outputOnly[1]) : literal;
    for await (const {index,commands} of recordedCommands(home,manifest,before,signal)) {
      let snippet, count=0;
      const streams=[];
      for (const [commandIndex,cmd] of commands.entries()) {
        const name=[cmd.command,...(cmd.args || [])].map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ");
        const failed=!cmd.cancelled && (cmd.timedOut || cmd.terminationSignal || Number.isInteger(cmd.exitCode) && cmd.exitCode!==0);
        const status=failedOnly && failed ? (cmd.timedOut ? "Timed out" : cmd.terminationSignal ?
          "Signal "+cmd.terminationSignal : "Exit "+cmd.exitCode) :
          exitQuery && !cmd.terminationSignal && Number.isInteger(cmd.exitCode) && "Exit "+cmd.exitCode;
        const sources=failedOnly || exitQuery ? [["status",status]] :
          [["command",!outputOnly && name],["stderr",cmd.stderr],["stdout",cmd.stdout]];
        for (const [stream,text] of sources) {
          if (!text) continue;
          const first=count;
          for (const found of text.matchAll(failedOnly ? /.+/g : new RegExp(commandPattern.source,"g"+commandPattern.flags))) {
            if (!snippet) {
              const start=text.lastIndexOf("\n",found.index-1)+1;
              const end=text.indexOf("\n",found.index+found[0].length);
              snippet=snippetAt(text.slice(start,end<0 ? undefined : end).trimEnd(),found.index-start,found[0]);
              const line=stream==="command" || stream==="status" ? "" : " · line "+text.slice(0,found.index).split("\n").length;
              snippet.commandName=name;
              snippet.command="Command "+(commandIndex+1)+" · "+cmd.command.slice(0,70)+(stream==="command" ? "" : " · "+stream+line);
            }
            count++;
          }
          if (count>first) streams.push({command:cmd.command.slice(0,70),commandIndex,stream,first,count:count-first});
        }
      }
      if (snippet) {
        if (streams.length>1) snippet.streams=streams;
        if (count>1) snippet.occurrences=count;
        yield {index,role:"assistant",snippet,before:index+1};
      }
    }
  }
  // Snapshot the remaining conversation order. Message continuations use stable journal indices.
  const sessions = cursor?.sessions || (await listSessions(home,workspace,signal,false,undefined,{includeArchived:archivedOnly || includeArchived}))
    .filter(session=>!archivedOnly || session.archived);
  const current = cursor ? await sessionDirectorySnapshot(home,workspace) : undefined;
  for (const [position,session] of sessions.entries()) {
    const {sessionId} = session;
    const before = position === 0 ? cursor?.before : undefined;
    const full = next => ({groups,truncated:true,
      ...(paged && {nextCursor:{sessions:sessions.slice(position),before:next}})});
    signal?.throwIfAborted();
    const archived=current ? current.entries.has(sessionId+".archived") : !!session.archived;
    if (sessionId === evidenceFor || ((!includeArchived || archivedOnly) && archived !== archivedOnly)) continue;
    if (!current && includeSession && !includeSession(session)) continue;
    const manifest = await readManifest(home,workspace,sessionId).catch(error=>{
      if (error.cause?.code !== "ENOENT") throw error;
    });
    if (!manifest) continue;
    const display = current ? await sidebarFields(current,sessionId,manifest.firstDraftTitle || manifest.title).catch(error=>{
      if (error.code !== "ENOENT") throw error; // Deleted since the directory snapshot.
    }) : session;
    if (!display || (current && includeSession && !includeSession({sessionId,...display}))) continue;
    const {title,pinned,section,sidebarProjectId} = display;
    const titleMatch = !sameRow && before === undefined && !evidenceFor && (matchIn==="all" || matchIn==="title") && (titleWords || allWords ? matchTitle(title || "") : match(title || ""));
    const group = {sessionId,title,...(archived && {archived}),...(pinned && {pinned}),...(section && {section}),
      ...(sidebarProjectId !== undefined && {sidebarProjectId}),titleMatch,matches:[]};
    if (titleMatch) {
      if (count === limit) return full();
      count++;
      groups.push(group);
    }
    // Apply the source filter before counting hits, including on continuation pages.
    if (matchIn==="title") continue;
    async function labelHits() {
      if (!replyBlocks || !group.matches.length) return;
      // Resolve the latest turn with the matches so an older result can label
      // the follow-up suggestion without relying on loaded transcript pages.
      const last=(manifest.historyParts?.messages ?? []).reduce((n,part)=>n+part.count,manifest.messages.length-1);
      const turns=await journalTurns(home,manifest,[...group.matches.map(hit=>hit.index),last],signal);
      group.latestTurn=turns.pop();
      group.matches.forEach((hit,i)=>{hit.turn=turns[i];});
    }
    if (!evidenceFor && (matchIn==="turn" || matchIn==="work")) {
      if (matchIn==="work" && archived) continue;
      const scan=matchIn==="turn" ? findExchanges : findCommands;
      for await (const hit of scan(manifest,before)) {
        if (count===limit) {await labelHits();return full(hit.before);}
        count++;
        if (!group.matches.length) groups.push(group);
        group.matches.push({index:hit.index,role:hit.role,snippet:hit.snippet});
      }
      await labelHits();
      continue;
    }
    for await (const {index,role,text,sideQuestion} of visibleMessages(home,manifest,before,signal)) {
      if (matchIn!=="all" && matchIn!==role) continue;
      if (evidenceFor && sideQuestion) continue;
      const snippet = matchMessage(role,text);
      if (!snippet) continue;
      if (count === limit) {await labelHits();return full(index+1);}
      count++;
      if (!titleMatch && !group.matches.length) groups.push(group);
      group.matches.push({index,role,snippet});
    }
    await labelHits();
  }
  return {groups,truncated:false,...(outsideTables && {outsideTables})};
}

const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Inspect only saved schedules. Opening their conversations would arm overdue timers.
export async function listSessionSchedules(home,workspace) {
  const {root,dir} = await location(home,workspace);
  await outsideWorkspace(dir,root);
  const rows = [], unavailable = [];
  let names;
  try { names = await fs.readdir(dir); }
  catch (error) { if (error.code === "ENOENT") return {rows,unavailable}; throw error; }
  const entries = new Set(names);
  for (const name of names) {
    if (!name.endsWith(".schedule")) continue;
    const sessionId = name.slice(0,-9);
    if (!validId.test(sessionId) || !entries.has(sessionId+".json")) continue;
    try {
      const {schedule} = await readJson(path.join(dir,name),{});
      if (schedule == null) continue;
      const {id,prompt,nextAt,remaining,intervalMinutes} = schedule;
      if (typeof id !== "string" || typeof prompt !== "string" || !Number.isSafeInteger(nextAt) ||
          Math.abs(nextAt)>8640000000000000 || (!(schedule.cron && remaining===null) && (!Number.isInteger(remaining) || remaining < 1)))
        throw Error("Invalid schedule.");
      const stem = path.join(dir,sessionId);
      const {title} = await readSessionHeader(stem+".json");
      const displayTitle = entries.has(sessionId+".title") ? await fs.readFile(stem+".title","utf8") : title;
      rows.push({sessionId,title:displayTitle,id,prompt,nextAt,remaining,...(schedule.exceptions && {exceptions:schedule.exceptions,series:schedule.series}),...(schedule.cron ? {cron:schedule.cron} : {intervalMinutes}),
        ...(schedule.paused && {paused:true}),...(schedule.heldForReview && {heldForReview:true}),
        ...(schedule.model && {model:schedule.model}),...(schedule.profile && {profile:schedule.profile}),
        ...(schedule.seriesId && {seriesId:schedule.seriesId})});
    } catch (error) {
      if (error.code !== "ENOENT") unavailable.push(sessionId);
    }
  }
  return {rows,unavailable};
}

export async function preferenceStem(home,workspace,sessionId) {
  if (typeof sessionId !== "string" || !validId.test(sessionId)) throw Error("Choose a valid session ID.");
  const {root,dir} = await location(home,workspace);
  await outsideWorkspace(dir,root);
  const stem = path.join(dir,sessionId);
  try { await fs.access(stem+".json"); }
  catch (error) { if (error.code === "ENOENT") throw Error("Session not found in this workspace."); throw error; }
  return stem;
}

// Preference and inbox writes can run during a turn. Serialize them with
// deletion separately from the journal writer, then recheck the owner.
export async function withSessionMetadata(home,workspace,sessionId,action) {
  const stem = await preferenceStem(home,workspace,sessionId);
  return withFileLock(stem+".metadata","Conversation settings",async()=>{
    await preferenceStem(home,workspace,sessionId);
    return action(stem);
  },3000);
}

export async function deleteSession(home,workspace,sessionId) {
  const stem = await preferenceStem(home,workspace,sessionId);
  const manifest = stem+".json";
  const dir = path.dirname(stem), key = path.basename(dir);
  const base = await fs.realpath(home);
  const folders = ["jobs","plans","mail"].map(name=>({name,dir:path.join(base,name,key,sessionId)}));
  // Only rename entries at their expected physical location in this home.
  for (const target of [path.join(base,"sessions",key),...folders.map(folder=>folder.dir)]) {
    if (path.relative(target,await outsideWorkspace(target,workspace)))
      throw Error("Cannot delete conversation data through a redirected directory.");
  }
  await withFileLock(manifest,"Conversation",()=>withSessionMetadata(home,workspace,sessionId,async()=>{
    const jobs = await jobActions(home).jobs({workspace,sessionId});
    if (jobs.some(job=>!terminal(job.state)))
      throw Error("Wait for this conversation's background jobs to finish or cancel them before deleting.");
    const sidecar = new RegExp("^"+sessionId+"\\.(title|pin|archived|reviewed|sidebar|issue-reporting|followup(?:-\\d+)?|schedule)$",
      process.platform==="win32" ? "i" : "");
    const prefix = sessionId.toLowerCase()+".json.";
    const files = (await fs.readdir(dir)).filter(name => {
      if (sidecar.test(name)) return true;
      if (!name.toLowerCase().startsWith(prefix)) return false;
      const suffix = name.endsWith(".failed.tmp") ? ".failed.tmp" : ".tmp";
      return name.endsWith(suffix) && validId.test(name.slice(prefix.length,-suffix.length));
    });
    // Stage records before removing the manifest. A failed move can be undone
    // without recreating shared history parts or hard-linked worktree records.
    const trash = await fs.mkdtemp(path.join(dir,".delete-"));
    const moved = [];
    async function move(source,name) {
      const target = path.join(trash,name);
      await publishJournal(source,target);
      moved.push({source,target});
    }
    try {
      for (const folder of folders) {
        try { await move(folder.dir,folder.name); }
        catch (error) { if (error.code!=="ENOENT") throw error; }
      }
      for (const name of files) await move(path.join(dir,name),name);
      await move(manifest,path.basename(manifest));
    } catch (error) {
      for (const {source,target} of moved.reverse()) await publishJournal(target,source);
      await fs.rmdir(trash);
      throw error;
    }
    await fs.rm(trash,{recursive:true,force:true,maxRetries:3});
  }));
}

export async function followupPreference(home,{workspace,sessionId,enabled}) {
  if (enabled !== undefined && typeof enabled !== "boolean") throw Error("Choose whether to suggest follow-ups.");
  if (enabled !== undefined) return withSessionMetadata(home,workspace,sessionId,async stem=>{
    const file = stem+".followup";
    const tmp=file+"."+randomUUID()+".tmp";
    try {
      await fs.writeFile(tmp,enabled ? "on" : "off",{mode:0o600,flag:"wx"});
      await publishJournal(tmp,file);
    } finally { await fs.rm(tmp,{force:true}); }
    return enabled;
  });
  const file = (await preferenceStem(home,workspace,sessionId))+".followup";
  // An empty marker from an earlier release also means enabled.
  try { return (await fs.readFile(file,"utf8"))!=="off"; }
  catch (error) { if (error.code === "ENOENT") return true; throw error; }
}

// A reply's suggestion is independent of the conversation writer. A dismissal
// in another window must survive a provider response that arrives afterward.
export async function replyFollowup(home,{workspace,sessionId,replyIndex},change) {
  if (!Number.isSafeInteger(replyIndex) || replyIndex<0) throw Error("Choose a valid reply.");
  const suffix=".followup-"+replyIndex;
  if (!change) return readJson((await preferenceStem(home,workspace,sessionId))+suffix,undefined);
  return withSessionMetadata(home,workspace,sessionId,stem=>updateFile(stem+suffix,{},state=>{
    if (!change.dismissed && state.revision!==change.previousRevision) return state;
    state.revision=randomUUID();
    state.dismissed=change.dismissed===true;
    state.text=state.dismissed ? "" : change.text;
    if (state.text && change.model) state.model=change.model;
    else delete state.model;
    return state;
  },"Follow-up suggestion",3000));
}

// Keep each sidebar preference independent of the conversation writer. An
// active turn can save its journal without overwriting a rename or a pin.
export async function organizeSession(home, workspace, {sessionId,action,title,destinationProjectId,section}) {
  if (action === "moveSection" || action === "moveProject") {
    if (action === "moveProject" && destinationProjectId !== null &&
        (typeof destinationProjectId !== "string" || !validId.test(destinationProjectId))) throw Error("Choose a saved project.");
    if (action === "moveSection" && (typeof section !== "string" || section.trim().length > 100 || /[\p{Cc}]/u.test(section)))
      throw Error("Enter a section name of up to 100 characters on one line.");
    return withSessionMetadata(home,workspace,sessionId,stem=>updateFile(stem+".sidebar",{},filing=>{
      if (action === "moveProject") {
        filing.sidebarProjectId = destinationProjectId;
        delete filing.section;
      }
      if (action === "moveSection") {
        if (section.trim()) filing.section = section.trim();
        else delete filing.section;
      }
    },"Sidebar preferences",3000));
  }
  if (!["rename","pin","unpin","archive","restore"].includes(action)) throw Error("Unknown conversation action.");
  if (action === "rename" && (typeof title !== "string" || !title.trim() ||
      title.trim().length > 100 || /[\p{Cc}]/u.test(title))) throw Error("Enter a title of 1 to 100 characters on one line.");
  return withSessionMetadata(home,workspace,sessionId,async stem=>{
    const suffix = {rename:".title",pin:".pin",unpin:".pin",archive:".archived",restore:".archived"}[action];
    const file = stem+suffix;
    if (action === "unpin" || action === "restore") return fs.rm(file,{force:true});
    const tmp = file+"."+randomUUID()+".tmp";
    try {
      await fs.writeFile(tmp,action === "rename" ? title.trim() : "",{mode:0o600,flag:"wx"});
      await publishJournal(tmp,file);
    } finally { await fs.rm(tmp,{force:true}); }
  });
}

export async function renamedConversationTitle(home, workspace, sessionId) {
  const stem = await preferenceStem(home,workspace,sessionId);
  try { return await fs.readFile(stem+".title","utf8"); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}

export async function hasConversationRename(home, workspace, sessionId) {
  return (await renamedConversationTitle(home,workspace,sessionId)) !== undefined;
}

export { publishJournal };

export async function acknowledgeAttention(home,workspace,{sessionId,updatedAt,action}) {
  const stem = await preferenceStem(home,workspace,sessionId);
  const marker = stem+".reviewed";
  await withFileLock(marker,"Conversation review",()=>withSessionMetadata(home,workspace,sessionId,async () => {
    const current = await readSessionHeader(stem+".json",true);
    if (!["complete","failed","cancelled"].includes(current.outcome) || (current.attentionAt ?? current.updatedAt) !== updatedAt)
      throw Error("This conversation changed. Review the latest result.");
    if (action === "returnToReview") {
      // Another window may already have restored this result. Never remove a
      // review marker for a different revision or touch the unread preference.
      if (await reviewMatches(marker,updatedAt)) await fs.rm(marker,{force:true});
      return;
    }
    const tmp = marker + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp,updatedAt,{flag:"wx",mode:0o600});
      await publishJournal(tmp,marker);
    } finally { await fs.rm(tmp,{force:true}); }
  }),3000);
}

function failedSavePath(file, manifest) {
  if (manifest.outcome === "in_progress" && typeof manifest.journalGeneration === "string" && validId.test(manifest.journalGeneration))
    return file + "." + manifest.journalGeneration + ".failed.tmp";
}

function committedFailedSave(manifest) {
  return typeof manifest.failedSaveParent === "string" && validId.test(manifest.failedSaveParent) &&
    manifest.failedSaveParent !== manifest.journalGeneration;
}

function endInterruptedTurn(record, failure, endIndex, endedAt, published) {
  const outcome = failure.type === "caller_cancelled" ? "cancelled" : "failed";
  const turns = record.restartTurns;
  record.restartTurns = [...turns.slice(0,-1), {...turns.at(-1),endIndex,metrics:{outcome,endedAt}}];
  record.outcome = outcome;
  // After normal publication the engine could have dispatched a fallback before
  // exiting. The last metered failure is evidence, not proof of that attempt's outcome.
  record.failure = published && outcome === "failed" ? {type:"failed"} :
    {...failure,type:outcome === "cancelled" ? "cancelled" : "provider"};
  record.failure.interruptedAfterFailedCall = true;
  record.updatedAt = record.attentionAt = new Date().toISOString();
  delete record.journalGeneration;
  delete record.failedSaveParent;
}

async function terminalFailedSave(home, root, previous, next) {
  if (!Array.isArray(next?.restartTurns) || !Array.isArray(previous.restartTurns)) return;
  const turn = next.restartTurns.at(-1), priorTurn = previous.restartTurns.at(-1);
  const failure = safeCallFailure(turn?.lastFailedCompletion);
  if (!failure || !priorTurn || next.sessionId !== previous.sessionId || next.outcome !== "in_progress" ||
      next.failedSaveParent !== previous.journalGeneration || next.journalGeneration === previous.journalGeneration ||
      typeof next.journalGeneration !== "string" || !validId.test(next.journalGeneration) ||
      typeof next.updatedAt !== "string" || !Number.isFinite(Date.parse(next.updatedAt)) ||
      next.restartTurns.length !== previous.restartTurns.length || priorTurn.metrics || priorTurn.endIndex !== undefined ||
      turn.start !== priorTurn.start || turn.metrics || turn.endIndex !== undefined ||
      !isDeepStrictEqual(next.historyParts?.messages, previous.historyParts?.messages) ||
      !isDeepStrictEqual(next.messages, previous.messages) || !Array.isArray(next.messages) ||
      !Array.isArray(next.ledger) || !Array.isArray(previous.ledger)) return;
  const before = previous.historyParts?.ledger ?? [], after = next.historyParts?.ledger ?? [];
  if (!Array.isArray(before) || !Array.isArray(after) || after.length > before.length + 1 ||
      !isDeepStrictEqual(after.slice(0,before.length),before)) return;
  // Only the old tail and at most one newly sealed part can contain the failed
  // request. Archived history stays in place and the normal part reader checks its digest.
  let appended;
  try { appended = await expandJournal(home,{ledger:next.ledger,historyParts:{ledger:after.slice(before.length)}},["ledger"]); }
  catch (error) {
    // A missing, incomplete or invalid newly sealed part cannot justify promotion.
    if (error.code && error.code !== "ENOENT") throw error;
    return;
  }
  const row = appended.ledger.at(-1);
  if (row?.status !== "failed" || row.kind !== "completion" || typeof row.model !== "string" || !row.model ||
      !isDeepStrictEqual(row.failure,failure) || appended.ledger.length !== previous.ledger.length + 1) return;
  const call = accountCall({model:row.model,kind:"completion",status:"failed",usage:row.usage,
    durationMs:row.durationMs,finishReason:row.finishReason,failure});
  // Estimated prices were captured on dispatch. A profile can have changed since then.
  if (call.cost.source === "unknown" && row.cost?.source === "estimated" && Number.isFinite(row.cost.amount) &&
      row.cost.amount >= 0 && typeof row.cost.currency === "string" && /^[A-Z]{3}$/.test(row.cost.currency))
    call.cost = {source:"estimated",amount:row.cost.amount,currency:row.cost.currency};
  if (!isDeepStrictEqual(call,row)) return;
  for (let i=0; i<previous.ledger.length; i++) {
    const old = previous.ledger[i], updated = appended.ledger[i];
    if (isDeepStrictEqual(old,updated)) continue;
    // Dispatching this attempt can add the known decision to its failed predecessor.
    const decision = safeFallbackDecision(updated?.failure?.fallbackDecision);
    if (!decision || !old?.failure || old.failure.fallbackDecision ||
        !isDeepStrictEqual(updated,{...old,failure:{...old.failure,fallbackDecision:decision}})) return;
  }
  // Rebuild using the last published record, including its permissions, prior
  // turns and model settings. An unpublished replacement cannot update those.
  const recovered = await expandJournal(home,{...previous},["messages","ledger"],true);
  recovered.ledger = recovered.ledger.slice(0,recovered.ledger.length-previous.ledger.length).concat(appended.ledger);
  const reasons = Array.isArray(priorTurn.providerFinishReasons) ? priorTurn.providerFinishReasons : [];
  recovered.restartTurns = [...previous.restartTurns.slice(0,-1), {...priorTurn,lastFailedCompletion:failure,
    providerFinishReasons:[...reasons.slice(1-maxReportedFinishReasons),call.finishReason ?? null],
    ...(reasons.length >= maxReportedFinishReasons && {earlierFinishReasonsOmitted:true})}];
  endInterruptedTurn(recovered,failure,lastMessageIndex(recovered),next.updatedAt,false);
  return packJournal(home,root,recovered,previous);
}

// The writer lock is held. A live writer must finish its own publish and may
// still use this failure to select another model.
async function recoverFailedSave(home, root, file, manifest) {
  const pending = failedSavePath(file,manifest);
  if (!pending) return manifest;
  let text;
  try { text = await fs.readFile(pending,"utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  let recovered;
  if (text !== undefined) {
    let candidate;
    try { candidate = JSON.parse(text); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    recovered = await terminalFailedSave(home,root,manifest,candidate);
  }
  if (!recovered && committedFailedSave(manifest)) {
    const turn = Array.isArray(manifest.restartTurns) && manifest.restartTurns.at(-1);
    const failure = safeCallFailure(turn?.lastFailedCompletion);
    if (failure && !turn.metrics && turn.endIndex === undefined &&
        typeof manifest.updatedAt === "string" && Number.isFinite(Date.parse(manifest.updatedAt))) {
      // This snapshot was already committed by the writer; inspect its actual
      // tail even when the last failed row was sealed into a history segment.
      const lastPart = manifest.historyParts?.ledger?.at(-1);
      const {ledger} = lastPart && !manifest.ledger.length ?
        await expandJournal(home,{ledger:[],historyParts:{ledger:[lastPart]}},["ledger"]) : manifest;
      const row = ledger?.at(-1);
      if (row?.status === "failed" && row.kind === "completion" && isDeepStrictEqual(row.failure,failure)) {
        const archived = (manifest.historyParts?.messages ?? []).reduce((n,part)=>n+part.count,0);
        recovered = {...manifest};
        endInterruptedTurn(recovered,failure,archived + manifest.messages.length - 1,manifest.updatedAt,true);
      }
    }
  }
  if (recovered) {
    // Preserve the complete failed-call replacement until the terminal journal
    // has been published, even if this recovery process itself is interrupted.
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      await writeManifest(tmp,recovered);
      await publishJournal(tmp,file);
    } finally { await fs.rm(tmp,{force:true}); }
  }
  if (text !== undefined) await fs.rm(pending,{force:true});
  return recovered ?? manifest;
}

export async function readManifest(home, workspace, id) {
  if (typeof id !== "string" || !validId.test(id)) throw new Error("Choose a valid session ID.");
  const { dir, root } = await location(home, workspace);
  const file = path.join(dir,id+".json");
  try {
    const published = () => fs.readFile(file,"utf8").then(JSON.parse);
    const manifest = await published();
    const pending = failedSavePath(file,manifest);
    if (!pending) return manifest;
    if (!committedFailedSave(manifest)) {
      try { await fs.access(pending); }
      catch (error) { if (error.code === "ENOENT") return manifest; throw error; }
    }
    await outsideWorkspace(dir,root);
    let release;
    try { release = await openWriterLock(file+".lock"); }
    catch (error) {
      if (error.code === "EEXIST" || (process.platform === "win32" && error.code === "EPERM")) return manifest;
      throw error;
    }
    try { return await recoverFailedSave(home,root,file,await published()); }
    finally { await release(); }
  }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Session not found in this workspace.",{cause:error});
    throw error;
  }
}

export async function readSession(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id));
}

export async function readActiveSession(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id),["messages","ledger"],true);
}

export async function readAccounting(home, workspace, id) {
  return expandJournal(home,await readManifest(home,workspace,id),["ledger"],true);
}

export async function readHistoryPage(home,{workspace,sessionId,includeTurns=false,...page}) {
  const manifest=await readManifest(home,workspace,sessionId);
  const result=await historyPage(home,manifest,page);
  if (includeTurns) {
    const turns=await journalTurns(home,manifest,result.entries.map(entry=>entry.index));
    result.entries.forEach((entry,i)=>{entry.turn=turns[i];});
  }
  return result;
}

// Publish a complete import once. Repeating an import never overwrites later turns.
export async function insertImportedSession(home, workspace, key, record, preferencesHome=home) {
  const { dir } = await location(home, workspace);
  const hash = createHash("sha256").update(key).digest("hex");
  await outsideWorkspace(dir,workspace);
  const id = [hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20,32)].join("-");
  const file = path.join(dir,id+".json");
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  // An import of an existing chat must also work during an active turn.
  try { await fs.access(file); return {sessionId:id,imported:false}; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const tmp = file+"."+randomUUID()+".tmp";
  try {
    const actPermissions = await readActDefaults(preferencesHome,workspace);
    const manifest = await packJournal(home,workspace,{...record,sessionId:id,actPermissions,updatedAt:new Date().toISOString()});
    await writeManifest(tmp,manifest);
    // Worktree handoff uses the same lock while publishing this ID's sidecars and journal.
    return await withFileLock(file,"Conversation",async()=>{
      try { await fs.link(tmp,file); }
      catch (error) { if (error.code === "EEXIST") return {sessionId:id,imported:false}; throw error; }
      return {sessionId:id,imported:true};
    },3000);
  } finally { await fs.rm(tmp,{force:true}); }
}

export function withActiveSession(home, workspace, requested, callback, preferencesHome=home) {
  return withSession(home,workspace,requested,callback,true,preferencesHome);
}

export function withSuggestionSession(home, workspace, requested, callback, preferencesHome=home) {
  return withSession(home,workspace,requested,callback,"suggestion",preferencesHome);
}

export async function withSession(home, workspace, requested, callback, active=false, preferencesHome=home) {
  const { root, dir } = await location(home, workspace);
  await outsideWorkspace(dir,root);
  const id = requested ?? randomUUID();
  if (!validId.test(id)) throw new Error("Invalid session ID.");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, id + ".json");
  let release;
  try { release = await openWriterLock(file + ".lock"); }
  catch (error) {
    if (error.code === "EEXIST") {
      const busy = new Error("This session is in use. If the previous process exited, use a new session or remove the abandoned session lock.");
      busy.code = "SESSION_BUSY";
      throw busy;
    }
    throw error;
  }
  try {
    let session = { sessionId: id, title: "", messages: [], startedAt:new Date().toISOString(), updatedAt: "", ledger: [] };
    let manifest = {};
    if (requested) {
      try {
        manifest = await recoverFailedSave(home,root,file,JSON.parse(await fs.readFile(file,"utf8")));
        session = await expandJournal(home,manifest,["messages","ledger"],active);
      }
      catch (error) { if (error.code === "ENOENT") throw new Error("Session not found in this workspace."); throw error; }
    } else {
      session.actPermissions = await readActDefaults(preferencesHome,root);
      session.spendingBudget = {...DEFAULT_CONVERSATION_BUDGET};
    }
    let lastIndex = lastMessageIndex(session), lastOutcome = session.outcome, lastCalls = session.ledger?.length ?? 0;
    let attentionAt = session.attentionAt ?? session.updatedAt;
    const save = async () => {
      const now = Date.now();
      session.updatedAt = new Date(now).toISOString();
      const index = lastMessageIndex(session);
      // Accounting and chat settings change the journal, but only a new
      // transcript entry or outcome gives the attention inbox a new result.
      if (!attentionAt || index !== lastIndex || session.outcome !== lastOutcome) {
        const previous = Date.parse(attentionAt);
        attentionAt = previous >= now ? new Date(previous + 1).toISOString() : session.updatedAt;
      }
      const row = session.ledger?.at(-1);
      const failedSave = session.outcome === "in_progress" && session.ledger?.length === lastCalls + 1 &&
        row?.kind === "completion" && row.status === "failed" && row.failure &&
        row.failure === session.restartTurns?.at(-1)?.lastFailedCompletion && failedSavePath(file,manifest);
      const tmp = failedSave || file + "." + randomUUID() + ".tmp";
      try {
        const next = await packJournal(home,root,session,manifest);
        if (session.outcome === "in_progress") next.journalGeneration = randomUUID();
        else delete next.journalGeneration;
        if (failedSave) next.failedSaveParent = manifest.journalGeneration;
        else delete next.failedSaveParent;
        if (session.outcome) next.attentionAt = attentionAt;
        await writeManifest(tmp,next);
        await publishJournal(tmp,file);
        manifest = next;
        lastIndex = index;
        lastOutcome = session.outcome;
        lastCalls = session.ledger?.length ?? 0;
      } finally { await fs.rm(tmp, { force: true }); }
    };
    return await callback(session, root, save);
  } finally { await release(); }
}
