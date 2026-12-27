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

function readBookmarks(value) {
  if (!value) return [];
  const items=JSON.parse(value);
  if (!Array.isArray(items) || !items.every(item=>Number.isSafeInteger(item?.index) && item.index>=0 &&
    Number.isSafeInteger(item.start) && item.start>=0 && typeof item.text==="string" && item.text.trim() &&
    typeof item.label==="string" && (item.excerpt===undefined || typeof item.excerpt==="string") &&
    (item.context===undefined || typeof item.context==="string") &&
    (item.turn===undefined || Number.isSafeInteger(item.turn) && item.turn>=0))) throw Error("Invalid bookmark data");
  return items;
}

function createPassageBookmarks({by,chat,status,goTo}) {
  const trigger=by("showBookmarks"), add=by("bookmarkPassage"), dialog=by("bookmarksDialog");
  const list=by("bookmarkList"), notice=by("bookmarkNotice"), close=by("closeBookmarks");
  const form=by("bookmarkForm"), label=by("bookmarkLabel"), preview=by("bookmarkPreview");
  const storageKey=id=>"codefactory.bookmarks."+id;
  const removals=new Map(), confirm=by("bookmarkConfirm");
  let key, editing;
  function showUndo(text) {
    notice.textContent=text;
    const owner=key, history=removals.get(key), last=history?.at(-1);
    if (!last) return;
    const undo=document.createElement("button");
    undo.type="button";
    undo.className="side-small";
    undo.textContent="Undo";
    undo.onclick=()=>{
      if (key!==owner || !dialog.open || history.at(-1)!==last) return;
      let position;
      if (change(items=>{position=restoreBookmark(items,last);return items;})) {
        history.pop();
        if (!history.length) removals.delete(key);
        showUndo("Bookmark restored.");
        list.children[position]?.querySelector(".bookmark-jump").focus();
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
    editing=item;
    list.hidden=true;
    notice.textContent="";
    form.hidden=false;
    label.value=item.label || "";
    preview.textContent=item.excerpt || item.text;
    label.focus();
  }
  function row(item,index) {
    const li=document.createElement("li");
    function action(text,name,run) {
      const button=document.createElement("button");
      button.type="button";
      button.className="bookmark-"+name;
      button.textContent=text;
      button.onclick=run;
      li.append(button);
      return button;
    }
    const jump=action("","jump",()=>{
      dialog.close();
      goTo(item.index,article=>reveal(item,article));
    });
    jump.title="Go to the highlighted passage";
    const title=document.createElement("strong"), excerpt=document.createElement("span");
    title.textContent=item.label || "Message "+(item.index+1);
    excerpt.textContent=item.excerpt || item.text;
    const context=document.createElement("small");
    context.textContent=(item.turn ? "Turn "+item.turn : "Message "+(item.index+1))+
      (item.context ? " · "+item.context : "");
    const cue=document.createElement("span");
    cue.className="bookmark-action";
    cue.append("Jump",sidebarGlyph("icon-forward"));
    jump.append(title,context,excerpt,cue);
    action("Edit","edit",()=>edit(item));
    action("Remove","remove",()=>{
      if (!change(items=>items.filter(entry=>!samePassage(entry,item)))) return;
      clearHighlight();
      const history=removals.get(key) || [];
      history.push({item,index});
      if (history.length>20) history.shift();
      removals.set(key,history);
      showUndo("Bookmark removed.");
      (list.children[index] || list.lastElementChild)?.querySelector(".bookmark-jump").focus();
    });
    return li;
  }
  function render() {
    by("bookmarkCount").textContent="";
    list.replaceChildren();
    if (!key) return;
    try {
      const items=active();
      if (items.length) by("bookmarkCount").textContent=String(items.length);
      if (!dialog.open || editing) return;
      list.hidden=false;
      list.replaceChildren(...items.map(row));
      showUndo("");
      if (!items.length && !removals.has(key)) {
        const heading=document.createElement("strong");
        heading.textContent="No bookmarks yet";
        notice.append(heading,"Select text in a reply and right-click to bookmark a passage.");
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
    editing=undefined;
    form.hidden=true;
    dialog.showModal();
    render();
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
    if (!confirm.hidden) { event.preventDefault(); by("keepBookmark").click(); }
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
    if (!editing || !key) return;
    const saved={...editing,label:label.value.trim()};
    if (change(items=>[saved,...items.filter(entry=>!samePassage(saved,entry))])) {
      if (!confirm.hidden) { dialog.close(); return; }
      showUndo("Bookmark saved.");
      list.querySelector(".bookmark-jump").focus();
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
      removals.delete(storageKey(id));
      localStorage.removeItem(storageKey(id));
      if (storageKey(id)===key) this.select();
    },
    clearHighlight
  };
}

if (typeof module!=="undefined") module.exports={selectedPassage,samePassage,readBookmarks,bookmarkExcerpt,restoreBookmark};
