function literalFindPattern(text) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu");
}

function promptCaseText(original,value) {
  if (!original || !value) return value;
  const lower=original.toLowerCase(), upper=original.toUpperCase();
  if (upper===lower) return value;
  if (original===upper) return value.toUpperCase();
  if (original===lower) return value.toLowerCase();
  if (original===original[0].toUpperCase()+lower.slice(1)) return value[0].toUpperCase()+value.slice(1).toLowerCase();
  return value;
}

// Offsets and replacement lengths are UTF-16 indices, as in the textarea.
// Case conversion can change the length of one edit but leave its neighbors intact.
function rebaseSkippedMatches(starts,targets,length) {
  let index=0,shift=0;
  const result=[];
  for (const at of [...starts].sort((a,b)=>a-b)) {
    while (index<targets.length && targets[index].start+length<=at) shift+=targets[index++].edit.length-length;
    if (index===targets.length || targets[index].start>=at+length) result.push(at+shift);
  }
  return result;
}
// Keep offsets in the original textarea so exclusions survive toggling Skip code.
function outsidePromptCode(text,hits,length) {
  const regions=[];
  let fence,base=0;
  for (const line of text.split("\n")) {
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        regions.at(-1)[1]=base+line.length;
        fence=undefined;
      }
    } else if (/^(?: {4}| {0,3}\t)/.test(line)) {
      regions.push([base,base+line.length]);
    } else if (marker) {
      fence=marker[1];
      regions.push([base,text.length]);
    } else {
      let open;
      for (const token of line.matchAll(/`+/g)) {
        if (!open) open=token;
        else if (token[0]===open[0]) {
          regions.push([base+open.index,base+token.index+token[0].length]);
          open=undefined;
        }
      }
    }
    base+=line.length+1;
  }
  let index=0;
  return hits.filter(({start})=>{
    while (regions[index]?.[1]<=start) index++;
    return !regions[index] || regions[index][0]>=start+length;
  });
}
// Index display and expanded offsets separately. Pasted badges shorten only the former.
function promptProtectedRanges(text,hits,length,offsets) {
  const links=[], quotes=[], urls=[], paths=[];
  for (const match of text.matchAll(/\]\(\s*(<[^>\n]+>|[^\s)]+)/g)) {
    const start=match.index+match[0].length-match[1].length;
    links.push({start,end:start+match[1].length});
  }
  for (const match of text.matchAll(/^ {0,3}>.*$/gm)) quotes.push({start:match.index,end:match.index+match[0].length});
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>]+/gi)) {
    const value=match[0].replace(/[.,;:!?)]+$/,"");
    urls.push({start:match.index,end:match.index+value.length,value,hits:[]});
  }
  for (const [row,start] of offsets || []) if (start!==null)
    paths.push({start,end:start+row.token.length,value:row.token,hits:[]});
  paths.sort((a,b)=>a.start-b.start);
  function overlaps(ranges,field,source=false) {
    let i=0;
    for (const hit of hits) {
      const start=source ? hit.source : hit.start;
      while (i<ranges.length && ranges[i].end<=start) i++;
      const range=ranges[i];
      if (!range || range.start>=start+length) continue;
      hit[field]=range;
      range.hits?.push(hit);
    }
  }
  overlaps(links,"destination");overlaps(quotes,"quoted");overlaps(paths,"path",true);overlaps(urls,"url");
  return {paths,urls};
}
if (typeof module!=="undefined") module.exports={promptCaseText,rebaseSkippedMatches,outsidePromptCode,promptProtectedRanges};

function createPromptFind(by,pastes,links) {
  const prompt=by("prompt"), panel=by("promptFind"), input=by("promptQuery");
  const status=by("promptMatchCount"), previous=by("promptPrevious"), next=by("promptNext");
  const highlight=by("promptFindHighlight"), edit=by("promptEditMatch");
  const toggle=by("promptReplaceToggle"), row=by("promptReplaceRow"), replacement=by("promptReplacement");
  const replace=by("promptReplace"), all=by("promptReplaceAll"), undo=by("promptUndoReplace");
  const preview=by("promptPreview"), changes=by("promptChanges"), excluded=new Set();
  const word=by("promptWord"), sensitive=by("promptCase");
  const selection=by("promptSelection"), skipped=by("promptSkipped"), priorExclusions=new Set();
  const selectedOnly=by("promptSelected"), identical=by("promptUnchanged");
  const preserve=by("promptPreserve"), outside=by("promptOutside"), reveal=by("promptRevealTarget");
  const wording=original=>preserve.checked ? promptCaseText(original,replacement.value) : replacement.value;
  const changeSize=hit=>(hit?.edit?.length ?? replacement.value.length)-input.value.length;
  const beyond=hit=>scope && !selection.checked && (hit.start<scope.start || hit.start+input.value.length>scope.end);
  let view="all", priorChecks, listTop=0, numericCount;
  const result=by("promptResult"), uncheck=by("promptUncheckFiltered"), restoreChecks=by("promptRestoreChecks");
  const numeric=by("promptNumeric");
  numeric.onclick=()=>{word.checked=true;word.onchange();};
  result.onclick=()=>{
    if (!resultActive()) listTop=changes.scrollTop;
    result.setAttribute("aria-pressed",String(!resultActive()));
    updateButtons();showChanges();
    if (!resultActive()) changes.scrollTop=listTop;
  };
  function resultActive() {return result.getAttribute("aria-pressed")==="true";}
  function visibleHit(hit) {
    if (unchanged.has(hit)) return view==="unchanged";
    if (view==="outside") return beyond(hit) && actionable(hit);
    return view==="all" || (excluded.has(hit) ? view==="skipped" : view==="selected");
  }
  let matches=[], current=0, original, applying=false, compact=false, scope, undoScope, lastCheck, scrollBefore=0;
  const review=by("promptReviewChanges");
  let pageLimit=50, previousQuery="", undoSelection, folded=[], foldedIndex=0;
  const notice=by("promptReplaceStatus"), unchanged=new Set();
  const deletingMode=by("promptDelete"), removedView=by("promptShowDeletions"), safety=by("promptSafety");
  const keepLinks=by("promptKeepLinks"), keepQuotes=by("promptKeepQuotes"), keepPaths=by("promptKeepPaths");
  const editLog=by("promptEditLog"), reviewEdits=by("promptReviewEdits"), firstEdit=by("promptFirstEdit");
  let references={paths:[],urls:[]};
  function showReferences() {
    const box=by("promptReferences");
    box.replaceChildren();
    if (row.hidden) return;
    const tokens=new Set(references.paths.map(entry=>entry.value));
    for (const [list,kind] of [[references.paths,"Linked file"],[references.urls,"Web address"]]) {
      for (const ref of list) {
        const picks=ref.hits.filter(hit=>matchesSet.has(hit) && actionable(hit));
        const active=ref.hits.filter(hit=>matchesSet.has(hit) && !unchanged.has(hit));
        if (!active.length) continue;
        const line=document.createElement("div"), label=document.createElement("span");
        const isPath=list===references.paths;
        let next=ref.value;
        for (let i=picks.length-1;i>=0;i--) {
          const hit=picks[i], at=(isPath ? hit.source : hit.start)-ref.start;
          next=next.slice(0,Math.max(0,at))+hit.edit+next.slice(at+input.value.length);
        }
        label.textContent=kind+" · "+ref.value+(picks.length ? " → "+next : " · kept")+
          (isPath && picks.length ? tokens.has(next) ? " · would duplicate an attached path" : " · link would need review" : "");
        line.append(label);
        if (!isPath) {
          const toggle=document.createElement("button");
          toggle.type="button";toggle.textContent=picks.length ? "Exclude address" : "Include address";
          toggle.onclick=()=>{
            for (const hit of active) include(hit,!picks.length);
            updateButtons();showChanges();
          };
          line.append(toggle);
        }
        box.append(line);
      }
    }
  }
  let matchesSet=new Set();
  function protect() {
    const code=by("promptSafeCode"), source=prompt.value;
    references=promptProtectedRanges(source,matches,input.value.length,links?.offsets());
    const allHits=matches;
    if (skipCode.checked) matches=outsidePromptCode(source,matches,input.value.length);
    const allowed=new Set(matches);
    code.hidden=matches.length===allHits.length;
    by("promptProtected").textContent=skipCode.checked ? "· "+(allHits.length-matches.length)+" protected" : "";
    code.querySelector("pre").textContent="";
    if (!code.hidden) {
      let line=0,base=0;
      const rows=source.split("\n"),protectedLines=new Set();
      for (const hit of allHits) if (!allowed.has(hit)) {
        while (line<rows.length-1 && hit.start>base+rows[line].length) base+=rows[line++].length+1;
        protectedLines.add((line+1)+" · "+rows[line]);
      }
      code.querySelector("pre").textContent=[...protectedLines].join("\n");
    }
    for (const [control,key] of [[keepLinks,"destination"],[keepQuotes,"quoted"],[keepPaths,"path"]]) {
      control.parentElement.hidden=!control.checked && !allHits.some(hit=>hit[key]);
      if (control.checked) matches=matches.filter(hit=>!hit[key]);
    }
    matchesSet=new Set(matches);
  }
  function showEditLog(source,targets) {
    const before=source.split("\n"), after=prompt.value.split("\n");
    let start=0,line=0,count=0;
    const edits=[];
    for (const hit of targets) {
      while (line<before.length-1 && hit.start>start+before[line].length) start+=before[line++].length+1;
      if (edits.at(-1)!==line) edits.push(line);
    }
    function jump(line) {
      const pos=after.slice(0,line).reduce((sum,value)=>sum+value.length+1,0);
      prompt.focus();prompt.setSelectionRange(pos,pos+after[line].length);
      prompt.scrollTop=Math.max(0,(line-1)*parseFloat(getComputedStyle(prompt).lineHeight));
    }
    function load() {
      const end=Math.min(count+40,edits.length);
      while (count<end) {
        const i=edits[count++], button=document.createElement("button");
        button.type="button";button.textContent="Line "+(i+1)+" · "+before[i]+" → "+after[i];button.onclick=()=>jump(i);
        editLog.append(button);
      }
      if (count<edits.length) {
        const more=document.createElement("button");more.type="button";more.textContent="More changed lines";
        more.onclick=()=>{more.remove();load();};editLog.append(more);
      }
    }
    reviewEdits.hidden=firstEdit.hidden=false;
    reviewEdits.textContent="Review changed lines · "+edits.length;
    firstEdit.onclick=()=>jump(edits[0]);
    reviewEdits.onclick=()=>{if (!count) load();editLog.hidden=!editLog.hidden;};
  }
  function clearEditLog() {
    editLog.hidden=reviewEdits.hidden=firstEdit.hidden=true;editLog.replaceChildren();
    firstEdit.onclick=reviewEdits.onclick=null;
  }
  function showFolded(step=0,reveal=false) {
    by("promptFolded").hidden=!folded.length;
    if (!folded.length) return;
    foldedIndex=(foldedIndex+step+folded.length)%folded.length;
    const hit=folded[foldedIndex];
    by("promptFoldedCount").textContent=(foldedIndex+1)+" of "+folded.length+" folded · "+(hit.quote ? "Quote " : "Paste ")+hit.id;
    by("promptFoldedPrevious").disabled=by("promptFoldedNext").disabled=folded.length===1;
    by("promptFoldedEdit").hidden=hit.quote;
    if (reveal) pastes.revealFolded(hit);
  }
  by("promptFoldedShow").onclick=()=>showFolded(0,true);
  by("promptFoldedNext").onclick=()=>showFolded(1,true);
  by("promptFoldedPrevious").onclick=()=>showFolded(-1,true);
  by("promptFoldedEdit").onclick=()=>pastes.revealFolded(folded[foldedIndex],true,{
    query:input.value,sensitive:sensitive.checked,word:word.checked,replacement:row.hidden ? "" : replacement.value
  });
  function checkChanges() {
    unchanged.clear();
    const text=prompt.value, length=input.value.length;
    for (const hit of matches) {
      const current=text.slice(hit.start,hit.start+length);
      hit.edit=wording(current);
      if (current===hit.edit) unchanged.add(hit);
    }
    notice.hidden=true;
  }
  function actionable(hit) {return !excluded.has(hit) && !unchanged.has(hit);}
  function syncRows() {
    for (const el of changes.querySelectorAll("input")) {
      const match=matches[el.dataset.index];
      el.checked=actionable(match);
      el.disabled=unchanged.has(match);
      el.title=el.disabled ? "Already matches the replacement" : "";
    }
  }
  review.onclick=()=>{
    review.hidden=by("promptReviewReason").hidden=true;
    changes.hidden=false;
    preview.setAttribute("aria-expanded","true");
    updateButtons();showChanges();
    changes.querySelector("input")?.focus();
  };
  function setScope(range) {
    scope=range;
    selection.parentElement.hidden=!range;
    selection.checked=!!range?.active;
    if (range) {
      const line=pos=>prompt.value.slice(0,pos).split("\n").length;
      const first=line(range.start), last=line(range.end-1);
      by("promptScope").textContent="In selection · "+(first===last ? "line "+first : "lines "+first+"–"+last);
    }
  }
  function include(hit,checked) {
    if (checked) {excluded.delete(hit);priorExclusions.delete(hit.start);}
    else {excluded.add(hit);priorExclusions.add(hit.start);}
  }
  function bulk(checked,filtered=false) {
    const targets=matches.filter(hit=>!unchanged.has(hit) && (!filtered || visibleHit(hit)));
    if (!targets.some(hit=>actionable(hit)!==checked)) return;
    priorChecks={excluded:new Set(excluded),view,top:changes.scrollTop};
    for (const hit of targets) include(hit,checked);
    lastCheck=undefined;
    updateButtons();showChanges();
    changes.scrollTop=priorChecks.top;
  }
  uncheck.onclick=()=>bulk(false,true);
  restoreChecks.onclick=()=>{
    const {excluded:previous,view:mode,top}=priorChecks;
    for (const hit of matches) include(hit,!previous.has(hit));
    view=mode;
    priorChecks=lastCheck=undefined;
    updateButtons();showChanges();
    changes.scrollTop=top;
  };
  by("promptIncludeAll").onclick=()=>bulk(true);
  by("promptExcludeAll").onclick=()=>bulk(false);
  for (const [button,mode] of [[skipped,"skipped"],[selectedOnly,"selected"],[identical,"unchanged"],[outside,"outside"]]) {
    button.onclick=()=>{
      if (view==="all") scrollBefore=changes.scrollTop;
      view=view===mode ? "all" : mode;
      lastCheck=undefined;
      pageLimit=50;
      updateButtons();showChanges();
      changes.scrollTop=view==="all" ? scrollBefore : 0;
    };
  }
  reveal.onclick=()=>{
    view="all";
    result.setAttribute("aria-pressed","false");
    pageLimit=Math.max(pageLimit,current+1);
    updateButtons();showChanges();
    const target=changes.querySelector('input[data-index="'+current+'"]')?.closest("div")?.querySelector("button");
    target?.focus();
    target?.scrollIntoView({block:"nearest"});
  };
  const included=by("promptIncluded"), skipCode=by("promptSkipCode"), again=by("promptNewSearch");
  let previousView;
  included.onclick=()=>{
    if (previousView) {
      view=previousView.mode;
      changes.scrollTop=0;
      const top=previousView.top;
      previousView=undefined;
      updateButtons();showChanges();
      changes.scrollTop=top;
    } else {
      previousView={mode:view,top:changes.scrollTop};
      view="selected";
      updateButtons();showChanges();
      changes.scrollTop=0;
    }
  };
  const resultTools=by("promptResultTools");
  by("promptResultTop").onclick=()=>{changes.scrollTop=0;};
  by("promptMarkChanges").onchange=()=>showChanges();
  for (const [id,step,wantSkipped] of [["promptResultPrev",-1,false],["promptResultNext",1,false],["promptResultSkip",1,true]]) {
    by(id).onclick=()=>{
      for (let n=1;n<=matches.length;n++) {
        const index=(current+step*n+matches.length)%matches.length;
        const hit=matches[index];
        if (wantSkipped ? !excluded.has(hit) || unchanged.has(hit) : !actionable(hit)) continue;
        show(index);
        updateButtons();
        showChanges();
        return;
      }
    };
  }
  function showChanges() {
    changes.replaceChildren();
    by("promptIncludeTools").hidden=changes.hidden;
    by("promptCurrentLabel").hidden=changes.hidden || !resultActive();
    if (changes.hidden) return;
    result.textContent=resultActive() ? "Back to matches" : "Result";
    resultTools.hidden=!resultActive();
    if (resultActive()) {
      const body=document.createElement("pre"), source=prompt.value, parts=[];
      body.className="draft-result";
      body.tabIndex=0;
      by("promptResultSkip").disabled=!matches.some(hit=>excluded.has(hit) && !unchanged.has(hit));
      by("promptResultPrev").disabled=by("promptResultNext").disabled=!matches.some(actionable);
      const markEdits=by("promptMarkChanges").checked;
      let offset=0,anchor;
      for (const [index,hit] of matches.entries()) {
        const end=hit.start+input.value.length;
        const value=actionable(hit) ? hit.edit : source.slice(hit.start,end);
        parts.push(source.slice(offset,hit.start));
        // Bound DOM work for very large drafts while retaining every character.
        if (index===current || markEdits && !unchanged.has(hit) && Math.abs(index-current)<=1000) {
          if (parts.length) body.append(parts.join(""));
          parts.length=0;
          const span=document.createElement(markEdits ? "mark" : "span");
          if (deletingMode.checked && removedView.checked && !value && actionable(hit)) {
            const del=document.createElement("del");del.textContent=source.slice(hit.start,end);span.append(del);
          } else span.textContent=value;
          if (markEdits && excluded.has(hit)) {span.className="skipped";span.title="Skipped";}
          if (index===current) {anchor=span;if (markEdits) span.classList.add("current");}
          body.append(span);
        } else parts.push(value);
        offset=end;
      }
      body.append(parts.join("")+source.slice(offset));
      const heading=document.createElement("strong");
      heading.textContent="Preview · changes have not been applied";
      changes.append(heading,body);
      anchor?.scrollIntoView({block:"center"});
      return;
    }
    // Keep the preview bounded for large pastes. Exclusions span all pages.
    const source=prompt.value, length=input.value.length;
    let offset=0, line=1, cursor=0;
    let remaining=matches.filter(visibleHit).length;
    const lineResults=new Map(), lineGroups=new Map();
    function linePreview(first,last,number) {
      if (first===last) return;
      const left=matches[first].start, right=matches[last].start+length;
      const begin=source.lastIndexOf("\n",left-1)+1, end=source.indexOf("\n",right);
      let from=begin,value="";
      for (let i=first;i<=last;i++) {
        const hit=matches[i];
        if (!actionable(hit)) continue;
        value+=source.slice(from,hit.start)+hit.edit;
        from=hit.start+length;
      }
      value+=source.slice(from,end<0 ? source.length : end);
      lineResults.set(number,value);
      lineGroups.set(number,matches.slice(first,last+1).filter(hit=>!unchanged.has(hit)));
    }
    let first=0,number=source.slice(0,matches[0]?.start || 0).split("\n").length;
    for (let i=1;i<=matches.length;i++) {
      const breaks=i===matches.length ? 0 : source.slice(matches[i-1].start,matches[i].start).split("\n").length-1;
      if (breaks || i===matches.length) {
        linePreview(first,i-1,number);
        first=i;
        number+=breaks;
      }
    }
    let shownLine;
    function more(limit) {
      let loaded=0;
      for (;offset<matches.length && loaded<limit;offset++) {
        const index=offset, hit=matches[index], start=hit.start, stop=start+length;
        if (!visibleHit(hit)) continue;
        remaining--;
        loaded++;
        for (;cursor<start;cursor++) if (source[cursor]==="\n") line++;
        const entry=document.createElement("div"), link=document.createElement("button");
        link.type="button";
        link.textContent="Line "+line+(beyond(hit) ? " · Outside" : "");
        link.title="Show match "+(index+1)+" in the draft";
        link.onclick=()=>{show(index);updateButtons();};
        const label=document.createElement("label"), check=document.createElement("input");
        check.type="checkbox";
        check.checked=actionable(hit);
        check.disabled=unchanged.has(hit);
        check.title=check.disabled ? "Already matches the replacement" : "";
        check.dataset.index=index;
        check.onclick=event=>{
          const anchor=event.shiftKey && lastCheck!==undefined ? lastCheck : index;
          for (let n=Math.min(index,anchor);n<=Math.max(index,anchor);n++)
            if (!unchanged.has(matches[n]) && visibleHit(matches[n])) {
              include(matches[n],check.checked);
              if (priorChecks) {
                if (check.checked) priorChecks.excluded.delete(matches[n]);
                else priorChecks.excluded.add(matches[n]);
              }
            }
          lastCheck=index;
          const filtering=view!=="all";
          updateButtons();
          if (filtering || lineResults.size) {
            const top=changes.scrollTop;
            showChanges();
            changes.scrollTop=!filtering || view!=="all" ? top : scrollBefore;
            changes.querySelector('input[data-index="'+index+'"]')?.focus({preventScroll:true});
          } else if (index!==anchor) {
            syncRows();
          }
        };
        const content=document.createElement("span");
        const removed=document.createElement("del"), inserted=document.createElement("ins");
        removed.textContent=source.slice(start,stop);
        const value=wording(removed.textContent);
        inserted.textContent=value.length>240 ? value.slice(0,240)+"…" : value || "(delete)";
        content.append(source.slice(Math.max(0,start-48),start).split("\n").pop(),removed," → ",inserted,
          source.slice(stop,stop+48).split("\n")[0]);
        label.append(check,content);
        entry.append(link,label);
        if (lineResults.has(line) && shownLine!==line) {
          const outcome=document.createElement("small");
          outcome.className="line-result";
          const group=lineGroups.get(line), selected=group.filter(actionable).length;
          const choose=document.createElement("button"), number=line;
          choose.type="button";choose.setAttribute("role","checkbox");
          choose.setAttribute("aria-checked",selected && selected<group.length ? "mixed" : String(!!selected));
          choose.textContent=(selected===group.length ? "☑" : selected ? "◩" : "☐")+" Line "+number;
          choose.disabled=!group.length;
          choose.onclick=()=>{
            const top=changes.scrollTop;
            priorChecks={excluded:new Set(excluded),view,top};
            for (const hit of group) include(hit,selected!==group.length);
            lastCheck=undefined;updateButtons();showChanges();changes.scrollTop=top;
          };
          outcome.append(choose," Combined line "+line+" · "+lineResults.get(line));
          entry.append(outcome);
          shownLine=line;
        }
        changes.append(entry);
      }
      if (remaining) {
        const nextPage=document.createElement("button"), last=document.createElement("button");
        nextPage.type=last.type="button";
        nextPage.textContent=remaining>50 ? "Show next 50 of "+remaining : "Show remaining "+remaining;
        nextPage.onclick=()=>{ nextPage.remove(); last.remove(); pageLimit+=50; more(50); };
        last.textContent="Last match";
        last.onclick=()=>{
          const index=matches.findLastIndex(visibleHit);
          if (index!==-1) {show(index);updateButtons();align();showCurrentCheck(true);}
        };
        changes.append(nextPage,last);
      }
    }
    more(pageLimit);
    if (!changes.childElementCount) changes.textContent=view==="outside" ? "No checked changes outside the selection." : "No changes in this view.";
  }
  // A textarea loses its native selection highlight when focus moves to
  // Find. Keep the active mark and secondary matches in the same wrapped layer.
  function align() {
    if (highlight.hidden) return;
    highlight.style.width=prompt.clientWidth+"px";
    const mark=highlight.querySelector("mark");
    prompt.scrollTop=mark.offsetTop-(prompt.clientHeight-mark.offsetHeight)/2;
    highlight.scrollTop=prompt.scrollTop;
  }
  const resize=new ResizeObserver(align);
  prompt.addEventListener("scroll",()=>{
    if (!highlight.hidden) highlight.scrollTop=prompt.scrollTop;
  });
  function show(index) {
    current=index;
    previous.disabled=next.disabled=matches.length<2;
    edit.disabled=highlight.hidden=!matches.length;
    status.textContent=!input.value ? "" : matches.length ? (index+1)+" of "+matches.length : folded.length ? "No editable matches" : "No matches";
    highlight.replaceChildren();
    if (!matches.length) return;
    const mark=document.createElement("mark");
    // Bound the number of nodes even for a single-letter search in a 200k draft.
    const value=prompt.value, windowSize=250;
    const fragment=document.createDocumentFragment();
    let offset=0;
    for (let i=Math.max(0,index-windowSize);i<Math.min(index+windowSize+1,matches.length);i++) {
      const hit=matches[i].start;
      fragment.append(value.slice(offset,hit));
      offset=hit+input.value.length;
      const match=i===index ? mark : document.createElement("span");
      match.textContent=value.slice(hit,offset);
      fragment.append(match);
    }
    fragment.append(value.slice(offset)+"\n");
    highlight.append(fragment);
    align();
  }
  function showCurrentCheck(focus=false) {
    if (changes.hidden || !matches[current]) return;
    if (resultActive()) {showChanges();return;}
    if (!visibleHit(matches[current])) return;
    const target=()=>changes.querySelector('input[data-index="'+current+'"]');
    if (!target()) {pageLimit=Math.max(pageLimit,current+1);showChanges();}
    const check=target();
    check?.scrollIntoView({block:"nearest"});
    if (focus) check?.focus({preventScroll:true});
  }
  function updateButtons() {
    const delta=changeSize(matches[current]);
    const room=prompt.maxLength-prompt.value.length;
    const disabled=!matches.length || prompt.readOnly;
    const locked=!replacement.value && !deletingMode.checked;
    by("promptDeleteMode").hidden=!!replacement.value;
    removedView.parentElement.hidden=!!replacement.value || !deletingMode.checked;
    showReferences();
    safety.hidden=![keepLinks,keepQuotes,keepPaths].some(el=>!el.parentElement.hidden) &&
      by("promptSafeCode").hidden && !by("promptReferences").childElementCount;
    replace.disabled=disabled || locked || !review.hidden || !actionable(matches[current]) || delta>room;
    let selected=matches.length-excluded.size;
    for (const hit of unchanged) if (!excluded.has(hit)) selected--;
    by("promptExcludeAll").disabled=by("promptIncludeAll").disabled=matches.length===unchanged.size;
    const skippedCount=matches.length-selected-unchanged.size;
    const reach=by("promptReach");
    reach.hidden=!scope || selection.checked || !selected;
    const others=reach.hidden ? 0 : matches.filter(hit=>actionable(hit) && beyond(hit)).length;
    outside.hidden=!others && view!=="outside";
    if (scope && !reach.hidden) {
      const inside=selected-others;
      reach.textContent="Pending changes · "+inside+" inside · "+(selected-inside)+" outside · Limit to selection";
    }
    for (const [button,mode,count] of [[skipped,"skipped",skippedCount],[selectedOnly,"selected",selected],[identical,"unchanged",unchanged.size],[outside,"outside",others]]) {
      if (!count && view===mode && mode!=="outside") view="all";
      button.textContent=(view===mode ? "Show all · " : "")+count+" "+mode;
      button.disabled=!count && view!==mode;
      button.setAttribute("aria-pressed",String(view===mode));
    }
    identical.hidden=!unchanged.size;
    reveal.hidden=changes.hidden || !matches.length || visibleHit(matches[current]) || !actionable(matches[current]);
    if (!reveal.hidden) {
      reveal.textContent="Show target · line "+prompt.value.slice(0,matches[current].start).split("\n").length;
      replace.disabled=true;
    }
    restoreChecks.hidden=!priorChecks;
    uncheck.hidden=view!=="outside" && view!=="selected" || view==="outside" && !others;
    uncheck.textContent="Uncheck "+(view==="outside" ? others : selected)+" "+view;
    numeric.hidden=numericCount===undefined;
    if (!numeric.hidden) numeric.textContent="Longer numbers also match · Preview "+numericCount+" whole-word "+(numericCount===1 ? "match" : "matches");
    by("promptIncludeAll").title="Select every editable change across all pages and filters";
    by("promptExcludeAll").title="Clear every selected change across all pages and filters";
    by("promptBulkHint").textContent=view==="all" ? "Shift-click a range" : "Selection tools apply to all pages";
    if (!reveal.hidden) replace.textContent+=" · reveal first";
    preview.disabled=disabled && changes.hidden;
    const total=preserve.checked ? matches.reduce((sum,hit)=>sum+(actionable(hit) ? changeSize(hit) : 0),0) : delta*selected;
    result.disabled=total>room;
    if (result.disabled) result.setAttribute("aria-pressed","false");
    all.disabled=disabled || locked || !review.hidden || !selected || total>room;
    const deleting=!replacement.value && !!input.value;
    row.toggleAttribute("data-delete",!!deleting);
    replace.textContent=deleting ? "Delete one" : "Replace match";
    preview.textContent=deleting ? "Preview "+selected+(selected===1 ? " deletion" : " deletions") : "Preview";
    all.textContent=matches.length && unchanged.size===matches.length ? "No changes" :
      deleting ? (excluded.size ? "Delete selected" : "Delete all")+" ("+selected+")" :
      (excluded.size || unchanged.size ? "Replace selected" : "Replace all")+(matches.length ? " ("+selected+")" : "");
    const hidden=changes.hidden || resultActive() || view==="all" ? 0 :
      matches.filter(hit=>actionable(hit) && !visibleHit(hit)).length;
    if (hidden) all.textContent+=" · "+hidden+" hidden";
    if (view!=="selected") previousView=undefined;
    included.hidden=(!hidden && !previousView) || resultActive() || changes.hidden;
    included.textContent=previousView ? "Back to "+previousView.mode : "Review included";
    undo.hidden=!pastes.canUndoReplacement();
    by("promptReviewReason").hidden=review.hidden;
    review.textContent="Confirm "+selected+(selected===1 ? " match" : " matches");
    const limit="This would exceed the message length limit.";
    replace.title=!reveal.hidden ? "Reveal this target before replacing it" : !review.hidden ? review.textContent : unchanged.has(matches[current]) ? "Already matches the replacement" : excluded.has(matches[current]) ? "This match is skipped" :
      !disabled && replace.disabled ? limit : (deleting ? "Delete" : "Replace")+" this match (Enter in replacement field)";
    if (locked) replace.title="Enter a replacement or explicitly select Delete";
    all.title=locked ? replace.title : !review.hidden ? review.textContent : selected===0 && unchanged.size ? "No changes to apply" : !selected ? "Select at least one match" : all.disabled ? limit : (deleting ? "Delete" : "Replace")+" selected matches across all pages";
  }
  function search(from=0,retain=false,advance=false) {
    priorChecks=previousView=undefined;
    panel.removeAttribute("data-complete");
    clearEditLog();
    again.hidden=true;
    result.setAttribute("aria-pressed","false");
    if (!retain) {
      view="all";
      priorExclusions.clear();
      pageLimit=50;
    }
    if (previousQuery!==input.value) {
      changes.scrollTop=listTop=scrollBefore=0;
    }
    previousQuery=input.value;
    excluded.clear();
    lastCheck=undefined;
    const boundary="[\\p{L}\\p{M}\\p{N}_]";
    const literal=RegExp.escape(input.value);
    const pattern=word.checked ? "(?<!"+boundary+")"+literal+"(?!"+boundary+")" : literal;
    const regex=new RegExp(pattern,sensitive.checked ? "gu" : "giu");
    matches=input.value ? pastes.findEditable(regex) : [];
    CSS.highlights.delete("folded-current");
    folded=input.value ? pastes.findFolded(regex,selection.checked && scope) : [];
    foldedIndex=0;
    showFolded();
    const inside=hit=>hit.start>=scope.start && hit.start+input.value.length<=scope.end;
    const reach=by("promptReach");
    reach.hidden=!scope || !matches.length || selection.checked;
    if (!reach.hidden) {
      reach.onclick=()=>selection.click();
    }
    if (selection.checked) matches=matches.filter(inside);
    protect();
    numericCount=undefined;
    if (!word.checked && /\d$/.test(input.value)) {
      const text=prompt.value;
      if (matches.some(hit=>/\d/.test(text[hit.start+input.value.length]))) {
        const exact=new RegExp("(?<!"+boundary+")"+literal+"(?!"+boundary+")",sensitive.checked ? "gu" : "giu");
        const digits=pastes.findEditable(exact).filter(hit=>!selection.checked || inside(hit));
        numericCount=skipCode.checked ? outsidePromptCode(text,digits,input.value.length).length : digits.length;
      }
    }
    for (const hit of matches) if (priorExclusions.has(hit.start)) excluded.add(hit);
    checkChanges();
    let next=matches.findIndex(hit=>hit.start>=from && (!advance || actionable(hit)));
    if (advance && next<0) next=matches.findIndex(actionable);
    show(Math.max(0,next));
    updateButtons();
    showChanges();
  }
  function apply(batch) {
    if ((batch ? all : replace).disabled || prompt.readOnly) return;
    const hit=matches[current], caret=hit.start+hit.edit.length;
    applying=true;
    const targets=batch ? matches.filter(actionable) : [hit];
    const source=prompt.value, skipped=excluded.size, already=unchanged.size;
    const line=pos=>source.slice(0,pos).split("\n").length;
    const first=line(targets[0].start), last=line(targets.at(-1).start);
    undoSelection={query:input.value,starts:[...priorExclusions],current:hit.start};
    try { pastes.replaceMatches(targets,input.value.length,replacement.value,links,original,preserve.checked ? wording : undefined); }
    finally { applying=false; }
    const end=batch ? targets[0].start+targets[0].edit.length : caret;
    undoScope=scope;
    if (scope) {
      let {start,end}=scope;
      for (const target of targets) {
        const delta=changeSize(target);
        const after=target.start+input.value.length;
        if (after<=scope.start) start+=delta;
        else if (target.start<scope.start) start+=target.start-scope.start;
        if (after<=scope.end) end+=delta;
        else if (target.start<scope.end) end+=target.start+target.edit.length-scope.end;
      }
      setScope({...scope,start,end});
    }
    original={start:end,end,scroll:prompt.scrollTop};
    priorExclusions.clear();
    for (const next of rebaseSkippedMatches(undoSelection.starts,targets,input.value.length)) priorExclusions.add(next);
    search(end,true,true);
    notice.hidden=false;
    notice.textContent=(replacement.value ? "Replaced " : "Removed ")+targets.length+
      (targets.length===1 ? " occurrence" : " occurrences")+(first===last ? " on line "+first : " on lines "+first+"–"+last)+
      (skipped ? " · "+skipped+" skipped" : "");
    const caseOnly=targets.filter(t=>source.slice(t.start,t.start+input.value.length).toLowerCase()===t.edit.toLowerCase()).length;
    if (caseOnly) notice.textContent+=" · "+caseOnly+" case-only · "+already+" unchanged";
    showEditLog(source,targets);
    if (!matches.length && !folded.length) {
      panel.setAttribute("data-complete","");
      again.hidden=false;
    }
    if (batch || replace.disabled) undo.focus();
  }
  function undoEdit() {
    if (!pastes.canUndoReplacement() || prompt.readOnly) return;
    applying=true;
    let beforeEdit;
    try { beforeEdit=pastes.undoReplacement(); beforeEdit.restoreVersions?.(); } finally { applying=false; }
    if (!panel.hidden) {
      original=beforeEdit;
      setScope(undoScope);
      const same=undoSelection?.query===input.value;
      if (same) {
        priorExclusions.clear();
        for (const at of undoSelection.starts) priorExclusions.add(at);
      }
      search(same ? undoSelection.current : 0,same);
      replacement.focus();
      showCurrentCheck();
    } else {
      prompt.setSelectionRange(beforeEdit.start,beforeEdit.end,beforeEdit.direction);
      prompt.scrollTop=beforeEdit.scroll;
    }
  }
  function replaceMode(enabled) {
    row.hidden=!enabled;
    toggle.setAttribute("aria-expanded",String(enabled));
    updateButtons();
  }
  function move(direction) {
    if (matches.length) {
      show((current+direction+matches.length)%matches.length);
      updateButtons();
      showCurrentCheck();
    }
  }
  function close(restore=true,select=false) {
    if (panel.hidden) return;
    resize.disconnect();
    const start=matches[current]?.start, length=input.value.length;
    panel.hidden=highlight.hidden=by("promptCurrentLabel").hidden=again.hidden=true;
    panel.removeAttribute("data-complete");
    skipCode.checked=keepLinks.checked=keepQuotes.checked=keepPaths.checked=deletingMode.checked=false;
    removedView.checked=true;
    clearEditLog();
    highlight.replaceChildren();
    matches=[]; folded=[];
    CSS.highlights.delete("folded-current");
    input.value=status.textContent=replacement.value="";
    replaceMode(false);
    changes.hidden=by("promptIncludeTools").hidden=true;
    view="all";
    review.hidden=by("promptReviewReason").hidden=true;
    undoScope=undoSelection=undefined;
    preview.setAttribute("aria-expanded","false");
    changes.replaceChildren();
    word.checked=sensitive.checked=preserve.checked=false;
    excluded.clear();
    if (restore && compact && !select && by("expandPrompt").getAttribute("aria-expanded")==="true")
      by("expandPrompt").click();
    compact=false;
    if (restore) {
      prompt.focus({preventScroll:true});
      if (select && start!==undefined) prompt.setSelectionRange(start,start+length);
      else {
        prompt.setSelectionRange(original.start,original.end,original.direction);
        prompt.scrollTop=original.scroll;
      }
    }
    original=undefined;
  }
  function open(withReplacement,fromCompact=false) {
    if (panel.hidden) {
      compact=fromCompact;
      original={start:prompt.selectionStart,end:prompt.selectionEnd,direction:prompt.selectionDirection,scroll:prompt.scrollTop};
      if (compact) by("expandPrompt").click();
      const selected=prompt.value.slice(original.start,original.end);
      setScope(selected ? {...original,active:false} : undefined);
      if (selected.length<=input.maxLength && !selected.includes("\n")) input.value=selected;
      panel.hidden=false;
      resize.observe(prompt);
      search();
    }
    if (withReplacement) replaceMode(true);
    input.focus(); input.select();
  }
  input.oninput=()=>{
    const sameSpans=previousQuery.length===input.value.length && previousQuery.toLowerCase()===input.value.toLowerCase();
    if (priorExclusions.size && !sameSpans) review.hidden=false;
    search(0,sameSpans);
  };
  again.onclick=()=>{
    input.value=replacement.value="";
    deletingMode.checked=false;
    changes.hidden=true;
    preview.setAttribute("aria-expanded","false");
    search();input.focus();
  };
  skipCode.onchange=word.onchange=sensitive.onchange=keepLinks.onchange=keepQuotes.onchange=keepPaths.onchange=()=>search(matches[current]?.start, true);
  deletingMode.onchange=()=>{updateButtons();showChanges();};
  removedView.onchange=()=>showChanges();
  selection.onchange=()=>{
    scope.active=selection.checked;
    search(0,true);
  };
  preserve.onchange=replacement.oninput=()=>{
    if (replacement.value) deletingMode.checked=false;
    checkChanges();
    updateButtons();
    showChanges();
  };
  preview.onclick=()=>{
    changes.hidden=!changes.hidden;
    preview.setAttribute("aria-expanded",String(!changes.hidden));
    showChanges();
    updateButtons();
  };
  toggle.onclick=()=>{
    replaceMode(row.hidden);
    (row.hidden ? input : replacement).focus();
  };
  replace.onclick=()=>apply(false);
  all.onclick=()=>apply(true);
  undo.onclick=undoEdit;
  by("undoRecallInsert").onclick=()=>{prompt.focus();undoEdit();};
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  edit.onclick=()=>close(true,true);
  by("promptFindClose").onclick=()=>close();
  panel.onkeydown=event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key==="Escape") close();
    else if (event.key==="Enter" && event.target===replacement) replace.click();
    else if (event.key==="Enter" && event.target===input && event.altKey) edit.click();
    else if (event.key==="F3" || event.key==="Enter" && event.target===input) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const sendChoice=by("promptSendChoice");
  let continuing=false;
  function guardPreview(event) {
    if (continuing || panel.hidden || row.hidden || changes.hidden || !matches.some(actionable) ||
        event.defaultPrevented || event.isComposing || by("send").disabled) return;
    if (event.type==="keydown" && (!(event.metaKey || event.ctrlKey) || event.key!=="Enter" ||
        event.altKey || event.shiftKey || !panel.contains(event.target))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (sendChoice.open) return;
    const source=prompt.value, pending=matches;
    sendChoice.returnValue="";
    sendChoice.querySelector('[value="apply"]').disabled=all.disabled;
    sendChoice.onclose=()=>{
      if (source!==prompt.value || pending!==matches || panel.hidden) return;
      if (sendChoice.returnValue==="apply") all.click();
      if (sendChoice.returnValue==="current") {
        continuing=true;
        try { by("send").click(); } finally { continuing=false; }
      }
    };
    sendChoice.showModal();
  }
  by("send").addEventListener("click",guardPreview,true);
  window.addEventListener("keydown",guardPreview,true);
  prompt.addEventListener("focus",()=>close(false));
  prompt.addEventListener("input",()=>{if (!applying) close(false);});
  for (const target of [prompt,panel]) target.addEventListener("keydown",event=>{
    if (!pastes.canUndoReplacement() || event.isComposing || event.shiftKey || event.altKey || event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=="z" || event.target.matches("input")) return;
    event.preventDefault();
    undoEdit();
  });
  return {open,close};
}

function createTranscriptFind(chat,{pastes,links,readingAnchor,offerReturn}) {
  const by = id=>document.getElementById(id);
  const panel=by("transcriptFind"), input=by("transcriptQuery"), status=by("transcriptMatchCount");
  const previous=by("transcriptPrevious"), next=by("transcriptNext"), earlier=by("earlier");
  const toggle=by("transcriptShowMatches"), drawer=by("transcriptMatchPanel"), role=by("transcriptRole");
  let listPosition;
  const exact=by("transcriptCase"), whole=by("transcriptWord"), terms=by("transcriptTerms");
  const numbers=by("transcriptNumbers"), notice=by("transcriptNotice");
  let wrapTimer;
  function announce(text="",brief=false) {
    clearTimeout(wrapTimer);
    notice.textContent=text;
    notice.hidden=!text;
    if (brief) wrapTimer=setTimeout(()=>announce(),2200);
  }
  const history=new Map();
  let openKey;
  const either=by("transcriptEither"), collapse=by("transcriptCollapse"), quote=by("transcriptQuote");
  let previousMode, groupRepeats=false;
  either.onclick=()=>{
    if (previousMode===undefined) {
      previousMode=terms.value;
      terms.value="turn";
    } else {
      terms.value=previousMode;
      previousMode=undefined;
    }
    terms.onchange();
    input.focus();
  };
  quote.onclick=()=>previewQuote();
  chat.addEventListener("quote-search-turn",event=>previewQuote(event.detail));
  function previewQuote(parts) {
    const range=CSS.highlights.get(parts ? "conversation-match" : "transcript-current")?.values().next().value;
    const source=range?.startContainer.parentElement.closest("article[data-message-index]");
    if (!source || !chat.contains(source)) return;
    const index=Number(source.dataset.messageIndex);
    const turn=Array.from(chat.querySelectorAll('article[data-role="user"]')).filter(el=>Number(el.dataset.messageIndex)<=index).length;
    const label=pages().length ? "Message "+(index+1) : "Turn "+turn;
    const speaker=block=>({user:"You",assistant:"Reply",work:"Work"}[kind(block)] || "Message");
    const active=range.startContainer.parentElement;
    const add=(text,description)=>pastes.addQuote(text,index,label+" · "+description,undefined,undefined,"find:"+index);
    const group=parts ? {parts} : groupAt(selected);
    if (!parts && (terms.value!=="turn" || !group?.parts?.length)) {
      add(range.toString(),speaker(active));
      return;
    }
    const lines=new Map();
    for (const part of group.parts) {
      const text=part.nodes.map(node=>node.data).join("");
      if (!lines.has(part.block)) lines.set(part.block,new Map());
      const matches=lines.get(part.block);
      for (const offset of part.offsets) {
        const start=text.lastIndexOf("\n",offset-1)+1, end=text.indexOf("\n",offset);
        matches.set(start,text.slice(start,end<0 ? undefined : end).trim());
      }
    }
    const blocks=[...lines.keys()].sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const preview=by("quoteMatchedTurn"), roles=by("quoteMatchedSpeakers");
    const linesButton=by("quoteMatchedLines"), expand=by("expandMatchedQuote"), phrase=by("quoteMatchedPhrase");
    const visible=new Set(blocks.map(speaker));
    const part=group.parts.find(hit=>hit.block.contains(active));
    const offset=part?.offsets[0] ?? 0;
    const key="find:"+index+":"+offset;
    const prior=pastes.findQuote(key);
    const insert=(value,message,description)=>pastes.addQuote(value,message,label+" · "+description,undefined,undefined,key);
    function updateSample() {
      const included=blocks.filter(block=>visible.has(speaker(block)));
      const excerpt=included.flatMap(block=>Array.from(lines.get(block)).sort(([a],[b])=>a-b)
        .map(([,line])=>speaker(block)+" · "+line)).join("\n");
      const source=Number(included[0]?.closest("article")?.dataset.messageIndex);
      const names=[...new Set(included.map(speaker))].join(" + ");
      by("turnQuoteSample").textContent=excerpt ? excerpt.replace(/^/gm,"> ") : "Choose a speaker.";
      linesButton.disabled=!excerpt;
      expand.hidden=!prior || !excerpt || prior.text.trim()===excerpt.replace(/^/gm,"> ");
      linesButton.textContent=prior ? "Add another quote" : "Quote matching lines";
      linesButton.onclick=()=>{preview.close();insert(excerpt,source,names);};
      expand.onclick=()=>{preview.close();pastes.expandQuote(key,excerpt,source,label+" · "+names,links);};
    }
    roles.replaceChildren();
    if (visible.size>1) for (const name of visible) {
      const label=document.createElement("label"), pick=document.createElement("input");
      pick.type="checkbox";
      pick.checked=true;
      pick.onchange=()=>{
        if (pick.checked) visible.add(name); else visible.delete(name);
        updateSample();
      };
      label.append(pick," "+name);
      roles.append(label);
    }
    updateSample();
    // Extend only across whitespace between adjacent query hits in the same source.
    const text=part?.nodes.map(node=>node.data).join("") || "";
    const hits=group.parts.filter(item=>item.block===part?.block)
      .flatMap(item=>item.offsets.map((start,i)=>[start,start+item.lengths[i]])).sort(([a],[b])=>a-b);
    let from=offset,to=offset+range.toString().length;
    for (const [start,end] of hits) {
      if (end<=from && /^\s*$/.test(text.slice(end,from))) from=start;
      if (start>=to && /^\s+$/.test(text.slice(to,start))) to=end;
    }
    const adjacent=text.slice(from,to);
    phrase.hidden=adjacent.length<=range.toString().length || adjacent.length>80;
    phrase.textContent="Phrase “"+adjacent+"”";
    phrase.onclick=()=>{preview.close();insert(adjacent,index,speaker(active));};
    by("quoteMatchedWord").textContent="Only “"+range.toString().slice(0,40)+"”";
    by("quoteMatchedWord").onclick=()=>{preview.close();insert(range.toString(),index,speaker(active));};
    preview.showModal();
  };
  const priorGroup=by("transcriptPriorGroup"), nextGroup=by("transcriptNextGroup");
  function distinct(step) {
    if (nextGroup.hidden || !total) return;
    const key=index=>{
      const group=groupAt(index), seen=new Set(), parts=[];
      for (const part of group.parts) {
        const role=kind(part.block);
        if (seen.has(role)) continue;
        seen.add(role);
        const at=part.offsets[0], text=part.nodes.map(node=>node.data).join("");
        parts.push([role,text.slice(Math.max(0,at-26),at+part.lengths[0]+90)]);
      }
      return JSON.stringify(parts);
    };
    const current=key(selected);
    for (let n=1;n<total;n++) {
      const target=(selected+n*step+total)%total;
      if (key(target)===current) continue;
      show(target,true);update();return;
    }
    announce("All matches show the same excerpt",true);
  }
  priorGroup.onclick=()=>distinct(-1);
  nextGroup.onclick=()=>distinct(1);
  collapse.onclick=()=>{
    groupRepeats=!groupRepeats;
    drawList(listStart);
  };
  function findTurns(matchCase,word,scope) {
    const query=input.value.trim();
    const explicit=/^"[^"]+"(?: OR "[^"]+")+$/.test(query);
    const choices=explicit ? query.slice(1,-1).split('" OR "') : previousMode!==undefined && conversationAlternatives(query);
    const patterns=(choices || conversationSearchTerms(query)).map(term=>searchPattern(matchCase,word || explicit || !!choices && /\d\s*[-–]\s*\d+$/.test(query),term));
    const turns=[];
    if (!patterns.length) return turns;
    let parts;
    for (const article of chat.querySelectorAll("article.chat-turn")) {
      if (!parts || article.dataset.role==="user" || article.previousElementSibling?.classList.contains("history-gap")) {
        parts=patterns.map(()=>[]);
        turns.push(parts);
      }
      for (const body of article.querySelectorAll(bodies)) {
        patterns.forEach((pattern,i)=>parts[i].push(...transcriptMatches(body,pattern,true)));
      }
    }
    return turns.filter(termHits=>(choices ? termHits.some(part=>part.length) : termHits.every(part=>part.length)) &&
      (scope==="all" || termHits.some(hits=>hits.some(hit=>kind(hit.block)===scope)))).map(termHits=>{
      const first=termHits.find(part=>part.length)[0];
      return {...first,offsets:first.offsets.slice(0,1),parts:termHits.flat()};
    });
  }
  function collect(body,matchCase,word,mode=terms.value) {
    if (!mode) return transcriptMatches(body,searchPattern(matchCase,word));
    const tokens=mode==="row" ? conversationSearchTerms(input.value) :
      input.value.trim().split(/\s+/).filter(Boolean);
    const patterns=tokens.map(term=>searchPattern(matchCase,word,term));
    return groupedTextMatches(body,patterns,mode==="row");
  }
  const list=by("transcriptResults"), loadPage=by("transcriptLoadPage"), pageInfo=by("transcriptResultPage");
  const pageBack=by("transcriptPageBack"), pageNext=by("transcriptPageNext");
  const bodies=".turn-body,.sent-attachment summary,.sent-attachment pre,.work-body .work-file,.work-command code,.work-command > .work-exit,.work-body .work-output";
  const draft=createPromptFind(by,pastes,links), expand=by("expandPrompt");
  const expanded=()=>expand.getAttribute("aria-expanded")==="true";
  new MutationObserver(()=>{
    if (!expanded()) draft.close(false);
    else if (!panel.hidden) close(false);
  }).observe(expand,{attributes:true,attributeFilter:["aria-expanded"]});
  let cache=new WeakMap();
  let groups=[], total=0, selected=-1, step=0, timer, error="", opener, originAnchor;
  const pageSize=40;
  let listStart=0;
  const groupAt=index=>groups.find(group=>index>=group.first && index<group.first+group.offsets.length);
  function kind(body) {
    if (body.closest(".turn-work,.sent-attachment")) return "work";
    return body.closest("article")?.dataset.role || "assistant";
  }
  const compact=by("transcriptCompact"), returnHit=by("transcriptReturnHit");
  returnHit.onclick=()=>{ if (selected>=0) show(selected,true); };
  function oneLine(active) {
    drawer.classList.toggle("one-line",active);
    compact.textContent=active ? "All rows" : "One row";
    compact.setAttribute("aria-pressed",String(active));
  }
  const shortWindow=window.matchMedia("(max-height:660px)");
  let automaticCompact=false, keepAllRows=false;
  compact.onclick=()=>{
    automaticCompact=false;
    oneLine(!drawer.classList.contains("one-line"));
    // Resizing between two short windows must respect an explicit All rows choice.
    keepAllRows=shortWindow.matches && !drawer.classList.contains("one-line");
    markSelected();
  };
  function searchPattern(matchCase,word,value=input.value) {
    const boundary="[\\p{L}\\p{M}\\p{N}_]";
    const term=conversationLiteralSource(value,numbers.checked);
    return new RegExp(word ? "(?<!"+boundary+")"+term+"(?!"+boundary+")" : term,matchCase ? "gu" : "giu");
  }
  const recovery=by("transcriptRecovery");
  function alternatives() {
    if (!input.value || error || pages().length) return;
    if (!terms.value && input.value.trim() && input.value.trim()!==input.value) {
      let count=0;
      const pattern=searchPattern(exact.checked,whole.checked,input.value.trim());
      for (const body of chat.querySelectorAll(bodies)) if (role.value==="all" || kind(body)===role.value)
        for (const group of transcriptMatches(body,pattern)) count+=group.offsets.length;
      if (count) {
        const trim=document.createElement("button");
        trim.type="button";
        trim.className="relax-find";
        trim.textContent="Trim spaces · "+count+(count===1 ? " match" : " matches");
        trim.onclick=()=>{input.value=input.value.trim();input.oninput();input.focus();};
        list.append(trim);
      }
    }
    const relax=(label,matchCase,word,scope=role.value,mode=terms.value)=>{
      let count=mode==="turn" ? findTurns(matchCase,word,scope).length : 0;
      if (mode!=="turn") for (const body of chat.querySelectorAll(bodies)) {
        if (scope!=="all" && scope!==kind(body)) continue;
        for (const group of collect(body,matchCase,word,mode)) count+=group.offsets.length;
      }
      if (!count) return;
      const button=document.createElement("button");
      button.type="button";
      button.className="relax-find";
      button.textContent=label+" · "+count+(count===1 ? " match" : " matches");
      button.onclick=()=>{
        role.value=scope;
        terms.value=mode;
        exact.checked=matchCase;
        whole.checked=word;
        exact.onchange();
        input.focus();
      };
      list.append(button);
    };
    if (exact.checked) relax("Ignore case",false,whole.checked);
    if (terms.value==="row") relax("Search messages",exact.checked,whole.checked,role.value,"message");
    if (terms.value==="message" && role.value==="all") relax("Search entire turn",exact.checked,whole.checked,"all","turn");
    if (role.value==="work") {
      const button=document.createElement("button");
      button.type="button";
      button.className="relax-find";
      button.textContent="Search recorded changes";
      button.onclick=()=>panel.dispatchEvent(new CustomEvent("searchRecordedChanges",{
        detail:{patchText:input.value,sensitive:exact.checked,word:whole.checked,terms:terms.value!==""}
      }));
      list.append(button);
    }
    if (!terms.value && /\s/u.test(input.value.trim()))
      relax("Try all words",exact.checked,whole.checked,role.value,"message");
    if (role.value!=="all") for (const option of role.options) {
      if (option.value!=="all" && option.value!==role.value)
        relax("Show in "+option.textContent,exact.checked,whole.checked,option.value);
    }
    if (whole.checked) relax("Match partial words",exact.checked,false);
    if (exact.checked && whole.checked && !list.childElementCount) relax("Ignore case and match partial words",false,false);
    if (!list.childElementCount && role.value!=="all" && (exact.checked || whole.checked)) {
      for (const option of role.options) {
        if (option.value==="all" || option.value===role.value) continue;
        const label="Show in "+option.textContent;
        const before=list.childElementCount;
        if (exact.checked) relax(label+" · ignore case",false,whole.checked,option.value);
        if (whole.checked) relax(label+" · partial words",exact.checked,false,option.value);
        if (exact.checked && whole.checked && before===list.childElementCount)
          relax(label+" · ignore case and partial words",false,false,option.value);
      }
    }
  }
  function turnExcerpts(group,row,container,index) {
    const excerpts=new Map();
    for (const part of group.parts) {
      const who=terms.value==="row" ? part.block.closest("td") : kind(part.block);
      if (!excerpts.has(who)) excerpts.set(who,part);
    }
    for (const [who,part] of [...excerpts].sort(([a],[b])=>["user","assistant","work"].indexOf(a)-["user","assistant","work"].indexOf(b))) {
      const primary=part.block===group.block;
      const entry=primary ? row : document.createElement("button");
      const source=document.createElement("small"), excerpt=document.createElement("span");
      const text=part.nodes.map(node=>node.data).join(""), at=part.offsets[0];
      entry.dataset.excerpt=index;
      const column=who.closest?.("table")?.tHead?.rows[0].cells[who.cellIndex];
      source.textContent=(column ?
        who.parentElement.cells[0].textContent.slice(0,24)+" · "+column.textContent :
        {user:"You",assistant:"Reply",work:"Work"}[who]);
      const termEnds=group.parts.filter(other=>part.block===other.block).map(other=>other.offsets[0]+other.lengths[0]);
      const start=Math.max(0,at-13), end=Math.min(text.length,Math.max(at+part.lengths[0],...termEnds)+18);
      let cursor=start;
      const ranges=[];
      for (const other of group.parts) if (part.block===other.block) {
        for (let j=0;j<other.offsets.length && other.offsets[j]<end;j++)
          if (other.offsets[j]>=start) ranges.push([other.offsets[j],other.lengths[j]]);
      }
      if (start) excerpt.append("…");
      for (const [offset,length] of ranges.sort((a,b)=>a[0]-b[0] || b[1]-a[1])) {
        if (offset<cursor) continue;
        const mark=document.createElement("mark");
        mark.textContent=text.slice(offset,offset+length);
        excerpt.append(offset-cursor>32 ? text.slice(cursor,cursor+7)+" … "+text.slice(offset-8,offset) : text.slice(cursor,offset),mark);
        cursor=offset+length;
      }
      excerpt.append(text.slice(cursor,end),end<text.length ? "…" : "");
      entry.type="button";
      entry.title=source.textContent+" · "+excerpt.textContent;
      entry.replaceChildren(source,excerpt);
      if (!primary) {
        entry.className="turn-excerpt";
        entry.onclick=()=>{
          row.click();
          if (!chat.contains(part.block)) return;
          const range=renderedTextRange(part,at,part.lengths[0]);
          CSS.highlights.set("transcript-current",new Highlight(range));
          revealTranscriptMatch(chat,part,range);
        };
      }
      container.append(entry);
    }
  }
  function drawList(start) {
    recovery.replaceChildren();
    recovery.hidden=true;
    if (drawer.hidden && total) return;
    const active=list.contains(document.activeElement) && document.activeElement.dataset.index;
    listStart=Math.max(0,start);
    const end=Math.min(total,listStart+pageSize);
    list.replaceChildren();
    pageBack.hidden=pageNext.hidden=total<=pageSize;
    pageBack.disabled=!listStart;
    pageNext.disabled=end===total;
    pageInfo.textContent=total>pageSize ? (listStart+1)+"–"+end+" of "+total : "";
    returnHit.hidden=true;
    priorGroup.hidden=nextGroup.hidden=true;
    collapse.hidden=true;
    compact.hidden=total<2;
    if (compact.hidden) oneLine(false);
    if (!total) {
      if (!input.value) list.textContent="Type a search above to see matches by turn.";
      else alternatives();
      if (drawer.hidden && list.childElementCount) {
        recovery.hidden=false;
        recovery.append(list.firstElementChild);
        if (list.childElementCount) {
          const more=document.createElement("button");
          more.type="button";
          more.textContent="More options ("+list.childElementCount+")";
          more.onclick=()=>showList(true);
          recovery.append(more);
        }
      }
      return;
    }
    // Keep the list bounded even when a short query matches thousands of
    // occurrences in one log. Use the same offsets as the in-chat highlights.
    const turns=new Map(), partial=pages().length;
    let turn, count=0;
    for (const article of chat.querySelectorAll("article.chat-turn")) {
      if (!turn || article.dataset.role==="user" || article.previousElementSibling?.classList.contains("history-gap")) {
        const index=Number(article.dataset.messageIndex);
        turn={label:partial && Number.isSafeInteger(index) ? "Msg "+(index+1) : "Turn "+(++count)};
      }
      turns.set(article,turn);
    }
    let last, container;
    const repeated=new Map(), commands=new Map();
    for (const group of groups) {
      if (group.first>=end) break;
      if (group.first+group.offsets.length<=listStart) continue;
      const article=group.block.closest("article"), current=turns.get(article);
      if (!container || last!==current) {
        last=current;
        container=document.createElement("div");
        const label=document.createElement("strong");
        label.textContent=(terms.value==="turn" ? (group.first+1)+" · " : "")+(current?.label || "Chat");
        container.setAttribute("role","group");
        container.setAttribute("aria-label",label.textContent);
        container.append(label);
        list.append(container);
      }
      const text=group.nodes.map(node=>node.data).join("");
      const log=group.block.closest(".work-output");
      const what=log?.dataset.source || {user:"You",assistant:"Reply",work:"Work"}[kind(group.block)];
      for (let i=Math.max(listStart-group.first,0); i<group.offsets.length && group.first+i<end; i++) {
        const index=group.first+i;
        const offset=group.offsets[i], after=offset+(group.lengths?.[i] ?? input.value.length);
        const row=document.createElement("button"), source=document.createElement("small");
        const excerpt=document.createElement("span"), mark=document.createElement("mark");
        row.type="button";
        row.dataset.index=index;
        source.textContent=(index+1)+" · "+what;
        mark.textContent=text.slice(offset,after);
        excerpt.append(offset>36 ? "…" : "",text.slice(Math.max(0,offset-36),offset),mark,
          text.slice(after,after+90),after+90<text.length ? "…" : "");
        row.title=(log ? what+" · " : "")+excerpt.textContent;
        row.append(source,excerpt);
        row.onclick=()=>{
          if (!group.block.isConnected) return;
          step=0;
          let target=index;
          if (timer!==undefined) {
            clearTimeout(timer);
            refresh();
            const current=groups.find(item=>item.block===group.block && item.offsets.includes(offset));
            if (!current) return;
            target=current.first+current.offsets.indexOf(offset);
          }
          // Reclaim the space before revealing the range so the hit lands in
          // the resized transcript. Leave Enter and Shift+Enter on the query.
          if (window.matchMedia("(max-width:760px), (max-height:600px)").matches) {
            listPosition=position(target);
            setDrawer(false);
            input.focus({preventScroll:true});
          }
          show(target,true);
          update();
        };
        if (terms.value==="turn" || terms.value==="row") {
          turnExcerpts(group,row,container,index);
          continue;
        }
        if (log && role.value==="work") {
          if (!commands.has(log)) commands.set(log,{label:what,rows:[]});
          commands.get(log).rows.push(row);
        }
        container.append(row);
        // The same sentence can contain several distinct hits. Collapse only
        // identical excerpts with the highlight in the same position.
        const key=JSON.stringify([what,excerpt.textContent,Math.min(offset,36),log ? index : null]);
        if (!repeated.has(key)) repeated.set(key,[]);
        repeated.get(key).push(row);
      }
    }
    // Preserve all offsets and the original turn order for highlighting,
    // keyboard navigation and paging, even when snippets are collapsed.
    for (const items of repeated.values()) {
      if (items.length<2) continue;
      const button=document.createElement("button");
      button.type="button";
      button.className="repeat-hits";
      items[0].after(button);
      function expand(open) {
        const hidden=items.slice(1).filter(row=>Number(row.dataset.index)!==selected).length;
        button.textContent=open ? "Collapse "+items.length+" occurrences" : "Show "+hidden+" more";
        button.hidden=!open && !hidden;
        button.setAttribute("aria-expanded",String(open));
        for (const item of items.slice(1)) {
          item.hidden=!open && Number(item.dataset.index)!==selected;
          const group=item.parentElement;
          group.hidden=!group.querySelector("button[data-index]:not([hidden])");
        }
      }
      button.onclick=()=>expand(button.getAttribute("aria-expanded")!=="true");
      button.keepCurrent=()=>{if (button.getAttribute("aria-expanded")==="false") expand(false);};
      for (const row of items.slice(1)) row.reveal=()=>expand(true);
      expand(false);
    }
    // Fold whole neighboring results only. The underlying ranges, active
    // occurrence and order remain available to keyboard navigation.
    if (terms.value==="turn") {
      const runs=[];
      for (const section of list.children) {
        const key=JSON.stringify(Array.from(section.querySelectorAll("button"),button=>button.textContent));
        if (runs.at(-1)?.key!==key) runs.push({key,sections:[]});
        runs.at(-1).sections.push(section);
      }
      for (const {sections} of runs) {
        if (sections.length<2) continue;
        collapse.hidden=false;
        if (!groupRepeats) continue;
        const button=document.createElement("button");
        button.className="repeat-hits";
        button.type="button";
        const start=Number(sections[0].querySelector("[data-index]").dataset.index)+1;
        const sources=sections.map(section=>{
          const group=groupAt(Number(section.querySelector("[data-index]").dataset.index));
          return Array.from(new Set(group.parts.map(part=>part.block)),block=>block.textContent).join("\n");
        });
        const same=sources.every(source=>source===sources[0]);
        const prefix=value=>value.split(/[·\n]/,1)[0].trim().slice(0,26);
        const range=!same && prefix(sources[0])!==prefix(sources.at(-1)) ?
          " · "+prefix(sources[0])+" → "+prefix(sources.at(-1)) : "";
        const expand=open=>{
          button.textContent=(open ? "Collapse " : "Expand ")+(same ? "identical results" : "Same excerpt")+
            " · "+start+"–"+(start+sections.length-1)+range;
          button.setAttribute("aria-expanded",String(open));
          for (const section of sections.slice(1)) section.hidden=!open;
        };
        button.onclick=()=>expand(button.getAttribute("aria-expanded")==="false");
        for (const section of sections.slice(1)) section.querySelector("[data-index]").reveal=()=>expand(true);
        sections[0].append(button);
        expand(false);
      }
      priorGroup.hidden=nextGroup.hidden=!groupRepeats || total<2;
      collapse.setAttribute("aria-pressed",String(groupRepeats));
      collapse.textContent=groupRepeats ? "Expand repeats" : "Group repeats";
    }
    const clusters=[...commands.values()];
    for (const [j,{label,rows}] of clusters.entries()) {
      const button=document.createElement("button");
      button.className="find-command";
      button.type="button";
      const fold=collapsed=>{
        button.textContent=(collapsed ? "▸ " : "▾ ")+label+" · "+rows.length+(rows.length===1 ? " hit" : " hits");
        button.setAttribute("aria-expanded",String(!collapsed));
        for (const row of rows) row.hidden=collapsed;
      };
      button.onclick=()=>fold(button.getAttribute("aria-expanded")==="true");
      for (const row of rows) row.reveal=()=>fold(false);
      rows[0].before(button);
      fold(false);
      if (clusters.length>1) {
        const jump=document.createElement("button");
        jump.type="button";
        jump.textContent="Next command";
        jump.className="find-command";
        jump.onclick=()=>clusters[(j+1)%clusters.length].rows[0].click();
        button.after(jump);
      }
    }
    if (active) list.querySelector('[data-index="'+active+'"]')?.focus({preventScroll:true});
    drawer.scrollTop=0;
    markSelected();
  }
  function markSelected() {
    if (drawer.hidden) return;
    list.querySelector("[aria-current]")?.removeAttribute("aria-current");
    for (const button of list.querySelectorAll(".repeat-hits")) button.keepCurrent?.();
    const row=list.querySelector('[data-index="'+selected+'"]');
    list.querySelector("[data-compact-row]")?.removeAttribute("data-compact-row");
    (row || list.querySelector("button[data-index]:not([hidden])"))?.setAttribute("data-compact-row","");
    returnHit.hidden=!!row || selected<0;
    returnHit.textContent="Return to hit "+(selected+1);
    const pair=Array.from(list.querySelectorAll('[data-excerpt="'+selected+'"]'));
    const swap=by("switchFindExcerpt");
    swap.hidden=pair.length<2 || !drawer.classList.contains("one-line");
    swap.onclick=()=>{
      const active=list.querySelector("[data-compact-row]");
      const target=pair[(pair.indexOf(active)+1)%pair.length];
      active?.removeAttribute("data-compact-row");
      target.setAttribute("data-compact-row","");
    };
    if (!row) return;
    if (row.hidden || row.parentElement.hidden) row.reveal();
    row.setAttribute("aria-current","true");
    const box=row.getBoundingClientRect(), top=role.parentElement.getBoundingClientRect().bottom;
    const bottom=drawer.getBoundingClientRect().bottom;
    if (pair.length>1 && swap.hidden) {
      const first=pair[0].getBoundingClientRect(), last=pair.at(-1).getBoundingClientRect();
      if (last.bottom-first.top+4<=bottom-top) {
        box.height=last.bottom-first.top;
        box.y=first.top;
      }
    }
    if (box.top<top) drawer.scrollTop+=box.top-top-2;
    else if (box.bottom>bottom) drawer.scrollTop+=box.bottom-bottom+2;
  }
  function show(index, reveal) {
    by("returnToFindResult").hidden=true;
    selected=index;
    CSS.highlights.delete("transcript-current");
    const group=groupAt(index);
    if (!group) return;
    const range=renderedTextRange(group,group.offsets[index-group.first],group.lengths?.[index-group.first] ?? input.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("transcript-current",current);
    chat.dispatchEvent(new Event("find-row"));
    if (reveal) {
      if (!drawer.hidden && (index<listStart || index>=listStart+pageSize)) drawList(index-index%pageSize);
      else markSelected();
      const top=chat.scrollTop;
      revealTranscriptMatch(chat,group,range);
      if (terms.value==="turn" && group.parts?.length) {
        const blocks=[...new Set(group.parts.map(part=>part.block.closest(".turn-body") || part.block))];
        const fit=()=>{
          if (selected!==index || !blocks.every(block=>block.isConnected)) return;
          const boxes=blocks.map(block=>block.getBoundingClientRect()).filter(box=>box.height);
          const start=Math.min(...boxes.map(box=>box.top)), end=Math.max(...boxes.map(box=>box.bottom));
          if (boxes.length && end-start<=chat.clientHeight)
            chat.scrollTop+=start-chat.getBoundingClientRect().top-(chat.clientHeight-(end-start))/2;
        };
        requestAnimationFrame(fit);
      }
      if (originAnchor && chat.scrollTop!==top) {
        offerReturn(originAnchor);
        originAnchor=undefined;
      }
    }
  }
  function pages() {
    return [earlier,...chat.querySelectorAll(".history-gap")].filter(button=>!button.hidden);
  }
  function update() {
    const gaps=pages();
    if (terms.value==="turn" && role.value!=="all")
      announce("Entire turn · At least one term in "+role.selectedOptions[0].textContent+". Choose All text to relax.");
    else if (terms.value==="row") announce('Keep phrases together with "quotes".');
    else if (/^Entire turn ·|^Keep phrases/.test(notice.textContent)) announce();
    const order=by("findReadingOrder");
    const article=total && groupAt(selected)?.block.closest("article");
    order.toggleAttribute("data-source-turn",terms.value==="turn");
    order.hidden=!article || (terms.value!=="turn" && by("chatSearchNavigation").hidden && drawer.hidden);
    if (!order.hidden) {
      const current=Number(article.dataset.messageIndex);
      const turn=Array.from(chat.querySelectorAll('article[data-role="user"]')).filter(el=>Number(el.dataset.messageIndex)<=current).length;
      order.textContent=(terms.value==="turn" ? "" : "Find · reading order · ")+(gaps.length ? "Message "+(current+1) : "Turn "+turn);
      order.setAttribute("role","status");
    }
    const available=!!input.value && (total>1 || gaps.length>0);
    previous.disabled=next.disabled=!available;
    loadPage.hidden=!input.value || !gaps.length;
    loadPage.disabled=!by("cancel").hidden || gaps.at(-1)?.disabled || gaps.at(-1)?.getAttribute("aria-busy")==="true";
    status.disabled=!total;
    const options=conversationAlternatives(input.value);
    const parts=options?.filter((choice,i)=>options.findIndex(other=>exact.checked ? choice===other :
      choice.toLowerCase()===other.toLowerCase())===i);
    either.hidden=!parts || parts.length<2;
    if (parts) either.textContent=previousMode===undefined ? "Search either “"+parts.join("” or “")+"”" : "Use literal “"+input.value+"”";
    quote.hidden=!article || !article.dataset.messageIndex;
    status.textContent=error || (!input.value ? "" : total ? (terms.value==="turn" ? "Match " : "")+(selected+1)+" of "+total+(gaps.length ? " in loaded messages" : "") :
      gaps.length ? "Searching earlier messages…" : terms.value==="row" && !chat.querySelector(".turn-body tbody td") ?
        "No tables in this chat" : "No matches");
  }
  function advance() {
    const gaps=pages();
    const target=total ? (selected+step+total)%total : -1;
    let page;
    if (!total) page=gaps.at(-1);
    else if (step) {
      const from=groupAt(selected).block, to=groupAt(target).block;
      const wraps=step>0 ? target<=selected : target>=selected;
      // Traverse a pending history gap before jumping across it or wrapping.
      page=gaps.find(button=>{
        const side=step>0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
        const after=Boolean(from.compareDocumentPosition(button)&side);
        const before=Boolean(button.compareDocumentPosition(to)&side);
        return wraps ? after || before : after && before;
      });
    }
    if (page && !error) {
      if (!by("cancel").hidden) {
        status.textContent="Earlier messages are available when the turn finishes.";
        return;
      }
      if (!page.disabled && page.getAttribute("aria-busy")!=="true") page.click();
    } else if (step && target>=0) {
      if (total>1 && !gaps.length && (step>0 ? target<selected : target>selected))
        announce(step>0 ? "Wrapped to start" : "Wrapped to end",true);
      else announce();
      step=0;
      show(target,true); update();
    }
  }
  function refresh(projectHit) {
    timer=undefined;
    // A modal table owns the highlights until its wrapper returns to the chat.
    if (panel.hidden || chat.querySelector(".expanded-table[open]")) return;
    const old=projectHit || groupAt(selected), offset=projectHit?.offset ?? old?.offsets[selected-old.first];
    groups=[]; total=0;
    if (input.value && terms.value==="turn") {
      groups=findTurns(exact.checked,whole.checked,role.value);
      for (const group of groups) group.first=total++;
    } else if (input.value) {
      for (const body of chat.querySelectorAll(bodies)) {
        if (role.value!=="all" && role.value!==kind(body)) continue;
        if (!cache.has(body)) cache.set(body,collect(body,exact.checked,whole.checked));
        for (const group of cache.get(body)) {
          group.first=total; total+=group.offsets.length;
          groups.push(group);
        }
      }
    }
    const same=old && groups.find(group=>group.block===old.block && group.offsets.includes(offset));
    const highlights=transcriptHighlights(groups,input.value.length);
    CSS.highlights.set("transcript-results",highlights);
    show(same ? same.first+same.offsets.indexOf(offset) : total ? 0 : -1,!same);
    update();
    drawList(selected-selected%pageSize);
    if (input.value && (!total || step)) advance();
  }
  function queueRefresh(delay=0) {
    clearTimeout(timer);
    timer=setTimeout(refresh,delay);
  }
  const observer=new MutationObserver(records=>{
    for (const {target} of records) {
      const element=target.nodeType===Node.TEXT_NODE ? target.parentElement : target;
      const body=element?.closest(bodies);
      if (body) cache.delete(body);
    }
    queueRefresh();
  });
  function close(restoreFocus=true) {
    draft.close(restoreFocus);
    if (panel.hidden) return;
    if (openKey) {
      history.delete(openKey);
      if (input.value) history.set(openKey,position(selected));
      if (history.size>40) history.delete(history.keys().next().value);
    }
    terms.value="";
    previousMode=undefined;
    groupRepeats=false;
    by("returnToFindResult").hidden=recovery.hidden=go.hidden=goHint.hidden=true;
    status.hidden=false;
    panel.hidden=true; observer.disconnect(); clearTimeout(timer);
    listPosition=undefined;
    automaticCompact=keepAllRows=false;
    oneLine(false);
    role.value="all";
    exact.checked=whole.checked=numbers.checked=false;
    announce();
    setDrawer(false);
    cache=new WeakMap(); input.value=error=""; groups=[]; total=step=0; selected=-1;
    CSS.highlights.delete("transcript-results"); CSS.highlights.delete("transcript-current");
    chat.dispatchEvent(new Event("find-row"));
    if (restoreFocus) (opener?.isConnected ? opener : chat).focus({preventScroll:true});
  }
  function open(origin) {
    if (panel.hidden) {
      opener=origin;
      originAnchor=readingAnchor();
      panel.hidden=false;
      observer.observe(chat,{childList:true,subtree:true,characterData:true});
      observer.observe(earlier,{attributes:true,attributeFilter:["hidden","disabled"]});
      const hit=chat.projectMatch;
      openKey=by("sessions").value;
      const saved=history.get(openKey);
      if (hit && chat.contains(hit.range.startContainer) && !by("chatSearchNavigation").hidden) {
        input.value=hit.query;
        terms.value=hit.matchIn==="turn" ? "turn" : hit.flags?.sameRow ? "row" :
          (hit.flags?.allWords || hit.flags?.messageWords) ? "message" : "";
        role.value=["user","assistant","work"].includes(hit.matchIn) ? hit.matchIn : "all";
        whole.checked=!!hit.flags?.wholeWord;
        exact.checked=!!hit.flags?.matchCase;
        numbers.checked=!!hit.flags?.exactNumbers;
        setDrawer(false);
        refresh(hit);
      } else if (saved) {
        input.value=saved.query;
        terms.value=saved.terms;
        previousMode=saved.previousMode;
        role.value=saved.role;
        whole.checked=saved.word;
        exact.checked=saved.exact;
        numbers.checked=!!saved.numbers;
        setDrawer(false);
        refresh();
        if (saved.index>=0 && saved.index<total) show(saved.index,true);
        update();
      } else update();
    }
    input.focus(); input.select();
  }
  function move(direction) {
    if (!input.value) return;
    error=""; step=direction;
    if (timer!==undefined) { clearTimeout(timer); refresh(); }
    else advance();
  }
  input.oninput=()=>{
    if (previousMode!==undefined) terms.value=previousMode;
    previousMode=undefined;
    either.hidden=quote.hidden=true;
    announce(input.value && !input.value.trim() ? "Whitespace · "+input.value.length+" characters" : "");
    cache=new WeakMap(); step=0; selected=-1; groups=[]; total=0; error="";
    list.replaceChildren();
    CSS.highlights.delete("transcript-current"); CSS.highlights.delete("transcript-results");
    chat.dispatchEvent(new Event("find-row"));
    status.textContent=input.value ? "Searching…" : "";
    queueRefresh(120);
  };
  function setDrawer(open) {
    drawer.hidden=!open;
    toggle.setAttribute("aria-expanded",String(open));
    const filter=[terms.value && terms.selectedOptions[0].textContent,role.value!=="all" && role.selectedOptions[0].textContent,exact.checked && "Aa",whole.checked && "Word", numbers.checked && "123"]
      .filter(Boolean).map(tag=>" · "+tag).join("");
    toggle.textContent=open ? "Hide matches" : "Show matches"+filter;
    if (!open) list.replaceChildren();
  }
  function position(index) {
    return {query:input.value,role:role.value,index,terms:terms.value,previousMode,word:whole.checked,exact:exact.checked,numbers:numbers.checked,start:listStart,
      scroll:drawer.scrollTop,compact:drawer.classList.contains("one-line")};
  }
  function showList(open) {
    if (!open) listPosition=position(selected);
    setDrawer(open);
    clearTimeout(timer);
    step=0;
    refresh();
    if (selected>=0) show(selected,true);
    if (open && listPosition?.query===input.value && listPosition.role===role.value && listPosition.index===selected &&
        listPosition.word===whole.checked && listPosition.exact===exact.checked && listPosition.start<total) {
      oneLine(listPosition.compact);
      drawList(listPosition.start);
      drawer.scrollTop=listPosition.scroll;
    }
    if (open) listPosition=undefined;
  }
  const go=by("transcriptGo"), goHint=by("transcriptGoHint");
  function exitJump() {
    go.hidden=goHint.hidden=true;
    status.hidden=false;
  }
  status.onclick=()=>{
    if (!total) return;
    go.value=String(selected+1);
    goHint.textContent="Result 1–"+total+" or T + turn number";
    status.hidden=true;
    go.hidden=goHint.hidden=false;
    go.focus();
    go.select();
  };
  go.onblur=event=>{if (!goHint.contains(event.relatedTarget)) exitJump();};
  goHint.onfocusout=event=>{if (event.relatedTarget!==go && !goHint.contains(event.relatedTarget)) exitJump();};
  go.onkeydown=event=>{
    if (!["Escape","Enter"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key==="Enter") {
      const turn=/^t\s*(\d+)$/i.exec(go.value.trim());
      if (turn) {
        const target=chat.querySelectorAll('article[data-role="user"]')[Number(turn[1])-1];
        if (!target || pages().length) {
          const count=chat.querySelectorAll('article[data-role="user"]').length;
          goHint.textContent=pages().length ? "Load earlier messages to use turn numbers" :
            count ? "Turn not found · T1–T"+count : "No turns yet";
          if (count && !pages().length) for (const [label,n] of [["First",1],["Last",count]]) {
            const jump=document.createElement("button");
            jump.type="button";
            jump.textContent=label;
            jump.onclick=()=>{
              go.value="T"+n;
              go.focus();
              go.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}));
            };
            goHint.append(jump);
          }
          go.select();
          return;
        }
        const back=by("returnToFindResult");
        back.hidden=false;
        back.textContent="Turn "+turn[1]+" · Back to result "+(selected+1);
        back.onclick=()=>{show(selected,true);input.focus();};
        input.focus();
        target.scrollIntoView({block:"start"});
        return;
      }
      const value=Number(go.value);
      if (!Number.isInteger(value) || value<1 || value>total) {
        goHint.textContent="Enter a result number from 1 to "+total;
        go.select();
        return;
      }
      show(value-1,true);
      update();
    }
    input.focus();
  };
  toggle.onclick=()=>showList(drawer.hidden);
  numbers.onchange=exact.onchange=whole.onchange=role.onchange=terms.onchange=()=>{
    if (terms.value!=="turn") previousMode=undefined;
    setDrawer(!drawer.hidden);
    cache=new WeakMap();
    clearTimeout(timer);
    step=0; error="";
    refresh();
  };
  loadPage.onclick=()=>{
    error="";
    pages().at(-1)?.click();
  };
  let resizeFrame;
  window.addEventListener("resize",()=>{
    if (!shortWindow.matches) keepAllRows=false;
    if (panel.hidden || drawer.hidden) return;
    cancelAnimationFrame(resizeFrame);
    resizeFrame=requestAnimationFrame(()=>{
      if (panel.hidden || drawer.hidden || chat.querySelector(".expanded-table[open]")) return;
      if (shortWindow.matches && !keepAllRows && total>3 && !drawer.classList.contains("one-line")) {
        automaticCompact=true;
        oneLine(true);
      } else if (!shortWindow.matches && automaticCompact) {
        automaticCompact=false;
        oneLine(false);
      }
      markSelected();
      const group=groupAt(selected);
      if (group && chat.contains(group.block) && group.nodes.every(node=>node.isConnected)) show(selected,true);
    });
  });
  pageBack.onclick=()=>drawList(listStart-pageSize);
  pageNext.onclick=()=>drawList(listStart+pageSize);
  input.onkeydown=event=>{
    if (drawer.hidden || event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key!=="ArrowDown" && event.key!=="ArrowUp") return;
    event.preventDefault();
    move(event.key==="ArrowDown" ? 1 : -1);
  };
  list.onkeydown=event=>{
    if (!["ArrowDown","ArrowUp"].includes(event.key) || event.isComposing || event.defaultPrevented) return;
    if (!event.target.hasAttribute("data-index")) return;
    const index=Number(event.target.dataset.index)+(event.key==="ArrowDown" ? 1 : -1);
    if (!(index>=0 && index<total)) return;
    event.preventDefault();
    if (index<listStart || index>=listStart+pageSize) drawList(index-index%pageSize);
    const row=list.querySelector('[data-index="'+index+'"]');
    if (row.hidden || row.parentElement.hidden) row.reveal();
    if (drawer.classList.contains("one-line")) {
      list.querySelector("[data-compact-row]")?.removeAttribute("data-compact-row");
      row.setAttribute("data-compact-row","");
    }
    row.focus();
  };
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  by("transcriptFindClose").onclick=()=>close();
  by("findInConversation").onclick=()=>{
    by("conversationActionsMenu").hidePopover();
    if (expanded()) expand.click();
    open(by("conversationActionsToggle"));
  };
  by("prompt").addEventListener("find-current-draft",()=>{
    if (!expanded()) expand.click();
    draft.open(false,false);
  });
  document.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], :popover-open")) return;
    const replace=(expanded() || event.target===by("prompt")) && event.key.toLowerCase()==="h";
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key.toLowerCase()==="f" || replace) &&
        (event.target===document.body || event.target.closest(".transcript-pane,#composer,#promptFind"))) {
      event.preventDefault();
      if (expanded() || replace) draft.open(replace,!expanded());
      else open(event.target);
    } else if (!drawer.hidden && drawer.contains(event.target) && event.key==="Escape") {
      event.preventDefault(); showList(false); input.focus();
    } else if (!panel.hidden && panel.contains(event.target) && event.key==="Escape") {
      event.preventDefault(); close();
    } else if (event.target===input && event.key==="Enter" && event.altKey && !drawer.hidden && !nextGroup.hidden) {
      event.preventDefault(); distinct(event.shiftKey ? -1 : 1);
    } else if (event.target===input && event.key==="Enter" || !panel.hidden && event.key==="F3" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); move(event.shiftKey ? -1 : 1);
    }
  });
  return {close,failed(message) { error=message; step=0; if (!panel.hidden) update(); }};
}
