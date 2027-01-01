// An end position in the original byte stream identifies an occurrence even
// when identical neighbouring lines rotate out of the retained tail.
function jobLogMatches(log,word,matchIndex,previous) {
  const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"gi");
  const encoder = new TextEncoder();
  const lengthAt = (bytes,end) => new TextDecoder("utf-8",{ignoreBOM:true})
    .decode(bytes.subarray(0,end),{stream:end < bytes.length}).length;
  let count = 0, selected, retained;
  for (const [partIndex,part] of log.parts.entries()) {
    let expectedEnd;
    if (previous?.byteEnd !== undefined && log.byteStarts) {
      const relative = previous.byteEnd-log.byteStarts[partIndex];
      if (relative > 0) {
        const bytes = log.rawParts?.[partIndex] || encoder.encode(part);
        if (relative <= bytes.length) expectedEnd = lengthAt(bytes,relative)-previous.extraUnits;
      }
    }
    for (const match of part.matchAll(pattern)) {
      const index = count++, offset = match.index;
      if (index <= matchIndex) selected = {part,partIndex,offset,index};
      if (expectedEnd === offset+word.length || (previous?.partIndex===partIndex && previous.offset===offset))
        retained = {part,partIndex,offset,index};
      else if (previous?.before !== undefined &&
          part.slice(Math.max(0,offset-previous.before.length),offset) === previous.before &&
          part.startsWith(previous.after,offset+word.length) &&
          (!retained || Math.abs(index-matchIndex) < Math.abs(retained.index-matchIndex)))
        retained = {part,partIndex,offset,index};
    }
  }
  selected = retained || selected;
  if (!selected) return {count};
  const {part,partIndex,offset} = selected, end = offset+word.length;
  let anchor;
  if (log.byteStarts) {
    const raw = log.rawParts?.[partIndex];
    let byteEnd, extraUnits;
    if (raw) {
      // The decoder emits whole characters, and can emit a replacement and
      // the following character together. Remember both the byte and the bias.
      let low = 0, high = raw.length;
      while (low < high) {
        const mid = Math.floor((low+high)/2);
        if (lengthAt(raw,mid) < end) low = mid+1;
        else high = mid;
      }
      byteEnd = low;
      extraUnits = lengthAt(raw,low)-end;
    } else {
      extraUnits = Number(end < part.length && /[\uD800-\uDBFF]/.test(part[end-1]) && /[\uDC00-\uDFFF]/.test(part[end]));
      byteEnd = encoder.encode(part.slice(0,end+extraUnits)).length;
    }
    anchor = {byteEnd:log.byteStarts[partIndex]+byteEnd,extraUnits};
  } else {
    // Older tail-only jobs do not record a byte position.
    anchor = {before:part.slice(Math.max(0,offset-60),offset),after:part.slice(end,end+60)};
  }
  return {count,selected,anchor};
}

function jobLogCoverage(log,running) {
  if (log.tailOnly) return "This older job saved only its final output.";
  if (log.omittedBytes) return "First and last 512 KiB saved · "+log.omittedBytes.toLocaleString()+" intervening bytes omitted.";
  return running ? "Searching a snapshot of the running job." : "Complete saved output.";
}

function jobStatusIcon(state) {
  const status=state==="failed" ? "failed" : state==="succeeded" ? "complete" :
    ["running","starting"].includes(state) ? "running" : "stopped";
  const icon=sidebarGlyph("status-"+status);
  icon.classList.add("side-status-icon");
  icon.dataset.status=status;
  return icon;
}

function workspaceJobSearchControls(by,refresh) {
  const search=by("workspaceJobSearch"), query=by("workspaceJobQuery"), find=by("workspaceJobFind");
  const output=by("workspaceJobOutput"), excerpt=by("workspaceJobExcerpt"), status=by("workspaceJobMatch");
  const previous=by("workspaceJobPrevious"), next=by("workspaceJobNext"), coverage=by("workspaceJobCoverage");
  let log, running=false, count=0, index=0, anchor;
  function render(oldAnchor) {
    const word=query.value, found=log && word ? jobLogMatches(log,word,index,oldAnchor) : {};
    count=found.count || 0;
    anchor=found.anchor;
    previous.disabled=next.disabled=count<2;
    excerpt.replaceChildren();
    excerpt.hidden=!found.selected;
    if (found.selected) {
      const {part,offset}=found.selected, end=offset+word.length;
      index=found.selected.index;
      const mark=document.createElement("mark");
      mark.textContent=part.slice(offset,end);
      excerpt.append(part.slice(Math.max(0,offset-600),offset),mark,part.slice(end,end+600));
      status.textContent="Match "+(index+1)+" of "+count;
      excerpt.scrollTop+=mark.getBoundingClientRect().top-excerpt.getBoundingClientRect().top-excerpt.clientHeight/2;
    } else {
      index=0;
      status.textContent=!log ? "Loading saved output…" : word ? "No matches in saved output." : "Enter text to find a match.";
    }
  }
  function move(step) {
    if (!count) return;
    index=(index+step+count)%count;
    render();
  }
  function reset() {
    log=anchor=undefined;
    index=count=0;
    query.value=coverage.textContent="";
    excerpt.replaceChildren();
    search.hidden=find.hidden=true;
  }
  find.onclick=()=>{
    find.hidden=output.hidden=true;
    search.hidden=false;
    render();
    query.focus();
    refresh();
  };
  by("workspaceJobCloseSearch").onclick=()=>{
    reset();
    find.hidden=output.hidden=false;
    find.focus();
  };
  query.oninput=()=>{index=0;render();};
  query.onkeydown=event=>{
    if(event.key==="Enter") { event.preventDefault();move(event.shiftKey ? -1 : 1); }
  };
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  return {
    reset,
    needsLog(force,active) {return !search.hidden && (force || !log || (running && !active));},
    show(details) {
      output.hidden=!search.hidden;
      find.hidden=!search.hidden;
      if (!search.hidden && details.log) {
        log=details.log;
        running=["starting","running"].includes(details.state);
        coverage.textContent=jobLogCoverage(log,running);
        render(anchor);
      }
    }
  };
}

// Compare literal arguments for display only. Do not interpret shell syntax
// or pass this shortened text to approval, rerun or copy operations.
function jobCommandLabel(job) {
  const exe=job.command.split(/[\\/]/).at(-1);
  if (/^(powershell|pwsh|cmd|bash|sh)(\.exe)?$/i.test(exe)) {
    const flag=job.args.findIndex(arg=>/^(-command|-c|\/c)$/i.test(arg));
    if (flag>=0) {
      const command=job.args.slice(flag+1).join(" ").trim();
      const operation=command.match(/^[\w.-]+(?=\s|$)/)?.[0];
      if (operation) return {operation,detail:command.slice(operation.length).trim()};
    }
  }
  return {operation:exe,detail:job.args.join(" ")};
}

function jobCommandPreviews(jobs) {
  const groups=new Map(), previews=new Map();
  for (const job of jobs) {
    if (!Number.isSafeInteger(job.turnStart)) continue;
    const {operation}=jobCommandLabel(job);
    const key=JSON.stringify([job.turnStart,job.command]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push({job,operation,text:job.args.join(" ")});
  }
  for (const group of groups.values()) {
    if (group.length<2) continue;
    const first=group[0].text;
    let start=first.length, tail=first.length;
    for (const {text} of group) {
      let i=0;
      while (i<start && first[i]===text[i]) i++;
      start=i;
      i=0;
      while (i<tail && first.at(-1-i)===text.at(-1-i)) i++;
      tail=i;
    }
    if (group.every(({text})=>text===first)) continue;
    // Keep the entire differing word or path segment, including a drive
    // letter when only the root differs. Ignore overlapping prefix/suffix.
    const boundary=/[\s/\\'"=]/;
    while (start && !boundary.test(first[start-1])) start--;
    tail=Math.min(tail,...group.map(({text})=>text.length-start));
    while (tail && !boundary.test(first.at(-tail))) tail--;
    if (!start && !tail) continue;
    const sameOperation=group.every(({operation})=>operation===group[0].operation);
    for (const {job,operation,text} of group) {
      const part=text.slice(start,text.length-tail).trim();
      if (!part) continue;
      const prefix=start ? "…"+(/[\\/]/.test(text[start-1]) ? text[start-1] : "") : "";
      const preview={operation:sameOperation ? operation : "",detail:prefix+part+(tail ? " …" : "")};
      // Only expand a path when the difference belongs to a single argument.
      // Keep the compact label for the monitor and independent non-path jobs.
      const left=text.slice(0,start), right=text.slice(text.length-tail);
      if ((/[\\/]$/.test(left) || /^[\\/]/.test(right)) && !/['"]/.test(part)) {
        const quote=left.match(/(?:^|[\s=])(['"])([^'"]*)$/);
        const before=quote?.[2] ?? left.match(/[^\s'"]*$/)[0];
        const end=quote ? right.indexOf(quote[1]) : -1;
        const after=end>=0 ? right.slice(0,end) : right.match(/^[^\s'"]*/)[0];
        if (quote || !/\s/.test(part)) preview.path=[before,part,after];
      }
      previews.set(job.id,preview);
    }
  }
  return previews;
}

const isActiveJob=item=>item.state==="starting" || item.state==="running";

// Jobs arrive newest start first. Manual runs have no turnStart and must
// never be grouped with the entire history of other manual runs.
function jobSummary(items) {
  if (!items.length) return {};
  const latest=items[0], turns=new Set([latest.turnStart]);
  if (!Number.isSafeInteger(latest.turnStart) && !items.some(isActiveJob))
    return {item:items.reduce((a,b)=>a.updatedAt>b.updatedAt?a:b)};
  for (const job of items) if (isActiveJob(job)) turns.add(job.turnStart);
  const batch=items.filter(job=>job===latest || isActiveJob(job) ||
    (Number.isSafeInteger(job.turnStart) && turns.has(job.turnStart)));
  if (batch.length===1) return {item:batch[0]};
  const counts=new Map();
  for (const job of batch) {
    const state=isActiveJob(job) ? "running" : job.state;
    counts.set(state,(counts.get(state)||0)+1);
  }
  const item=batch.find(job=>job.state==="failed") || batch.find(job=>job.state==="interrupted") ||
    batch.find(isActiveJob) || batch.find(job=>job.state==="cancelled") || batch[0];
  const parts=["failed","running","interrupted","cancelled","succeeded"].filter(key=>counts.has(key))
    .map(key=>counts.get(key)+" "+(key==="succeeded"?"passed":key));
  const compact=counts.has("failed") && counts.has("running") ?
    parts.slice(0,2).join(" · ") : parts[0]+" · "+batch.length+" jobs";
  return {item,label:parts.join(" · "),compact};
}

if (typeof module !== "undefined") module.exports = {jobLogMatches,jobCommandLabel,jobCommandPreviews,jobSummary};
if (typeof document !== "undefined") (() => {
  const api = window.codefactory;
  const by = id => document.getElementById(id);
  const toggle = by("jobMonitorToggle"), panel = by("jobMonitorPanel");
  const select = by("jobMonitorSelect"), output = by("jobMonitorOutput"), cancel = by("jobMonitorCancel");
  const command = by("jobMonitorCommand"), details = by("jobMonitorDetails"), showCommand = by("jobMonitorShowCommand");
  const label = by("jobMonitorLabel");
  const reuse = by("jobMonitorReuse");
  const evidence = by("jobMonitorEvidence");
  const search = by("jobLogSearch"), query = by("jobLogQuery"), excerpt = by("jobLogExcerpt");
  const refreshLog = by("jobLogRefresh");
  const jump = by("jobMonitorFailure"), expand = by("jobMonitorExpand");
  const ask = by("jobAskOutput"), selectionStatus = by("jobSelectionStatus");
  const chat = by("chat");
  let jobLink;
  let selection, conversationKey, busy = false, attaching = false;
  let savedLog, matchIndex = 0, matchCount = 0;
  let jumpPending = false;
  let matchAnchor, refreshRequested = false, snapshotWasRunning = false;
  const active = isActiveJob;
  const labels = {starting:"Starting",running:"Running",succeeded:"Passed",failed:"Failed",
    cancelled:"Cancelled",interrupted:"Interrupted"};
  let items = [], selectedId, workspaceKey, sessionId, timer, ticket = 0, cancelling;

  function setCommandOpen(open) {
    showCommand.setAttribute("aria-expanded",String(open));
    details.hidden=!open;
    if (open) details.scrollIntoView({block:"nearest"});
  }
  showCommand.onclick=()=>setCommandOpen(details.hidden);

  function clearSelection() {
    selection = undefined;
    ask.disabled = true;
    selectionStatus.textContent = "";
  }
  function captureSelection() {
    const region = search.hidden ? output : excerpt;
    const native = window.getSelection();
    if (busy || attaching || panel.hidden || !conversationKey || !sessionId || !selectedId ||
        output.dataset.job !== selectedId || !native.rangeCount || native.isCollapsed) return;
    const range = native.getRangeAt(0);
    if (!region.contains(range.commonAncestorContainer)) return clearSelection();
    const text = range.toString();
    if (!text.trim()) return clearSelection();
    // Keep an immutable copy even if link rendering or a later poll replaces the selected nodes.
    selection = {conversationKey,workspaceKey,sessionId,id:selectedId,text};
    ask.disabled = false;
    const lines = text.split(/\r\n|\r|\n/).length - Number(/[\r\n]$/.test(text));
    selectionStatus.textContent = lines + (lines===1 ? " line selected" : " lines selected");
  }
  document.addEventListener("selectionchange",captureSelection);
  document.addEventListener("pointerdown",event=>{
    if (!ask.contains(event.target) && selection) clearSelection();
  });
  for (const region of [output,excerpt]) {
    region.addEventListener("pointerup",captureSelection);
    region.addEventListener("keydown",event=>{
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        const range = document.createRange();
        range.selectNodeContents(region);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        captureSelection();
      }
    });
    region.addEventListener("keyup",event=>{
      if (["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(event.key)) {
        if (window.getSelection().isCollapsed) clearSelection();
        else captureSelection();
      }
    });
  }
  ask.onclick = async () => {
    const snapshot = selection;
    if (!snapshot || ask.disabled) return;
    ask.disabled = attaching = true;
    try {
      await api.addJobSelection(snapshot);
      if (snapshot.conversationKey === conversationKey && snapshot.id === selectedId) {
        window.getSelection().removeAllRanges();
        clearSelection();
        selectionStatus.textContent = "Output attached to draft.";
        setExpanded(false);
        const prompt = by("prompt");
        if (!prompt.value) {
          prompt.value = "What does this job output mean?";
          prompt.dispatchEvent(new Event("input",{bubbles:true}));
          prompt.select();
        }
        prompt.focus();
      }
    } catch (error) {
      if (selection === snapshot) {
        ask.disabled = false;
        selectionStatus.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/,"");
      }
    } finally { attaching = false; }
  };
  function elapsed(start,end=Date.now()) {
    const seconds = Math.max(0, Math.floor((end-start)/1000));
    return seconds >= 60 ? Math.floor(seconds/60) + "m " + seconds%60 + "s" : seconds + "s";
  }
  function duration(item) {
    return elapsed(Date.parse(item.startedAt),active(item) ? Date.now() : Date.parse(item.updatedAt));
  }
  function timing(job) {
    if (!active(job)) return duration(job)+" total";
    const last = Date.parse(job.lastOutputAt);
    const outputAge = Number.isFinite(last) ? "Last output "+elapsed(last)+" ago" :
      job.output ? "Output time unavailable" : "No output yet";
    return duration(job)+" elapsed · "+outputAge;
  }
  const hint = by("turnJobsHint"), activity = by("turnActivity");
  hint.onclick = () => openPanel(items.find(active)?.id);
  function updateHint() {
    const count = items.filter(active).length;
    hint.hidden = !busy || !count;
    if (!hint.hidden) hint.textContent = "Stop turn leaves "+count+" job"+(count===1?"":"s")+" running · View jobs";
  }
  let turnTimer;
  function timeTurn(running) {
    clearInterval(turnTimer);
    busy=running;
    updateHint();
    delete activity.dataset.elapsed;
    if (!running) return;
    const start=Date.now(), tick=()=>{activity.dataset.elapsed=elapsed(start);};
    tick();
    turnTimer=setInterval(tick,1000);
  }
  function status(item, subject = "", compact = false) {
    let text = labels[item.state] || item.state;
    if (subject) text = subject + " " + text.toLowerCase();
    if (compact && item.state==="succeeded" && item.exitCode===0) return text;
    if (item.exitCode!=null) text += " · exit " + item.exitCode;
    else if (item.signal) text += " · " + item.signal;
    return text;
  }
  function showTurnJobs() {
    const previews=jobCommandPreviews(items);
    for (const job of [...items].reverse()) {
      if (!Number.isSafeInteger(job.turnStart)) continue;
      const prompt=chat.querySelector('article[data-role="user"][data-message-index="'+job.turnStart+'"]');
      // The reply may be outside the current history page or separated by steering.
      const next=prompt?.nextElementSibling;
      const owner=chat.querySelector('article[data-job-turn="'+job.turnStart+'"]') ||
        (next?.dataset.role==="assistant" ? next : prompt);
      if (!owner) continue;
      let card=chat.querySelector('.turn-job[data-job="'+CSS.escape(job.id)+'"]');
      if (!card) {
        card=document.createElement("section");
        card.className="turn-job"; card.dataset.job=job.id;
        const badge=document.createElement("span");
        badge.className="turn-job-state";
        const command=document.createElement("code");
        command.id="turn-job-command-"+job.id;
        // Keep flags and hyphenated verbs intact. Preserve every original
        // character for copying and add soft wrap opportunities in long paths.
        const text=formatJobCommand(job);
        for (const token of text.split(/(\s+)/u)) {
          if (!token || /^\s/u.test(token)) { command.append(token); continue; }
          const word=document.createElement("span");
          if (/[\\/]/.test(token)) word.className="job-literal";
          else if (/^--?[a-z]/i.test(token)) word.className="job-switch";
          else if (token==="|") word.className="job-pipe";
          for (const part of token.split(/(?<=[/\\])/u)) {
            if (word.firstChild) word.append(document.createElement("wbr"));
            word.append(part);
          }
          command.append(word);
        }
        const disclosure=document.createElement("button");
        disclosure.type="button"; disclosure.className="turn-job-toggle";
        disclosure.setAttribute("aria-label","Background job command");
        disclosure.setAttribute("aria-describedby",command.id);
        disclosure.setAttribute("aria-expanded","false");
        disclosure.setAttribute("aria-controls",command.id);
        const preview=document.createElement("span");
        preview.className="turn-job-preview";
        preview.setAttribute("aria-hidden","true");
        disclosure.append(preview);
        const detail=document.createElement("div");
        detail.className="turn-job-detail";
        detail.hidden=true;
        const copy=document.createElement("button");
        copy.type="button"; copy.className="transcript-copy";
        copy.textContent="Copy";
        copy.setAttribute("aria-label","Copy command");
        const feedback=document.createElement("span");
        feedback.setAttribute("role","status");
        let reset;
        copy.onclick=async()=>{
          try { await api.copyText(command.textContent); feedback.textContent="Copied"; }
          catch { feedback.textContent="Copy failed"; }
          clearTimeout(reset);
          reset=setTimeout(()=>feedback.textContent="",2200);
        };
        detail.append(command,copy,feedback);
        disclosure.addEventListener("click",()=>{
          const expand=disclosure.getAttribute("aria-expanded")==="false";
          disclosure.setAttribute("aria-expanded",String(expand));
          // Keep the original argument list independently selectable and copyable.
          detail.hidden=!expand;
          if (expand) {
            const reveal=()=>{
              if (!card.isConnected || detail.hidden) return;
              const viewport=chat.getBoundingClientRect(), row=card.getBoundingClientRect();
              // Keep the command in view first. Include the next complete line
              // when possible, accounting for the gap before the next reply.
              const next=owner.querySelector(":scope > .turn-body") || card.nextElementSibling;
              const line=next && (parseFloat(getComputedStyle(next).lineHeight) || 24);
              const end=next ? Math.max(row.bottom,next.getBoundingClientRect().top+line) : row.bottom;
              const bottom=end-row.top<=viewport.height ? end : row.bottom;
              chat.scrollTop+=Math.min(row.top-viewport.top,Math.max(0,bottom-viewport.bottom));
            };
            reveal();
            // Jump to latest can take a line after the first scroll.
            requestAnimationFrame(reveal);
          }
        });
        const open=document.createElement("button");
        open.type="button"; open.className="work-path";
        open.dataset.openJob=job.id; open.setAttribute("aria-controls","jobMonitorPanel");
        open.textContent="Open output";
        card.append(disclosure,badge,open,detail);
      }
      // A sibling may have arrived after the first command was painted.
      const preview=card.querySelector(".turn-job-preview");
      const sibling=previews.get(job.id);
      const parts=sibling?.operation ? sibling : jobCommandLabel(job);
      const targetText=parts.path?.join("") ?? parts.detail;
      if (preview.textContent!==parts.operation+targetText) {
        preview.replaceChildren();
        if (parts.operation) {
          const operation=document.createElement("span");
          operation.textContent=parts.operation;
          preview.append(operation);
        }
        const target=document.createElement("strong");
        if (parts.path) {
          target.className="job-target";
          for (const [index,segment] of parts.path.entries()) {
            const slice=document.createElement("span");
            const literal=document.createElement("bdi");
            literal.dir="ltr";
            literal.textContent=segment;
            if (index===2) {
              const leaf=segment.search(/[\\/][^\\/]+[\\/]?$/);
              if (leaf>0) slice.dataset.leaf=segment.slice(leaf);
            }
            slice.append(literal);
            if (index===0 && segment) {
              // A partial prefix can join two unrelated folder names. Leave
              // the literal in the layout to measure it again when resized.
              slice.dataset.omission="…"+(segment.match(/[\\/]$/)?.[0] || "");
              new ResizeObserver(()=>{
                slice.toggleAttribute("data-omitted",literal.offsetWidth>slice.clientWidth);
              }).observe(slice);
            }
            target.append(slice);
          }
        } else target.textContent=targetText;
        preview.append(target);
      }
      if (card.parentNode!==owner)
        owner.insertBefore(card,owner.dataset.role==="assistant" ? owner.querySelector(":scope > .turn-body") : null);
      const summary=status(job,"",true);
      if (card.dataset.state!==job.state || card.querySelector(".turn-job-state").textContent!==summary) {
        card.dataset.state=job.state;
        const badge=card.querySelector(".turn-job-state");
        const split=summary.indexOf(" · ");
        badge.textContent=split<0 ? summary : summary.slice(0,split);
        if (split>=0) {
          const exit=document.createElement("small");
          exit.textContent=summary.slice(split);
          badge.append(exit);
        }
      }
    }
  }
  // History paging and steering can replace the visible rows while a job runs.
  new MutationObserver(changes=>{
    if (changes.some(change=>change.target===chat || change.type==="attributes")) showTurnJobs();
  }).observe(chat,{childList:true,subtree:true,attributes:true,attributeFilter:["data-message-index","data-job-turn"]});
  chat.addEventListener("click",event=>{
    const link=event.target.closest("[data-open-job]");
    if (!link || !sessionId) return;
    openPanel(link.dataset.openJob,false,link);
  });
  function updateToggle() {
    updateHint();
    const {item,label,compact}=jobSummary(items);
    toggle.hidden = !item;
    if (!item) return;
    const text=label || status(item,"Background job");
    const full=document.createElement("span"), short=document.createElement("span");
    full.textContent=text+(!label && active(item) ? " · "+duration(item) : "");
    short.textContent=compact || status(item);
    toggle.replaceChildren(full,short);
    toggle.dataset.state=item.state;
    toggle.title=text+" · "+formatJobCommand(item);
    toggle.setAttribute("aria-label",label ? "Background jobs · "+label : text);
  }
  function closePanel() {
    jobLink=undefined;
    clearSearch();
    panel.hidden = true;
    setExpanded(false);
    jump.hidden = true;
    toggle.setAttribute("aria-expanded","false");
    selectedId = undefined;
    reuse.hidden = true;
    evidence.hidden = true;
    setCommandOpen(false);
    label.textContent=command.textContent="";
    select.hidden = true;
    output.textContent = "";
    output.removeAttribute("data-job");
  }
  function reset() {
    clearTimeout(timer);
    ++ticket;
    items = [];
    updateHint();
    delete by("jobs").dataset.inspectedJob;
    sessionId = cancelling = undefined;
    closePanel();
    toggle.hidden = true;
    select.replaceChildren();
  }
  function request(action="jobList") {
    clearTimeout(timer);
    if (!workspaceKey || !sessionId) return;
    api.postMessage({type:action,monitorTicket:++ticket,workspaceKey,sessionId,
      id:selectedId,exactJob:!!jobLink,includeOutput:!panel.hidden,includeRetainedLog:!search.hidden && (!savedLog || refreshRequested)});
  }
  function clearSearch() {
    clearSelection();
    jumpPending = false;
    delete excerpt.dataset.failure;
    savedLog = undefined;
    matchAnchor = undefined;
    refreshRequested = snapshotWasRunning = false;
    refreshLog.hidden = true;
    matchIndex = matchCount = 0;
    query.value = "";
    search.hidden = excerpt.hidden = true;
    output.hidden = by("jobMonitorFind").hidden = false;
    excerpt.replaceChildren();
    by("jobLogCoverage").textContent = by("jobLogCount").textContent = "";
  }
  function findMatches(previous) {
    clearSelection();
    matchAnchor = undefined;
    const word = query.value;
    const count = by("jobLogCount"), next = by("jobLogNext"), prev = by("jobLogPrevious");
    next.disabled = prev.disabled = true;
    matchCount = 0;
    excerpt.replaceChildren();
    if (!savedLog || !word) {
      count.textContent = savedLog ? "" : "Loading…";
      return;
    }
    const found = jobLogMatches(savedLog,word,matchIndex,previous);
    matchCount = found.count;
    matchAnchor = found.anchor;
    if (found.selected) {
      const {part,offset,index} = found.selected, end = offset+word.length;
      matchIndex = index;
      const start = Math.max(0,offset-600);
      excerpt.toggleAttribute("data-before",start > 0);
      excerpt.toggleAttribute("data-after",end+600 < part.length);
      const job = items.find(item=>item.id===selectedId);
      void renderOutputLinks(excerpt,part.slice(start,end+600),job?.folder,{start:offset-start,end:end-start});
      centerMatch();
    } else matchIndex = 0;
    count.textContent = matchCount ? (matchIndex+1)+" of "+matchCount : "No matches";
    next.disabled = prev.disabled = matchCount < 2;
  }
  function find() {
    if (!selectedId) return;
    if (search.hidden) {
      search.hidden = excerpt.hidden = false;
      output.hidden = by("jobMonitorFind").hidden = true;
      jump.hidden = true;
      findMatches();
      request();
    }
    query.focus();
  }
  function live() {
    clearSearch();
    output.scrollTop = output.scrollHeight;
    by("jobMonitorFind").focus();
    request();
  }
  function moveMatch(step) {
    if (!matchCount) return;
    matchIndex = (matchIndex+step+matchCount)%matchCount;
    findMatches();
  }
  function centerMatch() {
    const mark=excerpt.querySelector("mark");
    if (!mark || !excerpt.clientHeight) return;
    const match=mark.getBoundingClientRect(), viewport=excerpt.getBoundingClientRect();
    excerpt.scrollTop+=match.top-viewport.top-(excerpt.clientHeight-match.height)/2;
  }
  // Wrapping and the available height both change when the log expands.
  new ResizeObserver(centerMatch).observe(excerpt);
  function setExpanded(expanded) {
    panel.toggleAttribute("data-expanded",expanded);
    expand.setAttribute("aria-pressed",String(expanded));
    expand.title = expanded ? "Restore log size" : "Expand log";
  }
  expand.onclick = () => setExpanded(!panel.hasAttribute("data-expanded"));
  by("jobReturnToComposer").onclick=()=>{
    setExpanded(false);
    by("prompt").focus();
  };
  jump.onclick = () => { jumpPending=true; find(); };
  by("jobMonitorFind").onclick = find;
  refreshLog.onclick = () => {
    if (cancelling) return;
    refreshRequested = true;
    request();
  };
  by("jobLogLive").onclick = live;
  by("jobLogNext").onclick = () => moveMatch(1);
  by("jobLogPrevious").onclick = () => moveMatch(-1);
  query.oninput = () => {
    jumpPending=false;
    delete excerpt.dataset.failure;
    if (savedLog) by("jobLogCoverage").textContent=jobLogCoverage(savedLog,snapshotWasRunning);
    matchIndex=0;
    findMatches();
  };
  query.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1); }
  };
  function renderPanel(message) {
    const job = message.output;
    if (!job) return;
    if (selectedId && job.id !== selectedId) clearSearch();
    const changed=output.dataset.job!==job.id;
    if (changed) {
      setCommandOpen(false);
      panel.scrollTop=0;
    }
    selectedId = job.id;
    select.hidden = items.length < 2;
    const previews=jobCommandPreviews(items);
    // Keep an open native selection menu stable while the output updates.
    for (const [index,item] of items.entries()) {
      const option = select.options[index] || select.appendChild(document.createElement("option"));
      const preview=previews.get(item.id);
      // Lead with the distinguishing argument even in a narrow native selector.
      const name=preview ? [preview.detail,preview.operation].filter(Boolean).join(" · ") : formatJobCommand(item);
      const text=name+" · "+(labels[item.state] || item.state);
      if (option.value !== item.id) option.value = item.id;
      if (option.text !== text) option.text = text;
    }
    select.options.length = items.length;
    select.value = job.id;
    if (changed) {
      command.textContent=formatJobCommand(job);
      label.textContent=command.textContent;
      by("jobMonitorFolder").textContent=job.folder ? "Working folder: "+job.folder : "";
    }
    label.hidden=!select.hidden;
    by("jobMonitorTiming").textContent=timing(job);
    const state = status(job);
    by("jobMonitorState").dataset.state=job.state;
    if (by("jobMonitorState").textContent !== state) by("jobMonitorState").textContent = state;
    cancel.hidden = !active(job);
    reuse.hidden = active(job);
    evidence.hidden = !["succeeded","failed"].includes(job.state);
    jump.hidden = !search.hidden || job.state !== "failed" || !(job.output || job.truncated);
    cancel.disabled = cancelling === job.id;
    if (!search.hidden && job.log) {
      savedLog = job.log;
      refreshRequested = false;
      snapshotWasRunning = active(job);
      if (!snapshotWasRunning && document.activeElement === refreshLog) query.focus();
      refreshLog.hidden = !snapshotWasRunning;
      refreshLog.disabled = false;
      by("jobLogCoverage").textContent = jobLogCoverage(savedLog,active(job));
      if (jumpPending) {
        jumpPending=false;
        const target=jobFailureTarget(savedLog.parts);
        matchAnchor=target;
        query.value=target.text;
        excerpt.toggleAttribute("data-failure",target.diagnostic);
        if (!target.diagnostic) by("jobLogCoverage").textContent += target.text ? " Showing the final output line." : " No output.";
      }
      findMatches(matchAnchor);
    } else if (!search.hidden && snapshotWasRunning && !active(job)) {
      refreshRequested = true;
      request();
    }
    const text = [job.output,job.error].filter(Boolean).join("\n");
    output.dataset.placeholder = active(job) ? "Waiting for output…" : "No output.";
    output.toggleAttribute("data-before",!!job.truncated);
    if (output.textContent !== text || changed || output.dataset.state!==job.state) {
      captureSelection();
      const follow = changed || output.scrollHeight-output.scrollTop-output.clientHeight < 12;
      const target=job.state==="failed" && jobFailureTarget([text]);
      // A new job can repeat the entire previous output as a prefix. Never
      // append to another job's diagnostic marks or source links.
      if (changed) output.replaceChildren();
      void renderOutputLinks(output,text,job.folder,target.diagnostic ?
        {start:target.offset,end:target.offset+target.text.length} : undefined);
      output.dataset.job = job.id;
      output.dataset.state = job.state;
      if (follow) {
        const mark=output.querySelector("mark");
        if (mark) output.scrollTop+=mark.getBoundingClientRect().top-output.getBoundingClientRect().top-6;
        else output.scrollTop=output.scrollHeight;
      }
    }
  }
  function close() {
    const origin=jobLink;
    closePanel();
    (origin?.isConnected ? origin : toggle).focus();
    request();
  }
  function openPanel(id,searchLog=false,link) {
    clearSearch();
    jobLink=link;
    // The selector can still name the last job until the new output arrives.
    evidence.hidden = true;
    if (output.dataset.job!==id) {
      output.textContent=command.textContent=label.textContent="";
      delete output.dataset.job;
      reuse.hidden=true;
    }
    selectedId = id;
    if (selectedId) by("jobs").dataset.inspectedJob = selectedId;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded","true");
    by("jobMonitorTiming").textContent = "";
    by("jobMonitorState").textContent = "Loading…";
    jump.hidden = true;
    cancel.hidden = true;
    if (searchLog) find();
    else { by("jobMonitorClose").focus(); request(); }
  }
  toggle.onclick = () => {
    if (!panel.hidden) return close();
    openPanel(jobSummary(items).item?.id);
  };
  by("jobFindInOutput").onclick = () => {
    const id = by("jobList").value;
    if (!id) return;
    by("jobsDialog").close();
    openPanel(id,true);
  };
  by("jobMonitorClose").onclick = close;
  panel.addEventListener("keydown",event=>{
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") { event.preventDefault(); find(); }
    if (event.key === "Escape") { event.preventDefault(); search.hidden ? close() : live(); }
  });
  select.onchange = () => {
    clearSearch();
    jump.hidden=true;
    selectedId = select.value;
    by("jobs").dataset.inspectedJob = selectedId;
    reuse.hidden = true;
    evidence.hidden = true;
    cancel.disabled = true;
    request();
  };
  cancel.onclick = () => {
    cancelling = selectedId;
    refreshLog.disabled = cancel.disabled = true;
    request("jobCancel");
  };
  // Discover jobs started from another window when returning to this one.
  window.addEventListener("focus",()=>{ if (!cancelling) request(); });
  api.onMessage(message=>{
    if (message.type === "clear") { conversationKey=undefined; timeTurn(false); reset(); }
    if (message.type === "running") { timeTurn(true); conversationKey=message.conversationKey; clearSelection(); }
    if (message.type === "agentJobStarted" && message.conversationKey===conversationKey && message.workspaceKey===workspaceKey) {
      if (sessionId && sessionId!==message.sessionId) return;
      sessionId=message.sessionId;
      items=[message.job,...items.filter(item=>item.id!==message.job.id)];
      updateToggle();
      showTurnJobs();
      if (!cancelling) request();
    }
    if (message.type === "finished" || (message.type === "error" && !message.background)) timeTurn(false);
    if (message.type === "location" && workspaceKey !== message.workspaceKey) {
      reset();
      workspaceKey = message.workspaceKey;
    }
    if (message.type === "ready") {
      if (sessionId !== message.sessionId) reset();
      if (conversationKey !== message.conversationKey) clearSelection();
      conversationKey = message.conversationKey;
      sessionId = message.sessionId;
      if (!cancelling) request();
    }
    if (message.type === "jobs" && message.sessionId === sessionId && !cancelling) request();
    if (message.type !== "jobMonitor" || message.ticket !== ticket) return;
    cancelling = undefined;
    refreshLog.disabled = false;
    if (message.stale) return;
    if (message.error) {
      if (!panel.hidden) by("jobMonitorState").textContent = message.error;
    } else {
      items = message.items;
      updateToggle();
      showTurnJobs();
      if (jobLink && !items.some(item=>item.id===selectedId)) {
        const link=jobLink;
        closePanel();
        link.textContent="Output unavailable in this conversation";
        link.disabled=true;
      } else if (!items.length) closePanel();
      if (!panel.hidden) renderPanel(message);
    }
    if (message.ticket === ticket && (items.some(active) || (!panel.hidden && message.error)))
      timer = setTimeout(request,message.error ? 4000 : 1000);
  });
})();
