function createTranscriptFind(chat) {
  const by = id=>document.getElementById(id);
  const panel=by("transcriptFind"), input=by("transcriptQuery"), status=by("transcriptMatchCount");
  const previous=by("transcriptPrevious"), next=by("transcriptNext"), earlier=by("earlier");
  const bodies=".turn-body,.sent-attachment summary,.sent-attachment pre,.work-body > .work-path,.work-command > code,.work-command > .work-exit";
  let cache=new WeakMap();
  let groups=[], total=0, selected=-1, step=0, timer, error="", opener;
  const groupAt=index=>groups.find(group=>index>=group.first && index<group.first+group.offsets.length);
  function show(index, reveal) {
    selected=index;
    CSS.highlights.delete("transcript-current");
    const group=groupAt(index);
    if (!group) return;
    const range=renderedTextRange(group,group.offsets[index-group.first],input.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("transcript-current",current);
    if (reveal) revealTranscriptMatch(chat,group,range);
  }
  function pages() {
    return [earlier,chat.querySelector(".history-gap")].filter(button=>button && !button.hidden);
  }
  function update() {
    const gaps=pages();
    const available=!!input.value && (total>1 || gaps.length>0);
    previous.disabled=next.disabled=!available;
    status.textContent=error || (!input.value ? "" : total ? (selected+1)+" of "+total+(gaps.length ? " in loaded messages" : "") :
      gaps.length ? "Searching earlier messages…" : "No matches");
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
      step=0;
      show(target,true); update();
    }
  }
  function refresh() {
    timer=undefined;
    if (panel.hidden) return;
    const old=groupAt(selected), offset=old?.offsets[selected-old.first];
    groups=[]; total=0;
    if (input.value) {
      const pattern=new RegExp(input.value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu");
      for (const body of chat.querySelectorAll(bodies)) {
        if (!cache.has(body)) cache.set(body,transcriptMatches(body,pattern));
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
    if (panel.hidden) return;
    panel.hidden=true; observer.disconnect(); clearTimeout(timer);
    cache=new WeakMap(); input.value=error=""; groups=[]; total=step=0; selected=-1;
    CSS.highlights.delete("transcript-results"); CSS.highlights.delete("transcript-current");
    if (restoreFocus) (opener?.isConnected ? opener : chat).focus({preventScroll:true});
  }
  function open(origin) {
    if (panel.hidden) {
      opener=origin;
      panel.hidden=false;
      observer.observe(chat,{childList:true,subtree:true,characterData:true});
      observer.observe(earlier,{attributes:true,attributeFilter:["hidden","disabled"]});
      update();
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
    cache=new WeakMap(); step=0; selected=-1; groups=[]; total=0; error="";
    CSS.highlights.delete("transcript-current"); CSS.highlights.delete("transcript-results");
    status.textContent=input.value ? "Searching…" : "";
    queueRefresh(120);
  };
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  by("transcriptFindClose").onclick=()=>close();
  by("findInConversation").onclick=()=>{
    by("conversationActionsMenu").hidePopover();
    open(by("conversationActionsToggle"));
  };
  document.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], :popover-open")) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f" &&
        (event.target===document.body || event.target.closest(".transcript-pane,#composer"))) {
      event.preventDefault(); open(event.target);
    } else if (!panel.hidden && panel.contains(event.target) && event.key==="Escape") {
      event.preventDefault(); close();
    } else if (event.target===input && event.key==="Enter") {
      event.preventDefault(); move(event.shiftKey ? -1 : 1);
    }
  });
  return {close,failed(message) { error=message; step=0; if (!panel.hidden) update(); }};
}
