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

function samePassage(a,b) {
  return a.index===b.index && a.start===b.start && a.text===b.text;
}

function readBookmarks(value) {
  if (!value) return [];
  const items=JSON.parse(value);
  if (!Array.isArray(items) || !items.every(item=>Number.isSafeInteger(item?.index) && item.index>=0 &&
    Number.isSafeInteger(item.start) && item.start>=0 && typeof item.text==="string" && item.text.trim() &&
    typeof item.label==="string")) throw Error("Invalid bookmark data");
  return items;
}

function createPassageBookmarks({by,chat,status,goTo}) {
  const trigger=by("showBookmarks"), add=by("bookmarkPassage"), dialog=by("bookmarksDialog");
  const list=by("bookmarkList"), notice=by("bookmarkNotice"), close=by("closeBookmarks");
  const form=by("bookmarkForm"), label=by("bookmarkLabel"), preview=by("bookmarkPreview");
  const storageKey=id=>"codefactory.bookmarks."+id;
  let key, editing;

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
    preview.textContent=item.text;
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
    excerpt.textContent=item.text;
    const cue=document.createElement("span");
    cue.className="bookmark-action";
    cue.append("Jump",sidebarGlyph("icon-forward"));
    jump.append(title,excerpt,cue);
    action("Edit","edit",()=>edit(item));
    action("Remove","remove",()=>{
      if (!change(items=>items.filter(entry=>!samePassage(entry,item)))) return;
      clearHighlight();
      const undo=document.createElement("button"), owner=key;
      undo.type="button";
      undo.className="side-small";
      undo.textContent="Undo";
      undo.onclick=()=>{
        if (key!==owner || !dialog.open) return;
        let position;
        if (change(items=>{
          position=items.findIndex(entry=>samePassage(entry,item));
          if (position<0) {
            position=Math.min(index,items.length);
            items.splice(position,0,item);
          }
          return items;
        })) {
          notice.textContent="Bookmark restored.";
          list.children[position]?.querySelector(".bookmark-jump").focus();
        }
      };
      notice.replaceChildren("Bookmark removed. ",undo);
      (list.children[index] || list.lastElementChild)?.querySelector(".bookmark-jump").focus();
      if (!list.childElementCount) undo.focus();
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
      notice.replaceChildren();
      if (!items.length) {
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
  close.onclick=()=>dialog.close();
  by("cancelBookmark").onclick=showList;
  function showList() {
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
      notice.textContent="Bookmark saved.";
      list.querySelector(".bookmark-jump").focus();
    }
  };
  dialog.onclose=()=>{
    if (dialog.open) return;
    editing=undefined;
    preview.textContent=label.value="";
    list.replaceChildren();
  };
  window.addEventListener("storage",event=>{ if (key && event.key===key) render(); });
  return {
    prepare(body,index,range) {
      const item=key && selectedPassage(bookmarkText(body,range),index,range);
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
      localStorage.removeItem(storageKey(id));
      if (storageKey(id)===key) this.select();
    },
    clearHighlight
  };
}

if (typeof module!=="undefined") module.exports={selectedPassage,samePassage,readBookmarks};
