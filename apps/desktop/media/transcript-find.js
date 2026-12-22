// Index rendered prose rather than Markdown source, including text split by inline
// formatting. Ranges leave links, code highlighting and the clipboard untouched.
function transcriptMatches(body, pattern) {
  const groups = [];
  const walker = document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
  let block, nodes, ends, text;
  function finish() {
    if (!text) return;
    const offsets = Array.from(text.matchAll(pattern),match=>match.index);
    if (offsets.length) groups.push({block,nodes,ends,offsets});
  }
  for (let node=walker.nextNode(); node; node=walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.length || parent.closest(".code-toolbar,.code-excerpt,.code-disclosure,.table-toolbar")) continue;
    const ancestor = parent.closest("p,li,h1,h2,h3,h4,h5,h6,pre,td,th,summary");
    const next = ancestor && body.contains(ancestor) ? ancestor : body;
    if (next !== block) {
      finish();
      block=next; nodes=[]; ends=[]; text="";
    }
    text += node.data;
    nodes.push(node); ends.push(text.length);
  }
  finish();
  return groups;
}

function transcriptRange(group, offset, length) {
  const range = document.createRange();
  const start = group.ends.findIndex(end=>end>offset);
  const end = group.ends.findIndex(end=>end>=offset+length);
  range.setStart(group.nodes[start],offset-(group.ends[start-1] || 0));
  range.setEnd(group.nodes[end],offset+length-(group.ends[end-1] || 0));
  return range;
}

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
    const range=transcriptRange(group,group.offsets[index-group.first],input.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("transcript-current",current);
    if (!reveal) return;
    range.endContainer.parentElement.closest(".prompt-tail[hidden]")?.dispatchEvent(new Event("reveal-prompt"));
    for (let el=group.block; el && el!==chat; el=el.parentElement) {
      if (el.tagName!=="DETAILS" || el.open) continue;
      el.open=true;
      if (el.classList.contains("turn-work")) el.dispatchEvent(new Event("reveal-work"));
    }
    const pre=group.block.closest("pre");
    if (pre) {
      if (pre.hidden) pre.parentElement.querySelector('.code-disclosure[aria-expanded="false"]')?.click();
      const box=range.getBoundingClientRect(), viewport=pre.getBoundingClientRect();
      pre.scrollTop += box.top-viewport.top-(pre.clientHeight-box.height)/2;
      pre.scrollLeft += box.left-viewport.left-(pre.clientWidth-box.width)/2;
    }
    const cell=group.block.closest("td,th");
    const table=cell?.closest(".reply-table");
    if (table && cell.cellIndex>0) {
      const box=range.getBoundingClientRect();
      const left=cell.parentElement.cells[0].getBoundingClientRect().right;
      const right=table.getBoundingClientRect().right;
      if (box.left<left) table.scrollLeft+=box.left-left;
      else if (box.right>right) table.scrollLeft+=Math.min(box.left-left,box.right-right);
    }
    const box=range.getBoundingClientRect();
    chat.scrollTop += box.top-chat.getBoundingClientRect().top-(chat.clientHeight-box.height)/2;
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
    const highlights=new Highlight();
    for (const group of groups) {
      // A one-letter query in a pasted log can have hundreds of thousands of hits.
      // Keep navigation and the total exact while bounding the passive paint work.
      if (highlights.size>=2000) break;
      for (const start of group.offsets.slice(0,2000-highlights.size))
        highlights.add(transcriptRange(group,start,input.value.length));
    }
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
