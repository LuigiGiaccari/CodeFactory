// The engine's change ranges are zero-based, with exclusive ends. Keep the two
// line counters independent so context links still work after an insertion.
function fileComparisonRows({before,after,changes,beforeRange,afterRange},expanded=new Set(),query="") {
  const rows=[], differences=[], matches=[];
  const oldOffset=(beforeRange?.startLine ?? 1)-1, newOffset=(afterRange?.startLine ?? 1)-1;
  let old=0, next=0, added=0, removed=0;
  function line() {
    rows.push({kind:"context",text:before[old],before:oldOffset+(++old),after:newOffset+(++next)});
  }
  function context(end,tail=false) {
    if (end-old>(tail ? 2 : 4)) {
      if (old || next) for (let i=0;i<2;i++) line();
      const skip=end-old-(tail ? 0 : 2);
      const expandedHere=expanded.has(old);
      const found=query && before.slice(old,old+skip).some(text=>text.toLowerCase().includes(query));
      rows.push({kind:"gap",text:skip+" unchanged "+(skip===1?"line":"lines"),start:old,opposite:next,expanded:!!(expandedHere||found),found:!!found});
      if (!expandedHere && !found) {old+=skip;next+=skip;}
    }
    while (old<end) line();
  }
  for (const change of changes) {
    context(change.oldStart);
    differences.push(rows.length);
    while (old<change.oldEnd) rows.push({kind:"remove",text:before[old],before:oldOffset+(++old)});
    while (next<change.newEnd) rows.push({kind:"add",text:after[next],after:newOffset+(++next)});
    removed+=change.oldEnd-change.oldStart;
    added+=change.newEnd-change.newStart;
  }
  if (changes.length) context(before.length,true);
  if (query) rows.forEach((row,index)=>{
    if (row.kind==="gap") return;
    const at=row.text.toLowerCase().indexOf(query);
    if (at>=0) {row.match=at; matches.push(index);}
  });
  return {rows,added,removed,differences,matches};
}

// Anchor a comparison to the line of the actual file, even when it switches sides.
function comparisonAnchor(view,position,swapped) {
  const side=swapped ? (position.side==="before" ? "after" : "before") : position.side;
  const found=view.matches.length>0;
  let best, distance=Infinity;
  const candidates=position.matched && found ? view.matches : view.rows.map((_,i)=>i);
  for (const index of candidates) {
    const line=view.rows[index][side];
    if (line===undefined) continue;
    const gap=Math.abs(line-position.line);
    if (gap<distance) { best=index;distance=gap; }
    if (!gap) break;
  }
  const index=best ?? candidates[0];
  return {index,match:Math.max(0,view.matches.indexOf(index)),missing:position.matched && (!found || distance>0)};
}

function createFileComparison(by,compare,open,errorText) {
  const button=by("sideCompareFile"), dialog=by("fileCompareDialog"), base=by("fileCompareBase");
  const status=by("fileCompareStatus"), diff=by("fileCompareDiff"), pages=by("fileComparePages");
  const previous=by("fileComparePrevious"), next=by("fileCompareNext"), pageSize=160;
  const back=by("backToComparison"), ranges=by("fileCompareRanges"), form=by("fileCompareRangeForm");
  const query=by("fileCompareQuery"), navigation=by("fileCompareNavigation");
  const previousChange=by("fileComparePreviousChange"), nextChange=by("fileCompareNextChange");
  const previousMatch=by("fileComparePreviousMatch"), nextMatch=by("fileCompareNextMatch");
  const label=item=>(item.repositoryLabel || by("sideFileWorkspace").dataset.primaryLabel || ".")+" / "+item.path;
  const ref=(item,range)=>({path:item.path,repository:item.repository || "",range});
  const fields=["Before","After"].map(side=>[by("fileCompare"+side+"Start"),by("fileCompare"+side+"End")]);
  const link=by("fileCompareLink"), around=by("fileCompareAround");
  const earlier=by("fileCompareEarlier"), later=by("fileCompareLater");
  const expanded=new Set();
  let current, pins=[], generation=0, snapshot, resume;
  let pinnedFiles, active, reversed, before, after, applied, view, page, difference, match;
  function discard() {
    generation++;
    resume=snapshot=view=undefined;
    diff.replaceChildren();
    back.hidden=true;
  }
  function close() {
    if (dialog.open) dialog.close();
    discard();
  }
  function lineButton(item,line,text) {
    if (!line) return document.createElement("span");
    const link=document.createElement("button");
    link.type="button";
    link.dataset.line=link.textContent=String(line);
    link.title="Open "+label(item)+" at line "+line;
    link.setAttribute("aria-label",link.title);
    link.onclick=()=>{
      resume={link,top:diff.scrollTop,left:diff.scrollLeft,outer:dialog.scrollTop};
      back.hidden=false;
      dialog.close();
      open(item,line,text);
    };
    return link;
  }
  function gapButton(row) {
    const gap=document.createElement("button");
    gap.type="button";
    gap.textContent=(row.expanded ? "− " : "+ ")+row.text+(row.found ? " · Search match" : "");
    gap.setAttribute("aria-expanded",String(row.expanded));
    gap.disabled=row.found;
    gap.onclick=()=>{
      if (!expanded.delete(row.start)) expanded.add(row.start);
      rebuild();
      showRow(view.rows.findIndex(item=>item.kind==="gap" && item.start===row.start),true);
    };
    return gap;
  }
  function rowNode(row,index) {
    const node=document.createElement("div");
    node.dataset.kind=row.kind;
    node.toggleAttribute("data-active",index===view.differences[difference]);
    node.toggleAttribute("data-match",index===view.matches[match]);
    if (row.kind==="gap") node.append(gapButton(row));
    else {
      const code=document.createElement("code"), marker=document.createElement("span");
      marker.textContent=row.kind==="remove" ? "−" : row.kind==="add" ? "+" : "";
      const text=row.text.replace(/[\r\n]+$/,"");
      if (row.match!==undefined) {
        const highlight=document.createElement("mark"), end=row.match+query.value.length;
        highlight.textContent=text.slice(row.match,end);
        code.append(text.slice(0,row.match),highlight,text.slice(end));
      } else code.textContent=text;
      node.append(lineButton(before,row.before,text),lineButton(after,row.after,text),marker,code);
      if (row.kind!=="context") {
        const ending=document.createElement("small");
        ending.textContent=row.text.endsWith("\r\n") ? "CRLF" : row.text.endsWith("\n") ? "LF" :
          row.text.endsWith("\r") ? "CR" : "No newline";
        code.append(ending);
      }
    }
    return node;
  }
  function showPage(index) {
    page=index;
    const start=index*pageSize;
    diff.replaceChildren(...view.rows.slice(start,start+pageSize).map((row,i)=>rowNode(row,start+i)));
    diff.scrollTop=diff.scrollLeft=0;
    pages.hidden=view.rows.length<=pageSize;
    previous.disabled=!index;
    next.disabled=(index+1)*pageSize>=view.rows.length;
    by("fileComparePage").textContent="Page "+(index+1)+" of "+Math.ceil(view.rows.length/pageSize);
    previousChange.disabled=difference<=0;
    nextChange.disabled=difference>=view.differences.length-1;
    by("fileCompareChange").textContent="Difference "+(difference+1)+" of "+view.differences.length;
    previousMatch.disabled=nextMatch.disabled=!view.matches.length;
    by("fileCompareMatches").textContent=!query.value ? "" : view.matches.length ?
      (match+1)+" of "+view.matches.length+" matching lines" : "No matches";
  }
  function showRow(index,focus=false) {
    showPage(Math.floor(index/pageSize));
    const node=diff.children[index%pageSize];
    node.scrollIntoView({block:"center"});
    if (focus) node.querySelector("button")?.focus({preventScroll:true});
  }
  function showMatch(step) {
    const total=view.matches.length;
    if (!total) return;
    match=(match+step+total)%total;
    difference=Math.max(0,view.differences.findLastIndex(i=>i<=view.matches[match]));
    showRow(view.matches[match]);
  }
  function showDifference(step) {
    difference+=step;
    showRow(view.differences[difference]);
  }
  function rebuild() {
    view=fileComparisonRows(snapshot,expanded,query.value.toLowerCase());
  }
  query.oninput=()=>{
    if (!snapshot) return;
    rebuild();
    difference=match=0;
    if (view.matches.length) showMatch(0);
    else showPage(0);
  };
  dialog.addEventListener("keydown",event=>{
    if (navigation.hidden || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") {
      query.focus();query.select();
    } else if (event.altKey && event.key==="ArrowUp") previousChange.click();
    else if (event.altKey && event.key==="ArrowDown") nextChange.click();
    else if (event.target===query && event.key==="Enter") showMatch(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  function pageStep(step) {
    const target=page+step;
    difference=Math.max(0,view.differences.findLastIndex(i=>i<=target*pageSize));
    showPage(target);
  }
  previous.onclick=()=>pageStep(-1);
  next.onclick=()=>pageStep(1);
  previousChange.onclick=()=>showDifference(-1);
  nextChange.onclick=()=>showDifference(1);
  previousMatch.onclick=()=>showMatch(-1);
  nextMatch.onclick=()=>showMatch(1);

  const read=()=>compare(ref(before,applied[0]),ref(after,applied[1]));
  const source=(item,range)=>label(item)+(range ? " · Lines "+range.startLine+"–"+range.endLine : "");
  function position() {
    if (!view) return;
    const bounds=diff.getBoundingClientRect();
    const visible=node=>{
      if (!node || node.dataset.kind==="gap") return false;
      const rect=node.getBoundingClientRect();
      return rect.bottom>bounds.top && rect.top<bounds.bottom;
    };
    const onScreen=index=>visible(diff.children[index-page*pageSize]);
    const matched=onScreen(view.matches[match]) ? view.matches[match] : undefined;
    const activeChange=onScreen(view.differences[difference]) ? view.differences[difference] : undefined;
    const index=matched ?? activeChange ?? page*pageSize+Math.max(Array.from(diff.children).findIndex(visible),0);
    const row=view.rows[index], side=row.before ? "before" : "after";
    const node=diff.children[index-page*pageSize];
    return {matched:matched!==undefined,side,line:row[side],left:diff.scrollLeft,
      opposite:view.rows.filter(row=>row.kind==="gap" && expanded.has(row.start)).map(row=>row.opposite),
      offset:node && node.getBoundingClientRect().top-bounds.top};
  }
  async function load(saved,swapped=false) {
    const id=++generation, pinned=pinnedFiles[base.selectedIndex];
    [before,after]=reversed ? [active,pinned] : [pinned,active];
    by("fileCompareBefore").textContent=label(before);
    by("fileCompareAfter").textContent=label(after);
    diff.replaceChildren();
    navigation.hidden=pages.hidden=true;
    view=snapshot=undefined;
    if (!saved) query.value="";
    if (!saved || swapped) expanded.clear();
    if (swapped && saved) for (const index of saved.opposite) expanded.add(index);
    const line=active.atLine || active.page?.startLine;
    around.hidden=!line;
    if (line) around.textContent="Compare around line "+line;
    earlier.hidden=later.hidden=!applied.some(Boolean);
    earlier.disabled=!applied.some(range=>range?.startLine>1);
    later.disabled=false;
    status.textContent="Reading both files…";
    try {
      const result=await read();
      if (id!==generation || !dialog.open) return;
      by("fileCompareBefore").textContent=source(before,result.beforeRange);
      by("fileCompareAfter").textContent=source(after,result.afterRange);
      later.disabled=applied.some((range,i)=>range && [result.beforeRange,result.afterRange][i]?.endLine<range.endLine);
      if (result.notice || !result.changes.length) {
        status.textContent=result.notice || (applied.some(Boolean) ? "The selected text is identical." : "The files have identical text.");
        if (result.notice) ranges.open=true;
        return;
      }
      snapshot=result;
      rebuild();
      difference=match=0;
      status.textContent=view.removed+" removed · "+view.added+" added"+
        (result.grouped ? " · Large changes grouped" : "")+" · Select a line number to open its file.";
      navigation.hidden=false;
      if (!saved) return showPage(0);
      const restored=comparisonAnchor(view,saved,swapped);
      match=restored.match;
      difference=Math.max(0,view.differences.findLastIndex(i=>i<=restored.index));
      showRow(restored.index);
      if (restored.missing) status.textContent+=view.matches.length ?
        " Previous match moved or disappeared. Showing the nearest match." : " Previous match no longer found.";
      else if (saved.offset!==undefined) {
        const node=diff.children[restored.index%pageSize];
        diff.scrollTop+=node.getBoundingClientRect().top-diff.getBoundingClientRect().top-saved.offset;
      }
      diff.scrollLeft=saved.left;
    } catch (error) {
      if (id!==generation || !dialog.open) return;
      status.textContent=errorText(error);
      ranges.open=true;
    }
  }
  function reset() {
    form.reset();
    ranges.open=false;
    applied=[undefined,undefined];
    void load();
  }
  function mirror(index) {
    if (link.checked) fields[index].forEach((input,i)=>fields[1-index][i].value=input.value);
  }
  fields.forEach((pair,index)=>pair.forEach(input=>input.oninput=()=>mirror(index)));
  link.onchange=()=>mirror(fields[0][0].value ? 0 : 1);
  function useRanges(values) {
    fields.forEach(([start,end],i)=>{
      start.value=values[i]?.startLine ?? "";
      end.value=values[i]?.endLine ?? "";
    });
    form.requestSubmit();
  }
  around.onclick=()=>{
    const startLine=Math.max(1,(active.atLine || active.page.startLine)-32);
    link.checked=true;
    useRanges(Array(2).fill({startLine,endLine:startLine+63}));
  };
  function stepWindow(step) {
    const next=applied.map(range=>{
      if (!range) return;
      const span=range.endLine-range.startLine+1;
      const startLine=Math.max(1,range.startLine+step*span);
      return {startLine,endLine:startLine+span-1};
    });
    if (link.checked) next.fill(next[0] || next[1]);
    useRanges(next);
  }
  earlier.onclick=()=>stepWindow(-1);
  later.onclick=()=>stepWindow(1);
  form.onsubmit=event=>{
    event.preventDefault();
    const selection=fields.map(([start,end])=>!start.value && !end.value ? undefined :
      {startLine:start.valueAsNumber,endLine:end.valueAsNumber});
    if (selection.some(range=>range && !(range.startLine>=1 && range.endLine>=range.startLine && range.endLine-range.startLine<256))) {
      status.textContent="Enter both ends of a range of 1 to 256 lines on each selected side.";
      return;
    }
    applied=selection;
    void load();
  };
  button.onclick=()=>{
    discard();
    pinnedFiles=pins;
    active=current;
    base.replaceChildren(...pins.map(item=>new Option(label(item))));
    reversed=false;
    dialog.showModal();
    reset();
  };
  base.onchange=reset;
  by("fileCompareReset").onclick=reset;
  by("fileCompareSwap").onclick=()=>{
    reversed=!reversed;
    applied.reverse();
    for (let i=0;i<2;i++) {
      const left=fields[0][i], right=fields[1][i];
      [left.value,right.value]=[right.value,left.value];
    }
    void load(position(),true);
  };
  by("fileCompareRefresh").onclick=()=>load(position());
  by("fileCompareBack").onclick=close;
  dialog.onclose=()=>{
    if (!dialog.open && !resume) discard();
  };
  back.onclick=async()=>{
    if (!resume || !snapshot) return;
    const {link,top,left,outer}=resume;
    resume=undefined;
    back.hidden=true;
    dialog.showModal();
    link.focus({preventScroll:true});
    diff.scrollTo(left,top);
    dialog.scrollTop=outer;
    const id=++generation;
    // Keep the original snapshot under the cursor. Only Refresh can replace
    // viewed lines if a file changed while the source link was open.
    try {
      const now=await read();
      if (id===generation && dialog.open && now.revisions.some((value,i)=>value!==snapshot.revisions[i]))
        status.textContent="A file changed on disk. Showing the saved comparison. Refresh to read the latest text.";
    } catch (error) {
      if (id===generation && dialog.open) status.textContent="Saved comparison · "+errorText(error);
    }
  };
  return {close,update(newActive,available) {
    if (dialog.open && (current!==newActive || available.length!==pins.length || pins.some((pin,i)=>pin!==available[i]))) close();
    current=newActive;
    pins=available;
    button.hidden=!newActive || !pins.length;
  }};
}

if (typeof module!=="undefined") module.exports={fileComparisonRows,comparisonAnchor};
