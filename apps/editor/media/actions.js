// Bound the alignment table for long notes and imported instructions.
function changedWords(before,after) {
  const tokens=text=>text.match(/[\p{L}\p{M}\p{N}_]+|\s+|./gu) || [];
  const left=tokens(before), right=tokens(after);
  let i=0,j=0,m=left.length,n=right.length;
  while (i<m && j<n && left[i]===right[j]) {i++;j++;}
  while (m>i && n>j && left[m-1]===right[n-1]) {m--;n--;}
  const result=[{same:left.slice(0,i).join("")}];
  if ((m-i+1)*(n-j+1)<=500000) {
    const lengths=[];
    for (let x=m;x>=i;x--) {
      lengths[x]=new Uint32Array(n-j+1);
      const row=lengths[x], next=lengths[x+1];
      if (x<m) for(let y=n-1;y>=j;y--) row[y-j]=left[x]===right[y] ? next[y-j+1]+1 : Math.max(next[y-j],row[y-j+1]);
    }
    const offset=j;
    while (i<m && j<n) {
      const start=i, other=j;
      while (i<m && j<n && left[i]!==right[j]) {
        if (lengths[i+1][j-offset]>=lengths[i][j+1-offset]) i++;
        else j++;
      }
      if (i===m || j===n) { i=start;j=other;break; }
      if (i>start || j>other) result.push({old:left.slice(start,i).join(""),value:right.slice(other,j).join("")});
      const match=i;
      while (i<m && j<n && left[i]===right[j]) {i++;j++;}
      result.push({same:left.slice(match,i).join("")});
    }
  }
  if (i<m || j<n) result.push({old:left.slice(i,m).join(""),value:right.slice(j,n).join("")});
  if (m<left.length) result.push({same:left.slice(m).join("")});
  return result;
}

// Desktop menu buttons keep their icon when the label changes. Editor buttons use plain text.
function actionLabel(button) {
  const label=button.lastElementChild;
  return label?.matches(".action-label") ? label : button;
}

function planControls(by,post,readDraft,saveDraft) {
  const dialog=by("planDialog"), leave=by("planLeave"), status=by("planStatus");
  const edit=by("planEdit"), saved=by("planText"), save=by("savePlan");
  const documentView=window.createDesktopPlanReader?.(saved);
  // Keep the draft usable in this window if persistent storage is full or unavailable.
  const volatileDrafts=new Map();
  let key, conversationKey, pending, sequence=0;
  const dirty=()=>!edit.hidden && edit.value!==saved.textContent.replace(/\r\n?/g,"\n");
  function store(draft) {
    try {
      saveDraft(key,draft?JSON.stringify(draft):"");
      volatileDrafts.delete(key);
    } catch {
      volatileDrafts.set(key,draft);
    }
  }
  function restore() {
    if (volatileDrafts.has(key)) return volatileDrafts.get(key);
    try {
      const draft=JSON.parse(readDraft(key) || "null");
      if (typeof draft?.text==="string" && typeof draft.previousText==="string") return draft;
    } catch { /* An unreadable recovery copy must not block opening the saved plan. */ }
  }
  function buttons() {
    save.disabled=by("planSaveClose").disabled=!!pending || !dirty() || !edit.value.trim();
    edit.readOnly=by("reloadPlan").disabled=by("closePlan").disabled=!!pending;
  }
  function setEditing(editing,compare=false) {
    save.hidden=edit.hidden=!editing;
    by("editPlan").hidden=editing;
    saved.hidden=editing ? !compare : !!documentView;
    if (documentView) documentView(!editing);
    by("planSavedLabel").hidden=!compare;
    by("reloadPlan").hidden=true;
    buttons();
  }
  function request(action,closeAfter=false) {
    if (pending) return;
    pending={ticket:"plan-"+(++sequence),action,closeAfter};
    buttons();
    status.textContent=action==="savePlan"?"Saving plan…":"Loading plan…";
    post(action,{ticket:pending.ticket,conversationKey,
      ...(action==="savePlan" && {text:edit.value,previousText:saved.textContent})});
  }
  function close() {
    if (pending) return;
    if (dirty()) leave.showModal();
    else dialog.close();
  }
  by("showPlan").onclick=by("reloadPlan").onclick=()=>request("readPlan");
  by("editPlan").onclick=()=>{
    edit.value=saved.textContent;
    setEditing(true);
    status.textContent="";
    edit.focus();
  };
  edit.oninput=()=>{
    store(dirty()?{text:edit.value,previousText:saved.textContent}:null);
    buttons();
    status.textContent=!dirty()?"":volatileDrafts.has(key)?"Unsaved changes. Save before reloading or closing the window.":"Unsaved changes.";
  };
  save.onclick=()=>request("savePlan");
  by("closePlan").onclick=close;
  dialog.oncancel=event=>{event.preventDefault();close();};
  by("planKeep").onclick=()=>leave.close();
  leave.onclose=()=>{if (dialog.open && !edit.hidden) edit.focus();};
  by("planDiscard").onclick=()=>{store(null);leave.close();dialog.close();};
  by("planSaveClose").onclick=()=>{leave.close();request("savePlan",true);};
  return message=>{
    if (message.type==="deletedChatDraft") volatileDrafts.delete(message.draftKey+".plan");
    if (message.type==="clear" || (message.type==="location" && key!==message.draftKey+".plan")) {
      leave.close();
      dialog.close();
      pending=undefined;
      conversationKey=undefined;
      key=message.type==="location"?message.draftKey+".plan":undefined;
    }
    if (message.type==="location" || message.type==="ready" || message.type==="running")
      conversationKey=message.conversationKey;
    if (message.type!=="plan" && !(message.type==="error" && String(message.ticket).startsWith("plan-"))) return false;
    if (!pending || message.ticket!==pending.ticket) return true;
    const {action,closeAfter}=pending;
    pending=undefined;
    buttons();
    if (message.type==="error") {
      (dialog.open?status:by("status")).textContent=message.message;
      if (action==="savePlan") by("reloadPlan").hidden=false;
      return true;
    }
    saved.textContent=message.text;
    if (action==="savePlan") store(null);
    const draft=restore();
    if (draft && draft.text!==message.text.replace(/\r\n?/g,"\n")) {
      const changed=draft.previousText!==message.text;
      edit.value=draft.text;
      setEditing(true,changed);
      status.textContent=changed?"The saved plan changed. Compare the saved text above with your draft before saving.":"Unsaved draft restored.";
    } else {
      if (draft) store(null);
      setEditing(false);
      status.textContent=action==="savePlan"?"Plan saved.":"";
    }
    if (closeAfter) dialog.close();
    else {
      if (!dialog.open) dialog.showModal();
      (edit.hidden?by("editPlan"):edit).focus();
    }
    return true;
  };
}

function projectLessonControls(by,post,owner) {
  const dialog=by("lessonDialog"), list=by("lessonList"), form=by("lessonForm");
  const target=by("lessonTarget"), symptom=by("lessonSymptom"), remedy=by("lessonRemedy");
  const status=by("lessonStatus");
  let entries=[], editing, pending, sequence=0;
  const selected=()=>entries.find(lesson=>lesson.id===list.value);
  function render() {
    const lesson=selected();
    const active=editing!==undefined;
    form.hidden=!active;
    list.disabled=active || !entries.length;
    by("lessonNew").disabled=active;
    by("lessonEdit").disabled=by("lessonForget").disabled=active || !lesson;
    by("lessonInfo").textContent=lesson ? [lesson.symptom,lesson.remedy && "Remedy: "+lesson.remedy,
      [lesson.status,lesson.platform,lesson.version].filter(Boolean).join(" · ")].filter(Boolean).join("\n") : "No recorded lessons.";
    by("lessonEvidence").textContent=(lesson?.evidence || []).map(event=>[
      [event.kind,event.at,event.target].filter(Boolean).join(" · "),event.symptom,event.remedy,
      (event.paths || []).join(", "),[event.sessionId && "Conversation "+event.sessionId,
        event.turnId!==undefined && (/^\d+$/.test(event.turnId) ? "Starting message "+(Number(event.turnId)+1) : "Turn ID "+event.turnId)].filter(Boolean).join(" · "),
    ].filter(Boolean).join("\n")).join("\n\n");
  }
  function request(action,fields={}) {
    if (pending) return;
    pending="lesson-"+(++sequence);
    by("lessonFields").disabled=true;
    post(action,{...fields,ticket:pending,conversationKey:owner()});
  }
  function edit(lesson) {
    editing=lesson || {};
    target.value=lesson?.target ?? "";
    target.readOnly=!!lesson;
    symptom.value=lesson?.symptom ?? "";
    remedy.value=lesson?.remedy ?? "";
    render();
    (lesson?remedy:target).focus();
  }
  by("memoryLessons").onclick=()=>{
    entries=[]; editing=undefined; list.replaceChildren(); render();
    status.textContent="Loading lessons…";
    dialog.showModal();
    request("lessonList");
  };
  list.onchange=render;
  by("lessonNew").onclick=()=>edit();
  by("lessonEdit").onclick=()=>edit(selected());
  by("lessonCancel").onclick=()=>{editing=undefined;render();};
  by("lessonForget").onclick=()=>{
    const lesson=selected();
    if (lesson) request("lessonForget",{id:lesson.id,previousUpdatedAt:lesson.updatedAt});
  };
  form.onsubmit=event=>{
    event.preventDefault();
    request("lessonCorrect",{id:editing.id,previousUpdatedAt:editing.updatedAt,target:target.value,
      symptom:symptom.value,remedy:remedy.value});
  };
  by("lessonClose").onclick=()=>dialog.close();
  dialog.onclose=()=>{pending=undefined;editing=undefined;entries=[];};
  return message=>{
    if (message.type==="clear") dialog.close();
    if (!pending || message.ticket!==pending || !["projectLessons","error"].includes(message.type)) return false;
    pending=undefined;
    by("lessonFields").disabled=false;
    status.textContent=message.type==="error"?message.message:"";
    if (message.type==="error") return true;
    entries=message.entries;
    editing=undefined;
    list.replaceChildren(...entries.map(lesson=>new Option(lesson.target+" · "+lesson.symptom,lesson.id)));
    if (entries.some(lesson=>lesson.id===message.selected)) list.value=message.selected;
    render();
    return true;
  };
}

// Drafts live for one open Memory dialog. Each existing note keeps the text it
// was based on so the engine can reject a concurrent edit by another window.
function memoryControls(by,post) {
  const browser=window.createDesktopMemoryBrowser?.(by,noteDescription);
  const dialog=by("memoryDialog"), leave=by("memoryLeave");
  const list=by("memoryList"), text=by("memoryText"), scope=by("memoryScope");
  const status=by("memoryStatus"), applyMode=by("memoryApplyMode");
  const scopeNames={user:"User",workspace:"Project · current folder",project:"Project · all folders"};
  const originFilter=browser && by("memoryOriginFilter");
  let projectName,folderName;
  const destination=name=>name==="project" ? "Project · "+(projectName || "all folders") :
    name==="workspace" ? "Folder · "+(folderName || "current folder") : "User · all projects";
  function showDestination() {
    if (browser) by("memoryDestination").textContent=destination(scope.value);
  }
  let conversationKey,settings;
  let location,viewId;
  const notices=by("memoryNotices");
  const receiptNotes=new Map();
  function button(label,action) {
    const control=document.createElement("button");
    control.type="button"; control.textContent=label; control.onclick=action;
    return control;
  }
  function renderNotices() {
    notices.replaceChildren();
    for (const note of receiptNotes.values()) {
      const row=document.createElement("div");
      const label=note.scope==="user" ? "Saved to global memory" : "Saved to project memory";
      row.append(label+" · "+note.text+" ",button("View",()=>openMemory(note.id)));
      row.append(button("Undo",()=>request("memoryRemove",note.id,
        {scope:note.scope,id:note.id,previousText:note.text,previousApplyMode:note.applyMode})));
      notices.append(row);
    }
    notices.hidden=!receiptNotes.size;
  }
  notices.hidden=true;
  const lessons=projectLessonControls(by,post,()=>conversationKey);
  const drafts=new Map();
  let saveQueue=[],recoveryKey,discarded;
  const excluded=new Set();
  function showDiscardUndo() {
    const undo=by("memoryUndoDiscard");
    undo.hidden=discarded?.key!==recoveryKey || !discarded;
    if (undo.hidden) return;
    undo.textContent="Undo discard ("+discarded.rows.length+")";
    undo.onclick=()=>{
      const rows=discarded.rows.filter(([id])=>!drafts.has(id));
      for (const [id,draft] of rows) drafts.set(id,draft);
      const skipped=rows.length!==discarded.rows.length;
      discarded=undefined;
      showDiscardUndo();
      rememberDrafts();
      if (rows.length) {
        filterNotes(rows[0][0],true);
        browser.choose(rows[0][0]);
      }
      status.textContent=skipped ? "Kept newer edits. Restored "+rows.length+" edits." : "Discard undone.";
    };
  }
  function rememberDrafts() {
    if (!browser || !recoveryKey) return;
    try {
      if (drafts.size) sessionStorage.setItem(recoveryKey,JSON.stringify([...drafts]));
      else sessionStorage.removeItem(recoveryKey);
    } catch { status.textContent="Keep this tab open. Note recovery is unavailable."; }
    showPending();
  }
  function showPending() {
    if (!browser) return;
    for (const id of excluded) if (!drafts.has(id)) excluded.delete(id);
    const pendingButton=by("memoryPending");
    const count=[...drafts.keys()].filter(id=>![...list.options].some(option=>option.value===id)).length;
    pendingButton.hidden=!drafts.size;
    pendingButton.textContent=drafts.size+" unsaved"+(count ? " · "+count+" hidden" : "")+" · Review";
    pendingButton.onclick=close;
  }
  function restoreDrafts(message) {
    recoveryKey="codefactory.noteEdits."+JSON.stringify([message.location, message.project,message.folder]);
    showDiscardUndo();
    try {
      const restored=JSON.parse(sessionStorage.getItem(recoveryKey) || "[]");
      for (const [id,draft] of restored) {
        if (typeof id!=="string" || typeof draft?.text!=="string") continue;
        drafts.set(id,draft);
      }
    } catch { status.textContent="Could not read the previous note edits."; }
  }
  function noteDifference(before,after) {
    const fragment=document.createDocumentFragment();
    for (const part of changedWords(before,after)) {
      if (part.same!=null) {
        const s=part.same;
        fragment.append(s.length>64 ? s.slice(0,24)+" … "+s.slice(-24) : s);
      } else {
        for (const [tag,value] of [["del",part.old],["ins",part.value]]) {
          if (!value) continue;
          const span=document.createElement(tag);
          span.textContent=value.length>100 ? value.slice(0,100)+"…" : value;
          fragment.append(span," ");
        }
      }
    }
    return fragment;
  }
  let entries=new Map(), sequence=0, pending, saveAndClose=false, preferredNote="";
  const query=by("memoryQuery"), filter=by("memoryFilter"), matches=by("memoryMatches");
  const noteFor=id=>entries.get(id);
  function memoryTerms() {
    const value=query.value.trim();
    if (!browser) return value ? [value] : [];
    return Array.from(new Set(Array.from(value.matchAll(/"([^"]+)"|([^\s"]+)/g),hit=>hit[1] || hit[2])));
  }
  function noteDescription(id) {
    const note=noteFor(id);
    const body=drafts.get(id)?.text ?? note?.text ?? "";
    const terms=memoryTerms(), lower=body.toLowerCase();
    const term=terms.find(word=>lower.includes(word.toLowerCase())) || "";
    const match=term ? lower.indexOf(term.toLowerCase()) : -1;
    let start=Math.max(0,match-24);
    if (start && !/\s/.test(body[start-1])) {
      const gap=body.slice(start,match).search(/\s+/);
      if (gap>=0) start+=gap+1;
    }
    let snippet=(start?"…":"")+body.slice(start,Math.max(start+80,match+term.length));
    for (const word of terms) {
      if (snippet.toLowerCase().includes(word.toLowerCase())) continue;
      const at=lower.indexOf(word.toLowerCase());
      if (at>=0) snippet+=" … "+body.slice(at,at+word.length+10);
    }
    const noteScope=note?.scope ?? drafts.get(id)?.scope;
    const lines=body.trimStart().split(/\r?\n/);
    return {scope:scopeNames[noteScope] ?? noteScope,applyMode:drafts.get(id)?.applyMode ?? note?.applyMode,
      snippet,preview:term ? snippet : lines[0].slice(0,160),dirty:drafts.has(id),origin:note?.origin,
      terms,body,outside:terms.some(term=>!lower.includes(term.toLowerCase())),
      excerpt:term ? "" : lines.slice(1).find(line=>line.trim())?.trim().slice(0,120)};
  }
  function optionLabel(id) {
    const {scope,snippet,dirty}=noteDescription(id);
    const label=noteFor(id) ? scope+" · "+snippet : id ? "Removed note" : "New note";
    return label+(dirty?" · Unsaved":"");
  }
  function filterNotes(preferred=preferredNote,pin=false) {
    const term=query.value.trim(), words=memoryTerms().map(word=>word.toLowerCase());
    const ids=[...new Set([...entries.keys(),...drafts.keys()])].filter(id=>{
      if (!id) return false;
      const note=drafts.get(id) ?? noteFor(id);
      if (originFilter?.value && originFilter.value!==(noteFor(id)?.origin ? "learned" : "manual")) return false;
      return (!filter.value || note.scope===filter.value) && words.every(word=>note.text.toLowerCase().includes(word));
    });
    const active=!!(term || filter.value || originFilter?.value);
    list.replaceChildren(new Option(optionLabel(""),""),...ids.map(id=>new Option(optionLabel(id),id)));
    if (browser && document.activeElement===by("memoryInlineSearch") && !ids.length) pin=true;
    if (pin && browser && preferred && !ids.includes(preferred) && (entries.has(preferred) || drafts.has(preferred)))
      list.add(new Option(optionLabel(preferred),preferred));
    const firstResult=active || preferred===null ? ids[0] : "";
    list.value=ids.includes(preferred) || pin && preferred ? preferred : firstResult || "";
    matches.hidden=!active && (!browser || !!ids.length);
    matches.textContent=ids.length ? ids.length+" matching "+(ids.length===1?"note":"notes") : "No matching notes.";
    if (!active && !ids.length && browser) matches.textContent="No saved notes.";
    browser?.render();
    showSelected();
    showPending();
  }
  function showSelected() {
    const id=list.value;
    const value=drafts.get(id) || noteFor(id);
    text.value=value?.text ?? "";
    scope.value=value?.scope || filter.value || "user";
    showDestination();
    applyMode.value=value?.applyMode ?? "relevant";
    const origin=noteFor(id)?.origin, source=by("memoryOrigin");
    source.hidden=!origin;
    if (origin) {
      const crossFolder=browser && origin.location!==location;
      source.textContent=crossFolder ? "Open source in "+origin.folder+" · separate tab" : origin.kind+" · "+origin.folder+" · Source turn";
      updateSource(origin);
      source.onclick=()=>{
        if (crossFolder) {
          request("memorySource",id,{id,scope:noteFor(id).scope,location:origin.location});
          return;
        }
        dialog.close();
        by("chat").dispatchEvent(new CustomEvent("open-chat-citation",{detail:{sessionId:origin.sessionId,focusIndex:origin.index}}));
      };
    }
    scope.disabled=!!id;
    by("memorySave").disabled=!drafts.has(id) || !text.value.trim();
    by("memoryRemove").disabled=!id || drafts.has(id);
    status.textContent=drafts.has(id)?"Unsaved changes.":"";
    browser?.select();
    browser?.draft();
  }
  function updateSource(origin) {
    const source=by("memoryOrigin"), remote=origin.location!==location;
    source.disabled=remote ? !browser : drafts.size>0;
    source.title=remote ? (browser ? "Open the original conversation without leaving this note." :
      "Open Memory in the originating project folder to visit this turn") :
      drafts.size ? "Save or discard your unsaved edits before opening this turn." : "Open the conversation at this note’s source";
  }
  function updateDraft() {
    const id=list.value;
    preferredNote=id;
    const previousText=drafts.get(id)?.previousText ?? noteFor(id)?.text ?? "";
    const previousApplyMode=drafts.get(id)?.previousApplyMode ?? noteFor(id)?.applyMode ?? "relevant";
    const changedMode=id && applyMode.value!==previousApplyMode;
    if (text.value!==previousText || changedMode)
      drafts.set(id,{text:text.value,scope:scope.value,applyMode:applyMode.value,previousText,previousApplyMode});
    else drafts.delete(id);
    rememberDrafts();
    showDestination();
    if (noteFor(id)?.origin) updateSource(noteFor(id).origin);
    list.selectedOptions[0].text=optionLabel(id);
    by("memorySave").disabled=!drafts.has(id) || !text.value.trim();
    by("memoryRemove").disabled=!id || drafts.has(id);
    status.textContent=drafts.has(id)?"Unsaved changes.":"";
    browser?.draft();
  }
  function request(action,id,fields={}) {
    if (pending) return;
    pending={action,id,ticket:"memory-"+(++sequence),newScope:by("memory").dataset?.newScope};
    by("memoryFields").disabled=true;
    by("closeMemory").disabled=action!=="memory";
    post(action,{...fields,ticket:pending.ticket,conversationKey});
  }
  function save(id) {
    const draft=drafts.get(id);
    // Save-all may include a note hidden by the current search.
    if (![...list.options].some(option=>option.value===id)) {
      if (!browser) query.value=filter.value="";
      filterNotes(id,!!browser);
    }
    list.value=id;
    showSelected();
    request("memorySave",id,{id:id||undefined,...draft});
  }
  const invalidNote=({text})=>!text.trim() || text.length>8000 || text.includes("\0");
  const savedBatch=[];
  function close() {
    if (pending && pending.action!=="memory") return;
    if (!drafts.size) {
      pending=undefined;
      dialog.close();
      return;
    }
    const n=drafts.size;
    by("memoryLeaveSummary").textContent=n+(n===1?" note has":" notes have")+" unsaved changes.";
    if (browser) {
      const review=by("memoryDraftReview");
      review.replaceChildren();
      const updateCount=()=>{
        const chosen=[...review.querySelectorAll("input:checked")];
        const count=chosen.length,valid=chosen.filter(x=>!invalidNote(drafts.get(x.value))).length;
        by("memorySaveAll").disabled=!valid;
        by("memorySaveAll").textContent=valid<count ? "Save valid ("+valid+")" : count===drafts.size ? "Save" : "Save selected ("+count+")";
        by("memoryDiscard").disabled=!count;
        by("memoryDiscard").textContent=count===drafts.size ? "Discard all ("+count+")" : "Discard selected ("+count+")";
        by("memoryDiscardAll").hidden=count===drafts.size;
        by("memoryDiscardAll").textContent="Discard all ("+drafts.size+")";
      };
      for (const [id,draft] of drafts) {
        const hidden=![...list.options].some(option=>option.value===id);
        const row=document.createElement("button");
        row.type="button";
        const mode=value=>value==="always" ? "Always" : "When relevant";
        const change=draft.previousApplyMode!==draft.applyMode ? mode(draft.previousApplyMode)+" → "+mode(draft.applyMode) : "";
        const invalid=invalidNote(draft);
        const label=draft.previousText.trim().slice(0,55) || "New note";
        row.textContent=[invalid && "Fix note · Enter 1–8,000 characters",destination(draft.scope),hidden && "Outside filter",
          change,draft.previousText===draft.text && label].filter(Boolean).join(" · ");
        if (draft.previousText!==draft.text) row.append(" · ",noteDifference(draft.previousText,draft.text));
        if (invalid) row.setAttribute("aria-invalid","true");
        row.onclick=()=>{
          leave.close();
          filterNotes(id,true);
          browser.choose(id);
        };
        const pair=document.createElement("div"),pick=document.createElement("input");
        pair.className="memory-choice";
        pick.type="checkbox";pick.checked=!excluded.has(id);pick.value=id;
        pick.setAttribute("aria-label","Save "+label);
        pick.onchange=()=>{if (pick.checked) excluded.delete(id); else excluded.add(id);updateCount();};
        pair.append(pick,row);review.append(pair);
        if (invalid && draft.previousText) review.append(button("Restore text",()=>{
          row.click();
          text.value=draft.previousText;
          updateDraft();
        }));
        const changes=[...row.querySelectorAll("ins,del:not(:has(+ ins))")];
        if (changes.length>1) {
          let current=-1;
          const nav=document.createElement("div");
          const counter=document.createElement("span");
          const move=step=>{
            current=current<0 && step<0 ? changes.length-1 : (current+step+changes.length)%changes.length;
            for (const [n,el] of changes.entries()) el.classList.toggle("current-change",current===n);
            changes[current].scrollIntoView({block:"nearest"});
            counter.textContent=" "+(current+1)+" of "+changes.length;
          };
          counter.textContent=" "+changes.length+" changes";
          nav.append(button("Previous change",()=>move(-1)),button("Next change",()=>move(1)),counter);
          review.append(nav);
        }
        if (draft.previousText!==draft.text) {
          const detail=document.createElement("details"),caption=document.createElement("summary");
          caption.textContent="Full change";
          detail.append(caption,"Before\n"+draft.previousText+"\nAfter\n"+draft.text);
          review.append(detail);
        }
      }
      updateCount();
    }
    leave.showModal();
    if (browser) by("memoryDraftReview").querySelector('[aria-invalid="true"]')?.focus();
  }
  function openMemory(id) {
    if (pending) return;
    viewId=id;
    excluded.clear();
    drafts.clear();
    entries.clear();
    preferredNote="";
    query.value=filter.value="";
    if (browser) {
      originFilter.value="";
      by("memoryRemoval").hidden=true;
    }
    by("memoryGuide").textContent="";
    by("memoryApp").open=false;
    matches.hidden=true;
    list.replaceChildren(new Option("New note",""));
    browser?.render();
    browser?.browse(false);
    showSelected();
    status.textContent="Loading notes…";
    dialog.showModal();
    request("memory","");
  }
  by("memory").onclick=()=>openMemory(by("memory").dataset?.editId);
  text.oninput=scope.onchange=applyMode.onchange=updateDraft;
  list.onchange=()=>{preferredNote=list.value;showSelected();};
  query.oninput=filter.onchange=()=>filterNotes();
  if (browser) originFilter.onchange=()=>filterNotes();
  by("memoryEnabled").onchange=()=>request("memorySetting",list.value,{enabled:by("memoryEnabled").checked});
  by("memoryLearning").onchange=()=>request("memorySetting",list.value,{learnFromProjectErrors:by("memoryLearning").checked});
  by("memoryTurnLearning").onchange=()=>request("memorySetting",list.value,{learnFromTurns:by("memoryTurnLearning").checked});
  by("memoryOpenFile").onclick=()=>request("memoryOpenFile",list.value,{scope:scope.value});
  by("memorySave").onclick=()=>save(list.value);
  by("memoryRemove").onclick=()=>{
    const note=noteFor(list.value);
    request("memoryRemove",note.id,{scope:note.scope,id:note.id,previousText:note.text,previousApplyMode:note.applyMode ?? "relevant"});
  };
  by("closeMemory").onclick=close;
  dialog.oncancel=event=>{event.preventDefault();close();};
  by("memoryKeep").onclick=()=>leave.close();
  function discardNotes(all) {
    const rows=[...drafts].filter(([id])=>all || !excluded.has(id));
    if (browser) {
      discarded={key:recoveryKey,rows};
      showDiscardUndo();
    }
    for (const [id] of rows) drafts.delete(id);
    rememberDrafts();
    leave.close();
    if (!drafts.size) return close();
    const next=drafts.keys().next().value;
    filterNotes(next,true);
    browser.choose(next);
    status.textContent="Discarded "+rows.length+(rows.length===1 ? " edit. " : " edits. ")+drafts.size+" still unsaved.";
  }
  by("memoryDiscard").onclick=()=>discardNotes(false);
  if (browser) by("memoryDiscardAll").onclick=()=>discardNotes(true);
  by("memorySaveAll").onclick=()=>{
    saveQueue=browser ? [...by("memoryDraftReview").querySelectorAll("input:checked")].map(x=>x.value).filter(id=>!invalidNote(drafts.get(id))) : [...drafts.keys()];
    if (!saveQueue.length) return;
    const failed=saveQueue.map(id=>[id,drafts.get(id)]).find(([,note])=>invalidNote(note));
    leave.close();
    if (failed) {
      filterNotes(failed[0],!!browser);
      browser?.choose(failed[0]);
      status.textContent="Nothing saved. Enter a note of 1–8,000 characters.";
      text.focus();
      return;
    }
    savedBatch.length=0;
    saveAndClose=true;
    save(saveQueue.shift());
  };
  return message=>{
    if (["ready","running","location"].includes(message.type)) conversationKey=message.conversationKey;
    if (message.type==="running") { receiptNotes.clear(); renderNotices(); }
    if (message.type==="viewSavedNote" && message.conversationKey===conversationKey) {
      openMemory(message.id);
      return true;
    }
    if (message.type==="clear") {
      leave.close(); dialog.close(); drafts.clear(); pending=undefined; saveAndClose=false;
      receiptNotes.clear(); renderNotices(); viewId=undefined;
    }
    if (message.type==="memoryCollected" && message.conversationKey===conversationKey) {
      receiptNotes.clear();
      for (const note of message.notes) receiptNotes.set(note.id,note);
      renderNotices();
      return true;
    }
    if (lessons(message)) return true;
    if (!pending || message.ticket!==pending.ticket || !["memories","memorySourceOpened","error"].includes(message.type)) return false;
    const {id,action,newScope}=pending;
    pending=undefined;
    by("closeMemory").disabled=false;
    by("memoryFields").disabled=false;
    if (message.type==="memorySourceOpened") {
      status.textContent="Opened the source turn in a separate tab.";
      return true;
    }
    if (message.type==="error") {
      const saved=saveAndClose && savedBatch.length ? "Saved "+savedBatch.join(", ")+". " : "";
      saveAndClose=false;
      by("memoryFields").disabled=action==="memory";
      if (action==="memorySetting" && settings) {
        by("memoryEnabled").checked=settings.enabled;
        by("memoryLearning").checked=settings.learnFromProjectErrors;
        by("memoryTurnLearning").checked=settings.learnFromTurns;
      }
      status.textContent=saved+message.message;
      if (!dialog.open) by("status").textContent=message.message;
      return true;
    }
    if (action==="memorySave") {
      if (saveAndClose) savedBatch.push("“"+drafts.get(id).text.slice(0,36)+"”");
      drafts.delete(id);
      rememberDrafts();
    }
    if (browser) {
      projectName=message.project;
      folderName=message.folder;
      const undo=by("memoryRemoval"), recent=by("memoryRemoved");
      undo.hidden=!message.removals?.length;
      recent.replaceChildren(...(message.removals || []).map(note=>new Option(
        destination(note.scope)+" · "+(note.preview || noteDescription(note.id).preview || "Removed note"),note.id)));
      by("memoryUndoRemove").onclick=()=>request("memoryRestore",recent.value,{id:recent.value});
    }
    entries=new Map(message.entries.map(note=>[note.id,note]));
    location=message.location;
    if (action==="memoryRemove") receiptNotes.delete(id);
    renderNotices();
    const scopes=message.scopes || ["user","workspace"];
    const previousFilter=filter.value;
    const options=()=>["user","project","workspace"].filter(name=>scopes.includes(name)).map(name=>new Option(scopeNames[name],name));
    const destinations=options();
    if (browser) for (const option of destinations) {
      option.textContent=option.value==="user" ? "All projects" : destination(option.value);
    }
    scope.replaceChildren(...destinations);
    filter.replaceChildren(new Option("All scopes",""),...options());
    if (scopes.includes(previousFilter)) filter.value=previousFilter;
    settings=message.settings;
    by("memoryEnabled").checked=settings.enabled;
    by("memoryLearning").checked=settings.learnFromProjectErrors;
    by("memoryTurnLearning").checked=settings.learnFromTurns;
    by("memoryTurnLearning").disabled=!message.folder || !settings.enabled;
    by("memoryGuide").textContent=message.guide;
    by("lessonProject").textContent="Current folder · "+(message.folder || "");
    by("memoryLessons").disabled=!message.folder;
    by("memoryLearning").disabled=!message.folder || !settings.enabled;
    if (browser && action==="memory") restoreDrafts(message);
    const pickFirst=browser && (action==="memory" || action==="memoryRemove");
    filterNotes(viewId || (pickFirst ? null : (browser && message.savedId) || id));
    if (browser && action==="memory" && drafts.size) {
      const first=drafts.keys().next().value;
      const newer=[...drafts].some(([key,value])=>key && (entries.get(key)?.text!==value.previousText ||
        (entries.get(key)?.applyMode ?? "relevant")!==value.previousApplyMode));
      if (!viewId) filterNotes(first,true);
      status.textContent="Recovered "+drafts.size+" unsaved note edit(s)."+(newer ? " Saved notes changed. Review before saving." : "");
    }
    if (browser && message.savedId && entries.has(message.savedId)) {
      if (list.value!==message.savedId) {
        filterNotes(message.savedId,true);
      }
      if (action==="memoryRestore") browser.choose(message.savedId);
      status.textContent=(action==="memoryRestore" ? "Restored to " : "Saved to ")+destination(entries.get(message.savedId).scope)+".";
      if (action==="memorySave" && dialog.dataset?.returnNote===message.savedId && !saveAndClose && !drafts.size) close();
    }
    if (viewId) {
      if (entries.has(viewId)) browser?.choose(viewId);
      else status.textContent="This note has been removed.";
      viewId=undefined;
    }
    if (browser) preferredNote=list.value;
    if (browser && action==="memory" && newScope) {
      if (scopes.includes(newScope)) {
        by("memoryNew").click();
        scope.value=newScope;
        showDestination();
      } else status.textContent="That note scope is no longer available. Check the active folder.";
    }
    if (browser && action==="memoryRemove") {
      browser.browse(true);
      if (message.removals?.length) by("memoryUndoRemove").focus();
    }
    if (saveAndClose) {
      if (saveQueue.length) save(saveQueue.shift());
      else {
        saveAndClose=false;
        if (!drafts.size) close();
        else {
          const next=drafts.keys().next().value;
          filterNotes(next,true);
          browser?.choose(next);
          status.textContent="Saved selected notes. "+drafts.size+" still unsaved.";
        }
      }
    }
    return true;
  };
}

function suggestionControls(by,post,composerText=()=>by("prompt").value,setComposer=text=>{by("prompt").value=text;},pastes,mentionLinks) {
  const prompt=by("prompt"), hint=by("promptHint"), improve=by("improve"), toggle=by("toggleSuggestions");
  const useFollowup=by("useFollowup"), regenerate=by("regenerateFollowup"), review=by("rewriteDialog");
  const preview=by("suggestionText"), defaultHint="Ask a question or describe a change";
  const insert=preview && by("insertFollowup");
  const withPastes=by("improveWithPastes"), undoButton=by("undoPromptRewrite");
  const starters={
    ask:"Explain how this project is organized and where I should start reading.",
    plan:"Help me plan my next change and identify how to verify it.",
    act:"Review this workspace and suggest a small improvement I can test.",
  };
  let key, ticket=0, request, ghost="", timer, eligible, sessionId, lastTurn, cached, rewrite, undoRewrite;
  let catalog=new Map(), ghostModel, generated=false;
  let visibleReply="", streamingReply, replyLocation;
  let mode="act", enabled=true, blocked=true, dismissed=false, modelFollowup=false;
  function draw() {
    const available=!!ghost && !blocked && !prompt.value;
    if (preview) {
      preview.textContent=available ? ghost : "";
      const caption=sessionId ? "Suggested follow-up" : "Suggested first message";
      by("suggestionCaption").textContent=caption;
      by("suggestionKeys").textContent=available ? caption+". "+ghost+" Press Tab to use this suggestion or Escape to dismiss it." : "";
      insert.hidden=!sessionId || !ghost || !prompt.value || blocked || !enabled || dismissed || prompt.value.includes(ghost);
      insert.disabled=prompt.value.length+ghost.length>prompt.maxLength;
      if (insert.hidden) insert.removeAttribute("aria-description");
      else insert.setAttribute("aria-description",(insert.disabled ? "Shorten the draft to make room for this suggestion." :
        "Insert at the cursor without sending.")+"\n"+ghost);
    }
    // Desktop keeps suggestions in a separate control above the editable draft.
    prompt.placeholder=available && !preview ? ghost : by("attachmentMessageHint")?.textContent || defaultHint;
    useFollowup.hidden=!available || (!preview && !modelFollowup);
    regenerate.hidden=blocked || !enabled || !sessionId || !Number.isSafeInteger(eligible) || !!prompt.value;
    regenerate.disabled=!!request;
    improve.disabled=blocked || !key || (request && !request.followup) || !(available || prompt.value.trim());
    if (withPastes) {
      const folded=pastes?.hasPastes();
      withPastes.hidden=!folded;
      withPastes.disabled=improve.disabled;
      actionLabel(improve).textContent=folded ? "Improve instruction only" : "Improve prompt";
    }
    toggle.setAttribute("aria-pressed",String(enabled));
    // Desktop draws a switch from aria-pressed. Keep its accessible name stable.
    if (!preview) actionLabel(toggle).textContent=enabled ? "Inline suggestions: on" : "Inline suggestions: off";
    if (available) {
      const label=catalog.get(ghostModel) || ghostModel;
      if (preview) useFollowup.title="Use in draft (Tab)"+(label ? " · Suggested by "+label : "");
      hint.textContent=preview ? label || "" : ["Tab to accept",label].filter(Boolean).join(" · ");
      hint.title=label ? "Suggested by " + ghostModel : generated ? "Model not recorded for this suggestion" : "Built-in suggestion";
      hint.setAttribute("aria-label",hint.textContent+". "+hint.title);
    } else {
      hint.title="";
      hint.removeAttribute?.("aria-label");
    }
  }
  function invalidate(edited=false) {
    clearTimeout(timer);
    timer=undefined;
    if (request) post("cancelSuggestion",{conversationKey:key,ticket:request.ticket});
    request=undefined;
    rewrite=undefined;
    undoRewrite=undefined;
    if (undoButton) undoButton.hidden=true;
    if (review.open) review.close();
    hint.textContent="";
    // Typing hides the desktop suggestion, but does not dismiss it or
    // authorize another provider request when the draft is cleared.
    if (edited && insert && sessionId && enabled && ghost && !dismissed) {
      lastTurn=eligible;
      draw();
      return;
    }
    ghost="";
    generated=false;
    ghostModel=undefined;
    modelFollowup=false;
    dismissed=true;
    draw();
  }
  function begin(followup,draft,regenerate=false,plan) {
    modelFollowup=false;
    request={ticket:++ticket,followup,original:composerText(),plan};
    post("suggest",{ticket,conversationKey:key,followup,draft,promptAction:followup ? undefined : plan?.interleaved ? "improveWithPastePositions" : "improve",
      ...(plan && {comparisonFrame:plan.comparisonFrame}),
      ...(followup && {replyIndex:eligible,regenerate}),model:by("models").value,profile:by("presets").value});
    draw();
  }
  function localFollowup() {
    // Use only an unresolved point the assistant actually displayed. Preserve
    // a neutral fallback for completed topics, code blocks and other languages.
    const lines=visibleReply.split(/\r?\n/);
    const fenced=lines.some(line=>/^ {0,3}(?:`{3,}|~{3,})/.test(line));
    const line=!fenced && lines.filter(line=>!/^(?: {4}|\t)/.test(line)).map(line=>line.trim()).findLast(line=>
      line.length>=16 && line.length<=180 && /\b(?:still need|remaining|remains|pending|blocked|unresolved|next step)\b/i.test(line) &&
      !/[<>{}]/.test(line));
    if (!line) return "Review the latest result and suggest how I can verify it.";
    // The desktop preview sits directly below the reply. Prefer its subject
    // over repeating an entire paragraph in the local fallback.
    if (preview) {
      const subject=line.match(/\b((?:the )?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) remaining [a-z]+) (?:are|is|need|needs|have|has)\b/i)
        || line.match(/\b(the [a-z]+(?: [a-z]+){0,3}) remains? (?:unchecked|pending|blocked|unresolved)\b/i);
      return subject && subject[1].length<=52 ? "How can I verify "+subject[1].replace(/^The /,"the ")+"?" :
        "How can I verify the remaining work?";
    }
    return "How can I verify the remaining work you identified in “"+line.replace(/^(?:[-*]\s+|#+\s+)/,"")+"”?";
  }
  function offer() {
    if (blocked || !enabled || !key || dismissed || request || (prompt.value && !(insert && sessionId))) return;
    if (!sessionId) {
      if (!ghost) ghost=starters[mode] || starters.act;
      draw(); return;
    }
    if (cached?.dismissed) return;
    if (!ghost && cached?.text) { ghost=cached.text; modelFollowup=generated=true; ghostModel=cached.model; }
    ghost ||= localFollowup();
    draw();
    if (prompt.value || !Number.isSafeInteger(eligible) || lastTurn===eligible || timer) return;
    timer=setTimeout(()=>{
      timer=undefined;
      lastTurn=eligible;
      begin(true,"");
    },650);
  }
  function accept(text,metadata) {
    setComposer(text,metadata);
    prompt.oninput();
    prompt.focus();
  }
  useFollowup.onclick=()=>{if (!useFollowup.hidden && !prompt.value) accept(ghost);};
  if (insert) insert.onclick=()=>{
    if (insert.hidden || insert.disabled || prompt.readOnly || !ghost) return;
    prompt.focus();
    const caret=prompt.selectionDirection==="backward" ? prompt.selectionStart : prompt.selectionEnd;
    const at=pastes.selection(caret,caret)[0];
    mentionLinks?.remember(at,at);
    prompt.setRangeText(ghost,at,at,"end");
    prompt.dispatchEvent(new Event("input",{bubbles:true}));
  };
  regenerate.onclick=()=>{
    if (regenerate.hidden || regenerate.disabled) return;
    clearTimeout(timer);
    timer=undefined;
    lastTurn=eligible;
    begin(true,"",true);
    hint.textContent="Generating follow-up…";
  };
  function finishReview(use) {
    const preview=rewrite;
    rewrite=undefined;
    review.close();
    if (!preview || preview.key!==key || composerText()!==preview.original) return;
    if (use) {
      const recover=pastes?.hasPastes() && {key,original:preview.original,metadata:pastes.metadata(),
        offsets:mentionLinks?.offsets(),start:preview.start,end:preview.end,direction:preview.direction};
      accept(preview.text,preview.metadata);
      if (recover) {
        undoRewrite=recover;
        undoButton.hidden=false;
      }
    }
    else {
      prompt.focus();
      prompt.setSelectionRange?.(preview.start,preview.end,preview.direction);
    }
  }
  by("useRewrite").onclick=()=>finishReview(true);
  by("keepOriginal").onclick=()=>finishReview(false);
  review.oncancel=event=>{event.preventDefault();finishReview(false);};
  function undoAcceptedRewrite() {
    if (!undoRewrite || undoRewrite.key!==key || blocked) return;
    const {original,metadata,offsets,start,end,direction}=undoRewrite;
    setComposer(original,metadata);
    if (offsets) mentionLinks.restoreOffsets(offsets);
    prompt.oninput();
    prompt.focus();
    prompt.setSelectionRange(start,end,direction);
  }
  if (undoButton) undoButton.onclick=undoAcceptedRewrite;
  prompt.onkeydown=event=>{
    if (undoRewrite && !event.isComposing && !event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="z") {
      event.preventDefault();
      undoAcceptedRewrite();
      return;
    }
    if (!ghost || prompt.value || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key==="Tab" && !prompt.value) {
      event.preventDefault();
      accept(ghost);
    } else if (event.key==="Escape") {
      event.preventDefault();
      if (sessionId && Number.isSafeInteger(eligible)) {
        cached={dismissed:true};
        post("dismissFollowup",{conversationKey:key,replyIndex:eligible});
      }
      invalidate();
    }
  };
  function improveDraft(includePastes) {
    if (improve.disabled) return;
    clearTimeout(timer);
    timer=undefined;
    lastTurn=eligible;
    let plan;
    if (pastes?.hasPastes() && !includePastes) {
      plan=pastes.protectedRewrite();
      if (!plan) {
        hint.textContent="Add an instruction, or choose Improve including pasted text.";
        prompt.focus();
        return;
      }
    }
    if (request?.followup) post("cancelSuggestion",{conversationKey:key,ticket:request.ticket});
    begin(false,plan?.draft || composerText() || ghost,false,plan);
    hint.textContent="Improving prompt…";
    prompt.focus();
  }
  improve.onclick=()=>improveDraft(false);
  if (withPastes) withPastes.onclick=()=>improveDraft(true);
  toggle.onclick=()=>post("setFollowups",{conversationKey:key,enabled:!enabled});
  return {
    invalidate,
    updateButtons(disabled) {
      if (disabled && !blocked) {
        const wasDismissed=dismissed;
        invalidate();
        dismissed=wasDismissed;
      }
      blocked=disabled;
      draw(); offer();
    },
    receive(m) {
      if (m.type==="clear") visibleReply="";
      if (m.type==="location" && replyLocation!==m.conversationKey) {
        visibleReply="";
        replyLocation=m.conversationKey;
      }
      if (m.type==="running") { streamingReply=m.sideQuestion ? undefined : ""; if (!m.sideQuestion) visibleReply=""; }
      if (m.type==="delta" && streamingReply!==undefined) streamingReply=streamingReply.length+m.text.length<=4096 ? streamingReply+m.text : undefined;
      if (m.type==="finished" && m.outcome==="complete" && streamingReply) visibleReply=streamingReply;
      if (m.type==="finished" || m.type==="clear") streamingReply=undefined;
      if (m.type==="resumed") {
        const reply=m.history?.findLast(entry=>entry.role==="assistant" && !entry.sideQuestion);
        visibleReply=reply?.text?.length<=4096 ? reply.text : "";
      }
      if (m.type==="clear" || m.type==="running" || (m.type==="location" && key!==m.conversationKey)) {
        invalidate();
        key=undefined;
        eligible=lastTurn=sessionId=cached=undefined;
        mode="act";
      } else if (m.type==="ready") {
        catalog=new Map((m.modelCatalog || []).map(model=>[model.id,model.displayName]));
        const revisiting=key!==m.conversationKey || eligible!==m.suggestionReplyIndex;
        if (revisiting) {dismissed=false;ghost="";ghostModel=cached=undefined;modelFollowup=generated=false;hint.textContent="";}
        key=m.conversationKey;
        sessionId=m.sessionId;
        eligible=m.suggestionReplyIndex;
        if (Number.isSafeInteger(eligible)) {
          // Only a freshly completed turn schedules a provider request.
          lastTurn=eligible;
          if (revisiting || m.savedFollowup) {
            cached=m.savedFollowup;
            ghost="";
            generated=false;
            ghostModel=undefined;
            modelFollowup=false;
            dismissed=!!cached?.dismissed;
            hint.textContent="";
          }
        }
        enabled=m.followups!==false;
        draw(); offer();
      } else if (m.type==="workflowState") {
        if (!sessionId && ghost===starters[mode]) ghost="";
        mode=m.state.mode; offer();
      } else if (m.type==="followupSetting" && key===m.conversationKey) {
        enabled=m.enabled;
        invalidate();
        dismissed=!enabled;
        offer();
      } else if (m.type==="finished" && key && m.conversationKey===key) {
        eligible=m.outcome==="complete" ? m.suggestionReplyIndex : undefined;
        cached=undefined;
        dismissed=false;
        offer();
      } else if (m.type==="suggestion" && request && m.conversationKey===key && m.ticket===request.ticket) {
        const {original,followup,plan}=request;
        request=undefined;
        if (composerText()!==original) { invalidate(); return; }
        if (m.text && !followup && original) {
          let result;
          try { result=plan ? plan.apply(m.text) : {text:m.text}; }
          catch (error) { draw(); hint.textContent=error.message; return; }
          if (pastes && result.text.length>pastes.limit) {
            draw(); hint.textContent="The rewritten instruction and pasted text exceed the message limit. Shorten the draft and try again.";return;
          }
          rewrite={original,...result,key,start:prompt.selectionStart,end:prompt.selectionEnd,direction:prompt.selectionDirection};
          by("originalPrompt").textContent=plan ? prompt.value : original;
          by("rewrittenPrompt").textContent=result.display ?? result.text;
          const attribution=by("rewriteModel");
          attribution.hidden=!m.model;
          attribution.textContent=m.model ? "Rewritten by " + (catalog.get(m.model) || m.model) : "";
          attribution.title=m.model || "";
          hint.textContent="";
          draw();
          const before=by("originalPrompt").textContent, after=by("rewrittenPrompt").textContent;
          const parts=m.comparison || (before===after ? [{kind:"same",text:before}] :
            [{kind:"removed",text:before},{kind:"added",text:after}]);
          const diff=by("rewriteDiff");
          diff.replaceChildren();
          let firstChange;
          for (const part of parts) {
            if (part.kind==="same") { diff.append(part.text); continue; }
            const mark=document.createElement(part.kind==="added" ? "ins" : "del");
            mark.textContent=part.text;
            diff.append(mark);
            firstChange ||= mark;
          }
          by("rewriteVersions").open=false;
          by("rewriteLegend").hidden=!firstChange;
          by("rewriteUnchanged").hidden=!!firstChange;
          review.showModal();
          const body=by("rewriteBody");
          body.scrollTop=0;
          if (firstChange) body.scrollTop=Math.max(0,firstChange.getBoundingClientRect().top-body.getBoundingClientRect().top-32);
          return;
        }
        if (followup && !m.error) {
          cached={text:m.text,model:m.model,dismissed:m.dismissed===true};
          dismissed=cached.dismissed;
          if (dismissed) {invalidate();return;}
          if (!m.text) {ghost="";generated=false;ghostModel=undefined;offer();}
        }
        if (m.text) {ghost=m.text; modelFollowup=followup; generated=true; ghostModel=m.model;}
        draw();
        if (m.error && (!followup || !ghost)) hint.textContent=m.error;
        else if (!ghost) hint.textContent="";
      }
    },
  };
}

function formatJobCommand({command,args}) {
  // Display literal arguments (including empty strings). Never parse this as a shell command.
  return [command,...args].map(value=>/^[\w.\/:=-]+$/.test(value)?value:JSON.stringify(value)).join(" ");
}
if (typeof module !== "undefined") module.exports = {formatJobCommand};

// Mail belongs to the sending conversation, including in secondary desktop windows.
// Separate recipient keys let two windows edit different replies independently.
function mailDraftStorage(editor) {
  const prefix=owner=>"codefactory.mail."+owner+".";
  function read(key) { return editor ? editor.getState()?.[key] : localStorage.getItem(key); }
  function write(key,value) {
    if (editor) {
      const state={...editor.getState()};
      if (value) state[key]=value; else delete state[key];
      editor.setState(state);
    } else if (value) localStorage.setItem(key,value);
    else localStorage.removeItem(key);
  }
  function keys(owner) {
    const all=editor ? Object.keys(editor.getState() || {}) : Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));
    return all.filter(key=>key?.startsWith(prefix(owner)));
  }
  return {
    recipients:owner=>keys(owner).filter(key=>key.startsWith(prefix(owner)+"to:")).map(key=>key.slice(prefix(owner).length+3)),
    text:(owner,to)=>read(prefix(owner)+"to:"+to) || "",
    save:(owner,to,text)=>write(prefix(owner)+"to:"+to,text),
    selected:owner=>read(prefix(owner)+"selected") || "",
    select:(owner,to)=>write(prefix(owner)+"selected",to),
    discard:owner=>{ for (const key of keys(owner)) write(key,""); }
  };
}

function conversationActions(by,post,mailStore) {
  const click=(id,fn)=>{by(id).onclick=fn;};
  const menu = by("conversationActions");
  if (menu) menu.onclick = event => {
    if (event.target.closest("button")) menu.hidePopover();
  };
  const say=(dialog,text,emptyHistory=false)=>{
    const status=by(dialog).querySelector("[role=status]");
    if (dialog==="jobsDialog" && desktopJobs) {
      if (emptyHistory) status.dataset.emptyHistory="";
      else delete status.dataset.emptyHistory;
    }
    status.textContent=text;
  };
  const draft=text=>{by("prompt").value=text; by("prompt").oninput(); by("prompt").focus();};
  const dialogs=["jobsDialog","restartDialog","mailDialog"];
  const restoreSelection=window.createRestoreSelection?.(by);
  let restoreNotice="";
  let review, jobTimer, selectedJob, reuseId, mailCursor, running=false, jobTicket=0, jobPending=false;
  let jobWorkspace, jobDialogVisit=0, jobWorkspaceKey, hasJobSession=false;
  const jobScope=by("jobScope");
  const workspaceJobs=window.codefactory?.workspaceJobs;
  const desktopJobs=!!workspaceJobs;
  // Until the first explicit toggle, only an empty chat starts with the form open.
  let editingJob, launchTicket;
  if (desktopJobs) {
    by("jobReuse").textContent="Edit and rerun";
    click("jobConfigure",()=>{
      editingJob=by("jobLaunch").hidden;
      jobControls(jobPending);
      (editingJob ? by("jobCommand") : by("jobConfigure")).focus();
    });
  }
  by("jobScopeControls").hidden=!workspaceJobs;
  let workspaceJobTicket=0, inspectedWorkspaceJob;
  const workspaceSearch=workspaceJobs && workspaceJobSearchControls(by,()=>void loadWorkspaceJobs(true));
  function inspectWorkspaceJob(id) {
    workspaceSearch.reset();
    inspectedWorkspaceJob=id;
    by("workspaceJobContent").toggleAttribute("data-output",!!id);
    by("workspaceJobOutput").hidden=true;
    by("workspaceJobStatus").textContent=id ? "Loading output…" : "";
  }
  by("workspaceJobBack").onclick=()=>{
    // Keep the existing button and scroll position. A fresh list request here
    // would replace the focused button as the user returns to the list.
    const opener=by("workspaceJobList").querySelector('[aria-current="true"]');
    opener?.removeAttribute("aria-current");
    inspectWorkspaceJob();
    (opener || by("workspaceJobRefresh")).focus();
  };
  const jobStartFormat=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
  const jobExactFormat=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"long",day:"numeric",hour:"numeric",
    minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  function jobStart(startedAt) {
    const date=new Date(startedAt);
    if (!startedAt || !Number.isFinite(date.getTime())) return;
    return {short:jobStartFormat.format(date),exact:jobExactFormat.format(date),iso:date.toISOString()};
  }
  async function loadWorkspaceJobs(refreshLog=false) {
    const ticket=++workspaceJobTicket, requestedJob=inspectedWorkspaceJob;
    const list=by("workspaceJobList"), status=by("workspaceJobStatus"), output=by("workspaceJobOutput");
    const current=()=>ticket===workspaceJobTicket && by("jobsDialog").open && jobScope.value==="workspace";
    clearTimeout(jobTimer);
    try {
      const rows=await workspaceJobs({action:"list",workspaceKey:jobWorkspaceKey});
      if (!current()) return;
      const focused=document.activeElement, focusedJob=focused.closest("[data-job-id]")?.dataset.jobId;
      list.replaceChildren(...rows.map(job=>{
        const row=document.createElement("li"), owner=document.createElement("strong");
        row.dataset.jobId=job.id;
        const command=document.createElement("code"), button=document.createElement("button");
        command.textContent=formatJobCommand(job);
        const state=document.createElement("span");
        state.append(jobStatusIcon(job.state),job.state+(job.exitCode!=null?" · exit "+job.exitCode:""));
        owner.textContent=job.title || "Untitled conversation";
        button.textContent="Open output";
        if (job.id===inspectedWorkspaceJob) button.setAttribute("aria-current","true");
        button.type="button";
        button.dataset.workspaceJob=job.id;
        const start=jobStart(job.startedAt);
        const label="Open output for "+command.textContent+" in "+owner.textContent+", "+state.textContent;
        button.setAttribute("aria-label",start ? label+", started "+start.exact : label);
        if (start) {
          const time=document.createElement("time");
          time.dateTime=start.iso;
          time.title="Started "+start.exact;
          time.textContent="Started "+start.short;
          time.tabIndex=0;
          time.setAttribute("aria-label",time.title);
          row.append(time);
        }
        button.onclick=()=>{
          list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
          button.setAttribute("aria-current","true");
          inspectWorkspaceJob(job.id);
          by("workspaceJobBack").focus();
          void loadWorkspaceJobs();
        };
        row.prepend(owner,state,command);
        row.append(button);
        return row;
      }));
      if (focusedJob) Array.from(list.children).find(row=>row.dataset.jobId===focusedJob)
        ?.querySelector(focused.tagName==="TIME" ? "time" : "button")?.focus({preventScroll:true});
      const selected=rows.find(job=>job.id===inspectedWorkspaceJob);
      if (selected) {
        const details=await workspaceJobs({action:"output",workspaceKey:jobWorkspaceKey,sessionId:selected.sessionId,id:selected.id,
          includeRetainedLog:workspaceSearch.needsLog(refreshLog,["running","starting"].includes(selected.state))});
        if (!current()) return;
        // Back can be pressed while output is loading. Keep polling live jobs
        // without reopening the log the user just left.
        if (selected.id===inspectedWorkspaceJob) {
          status.textContent="Output for "+formatJobCommand(selected)+" · "+(selected.title || "Untitled conversation");
          const text=[details.truncated && "[Earlier output omitted]",details.output,details.error].filter(Boolean).join("\n") || "No output.";
          if (output.textContent!==text) output.textContent=text;
          workspaceSearch.show(details);
        }
      } else {
        const wasInspecting=!!inspectedWorkspaceJob;
        inspectWorkspaceJob();
        if (!rows.length) status.textContent="No background jobs in this workspace.";
        if (wasInspecting) by("workspaceJobRefresh").focus();
      }
      if (rows.some(job=>["running","starting"].includes(job.state))) jobTimer=setTimeout(loadWorkspaceJobs,2500);
    } catch (error) {
      if (current() && requestedJob===inspectedWorkspaceJob) {
        output.hidden=true; workspaceSearch.reset(); status.textContent=error.message;
      }
    }
  }
  function showJobScope() {
    clearTimeout(jobTimer);
    ++workspaceJobTicket;
    workspaceSearch?.reset();
    const workspace=jobScope.value==="workspace";
    by("chatJobContent").hidden=workspace;
    by("workspaceJobContent").hidden=!workspace;
    if (workspace) {
      ++jobTicket;
      inspectWorkspaceJob();
      by("workspaceJobList").replaceChildren();
      by("workspaceJobStatus").textContent="Loading workspace jobs…";
      void loadWorkspaceJobs();
    } else {
      jobControls(true);
      post("jobList",{ticket:++jobTicket,id:by("jobList").value});
    }
  }
  jobScope.onchange=showJobScope;
  by("workspaceJobRefresh").onclick=()=>void loadWorkspaceJobs(true);
  let actionConversationKey, restartTicket=0, requestedIndex;
  let mailTicket=0, pendingMail, mailOwner;
  const mailDrafts=new Map(), mailLabels=new Map();
  let mailRecipient="", mailRecipients=new Map(), mailMessages=[];
  for (const [button,dialog] of [["closeJobs","jobsDialog"],["closeRestart","restartDialog"],
    ["closeMail","mailDialog"]]) click(button,()=>by(dialog).close());
  if (by("newConversationTab")) click("newConversationTab",()=>post("newConversationTab"));
  function preview() {
    review=undefined;
    by("summarizeThrough").disabled=!by("restartTurn").value;
    restoreNotice="";
    restoreSelection?.reset();
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    by("restoreDiff").textContent="";
    if (by("restartTurn").value) post("previewRestart",{turn:Number(by("restartTurn").value),
      conversationKey:actionConversationKey,restartTicket:++restartTicket});
  }
  function openRestart(index) {
    if (by("restart").disabled || by("restart").hidden || by("restartDialog").open) return;
    requestedIndex=index;
    by("restartTurn").replaceChildren();
    preview(); say("restartDialog","Loading messages…"); by("restartDialog").showModal();
    if (index!==undefined) by("restartTurn").focus();
    post("restartPoints",{conversationKey:actionConversationKey,restartTicket:++restartTicket});
  }
  click("restart",()=>openRestart());
  by("restartTurn").onchange=preview;
  click("summarizeThrough",()=>{
    const throughTurn=Number(by("restartTurn").value);
    if (!throughTurn) return;
    by("restartDialog").close();
    post("compact",{conversationKey:actionConversationKey,throughTurn,model:by("models").value,profile:by("presets").value});
  });
  for (const [id,restore] of [["forkKeep",false],["forkRestore",true]]) click(id,()=>{
    if (!review) return;
    const selectedPaths=restore && restoreSelection ? restoreSelection.selectedPaths() : undefined;
    if (selectedPaths && !selectedPaths.length) return;
    restoreSelection?.lock();
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    post("fork",{turn:review.turn,restore,revision:review.revision,conversationKey:actionConversationKey,
      ...(selectedPaths && {selectedPaths})});
  });
  function jobControls(pending) {
    jobPending=pending;
    by("jobFields").disabled=pending;
    by("jobRefresh").disabled=by("jobList").disabled=pending;
    by("jobStart").disabled=running||pending||!jobWorkspace||!by("jobFolder").validity.valid||!by("jobCommand").value.trim();
    by("jobCancel").disabled=pending||!["running","starting"].includes(selectedJob?.state);
    by("jobReuse").hidden=!selectedJob || !["succeeded","failed","cancelled","interrupted"].includes(selectedJob.state);
    by("jobReuse").disabled=pending;
    by("jobFindInOutput").hidden=!by("jobMonitorPanel") || !selectedJob;
    by("jobFindInOutput").disabled=pending;
    if (desktopJobs) {
      const launch=by("jobLaunch"), configure=by("jobConfigure");
      launch.hidden=!(editingJob ?? !selectedJob);
      configure.hidden=false;
      configure.disabled=pending;
      configure.setAttribute("aria-expanded",String(!launch.hidden));
      by("jobListLabel").hidden=by("jobList").options.length<2;
      by("jobResultCommand").hidden=!selectedJob;
      by("jobCancel").hidden=!["running","starting"].includes(selectedJob?.state);
    }
  }
  const argRows=by("jobArgs");
  const jobArguments=()=>Array.from(argRows.querySelectorAll("input"),input=>input.value);
  function updateJobPreview() {
    const field=by("jobFolder"), folder=field.value, components=folder.split(/[\\/]/);
    const invalid=/^[\\/]/.test(folder) || /[:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(folder) || components.includes("..");
    field.setCustomValidity(invalid ? "Enter a workspace-relative folder without '..'." : "");
    const separator=jobWorkspace?.includes("\\") ? "\\" : "/";
    const relative=components.filter(part=>part && part!==".").join(separator);
    by("jobDirectory").textContent=invalid ? field.validationMessage : !jobWorkspace ? "" :
      relative ? jobWorkspace.replace(/[\\/]$/,"")+separator+relative : jobWorkspace;
    const program=by("jobCommand").value;
    if (desktopJobs) {
      const preview=by("jobPreview"), error=by("jobFolderError");
      preview.hidden=!program.trim();
      if (preview.hidden) preview.open=false;
      error.hidden=!invalid;
      error.textContent=invalid ? field.validationMessage : "";
      by("jobDirectoryLabel").textContent=invalid ? "Invalid folder" : relative && "In "+relative;
    }
    by("jobCommandPreview").textContent=program.trim() ? formatJobCommand({command:program,args:jobArguments()}) :
      desktopJobs ? "" : "Enter a program.";
    jobControls(jobPending);
  }
  function numberArguments() {
    Array.from(argRows.children).forEach((row,index)=>{
      row.querySelector("span").textContent="Argument "+(index+1);
      row.querySelector("button").setAttribute("aria-label","Remove argument "+(index+1));
    });
    by("addJobArg").disabled=argRows.childElementCount>=128;
  }
  function appendArgument(value) {
    const row=document.createElement("div");
    const label=document.createElement("label");
    const input=document.createElement("input");
    input.placeholder="Empty argument";
    input.value=value;
    const remove=document.createElement("button");
    remove.type="button";
    remove.textContent="Remove";
    remove.onclick=()=>{
      const next=row.nextElementSibling || row.previousElementSibling;
      row.remove();
      numberArguments();
      updateJobPreview();
      (next?.querySelector("input") || by("addJobArg")).focus();
    };
    label.append(document.createElement("span"),input);
    row.append(label,remove);
    argRows.append(row);
    return input;
  }
  click("addJobArg",()=>{
    const input=appendArgument("");
    numberArguments();
    updateJobPreview();
    input.focus();
  });
  function reuseCommand() {
    if (jobPending || !selectedJob || selectedJob.id!==by("jobList").value) return;
    editingJob=true;
    by("jobCommand").value=selectedJob.command;
    by("jobFolder").value=selectedJob.folder || "";
    argRows.replaceChildren();
    for (const value of selectedJob.args) appendArgument(value);
    numberArguments();
    updateJobPreview();
    say("jobsDialog","Command copied. Edit it or choose Review and start.");
    by("jobCommand").focus();
  }
  click("jobReuse",reuseCommand);
  by("jobFolder").oninput=by("jobCommand").oninput=argRows.oninput=updateJobPreview;
  if (window.codefactory?.pickJobFolder) {
    by("jobBrowseFolder").hidden=false;
    click("jobBrowseFolder",async ()=>{
      const visit=jobDialogVisit;
      try {
        const folder=await window.codefactory.pickJobFolder();
        if (typeof folder==="string" && visit===jobDialogVisit && by("jobsDialog").open && !jobPending) {
          by("jobFolder").value=folder;
          updateJobPreview();
        }
      } catch (error) {
        if (visit===jobDialogVisit && by("jobsDialog").open) say("jobsDialog",error.message);
      }
    });
  }
  function requestJobs() {
    if (!jobPending && by("jobsDialog").open) post("jobList",{ticket:++jobTicket,id:by("jobList").value});
  }
  function clearJobOutput() {
    selectedJob=undefined;
    by("jobState").textContent="";
    by("jobOutput").textContent="";
  }
  function openJobs(id,reuse=false) {
    editingJob=undefined;
    launchTicket=undefined;
    delete by("jobs").dataset.inspectedJob;
    const requested=id || by("jobList").value;
    clearJobOutput();
    by("jobList").replaceChildren();
    reuseId=reuse ? id : undefined;
    jobDialogVisit++;
    jobWorkspace=undefined;
    jobPending=false;updateJobPreview();
    by("jobsDialog").showModal(); say("jobsDialog","Loading jobs…");
    jobScope.options[0].disabled=!hasJobSession;
    jobScope.value=workspaceJobs && !hasJobSession ? "workspace" : "chat";
    if (jobScope.value==="workspace") return showJobScope();
    by("workspaceJobContent").hidden=true;
    by("chatJobContent").hidden=false;
    jobControls(true);
    post("jobList",{ticket:++jobTicket,id:requested});
  }
  click("jobs",()=>openJobs(by("jobs").dataset.inspectedJob));
  if (by("jobMonitorReuse")) click("jobMonitorReuse",()=>openJobs(by("jobMonitorSelect").value,true));
  by("jobsDialog").onclose=()=>clearTimeout(jobTimer);
  click("jobRefresh",requestJobs);
  by("jobList").onchange=()=>{
    editingJob=false;
    clearJobOutput();
    jobControls(jobPending);
    requestJobs();
  };
  click("jobStart",()=>{
    clearTimeout(jobTimer);
    jobControls(true); say("jobsDialog","Waiting for command review…");
    launchTicket=++jobTicket;
    post("jobStart",{ticket:launchTicket,command:by("jobCommand").value,args:jobArguments(),folder:by("jobFolder").value});
  });
  click("jobCancel",()=>{clearTimeout(jobTimer);jobControls(true);post("jobCancel",{ticket:++jobTicket,id:by("jobList").value});});
  const mailToggle=by("newMail"), inboxFirst=mailToggle.hidden===false;
  const mailDate=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});
  function showMailComposer(open) {
    if (!inboxFirst) return;
    const body=by("mailCompose").parentElement, toolbar=mailToggle.parentElement;
    by("mailHeading").textContent=open ? "New message" : "Conversation messages";
    if (open) body.after(toolbar);
    else body.before(toolbar);
    by("mailCompose").hidden=!open;
    mailToggle.setAttribute("aria-expanded",String(open));
    mailToggle.textContent=open ? "Back to inbox" : by("mailText").value ? "Continue draft" : "New message";
  }
  if (inboxFirst) mailToggle.onclick=()=>{
    const opening=by("mailCompose").hidden;
    showMailComposer(opening);
    if (opening) (mailRecipient ? by("mailText") : by("recipient")).focus();
    else mailToggle.focus();
  };
  function mailControls() {
    by("refreshMail").disabled=by("olderMail").disabled=!!pendingMail;
    by("sendMail").disabled=!!pendingMail || !mailRecipients.has(mailRecipient) || !by("mailText").value.trim();
  }
  function rememberMailDraft() {
    const text=by("mailText").value;
    if ((mailDrafts.get(mailRecipient) || "")===text) return;
    if (text) mailDrafts.set(mailRecipient,text);
    else mailDrafts.delete(mailRecipient);
    if (mailOwner) mailStore.save(mailOwner,mailRecipient,text);
  }
  function addressMail(to,assignUnaddressed=false) {
    rememberMailDraft();
    if (assignUnaddressed && !mailRecipient && to && !mailDrafts.has(to) && mailDrafts.has("")) {
      mailDrafts.set(to,mailDrafts.get(""));
      mailDrafts.delete("");
      if (mailOwner) {
        mailStore.save(mailOwner,to,mailDrafts.get(to));
        mailStore.save(mailOwner,"","");
      }
    }
    mailRecipient=to;
    if (mailOwner) mailStore.select(mailOwner,to);
    by("recipient").value=to;
    by("mailText").value=mailDrafts.get(to) || "";
    mailControls();
  }
  by("recipient").onchange=()=>addressMail(by("recipient").value,true);
  by("mailText").oninput=()=>{rememberMailDraft();mailControls();};
  function renderMail(m) {
    mailRecipients=new Map(m.recipients.map(s=>[s.sessionId,s.title || "Conversation"]));
    const options=[new Option("Choose a conversation…","")];
    for (const [id,title] of mailRecipients) {
      const label=title+" · "+id.slice(0,8);
      mailLabels.set(id,label);
      options.push(new Option(label,id));
    }
    for (const id of new Set([...mailDrafts.keys(),mailRecipient])) {
      if (id && !mailRecipients.has(id)) options.push(new Option("Unavailable · "+(mailLabels.get(id) || id.slice(0,8)),id));
    }
    by("recipient").replaceChildren(...options);
    by("recipient").value=mailRecipient;
    mailControls();
    mailMessages=m.older ? mailMessages.concat(m.messages) : m.messages;
    by("inbox").replaceChildren(...mailMessages.map(note=>{
      const row=document.createElement("article"), label=document.createElement("b"), body=document.createElement("span");
      const sender=mailRecipients.get(note.from);
      const senderName=sender || "Unavailable conversation · "+note.from.slice(0,8);
      label.textContent=senderName;
      if (inboxFirst) {
        const meta=document.createElement("div"), time=document.createElement("time");
        meta.className="mail-meta";
        const date=new Date(note.sentAt);
        time.dateTime=note.sentAt;
        time.textContent=Number.isFinite(date.getTime()) ? mailDate.format(date) : note.sentAt;
        meta.append(label,time);
        row.append(meta);
      } else {
        label.textContent+=" · "+note.sentAt;
        row.append(label);
      }
      body.textContent=note.text;
      const reply=document.createElement("button");
      reply.type="button"; reply.className="mail-reply";
      reply.textContent=sender ? "Reply" : "Sender unavailable";
      reply.disabled=!sender;
      if (sender) reply.setAttribute("aria-label","Reply to "+sender);
      reply.onclick=()=>{
        if (!mailRecipients.has(note.from)) return;
        addressMail(note.from);
        showMailComposer(true);
        by("mailText").focus();
      };
      row.append(body,reply);
      return row;
    }));
  }
  function requestMail(type,fields={}) {
    if (pendingMail) return;
    pendingMail={ticket:"mail-"+ ++mailTicket,to:fields.to,text:fields.text};
    mailControls();
    say("mailDialog",type==="sendMessage"?"Sending message…":"Loading messages…");
    post(type,{...fields,conversationKey:actionConversationKey,ticket:pendingMail.ticket});
  }
  function clearDeliveredDraft(owner,to,text) {
    if (owner===mailOwner) rememberMailDraft();
    if (owner && mailStore.text(owner,to)===text) mailStore.save(owner,to,"");
    if (owner!==mailOwner || mailDrafts.get(to)!==text) return;
    mailDrafts.delete(to);
    if (mailRecipient===to) {
      mailRecipient="";
      by("recipient").value="";
      by("mailText").value=mailDrafts.get("") || "";
      if (owner) mailStore.select(owner,"");
      mailControls();
      if (inboxFirst && !by("mailText").value) {
        const returnFocus=by("mailDialog").open && !by("mailCompose").hidden;
        showMailComposer(false);
        if (returnFocus) mailToggle.focus();
      }
    }
  }
  click("mail",()=>{
    if (mailOwner) {
      mailDrafts.clear();
      for (const id of mailStore.recipients(mailOwner)) mailDrafts.set(id,mailStore.text(mailOwner,id));
      mailRecipient=mailStore.selected(mailOwner);
      by("mailText").value=mailDrafts.get(mailRecipient) || "";
    }
    if (!pendingMail && !by("mailText").value) addressMail("");
    showMailComposer(false);
    by("mailDialog").showModal();
    requestMail("inbox");
  });
  click("refreshMail",()=>requestMail("inbox"));
  click("olderMail",()=>requestMail("inbox",{before:mailCursor}));
  click("sendMail",()=>{
    if (mailRecipients.has(mailRecipient) && by("mailText").value.trim())
      requestMail("sendMessage",{to:mailRecipient,text:by("mailText").value});
  });
  function receive(m) {
    if (m.type==="location") {
      mailOwner=m.draftKey;
      jobWorkspaceKey=m.hasWorkspace ? m.workspaceKey : undefined;
    } else if (m.type==="deletedChatDraft") {
      mailStore.discard(m.draftKey);
    } else if (m.type==="mailDelivered") {
      clearDeliveredDraft(m.draftKey,m.to,m.text);
      if (pendingMail && m.ticket===pendingMail.ticket) pendingMail.delivered=true;
    } else if (m.type==="running" || m.type==="finished") {
      actionConversationKey=m.conversationKey;
      running=m.type==="running";jobControls(jobPending);
    } else if (m.type==="ready") {
      actionConversationKey=m.conversationKey;
      hasJobSession=!!(m.hasJobSession || m.sessionId);
      by("jobs").hidden=!(hasJobSession || (workspaceJobs && jobWorkspaceKey));
      for (const id of ["restart","mail"]) by(id).hidden=!m.sessionId;
    } else if (m.type==="clear") {
      mailOwner=undefined;
      actionConversationKey=undefined;
      restartTicket++;
      for (const dialog of dialogs) if (by(dialog).open) by(dialog).close();
      selectedJob=undefined;
      by("jobCommand").value="";
      by("jobFolder").value="";
      jobWorkspace=undefined;
      hasJobSession=false;
      argRows.replaceChildren();
      numberArguments();
      for (const id of ["restart","jobs","mail"]) by(id).hidden=true;
      by("mailText").value=""; review=undefined;
      mailRecipient=""; mailMessages=[]; mailRecipients.clear(); mailDrafts.clear(); mailLabels.clear();
      pendingMail=mailCursor=undefined;
      by("inbox").replaceChildren();
      by("recipient").replaceChildren();
      by("olderMail").hidden=true;
    } else if (m.type==="restartPoints" && m.restartTicket===restartTicket && by("restartDialog").open) {
      by("restartTurn").replaceChildren(...m.points.map(p=>new Option(p.turn+". "+p.text.slice(0,120),String(p.turn))));
      if (requestedIndex!==undefined) {
        const point=m.points.find(p=>p.index===requestedIndex);
        by("restartTurn").value=point ? String(point.turn) : "";
        if (!point) { say("restartDialog","This message is no longer available."); return; }
      }
      say("restartDialog",m.points.length?"":"No earlier user messages.");preview();
    } else if (m.type==="restartReview" && m.restartTicket===restartTicket &&
        by("restartDialog").open && Number(by("restartTurn").value)===m.turn) {
      review=m;
      if (restoreSelection) {
        restoreSelection.render(m);
        say("restartDialog",restoreNotice);
      } else {
        by("restoreDiff").textContent=m.files.map(f=>[f.action+" "+f.path+(f.conflict?" (changed since edit)":""),f.diff].join("\n")).concat(m.unavailable).join("\n\n");
        say("restartDialog",m.files.length?"Review each file before restoring.":"No recorded file changes to restore.");
        by("forkRestore").disabled=!m.canRestore||!m.files.length;
      }
      by("forkKeep").disabled=false;
      if (requestedIndex!==undefined && document.activeElement===by("restartTurn")) by("forkKeep").focus();
      requestedIndex=undefined;
    } else if (m.type==="restartDraft") {draft(m.prompt);}
    else if (m.type==="jobs" && m.ticket===jobTicket && by("jobsDialog").open) {
      clearTimeout(jobTimer);
      jobWorkspace=m.workspace;
      updateJobPreview();
      by("jobList").replaceChildren(...m.items.map(item=>{
        const command=formatJobCommand(item);
        const preview=command.length>120?command.slice(0,119)+"…":command;
        const start=jobStart(item.startedAt);
        const option=new Option([preview,item.state,start?.short,item.id.slice(0,8)].filter(Boolean).join(" · "),item.id);
        option.title=start ? command+" · Started "+start.exact : command;
        return option;
      }));
      if (m.id) by("jobList").value=m.id;
      selectedJob=m.output || m.items.find(j=>j.id===m.id);
      if (m.ticket===launchTicket) editingJob=undefined;
      by("jobState").textContent=selectedJob?.state || "";
      if (desktopJobs && selectedJob) {
        by("jobResultCommand").textContent=formatJobCommand(selectedJob);
        by("jobState").dataset.state=selectedJob.state;
        if (selectedJob.exitCode!=null) by("jobState").textContent+=" · exit "+selectedJob.exitCode;
        else if (selectedJob.signal) by("jobState").textContent+=" · "+selectedJob.signal;
        by("jobState").prepend(jobStatusIcon(selectedJob.state));
      }
      by("jobOutput").textContent=[m.output?.truncated && "[Earlier output omitted]",m.output?.output,m.output?.error].filter(Boolean).join("\n");
      jobControls(false);say("jobsDialog",m.items.length?"":"No background jobs.",desktopJobs && !m.items.length);
      if (reuseId) {
        if (reuseId===selectedJob?.id) reuseCommand();
        else say("jobsDialog","The inspected job is no longer available.");
        reuseId=undefined;
      }
      if (m.items.some(j=>["running","starting"].includes(j.state))) jobTimer=setTimeout(requestJobs,1500);
    } else if (m.type==="inbox" && pendingMail && m.ticket===pendingMail.ticket) {
      if (m.sent && !pendingMail.delivered) clearDeliveredDraft(mailOwner,pendingMail.to,pendingMail.text);
      pendingMail=undefined;
      if (m.refreshFailed) {
        by("recipient").value=mailRecipient;
        mailControls();
        say("mailDialog","Message sent. The inbox couldn’t refresh. Select Refresh inbox to try again.");
        return;
      }
      renderMail(m);
      mailCursor=m.before;by("olderMail").hidden=!mailCursor;
      const empty=!by("inbox").childElementCount && !m.sent;
      if (inboxFirst && empty) {
        const heading=document.createElement("strong");
        heading.className="empty-heading";
        heading.textContent="No messages yet";
        by("inbox").replaceChildren(heading,"Start a message to another conversation.");
      }
      say("mailDialog",m.sent?"Message sent.":!inboxFirst && empty?"No messages received.":"");
    } else if (m.type==="error") {
      if (pendingMail && m.ticket===pendingMail.ticket) {
        pendingMail=undefined;
        mailControls();
      }
      if (m.ticket===jobTicket && by("jobsDialog").open) {
        jobControls(false);
        say("jobsDialog",m.message);
      }
      if (review && by("restartDialog").open) {
        preview();
        restoreNotice=m.message;
      }
    }
  }
  return {receive,openRestart};
}
