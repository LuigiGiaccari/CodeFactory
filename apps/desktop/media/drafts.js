// In a secondary tab, drafts live in sessionStorage until explicitly handed off.
// Keep file bytes in the host. A saved snapshot is invalidated on further edits.
let privateDraftGuard;
function createDraftBrowser(by,api,storage,showComposer) {
  const dialog=by("draftsDialog"), query=by("draftsQuery"), status=by("draftsStatus");
  const project=by("draftsProject"), folder=by("draftsFolder"), list=by("draftsList");
  const filters=by("draftsFilters"), tabs=by("draftsTabs");
  const searchTabs=by("draftsSearchTabs"), detail=by("draftsDetail");
  const preview=by("draftPreview"), resume=by("draftResume");
  const content=by("draftPreviewContent"), matches=by("draftPreviewMatches"), find=by("draftPreviewNeedle");
  const previous=by("draftPreviewPrevious"), next=by("draftPreviewNext"), count=by("draftPreviewMatchCount");
  const viewFile=by("previewDraftFile"), savePicked=by("savePickedDrafts");
  const allWords=by("draftWords"), remaining=by("remainingPrivate");
  const terms=value=>allWords.checked ? [...new Set(value.trim().split(/\s+/).filter(Boolean))] : [value];
  const pattern=value=>new RegExp(terms(value).sort((a,b)=>b.length-a.length).map(x=>RegExp.escape(x)).join("|") || "(?!)","giu");
  let groups=[], total=0, current=0, textMatch;
  function move(step) {
    textMatch=undefined;
    viewFile.hidden=true;
    CSS.highlights.delete("draft-current");
    previous.disabled=next.disabled=total<2;
    if (!total) {
      count.textContent=find.value ? "No matches" : "";
      return;
    }
    current=(current+step+total)%total;
    count.textContent=(current+1)+" of "+total;
    const group=groups.find(g=>current<g.first+g.offsets.length);
    const index=current-group.first;
    const range=renderedTextRange(group,group.offsets[index],group.lengths[index]);
    if (group.block===by("draftPreviewText")) textMatch={start:range.startOffset,text:range.toString()};
    const file=range.startContainer.parentElement?.closest("#draftPreviewFiles li");
    viewFile.hidden=!file?.dataset.id;
    if (file) viewFile.dataset.id=file.dataset.id || "";
    const highlight=new Highlight(range);
    highlight.priority=2;
    CSS.highlights.set("draft-current",highlight);
    if (content.contains(group.block)) revealTranscriptMatch(content,group,range);
  }
  function findMatches() {
    const needle=find.value;
    const search=(root,value)=>renderedTextMatches(root,pattern(value),"li",undefined,true);
    // Keep the draft text intact even when a short query has thousands of hits.
    groups=needle ? [
      ...search(by("draftPreviewText"),needle),
      ...search(by("draftPreviewFiles"),needle.replaceAll("\\","/")),
      ...search(by("draftPreviewTitle"),needle)
    ] : [];
    current=total=0;
    for (const group of groups) {
      group.first=total;
      total+=group.offsets.length;
    }
    CSS.highlights.set("draft-results",transcriptHighlights(groups,needle.length));
    move(0);
  }
  find.oninput=findMatches;
  new ResizeObserver(()=>{ if (preview.open && total) move(0); }).observe(content);
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  const findButton=by("draftPreviewFind");
  findButton.onclick=()=> {
    matches.hidden=!matches.hidden;
    if (matches.hidden) {
      find.value="";
      findMatches();
      findButton.focus();
    } else {find.focus();find.select();}
  };
  preview.onkeydown=event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f") {
      matches.hidden=false;
      find.focus();
      find.select();
    } else if (!matches.hidden && event.key==="Escape") findButton.click();
    else if (event.key==="F3" || (event.target===find && event.key==="Enter")) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Select only a text match. A match in a title or a filename should not
  // move the caret in the message. The owning tab may have edited the text.
  function resumeComposer(match) {
    showComposer();
    if (!match?.text) return;
    const prompt=by("prompt");
    if (!prompt.dispatchEvent(new CustomEvent("reveal-folded-match",{detail:match,cancelable:true}))) return;
    const {text}=match;
    let start=match.start;
    if (prompt.value.slice(start,start+text.length)!==text) {
      start=prompt.value.indexOf(text);
      if (start<0) {
        by("status").textContent="The draft changed. The selected text could not be found.";
        return;
      }
    }
    prompt.setSelectionRange(start,start+text.length);
    // Measure with the same wrapping and font as the actual textarea.
    const mirror=document.createElement("div"), mark=document.createElement("span");
    mirror.className="draft-match-measure";
    mirror.style.width=prompt.clientWidth+"px";
    mark.textContent=text;
    mirror.append(prompt.value.slice(0,start),mark);
    prompt.after(mirror);
    const top=mark.offsetTop-(prompt.clientHeight-mark.offsetHeight)/2;
    mirror.remove();
    prompt.scrollTop=top;
  }
  // The host can finish switching before the renderer receives the saved
  // conversation. Never apply the edit to a different or dismissed draft.
  async function resumePromptEdit(row,targetId,hit) {
    const owner=preview.open ? preview : dialog;
    const stop=new AbortController();
    const {signal}=stop;
    let timer;
    owner.addEventListener("close",()=>stop.abort(),{signal});
    try {
      await api.resumeDraft(targetId,hit);
      if (!owner.open || signal.aborted) return false;
      if (!window.promptEdits.ready(row.key)) {
        (preview.open ? by("draftPreviewStatus") : status).textContent="Opening conversation…";
        await new Promise(resolve=>{
          timer=setTimeout(resolve,10000);
          signal.addEventListener("abort",resolve,{once:true});
          document.addEventListener("draft-ready",event=>{
            if (event.detail===row.key) resolve();
          },{signal});
        });
      }
      if (!owner.open || signal.aborted) return false;
      if (!window.promptEdits.resume(row.key,row.edit.index))
        throw Error("This edit is unavailable. Reopen Drafts and try again.");
      return true;
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }
  let saved, previewButton;
  preview.onclose=()=>{
    if (preview.open) return;
    if (dialog.open) previewButton?.focus();
    previewButton=undefined;
    CSS.highlights.delete("draft-results");
    CSS.highlights.delete("draft-current");
    groups=[];
    total=0;
    find.value=count.textContent="";
    resume.onclick=null;
    for (const id of ["draftPreviewText","draftPreviewFiles","draftPreviewTitle","draftPreviewLocation","draftPreviewStatus"])
      by(id).replaceChildren();
  };
  filters.onclick=()=>{filters.ariaExpanded=String(filters.ariaExpanded!=="true");};
  const prefix="codefactory.draft.", privateFiles=new Map(), savedCopies=new Map();
  let currentKey, restoring;
  function composer(key) {
    const value=name=>storage.getItem(prefix+key+(name==="text" ? "" : "."+name)) || "";
    return Object.fromEntries(["text","pastes","mentions","model","pending","queuePaused","queueEdit"].map(name=>[name,value(name)]));
  }
  function signature(key) {return JSON.stringify([composer(key),privateFiles.get(key)]);}
  function isSaved(key) {return savedCopies.has(key) && savedCopies.get(key).signature===signature(key);}
  async function save(key,copyName) {
    const draft=composer(key);
    if (!copyName && !key.endsWith(".new") && (localStorage.getItem(prefix+key)?.trim() || localStorage.getItem(prefix+key+".pending")))
      throw Error("The main tab already has a draft. Keep editing to preserve both drafts.");
    const before=signature(key);
    const {draftKey:savedKey,revision}=await api.savePrivateDraft(key,draft,copyName);
    if (signature(key)!==before) throw Error("The draft changed while saving. Review it before closing.");
    if (copyName || savedKey===key) savedCopies.set(key,{signature:before,revision,copyName});
    else {
      for (const field of Object.keys(draft)) storage.removeItem(prefix+key+(field==="text" ? "" : "."+field));
      privateFiles.delete(key);
      remember(key,false);
    }
    document.dispatchEvent(new Event("private-draft-saved"));
  }
  let closeCheck=0;
  async function describeClose(active) {
    const ticket=++closeCheck;
    const dialog=by("closeConversationTabDialog"), list=by("closeDraftList");
    const keys=new Set(localKeys());
    const edits=privateDraftGuard.edits();
    if (active && currentKey) keys.add(currentKey);
    let unsaved=0, saved=0, queued=0;
    const labels=new Map();
    for (const key of keys) {
      const row=localDraft(key), pending=composer(key).pending;
      let count=0;
      try { count=JSON.parse(pending || "[]").length || 0; } catch { count=row.queued ? 1 : 0; }
      const hasDraft=!!(row.files?.length || row.text.trim() || (active && key===currentKey && !count));
      if (row.saved) saved++;
      else {
        if (hasDraft) unsaved++;
        queued+=count;
      }
      labels.set(key,[row.saved ? "saved copy" : hasDraft ? "private draft" : "",count ? count+" queued" : ""].filter(Boolean).join(" · "));
    }
    for (const edit of edits) {
      keys.add(edit.key);
      labels.set(edit.key,[labels.get(edit.key),"Prompt edit · Turn "+edit.number].filter(Boolean).join(" · "));
    }
    const label=[edits.length && edits.length+" unsent prompt edit"+(edits.length===1 ? "" : "s"),unsaved && unsaved+" private draft"+(unsaved===1 ? "" : "s"),
      queued && queued+" queued message"+(queued===1 ? "" : "s")].filter(Boolean).join(" and ");
    by("closeConversationTabHeading").textContent=label ? "Close this tab with "+label+"?" : "Close this tab?";
    by("confirmCloseConversationTab").textContent=keys.size>1 && label ? "Discard "+label+" and close" : "Discard and close";
    list.replaceChildren();
    const available=by("saveAvailableDrafts"), all=by("saveCloseConversationTab");
    const noWorkspace=all.hidden && !all.hasAttribute("data-blocked");
    delete all.dataset.blocked;
    all.hidden=noWorkspace;
    available.hidden=true;
    all.disabled=true;
    function populate(rows,checks=[]) {
      list.replaceChildren();
      for (const [key,description] of labels) {
        const row=rows.find(item=>item.key===key);
        const title=row?.first || key.endsWith(".new") ? "New conversation" : row?.title || "Chat "+key.slice(-8);
        const entry=document.createElement("li");
        entry.textContent=title+" · "+description;
        const blocked=checks.find(item=>item.key===key && item.conflict);
        if (blocked) {
          const inspect=text("button","Compare");
          inspect.onclick=()=>compareDrafts(blocked);
          entry.append(" · "+blocked.conflict+" ",inspect);
        }
        list.append(entry);
      }
    }
    populate([]);
    if (saved) by("closeConversationTabStatus").textContent+=" "+saved+" saved "+(saved===1?"copy stays":"copies stay")+" in Drafts.";
    try {
      const rows=await api.listDrafts([...keys],false);
      // Only unsaved composers have a destination. Prompt edits are separate.
      const composers=new Set(localKeys());
      const selection=[...keys].filter(key=>!isSaved(key) && (composers.has(key) || active && key===currentKey))
        .map(key=>[key,rows.find(r=>r.key===key)?.title || "New conversation"]);
      const checks=selection.length ? await checkDestinations(selection) : [];
      if (ticket!==closeCheck || !dialog.open) return;
      populate(rows,checks);
      if (active && isSaved(currentKey)) dialog.dataset.active="false";
      if (!checks.some(item=>item.conflict)) return;
      const ready=checks.filter(item=>!item.conflict && (item.key!==currentKey || !item.key.endsWith(".new")));
      all.hidden=true;
      all.dataset.blocked="true";
      available.hidden=!ready.length;
      available.textContent="Save "+ready.length+" available";
      by("closeConversationTabStatus").textContent="Resolve conflicting drafts before closing. Saving available drafts leaves this tab open.";
      available.onclick=async()=>{
        available.disabled=true;
        try {
          const fresh=await checkDestinations(ready.map(({key,title})=>[key,title]));
          for (const {key,conflict} of fresh) {
            if (ticket!==closeCheck || !dialog.open) return;
            if (!conflict) await save(key);
          }
          await describeClose(active);
        } catch (error) { by("closeConversationTabStatus").textContent=error.message; }
        finally { available.disabled=false; }
      };
    } catch (error) { by("closeConversationTabStatus").textContent=error.message; }
    finally { if (ticket===closeCheck) all.disabled=false; }
  }
  if (api.secondary) privateDraftGuard={
    describeClose,
    edits:()=>window.promptEdits.list().filter(row=>!row.saved),
    keys:()=>localKeys().filter(key=>key!==currentKey && !isSaved(key)),
    async check(keys) {
      const results=await checkDestinations(keys.map(key=>[key,""]));
      const blocked=results.find(item=>item.conflict);
      if (blocked) {
        const rows=await api.listDrafts(keys,false);
        const title=rows.find(row=>row.key===blocked.key)?.title || "A selected chat";
        throw Error(title+" — "+blocked.conflict+". Review drafts to compare copies before saving.");
      }
    },
    save
  };
  const date=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const time=new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
  let rows=[], generation=0, opening=false;
  function localKeys() {
    const keys=new Set(privateFiles.keys());
    for (let i=0;i<storage.length;i++) {
      const key=storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const match=/^([a-f0-9]{64}\.[^.]+)(\.pending)?$/.exec(key.slice(prefix.length));
      const value=match && storage.getItem(key)?.trim();
      if (value && (!match[2] || value!=="[]")) keys.add(match[1]);
    }
    return [...keys];
  }
  function localDraft(key) {
    const queue=storage.getItem(prefix+key+".pending");
    const files=privateFiles.get(key)?.map(({id,name,path})=>({id,name,path}));
    const saved=isSaved(key);
    return {text:storage.getItem(prefix+key) || "",files,saved,copyName:saved && savedCopies.get(key).copyName,revision:saved ? savedCopies.get(key).revision : undefined,queued:!!queue && queue!=="[]",
      edited:Number(storage.getItem(prefix+key+".edited")) || 0};
  }
  function remember(key,hasDraft) {
    try {
      if (hasDraft) storage.setItem(prefix+key+".edited",String(Date.now()));
      else storage.removeItem(prefix+key+".edited");
    } catch { /* A missing timestamp must never block saving the draft. */ }
  }
  // Report only parked identities. Reading private text still requires opening Drafts.
  let previousKeys;
  function reportParkedDrafts() {
    const keys=localKeys().filter(key=>key!==currentKey).sort();
    const signature=JSON.stringify(keys);
    if (signature===previousKeys) return;
    previousKeys=signature;
    api.postMessage({type:"parkedDraftKeys",keys});
  }
  document.addEventListener("private-draft-saved",reportParkedDrafts);
  document.addEventListener("draft-input",({detail})=>remember(detail.draftKey,detail.hasText || privateFiles.has(detail.draftKey)));
  api.onMessage(message=>{
    if (message.type==="reviewParkedDrafts") return openTabDrafts(message.privateOnly);
    if (message.type==="requestTabDrafts") {
      // Only unsent text and attachment labels leave this renderer. Pasted
      // content, attachment bytes and editing state remain in their own tab.
      try {
        const entries=new Map(localKeys().map(key=>[key,localDraft(key)]));
        // Share the destination of matching prompt edits, never their private text.
        const {needle="",words=false}=message.search || {};
        const parts=words ? needle.split(/\s+/) : [needle];
        for (const {key,text,number,messageIndex,saved,edited} of window.promptEdits.list()) {
          const content=("prompt edit · turn "+number+" "+text).toLowerCase();
          if (!parts.every(term=>content.includes(term))) continue;
          if (!entries.has(key)) entries.set(key,{});
          (entries.get(key).edits??=[]).push({number,messageIndex,saved,edited});
        }
        api.replyDrafts(message.ticket,[...entries]);
      }
      catch { api.replyDrafts(message.ticket,null); }
      return;
    }
    if (message.type==="focusDraft") {
      if (preview.open) preview.close();
      if (dialog.open) dialog.close();
      if (message.editIndex!==undefined) {
        const {draftKey:key,editIndex}=message;
        const openEdit=()=>{
          const edit=window.promptEdits.list().find(row=>row.key===key && row.messageIndex===editIndex);
          if (!edit || !window.promptEdits.resume(key,edit.index))
            by("status").textContent="The prompt edit changed. Reopen Drafts to choose another turn.";
          else showComposer();
        };
        if (window.promptEdits.ready(key)) openEdit();
        else {
          const stop=new AbortController();
          setTimeout(()=>stop.abort(),10000);
          document.addEventListener("draft-ready",event=>{
            if (event.detail!==key) return;
            stop.abort();
            openEdit();
          },{signal:stop.signal});
        }
        return;
      }
      resumeComposer(message.match);
      return;
    }
    const key=message.draftKey;
    if (!key) return;
    if (["location","attached","deletedChatDraft"].includes(message.type)) queueMicrotask(reportParkedDrafts);
    if (message.type==="location") {
      currentKey=key;
      restoring=message.savedComposer;
      if (message.adoptFrom && message.adoptFrom!==key) {
        privateFiles.delete(message.adoptFrom);
        savedCopies.delete(message.adoptFrom);
      }
    }
    if (message.type==="deletedChatDraft") {
      savedCopies.delete(key);
      privateFiles.delete(key);
      remember(key,false);
    } else if (message.type==="attached" && api.secondary) {
      const names=message.items.map((item,i)=>({id:item.id,name:item.name,path:message.draftPaths?.[i]}));
      const old=privateFiles.get(key);
      if (names.length) privateFiles.set(key,names);
      else privateFiles.delete(key);
      if (restoring && key===currentKey) {
        // Location is followed by the attachment list. Mark only an intact restore as saved.
        if (Object.entries(composer(key)).every(([name,value])=>value===(restoring[name] || "")))
          savedCopies.set(key,{signature:signature(key),revision:restoring.id});
        restoring=undefined;
      }
      if ((old || names.length) && JSON.stringify(old)!==JSON.stringify(names))
        remember(key,names.length || storage.getItem(prefix+key)?.trim());
    }
  });
  const projectKey=row=>row.projectId || "-";
  const location=row=>[row.projectName || "Standalone chats",row.folder.split(/[\\/]/).pop(),row.treeLabel].filter(Boolean).join(" · ");
  function folders() {
    const paths=new Set(rows.filter(row=>!project.value || project.value===projectKey(row)).map(row=>row.folder));
    folder.replaceChildren(new Option("All folders",""));
    for (const path of paths) folder.add(new Option(path,path));
  }
  function text(tag,value,needle) {
    const node=document.createElement(tag);
    appendSearchHighlights(node,value,needle);
    return node;
  }
  const privacyFilter=by("draftPrivateOnly");
  privacyFilter.onclick=()=>{
    privacyFilter.ariaPressed=String(privacyFilter.ariaPressed!=="true");
    render();
  };
  const picked=new Map(), reviewPicked=by("reviewPickedDrafts"), destinations=by("draftDestinations");
  const saveClear=by("saveClearDrafts"), decisions=by("draftDecisions"), compare=by("draftCompare");
  function hiddenPicks() {return picked.size-list.querySelectorAll(".draft-pick:checked").length;}
  function showPicked() {
    const visible=[...list.querySelectorAll(".draft-pick:not(:disabled)")];
    for (const select of [true,false]) {
      const button=by(select ? "selectVisibleDrafts" : "clearVisibleDrafts");
      const targets=visible.filter(input=>input.checked!==select);
      button.hidden=!visible.length;
      button.disabled=!targets.length;
      button.textContent=(select ? "Select visible" : "Clear visible")+" ("+targets.length+")";
      button.onclick=()=>targets.forEach(input=>input.click());
    }
    savePicked.hidden=reviewPicked.hidden=!picked.size;
    savePicked.textContent="Save selected ("+picked.size+")";
    reviewPicked.textContent=hiddenPicks() ? "Review · "+hiddenPicks()+" hidden" : "Review selected";
  }
  async function checkDestinations(selection) {
    const targets=new Map(await api.checkDraftDestinations(selection.map(([key])=>key)));
    return selection.map(([key,title])=>{
      const target=targets.get(key), pending=localStorage.getItem(prefix+key+".pending");
      const main={...target,text:localStorage.getItem(prefix+key) || target?.text || "",
        edited:Math.max(Number(localStorage.getItem(prefix+key+".edited")) || 0,target?.edited || 0)};
      const conflict=!target ? "Conversation unavailable" :
        target.active ? "Open in another tab" :
        !key.endsWith(".new") && (main.text.trim() || pending && pending!=="[]" || main.files?.length || main.queued) &&
          (!main.revision || savedCopies.get(key)?.revision!==main.revision) ? "Main tab has a draft" : "";
      return {key,title,main,conflict};
    });
  }
  function compareDrafts({key,title,main},first=localDraft(key),other=main) {
    by("draftCompareTitle").textContent=title;
    const copies=by("draftCopies"), hint=by("draftCopyStatus");
    hint.textContent="Select text to copy into either draft. Both copies stay separate.";
    copies.replaceChildren();
    const lines=[first,other].map(row=>(row.text || "").split("\n")), changes=[], panes=[];
    const last=Math.max(...lines.map(group=>group.length));
    for (let i=0;i<last;i++) if (lines[0][i]!==lines[1][i]) changes.push(i);
    const changed=new Set(changes);
    for (const [side,copy] of [first,other].entries()) {
      const label=copy.tab ? "Tab "+copy.tab : side ? "Main tab" : "This tab";
      const section=document.createElement("section"), area=document.createElement("pre");
      area.tabIndex=0;
      // Keep native text selection and copy semantics, even across highlighted lines.
      const markers=new Map();
      for (const [i,value] of lines[side].entries()) {
        if (i) area.append("\n");
        if (!changed.has(i)) {area.append(value);continue;}
        const span=text("span",value);
        span.className="changed-line";
        area.append(span);
        markers.set(i,span);
      }
      if (!copy.text) area.append(copy.queued ? "Queued follow-up" : "No draft text");
      panes.push({area,markers});
      area.setAttribute("aria-label",label+" draft text");
      const stamp=copy.edited ? date.format(copy.edited) : "Edit time unavailable";
      const names=copy.files?.map(file=>file.path || file.sourcePath || file.name);
      const copyButton=text("button","Copy selection");
      copyButton.disabled=!copy.text;
      copyButton.onclick=async()=>{
        const range=window.getSelection();
        const selection=area.contains(range?.anchorNode) && area.contains(range?.focusNode) ? range.toString() : "";
        if (!selection) {hint.textContent="Select some text in "+label.toLowerCase()+" first.";area.focus();return;}
        try {await api.copyText(selection);hint.textContent="Copied "+selection.length+" characters. Paste into either draft.";}
        catch {hint.textContent="Select text and copy it manually.";}
      };
      section.append(text("strong",label+" · "+stamp),area,text("small",names?.length ? "Files · "+names.join(", ") : "No attachments"),copyButton);
      copies.append(section);
    }
    const previous=by("previousDraftDifference"), next=by("nextDraftDifference");
    let current=0;
    function jump(index) {
      current=index;
      const line=changes[current];
      by("draftDifferenceCount").textContent=changes.length ? "Change "+(current+1)+" of "+changes.length+" · Line "+(line+1) : "No text differences";
      previous.disabled=!current;
      next.disabled=current+1>=changes.length;
      for (const {area,markers} of panes) {
        area.querySelector(".active")?.classList.remove("active");
        const selected=markers.get(line);
        selected?.classList.add("active");
        area.scrollTop=selected ? selected.getBoundingClientRect().top-area.getBoundingClientRect().top+area.scrollTop-area.clientHeight/3 : line===undefined ? 0 : area.scrollHeight;
      }
    }
    previous.onclick=()=>jump(current-1);
    next.onclick=()=>jump(current+1);
    const name=by("separateDraftName"), keep=by("saveSeparateDraft");
    by("separateDraft").hidden=!api.secondary || key.endsWith(".new") || first.remote || first.queued || first.saved || !main;
    name.value=title.slice(0,90)+" · Copy";
    keep.onclick=async()=>{
      if (!name.value.trim() || name.value.trim()===title) {hint.textContent="Enter a distinct chat name.";name.focus();return;}
      keep.disabled=true;
      try {
        await save(key,name.value.trim());
        picked.delete(key);
        compare.close();
        destinations.close();
        if (preview.open) preview.close();
        const result="Saved “"+name.value.trim()+"” in Chats. The original draft is unchanged.";
        if (dialog.open) {
          await load({project:project.value,folder:folder.value,top:list.scrollTop});
          status.textContent=result;
        }
        const shutdown=by("closeConversationTabDialog");
        if (shutdown.open) {
          by("closeConversationTabStatus").textContent=result;
          await describeClose(shutdown.dataset.active==="true");
        }
      } catch (error) {hint.textContent=error.message;}
      finally {keep.disabled=false;}
    };
    compare.showModal();
    jump(0);
  }
  compare.onclose=()=>by("draftCopies").replaceChildren();
  destinations.onclose=()=>{decisions.replaceChildren();saveClear.onclick=null;};
  function showDecisions(results) {
    const clear=results.filter(item=>!item.conflict), conflicts=results.length-clear.length;
    by("draftConflicts").textContent=conflicts ? conflicts+" conflict"+(conflicts===1 ? "" : "s")+" · Nothing saved yet." :
      "All "+clear.length+" selected drafts are available to save.";
    decisions.replaceChildren();
    for (const item of results) {
      const row=document.createElement("div");
      row.append(text("span",item.title+" · "+(item.conflict || "Ready")));
      if (item.conflict) {
        const inspect=text("button","Compare");
        inspect.onclick=()=>compareDrafts(item);
        row.append(inspect);
      }
      decisions.append(row);
    }
    saveClear.hidden=!clear.length;
    saveClear.textContent="Save "+clear.length+" available";
    saveClear.onclick=()=>{
      destinations.close();
      void saveSelection(clear.map(({key,title})=>[key,title]));
    };
    destinations.showModal();
  }
  savePicked.onclick=()=>saveSelection([...picked],!!hiddenPicks());
  reviewPicked.onclick=()=>saveSelection([...picked],true);
  async function saveSelection(selection,review=false) {
    if (opening || !selection.length) return;
    opening=savePicked.disabled=reviewPicked.disabled=true;
    const failures=[];
    try {
      const checks=await checkDestinations(selection);
      if (!dialog.open) return;
      if (review || checks.some(item=>item.conflict)) return showDecisions(checks);
      for (const [key,title] of selection) {
        try {await save(key);picked.delete(key);}
        catch (error) {failures.push(title+" — "+error.message);}
      }
      if (!dialog.open) return;
      await load({project:project.value,folder:folder.value,top:list.scrollTop});
      status.textContent="Saved "+(selection.length-failures.length)+" of "+selection.length+
        ". "+rows.filter(row=>row.private && !row.remote).length+" private drafts left in this tab. "+failures.join(" ");
      query.focus();
    } catch (error) {status.textContent=error.message;}
    finally {opening=savePicked.disabled=reviewPicked.disabled=false;}
  }
  function render() {
    detail.textContent="";
    const needle=query.value.trim().toLowerCase();
    const words=terms(needle), mark=needle && allWords.checked ? pattern(needle) : needle;
    const active=Number(!!project.value)+Number(!!folder.value)+Number(allWords.checked);
    filters.textContent=active ? "Filters ("+active+")" : "Filters";
    list.replaceChildren();
    const today=new Date().toDateString();
    let previous,privateCount=0;
    for (const row of rows) {
      if ((project.value && project.value!==projectKey(row)) || (folder.value && folder.value!==row.folder)) continue;
      const base=row.copyName || row.title || (row.first ? "New conversation" : "Untitled conversation");
      const title=row.edit ? "Prompt edit · Turn "+row.edit.number+" · "+base : base;
      const body=row.text.toLowerCase(), fileNeedle=needle.replaceAll("\\","/");
      const inFile=(file,term)=>file.name.toLowerCase().includes(term) || file.path?.toLowerCase().includes(term);
      const matchesFile=file=>terms(fileNeedle).some(term=>inFile(file,term));
      if (!(row.remote && row.edit) && !words.every(term=>body.includes(term) || title.toLowerCase().includes(term) ||
          row.files.some(file=>inFile(file,term.replaceAll("\\","/"))))) continue;
      const found=needle && pattern(needle).exec(row.text);
      const index=found ? found.index : -1;
      if (row.private) privateCount++;
      else if (privacyFilter.ariaPressed==="true") continue;
      const li=document.createElement("li"), button=document.createElement("button");
      button.type="button";
      // Only group adjacent visible results, keeping the global recency order.
      if (!previous || projectKey(row)!==projectKey(previous) || row.folder!==previous.folder || row.treeLabel!==previous.treeLabel)
        li.dataset.location=location(row);
      previous=row;
      let target=row;
      const tab=row.targets ? row.targets.length+" tabs" : row.tab ? "Tab "+row.tab+(row.remote ? "" : " (this tab)") : "";
      const description=[tab,location(row),row.folder].filter(Boolean).join(" · ");
      button.setAttribute("aria-describedby","draftsDetail");
      const stamp=document.createElement("time");
      if (row.edited) {
        const edited=new Date(row.edited);
        stamp.dateTime=edited.toISOString();
        stamp.title="Last edited "+edited.toLocaleString();
        stamp.setAttribute("aria-label",stamp.title);
        stamp.textContent=(edited.toDateString()===today ? time : date).format(edited);
      } else stamp.textContent="Earlier draft";
      const heading=text("strong",title,mark);
      if (tab) {
        const owner=text("bdi",tab);
        owner.className="draft-tab";
        heading.prepend(owner);
      }
      const privacy=text("small",(row.private ? row.remote ? "Only in tab "+row.tab : "Only in this tab" : "Saved")+
        (row.queued ? " · Queued follow-up" : ""));
      privacy.className="draft-storage";
      privacy.append(" · ",stamp);
      li.addEventListener("focusin",()=>{detail.textContent=description+" · "+(stamp.title || stamp.textContent);});
      li.addEventListener("focusout",()=>{detail.textContent="";});
      if (row.text) {
        let start=Math.max(0,index-24);
        while (start && start<index && !/\s/.test(row.text[start-1])) start++;
        const snippet=row.text.slice(start,start+320);
        button.append(text("span",(start ? "…" : "")+snippet+(start+snippet.length<row.text.length ? "…" : ""),mark));
      }
      button.append(heading,privacy);
      let attachments;
      if (row.files.length) {
        const files=text("small","Files · ");
        files.className="draft-files";
        const matching=needle ? row.files.filter(matchesFile) : [];
        for (const [i,file] of (matching.length ? matching : row.files).entries()) {
          if (i) files.append(", ");
          const hit=needle && matchesFile(file);
          const label=hit && file.path && !file.name.toLowerCase().includes(fileNeedle) ? file.path : file.name;
          const part=text("bdi",label,hit ? pattern(fileNeedle) : "");
          part.title=file.path || file.name;
          files.append(part);
        }
        if (matching.length) button.append(files);
        else {
          attachments=document.createElement("details");
          attachments.className="draft-attachments";
          attachments.append(text("summary",row.files.length+(row.files.length===1 ? " attachment" : " attachments")),files);
        }
      }
      const open=async()=>{
        if (opening) return;
        opening=true;
        try {
          const hit=preview.open ? (row.text ? textMatch : undefined) :
            found ? {start:index,text:found[0]} : undefined;
          // A different tab can open Drafts before this tab gets a close event.
          if (target.remote) await rememberView();
          if (row.edit && !row.remote) {
            if (!await resumePromptEdit(row,target.targetId,hit)) return;
          } else await api.resumeDraft(target.targetId,hit);
          if (preview.open) preview.close();
          dialog.close();
          if (!target.remote) resumeComposer(hit);
        } catch (error) {(preview.open ? by("draftPreviewStatus") : status).textContent=error.message;}
        finally {opening=false;}
      };
      button.onclick=open;
      const inspect=text("button","Preview");
      inspect.type="button";
      inspect.className="draft-preview";
      inspect.draftKey=row.key;
      inspect.draftOwner=row.tab;
      inspect.isEdit=!!row.edit;
      inspect.setAttribute("aria-describedby","draftsDetail");
      inspect.setAttribute("aria-label","Preview draft: "+title+(tab ? " · "+tab : ""));
      inspect.setAttribute("aria-haspopup","dialog");
      inspect.onclick=()=>{
        previewButton=inspect;
        const candidates=[...list.querySelectorAll(".draft-preview[aria-haspopup]")];
        const at=candidates.indexOf(inspect);
        by("draftPosition").textContent=(at+1)+" of "+candidates.length;
        const back=by("previousDraft"), next=by("nextDraft");
        back.disabled=!at;
        next.disabled=at+1>=candidates.length;
        back.onclick=()=>candidates[at-1]?.click();
        next.onclick=()=>candidates[at+1]?.click();
        const savePreview=by("savePreviewDraft");
        savePreview.hidden=!row.private || row.remote || !!row.edit || row.key===currentKey && !row.sessionId || isSaved(row.key);
        savePreview.onclick=async()=>{
          if (opening) return;
          opening=savePreview.disabled=true;
          try {
            const [check]=await checkDestinations([[row.key,title]]);
            if (!preview.open || previewButton!==inspect) return;
            if (check.conflict) return compareDrafts(check);
            await save(row.key);
            picked.delete(row.key);
            savePreview.hidden=true;
            await load({project:project.value,folder:folder.value,top:list.scrollTop});
            if (preview.open && previewButton===inspect) {
              const replacement=[...list.querySelectorAll(".draft-preview")].find(node=>node.draftKey===row.key && node.draftOwner===row.tab && !node.isEdit);
              if (replacement) replacement.click();
              else {previewButton=query;back.disabled=next.disabled=true;}
              by("draftPreviewStatus").textContent="Saved “"+title+"”.";
            }
          } catch (error) {by("draftPreviewStatus").textContent=error.message;}
          finally {opening=savePreview.disabled=false;}
        };
        by("draftPreviewTitle").textContent=title;
        by("draftPreviewLocation").textContent=description;
        by("draftPreviewText").textContent=row.text || (row.queued ? "Queued follow-up. Resume to review the queue." : "Attachments only");
        by("draftPreviewFiles").replaceChildren(...row.files.map(file=>{
          const item=text("li",file.path || file.name);
          if (!target.remote && file.id) item.dataset.id=file.id;
          return item;
        }));
        viewFile.onclick=async()=>{
          if (opening || !preview.open) return;
          const id=viewFile.dataset.id;
          opening=true;
          try {
            await api.resumeDraft(target.targetId);
            const chip=[...by("attachment").children].find(item=>item.dataset.id===id);
            if (currentKey!==row.key || !chip || chip.dataset.kind==="missing")
              throw Error("Attachment changed. Reopen Drafts to refresh the list.");
            chip.querySelector(".attachment-open").click();
          } catch (error) {by("draftPreviewStatus").textContent=error.message;}
          finally {opening=false;}
        };
        by("draftPreviewStatus").textContent="Preview only. Resuming opens the draft without sending it.";
        resume.textContent=row.edit ? "Resume edit" : target.remote ? "Switch to tab "+target.tab : "Resume in chat";
        resume.onclick=open;
        find.value=query.value.trim();
        matches.hidden=!find.value;
        if (!preview.open) preview.showModal();
        content.scrollTop=0;
        findMatches();
      };
      const actions=document.createElement("div");
      if (row.targets) {
        const destination=document.createElement("select");
        destination.setAttribute("aria-label","Resume "+title+" in tab");
        for (const item of row.targets) destination.add(new Option("Tab "+item.tab+(item.remote ? "" : " (here)")));
        destination.selectedIndex=Math.max(0,row.targets.findIndex(item=>!item.remote));
        destination.onchange=()=>{target=row.targets[destination.selectedIndex];};
        destination.onchange();
        actions.append(destination);
      }
      if (row.remote && row.edit) {
        inspect.textContent="Resume in tab "+row.tab;
        inspect.setAttribute("aria-label","Resume "+title+" in tab "+row.tab);
        inspect.removeAttribute("aria-haspopup");
        inspect.onclick=open;
      }
      actions.append(inspect);
      if (!row.edit && row.sessionId && tabs.value==="all") {
        for (const peer of rows) {
          if (peer.edit || peer.key!==row.key || peer.tab===row.tab || peer.revision && peer.revision===row.revision) continue;
          const view=text("button","Compare · Tab "+peer.tab);
          view.className="draft-save";
          view.title="Another copy of this chat in tab "+peer.tab;
          view.onclick=()=>compareDrafts({key:row.key,title,main:peer},row,peer);
          actions.append(view);
        }
      }
      if (row.private && !row.remote && row.edit) {
        const persist=text("button","Save edit");
        persist.className="draft-save";
        persist.type="button";
        persist.onclick=async()=>{
          if (opening) return;
          try {
            window.promptEdits.save(row.key,row.edit.messageIndex);
            await load({project:project.value,folder:folder.value,top:list.scrollTop});
            status.textContent="Saved the edit to turn "+row.edit.number+". Other drafts are unchanged.";
          } catch (error) {status.textContent=error.message;}
        };
        actions.append(persist);
      }
      if (row.private && !row.remote && !row.edit) {
        const first=row.key===currentKey && !row.sessionId;
        const persist=text("button",first ? "Save & close…" : "Save");
        persist.className="draft-save";
        persist.type="button";
        persist.onclick=async()=>{
          if (first) {
            dialog.close();
            document.querySelector(".close-conversation-tab")?.click();
            return;
          }
          if (opening) return;
          opening=persist.disabled=true;
          try {
            const at=[...list.querySelectorAll(".draft-save")].indexOf(persist);
            const [check]=await checkDestinations([[row.key,title]]);
            if (!dialog.open) return;
            if (check.conflict) return compareDrafts(check);
            await save(row.key);
            picked.delete(row.key);
            await load({project:project.value,folder:folder.value,top:list.scrollTop});
            if (dialog.open) {
              const actions=list.querySelectorAll(".draft-save");
              (actions[at] || actions[at-1] || query).focus();
              status.textContent="Saved “"+title+"”. "+rows.filter(r=>r.private && !r.remote).length+" private drafts left in this tab.";
            }
          } catch (error) {status.textContent=error.message;}
          finally {opening=persist.disabled=false;}
        };
        actions.append(persist);
        if (!first) {
          const check=document.createElement("input");
          check.type="checkbox";
          check.className="draft-pick";
          check.checked=picked.has(row.key);
          check.setAttribute("aria-label","Select to save "+title);
          check.onchange=()=>{
            if (check.checked) picked.set(row.key,title);
            else picked.delete(row.key);
            showPicked();
          };
          const label=text("label","Select");
          label.prepend(check);
          label.className="draft-pick-label";
          actions.prepend(label);
        }
      }
      li.append(button,actions);
      if (attachments) li.append(attachments);
      list.append(li);
    }
    showPicked();
    privacyFilter.textContent=(privacyFilter.ariaPressed==="true" ? "Show all · " : "Private only · ")+privateCount;
    privacyFilter.hidden=privacyFilter.ariaPressed!=="true" && !privateCount;
    const privateTotal=rows.filter(row=>row.private && !row.remote).length;
    remaining.hidden=tabs.value==="all" || privateTotal<=privateCount;
    remaining.textContent="Show remaining "+privateTotal+" private drafts in this tab";
    const count=list.childElementCount;
    searchTabs.hidden=!!count || tabs.value==="all";
    by("draftsHeading").textContent=count ? "Drafts ("+count+")" : "Drafts";
    status.textContent=count ? (count===1 ? "" : "Most recent first")
      : rows.length ? "No matching drafts. Try a different search or filter." : "No unsent drafts here.";
  }
  async function load(view) {
    const ticket=++generation;
    const all=tabs.value==="all";
    if (!view?.typing) {
      status.textContent="Finding drafts…";
      detail.textContent="";
      searchTabs.hidden=true;
      rows=[];
      project.replaceChildren(new Option("All projects",""));
      folders();
      list.replaceChildren();
    }
    by("draftsScope").textContent=all ? "Drafts in this window. Each opens in its own tab without sending."
      : api.secondary ? "This tab’s private drafts and saved drafts. Opening a draft sends nothing."
      : "Main tab and saved drafts only. Opening a draft sends nothing.";
    try {
      const edits=window.promptEdits.list();
      const drafts=await api.listDrafts([...new Set([...localKeys(),...edits.map(item=>item.key)])],all,
        {needle:query.value.trim().toLowerCase(),words:allWords.checked});
      if (ticket!==generation) return;
      rows=drafts.map(row=>{
        // Two tabs may have the exact same key, especially for a first draft.
        if (row.remote) return row;
        const local=localDraft(row.key);
        return {...row,copyName:local.copyName,revision:local.revision || (!local.text && !local.files && row.revision),
          private:row.private && !local.saved,queued:local.queued || row.queued,
          text:local.text || row.text,files:local.files || row.files,edited:Math.max(local.edited,row.edited)};
      }).filter(row=>row.edit || row.text.trim() || row.files.length || row.queued);
      for (const edit of edits) {
        const owner=drafts.find(row=>!row.remote && row.key===edit.key);
        if (owner) rows.push({...owner,text:edit.text,edit,edited:edit.edited || owner.edited,private:!edit.saved,files:[],queued:false,revision:undefined});
      }
      for (const key of picked.keys())
        if (!rows.some(row=>row.key===key && row.private && !row.remote && !row.edit)) picked.delete(key);
      rows.sort((a,b)=>b.edited-a.edited);
      if (all) {
        // Only group durable handoffs by their save ID. Equal names, text or
        // attachment labels alone cannot distinguish independent private edits.
        const seen=new Map();
        rows=rows.filter(row=>{
          if (!row.revision || row.private) return true;
          const original=seen.get(row.revision);
          if (!original) {seen.set(row.revision,row);return true;}
          (original.targets??=[{...original}]).push(row);
          return false;
        });
      }
      project.replaceChildren(new Option("All projects",""));
      const names=new Map(rows.map(row=>[projectKey(row),row.projectName || "Standalone chats"]));
      for (const [key,label] of names) project.add(new Option(label,key));
      if (names.has(view?.project)) project.value=view.project;
      folders();
      if ([...folder.options].some(option=>option.value===view?.folder)) folder.value=view.folder;
      render();
      list.scrollTop=view?.top || 0;
      if (document.activeElement===query && !view?.typing) query.select();
    } catch (error) {if (ticket===generation) status.textContent=error.message;}
  }
  by("findTabDrafts").onclick=()=>{
    by("tabSwitcher").close();
    tabs.value="all";
    query.value=by("tabQuery").value;
    privacyFilter.ariaPressed="false";
    dialog.showModal();
    query.focus();
    void load();
  };
  remaining.onclick=()=>{
    query.value="";
    project.value="";
    folders();
    privacyFilter.ariaPressed="true";
    render();
    query.focus();
  };
  by("reviewTabDrafts").onclick=()=>openTabDrafts(false);
  function openTabDrafts(privateOnly) {
    by("closeConversationTabDialog").close();
    if (!dialog.open) dialog.showModal();
    tabs.value="current";
    privacyFilter.ariaPressed=String(!!privateOnly);
    query.value="";
    void load();
  };
  by("draftsToggle").onclick=async()=>{
    const view=await api.draftView();
    if (dialog.open) return;
    privacyFilter.ariaPressed="false";
    tabs.value=view?.all ? "all" : "current";
    query.value=view?.query || "";
    filters.ariaExpanded=saved?.expanded || "false";
    filters.textContent="Filters";
    dialog.showModal();
    query.focus();
    void load(saved);
  };
  tabs.onchange=()=>void load({project:project.value,folder:folder.value});
  searchTabs.onclick=()=>{ tabs.value="all";query.focus();tabs.onchange(); };
  let searchTimer;
  allWords.onchange=query.oninput=()=>{
    clearTimeout(searchTimer);
    if (tabs.value!=="all") return render();
    ++generation;
    // Keep ordinary draft matches interactive while edit owners check their private text.
    rows=rows.filter(row=>!(row.remote && row.edit));
    render();
    if (!list.childElementCount) status.textContent="Searching all open tabs…";
    searchTimer=setTimeout(()=>{if (dialog.open) void load({project:project.value,folder:folder.value,typing:true});},140);
  };
  folder.onchange=render;
  project.onchange=()=>{folders();render();};
  query.onkeydown=event=>{
    if (event.isComposing || !["Enter","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const first=list.querySelector("button");
    if (event.key==="Enter") first?.click();
    else first?.focus();
  };
  list.onkeydown=event=>{
    if (event.target.tagName==="SELECT") return;
    if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const item=event.target.closest("li");
    if (event.key==="ArrowDown") item.nextElementSibling?.firstChild.focus();
    else (item.previousElementSibling?.firstChild || query).focus();
  };
  function rememberView() {return api.draftView({query:query.value,all:tabs.value==="all"});}
  dialog.onclose=()=>{
    clearTimeout(searchTimer);
    saved={project:project.value,folder:folder.value,expanded:filters.ariaExpanded,top:list.scrollTop};
    void rememberView();
    ++generation;
    picked.clear();
    showPicked();
    rows=[];
    list.replaceChildren();
    query.value="";
  };
}
