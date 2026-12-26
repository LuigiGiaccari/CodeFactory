// Share the recall session and its bounded history pages with arrow navigation.
// Browsing changes only the preview until a prompt is selected.
function createPromptHistory(by,{start,read,load,finish,exchange}) {
  const dialog=by("promptHistoryDialog"), query=by("historyQuery"), list=by("historyMatches");
  const more=by("historyMore"), count=by("historyCount"), preview=by("historyPreview");
  const edit=by("historyEdit"), insert=by("historyInsert");
  const show=by("showExchange"), view=by("historyExchange"), back=by("backToHistory");
  const reply=by("exchangeReply"), notice=by("exchangeNotice");
  let ticket=0, previousScroll=0;
  const replies=by("historyReplies");
  let selected, limit, remainingPages, scan, timer;
  const textOf=item=>item.state?.text ?? item.original;
  const total=session=>session.prompts.length+(session.before===null ? "" : "+");
  const position=session=>(session.index+1)+" of "+total(session);
  // Keep the full text available whenever a snippet omits text or wraps
  // whitespace. A shorter prompt only needs its selected row.
  function fitPreview() {
    const snippet=list.querySelector('[aria-selected="true"] span');
    const text=preview.textContent;
    preview.hidden=!snippet || (!scan && !/[\r\n\t]| {2}/.test(text) &&
      snippet.textContent.endsWith(text) && snippet.scrollWidth<=snippet.clientWidth);
  }
  const resize=new ResizeObserver(fitPreview);
  function select(index,scroll) {
    selected=index;
    const active=list.querySelector('[aria-selected="true"]');
    if (active) active.setAttribute("aria-selected","false");
    const row=by("historyOption-"+index);
    const text=row ? textOf(read().prompts[index]) : "";
    edit.disabled=!row;
    show.disabled=!row || !Number.isSafeInteger(read().prompts[index].messageIndex);
    insert.disabled=!text.trim();
    preview.textContent=text;
    preview.scrollTop=0;
    resize.disconnect();
    if (!row) {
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
    dialog.close();
    finish(index,insertText);
  }
  function hideExchange() {
    ++ticket;
    view.hidden=back.hidden=true;
    by("historyHeading").textContent="Prompt history";
    by("exchangePrompt").textContent=notice.textContent="";
    reply.replaceChildren();
  }
  show.onclick=()=>{
    const item=read().prompts[selected];
    previousScroll=list.scrollTop;
    by("historyHeading").textContent="Original exchange";
    by("exchangePrompt").textContent=item.original;
    notice.textContent="Loading reply…";
    view.hidden=back.hidden=false;
    by("exchangeContent").scrollTop=0;
    back.focus();
    exchange(item.messageIndex,++ticket);
  };
  function receiveExchange(message) {
    if (!dialog.open || view.hidden || message.ticket!==ticket) return;
    if (message.error || message.prompt?.replace(/\r\n?/g,"\n")!==read()?.prompts[selected]?.original) {
      notice.textContent=message.error || "The conversation changed. Reopen prompt history to try again.";
      return;
    }
    if (!message.reply) {
      notice.textContent="No saved reply for this prompt.";
      return;
    }
    markdownReply(reply,{interactiveLinks:false,headingOffset:2,decorateCell:decorateDesktopVerdict}).append(message.reply,true);
    notice.textContent=message.truncated ? "Preview limited to the first 200,000 characters." : "";
  }
  back.onclick=()=>{
    hideExchange();
    list.scrollTop=previousScroll;
    show.focus({preventScroll:true});
  };
  function receiveReplyPage(message) {
    const session=read();
    if (!dialog.open || !session) return;
    if (!scan || scan.query!==message.replyQuery || scan.before!==message.replyBefore) return refresh();
    // Keep edits and the parked draft. Append only prompts not already loaded
    // by arrow navigation or a previous query in this recall session.
    for (let i=0;i<message.prompts.length;i++) {
      const original=message.prompts[i].replace(/\r\n?/g,"\n"), messageIndex=message.messageIndexes[i];
      const loaded=session.prompts[scan.snippets.length];
      if (loaded && (loaded.messageIndex!==messageIndex || loaded.original!==original)) {
        return refresh("The conversation changed. Reopen prompt history.");
      }
      if (!loaded) session.prompts.push({original,messageIndex});
      scan.snippets.push(message.replySnippets[i]);
    }
    scan.before=message.before;
    if (session.prompts.length===scan.snippets.length) session.before=message.before;
    refresh();
  }
  function refresh(error) {
    const session=read();
    if (!dialog.open || !session) return;
    const pattern=query.value.trim(), term=pattern.toLowerCase();
    const rows=[];
    let matches=0;
    session.prompts.forEach((item,index)=>{
      const text=scan ? scan.snippets[index] || "" : textOf(item);
      const at=term ? text.toLowerCase().indexOf(term) : 0;
      if (at<0 || ++matches>limit) return;
      const row=document.createElement("div"), number=document.createElement("small"), snippet=document.createElement("span");
      row.id="historyOption-"+index;
      row.dataset.index=index;
      row.setAttribute("role","option");
      row.setAttribute("aria-selected","false");
      number.textContent=String(index+1);
      const begin=Math.max(0,at-32);
      if (scan) snippet.append("Reply · ");
      else if (text!==item.original) snippet.append("Edited · ");
      if (begin) snippet.append("…");
      snippet.append(text.slice(begin,at));
      if (term) {
        const mark=document.createElement("mark");
        mark.textContent=text.slice(at,at+term.length);
        snippet.append(mark);
      }
      snippet.append(text.slice(at+term.length,at+term.length+160));
      row.append(number,snippet);
      row.onclick=()=>{select(index,false);list.focus({preventScroll:true});};
      row.ondblclick=()=>close(index);
      rows.push(row);
    });
    const top=list.scrollTop;
    list.replaceChildren(...rows);
    list.scrollTop=top;
    select(rows.some(r=>+r.dataset.index===selected) ? selected : rows.length ? +rows[0].dataset.index : undefined,true);
    // Keep requests serial and stop after ten pages even for a sparse query.
    const older=(scan || session).before!==null;
    if (!error && older && !timer && !session.ticket && remainingPages>0 && matches<limit) {
      remainingPages--;
      load(scan);
    }
    more.hidden=!older && matches<=limit;
    more.disabled=!!(session.ticket || timer);
    more.textContent=more.disabled ? "Loading…" : error ? "Try again" : scan ? "Search older replies" : "Load older prompts";
    if (scan) {
      count.textContent=error || (matches ? rows.length+" matching "+(rows.length===1 ? "reply" : "replies")+" · Prompt preview below" :
        more.disabled ? "Searching replies…" : older ? "No matching replies so far." : "No matching replies.");
      return;
    }
    const single=matches===1 && !older && session.prompts.length===1;
    count.textContent=error || (single ? "1 prompt" : matches ? rows.length+" of "+total(session)+" prompts · Newest first" :
      session.ticket ? "Searching…" : older ? "No matches in the prompts loaded so far." : "No matching prompts.");
  }
  function reset() {
    clearTimeout(timer);
    scan=replies.checked && query.value.trim() ? {query:query.value.trim(),snippets:[]} : undefined;
    timer=scan && setTimeout(()=>{timer=undefined;refresh();},150);
    selected=undefined;
    remainingPages=10;
    limit=40;
    list.scrollTop=0;
    refresh();
  }
  function open() {
    if (!start()) return;
    dialog.showModal();
    query.value="";
    replies.checked=false;
    updateSearchLabel();
    query.focus();
    selected=read().index;
    limit=Math.max(40,selected+1);
    remainingPages=2;
    refresh();
  }
  function dismiss() {
    clearTimeout(timer);
    timer=scan=undefined;
    if (dialog.open) dialog.close();
    hideExchange();
    list.replaceChildren();
    resize.disconnect();
    query.value=preview.textContent=count.textContent="";
  }
  by("openPromptHistory").onclick=by("browsePrompts").onclick=open;
  by("closePromptHistory").onclick=()=>close();
  dialog.oncancel=event=>{event.preventDefault();if (!view.hidden) back.click();else close();};
  dialog.onclose=()=>{if (!dialog.open) dismiss();};
  function updateSearchLabel() {
    query.placeholder=replies.checked ? "Search saved replies in this chat" : "Search your prompts in this chat";
    query.setAttribute("aria-label",query.placeholder);
  }
  replies.onchange=()=>{updateSearchLabel();reset();query.focus();};
  query.oninput=reset;
  more.onclick=()=>{limit+=40;remainingPages=10;refresh();};
  edit.onclick=()=>close(selected);
  insert.onclick=()=>close(selected,true);
  dialog.addEventListener("keydown",event=>{
    if (event.isComposing || event.defaultPrevented || ![query,list].includes(event.target)) return;
    if (event.key==="Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key==="Enter") {
      event.preventDefault();
      (event.ctrlKey || event.metaKey ? insert : edit).click();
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
