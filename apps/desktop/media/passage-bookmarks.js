// Store offsets in the rendered reply. Markdown delimiters, syntax spans and
// changes to interactive button labels must not shift a saved passage.
function bookmarkText(body,selection) {
  const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
  const nodes=[], ends=[];
  let text="";
  for (let node=walker.nextNode(); node; node=walker.nextNode()) {
    if (!node.length || node.parentElement.closest(".code-toolbar,.code-disclosure,.table-toolbar,.expanded-table-tools")) continue;
    // A folded sample precedes an identical prefix of the full code block.
    // Count that prefix only once, mapping selections in it to the full code.
    const sample=node.parentElement.closest(".code-excerpt");
    if (sample && (!selection || !sample.contains(selection.commonAncestorContainer))) continue;
    text+=node.data;
    nodes.push(node);
    ends.push(text.length);
  }
  return {nodes,ends,text};
}

function selectedPassage({nodes,text},index,range) {
  let offset=0, start, end;
  for (const node of nodes) {
    if (range.intersectsNode(node)) {
      start??=offset+(node===range.startContainer ? range.startOffset : 0);
      end=offset+(node===range.endContainer ? range.endOffset : node.length);
    }
    offset+=node.length;
  }
  if (start===undefined || !text.slice(start,end).trim()) return;
  return {index,start,text:text.slice(start,end)};
}

// The text and offsets above remain the navigation anchor. Store a separate
// readable excerpt when a selection crosses table cells.
function bookmarkExcerpt({nodes},item) {
  let offset=0, previous, excerpt="";
  for (const node of nodes) {
    const start=Math.max(0,item.start-offset), end=Math.min(node.length,item.start+item.text.length-offset);
    offset+=node.length;
    if (end<=start) continue;
    const cell=node.parentElement.closest("td,th");
    if (excerpt && previous!==cell) excerpt+=previous && previous.parentElement===cell?.parentElement ? " · " : "\n";
    excerpt+=node.data.slice(start,end);
    previous=cell;
  }
  return excerpt;
}

function restoreBookmark(items,{item,index}) {
  const present=items.findIndex(other=>samePassage(other,item));
  if (present>=0) return present;
  const position=Math.min(index,items.length);
  items.splice(position,0,item);
  return position;
}

function samePassage(a,b) {
  return a.index===b.index && a.start===b.start && a.text===b.text;
}

// If the user moved other passages since removing this one, retain those
// moves and insert beside a surviving neighbor in the new order.
function restorePreview(items,{item,after,before,from}) {
  const find=target=>target ? items.findIndex(p=>samePassage(p,target)) : -1;
  const next=find(after), previous=find(before);
  restoreBookmark(items,{item,index:next>=0 ? next : previous>=0 ? previous+1 : from});
}

function readBookmarks(value) {
  if (!value) return [];
  const items=JSON.parse(value);
  if (!Array.isArray(items) || !items.every(item=>Number.isSafeInteger(item?.index) && item.index>=0 &&
    Number.isSafeInteger(item.start) && item.start>=0 && typeof item.text==="string" && item.text.trim() &&
    typeof item.label==="string" && (item.excerpt===undefined || typeof item.excerpt==="string") &&
    (item.prompt===undefined || typeof item.prompt==="string") &&
    (item.context===undefined || typeof item.context==="string") &&
    (item.turn===undefined || Number.isSafeInteger(item.turn) && item.turn>=0))) throw Error("Invalid bookmark data");
  return items;
}

function bookmarkTerms(query,all) {
  const clean=query.trim();
  return clean ? (all ? clean.split(/\s+/) : [clean]) : [];
}
function bookmarkPattern(term,exact) {
  const literal=text=>text.replace(/[.*+?^\$\{\}()|[\]\\]/g,"\\$&");
  return exact ? term.split(/(\d+)/).map((chunk,i)=>i%2 ? "(?<!\\d)"+chunk+"(?!\\d)" : literal(chunk)).join("") : literal(term);
}
function bookmarkMatches(fields,terms,exact=false) {
  return terms.every(t=>{
    if (!exact) return fields.some(f=>f?.toLowerCase().includes(t.toLowerCase()));
    const pattern=new RegExp(bookmarkPattern(t,true),"iu");
    return fields.some(f=>f && pattern.test(f));
  });
}
function distinguishingPrompt(item,duplicates) {
  if (!item.prompt || duplicates.length<2) return "";
  const prompts=duplicates.map(other=>other.prompt?.split(/\s+/));
  const words=item.prompt.split(/\s+/);
  const n=words.findIndex((word,i)=>prompts.some(other=>other?.[i]!==word));
  return n<0 ? "" : words.slice(Math.max(0,n-2),n+2).join(" ").slice(0,80);
}

function passageSections(items,order,questions,repeated) {
  const ordered=order==="turn" ? [...items].sort((a,b)=>a.index-b.index || a.start-b.start) : items;
  const included=new Set();
  return ordered.map(item=>{
    const source=item.turn ? "Turn "+item.turn : "Message "+(item.index+1);
    const needed=questions || repeated?.get(item.excerpt || item.text)?.length>1;
    const question=needed && item.prompt && !included.has(source) ? "Question · "+item.prompt+"\n" : "";
    if (question) included.add(source);
    return {heading:source+(item.label ? " · "+item.label : ""),question,excerpt:item.excerpt||item.text};
  });
}

function passageText(items,order,questions) {
  return passageSections(items,order,questions).map(({heading,question,excerpt})=>heading+"\n"+question+excerpt).join("\n\n");
}

// Compare a single changed word in otherwise identical, adjacent excerpts.
// Retain the original string and offset for selection and bookmark lookup.
function adjacentPassageDifference(text,neighbours) {
  const words=/[\p{Letter}\p{Number}]+/gu;
  const tokens=[...text.matchAll(words)];
  if (tokens.length<4) return;
  for (const other of neighbours) {
    if (!other || text===other) continue;
    const adjacent=[...other.matchAll(words)];
    if (adjacent.length!==tokens.length) continue;
    const index=tokens.findIndex((match,i)=>match[0]!==adjacent[i][0]);
    if (index<0) continue;
    const match=tokens[index], replacement=adjacent[index][0];
    if (text.slice(0,match.index)+replacement+text.slice(match.index+match[0].length)===other) return match;
  }
}

function createPassageBookmarks({by,chat,status,goTo}) {
  const trigger=by("showBookmarks"), add=by("bookmarkPassage"), dialog=by("bookmarksDialog");
  const list=by("bookmarkList"), notice=by("bookmarkNotice"), close=by("closeBookmarks");
  const form=by("bookmarkForm"), label=by("bookmarkLabel"), preview=by("bookmarkPreview");
  const storageKey=id=>"codefactory.bookmarks."+id;
  const removals=new Map(), confirm=by("bookmarkConfirm");
  const search=by("bookmarkSearch"), order=by("bookmarkOrder"), tools=by("bookmarkTools");
  const source=item=>item.turn ? "Turn "+item.turn : "Message "+(item.index+1);
  const questions=by("bookmarkQuestions"), mode=by("bookmarkMode"), review=by("passageReview"), showSelected=by("reviewPassages");
  const prompt=by("prompt");
  const display=by("bookmarkDisplay"), heading=by("bookmarksTitle");
  display.onclick=()=>display.setAttribute("aria-expanded",String(display.getAttribute("aria-expanded")!=="true"));
  const sort=by("passageOrder"), include=by("passageQuestions"), only=by("passagesOnly");
  const headings=by("passageHeadings"), repeated=by("passageDisambiguate");
  const clear=by("passagesClear"), reset=by("passagesReset"), returns=new Map();
  let key, editing, outside, scroll, selected=[], picked=false;
  const visible=item=>Array.from(list.children).some(li=>samePassage(li.passage,item));
  const previewVisible=by("reviewVisiblePassages");
  let visibleOnly=false;
  const previewSelection=()=>visibleOnly ? selected.filter(visible) : selected;
  let priorSelections;
  const undoHidden=by("undoClearPassages"), editPassage=by("passageEdit");
  let reviewOptions=false, selectionSession=0;
  const selectVisible=by("passagesVisible"), copyNotice=by("passageCopyNotice");
  selectVisible.onchange=()=>{
    if (selectVisible.checked) {
      for (const {passage} of list.children)
        if (!selected.some(item=>samePassage(item,passage))) selected.push(passage);
    } else selected=selected.filter(item=>!visible(item));
    render();
  };
  by("copyPassages").onclick=async()=>{
    const count=previewSelection().length;
    try {
      await window.codefactory.copyText(review.querySelector("pre").textContent);
      copyNotice.textContent=count===1 ? "Copied 1 passage" : "Copied "+count+" passages";
    } catch {copyNotice.textContent="Copy failed";}
  };
  function prepareReview() {
    const total=list.childElementCount, count=selected.filter(visible).length;
    by("passagesVisibleCount").textContent="("+total+")";
    selectVisible.disabled=!total;
    selectVisible.checked=!!total && count===total;
    selectVisible.indeterminate=count>0 && count<total;
    review.hidden=true;
    heading.textContent="Bookmarks";
    const hidden=selected.filter(p=>!visible(p));
    previewVisible.hidden=!count || !hidden.length;
    previewVisible.textContent="Preview visible selection ("+count+")";
    showSelected.disabled=!selected.length;
    showSelected.textContent="Preview selected ("+selected.length+")";
    by("passagesSelected").textContent=hidden.length ? hidden.length+" hidden by filter" : "";
    only.hidden=!selected.length && !picked;
    only.textContent=picked ? "Back to filter" : "Show selected";
    clear.hidden=!hidden.length;
    const details=hidden.map(p=>source(p)+" · "+(p.label || p.text).slice(0,40)).join(" / ");
    clear.title="Clear hidden selections · "+details;
    clear.setAttribute("aria-label",clear.title);
    clear.onfocus=()=>{by("passagesSelected").textContent=details;};
    clear.onblur=()=>{by("passagesSelected").textContent=hidden.length ? hidden.length+" hidden by filter" : "";};
    reset.hidden=!search.value && !picked;
    undoHidden.hidden=!priorSelections;
  }
  const undoRemoval=by("undoPassageRemoval");
  const position=by("passagePosition"), keep=by("passageKeep");
  const insertionPoint=()=>position.value==="start" ? 0 : position.value==="end" ? prompt.value.length : prompt.selectionEnd;
  const numbers=by("bookmarkNumbers");
  const removalsInPreview=[];
  by("passageAtEnd").onclick=()=>{position.value="end";previewText();position.focus();};
  let customOrder=[], activePassage;
  function previewText() {
    copyNotice.textContent="";
    const custom=sort.querySelector('[value="custom"]');
    custom.disabled=!customOrder.length;
    const selection=previewSelection();
    const manual=customOrder.map(entry=>selection.find(p=>samePassage(entry,p))).filter(Boolean);
    const items=sort.value==="custom" ? manual.concat(selection.filter(p=>!manual.includes(p))) :
      sort.value==="recent" ? active().filter(p=>selection.some(item=>samePassage(p,item))) :
      sort.value==="turn" ? [...selection].sort((a,b)=>a.index-b.index || a.start-b.start) : [...selection];
    const hidden=items.filter(p=>!visible(p)).length;
    sort.hidden=items.length<2;
    editPassage.parentElement.hidden=sort.hidden;
    by("passageSummary").textContent=(visibleOnly ? "Visible selection · " : "")+(items.length===1 ? "Insert 1 selected passage" : "Insert "+items.length+" passages")+
      (hidden ? " · "+hidden+" outside filter “"+search.value+"”" : "");
    keep.hidden=!hidden || hidden===items.length;
    sort.parentElement.hidden=sort.hidden && keep.hidden;
    keep.onclick=()=>{
      selected=selected.filter(visible);
      removalsInPreview.length=0;
      previewText();
      (sort.hidden ? include : editPassage).focus();
    };
    const tracked=activePassage ? items.findIndex(item=>samePassage(item,activePassage)) : -1;
    const current=tracked>=0 ? tracked : Math.max(0,Math.min(editPassage.selectedIndex,items.length-1));
    const duplicates=Map.groupBy(items,p=>p.excerpt || p.text);
    repeated.parentElement.hidden=include.checked || !items.some(p=>duplicates.get(p.excerpt || p.text).length>1 && p.prompt);
    const hints=items.map(p=>{
      const question=!include.checked && !repeated.checked && duplicates.get(p.excerpt || p.text).length>1 && p.prompt;
      return question ? " · "+question.slice(0,90) : "";
    });
    editPassage.replaceChildren(...items.map((item,i)=>new Option((i+1)+". "+source(item)+" · "+(item.label || item.text).slice(0,42)+(!visible(item) ? " · Outside filter" : "")+hints[i])));
    editPassage.selectedIndex=current;
    const text=review.querySelector("pre");
    // Each clickable passage keeps its formatting and exact textContent.
    // Copy and Insert read this same sample, including each newline.
    const blocks=passageSections(items,sort.value,include.checked,repeated.checked ? duplicates : null).map(({heading,question,excerpt},index)=>{
      const block=document.createElement("span"), source=document.createElement("strong");
      block.className="passage-block";
      source.textContent=heading;
      if (hints[index]) source.dataset.hint=" · Preview only"+hints[index];
      if (!visible(items[index])) block.dataset.outside="";
      if (headings.checked) block.append(source,"\n");
      if (question) {
        const original=document.createElement("span");
        original.className="passage-question";
        original.textContent=question;
        block.append(original);
      }
      block.append(excerpt);
      block.onclick=()=>{
        if (window.getSelection()?.isCollapsed===false) return;
        editPassage.selectedIndex=index;
        editPassage.onchange();
      };
      return block;
    });
    text.replaceChildren(...blocks.flatMap((block,index)=>index ? ["\n\n",block] : [block]));
    editPassage.onchange=()=>{
      activePassage=items[editPassage.selectedIndex];
      by("passageUp").disabled=editPassage.selectedIndex<=0;
      by("passageDown").disabled=editPassage.selectedIndex>=items.length-1;
      blocks.forEach((block,index)=>block.setAttribute("aria-current",String(editPassage.selectedIndex===index)));
      blocks[editPassage.selectedIndex]?.scrollIntoView({block:"nearest"});
    };
    editPassage.onchange();
    const amend=step=>{
      const from=editPassage.selectedIndex;
      const [item]=items.splice(from,1);
      if (step) {
        items.splice(from+step,0,item);
        customOrder=items;
        sort.value="custom";
      } else {
        removalsInPreview.push({item,from,before:items[from-1],after:items[from],selection:selected.findIndex(p=>samePassage(p,item))});
        if (removalsInPreview.length>20) removalsInPreview.shift();
        selected=selected.filter(p=>!samePassage(item,p));
      }
      editPassage.selectedIndex=from+step;
      previewText();
      (!selected.length ? undoRemoval : sort.hidden ? include : editPassage).focus();
    };
    const last=removalsInPreview.at(-1);
    undoRemoval.hidden=!last;
    undoRemoval.title=last ? "Undo removal · "+source(last.item) : "Undo removal";
    undoRemoval.setAttribute("aria-label",undoRemoval.title);
    by("passageRemove").hidden=!items.length;
    undoRemoval.onclick=()=>{
      const removed=removalsInPreview.pop();
      if (!removed) return;
      restoreBookmark(selected,{index:removed.selection,item:removed.item});
      if (customOrder.length || sort.value==="custom") restorePreview(customOrder,removed);
      activePassage=removed.item;
      previewText();
      (sort.hidden ? include : editPassage).focus();
    };
    by("copyPassages").disabled=by("passageRemove").disabled=editPassage.disabled=!items.length;
    by("passageUp").onclick=()=>amend(-1);
    by("passageDown").onclick=()=>amend(1);
    by("passageRemove").onclick=()=>amend(0);
    const destination=by("passageDestination"), at=insertionPoint();
    const before=by("passageBefore"), after=by("passageAfter");
    before.hidden=!at;
    after.hidden=at===prompt.value.length;
    before.textContent=prompt.value.slice(Math.max(0,at-34),at);
    after.textContent=prompt.value.slice(at,at+34);
    by("passageAtEnd").hidden=!at || after.hidden;
    position.hidden=!prompt.value;
    by("insertPassages").textContent=prompt.value ? "Insert at "+position.value : "Insert into draft";
    if (!prompt.value) destination.textContent="Empty draft";
    else {
      const prefix=position.value==="cursor" && prompt.selectionStart!==at ? "After selection · " : "Draft · ";
      const marker=document.createElement("span");
      marker.className="passage-caret";
      marker.setAttribute("role","img");
      marker.setAttribute("aria-label","Insertion point");
      destination.replaceChildren(prefix+(at>32 ? "…" : "")+prompt.value.slice(Math.max(0,at-32),at),marker,
        prompt.value.slice(at,at+32)+(prompt.value.length>at+32 ? "…" : ""));
    }
    by("insertPassages").disabled=!items.length || prompt.readOnly || prompt.disabled;
  }
  only.onclick=()=>{picked=!picked;render();};
  clear.onclick=()=>{
    priorSelections=[...selected];
    selected=selected.filter(visible);
    render();
    undoHidden.focus();
  };
  undoHidden.onclick=()=>{
    selected=[...priorSelections,...selected.filter(item=>!priorSelections.some(p=>samePassage(item,p)))];
    priorSelections=undefined;
    render();
    showSelected.focus();
  };
  reset.onclick=()=>{picked=false;outside=undefined;search.value="";returns.delete(key);render();search.focus();};
  position.onchange=sort.onchange=include.onchange=headings.onchange=repeated.onchange=previewText;
  previewVisible.onclick=showSelected.onclick=event=>{
    visibleOnly=event.currentTarget===previewVisible;
    scroll=list.scrollTop;
    heading.textContent=visibleOnly ? "Preview visible selection" : "Preview insertion";
    sort.hidden=selected.length<2;
    review.hidden=false;
    if (!reviewOptions) {
      sort.value=order.value;
      include.checked=repeated.checked=false;
      headings.checked=true;
      reviewOptions=true;
    }
    const available=active();
    for (let i=removalsInPreview.length-1;i>=0;i--) {
      const {item}=removalsInPreview[i];
      if (!available.some(p=>samePassage(p,item)) || selected.some(p=>samePassage(p,item))) removalsInPreview.splice(i,1);
    }
    previewText();
    (sort.hidden ? include : sort).focus();
  };
  by("backToPassages").onclick=()=>{
    render();
    list.scrollTop=scroll;
    (showSelected.disabled ? search : showSelected).focus({preventScroll:true});
  };
  by("insertPassages").onclick=()=>{
    if (prompt.disabled || prompt.readOnly || !previewSelection().length) return;
    const value=review.querySelector("pre").textContent;
    const at=insertionPoint();
    const text=(at ? "\n\n" : "")+value+(at<prompt.value.length ? "\n\n" : "");
    if (prompt.maxLength>0 && prompt.value.length+text.length>prompt.maxLength) {
      notice.textContent="The selection exceeds the prompt limit. Select fewer passages.";
      return;
    }
    dialog.close();
    prompt.focus();
    prompt.setSelectionRange(at,at);
    // A single native edit gives Ctrl+Z the exact insertion boundary.
    if (!document.execCommand("insertText",false,text)) status.textContent="Could not insert the selected passages.";
  };
  function focusItem(item) {
    const target=Array.from(list.children).find(li=>samePassage(li.passage,item));
    if (target) target.querySelector(".bookmark-jump").focus();
    else search.focus();
  }
  function validate() {
    const extra=label.value.length-120, limit=by("bookmarkLimit");
    limit.textContent=extra>0 ? extra+" over the 120-character limit" : label.value.length+" / 120";
    limit.toggleAttribute("data-over",extra>0);
    label.setAttribute("aria-invalid",String(extra>0));
    for (const button of form.querySelectorAll('[type="submit"]')) button.disabled=extra>0;
    return extra<=0;
  }
  label.oninput=validate;
  search.oninput=mode.onchange=questions.onchange=order.onchange=numbers.onchange=()=>{
    outside=undefined; picked=false; render();
  };
  document.addEventListener("keydown",event=>{
    if (dialog.open && !review.hidden && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="z") {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (removalsInPreview.length) undoRemoval.click();
      return;
    }
    if (dialog.open && !editing && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==="f") {
      event.preventDefault(); event.stopPropagation();
      if (!review.hidden) by("backToPassages").click();
      search.focus(); search.select();
    }
  },true);
  function showUndo(text) {
    notice.textContent=text;
    if (!tools.hidden && search.value.trim() && !list.querySelector("li:not([data-outside])")) {
      const clear=document.createElement("button");
      clear.type="button";
      clear.className="side-small";
      clear.textContent="Clear filter";
      clear.onclick=()=>{search.value="";outside=undefined;render();search.focus();};
      notice.append(" ",clear);
    }
    const owner=key, history=removals.get(key), last=history?.at(-1);
    if (!last) return;
    const undo=document.createElement("button");
    undo.type="button";
    undo.className="side-small";
    undo.textContent="Undo";
    undo.onclick=()=>{
      if (key!==owner || !dialog.open || history.at(-1)!==last) return;
      if (change(items=>{restoreBookmark(items,last);return items;})) {
        history.pop();
        if (!history.length) removals.delete(key);
        if (last.selectionSession===selectionSession && last.position>=0 && !selected.some(p=>samePassage(p,last.item))) {
          selected.splice(last.position,0,last.item);
          render();
        }
        showUndo("Bookmark restored.");
        focusItem(last.item);
      }
    };
    notice.append(" ",undo," "+(last.item.label || "Message "+(last.item.index+1))+
      (history.length>1 ? " ("+history.length+" removed)" : ""));
    if (!list.childElementCount) undo.focus();
  }

  function clearHighlight() { CSS.highlights.delete("bookmark-passage"); }
  function active() {
    return readBookmarks(localStorage.getItem(key));
  }
  function reveal(item,article) {
    clearHighlight();
    const body=article.querySelector(".turn-body.reply-markdown");
    const content=body && bookmarkText(body);
    if (!content?.text.startsWith(item.text,item.start)) {
      status.textContent="The original passage is no longer at this location.";
      return;
    }
    const range=renderedTextRange(content,item.start,item.text.length);
    const group={block:range.startContainer.parentElement};
    const table=group.block.closest(".reply-table");
    if (table) revealTranscriptMatch(table,group,range);
    revealTranscriptMatch(chat,group,range);
    CSS.highlights.set("bookmark-passage",new Highlight(range));
  }
  function edit(item) {
    review.hidden=true;
    editing=item;
    heading.textContent="Save bookmark";
    scroll=list.scrollTop;
    list.hidden=tools.hidden=true;
    const article=chat.querySelector('article[data-message-index="'+item.index+'"]');
    const prompt=Array.from(chat.querySelectorAll('article[data-role="user"]'))
      .filter(el=>Number(el.dataset.messageIndex)<item.index).at(-1)?.querySelector(".turn-body")?.textContent || item.prompt;
    by("bookmarkTurn").textContent=source(item);
    by("bookmarkQuestion").textContent=prompt || "";
    const details=by("bookmarkDetails");
    details.open=false;
    details.querySelector("p").textContent=article?.querySelector(".turn-body")?.innerText || [item.context,item.excerpt || item.text].filter(Boolean).join(" … ");
    notice.textContent="";
    form.hidden=false;
    label.value=item.label || "";
    validate();
    preview.textContent=item.excerpt || item.text;
    label.focus();
  }
  const measureExcerpts=new ResizeObserver(entries=>{
    for (const {target:jump} of entries) {
      const li=jump.parentElement;
      if (!li || li.hasAttribute("data-expanded")) continue;
      const excerpt=jump.querySelector(".bookmark-excerpt");
      // Test at the full available width, including after a resize. A
      // visible disclosure reserves space that can itself force wrapping.
      const expand=li.querySelector(".bookmark-expand");
      expand.hidden=true;
      expand.hidden=excerpt.scrollHeight<=excerpt.clientHeight;
    }
  });
  function row(item,index,terms,extra,duplicates=[],neighbours=[]) {
    const li=document.createElement("li");
    li.passage=item;
    function action(text,name,run) {
      const button=document.createElement("button");
      button.type="button";
      button.className="bookmark-"+name;
      button.textContent=text;
      button.onclick=run;
      li.append(button);
      return button;
    }
    const pick=document.createElement("input");
    pick.type="checkbox";
    pick.setAttribute("aria-label","Select "+source(item)+" "+item.label);
    pick.checked=selected.some(p=>samePassage(p,item));
    pick.onchange=()=>{
      selected=selected.filter(p=>!samePassage(p,item));
      if (pick.checked) selected.push(item);
      if (picked) render(); else prepareReview();
    };
    const jump=action("","jump",()=>{
      returns.set(key,{item,scroll:list.scrollTop,search:search.value,mode:mode.value,
        questions:questions.checked,numbers:numbers.checked,order:order.value});
      if (returns.size>32) returns.delete(returns.keys().next().value);
      dialog.close();
      goTo(item.index,article=>reveal(item,article));
    });
    jump.title="Go to the highlighted passage";
    const title=document.createElement("strong"), excerpt=document.createElement("span");
    title.textContent=item.label || "Message "+(item.index+1);
    excerpt.textContent=item.excerpt || item.text;
    excerpt.className="bookmark-excerpt";
    const context=document.createElement("small");
    const number=document.createElement("small");
    number.className="bookmark-turn";
    number.textContent=item.turn ? "Turn "+item.turn : "Message "+(item.index+1);
    context.textContent=item.context || "";
    const cue=document.createElement("span");
    cue.className="bookmark-action";
    cue.append("Jump",sidebarGlyph("icon-forward"));
    if (extra) {
      li.dataset.outside="";
      context.prepend("Outside search"+(context.textContent ? " · " : ""));
    }
    const hint=!questions.checked && distinguishingPrompt(item,duplicates);
    if (hint) context.append((context.textContent ? " · " : "")+hint);
    jump.append(number,title,context,excerpt);
    if (questions.checked && item.prompt) {
      const question=document.createElement("small");
      question.textContent="Source question · "+item.prompt;
      question.className="bookmark-question";
      question.title=item.prompt;
      jump.append(question);
    }
    if (terms.length && !extra) {
      const pattern=new RegExp(terms.map(term=>bookmarkPattern(term,numbers.checked)).join("|"),"giu");
      for (const field of jump.children) {
        const text=field.textContent;
        let pos=0;
        field.replaceChildren();
        for (const match of text.matchAll(pattern)) {
          const mark=document.createElement("mark");
          mark.textContent=match[0];
          field.append(text.slice(pos,match.index),mark);
          pos=match.index+match[0].length;
        }
        field.append(text.slice(pos));
      }
    }
    if (!terms.length) {
      for (const field of jump.querySelectorAll(".bookmark-excerpt,.bookmark-question")) {
        const text=field.textContent;
        const variants=neighbours.map(other=>field===excerpt ? other.excerpt || other.text : other.prompt && "Source question · "+other.prompt);
        const difference=adjacentPassageDifference(text,variants);
        if (!difference) continue;
        const emphasis=document.createElement("strong");
        emphasis.className="passage-difference";
        emphasis.textContent=difference[0];
        field.replaceChildren(text.slice(0,difference.index),emphasis,text.slice(difference.index+difference[0].length));
      }
    }
    const caption=document.createElement("span");
    caption.className="bookmark-caption";
    caption.append(number,title,context);
    jump.prepend(caption);
    jump.append(cue);
    li.prepend(pick);
    const more=action("•••","more",()=>{
      const open=actions.hidden;
      actions.hidden=!open;
      more.setAttribute("aria-expanded",String(open));
    });
    more.setAttribute("aria-label","More actions for "+title.textContent);
    more.title="More actions";
    more.setAttribute("aria-expanded","false");
    const expand=action("","expand",()=>{
      const open=expand.getAttribute("aria-expanded")==="false";
      expand.setAttribute("aria-expanded",String(open));
      expand.title=expand.textContent=open ? "Show less" : "Show more";
      expand.setAttribute("aria-label",expand.title+" · "+source(item));
      li.toggleAttribute("data-expanded",open);
    });
    expand.hidden=true;
    expand.title=expand.textContent="Show more";
    expand.setAttribute("aria-expanded","false");
    expand.setAttribute("aria-label",expand.title+" · "+source(item));
    measureExcerpts.observe(jump);
    const actions=document.createElement("div");
    actions.className="bookmark-actions";
    actions.hidden=true;
    actions.append(action("Edit","edit",()=>edit(item)),action("Remove","remove",()=>{
      const position=selected.findIndex(entry=>samePassage(entry,item));
      if (!change(items=>items.filter(entry=>!samePassage(entry,item)))) return;
      clearHighlight();
      const history=removals.get(key) || [];
      history.push({item,index,position,selectionSession});
      if (history.length>20) history.shift();
      removals.set(key,history);
      showUndo("Bookmark removed.");
      (list.children[index] || list.lastElementChild)?.querySelector(".bookmark-jump").focus();
    }));
    li.append(actions);
    return li;
  }
  function render() {
    measureExcerpts.disconnect();
    by("bookmarkCount").textContent="";
    list.replaceChildren();
    if (!key) return;
    try {
      const items=active();
      if (items.length) by("bookmarkCount").textContent=String(items.length);
      if (!dialog.open || editing) return;
      list.hidden=false;
      tools.hidden=!items.length;
      const term=search.value.trim().toLowerCase();
      selected=selected.map(p=>items.find(item=>samePassage(p,item))).filter(Boolean);
      const terms=bookmarkTerms(picked ? "" : term,mode.value==="words");
      const keyFor=p=>JSON.stringify([p.label,p.excerpt || p.text]);
      const duplicates=Map.groupBy(items,keyFor);
      const fields=item=>[item.label,item.text,item.excerpt,source(item),questions.checked ? item.prompt : distinguishingPrompt(item,duplicates.get(keyFor(item)))];
      const matches=picked ? items.filter(p=>selected.some(s=>samePassage(p,s))) : items.filter(item=>
        bookmarkMatches(fields(item),terms,numbers.checked));
      const hint=by("bookmarkPrefixHint");
      hint.textContent="";
      const digits=terms.flatMap(term=>term.match(/\d+/g) || []);
      if (digits.length && !numbers.checked && matches.length && !matches.some(item=>bookmarkMatches(fields(item),terms,true))) {
        const expanded=[...new Set(matches.flatMap(item=>fields(item).join(" ").match(/\d+/g) || [])
          .filter(value=>digits.some(n=>value.length>n.length && value.startsWith(n))))];
        if (expanded.length) hint.textContent=" · 0 exact · "+expanded.slice(0,6).join(", ")+(expanded.length>6 ? "…" : "");
      }
      if (order.value==="turn") matches.sort((a,b)=>a.index-b.index || a.start-b.start);
      list.replaceChildren(...matches.map((item,index)=>row(item,index,terms,false,duplicates.get(keyFor(item)),
        [matches[index-1],matches[index+1]].filter(Boolean))));
      if (outside && items.some(p=>samePassage(p,outside.item)) && !matches.some(p=>samePassage(p,outside.item)))
        list.insertBefore(row(outside.item,outside.index,[],true),list.children[outside.index] || null);
      prepareReview();
      showUndo((term || picked) ? matches.length+" of "+items.length+" bookmarks. " : "");
      if (!questions.checked && terms.length && !matches.length) {
        const found=items.filter(item=>bookmarkMatches([item.label,item.text,item.excerpt,source(item),item.prompt],terms,numbers.checked));
        if (found.length) {
          const reveal=document.createElement("button");
          reveal.type="button";
          reveal.id="revealQuestions";
          reveal.textContent="Include questions · "+found.length;
          reveal.onclick=()=>{questions.checked=true;render();search.focus();};
          notice.append(reveal);
        }
      }
      if (!items.length && !removals.has(key)) {
        const heading=document.createElement("strong");
        heading.textContent="No bookmarks yet";
        const command=document.createElement("b");
        command.textContent="Bookmark passage";
        notice.append(heading,"Select text in a reply, right-click and choose ",command,".");
      }
    } catch {
      notice.textContent="Could not read the bookmarks for this conversation.";
    }
  }
  function change(update) {
    try {
      const items=update(active());
      if (items.length) localStorage.setItem(key,JSON.stringify(items));
      else localStorage.removeItem(key);
    } catch {
      notice.textContent="Could not save this change. Check local storage and try again.";
      return false;
    }
    editing=undefined;
    form.hidden=true;
    render();
    return true;
  }
  function show() {
    reviewOptions=false;
    position.value="cursor";
    by("passageExact").checked=false;
    activePassage=undefined;
    editPassage.selectedIndex=0;
    removalsInPreview.length=0;
    customOrder=[];
    priorSelections=undefined;
    selectionSession++;
    editing=undefined;
    form.hidden=true;
    selected=[];
    outside=undefined;
    picked=false;
    const saved=returns.get(key);
    search.value=saved?.search || "";
    if (saved) {
      mode.value=saved.mode;
      questions.checked=saved.questions;
      numbers.checked=saved.numbers;
      order.value=saved.order;
      outside={item:saved.item,index:0};
    }
    dialog.showModal();
    render();
    if (saved) {
      list.scrollTop=saved.scroll;
      focusItem(saved.item);
    }
  }
  trigger.onclick=show;
  function protectLabel() {
    if (!editing || label.value===(editing.label || "")) return false;
    confirm.hidden=false;
    by("keepBookmark").focus();
    return true;
  }
  close.onclick=()=>{if (!protectLabel()) dialog.close();};
  dialog.oncancel=event=>{
    if (!review.hidden) { event.preventDefault(); by("backToPassages").click(); }
    else if (!confirm.hidden) { event.preventDefault(); by("keepBookmark").click(); }
    else if (protectLabel()) event.preventDefault();
  };
  by("keepBookmark").onclick=()=>{confirm.hidden=true;label.focus();};
  by("discardBookmark").onclick=()=>dialog.close();
  by("cancelBookmark").onclick=showList;
  function showList() {
    confirm.hidden=true;
    editing=undefined;
    form.hidden=true;
    render();
    close.focus();
  }
  form.onsubmit=event=>{
    event.preventDefault();
    if (!editing || !key || !validate()) return;
    const saved={...editing,label:label.value.trim()};
    const index=Array.from(list.children).findIndex(li=>samePassage(li.passage,saved));
    outside={item:saved,index:Math.max(0,index)};
    if (change(items=>[saved,...items.filter(entry=>!samePassage(saved,entry))])) {
      if (!confirm.hidden) { dialog.close(); return; }
      showUndo("Bookmark saved."+(search.value.trim() ? " "+list.querySelectorAll("li:not([data-outside])").length+" matches." : ""));
      list.scrollTop=scroll;
      focusItem(saved);
    }
  };
  dialog.onclose=()=>{
    if (dialog.open) return;
    editing=undefined;
    confirm.hidden=true;
    preview.textContent=label.value="";
    list.replaceChildren();
  };
  window.addEventListener("storage",event=>{ if (key && event.key===key) render(); });
  return {
    prepare(body,index,range) {
      const content=key && bookmarkText(body,range);
      const item=content && selectedPassage(content,index,range);
      if (item) {
        const excerpt=bookmarkExcerpt(content,item);
        if (excerpt!==item.text) item.excerpt=excerpt;
        const articles=Array.from(chat.querySelectorAll("article.chat-turn"));
        const previous=articles.slice(0,articles.indexOf(body.closest("article")));
        if (previous.length && previous.every((row,i)=>Number(row.dataset.messageIndex)===i))
          item.turn=previous.filter(row=>row.dataset.role==="user").length;
        item.prompt=previous.findLast(row=>row.dataset.role==="user")?.querySelector(".turn-body")?.textContent.slice(0,120);
        const prefix=content.text.slice(0,item.start).trim().replace(/\s+/g," ");
        item.context=(prefix.length>64 ? "…"+prefix.slice(-64) : prefix) || content.text.slice(item.start+item.text.length).trim().slice(0,64);
      }
      const owner=key;
      add.disabled=!item;
      add.onclick=()=>{
        by("replySelectionMenu").hidePopover();
        if (!item || owner!==key || !chat.contains(body)) return;
        show();
        try { edit(active().find(entry=>samePassage(entry,item)) || item); }
        catch { /* The list shows the storage error. */ }
      };
    },
    select(id) {
      const next=id ? storageKey(id) : undefined;
      if (key===next) return;
      clearHighlight();
      if (dialog.open) dialog.close();
      add.onclick=null;
      key=next;
      trigger.hidden=!key;
      render();
    },
    removeChat(id) {
      returns.delete(storageKey(id));
      removals.delete(storageKey(id));
      localStorage.removeItem(storageKey(id));
      if (storageKey(id)===key) this.select();
    },
    clearHighlight
  };
}

if (typeof module!=="undefined") module.exports={adjacentPassageDifference,passageText,bookmarkTerms,bookmarkMatches,distinguishingPrompt,selectedPassage,samePassage,readBookmarks,bookmarkExcerpt,restoreBookmark,restorePreview};
