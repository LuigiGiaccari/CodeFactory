// In a secondary tab, drafts live in sessionStorage until explicitly handed off.
// Keep file bytes in the host. A saved snapshot is invalidated on further edits.
let privateDraftGuard;
// Pair edits between shared lines. Bound the alignment table on long pasted
// documents and preserve the common prefix and suffix even in the fallback.
function alignDraftLines(before,after) {
  const a=before.split("\n"), b=after.split("\n"), result=[];
  let i=0,j=0,m=a.length,n=b.length;
  while (i<m && j<n && a[i]===b[j]) result.push([a[i++],b[j++]]);
  while (m>i && n>j && a[m-1]===b[n-1]) {m--;n--;}
  const width=n-j+1, at=(x,y)=>(x-i)*width+y-j;
  const table=(m-i+1)*width<=1000000 && new Uint32Array((m-i+1)*width);
  if (table) for (let x=m-1;x>=i;x--) for (let y=n-1;y>=j;y--)
    table[at(x,y)]=a[x]===b[y] ? table[at(x+1,y+1)]+1 : Math.max(table[at(x+1,y)],table[at(x,y+1)]);
  let x=i,y=j,first=i,second=j;
  function flush() {
    // In a replacement block, align the most similar rows first. A note
    // inserted just above a revised instruction is an independent choice.
    const left=x-first,right=y-second;
    if (left && right && left!==right && left*right<=4096) {
      const rowWidth=right+1, scores=new Uint32Array((left+1)*rowWidth);
      const similarity=(l,r)=>{
        const limit=Math.min(l.length,r.length,128);
        let start=0,end=0;
        while (start<limit && l[start]===r[start]) start++;
        while (start+end<limit && l[l.length-1-end]===r[r.length-1-end]) end++;
        return 1+Math.floor(100*(start+end)/Math.max(1,l.length,r.length));
      };
      for (let l=left-1;l>=0;l--) for (let r=right-1;r>=0;r--) {
        const pos=l*rowWidth+r;
        scores[pos]=Math.max(scores[pos+rowWidth],scores[pos+1],
          scores[pos+rowWidth+1]+similarity(a[first+l],b[second+r]));
      }
      while (first<x && second<y) {
        const pos=(left+first-x)*rowWidth+right+second-y;
        if (scores[pos]===scores[pos+1+rowWidth]+similarity(a[first],b[second])) result.push([a[first++],b[second++]]);
        else if (scores[pos]===scores[pos+rowWidth]) result.push([a[first++],undefined]);
        else result.push([undefined,b[second++]]);
      }
    }
    while (first<x || second<y) result.push([first<x ? a[first++] : undefined,second<y ? b[second++] : undefined]);
  }
  while (table && x<m && y<n) {
    if (a[x]===b[y]) {
      flush();
      result.push([a[x++],b[y++]]);
      first=x;second=y;
    } else if (table[at(x+1,y)]>=table[at(x,y+1)]) x++;
    else y++;
  }
  x=m;y=n;
  flush();
  while (x<a.length) result.push([a[x++],b[y++]]);
  return result;
}
function mixDraftLines(aligned,choices) {
  return aligned.map((pair,i)=>pair[choices.get(i) || 0]).filter(line=>line!==undefined).join("\n");
}
if (typeof module!=="undefined") module.exports={alignDraftLines,mixDraftLines};
function createDraftBrowser(by,api,storage,showComposer) {
  const dialog=by("draftsDialog"), query=by("draftsQuery"), status=by("draftsStatus");
  const project=by("draftsProject"), folder=by("draftsFolder"), list=by("draftsList");
  const filters=by("draftsFilters"), tabs=by("draftsTabs"), kind=by("draftKind");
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
    const editHit=by("draftEditMatch");
    editHit.hidden=true;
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
    editHit.hidden=!textMatch || !by("draftPreviewText").dataset.editable;
    editHit.onclick=()=>resume.click();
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
    // The paste controller reveals a folded hit or translates the source
    // offset to a textarea offset. Keep the preview's source match intact.
    const prompt=by("prompt"), detail={...match};
    if (!prompt.dispatchEvent(new CustomEvent("reveal-folded-match",{detail,cancelable:true}))) return;
    const {text}=detail;
    let start=detail.start;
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
  // conversation. Both prompt edits and text selections must wait for the
  // destination composer. Restoring it after setting the range clears it.
  async function resumeLocalMatch(row,targetId,hit) {
    const owner=preview.open ? preview : dialog;
    const stop=new AbortController();
    const {signal}=stop;
    let timer;
    owner.addEventListener("close",()=>stop.abort(),{signal});
    try {
      await api.resumeDraft(targetId,hit);
      if (!owner.open || signal.aborted) return false;
      const ready=()=>row.sessionId || row.edit ? window.promptEdits.ready(row.key) : currentKey===row.key;
      if (!ready()) {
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
      if (!ready()) throw Error("The draft is not ready. Reopen Drafts and try again.");
      if (!row.edit) return true;
      if (!window.promptEdits.resume(row.key,row.edit.index))
        throw Error("This edit is unavailable. Reopen Drafts and try again.");
      if (row.alternate) by("swapPromptVersion").click();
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
    return Object.fromEntries(["text","pastes","mentions","model","pending","queuePaused","queueEdit","sideQuestion"].map(name=>[name,value(name)]));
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
    if (copyName || savedKey===key) savedCopies.set(key,{signature:before,revision,copyName,savedKey});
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
    const discard=by("confirmCloseConversationTab");
    // A handoff opened from Chats still supports explicitly discarding that
    // stored draft. Once saved here, a clean batch can close directly.
    const plain=!label && saved>0 && (!active || !!savedCopies.get(currentKey)?.savedKey);
    discard.hidden=plain;
    dialog.dataset.savedOnly=String(plain);
    discard.textContent=keys.size>1 && label ? "Discard "+label+" and close" : "Discard and close";
    if (plain) {
      by("closeConversationTabStatus").textContent="All drafts are saved.";
      by("saveCloseConversationTab").textContent="Close tab";
    }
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
        const copy=isSaved(key) && savedCopies.get(key);
        if (copy?.savedKey) {
          const open=text("button","Open saved copy");
          open.type="button";
          open.onclick=async()=>{
            try {
              const all=await api.listDrafts(localKeys(),true);
              const target=all.find(row=>row.key===copy.savedKey && (!row.revision || row.revision===copy.revision) && !row.edit);
              if (!target) throw Error("The saved copy changed. Reopen Drafts.");
              await api.resumeDraft(target.targetId);
              dialog.close();
              if (!target.remote) showComposer();
            } catch (error) { by("closeConversationTabStatus").textContent=error.message; }
          };
          entry.append(copy.copyName ? " → "+copy.copyName+" " : " ",open);
        }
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
      if (plain || active && isSaved(currentKey)) dialog.dataset.active="false";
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
    hasPending:()=>localKeys().some(key=>!isSaved(key)) || window.promptEdits.list().some(row=>!row.saved),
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
  // Keep the search index for private queues and pasted text inside this renderer.
  function draftParts(key,body) {
    const load=name=>{
      try {
        const value=JSON.parse(storage.getItem(prefix+key+"."+name) || "[]");
        return Array.isArray(value) ? value : Array.isArray(value?.ranges) ? value.ranges : [];
      } catch {return [];}
    };
    const pending=load("pending").filter(item=>item && typeof item.text==="string");
    const queueState=storage.getItem(prefix+key+".queuePaused")==="1" ? "Paused" :
      key===currentKey && by("followupQueueState").textContent==="Automatic" ? "Automatic" : "Held";
    const blocks=[];
    let instruction="", previous=0;
    for (const range of load("pastes")) {
      if (!Array.isArray(range)) continue;
      const [start,length,id,quote]=range;
      if (quote!=null || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) || !Number.isSafeInteger(id) ||
          start<previous || length<1 || start+length>body.length) continue;
      instruction+=body.slice(previous,start);
      previous=start+length;
      const source=body.slice(start,previous);
      blocks.push({id,start,source,lines:source.split(/\r\n?|\n/).length});
    }
    return {pending,queueState,blocks,instruction:instruction+body.slice(previous)};
  }
  function localDraft(key) {
    const queue=storage.getItem(prefix+key+".pending");
    const files=privateFiles.get(key)?.map(({id,name,path,range})=>({id,name,path,range}));
    let pendingMentions;
    try {
      const mentions=JSON.parse(storage.getItem(prefix+key+".mentions") || "[]");
      const missing=new Map(mentions.filter(item=>!item.independent && item.at===null && !mentions.some(other=>other.id===item.id && other.at!==null)).map(item=>[item.id,item.decision]));
      if (missing.size) {
        const choices=[...missing.values()];
        pendingMentions="Pending choices · "+choices.filter(d=>d==="remove").length+" remove · "+
          choices.filter(d=>d==="keep").length+" keep"+(choices.some(d=>!d) ? " · "+choices.filter(d=>!d).length+" undecided" : "");
      }
    } catch { /* An unreadable mention list must not obscure the draft. */ }
    const saved=isSaved(key);
    return {pendingMentions,text:storage.getItem(prefix+key) || "",sideQuestion:storage.getItem(prefix+key+".sideQuestion")==="1",files,saved,copyName:saved && savedCopies.get(key).copyName,
      copyKey:saved && savedCopies.get(key).copyName ? savedCopies.get(key).savedKey : undefined,revision:saved ? savedCopies.get(key).revision : undefined,queued:!!queue && queue!=="[]",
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
      if (!message.match || window.promptEdits.composerReady(message.draftKey)) resumeComposer(message.match);
      else {
        const stop=new AbortController();
        setTimeout(()=>stop.abort(),10000);
        document.addEventListener("draft-ready",event=>{
          stop.abort();
          if (event.detail===message.draftKey) resumeComposer(message.match);
        },{signal:stop.signal});
      }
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
      const names=message.items.map((item,i)=>({id:item.id,name:item.name,path:message.draftPaths?.[i],range:item.kind==="selection" ? item.label.slice(item.name.length+3) : undefined}));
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
  const pickedTurns=new Map();
  function turnKey(row) {return JSON.stringify([row.key,row.edit.messageIndex]);}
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
      button.textContent=(select ? "Select unsaved drafts" : "Clear visible")+" ("+targets.length+")";
      button.onclick=()=>targets.forEach(input=>input.click());
    }
    savePicked.hidden=reviewPicked.hidden=!picked.size;
    savePicked.textContent="Save selected ("+picked.size+")";
    reviewPicked.textContent=hiddenPicks() ? "Review · "+hiddenPicks()+" hidden" : "Review selected";
  }
  async function checkDestinations(selection) {
    const composers=selection.filter(([key])=>!pickedTurns.has(key));
    const targets=new Map(composers.length ? await api.checkDraftDestinations(composers.map(([key])=>key)) : []);
    return selection.map(([key,title])=>{
      const turn=pickedTurns.get(key);
      if (turn) {
        const current=window.promptEdits.list().find(row=>row.key===turn.key && row.messageIndex===turn.edit.messageIndex);
        let conflict;
        try {window.promptEdits.check(turn.key);}
        catch (error) { conflict=error.message; }
        if (!current || current.text!==turn.edit.text || current.alternate!==turn.edit.alternate) conflict="Edit changed. Reopen Drafts.";
        return {key,title,turn,conflict};
      }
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
  let comparisonId=0;
  const keptComparisons=new Map(), combinedSources=new Map();
  async function compareFiles(key,left,right,ticket) {
    const panel=by("draftAttachmentComparison");
    panel.replaceChildren();
    if (!left.files?.length && !right.files?.length) return;
    const copies=await Promise.all([left,right].map(async copy=>{
      const previews=copy.previews=new Map(await api.draftSnapshots(key,copy.tab || copy.ownerTab).catch(()=>[]));
      return (copy.files || []).map(file=>({name:file.path || file.sourcePath || file.name,snapshot:previews.get(file.id)}));
    }));
    if (ticket!==comparisonId || !compare.open) return;
    const [before,after]=copies;
    const details=document.createElement("details"), changes=[];
    const leaf=file=>file.name.split(/[\\/]/).at(-1);
    for (const first of before) {
      let match=after.findIndex(other=>other.name===first.name);
      if (match<0 && before.filter(item=>leaf(item)===leaf(first)).length===1 &&
          after.filter(item=>leaf(item)===leaf(first)).length===1)
        match=after.findIndex(other=>leaf(other)===leaf(first));
      if (match<0) changes.push([first,null,"Only on left"]);
      else {
        const [other]=after.splice(match,1);
        if (first.name!==other.name) changes.push([first,other,"Different paths"]);
        else if (!first.snapshot || !other.snapshot || first.snapshot.revision!==other.snapshot.revision)
          changes.push([first,other,first.snapshot && other.snapshot ? "Changed text" : "Names only"]);
      }
    }
    for (const last of after) changes.push([null,last,"Only on right"]);
    if (!changes.length) {panel.textContent="Matching attachments";return;}
    details.append(text("summary","Compare attachments · "+changes.length+(changes.length===1 ? " difference" : " differences")+" or unverified files"));
    for (const [first,last,label] of changes) {
      details.append(text("strong",label+" · "+(first || last).name+(first && last && first.name!==last.name ? " ↔ "+last.name : "")));
      const row=document.createElement("article");
      const values=[first,last].map(item=>!item ? "No attachment" :
        item.snapshot ? item.snapshot.text+(item.snapshot.truncated ? "\n… First 8,000 characters" : "") : "Filename only · snapshot unavailable");
      const panes=values.map(()=>document.createElement("pre"));
      if (first?.snapshot && last?.snapshot) {
        const aligned=alignDraftLines(...values);
        for (const [i,pair] of aligned.entries()) for (const [side,line] of pair.entries()) {
          if (i) panes[side].append("\n");
          if (line===undefined) continue;
          if (pair[0]===pair[1]) {panes[side].append(line);continue;}
          const other=pair[1-side] || "";
          let start=0,end=line.length;
          while (start<end && line[start]===other[start]) start++;
          while (end>start && line[end-1]===other.at(end-line.length-1) && other.length-line.length+end>start) end--;
          panes[side].append(line.slice(0,start),text("mark",line.slice(start,end)),line.slice(end));
        }
      } else panes.forEach((pane,i)=>pane.textContent=values[i]);
      row.append(...panes);
      details.append(row);
    }
    panel.append(details);
  }
  function sourceVersion(copy) {
    return JSON.stringify([copy.edited,copy.revision,copy.text?.length,(copy.files || []).map(file=>file.id)]);
  }
  function compareDrafts({key,title,main,versions,revised=[]},first=localDraft(key),other=main) {
    by("editCompare").hidden=!versions;
    if (versions) {
      const left=by("leftVersion"),right=by("rightVersion");
      for (const [select,version] of [[left,first],[right,other]]) {
        select.replaceChildren(...versions.map((v,i)=>new Option(v.label,i)));
        select.selectedIndex=versions.indexOf(version);
        select.onchange=()=>{
          if (left.value===right.value) (select===left ? right : left).selectedIndex=versions.indexOf(version);
          compareDrafts({key,title,versions},versions[left.selectedIndex],versions[right.selectedIndex]);
          select.focus();
        };
      }
    }
    first={...first,tab:first.tab || first.ownerTab || main?.sourceTab};
    other={...other};
    const ticket=++comparisonId, filesReady=compareFiles(key,first,other,ticket);
    by("draftCompareTitle").textContent=title;
    const copies=by("draftCopies"), hint=by("draftCopyStatus");
    hint.textContent="Select text to copy into either draft. Both copies stay separate.";
    copies.replaceChildren();
    const aligned=alignDraftLines(first.text || "",other.text || ""), changes=[], panes=[];
    for (const [i,pair] of aligned.entries()) if (pair[0]!==pair[1]) changes.push(i);
    const changed=new Set(changes);
    for (const [side,copy] of [first,other].entries()) {
      const label=copy.label || (copy.tab ? "Tab "+copy.tab : side ? "Main tab" : "This tab");
      const section=document.createElement("section"), area=document.createElement("pre");
      area.tabIndex=0;
      // Keep native text selection and copy semantics, even across highlighted lines.
      const markers=new Map();
      let hasLine=false;
      for (const [i,pair] of aligned.entries()) {
        const value=pair[side];
        if (value!==undefined) {
          if (hasLine) area.append("\n");
          hasLine=true;
        }
        if (!changed.has(i)) {
          const line=text("span",value);
          area.append(line);markers.set(i,line);continue;
        }
        const span=text("span",value ?? "");
        span.className="changed-line";
        if (value===undefined) {
          span.classList.add("line-gap");
          if (hasLine) span.classList.add("after-line");
          span.setAttribute("aria-label","Missing line");
        } else if (pair[1-side]===undefined) {
          span.classList.add("extra-line");
        } else if (value) {
          // A turn is often a single paragraph. Mark just the changed words
          // when a shared prompt has been extended or shortened.
          const peer=pair[1-side] || "";
          let start=0,end=0;
          while (value[start]===peer[start] && start<Math.min(value.length,peer.length)) start++;
          while (end<Math.min(value.length,peer.length)-start && value.at(-1-end)===peer.at(-1-end)) end++;
          const word=char=>/[\p{L}\p{M}\p{N}_]/u.test(char || "");
          while (start && word(value[start]) && word(value[start-1])) start--;
          while (end && word(value.at(-end)) && word(value.at(-end-1))) end--;
          const diff=text(side ? "ins" : "del",value.slice(start,value.length-end));
          span.replaceChildren(value.slice(0,start),diff,value.slice(value.length-end));
          span.classList.add("changed-words");
        }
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
      section.append(text("strong",copy.label ? label : label+(revised.includes(copy.tab) ? " · Revised · " : " · ")+stamp),area);
      if (!copy.label) {
        const labels=text("small",names?.length ? "Files · " : "No attachments");
        names?.forEach((value,i)=>{if (i) labels.append(", ");labels.append(text("bdi",value));});
        section.append(labels);
      }
      section.append(copyButton);
      copies.append(section);
    }
    const linked=by("draftScrollLinked");
    linked.checked=true;
    for (const [index,pane] of panes.entries()) {
      pane.area.onscroll=()=>{
        if (!linked.checked || pane.area.scrollTop===pane.alignedAt) return;
        const peer=panes[1-index], origin=pane.area.getBoundingClientRect().top;
        let low=0, high=aligned.length-1;
        while (low<high) {
          const mid=(low+high)>>1;
          if (pane.markers.get(mid).getBoundingClientRect().bottom<origin) low=mid+1;
          else high=mid;
        }
        const offset=pane.markers.get(low).getBoundingClientRect().top-origin;
        peer.area.scrollTop+=peer.markers.get(low).getBoundingClientRect().top-peer.area.getBoundingClientRect().top-offset;
        peer.alignedAt=peer.area.scrollTop;
      };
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
    const query=by("findDraftCopies"), attachments=by("findDraftFiles"), report=by("draftCopyMatches");
    let hits=[], at=0;
    function move(step) {
      CSS.highlights.delete("draft-current");
      compare.querySelector("[data-hit]")?.removeAttribute("data-hit");
      by("nextCopyMatch").disabled=by("previousCopyMatch").disabled=hits.length<2;
      if (!hits.length) {report.textContent=query.value ? "No matches" : "";return;}
      at=(at+step+hits.length)%hits.length;
      const {group,index,area,side}=hits[at];
      const range=renderedTextRange(group,group.offsets[index],group.lengths[index]);
      CSS.highlights.set("draft-current",new Highlight(range));
      report.textContent=side+" · "+(at+1)+" of "+hits.length;
      area.dataset.hit="";
      area.scrollIntoView({block:"nearest"});
      if (area.tagName==="PRE") revealTranscriptMatch(area,group,range);
    }
    query.value="";
    attachments.checked=false;
    query.oninput=attachments.onchange=()=>{
      at=0;hits=[];
      const files=by("draftAttachmentComparison");
      if (attachments.checked && files.querySelector("details")) files.querySelector("details").open=true;
      const areas=[...copies.querySelectorAll("pre"),...(attachments.checked ? files.querySelectorAll("pre") : [])];
      if (query.value) areas.forEach((area,i)=>{
        const side=(i%2 ? "Right" : "Left")+(i>1 ? " file" : " draft");
        for (const group of renderedTextMatches(area,new RegExp(RegExp.escape(query.value),"giu"),"li",undefined,true))
          for (let index=0;index<group.offsets.length;index++) hits.push({group,index,area,side});
      });
      if (query.value && attachments.checked) [...copies.querySelectorAll("section")].forEach((section,i)=>{
        for (const area of section.querySelectorAll("bdi")) {
          for (const group of renderedTextMatches(area,new RegExp(RegExp.escape(query.value),"giu"),"li",undefined,true))
            for (let index=0;index<group.offsets.length;index++) hits.push({group,index,area,side:i ? "Right filename" : "Left filename"});
        }
      });
      move(0);
    };
    void filesReady.then(()=>{if (compare.open && attachments.checked && query.value) query.oninput();});
    by("nextCopyMatch").onclick=()=>move(1);
    by("previousCopyMatch").onclick=()=>move(-1);
    compare.onkeydown=event=>{
      if (event.key==="Escape" && query.value) {
        event.preventDefault();event.stopPropagation();
        query.value="";query.oninput();jump(current);panes[0].area.focus();
      } else if (event.key==="Enter" && event.target===query) {
        event.preventDefault();move(event.shiftKey ? -1 : 1);
      } else if (event.key==="f" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();event.stopPropagation();query.focus();query.select();
      }
    };
    query.oninput();
    previous.onclick=()=>jump(current-1);
    next.onclick=()=>jump(current+1);
    const name=by("separateDraftName"), keep=by("saveSeparateDraft");
    by("separateDraft").hidden=!api.secondary || key.endsWith(".new") || first.remote || first.queued || first.saved || !main;
    name.value=title.slice(0,90)+" · Copy";
    const source=first.tab ? "Tab "+first.tab : "this tab";
    const mix=by("mixDrafts"), choices=by("mixChoices"), files=by("mixAttachments"), combined=by("mixPreview");
    const selection=new Map(), mode=by("mixMode");
    const sides=[source,other.tab ? "Tab "+other.tab : "Main tab"];
    const summary=by("mixSummary"), review=by("mixReview"), duplicate=by("draftDuplicate");
    const inputs=[first,other], pairKey=JSON.stringify([key,first.tab,other.tab]);
    const fileSets=inputs.map(copy=>(copy.files || []).map(file=>({...file,tab:copy.tab || copy.ownerTab,
      label:file.path || file.sourcePath || file.name})));
    const sets={none:[],source:fileSets[0],other:fileSets[1],both:fileSets.flat()};
    const combining=()=>mode.value==="combine";
    const pickedFiles=()=>sets[combining() ? files.value : mode.value] || [];
    const snapshots=()=>pickedFiles().map(({tab,id})=>({tab,id,revision:inputs.find(copy=>copy.tab===tab)?.previews?.get(id)?.revision}));
    const revisions=()=>JSON.stringify(inputs.map(copy=>[copy.text,copy.edited,copy.revision,
      copy.files?.map(file=>[file.id,copy.previews?.get(file.id)?.revision])]));
    async function sourcesCurrent() {
      if (composer(key).text!==first.text) return false;
      const peers=await api.listDrafts(localKeys(),true);
      return inputs.every(copy=>{
        const row=copy===first ? localDraft(key) : peers.find(row=>!row.edit && row.key===key && row.tab===copy.tab);
        return row && row.text===copy.text && !row.queued &&
          JSON.stringify((row.files || []).map(file=>file.id))===JSON.stringify((copy.files || []).map(file=>file.id));
      });
    }
    let accepted, validated=false, touched=false, ready=false, saving=false;
    const updateMix=()=>{
      const limit=changes.length>500 ? "Combine is available for up to 500 changes." : "";
      const attachments=pickedFiles().length ? "Files · "+pickedFiles().map(file=>file.label).join(", ") : "No attachments";
      const copying=mode.value==="other" ? sides[1] : source;
      mix.hidden=by("mixExpand").hidden=!combining();
      by("mixOutput").hidden=!mode.value;
      by("mixOutput").querySelector("span").textContent=combining() ? "Combined text" : "Copy of "+copying;
      by("draftDestination").textContent=mode.value ? ["Source · "+(combining() ? sides.join(" + ") : copying),"Destination · New chat in main tab",first.projectName || main?.projectName || "Standalone chats",
        first.folder || main?.folder,first.treeLabel || main?.treeLabel,
        combining() && !files.value ? "Choose attachments" : attachments,limit].filter(Boolean).join(" · ") : limit;
      combined.value=combining() ? mixDraftLines(aligned,selection) : inputs[Number(mode.value==="other")].text || "";
      const exceptions=changes.filter(i=>selection.get(i)===1);
      summary.hidden=!combining();
      summary.querySelector("summary").textContent=(changes.length-exceptions.length)+" from "+sides[0]+" · "+exceptions.length+" from "+sides[1];
      summary.querySelector("ul").replaceChildren(...exceptions.map(i=>{
        const item=text("li",""), link=text("button","Line "+(i+1)+" · "+(aligned[i][1] ?? "Omit line"));
        link.type="button";
        link.onclick=()=>{
          const control=choices.children[changes.indexOf(i)].querySelector("select");
          control.scrollIntoView({block:"center"});
          control.onchange();
        };
        item.append(link);
        return item;
      }));
      keep.textContent=combining() ? "Save combined draft" : mode.value ? "Save copy of "+copying : "Choose how to save";
      keep.disabled=saving || !mode.value;
      const issues=[];
      if (!name.value.trim()) issues.push([name,"Enter a distinct chat name."]);
      if (!duplicate.hidden) issues.push([name,"This name is in use. Choose another or review the duplicate."]);
      if (combining() || mode.value==="other") {
        if (combining() && !files.value) issues.push([files,"Choose which attachments to include."]);
        else if (pickedFiles().length>8) issues.push([files,"Choose up to eight attachments."]);
        else if (ready && snapshots().some(file=>!file.revision)) issues.push([files,"Snapshot unavailable. Choose a different source."]);
        if (!combined.value.trim() || combined.value.length>200000) issues.push([combined,"Choose a combination with 1 to 200,000 characters."]);
      }
      review.hidden=!validated;
      review.replaceChildren(...issues.map(([field,message])=>{
        const link=text("button",message);
        link.onclick=()=>field.focus();
        return link;
      }));
      if (!issues.length) review.textContent="Ready to save";
      return issues;
    };
    summary.open=false;
    combined.parentElement.querySelector("mark")?.remove();
    delete combined.dataset.recent;
    duplicate.hidden=review.hidden=true;
    const changedMix=()=>{touched=true;updateMix();};
    const canCombine=changes.length && changes.length<=500 && !by("separateDraft").hidden;
    mode.disabled=false;
    mode.replaceChildren(new Option("Choose a copy or combine…",""),new Option("Copy "+source,"source"));
    if (!other.queued) mode.add(new Option("Copy "+sides[1],"other"));
    if (canCombine) mode.add(new Option("Combine changes","combine"));
    by("mixKey").textContent="Left · "+sides[0]+" · Right · "+sides[1];
    mode.onchange=changedMix;
    by("mixExpand").onclick=()=>{
      const full=by("mixFull"), view=by("mixFullText");
      by("mixFullTitle").textContent=name.value.trim() || "Combined draft";
      view.replaceChildren();
      for (const [i,pair] of aligned.entries()) {
        const value=pair[selection.get(i) || 0];
        const line=text("div",value ?? "");
        if (changed.has(i)) {
          const jump=text("button","Edit line "+(i+1)+(value===undefined ? " · omitted" : ""));
          jump.onclick=()=>{
            full.close();
            const selector=choices.children[changes.indexOf(i)].querySelector("select");
            selector.focus();selector.scrollIntoView({block:"center"});
          };
          line.prepend(jump);
        }
        view.append(line);
      }
      full.showModal();view.scrollTop=0;view.focus();
    };
    choices.replaceChildren();
    files.replaceChildren(new Option("Choose attachments…",""),new Option("No attachments","none"));
    for (const [value,label] of [["source",sides[0]],["other",sides[1]],["both","Both tabs"]]) {
      if (!sets[value].length || value==="both" && fileSets.some(set=>!set.length)) continue;
      files.add(new Option(label+" · "+sets[value].map(f=>f.label).join(", "),value));
    }
    const tools=by("mixStart");
    tools.replaceChildren();
    const reset=text("button","Undo starting draft");
    let priorMix;
    function setChoices(values) {
      for (const [index,line] of changes.entries()) {
        const value=values.get(line) || 0;
        selection.set(line,value);
        choices.children[index].querySelector("select").selectedIndex=value;
      }
      combined.parentElement.querySelector("mark")?.remove();
      combined.scrollTop=choices.scrollTop=0;
      changedMix();
    }
    for (const [i,side] of sides.entries()) {
      const start=text("button","Start from "+side);
      start.type="button";
      start.onclick=()=>{
        priorMix=new Map(selection);
        setChoices(new Map(changes.map(line=>[line,i])));
        reset.hidden=false;
      };
      tools.append(start);
    }
    reset.type="button";
    reset.hidden=true;
    reset.onclick=()=>{setChoices(priorMix);reset.hidden=true;tools.firstChild.focus();};
    tools.append(reset);
    if (changes.some(i=>aligned[i].includes(undefined)) && changes.some(i=>!aligned[i].includes(undefined)))
      tools.append(text("small","Review inserted and omitted lines alongside edits. Check the combined text before saving."));
    let flash;
    for (const line of canCombine ? changes : []) {
      const label=text("label","Line "+(line+1)), select=document.createElement("select");
      select.add(new Option("Left · "+sides[0]+" · "+(aligned[line][0] ?? "Omit line"),"0"));
      select.add(new Option("Right · "+sides[1]+" · "+(aligned[line][1] ?? "Omit line"),"1"));
      select.onchange=()=>{
        selection.set(line,select.selectedIndex);
        priorMix?.set(line,select.selectedIndex);
        changedMix();
        const before=mixDraftLines(aligned.slice(0,line),selection);
        const start=Math.min(combined.value.length,before.length+Number(!!before));
        const end=start+(aligned[line][select.selectedIndex]?.length || 0);
        combined.setSelectionRange(start,end);
        // Measure wrapped lines in an offscreen replica without moving focus.
        const mirror=combined.cloneNode();
        mirror.removeAttribute("id");
        mirror.style.cssText="position:fixed;visibility:hidden;inset:0 auto auto 0;height:0;width:"+combined.clientWidth+"px;font:"+getComputedStyle(combined).font;
        mirror.value=combined.value.slice(0,start);
        document.body.append(mirror);
        combined.scrollTop=Math.max(0,mirror.scrollHeight-combined.clientHeight/2);
        mirror.remove();
        combined.dataset.recent="";
        const marked=text("mark","Line "+(line+1)+" · "+(aligned[line][select.selectedIndex] ?? "Omitted"));
        combined.parentElement.querySelector("mark")?.remove();
        combined.before(marked);
        combined.scrollIntoView({block:"nearest"});
        select.focus({preventScroll:true});
        clearTimeout(flash);
        flash=setTimeout(()=>{if (ticket===comparisonId) delete combined.dataset.recent;marked.remove();},2400);
      };
      label.append(select);choices.append(label);
    }
    files.onchange=changedMix;
    name.oninput=()=>{duplicate.hidden=true;accepted=undefined;changedMix();};
    updateMix();
    const leave=event=>{
      if (!touched || by("separateDraft").hidden) return;
      event.preventDefault();
      const confirmation=by("keepComparison");
      confirmation.returnValue="cancel";
      confirmation.onclose=async()=>{
        if (!["keep","discard"].includes(confirmation.returnValue)) return;
        if (confirmation.returnValue==="keep") {
          await filesReady;
          keptComparisons.set(pairKey,{revisions:revisions(),name:name.value,selection,files:files.value,mode:mode.value,count:pickedFiles().length});
          if (keptComparisons.size>8) keptComparisons.delete(keptComparisons.keys().next().value);
        } else keptComparisons.delete(pairKey);
        compare.close();
        if (dialog.open) render();
      };
      confirmation.showModal();
    };
    compare.oncancel=compare.querySelector('form[method="dialog"]').onsubmit=leave;
    filesReady.then(async()=>{
      if (!compare.open || comparisonId!==ticket) return;
      ready=true;
      for (const option of files.options) if (sets[option.value]?.some(file=>
        !inputs.find(copy=>copy.tab===file.tab)?.previews?.get(file.id)?.revision)) {
        option.textContent+=" · Snapshot unavailable";
        option.disabled=true;
      }
      const saved=keptComparisons.get(pairKey);
      if (saved && !touched && !by("separateDraft").hidden) {
        keptComparisons.delete(pairKey);
        const current=saved.revisions===revisions() && await sourcesCurrent().catch(()=>false);
        if (!compare.open || comparisonId!==ticket || touched) return;
        if (!current) hint.textContent="A source changed. Refresh Drafts and review both copies before combining them.";
        else {
          name.value=saved.name;
          mode.value=saved.mode;
          files.value=saved.files;
          const selectors=choices.querySelectorAll("select");
          changes.forEach((line,i)=>{
            const choice=saved.selection.get(line) || 0;
            selection.set(line,choice);
            selectors[i].selectedIndex=choice;
          });
          touched=true;
          hint.textContent="Resumed unfinished choices in this tab.";
        }
      }
      updateMix();
    });
    by("keepDraftTitle").onclick=()=>{accepted=name.value.trim();duplicate.hidden=true;keep.click();};
    keep.onclick=async()=>{
      validated=true;
      if (!name.value.trim()) {updateMix();name.focus();return;}
      if (saving || !mode.value) return;
      saving=keep.disabled=true;
      mode.disabled=true;
      try {
        const requested=name.value.trim();
        await filesReady;
        const snapshot=await api.sidebarConversations();
        if (!compare.open || requested!==name.value.trim()) return;
        const chats=[...snapshot.unassigned,...snapshot.projects.flatMap(project=>project.sessions)];
        const existing=title=>chats.find(row=>row.title?.trim().toLowerCase()===title.toLowerCase());
        const found=existing(requested) || (requested===title && {title,folder:first.folder || "",sessionId:key.split(".").at(-1)});
        by("keepDraftTitle").hidden=requested===title;
        if (found && accepted!==requested) {
          duplicate.hidden=false;
          duplicate.querySelector("span").textContent="Already used · "+found.title+" · "+found.folder+" · #"+found.sessionId.slice(0,8);
          let suffix=2;
          const base=requested.slice(0,88).trim();
          while (existing(base+" ("+suffix+")")) suffix++;
          const suggestion=base+" ("+suffix+")", suggest=by("suggestDraftTitle");
          suggest.textContent="Use “"+suggestion+"”";
          suggest.onclick=()=>{name.value=suggestion;name.oninput();name.focus();};
          updateMix();
          suggest.focus();
          return;
        }
        const issues=updateMix();
        if (issues.length) {review.querySelector("button").click();return;}
        if (combining() || mode.value==="other") {
          if (!await sourcesCurrent()) {hint.textContent="A source changed. Refresh Drafts and review both copies before combining them.";return;}
          if (!compare.open || comparisonId!==ticket || requested!==name.value.trim()) return;
          const {draftKey}=await api.savePrivateDraft(key,{...composer(key),text:combined.value,pastes:"",mentions:"",combineFiles:snapshots()},requested);
          if (combining()) combinedSources.set(draftKey,{key,title,tabs:[first.tab,other.tab],versions:inputs.map(sourceVersion)});
        } else {
          await save(key,requested);
          picked.delete(key);
        }
        compare.close();
        destinations.close();
        if (preview.open) preview.close();
        const result="Saved “"+name.value.trim()+"” in Chats. "+(combining() ? "Both original drafts are unchanged." : "The original draft is unchanged.");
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
      finally {
        saving=false;
        if (comparisonId===ticket) {
          keep.disabled=!mode.value;
          mode.disabled=false;
        }
      }
    };
    compare.showModal();
    jump(0);
  }
  compare.onclose=()=>{
    CSS.highlights.delete("draft-current");
    ++comparisonId;
    by("draftCopies").replaceChildren();
    by("draftAttachmentComparison").replaceChildren();
  };
  destinations.onclose=()=>{decisions.replaceChildren();saveClear.onclick=null;};
  function showDecisions(results) {
    const clear=results.filter(item=>!item.conflict), conflicts=results.length-clear.length;
    by("draftConflicts").textContent=conflicts ? conflicts+" conflict"+(conflicts===1 ? "" : "s")+" · Nothing saved yet." :
      "All "+clear.length+" selected drafts are available to save.";
    decisions.replaceChildren();
    const visible=new Set([...list.querySelectorAll(".draft-pick")].map(node=>node.dataset.key));
    const hidden=clear.filter(item=>!visible.has(item.key));
    const included=new Set(clear.filter(item=>visible.has(item.key)).map(item=>item.key));
    const hiddenChecks=[];
    const toggle=text("button","Include hidden ("+hidden.length+")");
    toggle.type="button";toggle.id="includeHiddenDrafts";
    toggle.onclick=()=>{
      const select=hiddenChecks.some(check=>!check.checked);
      for (const check of hiddenChecks) {check.checked=select;check.onchange();}
    };
    function recount() {
      toggle.textContent=(hiddenChecks.every(check=>check.checked) ? "Exclude" : "Include")+" hidden ("+hidden.length+")";
      const remaining=clear.filter(item=>included.has(item.key)).length;
      saveClear.disabled=!remaining;
      saveClear.textContent="Save "+remaining+" available";
      if (!conflicts) by("draftConflicts").textContent=remaining+" selected and ready";
      showPicked();
    }
    let groupShown=false;
    for (const item of results.sort((a,b)=>Number(visible.has(b.key))-Number(visible.has(a.key)))) {
      const row=document.createElement("div");
      const input=[...list.querySelectorAll(".draft-pick")].find(node=>node.dataset.key===item.key);
      const label=item.title+" · "+(item.conflict || "Ready")+(!input ? " · Outside current filter" : "");
      if (!item.conflict) {
        const check=document.createElement("input");
        check.type="checkbox";
        check.checked=included.has(item.key);
        if (!input) {
          hiddenChecks.push(check);
          if (!groupShown) {decisions.append(toggle);groupShown=true;}
          row.dataset.hidden="";
        }
        check.setAttribute("aria-label","Include "+item.title);
        check.onchange=()=>{
          if (check.checked) included.add(item.key);else included.delete(item.key);
          recount();
        };
        row.append(check);
      }
      row.append(text("span",label));
      if (!item.conflict) {
        const preview=document.createElement("details"), source=item.turn || localDraft(item.key);
        const tab=item.main?.sourceTab || item.turn?.tab;
        preview.append(text("summary","Preview · "+(tab ? "Tab "+tab : "This tab")),text("pre",source.text || "Attachments only"),
          text("small",source.files?.map(file=>[file.path || file.name,file.range].filter(Boolean).join(" · ")).join(", ") || "No attachments"));
        row.append(preview);
      }
      if (item.conflict && !item.turn) {
        const inspect=text("button","Compare");
        inspect.onclick=()=>compareDrafts(item);
        row.append(inspect);
      }
      decisions.append(row);
    }
    saveClear.hidden=!clear.length;
    recount();
    saveClear.onclick=()=>{
      destinations.close();
      void saveSelection(clear.filter(item=>included.has(item.key)).map(({key,title})=>[key,title]));
    };
    destinations.showModal();
  }
  savePicked.onclick=()=>saveSelection([...picked],!!hiddenPicks() || [...picked.keys()].some(key=>pickedTurns.has(key)));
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
        try {
          const turn=pickedTurns.get(key);
          if (turn) window.promptEdits.save(turn.key,turn.edit.messageIndex);
          else await save(key);
          picked.delete(key);
          pickedTurns.delete(key);
        }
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
  const groupChats=by("draftGroup");
  groupChats.onchange=()=>render();
  function render() {
    detail.textContent="";
    by("draftGroupLabel").hidden=tabs.value!=="all";
    const grouped=groupChats.checked && tabs.value==="all";
    const rendered=new Map();
    let savedCount=0;
    const needle=query.value.trim().toLowerCase();
    const words=terms(needle), mark=needle && allWords.checked ? pattern(needle) : needle;
    const types=[["","All contents",()=>true],["files","With files",row=>row.files.length],["side","Side questions",row=>row.sideQuestion && !row.edit],["edit","Prompt edits",row=>row.edit],["queue","Queued work",row=>row.queued]];
    for (const [i,[,label,test]] of types.entries()) kind.options[i].textContent=label+" ("+rows.filter(test).length+")";
    const active=Number(!!project.value)+Number(!!folder.value)+Number(allWords.checked)+Number(!!kind.value);
    filters.textContent=active ? "Filters ("+active+")" : "Filters";
    list.replaceChildren();
    const today=new Date().toDateString();
    let previous,privateCount=0;
    for (const result of rows) {
      if (!types[kind.selectedIndex][2](result)) continue;
      let row=!result.remote && needle && result.edit?.alternate &&
        !words.every(term=>result.text.toLowerCase().includes(term)) && words.every(term=>result.edit.alternate.toLowerCase().includes(term))
        ? {...result,alternate:true,text:result.edit.alternate} : result;
      if ((project.value && project.value!==projectKey(row)) || (folder.value && folder.value!==row.folder)) continue;
      const base=row.title || (row.first ? "New conversation" : "Untitled conversation");
      const title=row.edit ? "Prompt edit · Turn "+row.edit.number+(row.alternate ? " · Alternate" : "")+" · "+base :
        (row.sideQuestion ? "Side question · Read-only · " : "")+base;
      const body=row.text.toLowerCase(), fileNeedle=needle.replaceAll("\\","/");
      const inFile=(file,term)=>file.name.toLowerCase().includes(term) || file.path?.toLowerCase().includes(term);
      const matchesFile=file=>terms(fileNeedle).some(term=>inFile(file,term));
      const queued=row.pending || [], blocks=row.blocks || [];
      const queueHits=needle ? queued.map((item,index)=>({item,index})).filter(({item})=>
        words.some(term=>item.text.toLowerCase().includes(term))) : [];
      if (!(row.remote && row.edit) && !words.every(term=>body.includes(term) ||
          queueHits.some(({item})=>item.text.toLowerCase().includes(term)) || title.toLowerCase().includes(term) ||
          row.files.some(file=>inFile(file,term.replaceAll("\\","/"))))) continue;
      const found=needle && pattern(needle).exec(row.text);
      const index=found ? found.index : -1;
      if (row.private) privateCount++;
      else if (privacyFilter.ariaPressed==="true") continue;
      const li=document.createElement("li"), button=document.createElement("button");
      if (!row.private) savedCount++;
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
      const duplicate=row.sessionId && rows.some(other=>other.sessionId && other.sessionId!==row.sessionId && other.title===row.title);
      const privacy=text("small",(row.private ? row.remote ? "Only in tab "+row.tab : "Only in this tab" : "Saved")+
        (duplicate ? " · #"+row.sessionId.slice(0,8) : "")+
        (queued.length ? " · "+queued.length+" queued · "+row.queueState : row.queued ? " · Queued follow-up" : ""));
      privacy.className="draft-storage";
      privacy.append(" · ",stamp);
      li.addEventListener("focusin",()=>{detail.textContent=description+" · "+(stamp.title || stamp.textContent);});
      li.addEventListener("focusout",()=>{detail.textContent="";});
      if (blocks.length) {
        const instruction=row.instruction.trim();
        if (instruction) button.append(text("span",instruction.slice(0,320),mark));
        const count=blocks.reduce((sum,block)=>sum+block.lines,0);
        const description=blocks.length+(blocks.length===1 ? " paste" : " pastes")+" · "+count+(count===1 ? " line" : " lines");
        button.append(text("small",description+" · "+blocks[0].source.split("\n")[0].slice(0,80),mark));
      } else if (row.text) {
        let start=Math.max(0,index-24);
        while (start && start<index && !/\s/.test(row.text[start-1])) start++;
        // Keep private excerpts inside the explicitly opened draft search.
        const tabHit=by("tabSwitcher").open && found;
        const snippet=row.text.slice(start,tabHit ? index+found[0].length+56 : start+320);
        button.append(text("span",(start ? "…" : "")+snippet+(start+snippet.length<row.text.length ? "…" : ""),mark));
      }
      button.prepend(heading);
      button.append(privacy);
      if (row.originalEditor) button.classList.add("named-copy");
      let attachments;
      if (row.files.length) {
        const files=text("small","Files · ");
        files.className="draft-files";
        const matching=needle ? row.files.filter(matchesFile) : [];
        for (const [i,file] of (matching.length ? matching : row.files).entries()) {
          if (i) files.append(", ");
          const hit=needle && matchesFile(file);
          let label=file.name;
          const duplicateName=row.files.some(other=>other!==file && other.name===file.name);
          if ((hit || duplicateName) && file.path) {
            const peers=(hit ? rows.flatMap(row=>row.files) : row.files)
              .map(item=>item.path).filter(path=>path && path!==file.path).map(path=>path.replaceAll("\\","/"));
            const parts=file.path.split(/[\\/]/);
            for (let i=1;i<=parts.length;i++) {
              label=parts.slice(-i).join("/");
              if ((!hit || matchesFile({name:label})) && !peers.some(path=>path===label || path.endsWith("/"+label))) break;
            }
          }
          const part=text("bdi",label+(file.range ? " · "+file.range : ""),hit ? pattern(fileNeedle) : "");
          part.title=file.path || file.name;
          files.append(part);
        }
        if (matching.length) {
          if(row.files.length>1) files.prepend(matching.length+" of "+row.files.length+" matched · ");
          button.append(files);
          if (matching.length<row.files.length) {
            attachments=document.createElement("details");
            attachments.className="draft-attachments";
            attachments.append(text("summary","Show all "+row.files.length+" files"));
            for (const file of row.files) {
              const name=text("bdi",file.path || file.name,mark);
              name.className="draft-files";
              attachments.append(name);
            }
          }
        } else {
          attachments=document.createElement("details");
          attachments.className="draft-attachments";
          const excerpts=row.files.filter(file=>file.range).length;
          const count=row.files.length+(row.files.length===1 ? " attachment" : " attachments");
          const ranges=excerpts ? " · "+excerpts+(excerpts===1 ? " excerpt" : " excerpts") : "";
          // Match the composer's estimated largest file when available.
          // For parked drafts use the first saved filename and its range.
          const active=!row.remote && row.key===currentKey && by("draftFileNames").textContent;
          const file=row.files.find(item=>item.name===active) || row.files[0];
          const summary=document.createElement("summary");
          const suffix=file.name.lastIndexOf(".");
          const split=suffix>0 ? suffix : file.name.length;
          const name=text("bdi",file.name.slice(0,split));
          summary.title=[file.path || file.name,file.range,count+ranges].filter(Boolean).join(" · ");
          summary.setAttribute("aria-label",summary.title);
          const caption=document.createElement("span");
          const total=text("small",row.files.length+(row.files.length===1 ? " file · " : " files · "));
          caption.append(sidebarGlyph("icon-paperclip"),total,name,text("small",file.name.slice(split)+(row.files.length>1 ? " +"+(row.files.length-1) : "")+ranges));
          summary.append(caption);
          attachments.append(summary,files);
        }
      }
      const open=async(event,jump)=>{
        if (opening) return;
        opening=true;
        try {
          const hit=jump ? jump.hit : preview.open ? (row.text ? textMatch : undefined) :
            found ? {start:index,text:found[0]} : undefined;
          // A different tab can open Drafts before this tab gets a close event.
          if (target.remote) await rememberView();
          if (!target.remote && (row.edit || hit || jump)) {
            if (!await resumeLocalMatch(row,target.targetId,hit)) return;
          } else await api.resumeDraft(target.targetId,hit);
          if (preview.open) preview.close();
          if (by("tabSwitcher").open) by("tabSwitcher").close();
          dialog.close();
          if (!target.remote) {
            resumeComposer(jump?.paste ? {...hit,edit:true} : hit);
            if (jump?.entry) {
              const entry=[...by("pendingTurns").querySelectorAll(".queue-summary")].find(node=>node.dataset.queueId===jump.entry.id);
              if (entry && !entry.disabled) {
                if (entry.ariaExpanded!=="true") entry.click();
                by("pendingTurns").querySelector(".queue-summary[aria-expanded=true]")?.scrollIntoView({block:"nearest"});
              } else by("status").textContent="The queued entry changed or is being edited.";
            }
          }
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
        const compareSent=by("compareSentDraft");
        compareSent.hidden=!row.edit || row.remote;
        compareSent.onclick=()=>{
          const versions=[{label:"Sent prompt",text:row.edit.original},{label:"Current edit",text:result.text}];
          if (row.edit.alternate) versions.push({label:"Alternate edit",text:row.edit.alternate});
          compareDrafts({title,key:row.key,versions},versions[0],versions[row.alternate ? 2 : 1]);
        };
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
        by("draftPreviewText").dataset.editable=row.text ? "yes" : "";
        by("draftPreviewText").textContent=row.text || (row.queued ? "Queued follow-up. Resume to review the queue." : "Attachments only");
        by("draftPreviewFiles").replaceChildren(...row.files.map(file=>{
          const item=text("li",[file.path || file.name,file.range].filter(Boolean).join(" · "));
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
        if (!preview.open) find.value=query.value.trim();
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
      } else {
        const resumeLabel=text("bdi",row.remote ? "Switch" : "Resume");
        resumeLabel.className="draft-resume";
        button.append(resumeLabel);
      }
      actions.append(inspect);
      if (row.edit?.alternate && !row.remote) {
        const versions=document.createElement("select");
        versions.setAttribute("aria-label","Two versions · Turn "+row.edit.number);
        versions.className="edit-versions";
        versions.add(new Option("1 of 2 · Current","current"));
        versions.add(new Option("2 of 2 · Alternate","alternate"));
        versions.value=row.alternate ? "alternate" : "current";
        versions.onchange=()=>{
          const alternate=versions.value==="alternate";
          row=alternate ? {...result,alternate,text:result.edit.alternate} : result;
          button.querySelector("span").textContent=row.text.slice(0,320);
          button.title=row.text.slice(0,320);
        };
        actions.append(versions);
      }
      if (row.originalEditor) {
        const original=row.originalEditor;
        const back=text("button","Original editor · "+(original.tab ? "Tab "+original.tab+" · " : "This tab · ")+original.title);
        back.type="button";
        back.className="original-editor";
        back.onclick=async()=>{
          try {
            await api.resumeDraft(original.targetId);
            dialog.close();
            if (!original.remote) showComposer();
          } catch (error) {status.textContent=error.message;}
        };
        actions.append(back);
      }
      if (!row.edit && row.sessionId && tabs.value==="all") {
        for (const peer of rows) {
          if (peer.edit || peer.key!==row.key || peer.tab===row.tab || peer.revision && peer.revision===row.revision) continue;
          const pending=keptComparisons.get(JSON.stringify([row.key,row.tab,peer.tab]));
          const view=text("button",pending ? "Resume comparison · "+pending.name+" · Files "+pending.count : "Compare · Tab "+peer.tab);
          view.className="draft-save";
          view.dataset.peer=peer.tab;
          view.title="Another copy of this chat in tab "+peer.tab;
          view.onclick=()=>compareDrafts({key:row.key,title,main:peer},row,peer);
          actions.append(view);
        }
      }
      if (row.private && !row.remote && row.edit) {
        const key=turnKey(row),check=document.createElement("input"),label=text("label","Select");
        check.type="checkbox";
        check.className="draft-pick";
        check.dataset.key=key;
        check.checked=picked.has(key);
        check.setAttribute("aria-label","Select to save "+title);
        check.onchange=()=>{
          if (check.checked) {pickedTurns.set(key,row);picked.set(key,title);}
          else {pickedTurns.delete(key);picked.delete(key);}
          showPicked();
        };
        label.prepend(check);
        label.className="draft-pick-label";
        actions.prepend(label);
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
          check.dataset.key=row.key;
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
      const origin=!row.edit && combinedSources.get(row.key);
      if (origin) {
        const [left,right]=origin.tabs.map(tab=>rows.find(item=>!item.edit && item.key===origin.key && item.tab===tab));
        const label="Combined from "+origin.title+" · Tabs "+origin.tabs.join(" and ");
        const revised=[left,right].flatMap((copy,i)=>copy && sourceVersion(copy)!==origin.versions[i] ? [copy.tab] : []);
        const compareLabel=revised.length ? " · "+revised.map(tab=>"Tab "+tab+" revised").join(", ")+" · Compare current versions" : " · Compare originals";
        const sources=text(left && right ? "button" : "small",label+(left && right ? compareLabel : ""));
        sources.className="draft-pending";
        if (left && right) {
          sources.type="button";
          sources.onclick=()=>compareDrafts({key:origin.key,title:origin.title,main:right,revised},left,right);
        }
        li.append(sources);
      }
      if (row.originalEditor) li.append(actions.querySelector(".original-editor"));
      if (attachments) li.append(attachments);
      if (queueHits.length) {
        const group=document.createElement("details");
        group.className="draft-attachments";
        group.open=true;
        group.append(text("summary",queueHits.length+" of "+queued.length+" queued entries matched"));
        for (const {item,index} of queueHits) {
          const jump=text("button","Open entry "+(index+1)+" · "+item.text.slice(0,90),mark);
          jump.type="button";
          jump.className="draft-pending";
          jump.onclick=()=>open(null,{entry:item});
          group.append(jump);
        }
        li.append(group);
      }
      if (needle) for (const block of blocks) {
        const hits=[...block.source.matchAll(pattern(needle))];
        if (!hits.length) continue;
        const group=document.createElement("div");
        group.className="draft-paste-results";
        const matches=hits.length+(hits.length===1 ? " match" : " matches");
        group.append(text("small","Paste "+block.id+" · "+matches));
        for (const [label,match] of [["Open first",hits[0]],["Open last",hits.at(-1)]]) {
          const hit={start:block.start+match.index,text:match[0]};
          const jump=text("button",label);
          jump.type="button";
          jump.onclick=()=>open(null,{hit,paste:true});
          group.append(jump);
          if (hits.length===1) break;
        }
        li.append(group);
      }
      if (row.pendingMentions && !row.edit) {
        const pending=text("button",row.pendingMentions+" · Review in chat");
        pending.className="draft-pending";
        pending.onclick=open;
        li.append(pending);
      }
      if (grouped && !row.edit) {
        if (!rendered.has(row.key)) rendered.set(row.key,[]);
        rendered.get(row.key).push({li,row});
      }
      list.append(li);
    }
    for (const copies of rendered.values()) {
      const seen=new Set(), {li:first,row:owner}=copies[0];
      const related=rows.filter(row=>!row.edit && row.key===owner.key && !copies.some(copy=>copy.row===row));
      const total=copies.length+related.length, heading=text("strong",(owner.title || "New conversation")+" · "+total+(total===1 ? " copy" : " copies"));
      heading.className="draft-group-heading";
      heading.append(text("small",location(owner)));
      delete first.dataset.location;
      first.prepend(heading);
      if (related.length) {
        const siblings=document.createElement("details");
        siblings.className="draft-siblings";
        siblings.append(text("summary",copies.length+" of "+total+" copies matched · Related drafts"));
        for (const peer of related) siblings.append(text("small","Tab "+peer.tab+" · "+peer.files.map(file=>file.path || file.name).join(", ")),text("pre",peer.text));
        heading.after(siblings);
      }
      let after=first;
      for (const {li,row} of copies) {
        if (li!==first) {
          delete li.dataset.location;
          after.after(li);
          li.classList.add("draft-group-member");
        }
        for (const link of li.querySelectorAll("[data-peer]")) if (seen.has(link.dataset.peer)) link.remove();
        seen.add(String(row.tab));
        after=li;
      }
    }
    // A project is shared by adjacent results and may include a copy count.
    // Place it next to the first chat title after grouping is complete.
    for (const result of list.querySelectorAll("li[data-location]")) {
      const project=text("small",result.dataset.location);
      project.className="draft-project";
      project.setAttribute("aria-hidden","true"); // Already in draftsDetail.
      result.querySelector("strong").append(project);
    }
    showPicked();
    privacyFilter.textContent=(privacyFilter.ariaPressed==="true" ? "Show all · " : "Only in one tab · ")+privateCount;
    privacyFilter.hidden=privacyFilter.ariaPressed!=="true" && !privateCount;
    const privateTotal=rows.filter(row=>row.private && !row.remote).length;
    remaining.hidden=tabs.value==="all" || privateTotal<=privateCount;
    remaining.textContent="Show remaining "+privateTotal+" drafts only in this tab";
    const count=list.childElementCount;
    searchTabs.hidden=!!count || tabs.value==="all";
    by("draftsHeading").textContent=count ? "Drafts ("+count+")" : "Drafts";
    status.textContent=count ? (grouped ? "Grouped by chat" : count===1 ? "" : "Most recent first")+(privateCount && savedCount ? " · "+list.querySelectorAll(".draft-pick").length+" eligible · "+savedCount+" saved" : "")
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
    by("draftsScope").textContent=all ? "Save copies a draft from its tab to the main tab. Opening a draft sends nothing."
      : api.secondary ? "Save copies a draft to the main tab. Opening a draft sends nothing."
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
        return {...row,...draftParts(row.key,local.text || row.text),pendingMentions:local.pendingMentions,copyName:local.copyName,copyKey:local.copyKey,revision:local.revision || (!local.text && !local.files && row.revision),
          sideQuestion:local.sideQuestion || row.sideQuestion,private:row.private && !local.saved,queued:local.queued || row.queued,
          text:local.text || row.text,files:local.files || row.files,edited:Math.max(local.edited,row.edited)};
      }).filter(row=>row.edit || row.text.trim() || row.files.length || row.queued);
      for (const edit of edits) {
        const owner=drafts.find(row=>!row.remote && row.key===edit.key);
        if (owner) rows.push({...owner,text:edit.text,edit,edited:edit.edited || owner.edited,private:!edit.saved,files:[],queued:false,revision:undefined});
      }
      for (const key of picked.keys()) {
        if (rows.some(row=>row.private && !row.remote && (row.edit ? turnKey(row) : row.key)===key)) continue;
        picked.delete(key);
        pickedTurns.delete(key);
      }
      // A separate copy has a new chat ID. Keep the original editor accessible
      // without presenting its source key as the named destination.
      rows=rows.filter(row=>{
        if (!row.copyKey || row.edit) return true;
        const destination=rows.find(item=>item.key===row.copyKey && !item.edit &&
          (!item.revision || item.revision===row.revision));
        if (!destination) return true;
        destination.originalEditor=row;
        return false;
      });
      rows.sort((a,b)=>b.edited-a.edited);
      if (all) {
        // Only group durable handoffs by their save ID. Equal names, text or
        // attachment labels alone cannot distinguish independent private edits.
        const seen=new Map();
        rows=rows.filter(row=>{
          if (!row.revision || row.private) return true;
          const savedId=JSON.stringify([row.key,row.revision]);
          const original=seen.get(savedId);
          if (!original) {seen.set(savedId,row);return true;}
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
  let countTimer;
  const findTab=by("findTabDrafts");
  findTab.addEventListener("count-drafts",({detail:term})=>{
    clearTimeout(countTimer);
    const label=findTab.title;
    countTimer=setTimeout(async()=>{
      if (!findTab.offsetWidth || dialog.open) return;
      const needle=term.toLowerCase(), edits=window.promptEdits.list();
      try {
        const drafts=await api.listDrafts([...new Set([...localKeys(),...edits.map(item=>item.key)])],true,{needle,words:false});
        if (!findTab.offsetWidth || dialog.open || findTab.title!==label) return;
        const seen=new Set();
        let count=0,fileHits=0;
        for (const row of drafts) {
          if (row.remote && row.edit) {count++;continue;}
          const local=row.remote ? row : localDraft(row.key);
          const body=local.text || row.text, files=local.files || row.files;
          if (!row.remote) count+=edits.filter(edit=>edit.key===row.key && [edit.text,edit.alternate,row.title,"prompt edit · turn "+edit.number].some(t=>t?.toLowerCase().includes(needle))).length;
          if (!body.trim() && !files.length && !row.queued && !local.queued) continue;
          if (![body,row.title,...files.flatMap(f=>[f.name,f.path])].some(t=>t?.toLowerCase().includes(needle))) continue;
          const revision=local.revision || row.revision;
          if (revision && seen.has(revision)) continue;
          if (revision) seen.add(revision);
          if (files.some(file=>[file.name,file.path].some(name=>name?.toLowerCase().includes(needle)))) fileHits++;
          count++;
        }
        if (!count) {
          findTab.hidden=true;
          by("tabEmpty").firstElementChild.textContent="No matches in tab titles or drafts.";
          return;
        }
        findTab.title=(fileHits ? label.replace("draft text","drafts")+" · "+fileHits+(fileHits===1 ? " filename match" : " filename matches") : label);
        findTab.textContent="Drafts ("+count+")";
      } catch { /* Leave the explicit search available if another tab closed. */ }
    },220);
  });
  findTab.onclick=()=>{
    kind.value="";allWords.checked=false;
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
  kind.onchange=folder.onchange=render;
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
    pickedTurns.clear();
    showPicked();
    rows=[];
    list.replaceChildren();
    query.value="";
  };
}
