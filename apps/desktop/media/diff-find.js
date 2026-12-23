function createDiffFind(by,pane,patch,review,raw) {
  const panel=by("projectDiffFind"), toggle=by("projectDiffFindToggle"), query=by("projectDiffQuery");
  const count=by("projectDiffMatchCount"), previous=by("projectDiffFindPrevious"), next=by("projectDiffFindNext");
  let groups=[], total=0, selected=-1, opener;

  function select(index) {
    selected=index;
    CSS.highlights.delete("diff-current");
    count.textContent=!query.value ? "" : total ? (index+1)+" of "+total : "No matches";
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
  function refresh() {
    if (panel.hidden) return;
    groups=[];
    total=0;
    const highlights=new Highlight();
    if (query.value && !patch.hidden) {
      const pattern=new RegExp(RegExp.escape(query.value),"giu");
      groups=raw.hidden ? renderedTextMatches(review,pattern,"code,.diff-note",".diff-columns,.diff-code > :not(code)") :
        renderedTextMatches(raw,pattern,"pre");
      for (const group of groups) {
        group.first=total;
        total+=group.offsets.length;
        for (const start of group.offsets.slice(0,2000-highlights.size))
          highlights.add(renderedTextRange(group,start,query.value.length));
      }
    }
    CSS.highlights.set("diff-results",highlights);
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
    groups=[];
    if (restoreFocus) (opener?.isConnected && opener.getClientRects().length ? opener : patch).focus({preventScroll:true});
  }
  function step(direction) { if (total) select((selected+direction+total)%total); }
  query.oninput=refresh;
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
