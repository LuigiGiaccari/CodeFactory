function paintedSearchLine(text,path) {
  return desktopSyntax.slices(text,path.split(".").at(-1));
}

function excerptLineRanges(lines,limit=Infinity) {
  const runs=[];
  for (const n of [...new Set(lines)].sort((a,b)=>a-b)) {
    if (runs.at(-1)?.last===n-1) runs.at(-1).last=n;
    else runs.push({first:n,last:n});
  }
  return runs.slice(0,limit).map(r=>r.first===r.last?r.first:r.first+"–"+r.last).join(", ")+
    (runs.length>limit ? " +"+(runs.length-limit)+" more" : "");
}

function revisionMatches(lines,{term,matchCase,wholeWord}) {
  if (!term) return [];
  const literal=term.replace(/[.*+?^${()|[\]\\]/g,"\\$&");
  const pattern=wholeWord ? "(?<![$\\p{ID_Continue}])"+literal+"(?![$\\p{ID_Continue}])" : literal;
  const rx=new RegExp(pattern,matchCase?"u":"iu");
  return lines.flatMap((line,i)=>rx.test(line)?[i]:[]);
}

function filenamePatterns(value) {
  const pattern=value.replace(/\{([^{}]*)\}/g,(_,list,offset)=>{
    const start=value.slice(0,offset).split(",").at(-1).trim();
    if (!start || !list.includes(",") || !list.split(",").every(s=>/^[\w.-]+$/.test(s.trim()))) return "{";
    return list.split(",").map(s=>s.trim()).join(", "+start);
  });
  if (/[{}]/.test(pattern) || /\}[^,\s]/.test(value)) throw Error("Use *.js, *.json or *.{js,json} for file extensions.");
  if (pattern.length>256) throw Error("Shorten the filename patterns to 256 characters after expansion.");
  return pattern;
}

function cancelledPatterns(parts) {
  const values=parts.map(s=>s.trim()).filter(Boolean);
  return new Set(values.filter(s=>!s.startsWith("!") && values.includes("!"+s)));
}

// Both drafts share the same range calculation. Preserve insertion order by file,
// sorting only within each file, and never merge across an excluded line.
function repairedPicks(picks,original,replacement,lineKey) {
  const result=new Map();
  for (const [key,value] of picks) {
    if (key!==original) result.set(key,value);
    else if (replacement) result.set(lineKey(replacement),replacement);
  }
  return result;
}

// A line shared by two queries can carry both visible and hidden excerpts.
function partitionSearchPick(item,row,insideSelection) {
  if (!row || row.match.revision!==item.revision) return {hidden:item};
  const hits=item.only?.length ? item.only : item.hits;
  if (!hits?.length || (!item.only && !insideSelection)) return {visible:item};
  const current=hit=>row.hits.some(other=>other.column===hit.column && other.length===hit.length);
  const piece=only=>only.length ? {...item,only,wholeLine:!insideSelection && item.wholeLine} : undefined;
  return {visible:piece(hits.filter(current)),hidden:piece(hits.filter(hit=>!current(hit)))};
}

function excerptPlan(picks,padding,keyOf) {
  const files=new Map(),ranges=[],previewRanges=[];
  for (const item of picks.values()) {
    const key=keyOf(item);
    if (!files.has(key)) files.set(key,[]);
    files.get(key).push(item);
  }
  function extend(list,item,startLine,endLine) {
    const {path,repository,line,revision}=item, previous=list.at(-1);
    if (previous && !previous.column && keyOf(previous)===keyOf(item) && previous.revision===revision && startLine<=previous.endLine+1) {
      previous.endLine=endLine;
      previous.lines.push(line);
    } else list.push({path,repository,revision,startLine,endLine,padding,lines:[line]});
  }
  for (const lines of files.values()) {
    const excluded=new Set(lines.filter(item=>item.excluded).map(item=>item.line));
    const firstRange=ranges.length;
    for (const item of lines.sort((a,b)=>a.line-b.line)) {
      const {line}=item;
      if (!padding && item.only?.length && !item.wholeLine) {
        const {path,repository,revision}=item;
        for (const {column,length} of item.only) {
          const piece={path,repository,revision,startLine:line,endLine:line,lines:[line],column,endColumn:column+length-1,padding:0};
          previewRanges.push(piece);
          if (!item.excluded) ranges.push(piece);
        }
        continue;
      }
      const startLine=Math.max(1,line-padding), endLine=line+padding;
      extend(previewRanges,item,startLine,endLine);
      if (item.excluded) continue;
      let first=line, last=line;
      while (first>startLine && !excluded.has(first-1)) first--;
      while (last<endLine && !excluded.has(last+1)) last++;
      extend(ranges,item,first,last);
    }
    for (const range of ranges.slice(firstRange)) {
      const nearby=[...excluded].filter(line=>line>=range.startLine-5 && line<=range.endLine+5);
      if (nearby.length) range.excluded=nearby;
    }
  }
  return {files,ranges,previewRanges};
}

// Search only a bounded window around the old position. The whole selection
// (including its exclusions) must identify a single destination.
function shiftedBlock(items,file) {
  if (items.some(item=>!item.anchor)) return;
  const lines=file.text.replace(/^\uFEFF/,"").split(/\r\n?|\n/);
  const candidates=[];
  for (let shift=-24;shift<=24;shift++) {
    if (!items.every(({line,anchor})=>{
      const i=line+shift-(file.firstLine || 1);
      if (lines[i]!==anchor.text) return false;
      const before=(lines[i-1] || "").slice(-64), after=(lines[i+1] || "").slice(0,64);
      if (!shift) return before===anchor.before && after===anchor.after &&
        !(lines[i-1]===anchor.text && lines[i+1]===anchor.text);
      return items.length>1 ? before===anchor.before || after===anchor.after :
        before===anchor.before && after===anchor.after;
    })) continue;
    candidates.push(shift);
  }
  if (candidates.length===1) return candidates[0];
}

function createFileTextSearch(by, search, openMatch, currentFile, excerpts, attached, peek, draft, chatKey=()=>"") {
  const dialog = by("fileTextDialog"), input = by("fileTextInput");
  const results = by("fileTextResults"), status = by("fileTextStatus");
  const folder = by("fileTextFolder"), pattern = by("fileTextPattern");
  const filters = by("fileTextFilters"), scope = by("fileTextScope"), chips = by("fileTextChips");
  const repository = by("fileTextRepository");
  const clearPaths = by("fileTextClearPaths");
  const matchCase = by("fileTextMatchCase"), wholeWord = by("fileTextWholeWord");
  let generation = 0, timer, pending, acceptFirst = false;
  const skipped = by("fileTextSkipped"), files = by("fileTextFile"), back = by("fileTextWorkspace");
  const navigation = by("matchNavigation");
  const fileNav=by("fileTextNavigation"),fileIndex=by("fileTextFileIndex");
  const prevFile=by("fileTextPreviousFile"),nextFile=by("fileTextNextFile");
  const more = by("fileTextMore"), groups = new Map(), skippedFiles = new Map(), unavailable = new Set();
  let continuation, lineCount = 0, skippedCount = 0;
  let matches = [], selected = -1, scrollTop = 0, targetMark;
  const prevHit=by("fileTextPrevHit"), nextHit=by("fileTextNextHit"), position=by("fileTextPosition");
  const returnHit=by("fileTextReturn");
  function offscreen() {
    if (!targetMark?.isConnected || !results.clientHeight) return false;
    const top=targetMark.closest("details")?.querySelector("summary")?.offsetHeight || 0;
    const row=targetMark.closest(".file-text-match")?.getBoundingClientRect();
    const box=results.getBoundingClientRect();
    const rect=row && row.height<=results.clientHeight-top ? row : targetMark.getBoundingClientRect();
    return rect.top<box.top+top || rect.bottom>box.bottom;
  }
  function updateReturn() { returnHit.hidden=!offscreen(); }
  function revealTarget() {
    if (offscreen()) targetMark.scrollIntoView({block:"center",inline:"nearest"});
    // Only settle after navigation or a resize. Manual wheel/trackpad scrolling
    // must not be pulled back to the currently selected match.
    const row=targetMark?.closest(".file-text-match");
    if (row && results.clientHeight && results.scrollTop>0) {
      const box=results.getBoundingClientRect();
      const header=row.closest("details").querySelector("summary");
      const top=box.top+header.offsetHeight;
      for (let first=row; first?.classList.contains("file-text-match"); first=first.previousElementSibling) {
        const bounds=first.getBoundingClientRect();
        if (bounds.top>=top-.5) continue;
        if (bounds.bottom>top+.5 && first!==row) {
          const down=bounds.bottom-top, up=top-bounds.top;
          if (row.getBoundingClientRect().bottom+up<=box.bottom+.5) results.scrollTop-=up;
          else results.scrollTop+=down;
        }
        break;
      }
    }
    updateReturn();
  }
  returnHit.onclick=()=>{
    revealTarget();
    targetMark?.closest("button")?.focus({preventScroll:true});
  };
  results.addEventListener("scroll",updateReturn);
  new ResizeObserver(()=>{
    if (returnHit.hidden) revealTarget();
    else updateReturn();
  }).observe(results);
  function showPosition() {
    const multiple=targetMark && matches.length>1;
    prevHit.hidden=nextHit.hidden=!multiple;
    position.textContent=targetMark ? "Match "+(Number(targetMark.dataset.occurrence)+1)+" / "+matches.length+
      (continuation ? "+" : "") : "";
    position.tabIndex=targetMark && continuation ? 0 : -1;
    position.title=targetMark && continuation ? "More matches are available. Choose Load more to see them." : "";
    position.ariaDescription=position.title || null;
  }
  function showTarget(mark) {
    if (targetMark) delete targetMark.dataset.target;
    targetMark=mark;
    returnHit.hidden=true;
    if (mark) mark.dataset.target="";
    markCurrentPick();
    showPosition();
    showShortcut();
  }
  function stepHit(direction,focus) {
    const marks=[...results.querySelectorAll("details[open] mark")];
    if (!marks.length) return;
    const mark=marks[(marks.indexOf(targetMark)+direction+marks.length)%marks.length];
    showTarget(mark);
    if (focus) mark.closest("button").focus({preventScroll:true});
    else {
      fileIndex.selectedIndex=[...results.children].indexOf(mark.closest("details"));
      fileButtons();
    }
    mark.scrollIntoView({block:"nearest"});
    revealTarget();
  }
  prevHit.onclick=()=>stepHit(-1,false);
  nextHit.onclick=()=>stepHit(1,false);
  let selectedPath, selectedRepository, selection;
  const selectionScope=by("fileTextSelectionScope");
  const within=()=>selectedPath && selection?.path===selectedPath && selectionScope.getAttribute("aria-pressed")==="true";
  const bounds=()=>selection.first+":"+selection.start+"–"+selection.last+":"+(selection.end-1);
  selectionScope.onclick=()=>{
    selectionScope.setAttribute("aria-pressed",String(!within()));
    refresh();
  };
  const batch=by("fileTextBatch"), context=by("fileTextContext"), add=by("fileTextAdd");
  const preview=by("fileTextPreview"), contents=by("fileTextExcerpts"), body=dialog.querySelector(".file-text-body");
  const undo=by("fileTextUndo"), clearHere=by("fileTextClearResults"), restore=by("fileTextRestore");
  let selectionAnchor, clearUndo;
  const splitPattern=by("fileTextSplitPattern");
  const setAside=by("fileTextSetAside");
  const split=by("fileTextSplitBatch"), nextBatch=by("fileTextNextBatch"), size=by("fileTextBatchSize");
  const inDraft=by("fileTextViewDraft"), skipAttached=by("fileTextSkipDraft");
  let queued, pendingPicks, decisions;
  function inQueue(key) {
    const item=queued?.chat===chatKey() && queued.picks.get(key);
    return !editing && item && !item.excluded;
  }
  const earlier=by("fileTextEarlier"), visibleAdd=by("fileTextVisible");
  const notice=by("fileTextBatchNotice"), retry=by("fileTextRetry"), clear=by("fileTextClearSelection");
  const picked=new Map(), tray=by("fileTextSelectedLines"), batches=by("excerptBatches");
  const fileKey=item=>JSON.stringify([item.repository || "",item.path]);
  const lineKey=item=>JSON.stringify([item.repository || "",item.path,item.line]);
  // Query text and path filters stay in this tab. The draft stores only the
  // selected line numbers, source revision and surrounding context.
  const searches=new Map();
  let ranges=[], previewRanges=[], selectionVersion=0, reading=false, editing, previewPage=0;
  const hint=by("fileTextHint"),openLine=by("fileTextOpen");
  const currentLine=()=>targetMark?.closest("details[open] button") || results.querySelector("details[open] button");
  openLine.onclick=()=>currentLine()?.click();
  const review=by("fileTextReview"), queueReview=by("fileTextQueueReview"), conflict=by("fileTextConflict"), retryCase=by("fileTextRetryCase");
  function reviewNode(tag,text,parent=review) {
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  }
  function reviewAction(label,action,parent=review) {
    const button=reviewNode("button",label,parent);
    button.type="button";
    button.onclick=action;
    return button;
  }
  function beginReview(title,detail) {
    review.replaceChildren();
    reviewNode("h2",title).id="fileTextReviewHeading";
    reviewNode("p",detail);
    if (!review.open) review.showModal();
  }
  dialog.addEventListener("close",()=>review.close());
  function rangeName(range,source=picked) {
    const item=source.get(lineKey({...range,line:range.lines[0]}));
    return (item?.name || range.path)+":"+range.startLine+(range.startLine<range.endLine ? "–"+range.endLine : "");
  }
  const allOutside=()=>!editing && ranges.length && ![...picked.values()].some(item=>!item.excluded && selectedHere(item));
  function confirmEarlier() {
    const version=selectionVersion,chat=chatKey();
    beginReview("Review earlier selections","All selected lines are outside these results. Check the paths and ranges before adding to this draft.");
    const list=reviewNode("ol","");
    for (const range of ranges) {
      const row=reviewNode("li","",list), details=reviewNode("details","",row);
      const hits=range.lines.map(line=>picked.get(lineKey({...range,line})));
      const summary=reviewNode("summary",rangeName(range)+" · "+range.padding+" surrounding lines",details);
      summary.title="Inspect matching text and surrounding lines";
      reviewNode("strong",[...new Set(hits.map(item=>item.term).filter(Boolean))].join(" · "),details);
      const body=reviewNode("pre","Loading preview…",details);
      details.ontoggle=async()=>{
        if (!details.open) return;
        try {
          const [selection]=await excerpts([range],false);
          body.textContent=selection.text.slice(0,2000)+(selection.text.length>2000?"…":"");
        } catch {body.textContent="The selection changed. Verify the source before adding.";}
      };
      reviewAction("Uncheck",()=>{
        if (version!==selectionVersion || chat!==chatKey()) return review.close();
        hits.forEach(hit=>unselect(hit,true));
        updateBatch();
        if (ranges.length && !add.disabled) confirmEarlier();
        else review.close();
      },row);
    }
    reviewAction("Cancel",()=>review.close()).focus();
    reviewAction(add.textContent.split(" · ")[0],()=>{
      review.close();
      if (version===selectionVersion && chat===chatKey() && dialog.open && !add.disabled) void collect(true);
    }).className="primary";
  }
  function queueSnapshot(file,line) {
    const rows=file.text.replace(/^\uFEFF/,"").replace(/(?:\r\n|\r|\n)$/,"").split(/\r\n?|\n/);
    const i=line-(file.firstLine || 1);
    if (i<0 || i>=rows.length || i<5 && file.firstLine>1 || i+5>=rows.length && file.hasNext) return;
    const saved=Array.from({length:11},(_,n)=>rows[i-5+n]);
    if (saved.join("").length<=16384) return saved;
  }
  function sameContext(saved,file,padding) {
    const now=queueSnapshot(file,saved.line);
    if (!now) return false;
    if (saved.snapshot) return now.every((line,i)=>Math.abs(i-5)>padding || saved.snapshot[i]===line);
    return padding===0 && now[5]===saved.anchor?.text;
  }
  function queueLabels() {
    const warnings=queued?.warnings;
    queueReview.textContent="Review queue"+(warnings?.size ? " · "+warnings.size+" need attention" : "");
    for (const {lines} of groups.values()) for (const {match,check} of lines.values()) {
      const key=lineKey(match), wrapper=check.parentElement;
      wrapper.toggleAttribute("data-queued",!!inQueue(key));
      if (inQueue(key) && warnings?.has(key)) wrapper.dataset.issue=warnings.get(key);
      else delete wrapper.dataset.issue;
    }
  }
  queueReview.onclick=()=>showQueue();
  function showQueue(focusKey) {
    if (!queued || queued.chat!==chatKey() || reading) return;
    const queue=queued,version=selectionVersion;
    const later=excerptPlan(queue.picks,Number(queue.padding),fileKey).ranges;
    const free=remaining()-ranges.length;
    beginReview("Next draft · "+later.length+" queued",ranges.length+" now · "+Math.max(0,free)+" free slots. "+
      (free>0 ? "Move an excerpt into a free slot." : ranges.length ? "Exchange two excerpts or uncheck one in the current selection." :
        "Remove an attachment in your draft to free a slot. The queue stays here."));
    if (ranges.length) reviewNode("label","Outgoing excerpt").htmlFor="fileTextOutgoing";
    const exchanges=[], verified=new Map(), checks=new Map(), pages=new Map();
    const target=reviewNode("select","");
    target.id="fileTextOutgoing";
    target.setAttribute("aria-label","Exchange with current excerpt");
    ranges.forEach((range,index)=>target.add(new Option(rangeName(range),index)));
    target.hidden=!ranges.length;
    const keys=range=>range.lines.map(line=>lineKey({...range,line}));
    const identity=range=>JSON.stringify(keys(range));
    if (queue.outgoing) {
      const index=ranges.findIndex(r=>identity(r)===queue.outgoing);
      if (index!==-1) target.value=String(index);
      else {
        target.selectedIndex=-1;
        reviewNode("p","The outgoing selection changed. Choose a replacement before exchanging.");
      }
    }
    const progress=reviewNode("strong","");
    const filter=reviewAction("Needs attention",()=>{
      queue.issues=!queue.issues;
      summarize();
    });
    const refresh=reviewAction("Refresh unchanged",()=>{
      if (!review.open || queue!==queued || queue.chat!==chatKey() || version!==selectionVersion || reading) return;
      for (const [id,revision] of verified) queue.picks.set(id,{...queue.picks.get(id),revision});
      updateBatch();
      showQueue();
    });
    const summarize=()=>{
      let changed=0,unavailable=0,waiting=0;
      for (const [row,state] of checks) {
        row.hidden=!!queue.issues && state==="ready";
        if (state==="unavailable") unavailable++;
        if (state==="changed") changed++;
        if (state==="checking") waiting++;
      }
      progress.textContent=" "+changed+" changed · "+unavailable+" unavailable"+(waiting?" · Checking "+waiting:"");
      filter.setAttribute("aria-pressed",String(!!queue.issues));
      filter.textContent=queue.issues?"Show all":"Needs attention";
      refresh.hidden=!verified.size;
      refresh.textContent="Refresh unchanged ("+verified.size+")";
      refresh.disabled=!!waiting;
    };
    function projection(r,source) {
      const page=pages.get(fileKey(r));
      if (!page || page.revision!==r.revision || r.startLine<page.first) return rangeName(r,source)+" · preview pending";
      if (page.more && r.endLine>page.last) return rangeName(r,source)+" · partial preview";
      const bounded={...r,endLine:Math.min(page.last,r.endLine)};
      const content=page.rows.slice(r.startLine-page.first,bounded.endLine-page.first+1).join("\n");
      return rangeName(bounded,source)+" · ≈"+Math.ceil(content.length/4)+" tokens";
    }
    function project(range,exchange) {
      const incoming=keys(range), outgoing=exchange ? keys(ranges[Number(target.value)]) : [];
      function replace(source,remove,insert,other) {
        const updated=new Map();
        const include=()=>insert.forEach(id=>updated.set(id,other.get(id)));
        for (const [id,item] of source) {
          if (id===remove[0]) include();
          if (!remove.includes(id) && !insert.includes(id)) updated.set(id,item);
        }
        if (!remove.length) include();
        return updated;
      }
      const current=replace(picked,outgoing,incoming,queue.picks);
      const next=replace(queue.picks,incoming,outgoing,picked);
      const currentPlan=excerptPlan(current,Number(context.value),fileKey);
      const laterPlan=excerptPlan(next,Number(queue.padding),fileKey);
      const describe=(plan,ids,source)=>plan.ranges.filter(r=>keys(r).some(id=>ids.includes(id)))
        .map(r=>projection(r,source)).join(", ")+" ("+plan.ranges.length+" slots)";
      const summary="Now "+describe(currentPlan,incoming,current)+(exchange?" · Next "+describe(laterPlan,outgoing,next):"");
      return {current,next,currentPlan,summary};
    }
    function transfer(range,exchange) {
      if (queue!==queued || queue.chat!==chatKey() || version!==selectionVersion || reading) return review.close();
      const {current,next,currentPlan}=project(range,exchange);
      if (currentPlan.ranges.length>remaining()) {
        review.querySelector("p").textContent="The new ranges need more slots. Try a different exchange.";
        return;
      }
      const saved={...queue}, previous=new Map(picked);
      queue.picks=next;
      queue.count=excerptPlan(next,Number(queue.padding),fileKey).ranges.length;
      if (!queue.count) queued=undefined;
      picked.clear();
      current.forEach((item,key)=>picked.set(key,item));
      review.close();
      syncChecks();
      updateBatch();
      undo.hidden=false;
      undo.textContent=exchange?"Undo exchange":"Undo move";
      undo.title="Restore the previous queue and current selections";
      undo.onclick=()=>{
        if (saved.chat!==chatKey() || reading) return;
        queued=saved;
        picked.clear();
        previous.forEach((v,k)=>picked.set(k,v));
        syncChecks();
        updateBatch();
        if (picked.size) void collect(false);
      };
      void collect(false);
    }
    const list=reviewNode("ol","");
    for (const range of later) {
      const row=reviewNode("li",rangeName(range,queue.picks),list);
      checks.set(row,"checking");
      const detail=reviewNode("details","",row);
      reviewNode("summary","Inspect text and context",detail);
      const preview=reviewNode("pre","",detail);
      const move=free>0 && reviewAction("Move here",()=>transfer(range,false),row);
      const exchange=ranges.length && reviewAction("Exchange",()=>transfer(range,true),row);
      const forecast=reviewNode("div","",row);
      const status=reviewNode("div","Checking saved selection…",row);
      const members=keys(range).map(key=>queue.picks.get(key));
      const savedText=(items)=>items.map(({line,anchor})=>!anchor ? line+" · Text unavailable" :
        [anchor.before,line+"  "+anchor.text,anchor.after].filter(Boolean).join("\n")).join("\n");
      exchanges.push(()=>{
        const outgoing=target.selectedIndex<0?undefined:ranges[Number(target.value)];
        preview.textContent="Queued\n"+savedText(members)+(outgoing ?
          "\n\nOutgoing\n"+savedText(keys(outgoing).map(id=>picked.get(id))) : "");
        if (exchange) {
          exchange.textContent=outgoing?"Exchange "+rangeName(outgoing)+" for "+rangeName(range,queue.picks):"Choose outgoing excerpt";
          exchange.disabled=!outgoing || checks.get(row)!=="ready";
        }
        forecast.textContent=[move && "Move → "+project(range,false).summary,
          exchange && outgoing && "Exchange → "+project(range,true).summary].filter(Boolean).join(" · ");
      });
      const active=()=>row.isConnected && review.open && queue===queued && queue.chat===chatKey() && version===selectionVersion;
      if (move) move.disabled=true;
      if (exchange) exchange.disabled=true;
      const check=async()=>{
        for (const saved of members) {
          let file;
          try {file=await peek(saved);} catch {}
          if (!active()) return;
          if (file) {
            const rows=file.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/),first=file.firstLine||1;
            pages.set(fileKey(saved),{rows,first,last:first+rows.length-1,revision:file.revision,
              more:file.hasNext ?? !!file.truncated});
          }
          queue.warnings.delete(lineKey(saved));
          if (file?.revision===saved.revision && file) continue;
          queue.warnings.set(lineKey(saved),file?"Changed":"Unavailable");
          checks.set(row,file?"changed":"unavailable");
          const original=lineKey(saved);
          const change=replacement=>{
            if (!active()) return;
            queue.warnings.delete(original);
            queue.picks=repairedPicks(queue.picks,original,replacement,lineKey);
            const prior=queue.count;
            queue.count=excerptPlan(queue.picks,Number(queue.padding),fileKey).ranges.length;
            if (!queue.count) queued=undefined;
            syncChecks();
            updateBatch();
            if (queued) {
              showQueue();
              if (replacement && prior>queue.count) by("fileTextReviewHeading").append(" · Merged adjacent excerpts");
            }
            else review.close();
          };
          status.textContent=(file?"Changed":"Unavailable")+" · Line "+saved.line+" ";
          const compare=reviewNode("details","",status);
          reviewNode("summary","Compare saved text",compare);
          reviewNode("pre",savedText([saved]),compare);
          if (file) {
            const lines=file.text.replace(/^\uFEFF/,"").split(/\r\n?|\n/),base=file.firstLine||1;
            const matches=revisionMatches(lines,saved), offset=saved.line-base;
            if (sameContext(saved,file,Number(queue.padding))) {
              verified.set(original,file.revision);
              status.prepend("Hit and requested context unchanged · ");
            }
            const select=reviewNode("select","",compare);
            select.setAttribute("aria-label","Replace queued line "+saved.line);
            for (const i of [...new Set([...matches,offset,...lines.keys()])]) if (lines[i]!==undefined && lines[i].trim()) {
              const id=lineKey({...saved,line:i+base});
              if (id!==original && (queue.picks.has(id)||picked.has(id))) continue;
              select.add(new Option((i+base)+" · "+lines[i].slice(0,90),i));
            }
            const text=reviewNode("pre","",compare);
            const note=reviewNode("div","",compare);
            const replace=reviewAction("Replace queued line",()=>{
              const i=Number(select.value);
              change({...saved,line:base+i,revision:file.revision,snapshot:queueSnapshot(file,base+i),hits:[],origin:undefined,column:undefined,
                anchor:{text:lines[i],before:(lines[i-1]||"").slice(-64),after:(lines[i+1]||"").slice(0,64)}});
            },compare);
            replace.disabled=!select.length;
            select.onchange=()=>{
              const i=Number(select.value), hit=matches.includes(i);
              const n=Number(queue.padding);
              text.textContent=lines.slice(Math.max(0,i-n),i+n+1).join("\n");
              note.textContent=hit?"Matches the original search":"No match for “"+(saved.term||queue.query)+"”.";
              replace.textContent=hit?"Replace queued line":"Use as a manual excerpt";
            };
            select.onchange();
          } else {
            const locate=reviewAction("Locate source",()=>{
              locate.disabled=true;
              document.dispatchEvent(new CustomEvent("find-attachment-source",{detail:{
                name:saved.path.split("/").at(-1),repository:saved.repository,saved:saved.anchor?.text || "",
                location:{startLine:saved.line,endLine:saved.line},
                done:async candidates=>{
                  if (!active()) return;
                  locate.remove();
                  let matches=0;
                  for (const candidate of candidates) {
                    const moved={...saved,path:candidate.path,name:[saved.repositoryLabel,candidate.path].filter(Boolean).join(" · ")};
                    if (queue.picks.has(lineKey(moved)) || picked.has(lineKey(moved))) continue;
                    let latest;
                    try { latest=await peek(moved); } catch { continue; }
                    if (!active()) return;
                    if (!latest || !sameContext(saved,latest,Number(queue.padding))) continue;
                    matches++;
                    reviewAction("Use "+candidate.path+" · Exact match",()=>change({...moved,revision:latest.revision,
                      snapshot:queueSnapshot(latest,moved.line),origin:undefined}),status);
                  }
                  if (!matches) reviewNode("span","No exact match for this hit and context.",status);
                }
              }}));
            },status);
          }
          reviewAction("Drop line",()=>change(),status);
          return;
        }
        status.textContent="";
        checks.set(row,"ready");
        if (move) move.disabled=false;
      };
      const redraw=exchanges.at(-1);
      void check().then(()=>{if (active()) {redraw();summarize();queueLabels();}});
      if (focusKey && keys(range).includes(focusKey)) {
        row.prepend("Selected queued result · ");
        list.prepend(row);
      }
    }
    target.onchange=()=>{
      if (target.selectedIndex!==-1) queue.outgoing=identity(ranges[target.selectedIndex]);
      exchanges.forEach(update=>update());
    };
    summarize();
    target.onchange();
    if (!ranges.length && free<=0) reviewAction("Return to draft",()=>{review.close();dialog.close();by("prompt").focus();});
    reviewAction("Close",()=>review.close()).focus();
  }
  function offerChanges(unresolved) {
    const pending=decisions?.chat===chatKey() ? decisions.pending : [];
    for (const item of unresolved) if (!item.excluded && !pending.some(saved=>lineKey(saved)===lineKey(item))) pending.push(item);
    if (!pending.length) return;
    const chat=chatKey(), changes=by("fileTextChanges");
    decisions={chat,pending};
    let index=0,request=0;
    async function compare() {
      const ticket=++request;
      if (chat!==chatKey() || !dialog.open || !pending.length) return review.close();
      index=(index+pending.length)%pending.length;
      const item=pending[index], label=item.name+":"+item.line;
      beginReview("Changed lines · "+(index+1)+" of "+pending.length,label);
      reviewNode("strong","Original selection");
      reviewNode("pre",item.anchor?.text ?? "Original text unavailable");
      reviewNode("strong","Current file");
      const current=reviewNode("pre","Reading…");
      const step=offset=>{ index+=offset; void compare(); };
      if (pending.length>1) {
        reviewAction("Previous",()=>step(-1));
        reviewAction("Next",()=>step(1));
      }
      function decide(revision) {
        if (chat!==chatKey() || !dialog.open || !review.open) return review.close();
        if (revision) picked.set(lineKey(revision),revision);
        pending.splice(index,1);
        if (!pending.length) decisions=undefined;
        syncChecks();
        updateBatch();
        if (!pending.length) return review.close();
        index%=pending.length;
        show();
        void compare();
      }
      reviewAction("Leave out",()=>decide());
      const accept=reviewAction("Accept revision",()=>{});
      accept.disabled=true;
      reviewAction("Close",()=>review.close()).focus();
      try {
        const file=await peek(item);
        if (!review.open || ticket!==request || chat!==chatKey()) return;
        const lines=file.text.replace(/^\uFEFF/,"").split(/\r\n?|\n/);
        const offset=item.line-(file.firstLine || 1);
        const term=item.term;
        const candidates=revisionMatches(lines,item);
        const conflict=reviewNode("details","");
        const description=reviewNode("summary","",conflict);
        const other=reviewNode("pre","",conflict);
        current.after(conflict);
        let at=candidates.length===1 ? candidates[0] : offset;
        const origin=file.firstLine || 1;
        const showLine=()=>{
          const line=at+origin,text=lines[at];
          accept.disabled=true;
          conflict.open=false;
          conflict.hidden=true;
          if (text===undefined) { current.textContent="Line unavailable. Choose another line.";return; }
          current.textContent=lines.slice(Math.max(0,at-1),at+2).map((s,i)=>{
            const n=Math.max(0,at-1)+i+origin;
            return (n===line?"› ":"  ")+n+"  "+s;
          }).join("\n");
          const anchor={text,before:(lines[at-1] || "").slice(-64),after:(lines[at+1] || "").slice(0,64)};
          const next={...item,line,revision:file.revision,anchor,origin:undefined,hits:[],column:undefined};
          const id=lineKey(next);
          if (picked.has(id) || inQueue(id)) {
            const saved=picked.get(id) || queued.picks.get(id);
            conflict.hidden=false;
            description.textContent="Already selected or queued · Inspect "+saved.name+":"+saved.line;
            other.textContent=(picked.has(id)?"Current selection":"Next draft")+" · "+(saved.anchor?.text||"No preview");
            return;
          }
          accept.textContent=candidates.length===1 && candidates[0]===at ? "Accept revision" : "Use current line "+line;
          accept.disabled=false;
          accept.onclick=()=>decide(next);
        };
        {
          const message=reviewNode("p",candidates.length ? candidates.length+" possible "+(candidates.length===1?"line":"lines")+" for “"+item.term+"”. Check the text." :
            term ? "No match for “"+item.term+"” in this preview. Check the current line." : "Check the current line.");
          message.append([item.matchCase&&"Match case",item.wholeWord&&"Whole word"].filter(Boolean).map(s=>" · "+s).join(""));
          const choose=reviewNode("select","",message);
          choose.setAttribute("aria-label","Choose a replacement line");
          const indexes=[...new Set([...candidates,...Array.from({length:51},(_,i)=>offset+i-25)])].filter(i=>lines[i]!==undefined);
          for (const i of indexes.slice(0,256)) choose.add(new Option((i+origin)+" · "+lines[i].slice(0,78),i));
          choose.value=String(at);
          choose.onchange=()=>{at=Number(choose.value);showLine();};
          current.before(message);
        }
        showLine();
      } catch { current.textContent="Line unavailable. Leave it out or check the source."; }
    }
    function show() {
      changes.hidden=batch.hidden=false;
      changes.textContent="Compare "+pending[0].name+":"+pending[0].line+(pending.length>1 ? " +"+(pending.length-1) : "");
      changes.onclick=compare;
    }
    show();
  }
  function showShortcut() {
    const active=document.activeElement;
    const row=currentLine();
    openLine.hidden=!row || !!picked.size;
    if (!openLine.hidden) openLine.textContent="Open line "+row.dataset.line+" ↵";
    const shortcut=!batch.hidden && !retry.hidden ? ["Ctrl+Enter","refresh results"] : !batch.hidden && !add.disabled ? ["Ctrl+Enter",allOutside() ? "review" : editing ? "update" : "add"] :
      active?.closest(".file-text-match") ? ["Space","select"] : null;
    hint.hidden=!shortcut;
    if (!shortcut) return;
    const key=document.createElement("kbd");
    key.textContent=shortcut[0];
    hint.replaceChildren(key," to "+shortcut[1]);
  }
  dialog.addEventListener("focusin",showShortcut);

  function editBatch(replacing,items) {
    clearUndo=undefined;
    const saved=searches.get(replacing.batch);
    workspaceResults=undefined;
    selectedPath=saved?.selectedPath;
    selectedRepository=saved?.selectedRepository;
    repository.value=saved?.repository || "";
    folder.value=saved?.folder || "";
    pattern.value=saved?.pattern || "";
    matchCase.checked=saved?.matchCase ?? true;
    wholeWord.checked=saved?.wholeWord ?? false;
    input.value=saved?.query || "";
    context.value=String(items[0].padding);
    editing=replacing;
    picked.clear();
    for (const {path,repository,revision,name,lines,excluded=[]} of items) {
      for (const line of [...excluded,...lines]) {
        const item={path,repository,revision,line,name,excluded:!lines.includes(line)};
        picked.set(lineKey(item),{...item,...saved?.hits.get(lineKey(item))});
      }
    }
    updateChips();
    setFiltersOpen(false);
    dialog.showModal();
    refresh();
    input.focus();
    input.select();
  }
  function attachmentBatches(items) {
    const groups=new Map();
    for (const {id,excerpt} of items) {
      if (!excerpt) continue;
      const {batch}=excerpt;
      if (!groups.has(batch)) groups.set(batch,{ids:[],entries:[]});
      const group=groups.get(batch);
      group.ids.push(id);
      group.entries.push(excerpt);
    }
    batches.replaceChildren();
    for (const [batch,{ids,entries}] of groups) {
      const row=document.createElement("div"), caption=document.createElement("span");
      const edit=document.createElement("button"), undo=document.createElement("button");
      const sources=new Map();
      for (const {name,lines} of entries) {
        if (!sources.has(name)) sources.set(name,[]);
        sources.get(name).push(...lines);
      }
      const describe=limit=>[...sources].map(([name,lines])=>name+" · "+(lines.length===1 ? "line " : "lines ")+excerptLineRanges(lines,limit)).join(" · ");
      caption.textContent=describe(3);
      caption.title=describe();
      row.setAttribute("role","group");
      row.setAttribute("aria-label",caption.textContent);
      edit.type=undo.type="button";
      edit.textContent="Edit selection";
      edit.title="Change these lines or their surrounding context in Search text";
      undo.textContent="Undo batch";
      undo.title="Remove only these search excerpts from the draft";
      const replacing={batch,ids};
      edit.onclick=()=>editBatch(replacing,entries);
      undo.onclick=async()=>{
        undo.disabled=edit.disabled=true;
        try {
          const chat=chatKey(), saved=searches.get(batch);
          await excerpts([],true,replacing,true);
          if (chat!==chatKey()) return;
          if (saved && saved.chat===chat) {
            const picks=new Map(pendingPicks?.chat===chat ? pendingPicks.picks : []);
            for (const [key,item] of saved.picks) if (!picks.has(key)) picks.set(key,item);
            pendingPicks={...saved,picks};
          }
          attached(0);
        } catch (error) {
          by("status").textContent=message(error);
          undo.disabled=edit.disabled=false;
        }
      };
      row.append(caption,edit,undo);
      if (queued?.chat===chatKey() && !batches.childElementCount) {
        const inspect=document.createElement("button"), slots=8-items.length;
        inspect.type="button";
        inspect.textContent=queued.count+" queued · "+slots+" free";
        inspect.title=queued.count>slots ? "Review queued excerpts. Free "+(queued.count-slots)+" more slots to attach them." : "Review queued excerpts";
        inspect.onclick=()=>{
          if (!queued || queued.chat!==chatKey()) return;
          input.value=queued.query;
          showDialog();
          showQueue();
        };
        row.append(inspect);
      }
      batches.append(row);
    }
  }
  const message=error=>error.message.replace(/^Error invoking remote method 'codefactory:files': (?:Error: )?/,"");
  const remaining=()=>8-by("attachment").childElementCount+(editing?.ids.length || 0);

  const excerptCount=()=>ranges.length+(ranges.length===1 ? " excerpt" : " excerpts");
  function showExcerpts(show) {
    const returning=!show && !contents.hidden;
    const source=selectedPath ? "Find in " +
      (selectedRepository ? [...repository.options].find(option=>option.value===selectedRepository)?.text + " · " : "") + selectedPath : "Search text";
    const excluded=show ? [...picked.values()].filter(item=>item.excluded).length : 0;
    by("fileTextHeading").textContent=show ? "Preview excerpts"+(excluded ? " · "+excluded+" excluded" : "") :
      (editing ? "Edit selection · " : "")+source;
    dialog.querySelector(".file-text-query").hidden=show;
    body.hidden=show;
    contents.hidden=!show;
    preview.setAttribute("aria-expanded",String(show));
    preview.textContent=show ? "Back to results" : "Preview";
    if (!show) {
      const suffix=document.createElement("span");
      suffix.textContent=" excerpts";
      preview.append(suffix);
    }
    if (!editing) scopeSummary();
    preview.title=show ? "Return to the matching lines" : "Read the full excerpts before attaching them";
    if (!show) {
      contents.replaceChildren();
      if (returning && targetMark?.isConnected) revealTarget();
    }
  }
  function showFileCounts() {
    const counts=new Map();
    for (const hit of picked.values()) {
      if (hit.excluded) continue;
      const key=fileKey(hit);
      counts.set(key,(counts.get(key) || 0)+1);
    }
    for (const [key,file] of groups) {
      const count=counts.get(key);
      // The position counter already covers a single group of one hit per line.
      file.badge.toggleAttribute("data-redundant",groups.size===1 && file.occurrences===file.lines.size);
      file.badge.textContent=file.caption+(count ? " · "+count+" selected" : "");
    }
  }
  function splitPick(item) {
    return partitionSearchPick(item,groups.get(fileKey(item))?.lines.get(item.line),within());
  }
  const selectedHere=item=>!!splitPick(item).visible;
  const visibleRange=r=>r.lines.every(line=>{
    const pick=picked.get(lineKey({...r,line})), visible=pick && splitPick(pick).visible;
    return !!visible && (r.column ? visible.only?.some(hit=>hit.column===r.column && hit.column+hit.length-1===r.endColumn)
      : !within() || (r.startLine>=selection.first && r.endLine<=selection.last &&
        (r.startLine!==selection.first || selection.start===1) && r.endLine!==selection.last));
  });
  const details=by("fileTextDetails");
  details.onclick=()=>details.setAttribute("aria-expanded",String(details.getAttribute("aria-expanded")!=="true"));
  function scopeSummary() {
    const active=[...picked.values()].filter(item=>!item.excluded);
    const outside=active.filter(item=>splitPick(item).hidden).length;
    const anyVisible=active.some(selectedHere);
    details.hidden=!picked.size;
    const exact=active.filter(item=>item.only?.length);
    const exactAll=by("fileTextExact");
    exactAll.hidden=context.value!=="0" || !active.some(item=>!item.only?.length && item.hits?.length);
    exactAll.onclick=()=>{
      for (const item of active) if (item.hits?.length) {
        item.only ||= item.hits.slice();
        item.wholeLine=false;
      }
      refreshBatch();
    };
    const wide=by("fileTextWholeLine");
    wide.hidden=!exact.length || context.value!=="0";
    const expanded=exact.length && exact.every(item=>item.wholeLine);
    wide.textContent=expanded?"Use matched text":"Use whole lines";
    wide.onclick=()=>{
      for (const item of exact) item.wholeLine=!expanded;
      refreshBatch();
    };
    by("fileTextPadding").textContent=" · "+(expanded && context.value==="0"?"Whole lines":context.selectedOptions[0].text);
    const excerpts=document.createElement("span");
    if (active.length!==ranges.length) excerpts.textContent=" · "+excerptCount();
    by("fileTextSelection").replaceChildren(active.length+" selected",excerpts,
      (picked.size>active.length ? " · "+(picked.size-active.length)+" excluded" : "")+
      (outside ? " · "+outside+" outside results" : ""));
    const visible=ranges.filter(visibleRange).length;
    earlier.hidden=!outside;
    visibleAdd.hidden=!outside || !!editing || !anyVisible;
    const older=ranges.length-visible;
    if (!editing) add.textContent="Add "+excerptCount()+(older ? " · "+older+" from earlier searches" : "");
    earlier.textContent=older?"Review earlier selections ("+older+")":"Review earlier selections";
    clearHere.hidden=!outside || !anyVisible;
    clear.textContent=outside ? "Clear all ("+active.length+")" : "Clear";
    clear.disabled=!picked.size;
  }
  function blocked() {
    return !ranges.length || ranges.length>remaining() || ranges.some(range=>range.endLine-range.startLine>=256) ||
      !editing && ranges.some(range=>draft?.covered(range));
  }
  function selectedHit() {
    const hit=matches[targetMark?.dataset.occurrence]?.match;
    const item=hit && picked.get(lineKey(hit));
    return item && !item.excluded && item.revision===hit.revision ? hit : undefined;
  }
  function markCurrentPick() {
    tray.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const hit=selectedHit();
    if (!hit) return;
    const key=lineKey(hit);
    const source=[...tray.querySelectorAll(".excerpt-source")].find(node=>node.dataset.key===key);
    source?.setAttribute("aria-current","true");
  }
  function updateBatch(keepUndo=false) {
    if (!keepUndo) clearUndo=undefined;
    showFileCounts();
    ++selectionVersion;
    showExcerpts(false);
    undo.hidden=true;
    undo.textContent="Undo";
    undo.onclick=null;
    by("fileTextChanges").hidden=retry.hidden=restore.hidden=true;
    restore.onclick=null;
    notice.textContent="";
    const {files,ranges:active,previewRanges:all}=excerptPlan(picked,Number(context.value),fileKey);
    ranges=active;
    previewRanges=all;
    let count=0;
    tray.replaceChildren();
    for (const lines of files.values()) {
      const file=lines.find(item=>!item.excluded);
      if (file) {
        const heading=document.createElement("strong");
        heading.textContent=file.name;
        heading.title=file.path || file.name;
        tray.append(heading);
      }
      for (const item of lines) {
        if (item.excluded) continue;
        count++;
        const {line,name}=item;
        const chip=document.createElement("span"), source=document.createElement("button");
        const remove=document.createElement("button"), label=document.createElement("span");
        chip.className="excerpt-chip";
        source.className="excerpt-source";
        source.dataset.key=lineKey(item);
        remove.className="excerpt-remove";
        remove.type=source.type="button";
        label.textContent="L"+line;
        source.append(label);
        source.title="Inspect "+name+":"+line+" with surrounding lines";
        source.setAttribute("aria-label",source.title);
        source.onclick=()=>collect(false,item);
        remove.title="Unselect "+name+":"+line;
        remove.setAttribute("aria-label",remove.title);
        remove.onclick=()=>{
          const index=[...tray.children].indexOf(chip);
          unselect(item,true);
          refreshBatch();
          (tray.children[index]?.lastElementChild || tray.lastElementChild?.lastElementChild || input).focus();
        };
        chip.append(source,remove);
        tray.append(chip);
      }
      // Compact only adjacent picks, retaining the original per-line controls.
      const selected=lines.filter(item=>!item.excluded);
      const chips=Array.from(tray.children).slice(-selected.length);
      for (let begin=0;begin<selected.length;) {
        const first=selected[begin];
        let end=begin+1;
        while (end<selected.length && selected[end].line===selected[end-1].line+1 &&
          selected[end].revision===first.revision) end++;
        if (end-begin>1) {
          const label=first.name+" · "+first.line+"–"+selected[end-1].line;
          const chip=document.createElement("span"), toggle=document.createElement("button"), remove=document.createElement("button");
          const children=chips.slice(begin,end), members=selected.slice(begin,end);
          chip.className="excerpt-chip";
          toggle.type=remove.type="button";
          toggle.className="excerpt-source";
          toggle.textContent="L"+first.line+"–"+selected[end-1].line;
          toggle.setAttribute("aria-label",label);
          function expand(open) {
            toggle.setAttribute("aria-expanded",String(open));
            for (const child of children) child.hidden=!open;
          }
          toggle.onclick=()=>expand(children[0].hidden);
          expand(false);
          remove.className="excerpt-remove";
          remove.title="Remove "+label;
          remove.setAttribute("aria-label",remove.title);
          remove.onclick=()=>clearPicks(false,undefined,members);
          chip.append(toggle,remove);
          children[0].before(chip);
        }
        begin=end;
      }
    }
    markCurrentPick();
    if (queued && queued.chat!==chatKey()) queued=undefined;
    queueReview.hidden=nextBatch.hidden=!queued || !!editing;
    if (queued) {
      nextBatch.textContent="Next draft · "+queued.count+(queued.count===1 ? " excerpt" : " excerpts")+
        (picked.size ? " · Rejoin" : " · Load");
      nextBatch.title="Review queued selections for "+queued.query+" · "+[...new Set([...queued.picks.values()].map(item=>item.name))].join(", ");
    }
    batch.hidden=!picked.size && !editing && !queued;
    if (decisions?.chat===chatKey() && decisions.pending.length) {
      const changes=by("fileTextChanges");
      changes.hidden=batch.hidden=false;
      changes.textContent="Compare "+decisions.pending.length+" unresolved lines";
    }
    queueLabels();
    inDraft.hidden=skipAttached.hidden=split.hidden=size.hidden=true;
    add.textContent=(editing ? "Update " : "Add ")+excerptCount();
    add.title=editing ? "Replace only the original batch in this draft (Ctrl+Enter)" : "Attach these lines to the current draft without sending (Ctrl+Enter)";
    scopeSummary();
    const available=remaining();
    const tooMany=ranges.length>available;
    setAside.hidden=true;
    setAside.replaceChildren();
    const existing=editing ? [] : ranges.filter(range=>draft?.covered(range));
    if (existing.length) {
      notice.textContent="Already in draft · Review the existing attachment.";
      inDraft.hidden=false;
      inDraft.onclick=()=>{
        const id=draft.covered(existing[0]);
        dialog.close();
        draft.review(id);
      };
      if (existing.length<ranges.length) {
        skipAttached.hidden=false;
        notice.textContent=existing.length+" of "+ranges.length+" excerpts already in draft.";
        skipAttached.onclick=()=>clearPicks(false,undefined,existing.flatMap(range=>
          range.lines.map(line=>picked.get(lineKey({...range,line})))));
      }
    } else if (tooMany) {
      if (!queued && !editing && available>0) {
        size.replaceChildren();
        for (let n=available;n>0;n--) size.add(new Option(n+" now",n));
        split.hidden=size.hidden=false;
        size.onchange();
      }
      const fileCount=new Set(ranges.map(fileKey)).size;
      const excess=fileCount-available;
      if (excess>0) {
        setAside.hidden=false;
        setAside.add(new Option("Set aside a file…",""));
        for (const [key,items] of files) {
          const selected=items.find(item=>!item.excluded);
          if (selected) setAside.add(new Option(selected.name,key));
        }
      }
      notice.textContent=(ranges.length-available)+" over the limit · "+available+
        " slots available. "+(excess>0 ? "Set aside at least "+excess+(excess===1 ? " file." : " files.") :
          "Uncheck excerpts to fit this draft.");
    }
    else if (ranges.some(range=>range.endLine-range.startLine>=256))
      notice.textContent="Each excerpt can contain up to 256 lines. Reduce the selection or context.";
    preview.disabled=reading || !picked.size;
    add.disabled=reading || !count || !!notice.textContent;
    showShortcut();
    if (clearUndo) {
      batch.hidden=undo.hidden=false;
      undo.onclick=clearUndo;
    }
  }
  size.onchange=()=>{split.textContent="Preview "+size.value+" · Queue "+(ranges.length-Number(size.value));};
  split.onclick=()=>{
    if (split.hidden || reading || queued) return;
    const n=Number(size.value), later=ranges.slice(n);
    const deferred=new Set(later.flatMap(range=>range.lines.map(line=>lineKey({...range,line}))));
    // Keep exclusions as context boundaries on both sides of the split.
    const picks=new Map();
    for (const [id,item] of picked) {
      if (deferred.has(id)) {picks.set(id,item);picked.delete(id);}
      else if (item.excluded) picks.set(id,{...item});
    }
    const queue=queued={picks,chat:chatKey(),query:input.value,count:later.length,padding:context.value,warnings:new Map()};
    // Only keep the bounded context for the current queue. An unavailable
    // snapshot requires manual review if the source revision changes.
    void (async()=>{
      for (const saved of picks.values()) {
        if (queue!==queued) return;
        if (saved.excluded) continue;
        try {
          const file=await peek(saved);
          if (file?.revision===saved.revision) saved.snapshot=queueSnapshot(file,saved.line);
        } catch { /* Leave unverifiable context out of bulk refresh. */ }
      }
    })();
    syncChecks();
    updateBatch();
    void collect(false);
  };
  nextBatch.onclick=()=>{
    if (!queued || queued.chat!==chatKey() || reading) return;
    if (!picked.size) context.value=queued.padding;
    for (const [id,item] of queued.picks) if (!picked.has(id) || !item.excluded) picked.set(id,item);
    queued=undefined;
    syncChecks();
    updateBatch();
    void collect(false);
  };
  function unselect(item,keepBoundary=false) {
    // Removing a chip or unchecking a result is also an explicit exclusion.
    // Keep that boundary while its neighbours can still require context.
    if (keepBoundary) {
      item.excluded=true;
      for (const other of picked.values()) {
        if (!other.excluded || fileKey(other)!==fileKey(item)) continue;
        if (![...picked.values()].some(hit=>!hit.excluded && hit.revision===other.revision &&
            fileKey(hit)===fileKey(other) && Math.abs(hit.line-other.line)<=5)) picked.delete(lineKey(other));
      }
    } else picked.delete(lineKey(item));
    const row=groups.get(fileKey(item))?.lines.get(item.line);
    if (row) syncLine(row);
  }
  function refreshBatch() {
    const open=!contents.hidden,top=contents.scrollTop;
    const current=contents.querySelector("mark[aria-current]");
    const position=current && {index:[...contents.querySelectorAll("mark")].indexOf(current),local:contents.hasAttribute("data-local")};
    const label=contents.contains(document.activeElement) && document.activeElement.getAttribute("aria-label");
    updateBatch();
    if (open && previewRanges.length) {
      const lastPage=Math.floor((previewRanges.length-1)/16)*16;
      void collect(false,undefined,Math.min(previewPage,lastPage),top,position).then(()=>{
        if (label && document.activeElement===contents) {
          const restored=[...contents.querySelectorAll("input")].find(node=>node.getAttribute("aria-label")===label);
          restored?.focus({preventScroll:true});
        }
      });
    }
  }
  function clearSelection() {
    picked.clear();
    syncChecks();
    updateBatch();
  }
  function syncLine({match,check}) {
    const item=picked.get(lineKey(match));
    check.checked=!!item && item.revision===match.revision && !item.excluded;
    check.syncHits?.();
  }
  function syncChecks() {
    for (const {lines} of groups.values()) for (const row of lines.values()) syncLine(row);
  }
  function clearPicks(here,key,members) {
    const saved=new Map([...picked].map(([key,item])=>[key,{...item}]));
    if (members) {
      for (const item of members) unselect(item,true);
    } else if (key) {
      for (const [id,item] of saved) if (fileKey(item)===key) picked.delete(id);
    } else if (here) {
      for (const [id,item] of saved) if (selectedHere(item) && !item.excluded) {
        const {hidden}=splitPick(item);
        if (hidden) picked.set(id,hidden);
        else unselect(picked.get(id),true);
      }
    } else picked.clear();
    syncChecks();
    updateBatch();
    batch.hidden=undo.hidden=false;
    undo.title=key ? "Restore the file set aside" : here ? "Restore choices for these results" : "Restore selections across searches";
    clearUndo=undo.onclick=async()=>{
      picked.clear();
      for (const [key,item] of saved) picked.set(key,item);
      syncChecks();
      updateBatch();
      // Use the same revision and context checks as stale preview recovery.
      await verifyPicks();
    };
    undo.focus();
  }
  clear.onclick=()=>clearPicks(false);
  clearHere.onclick=()=>clearPicks(true);
  setAside.onchange=()=>{if (setAside.value) clearPicks(false,setAside.value);};
  context.onchange=()=>{
    if (queued?.chat===chatKey() && !editing) {
      queued.padding=context.value;
      queued.count=excerptPlan(queued.picks,Number(context.value),fileKey).ranges.length;
    }
    const action=undo.onclick,title=undo.title, saved=clearUndo;
    refreshBatch();
    clearUndo=saved;
    if (action) {
      batch.hidden=undo.hidden=false;
      undo.onclick=action;
      undo.title=title;
    }
  };
  retry.onclick=verifyPicks;
  async function verifyPicks() {
    // Probe one line per file revision through the read-only excerpt path.
    // Never rebind an old line number without checking the source and context.
    const version=selectionVersion, changed=[], checked=new Map();
    dialog.inert=true;
    try {
      for (const item of picked.values()) {
        const {line,path,repository,revision}=item, key=JSON.stringify([fileKey(item),revision]);
        if (!checked.has(key)) {
          const range={path,repository,revision,startLine:line,endLine:line,lines:[line],padding:0};
          try { await excerpts([range],false,editing); checked.set(key,true); }
          catch { checked.set(key,false); }
        }
        if (version!==selectionVersion || !dialog.open) return;
        if (!checked.get(key)) changed.push(item);
      }
      const recoverable=[], unresolved=[],moves=[];
      // A boundary affects both adjacent excerpts. Require every selected or
      // excluded line in an overlapping context window to match before
      // restoring the group. Independent ranges in one file can still recover.
      const clusters=[];
      for (const key of new Set(changed.map(fileKey))) {
        let cluster;
        for (const item of changed.filter(item=>fileKey(item)===key).sort((a,b)=>a.line-b.line)) {
          if (!cluster || item.line-cluster.at(-1).line>10) clusters.push(cluster=[]);
          cluster.push(item);
        }
      }
      for (const items of clusters) {
        const first=items[0],last=items.at(-1);
        if (last.line-first.line<=205) {
          try {
            const file=await peek(first,last.line);
            if (version!==selectionVersion || !dialog.open) return;
            const shift=shiftedBlock(items,file);
            if (shift===undefined || items.some(item=>{
              const at=picked.get(lineKey({...item,line:item.line+shift}));
              return at && !items.includes(at);
            })) unresolved.push(...items);
            else {
              if (shift) moves.push(first.name+" · "+first.line+"–"+last.line+" → "+(first.line+shift)+"–"+(last.line+shift));
              recoverable.push(...items.map(item=>({...item,line:item.line+shift,revision:file.revision})));
            }
          } catch { unresolved.push(...items); }
          continue;
        }
        let revision, verified=true;
        for (const item of items) {
          if (!item.anchor) { verified=false;break; }
          try {
            const file=await peek(item);
            if (version!==selectionVersion || !dialog.open) return;
            const index=item.line-(file.firstLine || 1), lines=file.text.replace(/^\uFEFF/,"").split(/\r\n?|\n/);
            const {text,before,after}=item.anchor;
            if (revision && revision!==file.revision || lines[index]!==text ||
                (lines[index-1] || "").slice(-64)!==before || (lines[index+1] || "").slice(0,64)!==after ||
                lines[index-1]===text && lines[index+1]===text) {
              verified=false;
              break;
            }
            revision=file.revision;
          } catch { verified=false;break; }
        }
        if (version!==selectionVersion || !dialog.open) return;
        if (verified) recoverable.push(...items.map(item=>({...item,revision})));
        else unresolved.push(...items);
      }
      // The scope can refer to an entirely different occurrence than the picks.
      const prior=selection;
      let boundary;
      if (prior?.anchors && changed.some(item=>item.path===prior.path && (item.repository||"")===(prior.repository||""))) {
        let shift;
        try {
          const page=await peek({...prior,line:prior.first},prior.last);
          shift=shiftedBlock(prior.anchors,page);
        } catch { /* A missing scope must never silently search the old line numbers. */ }
        if (version!==selectionVersion || !dialog.open) return;
        if (shift===undefined) {
          selection=undefined;
          selectionScope.setAttribute("aria-pressed","false");
          boundary="Selection cleared · Source moved or is ambiguous.";
        } else if (shift) {
          selection={...prior,first:prior.first+shift,last:prior.last+shift,
            anchors:prior.anchors.map(item=>({...item,line:item.line+shift}))};
          boundary="Selection moved to "+bounds();
        }
      }
      changed.forEach(item=>unselect(item));
      refresh();
      if (changed.length) {
        batch.hidden=false;
        const review=unresolved.length ? "Review and reselect changed or unavailable lines: "+
          unresolved.map(item=>item.name+":"+item.line).join(", ") : "";
        notice.textContent=[boundary,...moves,review].filter(Boolean).join(" · ");
        if (boundary && selection) {
          const clear=document.createElement("button");
          clear.type="button";
          clear.textContent="Clear search boundary";
          clear.onclick=()=>{selection=undefined;selectionScope.setAttribute("aria-pressed","false");refresh();};
          notice.append(" ",clear);
        }
        offerChanges(unresolved);
        if (recoverable.length) {
          restore.hidden=false;
          const excluded=recoverable.filter(item=>item.excluded).length;
          restore.textContent="Restore "+(recoverable.length-excluded)+" unchanged lines"+(excluded ? " · "+excluded+" excluded" : "");
          const choices=[];
          if (recoverable.length>1 || recoverable.some(item=>item.only?.length>1)) {
            for (const item of recoverable) {
              for (const hit of item.only?.length && !item.wholeLine ? item.only : [undefined]) {
                const label=document.createElement("label"), pick=document.createElement("input");
                pick.type="checkbox";
                pick.checked=true;
                label.append(pick,item.name+" · "+item.line+(hit?" · col "+hit.column:""));
                choices.push({item,hit,pick});
                pick.onchange=()=>{
                  const count=choices.filter(entry=>entry.pick.checked).length;
                  restore.disabled=!count;
                  restore.textContent="Restore "+count+" selected";
                };
                notice.append(" ",label);
              }
            }
          }
          restore.disabled=false;
          restore.onclick=()=>{
            for (const item of recoverable) {
              const selected=choices.filter(entry=>entry.item===item && entry.pick.checked);
              if (choices.length && !selected.length) continue;
              picked.set(lineKey(item),selected[0]?.hit ? {...item,only:selected.map(entry=>entry.hit)} : item);
            }
            syncChecks();
            updateBatch();
            if (review) {notice.textContent+=" "+review;offerChanges(unresolved);}
          };
        }
      }
    } finally {dialog.inert=false; if (dialog.open) input.focus();}
  }
  earlier.onclick=()=>collect(false);
  visibleAdd.onclick=async()=>{
    if (reading || editing) return;
    const all=new Map(picked), hidden=new Map();
    for (const [key,item] of picked) if (!item.excluded) {
      const parts=splitPick(item);
      if (parts.hidden) hidden.set(key,parts.hidden);
      picked.set(key,parts.visible || {...item,excluded:true});
    }
    const savedPadding=context.value;
    if (within()) context.value="0";
    const chat=chatKey();
    updateBatch();
    await collect(true);
    if (chat!==chatKey()) return;
    context.value=savedPadding;
    if (dialog.open) {
      const problem=notice.textContent;
      for (const [k,v] of all) picked.set(k,v);
      updateBatch();
      notice.textContent=problem;
    } else pendingPicks={chat,picks:hidden,query:input.value,padding:context.value};
  };
  // Read context separately from the excerpt plan. The preview has no
  // checkboxes and never contributes lines to the attachment request.
  function excerptGap(range,start,end) {
    const gap=document.createElement("details"), summary=document.createElement("summary");
    const interval=start===end ? "line "+start : "lines "+start+"–"+end;
    gap.className="excerpt-gap";
    summary.textContent="Show "+interval;
    summary.title="Preview context without attaching it";
    gap.append(summary);
    gap.ontoggle=()=>{
      summary.textContent=(gap.open ? "Hide " : "Show ")+interval;
      if (!gap.open || gap.childElementCount>1) return;
      const code=document.createElement("pre"), more=document.createElement("button");
      more.type="button";
      gap.append(code,more);
      async function load() {
        more.disabled=true;
        more.textContent="Loading context…";
        const last=Math.min(start+199,end);
        try {
          const file=await peek({...range,line:start},last);
          if (!gap.isConnected) return;
          if (file.revision!==range.revision) {
            more.textContent="File changed. Refresh excerpts to see context.";
            return;
          }
          const offset=start-(file.firstLine || 1);
          const lines=file.text.split(/(?<=\n)/).slice(offset,offset+last-start+1);
          if (offset<0 || lines.length!==last-start+1) throw Error("Incomplete preview");
          for (const text of lines) {
            const line=document.createElement("span");
            line.dataset.line=start++;
            paintedSearchLine(text,range.path)(line);
            code.append(line);
          }
          more.hidden=start>end;
          more.textContent="More context";
        } catch { more.textContent="Retry context preview"; }
        more.disabled=false;
      }
      more.onclick=load;
      void load();
    };
    return gap;
  }
  async function collect(attach,source,page,top=0,restoreMatch) {
    if (reading || (attach ? add : preview).disabled) return;
    const version=selectionVersion;
    const warning=notice.textContent;
    // Only the initial preview follows the active selection. Explicit paging
    // and edits inside the preview have their own reading position.
    const active=!attach && !source && page===undefined && selectedHit();
    const initial=active ? previewRanges.findIndex(range=>fileKey(range)===fileKey(active) &&
      range.lines.includes(active.line) && (!range.column || range.column===active.column)) : -1;
    page ??= initial<0 ? 0 : Math.floor(initial/16)*16;
    // The attach call both validates and publishes snapshots. Keep the
    // visible selection stable until the host commits or rejects the batch.
    if (attach) dialog.inert=true;
    reading=preview.disabled=add.disabled=undo.disabled=true;
    retry.hidden=true;
    notice.textContent="Checking selected files…";
    try {
      // Attachment requests stay atomic. Read-only previews can page through
      // a larger selection within the host's eight-range limit per request.
      const request=source ? [{path:source.path,repository:source.repository,revision:source.revision,
        startLine:Math.max(1,source.line-2),endLine:source.line+2,lines:[source.line]}] :
        attach ? ranges : previewRanges.slice(page,page+16);
      const selections=await excerpts(attach ? request : request.slice(0,8),attach,editing);
      if (!attach && request.length>8 && version===selectionVersion && dialog.open)
        selections.push(...await excerpts(request.slice(8),false,editing));
      if (version!==selectionVersion || !dialog.open) return;
      if (attach) {
        const count=ranges.length;
        searches.set(selections,{chat:chatKey(),picks:new Map(picked),padding:context.value,query:input.value,matchCase:matchCase.checked,wholeWord:wholeWord.checked,
          hits:new Map([...picked].filter(([,item])=>!item.excluded).map(([key,{column,length,hits,anchor,term}])=>[key,{column,length,hits,anchor,term}])),
          repository:repository.value,folder:folder.value,pattern:pattern.value,selectedPath,selectedRepository});
        if (searches.size>8) searches.delete(searches.keys().next().value);
        editing=undefined;
        clearSelection();
        dialog.close();
        attached(count);
      } else {
        previewPage=page;
        contents.replaceChildren();
        showExcerpts(true);
        if (source) by("fileTextHeading").textContent="Source · "+source.name+":"+source.line;
        if (!source && previewRanges.length>16) {
          for (const [label,step] of [["Previous excerpts",-16],["Next excerpts",16]]) {
            const button=document.createElement("button");
            button.type="button";
            button.textContent=label;
            button.disabled=page+step<0 || page+step>=previewRanges.length;
            button.onclick=()=>collect(false,undefined,page+step);
            contents.append(button);
          }
        }
        // A whole-line mode belongs to the file when all its excerpts use it.
        // Preserve local labels beside mixed exact-hit and full-line selections.
        const exactFiles=new Set(previewRanges.filter(range=>range.column).map(fileKey));
        let previousFile, fileBlock, activeMark;
        for (const [i,item] of selections.entries()) {
          const code=document.createElement("pre");
          const range=request[i], header=document.createElement("div");
          const fullLines=!source && !Number(context.value) && !exactFiles.has(fileKey(range));
          if (previousFile!==fileKey(range)) {
            const name=document.createElement("strong");
            name.textContent=item.name;
            fileBlock=document.createElement("div");
            fileBlock.className="excerpt-document";
            const fileHeader=document.createElement("div");
            fileHeader.className="excerpt-file";
            fileHeader.append(name);
            if (fullLines) {
              const mode=document.createElement("small");
              mode.textContent="Full lines";
              fileHeader.append(mode);
            }
            fileBlock.append(fileHeader);
            contents.append(fileBlock);
            previousFile=fileKey(range);
          } else if (item.startLine>selections[i-1].endLine+1) {
            fileBlock.append(excerptGap(range,selections[i-1].endLine+1,item.startLine-1));
          }
          header.className="excerpt-header";
          const label=item.name+" · "+(item.startLine===item.endLine ? "line "+item.startLine : "lines "+item.startLine+"–"+item.endLine);
          const include=document.createElement("label"), check=document.createElement("input");
          check.type="checkbox";
          const chosen=range.lines.map(line=>picked.get(lineKey({...range,line})));
          if (range.column) {
            const choice=chosen[0];
            const title="Line "+item.startLine+" · columns "+range.column+"–"+range.endColumn;
            check.checked=!choice.excluded;
            check.setAttribute("aria-label","Include "+title);
            check.onchange=()=>{
              const remaining=choice.only.filter(hit=>hit.column!==range.column || hit.column+hit.length-1!==range.endColumn);
              if (remaining.length) choice.only=remaining;
              else choice.excluded=!check.checked;
              syncChecks();
              refreshBatch();
            };
            include.append(check,title);
            header.append(include);
            const term=choice.only.find(h=>h.column===range.column && h.column+h.length-1===range.endColumn)?.term || choice.term;
            if (!visibleRange(range)) header.append("Earlier selection · "+term);
            const section=document.createElement("section"), mark=document.createElement("mark");
            mark.textContent=item.text;
            mark.dataset.term=term;
            if (page+i===initial) activeMark=mark;
            const slice=document.createElement("span");
            slice.dataset.line=item.startLine;
            slice.append(mark);
            const peekLine=document.createElement("button");
            peekLine.type="button";
            peekLine.textContent="Peek at line "+item.startLine;
            peekLine.onclick=async()=>{
              if (slice.childNodes.length>1) {
                slice.replaceChildren(mark);
                peekLine.textContent="Peek at line "+item.startLine;
                return;
              }
              try {
                const source=await peek(choice);
                const line=source.text.split(/\r\n?|\n/)[item.startLine-(source.firstLine||1)];
                if (source.revision!==range.revision || line.slice(range.column-1,range.endColumn)!==item.text) throw Error();
                slice.replaceChildren(line.slice(0,range.column-1),mark,line.slice(range.endColumn));
                peekLine.textContent="Hide context";
              } catch { peekLine.textContent="Refresh to check context"; }
            };
            header.append(peekLine);
            code.append(slice);
            section.append(header,code);
            fileBlock.append(section);
            continue;
          }
          if (!visibleRange(range)) header.append("Earlier selection · "+(chosen[0].term || "outside the current results"));
          if (!source && !fullLines && !Number(context.value) && chosen.some(hit=>!hit.only || hit.wholeLine))
            header.append((header.hasChildNodes() ? " · " : "")+"Full line"+(chosen.length>1?"s":""));
          const terms=new Map();
          for (const hit of chosen) if (hit.term) terms.set(hit.term,(terms.get(hit.term)||0)+(hit.hits?.length || 1));
          if (terms.size && new Set([...picked.values()].map(item=>item.term)).size>1) {
            const info=document.createElement("small");
            info.className="excerpt-kept";
            info.textContent=[...terms].map(([term,n])=>"“"+term+"” · "+n+(n===1?" hit":" hits")).join(" / ");
            header.append(info);
          }
          check.checked=chosen.every(hit=>!hit.excluded);
          check.indeterminate=!check.checked && chosen.some(hit=>!hit.excluded);
          function updateHit(hit,enabled) {
            hit.excluded=!enabled;
            const row=groups.get(fileKey(hit))?.lines.get(hit.line);
            if (row && row.match.revision===hit.revision) syncLine(row);
          }
          function setIncluded(hits,enabled) {
            // A mixed range needs the previous state of each line for Undo.
            const before=hits.map(hit=>[hit,!hit.excluded]);
            for (const hit of hits) updateHit(hit,enabled);
            refreshBatch();
            undo.hidden=false;
            undo.title="Restore selection in "+label;
            undo.onclick=()=>{
              for (const [hit,included] of before) updateHit(hit,included);
              refreshBatch();
            };
          }
          check.setAttribute("aria-label","Include "+label);
          check.onchange=()=>setIncluded(chosen,check.checked);
          if (chosen.length>1) {
            include.append(check,"Include all");
            header.prepend(include);
          }
          if (!source && chosen.some(hit=>hit.excluded)) {
            const kept=ranges.filter(part=>fileKey(part)===fileKey(range) && part.revision===range.revision &&
              part.startLine<=item.endLine && part.endLine>=item.startLine);
            const summary=document.createElement("small");
            summary.className="excerpt-kept";
            summary.textContent=kept.length ? "Attaching lines "+kept.map(part=>{
              const last=Math.min(item.endLine,part.endLine);
              return part.startLine===last ? String(last) : part.startLine+"–"+last;
            }).join(", ")+" · "+ranges.length+" of "+remaining()+" slots" : "Excluded";
            header.append(summary);
          }
          // Keep the original line endings and keep gutter numbers out of copied text.
          let n=item.startLine;
          for (const text of item.text.split(/(?<=\n)/)) {
            const line=document.createElement("span");
            const hit=chosen.find(hit=>hit.line===n);
            line.dataset.line=n++;
            if (hit) {
              const toggle=chosen.length===1 ? check : document.createElement("input");
              if (chosen.length>1) {
                toggle.type="checkbox";
                toggle.checked=!hit.excluded;
                toggle.setAttribute("aria-label","Include "+item.name+" line "+hit.line);
                toggle.onchange=()=>setIncluded([hit],toggle.checked);
              }
              line.append(toggle);
            }
            const paint=paintedSearchLine(text,range.path);
            let cursor=0;
            for (const {column,length} of hit?.hits || (hit?.column ? [hit] : [])) {
              const start=column-1, mark=document.createElement("mark");
              mark.dataset.term=hit.term || "";
              if (page+i===initial && hit.line===active.line && (!activeMark || column===active.column)) activeMark=mark;
              mark.textContent=text.slice(start,start+length);
              paint(line,cursor,start);
              line.append(mark);
              cursor=start+length;
            }
            paint(line,cursor);
            code.append(line);
          }
          const section=document.createElement("section");
          section.append(header,code);
          fileBlock.append(section);
        }
        notice.textContent=warning;
        contents.focus();
        contents.scrollTop=top;
        const all=[...contents.querySelectorAll("mark")], local=all.filter(node=>node.dataset.term===input.value);
        let marks=restoreMatch?.local && local.length ? local : all;
        contents.toggleAttribute("data-local",marks===local);
        if (all.length) {
          const nav=document.createElement("div"), position=document.createElement("span");
          nav.className="excerpt-find";
          const currentLine=document.createElement("span");
          currentLine.className="excerpt-current-line";
          const onePerExcerpt=selections.length===all.length && new Set(all.map(mark=>mark.closest("section"))).size===all.length;
          let current=Math.max(0,marks.indexOf(activeMark || all[restoreMatch?.index]));
          function reveal(step,scroll=true) {
            marks[current].removeAttribute("aria-current");
            current=(current+step+marks.length)%marks.length;
            const mark=marks[current];
            mark.setAttribute("aria-current","true");
            const header=mark.closest(".excerpt-document").firstElementChild;
            if (currentLine.parentNode!==header) header.append(currentLine);
            currentLine.textContent="Line "+mark.closest("[data-line]").dataset.line;
            if (all.length>1 && nav.parentNode!==header) {
              // Keep keyboard focus when crossing a file boundary.
              if (nav.isConnected) header.moveBefore(nav,null);
              else header.append(nav);
            }
            const noun=onePerExcerpt && marks===all ? "Excerpt" : "Match";
            position.textContent=noun+" "+(current+1)+" of "+marks.length+(previewRanges.length>16 ? " on page" : "");
            position.setAttribute("aria-label",position.textContent+" · "+currentLine.textContent);
            if (scroll) mark.scrollIntoView({block:"center",inline:"nearest"});
          }
          if (all.length>1) {
            position.setAttribute("role","status");
            if (local.length && local.length<all.length) {
              const toggle=document.createElement("button");
              toggle.type="button";
              toggle.textContent=marks===local ? "Find all terms" : "Find “"+input.value+"” only";
              toggle.onclick=()=>{
                marks[current].removeAttribute("aria-current");
                marks=marks===all ? local : all;
                contents.toggleAttribute("data-local",marks===local);
                toggle.textContent=marks===local ? "Find all terms" : "Find “"+input.value+"” only";
                current=0;
                reveal(0);
              };
              nav.append(toggle);
            }
            nav.append(position);
            for (const [label,step] of [["Previous match",-1],["Next match",1]]) {
              const button=document.createElement("button");
              button.type="button";
              button.textContent=step<0 ? "‹" : "›";
              button.title=label+(step<0 ? " (Shift+F3)" : " (F3)");
              button.setAttribute("aria-label",label);
              button.dataset.step=step;
              button.onclick=()=>reveal(step);
              nav.append(button);
            }
            nav.setAttribute("role","group");
            nav.setAttribute("aria-label","Matches on this page");
          }
          reveal(0,!restoreMatch && !top);
        }
      }
    } catch (error) {
      if (version!==selectionVersion || !dialog.open) return;
      showExcerpts(false);
      notice.textContent=message(error);
      retry.hidden=false;
    } finally {
      dialog.inert=false;
      reading=undo.disabled=false;
      if (version!==selectionVersion) updateBatch();
      else {
        preview.disabled=false;
        add.disabled=!retry.hidden || blocked();
        if (!retry.hidden) retry.focus();
        showShortcut();
      }
    }
  }
  preview.onclick=()=>contents.hidden ? collect(false) : showExcerpts(false);
  add.onclick=()=>allOutside() ? confirmEarlier() : collect(true);
  // Only keep the current workspace result set while looking inside a file.
  // Replay the loaded pages on Back, without running a different disk search.
  let pages = [], workspaceResults;
  function parkWorkspace() {
    if (selectedPath || !pages.length) return;
    workspaceResults = {pages,selected,query:input.value,matchCase:matchCase.checked,wholeWord:wholeWord.checked,
      filters:!scope.hidden,scroll:dialog.open ? results.scrollTop : scrollTop,skippedFile:files.value,
      collapsed:[...groups].filter(([,item])=>!item.group.open).map(([key])=>key)};
  }
  function restoreWorkspace() {
    const saved=workspaceResults;
    workspaceResults=selectedPath=selectedRepository=undefined;
    invalidate();
    input.value=saved.query;
    matchCase.checked=saved.matchCase;
    wholeWord.checked=saved.wholeWord;
    setFiltersOpen(saved.filters);
    for (const found of saved.pages) render(found,saved.query);
    updateBatch();
    for (const key of saved.collapsed) groups.get(key).group.open=false;
    if (saved.skippedFile) files.value=saved.skippedFile;
    selected=saved.selected;
    scrollTop=saved.scroll;
    if (matches[selected]) {
      markCurrent();
      navigation.hidden=false;
      updatePosition();
      if (dialog.open) focusResult();
    } else if (dialog.open) {
      results.scrollTop=scrollTop;
      input.focus();
    }
  }

  function setFiltersOpen(open) {
    scope.hidden = !open;
    filters.setAttribute("aria-expanded",String(open));
  }
  filters.onclick = () => setFiltersOpen(scope.hidden);
  clearPaths.onclick = () => {
    folder.value = pattern.value = "";
    updateChips();
    refresh();
    input.focus();
  };

  function updateChips() {
    chips.replaceChildren();
    const raw=pattern.value.trim();
    let parts=[raw];
    if (raw.includes("!")) {
      try { parts=filenamePatterns(raw).split(",").map(token=>token.trim()); }
      catch { /* Keep invalid input editable as a single filter. */ }
    }
    const conflicts=cancelledPatterns(parts);
    const paths=[[folder,"Folder",folder.value.trim()],...parts.map(value=>[pattern,
      value.startsWith("!") ? "Exclude" : "Filename pattern",value])];
    for (const [index,[field,label,value]] of paths.entries()) {
      if (!value) continue;
      const chip = document.createElement("button"), caption = document.createElement("span");
      chip.type = "button";
      if (field===pattern && conflicts.has(value.replace(/^!/,""))) chip.classList.add("cancelled");
      chip.title = "Remove " + label.toLowerCase() + " filter: " + value;
      chip.setAttribute("aria-label",chip.title);
      caption.textContent = label + ": " + value;
      chip.append(caption);
      chip.onclick = () => {
        field.value = field===folder ? "" : parts.filter((_,i)=>i!==index-1).join(", ");
        updateChips();
        refresh();
        input.focus();
      };
      chips.append(chip);
    }
    const count=chips.childElementCount;
    filters.textContent=count ? "Filters ("+count+")" : "Filters";
    filters.setAttribute("aria-description",count+" active path "+(count===1 ? "filter" : "filters"));
  }

  function invalidate() {
    selectionAnchor=undefined;
    fileScan=undefined;
    fileNav.hidden=true;
    if (nextFile.parentElement!==fileNav) fileNav.moveBefore(nextFile,null);
    fileIndex.replaceChildren();
    generation++;
    clearTimeout(timer);
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
    results.replaceChildren();
    showShortcut();
    groups.clear();
    updateBatch(true);
    skippedFiles.clear();
    unavailable.clear();
    lineCount = skippedCount = 0;
    continuation = undefined;
    more.hidden = true;
    more.disabled = false;
    showTarget();
    matches = [];
    pages = [];
    selected = -1;
    navigation.hidden = true;
    status.textContent = "";
    conflict.hidden=retryCase.hidden=clearPaths.hidden = true;
    delete dialog.dataset.empty;
    skipped.hidden = true;
    back.hidden = !selectedPath;
    selectionScope.hidden=!selectedPath || selection?.path!==selectedPath || selection.repository!==selectedRepository;
    if (!selectionScope.hidden) selectionScope.textContent=within()?"Whole file":"Selection · "+bounds();
    filters.hidden = by("fileTextWorkspaceScope").hidden = Boolean(selectedPath);
    acceptFirst = false;
  }
  const visibleChecks=()=>[...results.querySelectorAll("details[open] .file-text-match > input[type=checkbox]")];
  function render(found, query) {
    if (!selectedPath) pages.push(found);
    for (const match of found.matches) {
      if (within() && (match.line<selection.first || match.line>selection.last ||
          match.line===selection.first && match.column<selection.start ||
          match.line===selection.last && match.column+query.length>selection.end)) continue;
      const key = fileKey(match);
      if (!groups.has(key)) {
        const group = document.createElement("details"), heading = document.createElement("summary");
        const name = document.createElement("strong"), directory = document.createElement("span");
        const badge = document.createElement("small");
        const parts = match.path.split("/");
        name.textContent = parts.pop();
        directory.textContent = [match.repositoryLabel,parts.join("/")].filter(Boolean).join(" · ");
        const fullPath = [match.repositoryLabel,match.path].filter(Boolean).join(" · ");
        heading.title = fullPath;
        group.open = true;
        group.className = "file-text-group";
        group.ontoggle=()=>{
          if (!targetMark?.closest("details[open]")) showTarget(results.querySelector("details[open] mark"));
        };
        heading.append(name,directory,badge);
        group.append(heading);
        results.append(group);
        groups.set(key,{group,fullPath,badge,occurrences:0,lines:new Map()});
      }
      const file = groups.get(key);
      const {group,fullPath,lines} = file;
      file.occurrences++;
      if (!lines.has(match.line)) {
        const row = document.createElement("button"), number = document.createElement("small");
        const snippet = document.createElement("code");
        row.type = "button";
        row.dataset.path = match.path;
        row.dataset.line = match.line;
        number.textContent = match.line;
        const first = matches.length;
        if (file.occurrences===1) {
          const path=document.createElement("span");
          path.className="file-text-path";
          path.textContent=path.title=fullPath;
          row.append(path);
        }
        row.append(number,snippet);
        row.onclick = event => {
          const occurrence = event.target.closest("mark")?.dataset.occurrence;
          const cursor=row.contains(targetMark) ? targetMark.dataset.occurrence : first;
          choose(Number(occurrence ?? cursor));
        };
        const wrap=document.createElement("div"),check=document.createElement("input");
        wrap.className="file-text-match";
        check.type="checkbox";
        check.setAttribute("aria-label","Select "+fullPath+", line "+match.line);
        check.title="Shift+click or Shift+arrow to select a range. Space toggles a line. Ctrl+Enter adds excerpts.";
        const key=lineKey(match);
        wrap.toggleAttribute("data-queued",!!inQueue(key));
        if (draft.covered({...match,startLine:match.line,endLine:match.line})) {
          wrap.dataset.covered="";
          check.setAttribute("aria-description","This line is in the draft");
        }
        const saved=picked.get(key);
        check.checked=!!saved && !saved.excluded && saved.revision===match.revision;
        // A page can end in the middle of a line. Share its growing list
        // of highlights with the selection, including on workspace replay.
        const hits=[];
        if (saved?.origin===match) saved.hits=hits;
        check.selectLine=(enabled,chosen)=>{
          const prior=picked.get(key);
          const retained=prior && !prior.excluded && splitPick(prior).hidden;
          const keep=retained?.revision===match.revision && retained.only && !retained.wholeLine ? retained.only : [];
          if (enabled && inQueue(key)) { check.checked=false;return; }
          check.checked=enabled;
          if (enabled) {
            const {path,repository,revision,line}=match;
            if (within() || keep.length || chosen?.length) context.value="0";
            const only=keep.length || chosen?.length ? [...keep,...(chosen||hits)].sort((a,b)=>a.column-b.column) : within()?hits:undefined;
            picked.set(key,{path,repository,revision,line,name:fullPath,hits,term:query,matchCase:matchCase.checked,
              wholeWord:wholeWord.checked,anchor:match.anchor,origin:match,only});
          } else if (keep.length) picked.set(key,retained);
          else if (picked.has(key)) unselect(picked.get(key),true);
          check.syncHits?.();
        };
        check.onclick=event=>{
          if (check.checked && inQueue(key)) {
            check.checked=false;
            showQueue(key);
            return;
          }
          const removed=!check.checked && {...picked.get(key)};
          const checks=visibleChecks(),first=checks.indexOf(selectionAnchor),last=checks.indexOf(check);
          if (event.shiftKey && first>=0 && last>=0) {
            for (const target of checks.slice(Math.min(first,last),Math.max(first,last)+1)) target.selectLine(check.checked);
          } else {
            check.selectLine(check.checked);
            selectionAnchor=check;
          }
          updateBatch();
          if (!event.shiftKey && removed?.only?.length>1) {
            batch.hidden=undo.hidden=false;
            undo.title="Restore exact choices on line "+match.line;
            clearUndo=undo.onclick=async()=>{
              picked.set(key,removed);
              syncChecks();
              updateBatch();
              await verifyPicks();
            };
          }
        };
        wrap.append(check,row);
        group.append(wrap);
        lines.set(match.line,{row,snippet,check,match,hits});
        lineCount++;
      }
      const line = lines.get(match.line), {row,snippet} = line;
      line.hits.push({column:match.column,length:query.length,term:query});
      const start = match.column-1, left = start-match.snippetOffset;
      let cursor = line.end ?? left;
      if (line.trailing) {
        const end = Math.max(cursor,Math.min(left,line.left+line.text.length));
        line.trailing.replaceChildren();
        paintedSearchLine(line.text,match.path)(line.trailing,cursor-line.left,end-line.left);
        if (end < left) snippet.append("…");
        cursor = Math.max(cursor,left);
      } else if (left) snippet.append("…");
      const mark = document.createElement("mark");
      const sourceText = match.text.slice(match.snippetOffset,match.snippetOffset+query.length);
      mark.textContent = sourceText;
      mark.dataset.occurrence = matches.length;
      mark.title = "Column " + match.column;
      const trailing = document.createElement("span");
      const paint=paintedSearchLine(match.text,match.path);
      const prefix=document.createElement("span");
      prefix.className="search-prefix";
      paint(prefix,cursor-left,match.snippetOffset);
      paint(trailing,match.snippetOffset+query.length);
      if (within()) {
        if (match.line===selection.first && cursor<selection.start-1) prefix.classList.add("outside-selection");
        if (match.line===selection.last && start+query.length>=selection.end-1) trailing.classList.add("outside-selection");
      }
      snippet.append(prefix,mark,trailing);
      matches.push({row,mark,match,query:sourceText});
      Object.assign(line,{left,text:match.text,end:start+query.length,trailing});
      row.setAttribute("aria-label",fullPath + ", line " + match.line + ", " + snippet.textContent);
    }
    for (const file of groups.values()) {
      const {group,badge,occurrences,lines}=file;
      for (const {row,check,hits,match} of lines.values()) {
        const key=lineKey(match), options=document.createElement("div");
        row.parentNode.querySelector(".file-match-options")?.remove();
        options.className="file-match-options";
        row.after(options);
        const marks=row.querySelectorAll("mark[data-occurrence]");
        const boxes=hits.length===1 ? [] : hits.map(({column,length},i)=>{
          const label=document.createElement("label"), box=document.createElement("input");
          box.type="checkbox";
          label.append(box,"Hit "+(i+1)+" · cols "+column+"–"+(column+length-1));
          options.append(label);
          box.onfocus=()=>marks[i]?.setAttribute("data-hit-focus","");
          box.onblur=()=>marks[i]?.removeAttribute("data-hit-focus");
          box.onchange=()=>{
            const only=hits.filter((_,index)=>boxes[index].checked);
            check.selectLine(!!only.length,only);
            check.syncHits();
            updateBatch();
          };
          return box;
        });
        check.syncHits=()=>{
          const item=picked.get(key);
          const active=item && !item.excluded && item.revision===match.revision;
          const selected=hits.map(h=>!!active && (!item.only || item.wholeLine || item.only.some(hit=>hit.column===h.column && hit.length===h.length)));
          boxes.forEach((box,i)=>box.checked=selected[i]);
          marks.forEach((mark,i)=>mark.toggleAttribute("data-hit-picked",!!selected[i]));
          check.indeterminate=selected.some(Boolean) && !selected.every(Boolean);
          // Clicking a mixed line clears its selected spans and offers Undo.
          check.checked=selected.some(Boolean);
          const hidden=active && splitPick(item).hidden?.only;
          options.querySelector("small")?.remove();
          if (hidden?.length) {
            const caption=document.createElement("small");
            caption.textContent="Earlier · "+hidden.map(h=>(h.term||item.term)+" at "+h.column+"–"+(h.column+h.length-1)).join(", ");
            options.append(caption);
          }
          options.hidden=!options.childElementCount;
        };
        check.syncHits();
      }
      // A later search page can turn a single row back into a file group.
      group.toggleAttribute("data-single",occurrences===1 && !selectedPath);
      badge.hidden = occurrences===1;
      file.caption = groups.size===1 && occurrences>1 && occurrences===lines.size ?
        occurrences+" matches"+(found.continuation ? " loaded" : "") :
        occurrences + (occurrences === 1 ? " hit" : " hits") +
        (occurrences===lines.size ? "" : " · " + lines.size + (lines.size === 1 ? " line" : " lines"));
    }
    if (!targetMark) showTarget(matches[0]?.mark);
    const count = matches.length, fileCount = groups.size;
    const digits=matches.reduce((width,{match})=>Math.max(width,String(match.line).length),2);
    dialog.style.setProperty("--search-digits",digits);
    showFileCounts();
    continuation = found.continuation;
    showPosition();
    updateFileIndex();
    more.hidden = !continuation;
    more.textContent = "Load more";
    more.setAttribute("aria-label","Load more matches");
    showShortcut();
    const summarized = fileCount===1 && count>1 && count===lineCount;
    status.textContent = summarized ? "" : count ? lineCount + " matching line" + (lineCount === 1 ? "" : "s") +
      " in " + fileCount + " file" + (fileCount === 1 ? "." : "s.") : "No matching lines.";
    if (continuation && !summarized) status.textContent += count===lineCount ? " More available." : " Showing the first " + count + " occurrences.";
    else if (count > lineCount) status.textContent += " " + count + " occurrences.";
    if (found.limitReason === "entry") status.textContent += " Workspace scan stopped at the 20,000-entry limit.";
    else if (found.limitReason === "bytes") status.textContent += " Workspace scan stopped at the 32 MiB read limit.";
    else if (found.truncated && !continuation && !found.byteLimited) status.textContent += " Search limit reached.";
    if (selectedPath) {
      status.textContent += within() ? " Selection · "+bounds() :
        " Searched " + selectedPath + (found.throughLine ? " through line " + found.throughLine : " through 0 complete lines") + ".";
      if (found.byteLimited) status.textContent += " Search is limited to the first 8 MiB.";
    } else if (found.skippedCount || skippedCount || found.truncated) {
      skippedCount += found.skippedCount || 0;
      if (skippedCount)
        status.textContent += " Skipped " + skippedCount + (skippedCount === 1 ? " file" : " files") + " over 512 KiB.";
      for (const item of found.skippedFiles || (found.skippedPaths || []).map(path=>({path})))
        skippedFiles.set(JSON.stringify([item.repository,item.path]),item);
      const paths = [...skippedFiles.values()];
      const current = !folder.value.trim() && !pattern.value.trim() && currentFile();
      const inScope = current?.largeFile && (repository.value==="*" || (current.repository || "")===repository.value);
      if (inScope && !paths.some(item => item.path===current.path && (item.repository || "")===(current.repository || ""))) paths.push(current);
      files.replaceChildren(...paths.map(item => {
        const option = new Option(item.repositoryLabel ? item.repositoryLabel + " · " + item.path : item.path,
          item.repository ? JSON.stringify([item.repository,item.path]) : item.path);
        Object.assign(option.dataset,{path:item.path,repository:item.repository || ""});
        option.selected = !!inScope && item.path===current.path && option.dataset.repository===(current.repository || "");
        return option;
      }));
      skipped.hidden = !paths.length;
      if (!folder.value.trim() && !pattern.value.trim() && skippedCount > skippedFiles.size)
        status.textContent += " Open another large file in Files to select it here.";
    }
    for (const label of found.unavailable || []) unavailable.add(label);
    if (unavailable.size) status.textContent += " Unavailable: "+[...unavailable].join(", ")+".";
    dialog.toggleAttribute("data-empty",count===0 && !continuation);
    const nearby=within() && !count ? found.matches.filter(m=>m.text.slice(m.snippetOffset,m.snippetOffset+query.length)===query) : [];
    const distance=m=>Math.max(0,selection.first-m.line,m.line-selection.last);
    const outside=nearby.slice().sort((a,b)=>distance(a)-distance(b) ||
      Math.abs(a.column-selection.start)-Math.abs(b.column-selection.start))[0];
    retryCase.hidden=!!outside || !!count || !!continuation || !matchCase.checked;
    if (outside) {
      const widen=document.createElement("button");
      widen.type="button";
      widen.textContent="Show outside match at "+outside.line+":"+outside.column;
      const showOutside=hit=>{
        selectionScope.setAttribute("aria-pressed","false");
        refresh(hit);
        input.focus();
      };
      widen.onclick=()=>showOutside(outside);
      status.append(" ",widen);
      if (nearby[0]!==outside) {
        const first=nearby[0], alternative=document.createElement("button");
        alternative.type="button";
        alternative.textContent="First file hit · "+first.line+":"+first.column;
        alternative.onclick=()=>showOutside(first);
        status.append(" ",alternative);
      }
      const left=outside.column, right=left+query.length;
      const before=outside.line===selection.first && left<selection.start && right>selection.start;
      const after=outside.line===selection.last && right>selection.end && left<selection.end;
      if (before || after) {
        const next={...selection,start:before?left:selection.start,end:after?right:selection.end};
        const extend=document.createElement("button");
        extend.type="button";
        extend.textContent="Extend to "+next.first+":"+next.start+"–"+next.last+":"+(next.end-1);
        extend.onclick=()=>{selection=next;refresh();input.focus();};
        status.append(" Match extends "+(before && after?"past both edges":before?"before the start":"past the end")+". ",extend);
      }
    }
    retryCase.onclick=()=>{
      matchCase.checked=false;
      refresh();
      input.focus();
    };
    clearPaths.hidden = count>0 || Boolean(continuation || selectedPath) || !(folder.value.trim() || pattern.value.trim());
    if (found.excludedPaths?.length) status.textContent+=" · Excluded "+found.excludedPaths.join(", ");
    scopeSummary();
    if (acceptFirst) { acceptFirst = false; results.querySelector("details[open] button")?.click(); }
  }
  function fetchPage(query,next) {
    const scope = selectedPath ? {} : {folder:folder.value.trim() || undefined,fileGlob:filenamePatterns(pattern.value.trim()) || undefined};
    return search(query,selectedPath,{...scope,matchCase:matchCase.checked,wholeWord:wholeWord.checked,continuation:next},
      selectedPath ? selectedRepository : repository.value);
  }
  function refresh(destination) {
    invalidate();
    const pasted=/^([^*?,{}]+)[/\\]([^/\\]*[*?][^/\\]*)$/.exec(folder.value.trim());
    const parts=pasted || /^(?!\!)([^*?,{}]+)[/\\]([^/\\]+)$/.exec(pattern.value.trim());
    splitPattern.hidden=!!selectedPath || !parts;
    if (parts) {
      const proposed=parts[1].replaceAll("\\","/");
      splitPattern.textContent=pasted ? "Use folder "+proposed+" · "+(pattern.value?"Replace "+pattern.value+" with ":"Use ")+parts[2] :
        folder.value && folder.value!==proposed ?
        "Replace folder with "+proposed+" and use "+parts[2]+"?" : "Use folder "+proposed+" and pattern "+parts[2];
      splitPattern.onclick=()=>{
        folder.value=proposed;
        pattern.value=parts[2];
        updateChips();
        refresh();
        input.focus();
      };
    }
    conflict.hidden=retryCase.hidden=true;
    if (!selectedPath && pattern.value.includes("!")) {
      let patterns=[];
      try { patterns=filenamePatterns(pattern.value).split(",").map(value=>value.trim()); }
      catch { /* The search displays malformed patterns. */ }
      const conflicts=cancelledPatterns(patterns);
      if (conflicts.size) {
        const remove="!"+[...conflicts][0];
        status.textContent="This exclusion cancels an included pattern.";
        conflict.hidden=false;
        const partial=patterns.some(p=>p && !p.startsWith("!") && !conflicts.has(p));
        conflict.textContent=(partial ? "Cancelled "+remove.slice(1)+" · " : "")+"Remove "+remove;
        conflict.onclick=()=>{
          pattern.value=patterns.filter(value=>value!==remove).join(", ");
          updateChips();
          refresh();
          input.focus();
        };
        if (!partial) return;
      }
    }
    const query = input.value, ticket = generation;
    if (!query.trim()) return;
    status.textContent = "Searching…";
    timer = setTimeout(async () => {
      pending = ticket;
      try {
        const found = await fetchPage(query);
        if (dialog.open && ticket === generation) {
          render(found,query);
          if (destination?.line) {
            const item=matches.find(({match})=>match.path===destination.path &&
              match.line===destination.line && match.column===destination.column);
            if (item) { showTarget(item.mark); revealTarget(); }
          }
        }
      } catch (error) {
        if (dialog.open && ticket === generation)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },160);
  }
  input.oninput = refresh;
  folder.oninput = pattern.oninput = () => { updateChips(); refresh(); };
  repository.onchange = refresh;
  matchCase.onchange = wholeWord.onchange = refresh;
  function markCurrent() {
    const item=matches[selected];
    showTarget(item.mark);
    item.row.setAttribute("aria-current","true");
    item.mark.setAttribute("aria-current","true");
  }
  function choose(index) {
    const item = matches[index];
    if (!item) return;
    matches[selected]?.row.removeAttribute("aria-current");
    matches[selected]?.mark.removeAttribute("aria-current");
    selected = index;
    markCurrent();
    if (dialog.open) {
      scrollTop = results.scrollTop;
      dialog.close();
    }
    openMatch(item.match,item.query);
    navigation.hidden = false;
    updatePosition();
  }
  function updatePosition() {
    by("matchPosition").textContent = (selected+1) + " of " + matches.length + (continuation ? "+" : "");
    by("previousMatch").disabled = by("nextMatch").disabled = matches.length < 2 && !continuation;
  }
  async function loadMore(advance,scan) {
    if (pending !== undefined) return;
    if (!continuation) { refresh(); input.focus(); return; }
    const ticket = generation, query = input.value, before = matches.length, previous = selected;
    pending = ticket;
    more.disabled = true;
    try {
      const found = await fetchPage(query,continuation);
      if (ticket !== generation) return;
      render(found,query);
      if (selected >= 0) updatePosition();
      if (advance && !navigation.hidden && !dialog.open && previous === selected && matches[before]) choose(before);
      else if (!scan && dialog.open && matches[before]) {
        // Loading another page is not a request to change the active match.
        const row=targetMark?.closest("button") || matches[before].row;
        resultFocus(row).focus({preventScroll:true});
      }
    } catch (error) {
      if (ticket !== generation) return;
      continuation = undefined;
      if (!dialog.open && !navigation.hidden) dialog.showModal();
      status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      more.textContent = "Search again";
      more.removeAttribute("aria-label");
      more.hidden = false;
    } finally {
      if (pending === ticket) { pending = undefined; more.disabled = false; }
    }
  }
  more.onclick = () => loadMore(false);
  function updateFileIndex() {
    const index=Math.max(0,fileIndex.selectedIndex);
    // Keep the cancellable scan available without repeating the only filename.
    const host=groups.size===1 && continuation && !selectedPath ? more.parentElement : fileNav;
    if (nextFile.parentElement!==host) host.moveBefore(nextFile,null);
    fileNav.hidden=groups.size<2;
    fileIndex.replaceChildren(...[...groups.values()].map(({fullPath,occurrences})=>
      new Option(fullPath+" · "+occurrences+(occurrences===1 ? " hit" : " hits")+(continuation ? " loaded" : ""))));
    fileIndex.selectedIndex=index;
    fileButtons();
  }
  let fileScan;
  function fileButtons() {
    fileIndex.disabled=!!fileScan;
    if (fileScan) {
      prevFile.disabled=true;
      nextFile.disabled=false;
      nextFile.textContent="Cancel";
      nextFile.setAttribute("aria-label","Cancel loading more files");
      return;
    }
    const destination=fileIndex.selectedIndex>=0 && [...groups.values()][fileIndex.selectedIndex+1]?.fullPath;
    nextFile.title=destination ? "Next file · "+destination : "Search remaining results for the next file";
    nextFile.setAttribute("aria-label","Next matching file");
    prevFile.disabled=fileIndex.selectedIndex<=0;
    nextFile.disabled=fileIndex.selectedIndex+1>=groups.size && !continuation;
    nextFile.textContent=nextFile.parentElement!==fileNav ? "Skip to next file" :
      fileIndex.selectedIndex+1>=groups.size && continuation ? "Load more files" : "↓ Next file";
  }
  async function jumpFile(index) {
    if (fileScan) { fileScan.cancel=true; return; }
    if (index===groups.size && continuation && pending===undefined) {
      const scan=fileScan={};
      fileButtons();
      while (index===groups.size && continuation && fileScan===scan && dialog.open && !scan.cancel) {
        status.textContent="Looking for the next file · "+lineCount+" matching lines loaded…";
        await loadMore(false,scan);
      }
      if (fileScan!==scan) return;
      fileScan=undefined;
      fileButtons();
      if (scan.cancel) return;
    }
    const entry=[...groups.values()][index];
    if (!entry || !dialog.open) return;
    entry.group.open=true;
    fileIndex.selectedIndex=index;
    fileButtons();
    entry.group.scrollIntoView({block:"start"});
    entry.group.querySelector("button")?.focus({preventScroll:true});
  }
  fileIndex.onchange=()=>jumpFile(fileIndex.selectedIndex);
  // Keyboard navigation and Back to matches can focus a different file
  // without going through the file selector.
  results.addEventListener("focusin",event=>{
    const group=event.target.closest(".file-text-group");
    if (!group) return;
    const wrapper=event.target.closest(".file-text-match");
    if (wrapper && !wrapper.contains(targetMark)) showTarget(wrapper.querySelector("mark"));
    const index=[...results.children].indexOf(group);
    if (index<0 || index===fileIndex.selectedIndex) return;
    fileIndex.selectedIndex=index;
    fileButtons();
  });
  prevFile.onclick=()=>jumpFile(fileIndex.selectedIndex-1);
  nextFile.onclick=()=>jumpFile(fileIndex.selectedIndex+1);
  function step(offset) {
    if (offset > 0 && selected === matches.length-1 && continuation) void loadMore(true);
    else if (matches.length > 1) choose((selected + matches.length + offset) % matches.length);
  }
  by("previousMatch").onclick = () => step(-1);
  by("nextMatch").onclick = () => step(1);
  function resultFocus(row) {
    return row.closest("details:not([open])")?.querySelector("summary") || row;
  }
  by("backToMatches").onclick = () => {
    if (!matches[selected]) return;
    dialog.showModal();
    focusResult();
  };
  function focusResult() {
    results.scrollTop = scrollTop;
    const row = resultFocus(matches[selected].row);
    row.focus({preventScroll:true});
    row.scrollIntoView({block:"nearest"});
    revealTarget();
  }
  document.addEventListener("keydown",event => {
    if (event.key !== "F3" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        navigation.hidden || !navigation.getClientRects().length || document.querySelector("dialog[open], :popover-open")) return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  });
  by("fileTextSearchFile").onclick = () => {
    const data = files.selectedOptions[0]?.dataset;
    if (data) { parkWorkspace(); selectedPath = data.path; selectedRepository = data.repository; setFiltersOpen(false); refresh(); input.focus(); }
  };
  back.onclick = () => {
    if (workspaceResults) return restoreWorkspace();
    selectedPath = selectedRepository = undefined;
    refresh();
    input.focus();
  };
  dialog.addEventListener("cancel",event=>{ if (dialog.inert) event.preventDefault(); });
  dialog.addEventListener("keydown",event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!contents.hidden) {showExcerpts(false);preview.focus();return;}
      dialog.close();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key==="Enter" && !batch.hidden) {
      event.preventDefault();
      event.stopPropagation();
      (retry.hidden?add:retry).click();
      return;
    }
    if (event.key==="F3" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const direction=event.shiftKey ? -1 : 1;
      if (!contents.hidden) {
        contents.querySelector('[data-step="'+direction+'"]')?.click();
      } else stepHit(direction,true);
      return;
    }
    if (!contents.hidden) return;
    const rows = Array.from(results.querySelectorAll("details[open] button"));
    const index = rows.indexOf(event.target);
    if (event.shiftKey && ["ArrowUp","ArrowDown"].includes(event.key)) {
      const checks=visibleChecks(), at=checks.indexOf(index>=0 ? event.target.previousElementSibling : event.target);
      if (at>=0) {
        event.preventDefault();
        const next=checks[at+(event.key==="ArrowUp" ? -1 : 1)];
        if (next) {
          checks[at].selectLine(true);
          next.selectLine(true);
          selectionAnchor=next;
          updateBatch();
          (index>=0 ? next.nextElementSibling : next).focus();
          revealTarget();
        }
        return;
      }
    }
    const inField = [input,folder,pattern].includes(event.target);
    if (!inField && index < 0) return;
    if (event.key===" " && index>=0) rows[index].previousElementSibling.click();
    else if (event.key === "Enter" && inField) {
      if (rows.length) currentLine().click();
      else if (!matches.length) acceptFirst = true;
    } else if (event.key === "ArrowDown" && rows.length) {
      rows[Math.min(index+1,rows.length-1)].focus();
      revealTarget();
    } else if (event.key === "ArrowUp" && index >= 0) {
      (rows[index-1] || input).focus();
      if (index>0) revealTarget();
    } else return;
    event.preventDefault();
  });
  function showDialog(file) {
    if (file) parkWorkspace();
    else if (workspaceResults) {
      dialog.showModal();
      restoreWorkspace();
      return;
    }
    if (!workspaceResults) {
      clearUndo=undefined;
      editing=undefined;
      picked.clear();
      if (!file && pendingPicks?.chat===chatKey()) {
        for (const [k,v] of pendingPicks.picks) picked.set(k,v);
        input.value=pendingPicks.query;
        context.value=pendingPicks.padding;
        pendingPicks=undefined;
      }
    }
    selectedPath = file?.path;
    selectedRepository = file?.repository;
    selection=undefined;
    selectionScope.setAttribute("aria-pressed","false");
    if (file) {
      const {selectionStart:start,selectionEnd:end,value}=by("sideFilePreview");
      if (start<end) {
        const pos=i=>({line:(file.firstLine||1)+value.slice(0,i).split("\n").length-1,column:i-value.lastIndexOf("\n",i-1)});
        const a=pos(start),b=pos(end-1);
        const lines=value.split("\n");
        const anchors=b.line-a.line>205 ? undefined : Array.from({length:b.line-a.line+1},(_,i)=>{
          const line=a.line+i, index=line-(file.firstLine||1);
          return {line,anchor:{text:lines[index],before:(lines[index-1]||"").slice(-64),after:(lines[index+1]||"").slice(0,64)}};
        });
        selection={path:file.path,repository:file.repository,first:a.line,last:b.line,start:a.column,end:b.column+1,anchors};
      }
    }
    if (file) {
      const preview = by("sideFilePreview");
      // The modal restores focus to its opener, including toolbar searches.
      preview.focus({preventScroll:true});
      const selection = preview.value.slice(preview.selectionStart,preview.selectionEnd).replace(/\r?\n$/,"");
      if (selection.trim() && selection.length <= input.maxLength && !/[\r\n]/.test(selection))
        input.value = selection;
    }
    setFiltersOpen(false);
    dialog.showModal();
    input.focus();
    input.select();
    refresh();
  }
  by("sideFindText").onclick = () => showDialog();
  by("sideSearchCurrentFile").onclick = () => showDialog(currentFile());
  function findInPreview(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing ||
        event.key.toLowerCase()!=="f" || !currentFile()) return;
    event.preventDefault();
    showDialog(currentFile());
  }
  by("sidePreviewPane").addEventListener("keydown",findInPreview);
  by("sidePreviewHeader").addEventListener("keydown",findInPreview);
  by("sideFileTabs").addEventListener("keydown",findInPreview);
  dialog.addEventListener("close",() => {
    if (dialog.open || selected >= 0) return;
    if (workspaceResults) restoreWorkspace();
    else {
      editing=undefined;
      picked.clear();
      invalidate();
    }
  });
  function changeWorkspace(available) {
    if (decisions?.chat!==chatKey() || !available) decisions=undefined;
    if (pendingPicks?.chat!==chatKey() || !available) pendingPicks=undefined;
    if (queued?.chat!==chatKey() || !available) queued=undefined;
    clearUndo=undefined;
    if (dialog.open) dialog.close();
    editing=undefined;
    picked.clear();
    workspaceResults = undefined;
    selectedPath = undefined;
    folder.value = pattern.value = "";
    updateChips();
    setFiltersOpen(false);
    invalidate();
    input.value = "";
    by("sideFindText").disabled = !available;
  }
  function relocate({from,to,directory}) {
    const moved=path=>path===from || (directory && path?.startsWith(from+"/"));
    const affected=match=>!match.repository && moved(match.path);
    if (workspaceResults?.pages.some(page=>page.matches.some(affected))) workspaceResults=undefined;
    if (!selectedRepository && moved(selectedPath)) selectedPath=to+selectedPath.slice(from.length);
    else if (!matches.some(item=>affected(item.match))) return;
    // A continuation belongs to the old file list. Never open a stale path.
    if (dialog.open) refresh();
    else invalidate();
  }
  return {changeWorkspace,relocate,attachmentBatches,searchCurrent:()=>showDialog(currentFile()),leavePreview() { navigation.hidden = true; }};
}

if (typeof module!=="undefined") module.exports={partitionSearchPick,repairedPicks,revisionMatches,filenamePatterns,shiftedBlock,excerptLineRanges,excerptPlan,cancelledPatterns};
