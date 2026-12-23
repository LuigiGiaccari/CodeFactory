function literalFindPattern(text) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu");
}

function createPromptFind(by) {
  const prompt=by("prompt"), panel=by("promptFind"), input=by("promptQuery");
  const status=by("promptMatchCount"), previous=by("promptPrevious"), next=by("promptNext");
  const highlight=by("promptFindHighlight"), edit=by("promptEditMatch");
  let matches=[], current=0, original;
  // A textarea loses its native selection highlight when focus moves to
  // Find. Paint only the current hit over the same wrapped, scrollable text.
  function align() {
    if (highlight.hidden) return;
    highlight.style.width=prompt.clientWidth+"px";
    const mark=highlight.firstElementChild;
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
    status.textContent=!input.value ? "" : matches.length ? (index+1)+" of "+matches.length : "No matches";
    highlight.replaceChildren();
    if (!matches.length) return;
    const start=matches[index], end=start+input.value.length;
    const mark=document.createElement("mark");
    mark.textContent=prompt.value.slice(start,end);
    highlight.append(prompt.value.slice(0,start),mark,prompt.value.slice(end)+"\n");
    align();
  }
  function search() {
    matches=input.value ? Array.from(prompt.value.matchAll(literalFindPattern(input.value)),match=>match.index) : [];
    show(0);
  }
  function move(direction) {
    if (matches.length) show((current+direction+matches.length)%matches.length);
  }
  function close(restore=true,select=false) {
    if (panel.hidden) return;
    resize.disconnect();
    const start=matches[current], length=input.value.length;
    panel.hidden=highlight.hidden=true;
    highlight.replaceChildren();
    matches=[]; input.value=status.textContent="";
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
  function open() {
    if (panel.hidden) {
      original={start:prompt.selectionStart,end:prompt.selectionEnd,direction:prompt.selectionDirection,scroll:prompt.scrollTop};
      const selected=prompt.value.slice(original.start,original.end);
      if (selected.length<=input.maxLength && !selected.includes("\n")) input.value=selected;
      panel.hidden=false;
      resize.observe(prompt);
      search();
    }
    input.focus(); input.select();
  }
  input.oninput=search;
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  edit.onclick=()=>close(true,true);
  by("promptFindClose").onclick=()=>close();
  panel.onkeydown=event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key==="Escape") close();
    else if (event.key==="Enter" && event.target===input && event.altKey) edit.click();
    else if (event.key==="F3" || event.key==="Enter" && event.target===input) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  prompt.addEventListener("focus",()=>close(false));
  prompt.addEventListener("input",()=>close(false));
  return {open,close};
}

function createTranscriptFind(chat) {
  const by = id=>document.getElementById(id);
  const panel=by("transcriptFind"), input=by("transcriptQuery"), status=by("transcriptMatchCount");
  const previous=by("transcriptPrevious"), next=by("transcriptNext"), earlier=by("earlier");
  const bodies=".turn-body,.sent-attachment summary,.sent-attachment pre,.work-body > .work-path,.work-command > code,.work-command > .work-exit,.work-body > .work-output";
  const draft=createPromptFind(by), expand=by("expandPrompt");
  const expanded=()=>expand.getAttribute("aria-expanded")==="true";
  new MutationObserver(()=>{
    if (expanded()) close(false);
    else draft.close(false);
  }).observe(expand,{attributes:true,attributeFilter:["aria-expanded"]});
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
      const pattern=literalFindPattern(input.value);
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
    draft.close(restoreFocus);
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
    if (expanded()) expand.click();
    open(by("conversationActionsToggle"));
  };
  document.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], :popover-open")) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f" &&
        (event.target===document.body || event.target.closest(".transcript-pane,#composer,#promptFind"))) {
      event.preventDefault();
      if (expanded()) draft.open();
      else open(event.target);
    } else if (!panel.hidden && panel.contains(event.target) && event.key==="Escape") {
      event.preventDefault(); close();
    } else if (event.target===input && event.key==="Enter") {
      event.preventDefault(); move(event.shiftKey ? -1 : 1);
    }
  });
  return {close,failed(message) { error=message; step=0; if (!panel.hidden) update(); }};
}
