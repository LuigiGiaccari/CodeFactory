function literalFindPattern(text) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"giu");
}

function createPromptFind(by,pastes,links) {
  const prompt=by("prompt"), panel=by("promptFind"), input=by("promptQuery");
  const status=by("promptMatchCount"), previous=by("promptPrevious"), next=by("promptNext");
  const highlight=by("promptFindHighlight"), edit=by("promptEditMatch");
  const toggle=by("promptReplaceToggle"), row=by("promptReplaceRow"), replacement=by("promptReplacement");
  const replace=by("promptReplace"), all=by("promptReplaceAll"), undo=by("promptUndoReplace");
  const preview=by("promptPreview"), changes=by("promptChanges"), excluded=new Set();
  const word=by("promptWord"), sensitive=by("promptCase");
  let matches=[], current=0, original, applying=false, compact=false;
  function showChanges() {
    changes.replaceChildren();
    if (changes.hidden) return;
    // Keep the preview bounded for large pastes. Exclusions span all pages.
    const source=prompt.value, length=input.value.length;
    let offset=0;
    function more() {
      const end=Math.min(matches.length,offset+50);
      for (;offset<end;offset++) {
        const hit=matches[offset], start=hit.start, stop=start+length;
        const label=document.createElement("label"), check=document.createElement("input");
        check.type="checkbox";
        check.checked=!excluded.has(hit);
        check.onchange=()=>{
          if (check.checked) excluded.delete(hit);
          else excluded.add(hit);
          updateButtons();
        };
        const content=document.createElement("span");
        const removed=document.createElement("del"), inserted=document.createElement("ins");
        removed.textContent=source.slice(start,stop);
        inserted.textContent=replacement.value.length>240 ? replacement.value.slice(0,240)+"…" : replacement.value || "(delete)";
        content.append(source.slice(Math.max(0,start-48),start).split("\n").pop(),removed," → ",inserted,
          source.slice(stop,stop+48).split("\n")[0]);
        label.append(check,content);
        changes.append(label);
      }
      if (offset<matches.length) {
        const nextPage=document.createElement("button");
        nextPage.type="button";
        nextPage.textContent="Show more matches";
        nextPage.onclick=()=>{ nextPage.remove(); more(); };
        changes.append(nextPage);
      }
    }
    more();
  }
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
    const {start}=matches[index], end=start+input.value.length;
    const mark=document.createElement("mark");
    mark.textContent=prompt.value.slice(start,end);
    highlight.append(prompt.value.slice(0,start),mark,prompt.value.slice(end)+"\n");
    align();
  }
  function updateButtons() {
    const delta=replacement.value.length-input.value.length;
    const room=prompt.maxLength-prompt.value.length;
    const disabled=!matches.length || prompt.readOnly;
    replace.disabled=disabled || delta>room;
    const selected=matches.length-excluded.size;
    preview.disabled=disabled && changes.hidden;
    all.disabled=disabled || !selected || delta*selected>room;
    all.textContent=(excluded.size ? "Replace selected" : "Replace all")+(matches.length ? " ("+selected+")" : "");
    undo.hidden=!pastes.canUndoReplacement();
    const limit="This would exceed the message length limit.";
    replace.title=!disabled && replace.disabled ? limit : "Replace this match (Enter in replacement field)";
    all.title=!selected ? "Select at least one match" : all.disabled ? limit : "Replace included matches in the draft";
  }
  function search(from=0) {
    excluded.clear();
    const boundary="[\\p{L}\\p{M}\\p{N}_]";
    const literal=RegExp.escape(input.value);
    const pattern=word.checked ? "(?<!"+boundary+")"+literal+"(?!"+boundary+")" : literal;
    matches=input.value ? pastes.findEditable(new RegExp(pattern,sensitive.checked ? "gu" : "giu")) : [];
    showChanges();
    show(Math.max(0,matches.findIndex(hit=>hit.start>=from)));
    updateButtons();
  }
  function apply(batch) {
    if ((batch ? all : replace).disabled || prompt.readOnly) return;
    const hit=matches[current], caret=hit.start+replacement.value.length;
    applying=true;
    const targets=batch ? matches.filter(match=>!excluded.has(match)) : [hit];
    try { pastes.replaceMatches(targets,input.value.length,replacement.value,links,original); }
    finally { applying=false; }
    const end=batch ? targets[0].start+replacement.value.length : caret;
    original={start:end,end,scroll:prompt.scrollTop};
    search(end);
    if (batch || replace.disabled) undo.focus();
  }
  function undoEdit() {
    if (!pastes.canUndoReplacement() || prompt.readOnly) return;
    applying=true;
    let beforeEdit;
    try { beforeEdit=pastes.undoReplacement(); } finally { applying=false; }
    if (!panel.hidden) {
      original=beforeEdit;
      search();
      replacement.focus();
    } else {
      prompt.setSelectionRange(beforeEdit.start,beforeEdit.end,beforeEdit.direction);
      prompt.scrollTop=beforeEdit.scroll;
    }
  }
  function replaceMode(enabled) {
    row.hidden=!enabled;
    toggle.setAttribute("aria-expanded",String(enabled));
  }
  function move(direction) {
    if (matches.length) show((current+direction+matches.length)%matches.length);
  }
  function close(restore=true,select=false) {
    if (panel.hidden) return;
    resize.disconnect();
    const start=matches[current]?.start, length=input.value.length;
    panel.hidden=highlight.hidden=true;
    highlight.replaceChildren();
    matches=[]; input.value=status.textContent=replacement.value="";
    replaceMode(false);
    changes.hidden=true;
    preview.setAttribute("aria-expanded","false");
    changes.replaceChildren();
    word.checked=sensitive.checked=false;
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
      if (selected.length<=input.maxLength && !selected.includes("\n")) input.value=selected;
      panel.hidden=false;
      resize.observe(prompt);
      search();
    }
    if (withReplacement) replaceMode(true);
    input.focus(); input.select();
  }
  input.oninput=()=>search();
  word.onchange=sensitive.onchange=()=>search();
  replacement.oninput=()=>{ updateButtons(); showChanges(); };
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
  const list=by("transcriptResults"), loadPage=by("transcriptLoadPage"), pageInfo=by("transcriptResultPage");
  const pageBack=by("transcriptPageBack"), pageNext=by("transcriptPageNext");
  const bodies=".turn-body,.sent-attachment summary,.sent-attachment pre,.work-body > .work-file,.work-command code,.work-command > .work-exit,.work-body .work-output";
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
  function drawList(start) {
    if (drawer.hidden) return;
    const active=list.contains(document.activeElement) && document.activeElement.dataset.index;
    listStart=Math.max(0,start);
    const end=Math.min(total,listStart+pageSize);
    list.replaceChildren();
    pageBack.hidden=pageNext.hidden=total<=pageSize;
    pageBack.disabled=!listStart;
    pageNext.disabled=end===total;
    pageInfo.textContent=total>pageSize ? (listStart+1)+"–"+end+" of "+total : "";
    if (!total) {
      list.textContent=input.value ? status.textContent : "Type a search above to see matches by turn.";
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
    for (const group of groups) {
      if (group.first>=end) break;
      if (group.first+group.offsets.length<=listStart) continue;
      const article=group.block.closest("article"), current=turns.get(article);
      if (!container || last!==current) {
        last=current;
        container=document.createElement("div");
        const label=document.createElement("strong");
        label.textContent=current?.label || "Chat";
        container.setAttribute("role","group");
        container.setAttribute("aria-label",label.textContent);
        container.append(label);
        list.append(container);
      }
      const text=group.nodes.map(node=>node.data).join("");
      const what={user:"You",assistant:"Reply",work:"Work"}[kind(group.block)];
      for (let i=Math.max(listStart-group.first,0); i<group.offsets.length && group.first+i<end; i++) {
        const index=group.first+i;
        const offset=group.offsets[i], after=offset+input.value.length;
        const row=document.createElement("button"), source=document.createElement("small");
        const excerpt=document.createElement("span"), mark=document.createElement("mark");
        row.type="button";
        row.dataset.index=index;
        source.textContent=(index+1)+" · "+what;
        mark.textContent=text.slice(offset,after);
        excerpt.append(offset>36 ? "…" : "",text.slice(Math.max(0,offset-36),offset),mark,
          text.slice(after,after+90),after+90<text.length ? "…" : "");
        row.title=excerpt.textContent;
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
          if (window.matchMedia("(max-width:760px)").matches) {
            listPosition={query:input.value,role:role.value,index:target,scroll:drawer.scrollTop};
            setDrawer(false);
            input.focus({preventScroll:true});
          }
          show(target,true);
          update();
        };
        container.append(row);
      }
    }
    if (active) list.querySelector('[data-index="'+active+'"]')?.focus({preventScroll:true});
    drawer.scrollTop=0;
    markSelected();
  }
  function markSelected() {
    if (drawer.hidden) return;
    list.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const row=list.querySelector('[data-index="'+selected+'"]');
    if (!row) return;
    row.setAttribute("aria-current","true");
    const box=row.getBoundingClientRect(), top=role.parentElement.getBoundingClientRect().bottom;
    const bottom=drawer.getBoundingClientRect().bottom;
    if (box.top<top) drawer.scrollTop+=box.top-top-2;
    else if (box.bottom>bottom) drawer.scrollTop+=box.bottom-bottom+2;
  }
  function show(index, reveal) {
    selected=index;
    CSS.highlights.delete("transcript-current");
    const group=groupAt(index);
    if (!group) return;
    const range=renderedTextRange(group,group.offsets[index-group.first],input.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("transcript-current",current);
    if (reveal) {
      if (!drawer.hidden && (index<listStart || index>=listStart+pageSize)) drawList(index-index%pageSize);
      else markSelected();
      const top=chat.scrollTop;
      revealTranscriptMatch(chat,group,range);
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
    const available=!!input.value && (total>1 || gaps.length>0);
    previous.disabled=next.disabled=!available;
    loadPage.hidden=!input.value || !gaps.length;
    loadPage.disabled=!by("cancel").hidden || gaps.at(-1)?.disabled || gaps.at(-1)?.getAttribute("aria-busy")==="true";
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
        if (role.value!=="all" && role.value!==kind(body)) continue;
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
    panel.hidden=true; observer.disconnect(); clearTimeout(timer);
    listPosition=undefined;
    role.value="all";
    setDrawer(false);
    cache=new WeakMap(); input.value=error=""; groups=[]; total=step=0; selected=-1;
    CSS.highlights.delete("transcript-results"); CSS.highlights.delete("transcript-current");
    if (restoreFocus) (opener?.isConnected ? opener : chat).focus({preventScroll:true});
  }
  function open(origin) {
    if (panel.hidden) {
      opener=origin;
      originAnchor=readingAnchor();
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
    list.replaceChildren();
    CSS.highlights.delete("transcript-current"); CSS.highlights.delete("transcript-results");
    status.textContent=input.value ? "Searching…" : "";
    queueRefresh(120);
  };
  function setDrawer(open) {
    drawer.hidden=!open;
    toggle.setAttribute("aria-expanded",String(open));
    const filter=role.value==="all" ? "" : " · "+role.selectedOptions[0].textContent;
    toggle.textContent=open ? "Hide matches" : "Show matches"+filter;
    if (!open) list.replaceChildren();
  }
  function showList(open) {
    setDrawer(open);
    clearTimeout(timer);
    step=0;
    refresh();
    if (selected>=0) show(selected,true);
    if (open && listPosition?.query===input.value && listPosition.role===role.value && listPosition.index===selected) {
      drawer.scrollTop=listPosition.scroll;
      markSelected();
      listPosition=undefined;
    }
  }
  toggle.onclick=()=>showList(drawer.hidden);
  role.onchange=()=>{
    clearTimeout(timer);
    step=0; error="";
    refresh();
  };
  loadPage.onclick=()=>{
    error="";
    pages().at(-1)?.click();
  };
  pageBack.onclick=()=>drawList(listStart-pageSize);
  pageNext.onclick=()=>drawList(listStart+pageSize);
  list.onkeydown=event=>{
    if (!["ArrowDown","ArrowUp"].includes(event.key) || event.isComposing || event.defaultPrevented) return;
    const index=Number(event.target.dataset.index)+(event.key==="ArrowDown" ? 1 : -1);
    if (!(index>=0 && index<total)) return;
    event.preventDefault();
    if (index<listStart || index>=listStart+pageSize) drawList(index-index%pageSize);
    list.querySelector('[data-index="'+index+'"]').focus();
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
    } else if (event.target===input && event.key==="Enter") {
      event.preventDefault(); move(event.shiftKey ? -1 : 1);
    }
  });
  return {close,failed(message) { error=message; step=0; if (!panel.hidden) update(); }};
}
