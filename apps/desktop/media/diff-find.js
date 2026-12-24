function createDiffFind(by,pane,patch,review,raw,getHunks) {
  const panel=by("projectDiffFind"), toggle=by("projectDiffFindToggle"), query=by("projectDiffQuery");
  const scope=by("projectDiffFindScope");
  const count=by("projectDiffMatchCount"), previous=by("projectDiffFindPrevious"), next=by("projectDiffFindNext");
  let groups=[], total=0, selected=-1, opener;

  function select(index) {
    selected=index;
    CSS.highlights.delete("diff-current");
    count.textContent=!query.value ? "" : (total ? (index+1)+" of "+total : "No matches")+
      (patch.hasAttribute("data-incomplete") ? " in preview" : "");
    previous.disabled=next.disabled=total<2;
    if (index<0) return;
    const group=groups.find(group=>index<group.first+group.offsets.length);
    const range=renderedTextRange(group,group.offsets[index-group.first],query.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("diff-current",current);
    const hit=range.getBoundingClientRect(), view=patch.getBoundingClientRect();
    const header = group.block.closest(".diff-section")?.firstElementChild;
    const inset = pane.hasAttribute("data-split") && header ? header.offsetHeight : 0;
    if (hit.top<view.top+inset || hit.bottom>view.bottom)
      patch.scrollTop+=hit.top-view.top-inset-(patch.clientHeight-inset-hit.height)/2;
    if (hit.left<view.left || hit.right>view.right)
      patch.scrollLeft+=hit.left-view.left-(patch.clientWidth-hit.width)/2;
  }
  function matches(pattern) {
    const all=scope.value==="all", added=scope.value!=="removed", removed=scope.value!=="added";
    if (raw.hidden) {
      const rows=renderedTextMatches(review,pattern,"code,.diff-note",".diff-columns,.diff-code > :not(code)");
      return all ? rows : rows.filter(({block})=>
        (added && block.closest(".diff-add")) || (removed && block.closest(".diff-remove")));
    }
    if (all) return renderedTextMatches(raw,pattern,"pre");
    // Use the parsed hunks so +++ and --- file headers never count as edits.
    // Keep offsets in the original raw text, including any CRLF line endings.
    const text=raw.textContent, offsets=[];
    for (const hunk of getHunks()) {
      let start=hunk.range.startOffset;
      for (const line of hunk.source) {
        if ((added && line.startsWith("+")) || (removed && line.startsWith("-")))
          for (const hit of line.matchAll(pattern)) offsets.push(start+hit.index);
        start=text.indexOf("\n",start)+1;
      }
    }
    return offsets.length ? [{block:raw,nodes:[raw.firstChild],ends:[text.length],offsets}] : [];
  }
  function refresh() {
    if (panel.hidden) return;
    groups=[];
    total=0;
    if (query.value && !patch.hidden) {
      const pattern=new RegExp(RegExp.escape(query.value),"giu");
      groups=matches(pattern);
      for (const group of groups) {
        group.first=total;
        total+=group.offsets.length;
      }
    }
    CSS.highlights.set("diff-results",transcriptHighlights(groups,query.value.length));
    select(total ? 0 : -1);
  }
  function open(origin) {
    if (toggle.hidden) return;
    if (panel.hidden) {
      opener=origin;
      panel.hidden=false;
      toggle.setAttribute("aria-expanded","true");
      refresh();
    }
    query.focus();
    query.select();
  }
  function close(restoreFocus=false) {
    if (panel.hidden) return;
    panel.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    CSS.highlights.delete("diff-results");
    CSS.highlights.delete("diff-current");
    query.value="";
    scope.value="all";
    groups=[];
    if (restoreFocus) (opener?.isConnected && opener.getClientRects().length ? opener : patch).focus({preventScroll:true});
  }
  function step(direction) { if (total) select((selected+direction+total)%total); }
  query.oninput=refresh;
  scope.onchange=refresh;
  previous.onclick=()=>step(-1);
  next.onclick=()=>step(1);
  toggle.onclick=()=>panel.hidden ? open(toggle) : close(true);
  by("projectDiffFindClose").onclick=()=>close(true);
  pane.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f" && !toggle.hidden) {
      event.preventDefault();
      open(event.target);
    } else if (panel.contains(event.target) && event.key==="Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.target===query && event.key==="Enter") {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  });
  return {refresh,close};
}
