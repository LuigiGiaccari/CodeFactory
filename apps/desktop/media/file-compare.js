// The engine's change ranges are zero-based, with exclusive ends. Keep the two
// line counters independent so context links still work after an insertion.
function fileComparisonRows({before,after,changes}) {
  const rows=[];
  let old=0, next=0, added=0, removed=0;
  function context(end,tail=false) {
    if (end-old>(tail ? 2 : 4)) {
      if (old || next) for (let i=0;i<2;i++) rows.push({kind:"context",text:before[old],before:++old,after:++next});
      const skip=end-old-(tail ? 0 : 2);
      rows.push({kind:"gap",text:skip+" unchanged "+(skip===1?"line":"lines")});
      old+=skip; next+=skip;
    }
    while (old<end) rows.push({kind:"context",text:before[old],before:++old,after:++next});
  }
  for (const change of changes) {
    context(change.oldStart);
    while (old<change.oldEnd) rows.push({kind:"remove",text:before[old],before:++old});
    while (next<change.newEnd) rows.push({kind:"add",text:after[next],after:++next});
    removed+=change.oldEnd-change.oldStart;
    added+=change.newEnd-change.newStart;
  }
  if (changes.length) context(before.length,true);
  return {rows,added,removed};
}

function createFileComparison(by,compare,open,errorText) {
  const button=by("sideCompareFile"), dialog=by("fileCompareDialog"), base=by("fileCompareBase");
  const status=by("fileCompareStatus"), diff=by("fileCompareDiff"), pages=by("fileComparePages");
  const previous=by("fileComparePrevious"), next=by("fileCompareNext"), pageSize=160;
  const label=item=>(item.repositoryLabel || by("sideFileWorkspace").dataset.primaryLabel || ".")+" / "+item.path;
  const ref=item=>({path:item.path,repository:item.repository || ""});
  let current, pins=[], reversed, before, after, generation=0, rows=[], page;
  function close() {
    if (dialog.open) dialog.close();
  }
  function lineButton(item,line,text) {
    if (!line) return document.createElement("span");
    const link=document.createElement("button");
    link.type="button";
    link.dataset.line=link.textContent=String(line);
    link.title="Open "+label(item)+" at line "+line;
    link.setAttribute("aria-label",link.title);
    link.onclick=()=>{ close(); open(item,line,text); };
    return link;
  }
  function showPage(index) {
    page=index;
    diff.replaceChildren();
    diff.scrollTop=diff.scrollLeft=0;
    for (const row of rows.slice(index*pageSize,(index+1)*pageSize)) {
      const node=document.createElement("div");
      node.dataset.kind=row.kind;
      if (row.kind==="gap") node.textContent=row.text;
      else {
        const code=document.createElement("code"), marker=document.createElement("span");
        marker.textContent=row.kind==="remove" ? "−" : row.kind==="add" ? "+" : "";
        code.textContent=row.text.replace(/[\r\n]+$/,"");
        node.append(lineButton(before,row.before,code.textContent),lineButton(after,row.after,code.textContent),marker,code);
        if (row.kind!=="context") {
          const ending=document.createElement("small");
          ending.textContent=row.text.endsWith("\r\n") ? "CRLF" : row.text.endsWith("\n") ? "LF" :
            row.text.endsWith("\r") ? "CR" : "No newline";
          code.append(ending);
        }
      }
      diff.append(node);
    }
    pages.hidden=rows.length<=pageSize;
    previous.disabled=!index;
    next.disabled=(index+1)*pageSize>=rows.length;
    by("fileComparePage").textContent="Page "+(index+1)+" of "+Math.ceil(rows.length/pageSize);
  }
  async function load() {
    const id=++generation, pinned=pins[base.selectedIndex];
    [before,after]=reversed ? [current,pinned] : [pinned,current];
    by("fileCompareBefore").textContent=label(before);
    by("fileCompareAfter").textContent=label(after);
    diff.replaceChildren();
    pages.hidden=true;
    status.textContent="Reading both files…";
    try {
      const result=await compare(ref(before),ref(after));
      if (id!==generation || !dialog.open) return;
      if (result.notice || !result.changes.length) {
        status.textContent=result.notice || "The files have identical text.";
        return;
      }
      const view=fileComparisonRows(result);
      rows=view.rows;
      status.textContent=view.removed+" removed · "+view.added+" added"+
        (result.grouped ? " · Large changes grouped" : "")+" · Select a line number to open its file.";
      showPage(0);
    } catch (error) {
      if (id===generation && dialog.open) status.textContent=errorText(error);
    }
  }
  button.onclick=()=>{
    base.replaceChildren(...pins.map(item=>new Option(label(item))));
    reversed=false;
    dialog.showModal();
    void load();
  };
  base.onchange=load;
  by("fileCompareSwap").onclick=()=>{ reversed=!reversed; void load(); };
  by("fileCompareRefresh").onclick=load;
  by("fileCompareBack").onclick=close;
  previous.onclick=()=>showPage(page-1);
  next.onclick=()=>showPage(page+1);
  dialog.onclose=()=>{
    if (dialog.open) return;
    generation++;
    rows=[];
    diff.replaceChildren();
  };
  return {close,update(active,available) {
    if (current!==active || available.length!==pins.length || pins.some((pin,i)=>pin!==available[i])) close();
    current=active;
    pins=available;
    button.hidden=!active || !pins.length;
  }};
}

if (typeof module!=="undefined") module.exports={fileComparisonRows};
