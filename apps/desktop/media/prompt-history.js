// Compare the displayed snippets only. The recall session and its exact
// insertion text stay untouched, even when either snippet is truncated.
function promptDifference(text,other) {
  const words=[...text.matchAll(/\S+/gu)], peers=other.match(/\S+/gu) || [];
  if (words.length<3 || words.length!==peers.length) return;
  const i=words.findIndex(([word],index)=>word!==peers[index]);
  if (i<0 || words.some(([word],index)=>index!==i && word!==peers[index])) return;
  return {start:words[i].index,length:words[i][0].length};
}
// A caption is safe only when the exact prompts differ at a single word.
// Null entries mark edits, reply searches, or truncated snippets.
function promptRuns(values) {
  const groups=[];
  for (let start=0;start+2<values.length;start++) {
    const first=values[start], second=values[start+1];
    if (!first || !second) continue;
    const diff=promptDifference(first,second);
    if (!diff) continue;
    const before=first.slice(0,diff.start), after=first.slice(diff.start+diff.length);
    let end=start+1;
    while (end<values.length) {
      const text=values[end];
      if (!text?.startsWith(before) || !text.endsWith(after) ||
        !/^\S+$/u.test(text.slice(before.length,text.length-after.length))) break;
      end++;
    }
    if (end-start<3) continue;
    groups.push({start,end,before,after});
    start=end-1;
  }
  return groups;
}
if (typeof module!=="undefined") module.exports={promptDifference,promptRuns};

// Share the recall session and its bounded history pages with arrow navigation.
// Browsing changes only the preview until a prompt is selected.
function createPromptHistory(by,{start,read,load,finish,exchange,showInChat,key,quote}) {
  const dialog=by("promptHistoryDialog"), query=by("historyQuery"), list=by("historyMatches");
  const more=by("historyMore"), count=by("historyCount"), preview=by("historyPreview");
  const edit=by("historyEdit"), insert=by("historyInsert");
  const show=by("showExchange"), view=by("historyExchange"), back=by("backToHistory");
  const reply=by("exchangeReply"), notice=by("exchangeNotice");
  const previous=by("exchangePrevious"), next=by("exchangeNext"), copy=by("exchangeCopy");
  let ticket=0, previousScroll=0, wanted, quoteOnLoad, returnSelection;
  const earlier=by("historyEarlier"), later=by("historyLater"), copyBoth=by("copyBoth");
  const searches=new Map(), whole=by("historyWhole"), quoteRow=by("historyQuote"), quoteExchange=by("exchangeQuote");
  const across=by("historyAcross"), quoteBoth=by("quoteBoth");
  const allWords=by("historyAllWords"), quoteSelection=by("exchangeQuoteSelection");
  const expandedGroups=new Set(), groupStarts=new Map();
  const expand=by("historyExpand"), literal=by("literalTurnSearch"), goToTurn=by("goToPromptNumber");
  let listOffset=0, returnIndex;
  function expandPreview(show) {
    if (show) listOffset=list.scrollTop;
    dialog.classList.toggle("expanded-preview",show);
    expand.title=show ? "Collapse preview and return to results" : "Expand preview";
    expand.setAttribute("aria-label",expand.title);
    expand.setAttribute("aria-expanded",String(show));
    if (show) preview.focus();
    else list.scrollTop=listOffset;
  }
  expand.onclick=()=>expandPreview(!dialog.classList.contains("expanded-preview"));
  goToTurn.onclick=()=>showExchange();
  literal.onchange=()=>reset();
  by("editSentWording").onclick=()=>close(selected,"fresh");
  function patternFor(text) {
    if (!text || (!whole.checked && !allWords.checked)) return text;
    const terms=allWords.checked ? text.split(/\s+/).sort((a,b)=>b.length-a.length) : [text];
    const alternatives="(?:"+terms.map(RegExp.escape).join("|")+")";
    if (!whole.checked) return new RegExp(alternatives,"giu");
    const word="[\\p{L}\\p{M}\\p{N}_]";
    return new RegExp("(?<!"+word+")"+alternatives+"(?!"+word+")","giu");
  }
  function findPrompt(text,needle) {
    const terms=allWords.checked ? needle.split(/\s+/) : [needle];
    return Math.min(...terms.map(term=>whole.checked && term ? text.search(patternFor(term)) : text.toLowerCase().indexOf(term)));
  }
  function selectedReply() {
    const selection=window.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed && reply.contains(selection.getRangeAt(0).commonAncestorContainer))
      return selection.toString();
  }
  document.addEventListener("selectionchange",()=>{
    if (dialog.open && !view.hidden) quoteSelection.hidden=!selectedReply()?.trim();
  });
  quoteSelection.onmousedown=event=>event.preventDefault();
  function remember() {
    if (!key()) return;
    if (!query.value && scope.value==="prompts" && !whole.checked && !allWords.checked) {searches.delete(key());return;}
    searches.set(key(),{query:query.value,scope:scope.value,whole:whole.checked,all:allWords.checked,across:across.checked,
      message:read()?.prompts[selected]?.messageIndex,limit,literal:literal.checked});
  }
  const scope=by("historyScope"), inChat=by("exchangeInChat"), resume=by("returnToHistory");
  let suspended;
  let selected, limit, remainingPages, scan, timer;
  const textOf=item=>item.state?.text ?? item.original;
  const total=session=>session.prompts.length+(session.before===null ? "" : "+");
  const position=session=>(session.index+1)+" of "+total(session);
  // Keep the full text available whenever a snippet omits text or wraps
  // whitespace. A shorter prompt only needs its selected row.
  const source=by("historySource"), sent=by("insertSent"), alt=by("historyAlternative");
  let matchOrder=[], skipTo, previewTimer, previewTicket, previewReply;
  let pinnedReply, replaceOnLoad;
  const pinned=by("historyPinnedReply");
  const pin=by("historyPin"), compare=by("historyCompareReply"), editReply=by("historyEditReply");
  const replaceSelection=by("historyReplaceSelection");
  pin.onclick=()=>{
    pinnedReply=pinnedReply ? undefined : {item:read().prompts[selected],text:previewReply};
    pinned.hidden=!pinnedReply;
    if (pinnedReply) {
      pinned.querySelector("span").textContent="Pinned #"+pinnedReply.item.number+" · "+pinnedReply.text.slice(0,120);
      by("historyRevealPin").onclick=()=>{
        const index=read().prompts.indexOf(pinnedReply.item);
        if (index<0) return;
        const prior=selected;
        selected=index;showExchange();returnSelection=prior;
      };
    }
    if (read().prompts[selected]) showPreview();
  };
  by("historyRemovePin").onclick=()=>pin.click();
  compare.onclick=()=>{
    const comparison=by("replyComparison"), area=by("replyComparisonBody"), actions=by("replyComparisonActions");
    if (!pinnedReply || !previewReply) return;
    const pair=[pinnedReply,{item:read().prompts[selected],text:previewReply}];
    actions.replaceChildren();
    area.replaceChildren();
    const questions=by("replyQuestionPair"), showQuestions=by("replyQuestions");
    questions.replaceChildren();
    showQuestions.onchange=()=>{questions.hidden=!showQuestions.checked;};
    showQuestions.onchange();
    for (const {item} of pair) {
      const question=document.createElement("details"), label=document.createElement("summary");
      const content=document.createElement("p");
      label.textContent="Question #"+item.number+" · "+item.original.slice(0,90)+(item.original.length>90 ? "…" : "");
      content.textContent=item.original;
      question.append(label,content);
      questions.append(question);
      const button=document.createElement("button");
      button.type="button";
      button.textContent="Quote reply #"+item.number;
      const choose=replace=>{
        comparison.close();
        // Re-read the exchange to validate the turn and resolve its reply index.
        const index=read().prompts.indexOf(item);
        if (index<0) return;
        select(index,false);
        showExchange();
        quoteOnLoad=ticket;
        replaceOnLoad=replace ? ticket : undefined;
      };
      button.onclick=()=>choose(false);
      const column=document.createElement("div");
      column.append(button);
      if (read().draft?.selection) {
        const replace=document.createElement("button");
        replace.type="button";
        replace.textContent="Replace selection with quote #"+item.number;
        replace.onclick=()=>choose(true);
        column.append(replace);
      }
      actions.append(column);
    }
    const lines=alignDraftLines(pair[0].text,pair[1].text);
    // Keep comparisons readable even when the exchange has thousands of lines.
    let index=0;
    function page() {
      const to=Math.min(lines.length,index+250);
      for (;index<to;index++) for (const [side,line] of lines[index].entries()) {
        const peer=lines[index][1-side];
        const diff=line && peer && line.length+peer.length<=8192 && promptDifference(line,peer);
        const cell=document.createElement(diff || line===peer ? "span" : "mark");
        if (diff) {
          const word=document.createElement("mark");
          word.textContent=line.slice(diff.start,diff.start+diff.length);
          cell.append(line.slice(0,diff.start),word,line.slice(diff.start+diff.length));
        } else cell.textContent=line ?? "—";
        area.append(cell);
      }
      if (index<lines.length) {
        const more=document.createElement("button");
        more.textContent="Show more lines";
        more.onclick=()=>{more.remove();page();};
        area.append(more);
      }
    }
    page();
    comparison.showModal();
    area.querySelector("mark")?.scrollIntoView({block:"nearest"});
  };
  editReply.onclick=()=>close(selected,{source:"reply",text:previewReply,edit:true});
  replaceSelection.onclick=()=>close(selected,{source:source.value,text:preview.textContent,replace:true});
  function showPreview() {
    const item=read()?.prompts[selected];
    if (!item) return;
    const value=source.value==="reply" ? previewReply || scan?.snippets[selected] || "" :
      source.value==="sent" ? item.original : textOf(item);
    preview.replaceChildren();
    const row=by("historyOption-"+selected);
    appendSearchHighlights(preview,value,patternFor(query.value.trim()));
    if (row?.hasAttribute("data-difference") && source.value!=="reply") {
      const begin=+row.dataset.difference, end=begin+row.querySelector("strong").textContent.length;
      // Highlight the full query before adding weight. A phrase may span
      // the differing word, or match just part of it.
      let offset=0;
      for (const child of [...preview.childNodes]) {
        const node=child.nodeType===Node.TEXT_NODE ? child : child.firstChild;
        const next=offset+node.length;
        if (next>begin && offset<end && node.length) {
          const range=new Range();
          range.setStart(node,Math.max(0,begin-offset));
          range.setEnd(node,Math.min(node.length,end-offset));
          range.surroundContents(document.createElement("strong"));
        }
        offset=next;
      }
    }
    preview.scrollTop=0;
    insert.disabled=!value.trim();
    const edited=textOf(item)!==item.original;
    const lookup=!literal.checked && /^(?:turn\s*#?|#)\s*[1-9]\d*$/i.test(query.value.trim());
    if (lookup && edited && source.value!=="reply") {
      const row=by("historyOption-"+selected);
      if (row) row.lastElementChild.textContent=(source.value==="sent" ? "Sent" : "Edited")+" · "+value.slice(0,180);
    }
    sent.hidden=!edited || source.value==="sent";
    insert.textContent=source.value==="reply" ? "Insert reply" : source.value==="sent" && edited ? "Insert sent wording" :
      lookup && edited ? "Insert unsent edit" : "Insert at cursor";
    insert.title="Insert the "+(source.value==="reply" ? "visible reply as plain text" : "selected wording")+" at the saved cursor (Ctrl+Enter)";
    edit.textContent=edited ? "Resume unsent edit" : "Edit sent prompt";
    by("historyEditNote").textContent=(edited ? "Resumes your unsent edit." : "Opens a copy.")+
      " Return to draft restores your text and files.";
    const selection=read().draft?.selection;
    replaceSelection.hidden=!selection || insert.disabled;
    if (selection) {
      const label=selection.text.trim().slice(0,32);
      replaceSelection.textContent="Replace selection"+(label ? " · “"+label+(selection.text.length>32 ? "…" : "")+"”" : "");
      replaceSelection.title="Replace the selected text with the visible "+source.selectedOptions[0].textContent;
    }
    pin.hidden=editReply.hidden=source.value!=="reply" || !previewReply;
    pin.textContent=pinnedReply ? "Unpin #"+pinnedReply.item.number : "Pin reply #"+item.number;
    compare.hidden=pin.hidden || !pinnedReply || pinnedReply.item===item;
    preview.setAttribute("aria-label",source.selectedOptions[0].textContent);
    fitPreview();
  }
  source.onchange=showPreview;
  sent.onclick=()=>close(selected,"sent");
  function fitPreview() {
    if (dialog.classList.contains("expanded-preview")) {
      preview.hidden=expand.hidden=false;
      return;
    }
    const snippet=list.querySelector('[aria-selected="true"] span');
    const text=preview.textContent;
    preview.hidden=!snippet || (!scan && by("historyVersion").hidden && !/[\r\n\t]| {2}/.test(text) &&
      snippet.textContent.endsWith(text) && snippet.scrollWidth<=snippet.clientWidth);
    expand.hidden=preview.hidden;
  }
  const resize=new ResizeObserver(fitPreview);
  function select(index,scroll) {
    selected=index;
    const replyLookup=index!==undefined && !goToTurn.hidden && scope.value!=="prompts";
    quoteRow.hidden=!scan?.snippets[index] && !replyLookup;
    const active=list.querySelector('[aria-selected="true"]');
    if (active) active.setAttribute("aria-selected","false");
    const row=by("historyOption-"+index);
    const text=row ? textOf(read().prompts[index]) : "";
    edit.disabled=!row;
    show.disabled=!row || !Number.isSafeInteger(read().prompts[index].messageIndex);
    insert.disabled=!text.trim();
    const item=read().prompts[index], edited=row && text!==item.original;
    const reply=scan?.snippets[index] || replyLookup;
    clearTimeout(previewTimer);
    previewTicket=previewReply=undefined;
    if (reply) previewTimer=setTimeout(()=>{
      if (dialog.open && view.hidden && selected===index) exchange(item.messageIndex,previewTicket=++ticket);
    },100);
    by("historyVersion").hidden=!edited && !reply;
    alt.hidden=!edited || !reply;
    alt.open=false;
    alt.lastElementChild.textContent=edited ? text : "";
    sent.hidden=by("editSentWording").hidden=!edited;
    expand.hidden=!row;
    source.replaceChildren(...[
      reply && new Option("Reply · matching excerpt","reply"),
      row && new Option("Sent prompt","sent"),
      edited && new Option("Unsent edit","edit")
    ].filter(Boolean));
    if (edited && !reply && (!query.value.trim() || !goToTurn.hidden || findPrompt(text,query.value.trim().toLowerCase())>=0))
      source.value="edit";
    if (row) showPreview(); else preview.textContent="";
    resize.disconnect();
    if (!row) {
      replaceSelection.hidden=pin.hidden=editReply.hidden=compare.hidden=true;
      preview.hidden=true;
      list.removeAttribute("aria-activedescendant");
      return;
    }
    row.setAttribute("aria-selected","true");
    list.setAttribute("aria-activedescendant",row.id);
    fitPreview();
    resize.observe(row.querySelector("span"));
    if (scroll) row.scrollIntoView({block:"nearest"});
  }
  function close(index,insertText=false) {
    remember();
    dialog.close();
    finish(index,insertText);
  }
  function hideExchange() {
    ++ticket;
    clearTimeout(previewTimer);
    view.hidden=back.hidden=inChat.hidden=true;
    by("historyHeading").textContent="Prompt history";
    by("exchangePrompt").textContent=notice.textContent="";
    reply.replaceChildren();
    by("exchangeEditedText").textContent="";
    copy.onclick=null;
  }
  let occurrence=0;
  function showHit(change) {
    const hits=view.querySelectorAll("mark");
    by("exchangeHits").hidden=hits.length<2;
    if (!hits.length) return;
    view.querySelector("mark[aria-current]")?.removeAttribute("aria-current");
    occurrence=change ? (occurrence+change+hits.length)%hits.length : 0;
    by("exchangeHitNumber").textContent=(occurrence+1)+" of "+hits.length+" in this exchange";
    by("exchangeHitBack").disabled=by("exchangeHitForward").disabled=hits.length===1;
    hits[occurrence].setAttribute("aria-current","true");
    hits[occurrence].scrollIntoView({block:"nearest"});
  }
  by("exchangeHitBack").onclick=()=>showHit(-1);
  by("exchangeHitForward").onclick=()=>showHit(1);
  function showExchange() {
    const item=read().prompts[selected];
    const copyQuestion=by("exchangeCopyPrompt");
    by("exchangeQuotePrompt").onclick=()=>{
      if (!Number.isSafeInteger(item.messageIndex)) return;
      remember();
      dialog.close();
      quote(item.original,item.messageIndex,false,"Question #"+item.number);
    };
    const caption=copyQuestion.querySelector("span");
    caption.textContent="Copy prompt";
    copyQuestion.onclick=async()=>{
      try {
        await window.codefactory.copyText(item.original);
        if (read()?.prompts[selected]===item) caption.textContent="Copied";
      } catch {
        if (read()?.prompts[selected]===item) notice.textContent="Select the prompt to copy it manually.";
      }
    };
    clearTimeout(previewTimer);
    if (view.hidden) {
      previousScroll=list.scrollTop;
      returnSelection=selected;
    }
    const turns=read().prompts;
    by("exchangeTurn").textContent="Turn "+(item.number ?? turns.length-selected);
    for (const [button,index] of [[earlier,selected+1],[later,selected-1]]) {
      const turn=turns[index];
      button.disabled=!Number.isSafeInteger(turn?.messageIndex);
      button.title=button.getAttribute("aria-label")+(turn?.number ? " · #"+turn.number : "");
      button.onclick=()=>{selected=index;showExchange();};
    }
    const rank=matchOrder.indexOf(selected);
    const position=by("exchangePosition");
    by("historyHitsLabel").hidden=previous.hidden=next.hidden=position.hidden=!scan || rank<0;
    previous.textContent="Newer"+(rank>0 ? " · #"+turns[matchOrder[rank-1]].number : "");
    next.textContent="Older"+(rank>=0 && rank+1<matchOrder.length ? " · #"+turns[matchOrder[rank+1]].number : "");
    if (scan) position.textContent=(scope.value==="replies" ? "Reply " : "Exchange ")+
      (rank+1)+" of "+matchOrder.length+(more.hidden ? "" : "+");
    const edit=by("exchangeEdit"), value=textOf(item);
    edit.hidden=value===item.original;
    const needle=query.value.trim().toLowerCase();
    const editOnly=needle && scope.value!=="replies" && findPrompt(value,needle)>=0 &&
      findPrompt(item.original,needle)<0 && !scan?.snippets[selected];
    edit.open=!edit.hidden && !!editOnly;
    edit.querySelector("summary").textContent=editOnly ? "Match only in your unsent edit" : "Unsent edit";
    by("exchangeEditedText").textContent=edit.hidden ? "" : value;
    previous.disabled=rank<=0;
    next.disabled=rank<0 || rank+1>=matchOrder.length;
    let end=rank+1;
    while (scan?.snippets[selected] && end<matchOrder.length &&
        matchOrder[end]===matchOrder[end-1]+1 && scan.snippets[matchOrder[end]]===scan.snippets[selected]) end++;
    skipTo=matchOrder[end];
    by("skipReplies").hidden=rank<0 || end<=rank+1 || skipTo===undefined;
    if (!by("skipReplies").hidden) by("skipReplies").textContent="Skip "+(end-rank-1)+" replies to #"+(read().prompts[skipTo].number ?? skipTo+1);
    by("returnGroup").hidden=returnIndex===undefined;
    if (returnIndex!==undefined) by("returnGroup").textContent="Back to #"+(read().prompts[returnIndex].number ?? returnIndex+1);
    copyBoth.textContent="Copy Markdown";
    copyBoth.disabled=copy.disabled=quoteBoth.disabled=quoteExchange.disabled=true;
    quoteSelection.hidden=true;
    quoteSelection.onclick=null;
    copy.onclick=null;
    reply.replaceChildren();
    by("historyHeading").textContent="Original exchange";
    by("exchangePrompt").textContent=item.original;
    if (scope.value!=="replies" && query.value.trim()) {
      by("exchangePrompt").replaceChildren();
      appendSearchHighlights(by("exchangePrompt"),item.original,patternFor(query.value.trim()));
    }
    notice.textContent="Loading reply…";
    view.hidden=back.hidden=inChat.hidden=false;
    by("exchangeContent").scrollTop=0;
    showHit(0);
    if (!view.contains(document.activeElement) || document.activeElement?.disabled) back.focus();
    exchange(item.messageIndex,++ticket);
  }
  show.onclick=showExchange;
  function clearJump() {
    suspended=undefined;
    resume.hidden=true;
    by("chat").querySelector(".history-target")?.classList.remove("history-target");
  }
  inChat.onclick=()=>{
    const item=read()?.prompts[selected];
    if (!item) return;
    // Ignore any list page still in flight. Otherwise closing this dialog
    // would hand that response to arrow-key recall and replace the draft.
    read().ticket=undefined;
    clearTimeout(timer);
    timer=undefined;
    suspended=item;
    resume.hidden=false;
    if (!showInChat(item.messageIndex,article=>{
      if (suspended!==item) return;
      article.classList.add("history-target");
      article.tabIndex=-1;
      article.focus({preventScroll:true});
    })) {
      clearJump();
      notice.textContent="This turn is unavailable. Try again after loading finishes.";
      return;
    }
    dialog.close();
    resume.focus({preventScroll:true});
  };
  resume.onclick=()=>{
    if (suspended!==read()?.prompts[selected]) return dismiss();
    clearJump();
    dialog.showModal();
    showExchange();
  };
  by("prompt").addEventListener("input",()=>{if (suspended) dismiss();});
  function step(target) {
    if (target===undefined) return;
    selected=target;
    // Refresh expands a collapsed group containing this turn.
    refresh();
    showExchange();
  }
  previous.onclick=()=>step(matchOrder[matchOrder.indexOf(selected)-1]);
  next.onclick=()=>step(matchOrder[matchOrder.indexOf(selected)+1]);
  by("skipReplies").onclick=()=>{returnIndex=selected;step(skipTo);};
  by("returnGroup").onclick=()=>{const target=returnIndex;returnIndex=undefined;step(target);};
  function receiveExchange(message) {
    if (!dialog.open || message.ticket!==ticket) return;
    if (view.hidden) {
      if (message.ticket!==previewTicket) return;
      if (!message.reply && !goToTurn.hidden) {
        count.textContent=message.error || "No saved reply for this prompt.";
        quoteRow.hidden=true;
        source.value="sent";
        source.options[0].disabled=true;
        showPreview();
        return;
      }
      if (!message.reply || message.prompt?.replace(/\r\n?/g,"\n")!==read()?.prompts[selected]?.original) return;
      previewReply=message.reply;
      source.options[0].textContent=message.truncated ? "Reply · first 200,000 characters" : "Reply";
      if (source.value==="reply") {
        showPreview();
        preview.querySelector("mark")?.scrollIntoView({block:"nearest",container:"nearest"});
      }
      return;
    }
    if (message.error || message.prompt?.replace(/\r\n?/g,"\n")!==read()?.prompts[selected]?.original) {
      notice.textContent=message.error || "The conversation changed. Reopen prompt history to try again.";
      return;
    }
    if (!message.reply) {
      notice.textContent="No saved reply for this prompt.";
      return;
    }
    if (source.value==="reply" && selected===returnSelection) {
      previewReply=message.reply;
      source.options[0].textContent=message.truncated ? "Reply · first 200,000 characters" : "Reply";
      showPreview();
    }
    markdownReply(reply,{interactiveLinks:false,headingOffset:2,decorateCell:decorateDesktopCell}).append(message.reply,true);
    notice.textContent=message.truncated ? "Preview limited to the first 200,000 characters." : "";
    if (scan) {
      const walker=document.createTreeWalker(reply,NodeFilter.SHOW_TEXT);
      const nodes=[];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const text of nodes) {
        const marked=document.createDocumentFragment();
        appendSearchHighlights(marked,text.data,patternFor(scan.query));
        if (marked.childElementCount) text.replaceWith(marked);
      }
      showHit(0);
    }
    copy.disabled=quoteBoth.disabled=quoteExchange.disabled=false;
    const turn=read().prompts[selected];
    copyBoth.disabled=!!message.truncated;
    copyBoth.title=message.truncated ? "The full reply exceeds the preview limit" : "Copy the turn number, prompt and reply as Markdown";
    copyBoth.onclick=async()=>{
      try {
        await window.codefactory.copyText("## Turn #"+turn.number+"\n\n### Question\n\n"+turn.original+"\n\n### Reply\n\n"+message.reply);
        if (ticket===message.ticket) copyBoth.textContent="Copied Markdown";
      } catch {
        if (ticket===message.ticket) notice.textContent="Unable to copy the exchange.";
      }
    };
    quoteBoth.querySelector("span").textContent=message.truncated ? "Quote both (preview)" : "Quote both";
    quoteExchange.querySelector("span").textContent=message.truncated ? "Quote preview" : "Quote reply";
    function insertQuote(text,both=false) {
      if (!text?.trim() || !Number.isSafeInteger(message.replyIndex)) return;
      remember();
      dialog.close();
      quote(text,message.replyIndex,both,undefined,replaceOnLoad===ticket);
    }
    quoteExchange.onclick=()=>insertQuote(message.reply);
    quoteBoth.onclick=()=>insertQuote("Question\n"+read().prompts[selected].original+"\n\nReply\n"+message.reply,true);
    quoteSelection.onclick=()=>insertQuote(selectedReply());
    if (quoteOnLoad===ticket) quoteExchange.click();
    const copyLabel=copy.querySelector("span");
    copyLabel.textContent=message.truncated ? "Copy preview" : "Copy reply";
    copy.onclick=async()=>{
      try {
        await window.codefactory.copyText(message.reply);
        if (ticket===message.ticket) copyLabel.textContent="Copied";
      } catch {
        if (ticket===message.ticket) notice.textContent="Could not copy. Select the reply text to copy manually.";
      }
    };
  }
  back.onclick=()=>{
    hideExchange();
    if (selected!==returnSelection) select(returnSelection,false);
    list.scrollTop=previousScroll;
    by("historyOption-"+selected)?.scrollIntoView({block:"nearest"});
    show.focus({preventScroll:true});
  };
  function receiveReplyPage(message) {
    const session=read();
    if (!dialog.open || !session) return;
    if (!scan || scan.query!==message.replyQuery || scan.before!==message.replyBefore || !!message.wholeWord!==scan.wholeWord || !!message.allWords!==scan.allWords || !!message.across!==scan.across) return refresh();
    // Keep edits and the parked draft. Append only prompts not already loaded
    // by arrow navigation or a previous query in this recall session.
    for (let i=0;i<message.prompts.length;i++) {
      const original=message.prompts[i].replace(/\r\n?/g,"\n"), messageIndex=message.messageIndexes[i];
      const loaded=session.prompts[scan.snippets.length];
      if (loaded && (loaded.messageIndex!==messageIndex || loaded.original!==original)) {
        return refresh("The conversation changed. Reopen prompt history.");
      }
      if (!loaded) session.prompts.push({original,messageIndex,number:message.promptNumbers?.[i]});
      scan.snippets.push(message.replySnippets[i]);
    }
    scan.split=(scan.split || 0)+(message.splitMatches || 0);
    scan.before=message.before;
    if (session.prompts.length===scan.snippets.length) session.before=message.before;
    refresh();
  }
  function refresh(error) {
    const session=read();
    if (!dialog.open || !session) return;
    const term=query.value.trim().toLowerCase(), pattern=patternFor(query.value.trim());
    const reference=term.match(/^(?:turn\s*#?|#)\s*([1-9]\d*)$/);
    by("turnLookup").hidden=!reference;
    const direct=by("historyNumericTurn");
    const numeric=/^[1-9]\d*$/.test(term) ? session.prompts.findIndex(item=>item.number===Number(term)) : -1;
    direct.hidden=numeric<0;
    if (numeric>=0) {
      direct.textContent="Open turn "+term;
      direct.onclick=()=>{
        const prior=selected;
        selected=numeric;
        showExchange();
        returnSelection=prior;
      };
    }
    const turn=reference && !literal.checked && Number(reference[1]);
    goToTurn.hidden=!turn;
    if (turn) goToTurn.textContent="Go to turn "+turn;
    const widen=by("widenHistory");
    widen.hidden=true;
    groupStarts.clear();
    if (!term && scope.value==="replies") {
      list.replaceChildren();
      select(undefined,false);
      more.hidden=true;
      count.textContent="Type a search to find replies. Enter opens the original exchange.";
      return;
    }
    const rows=[];
    let matches=0;
    const numbers=allWords.checked && !whole.checked ? term.split(/\s+/).filter(t=>/^\d+$/.test(t)) : [];
    const ranked=session.prompts.map((item,index)=>index);
    if (numbers.length) {
      const exact=ranked.map(index=>{
        const item=session.prompts[index], parts=[scan?.snippets[index]];
        if (scope.value!=="replies") parts.push(item.original,textOf(item));
        const values=new Set(parts.join(" ").match(/\d+/g));
        return numbers.every(number=>values.has(number));
      });
      ranked.sort((a,b)=>Number(exact[b])-Number(exact[a]));
    }
    ranked.forEach(index=>{
      const item=session.prompts[index];
      const prompt=textOf(item);
      const promptAt=turn ? item.number===turn ? 0 : -1 : scope.value==="replies" && term ? -1 : findPrompt(prompt,term);
      const originalAt=turn || prompt===item.original || (scope.value==="replies" && term) ? -1 : findPrompt(item.original,term);
      const answer=scan?.snippets[index] || "";
      if ((!answer && promptAt<0 && originalAt<0) || ++matches>limit) return;
      const row=document.createElement("div"), number=document.createElement("small"), snippet=document.createElement("span");
      row.id="historyOption-"+index;
      row.dataset.index=index;
      row.setAttribute("role","option");
      row.setAttribute("aria-selected","false");
      number.textContent=item.number ? "#"+item.number : String(index+1);
      function excerpt(parent,text,at) {
        const begin=Math.max(0,at-32);
        const value=(begin ? "…" : "")+text.slice(begin,at+term.length+160);
        appendSearchHighlights(parent,value,pattern);
      }
      if (scan) {
        const origin=document.createElement("span");
        origin.className="history-origin";
        origin.textContent="Sent · ";
        const sentAt=item.original===prompt ? promptAt : originalAt;
        if (sentAt>=0) excerpt(origin,item.original,sentAt);
        else if (scan.across && answer) {
          const starts=term.split(/\s+/).map(part=>findPrompt(item.original,part)).filter(pos=>pos>=0).sort((a,b)=>a-b);
          let end=0;
          for (const pos of starts) {
            if (pos<end) continue;
            excerpt(origin,item.original,pos);
            end=pos+term.length+160;
          }
          if (!starts.length) origin.append(item.original.trim().slice(0,180));
        } else origin.append(item.original.trim().replace(/\s+/g," ").slice(0,180));
        if (prompt!==item.original) {
          if (promptAt>=0) {
            origin.append(" · Unsent match · ");
            excerpt(origin,prompt,promptAt);
          } else origin.append(" · Unsent edit available");
        }
        snippet.append(origin);
        if (answer) {
          snippet.append("Reply · ");
          appendSearchHighlights(snippet,answer,pattern);
        }
      } else {
        if (originalAt>=0 && term) {
          snippet.append("Sent · ");
          excerpt(snippet,item.original,originalAt);
          if (promptAt>=0) snippet.append(" · ");
        }
        if (promptAt>=0) {
          if (prompt!==item.original) snippet.append("Edited · ");
          excerpt(snippet,prompt,promptAt);
        } else snippet.append(" · Unsent edit available");
      }
      row.append(number,snippet);
      row.onclick=()=>{select(index,false);list.focus({preventScroll:true});};
      row.ondblclick=()=>{if (scan || scope.value==="replies") show.click(); else close(index);};
      rows.push(row);
    });
    matchOrder=rows.map(row=>+row.dataset.index);
    if (term && !scan && !turn) rows.forEach((row,i)=>{
      const snippet=row.lastElementChild, text=snippet.textContent;
      const difference=promptDifference(text,rows[i-1]?.lastElementChild.textContent || "") ||
        promptDifference(text,rows[i+1]?.lastElementChild.textContent || "");
      if (!difference) return;
      // Avoid splitting a search highlight or changing the accessible text.
      let offset=difference.start;
      for (const node of snippet.childNodes) {
        if (offset>=node.textContent.length) { offset-=node.textContent.length; continue; }
        if (node.nodeType===Node.TEXT_NODE && offset+difference.length<=node.length) {
          const range=new Range();
          range.setStart(node,offset);
          range.setEnd(node,offset+difference.length);
          range.surroundContents(document.createElement("strong"));
        }
        break;
      }
    });
    // Keep repeated sent questions separate from matching replies.
    const prompts=scan && scope.value==="both" ? rows.map(row=>{
      const index=+row.dataset.index,item=session.prompts[index];
      return !scan.snippets[index] && textOf(item)===item.original && item.original.length<2048 ? item.original : null;
    }) : [];
    const repeated=new Map(promptRuns(prompts).map(group=>[group.start,group]));
    const visible=[];
    for (let i=0;i<rows.length;) {
      const row=rows[i], index=+row.dataset.index, answer=scan?.snippets[index];
      let end=i+1;
      while (answer && end<rows.length && +rows[end].dataset.index===index+end-i &&
          scan.snippets[+rows[end].dataset.index]===answer) end++;
      const run=repeated.get(i);
      let values;
      if (run) {
        const changes=prompts.slice(i,run.end).map(text=>text.slice(run.before.length,text.length-run.after.length));
        if (changes.every(value=>value.length<=24) && +rows[run.end-1].dataset.index===index+run.end-i-1) {
          end=run.end;
          values=changes.join(", ");
        }
      }
      const last=+rows[end-1].dataset.index;
      if (end>i+1) {
        const toggle=document.createElement("button"), firstTurn=session.prompts[index], lastTurn=session.prompts[last];
        if ((selected>index && selected<=last) || (wanted!==undefined &&
            session.prompts.slice(index+1,last+1).some(item=>item.messageIndex===wanted))) expandedGroups.add(index);
        const expanded=expandedGroups.has(index);
        for (let j=i;j<end;j++) groupStarts.set(+rows[j].dataset.index,index);
        toggle.type="button";
        toggle.className="side-small";
        toggle.textContent=(expanded ? "Collapse" : "Expand")+" "+(end-i)+(values ? " questions · "+values : " replies")+" · #"+(firstTurn.number ?? index+1)+"–"+(lastTurn.number ?? last+1);
        toggle.setAttribute("aria-expanded",String(expanded));
        toggle.title="Right to expand, Left to collapse";
        toggle.setAttribute("aria-keyshortcuts","ArrowLeft ArrowRight");
        toggle.onclick=event=>{
          event.stopPropagation();
          select(index,false);
          if (expanded) expandedGroups.delete(index); else expandedGroups.add(index);
          refresh();
          by(row.id)?.querySelector("button")?.focus();
        };
        row.append(toggle);
        if (expanded) visible.push(...rows.slice(i,end));
        else visible.push(row);
      } else visible.push(row);
      i=end;
    }
    if (!scan && !turn) {
      const values=rows.map(row=>{
        const item=session.prompts[+row.dataset.index];
        return item.original===textOf(item) && row.lastElementChild.textContent===item.original ? item.original : null;
      });
      // Insert backwards so that caption nodes never affect the option indices.
      for (const {start,end,before,after} of promptRuns(values).reverse()) {
        const caption=document.createElement("div");
        caption.className="history-caption";
        caption.setAttribute("aria-hidden","true");
        appendSearchHighlights(caption,before,pattern);
        const slot=document.createElement("span");
        slot.className="history-slot";
        caption.append(slot);
        appendSearchHighlights(caption,after,pattern);
        const columns=document.createElement("div");
        columns.className="history-columns";
        const reference=document.createElement("span");
        reference.textContent="Turn";
        columns.append("Value",reference);
        caption.append(columns);
        visible.splice(start,0,caption);
        for (let i=start;i<end;i++) {
          const word=document.createElement("strong"), row=rows[i];
          const value=values[i].slice(before.length,values[i].length-after.length);
          const snippet=row.lastElementChild, number=row.firstElementChild;
          row.dataset.difference=before.length;
          row.title=values[i];
          row.setAttribute("aria-label","Turn "+number.textContent.replace(/^#/,"")+" "+values[i]);
          snippet.replaceChildren();
          appendSearchHighlights(word,value,pattern);
          snippet.append(word);
        }
      }
    }
    const top=list.scrollTop;
    list.replaceChildren(...visible);
    list.scrollTop=top;
    if (wanted!==undefined) {
      const row=rows.find(r=>session.prompts[+r.dataset.index].messageIndex===wanted);
      if (row) {selected=+row.dataset.index;wanted=undefined;}
    }
    select(rows.some(r=>+r.dataset.index===selected) ? selected : rows.length ? +rows[0].dataset.index : undefined,true);
    // Keep requests serial and stop after ten pages even for a sparse query.
    const older=(scan || session).before!==null;
    goToTurn.disabled=!rows.length;
    goToTurn.onclick=()=>showExchange();
    // An exact hit at the page boundary still needs the preceding exchange.
    const needsNeighbor=turn && matches && selected===session.prompts.length-1;
    if (!error && older && !timer && !session.ticket && remainingPages>0 && matches<limit && (!(turn && matches) || needsNeighbor)) {
      remainingPages--;
      load(scan);
    }
    more.hidden=!!(turn && matches) || (!older && matches<=limit);
    more.disabled=!!(session.ticket || timer);
    more.textContent=more.disabled ? "Loading…" : error ? "Try again" : scan ? "Search older replies" : "Load older prompts";
    if (scan) {
      const what=scope.value==="both" ? "exchanges" : "replies";
      count.textContent=error || (matches ? rows.length+" matching "+(rows.length===1 ? (what==="replies" ? "reply" : "exchange") : what)+" · Enter opens exchange" :
        more.disabled ? "Searching "+what+"…" : "No matching "+what+(older ? " so far." : "."));
      if (scope.value==="replies" && !matches && !more.disabled && !error) {
        const available=session.prompts.filter(item=>findPrompt(textOf(item),term)>=0 || findPrompt(item.original,term)>=0).length;
        widen.textContent="Search questions too ("+available+(session.before===null ? "" : "+")+")";
        widen.hidden=!available && session.before===null;
        widen.onclick=()=>{scope.value="both";scope.onchange();};
      }
      if (scope.value==="both" && allWords.checked && !error && !more.disabled &&
          (scan.across || !matches && scan.split)) {
        widen.hidden=false;
        widen.textContent=scan.across ? "Match each side separately" :
          "Include split exchanges ("+scan.split+(older ? "+" : "")+")";
        widen.onclick=()=>across.click();
      }
      if (groupStarts.size && !error) {
        count.append(" · → expand, ← collapse");
        const group=list.querySelector('[aria-selected="true"] button[aria-expanded="false"]');
        if (group) count.append(" · ↓ skips the rest of "+group.textContent.split(" · ").at(-1));
      }
      return;
    }
    const single=matches===1 && !older && session.prompts.length===1;
    count.textContent=error || (single ? "1 prompt" : matches ? rows.length+" of "+total(session)+" prompts · "+(numbers.length ? "Exact numbers first" : "Newest first") :
      session.ticket ? "Searching…" : older ? "No matches in the prompts loaded so far." : "No matching prompts.");
    if (turn && matches && scope.value!=="prompts") count.textContent="Reply to turn "+turn+" · Enter opens exchange";
    if (turn && !matches && !session.ticket && !error) {
      const turns=session.prompts.map(item=>item.number).filter(Number.isSafeInteger);
      if (!turns.length) return;
      const nearest=turns.reduce((a,b)=>Math.abs(a-turn)<=Math.abs(b-turn) ? a : b);
      count.textContent=(older ? "Loaded turns " : "Available turns ")+Math.min(...turns)+"–"+Math.max(...turns)+". No turn "+turn+" in this range.";
      goToTurn.disabled=false;
      goToTurn.textContent="Go to nearest · #"+nearest;
      goToTurn.onclick=()=>{
        // Keep the original query intact for Search as text.
        selected=session.prompts.findIndex(item=>item.number===nearest);
        showExchange();
      };
    }
  }
  const match=by("historyMatch"), options=by("historyOptions");
  match.onclick=()=>{
    options.hidden=!options.hidden;
    match.setAttribute("aria-expanded",String(!options.hidden));
  };
  function showCriteria() {
    by("historyAcrossOption").hidden=scope.value!=="both" || !allWords.checked;
    const active=Number(whole.checked)+Number(allWords.checked)+Number(across.checked && !by("historyAcrossOption").hidden);
    match.textContent="Match options"+(active ? " ("+active+")" : "");
    by("resetHistorySearch").hidden=!query.value && scope.value==="prompts" && !active;
  }
  function reset(saved) {
    showCriteria();
    clearTimeout(timer);
    returnIndex=undefined;
    wanted=saved?.message;
    expandedGroups.clear();
    const lookup=!literal.checked && /^(?:turn\s*#?|#)\s*[1-9]\d*$/i.test(query.value.trim());
    scan=!lookup && scope.value!=="prompts" && query.value.trim() ? {query:query.value.trim(),snippets:[],wholeWord:whole.checked,allWords:allWords.checked,across:across.checked && !by("historyAcrossOption").hidden} : undefined;
    timer=scan && setTimeout(()=>{timer=undefined;refresh();},150);
    selected=undefined;
    remainingPages=10;
    limit=saved?.limit || 40;
    list.scrollTop=0;
    refresh();
  }
  function open() {
    if (suspended) return resume.click();
    if (!start()) return;
    dialog.showModal();
    const saved=searches.get(key());
    query.value=saved?.query || "";
    literal.checked=!!saved?.literal;
    scope.value=saved?.scope || "prompts";
    whole.checked=!!saved?.whole;
    allWords.checked=!!saved?.all;
    across.checked=!!saved?.across;
    if (!options.hidden) match.click();
    showCriteria();
    updateSearchLabel();
    query.focus();
    if (saved) {query.select();return reset(saved);}
    expandedGroups.clear();
    selected=read().index;
    limit=Math.max(40,selected+1);
    remainingPages=2;
    refresh();
  }
  function dismiss() {
    clearJump();
    pinnedReply=undefined;
    pinned.hidden=true;
    clearTimeout(timer);
    timer=scan=returnIndex=undefined;
    expandPreview(false);
    if (dialog.open) dialog.close();
    hideExchange();
    list.replaceChildren();
    resize.disconnect();
    query.value=preview.textContent=count.textContent="";
  }
  by("openPromptHistory").onclick=by("browsePrompts").onclick=open;
  by("closePromptHistory").onclick=()=>close();
  dialog.oncancel=event=>{event.preventDefault();if (!view.hidden) back.click();else if (dialog.classList.contains("expanded-preview")) expandPreview(false);else close();};
  dialog.onclose=()=>{if (!dialog.open && !suspended) dismiss();};
  function updateSearchLabel() {
    const target=scope.value==="both" ? "prompts and replies" : scope.value==="replies" ? "saved replies" : "your prompts";
    query.placeholder=scope.value==="both" ? "Search history" : scope.value==="replies" ? "Search replies" : "Search prompts";
    query.setAttribute("aria-label","Search "+target+" in this chat");
  }
  scope.onchange=()=>{updateSearchLabel();reset();query.focus();};
  query.oninput=()=>{literal.checked=false;reset();};
  whole.onchange=allWords.onchange=across.onchange=()=>reset();
  by("resetHistorySearch").onclick=()=>{
    searches.delete(key());
    query.value="";scope.value="prompts";whole.checked=allWords.checked=across.checked=false;
    updateSearchLabel();
    reset();
    query.focus();
  };
  quoteRow.onclick=()=>{showExchange();quoteOnLoad=ticket;};
  more.onclick=()=>{limit+=40;remainingPages=10;refresh();};
  edit.onclick=()=>close(selected);
  insert.onclick=()=>close(selected,source.value==="reply" ? {source:"reply",text:preview.textContent} :
    source.value==="sent" ? "sent" : true);
  dialog.addEventListener("keydown",event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if (event.altKey && event.key==="Enter" && (!view.hidden || !quoteRow.hidden)) {
      event.preventDefault();
      (view.hidden ? quoteRow : quoteExchange).click();
      return;
    }
    if (event.key==="Escape" && !view.hidden) {
      event.preventDefault();
      event.stopPropagation();
      back.click();
      return;
    }
    if (![query,list].includes(event.target)) return;
    if (event.key==="Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key==="Enter") {
      event.preventDefault();
      (event.ctrlKey || event.metaKey ? insert : scan || scope.value!=="prompts" ? show : edit).click();
      return;
    }
    if (["ArrowRight","ArrowLeft"].includes(event.key) && groupStarts.has(selected) &&
        !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
        (event.target!==query || query.selectionStart===query.value.length)) {
      const index=groupStarts.get(selected), open=event.key==="ArrowRight";
      if (expandedGroups.has(index)===open) return;
      event.preventDefault();
      selected=index;
      if (open) expandedGroups.add(index); else expandedGroups.delete(index);
      refresh();
      return;
    }
    if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const row=list.querySelector('[aria-selected="true"]');
    const next=event.key==="ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
    if (next) select(+next.dataset.index,true);
  });
  return {isOpen:()=>dialog.open,refresh,position,dismiss,receiveExchange,receiveReplyPage};
}
