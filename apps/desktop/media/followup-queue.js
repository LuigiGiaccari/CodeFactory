// Textareas display CRLF and CR as LF. Patch only the edited span into the
// stored follow-up so changing its question preserves the pasted log verbatim.
function editedQueueText(raw,display,selection,pasted) {
  const normalize=text=>text.replace(/\r\n?/g,"\n");
  if (!raw.includes("\r") && !pasted?.includes("\r")) return display;
  const previous=normalize(raw);
  const [from,to]=selection || [previous.length,0];
  let start=0, suffix=0;
  while (start<Math.min(from,display.length) && previous[start]===display[start]) start++;
  const maxSuffix=Math.min(previous.length-to,Math.min(previous.length,display.length)-start);
  while (suffix<maxSuffix && previous.at(-1-suffix)===display.at(-1-suffix)) suffix++;
  const inserted=display.slice(start,display.length-suffix);
  function rawOffset(offset) {
    let index=0;
    for (let i=0;i<offset;i++,index++) if (raw[index]==="\r" && raw[index+1]==="\n") index++;
    return index;
  }
  return raw.slice(0,rawOffset(start))+(pasted && normalize(pasted)===inserted ? pasted : inserted)+
    raw.slice(rawOffset(previous.length-suffix));
}

function createDesktopFollowupQueue(by, {readDraft,saveDraft,getItems,setItems,resume,sendNext,currentText,fileScope,queueWithFiles,continueQueue}) {
  const list = by("pendingTurns"), header = by("followupQueueHeader"), toggle = by("pauseFollowups");
  const removed=by("removedFollowup"), undo=by("undoFollowupRemoval");
  const removals=[], parkedRemovals=new Map();
  function changeRemovalScope(next) {
    if (key && removals.length) {
      // A pending file removal still belongs to this tab until its own Undo window expires.
      const saved=removals.splice(0), keyAtRemoval=key;
      const timer=setTimeout(()=>{
        parkedRemovals.delete(keyAtRemoval);
        for (const entry of saved) releaseRemoval(entry);
      },30000);
      parkedRemovals.set(key,{saved,timer});
    }
    const parked=parkedRemovals.get(next);
    if (parked) {
      clearTimeout(parked.timer);
      parkedRemovals.delete(next);
      removals.push(...parked.saved);
    }
    showRemoval();
  }
  let removalTimer, attachmentNotice, discardedEdit;
  function excerpt(item,items) {
    const prefix=item.text.slice(0,32);
    let common=0;
    for (const other of items) {
      if (other.id===item.id || !other.text.startsWith(prefix) || other.text===item.text) continue;
      let i=prefix.length;
      while (i<item.text.length && item.text[i]===other.text[i]) i++;
      common=Math.max(common,i);
    }
    const start=Math.max(0,common-12);
    return (start ? "…" : "")+item.text.slice(start,start+68).trim()+(item.text.length>start+68 ? "…" : "");
  }
  function sameFiles(a,b) {
    return (a.attachments?.length || 0)===(b.attachments?.length || 0) && (a.attachments || []).every((file,i)=>{
      const other=b.attachments[i];
      return file.contentKey && file.contentKey===other.contentKey && file.kind===other.kind && file.label===other.label;
    });
  }
  let key, paused = false, expanded, expandedFiles, edit, state, lastRender, working=false, scopeGeneration=0;
  const controls = new Map();
  function store(suffix,value) {
    if (key) saveDraft(key+suffix,value);
  }
  function selectScope(next,adoptFrom) {
    if (key!==next && key!==adoptFrom) {
      changeRemovalScope(next);
      discardedEdit=undefined;
      scopeGeneration++;
      attachmentNotice=undefined;
    }
    if (key && key === adoptFrom) {
      for (const suffix of [".queuePaused",".queueEdit"]) {
        saveDraft(next+suffix,readDraft(key+suffix));
        store(suffix,"");
      }
    }
    key = next;
    paused = readDraft(key+".queuePaused") === "1";
    edit = undefined;
    try {
      const saved = JSON.parse(readDraft(key+".queueEdit") || "null");
      if (typeof saved?.text === "string" && getItems().some(item => item.id === saved.id))
        edit = saved;
    } catch { /* Older drafts have no pending edit. */ }
    expanded = edit?.id;
    expandedFiles = undefined;
    lastRender = undefined;
  }
  const pickers=[["queueWithFiles","attach","Add files…"],["queueWithImage","attachImage","Add image…"],
    ["queueWithLines","attachSelection","Add lines…"]];
  const files=(item,action,extra={})=>window.codefactory.queueFiles({queueId:item.id,scope:item.fileScope,action,...extra});
  async function pickLines(item,lines,creating) {
    const dialog=by("queueLineDialog"), first=by("queueLineStart"), last=by("queueLineEnd"), source=by("queueLineSource");
    const gutter=by("queueLineNumbers"), status=by("queueLineStatus"), query=by("queueLineQuery"), match=by("queueLineMatch");
    const request=(action,extra={})=>files(item,action,{token:lines.token,...extra});
    let page,start,complete,total,offsets,busy=false,result,search,matchIndex=0;
    const readable=error=>error.message.replace(/^Error invoking remote method 'codefactory:queue-files': Error: /,"");
    function validate() {
      const a=first.valueAsNumber,b=last.valueAsNumber;
      const error=total===0 ? "This file is empty." :
        !Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a<1 || b<a ? "Enter a first and last line in ascending order, starting at 1." :
        total!==undefined && b>total ? "This file ends at line "+total+"." :
        b-a>=256 ? "Choose at most 256 lines." : "";
      status.textContent=error || (a===b ? "Selected line "+a : "Selected lines "+a+"–"+b);
      by("queueLineAdd").disabled=busy || !!error;
      return !error;
    }
    function display(next) {
      if (page && page.revision!==next.revision) {total=undefined; search=undefined;}
      page=next;start=page.firstLine ?? 1;
      source.value=page.text;
      offsets=[0];
      for (let i=0;i<source.value.length;i++) if (source.value[i]==="\n" && i+1<source.value.length) offsets.push(i+1);
      complete=page.lastLine ?? (source.value ? offsets.length-Number(page.truncated) : 0);
      if (!page.truncated || page.hasNext===false) total=source.value ? complete : 0;
      by("queueLinePath").textContent=lines.name+" · "+(page.truncated && complete<start ? "Showing the beginning of line "+start :
        page.truncated ? "Showing lines "+start+"–"+complete+(total===undefined ? "" : " of "+total) :
        total===1 ? "1 line" : total+" lines");
      gutter.textContent=source.value ? offsets.map((_,i)=>start+i).join("\n") : "";
      by("queueLinePage").hidden=!page.firstLine || !page.truncated;
      by("queueLinePrevious").disabled=start<=1;
      by("queueLineNext").disabled=!page.hasNext;
      source.scrollTop=gutter.scrollTop=0;
      validate();
    }
    function fromSource() {
      if (document.activeElement!==source || !source.value) return;
      const a=source.selectionStart, b=Math.max(a,source.selectionEnd-1);
      first.value=start+offsets.filter(offset=>offset<=a).length-1;
      last.value=start+offsets.filter(offset=>offset<=b).length-1;
      validate();
    }
    async function readPage(firstLine,lastLine,alignEnd=false) {
      const response=await request("previewLines",{page:{startLine:firstLine,endLine:lastLine,alignEnd,revision:page.revision}});
      display(response.page);
    }
    async function operate(action) {
      if (busy) return;
      busy=true;validate();
      let problem;
      try {await action();}
      catch(error) {problem=readable(error);}
      finally {busy=false;validate();if (problem) status.textContent=problem;}
    }
    by("queueLinePrevious").onclick=()=>operate(()=>readPage(Math.max(1,start-128),start-1,true));
    by("queueLineNext").onclick=()=>operate(()=>readPage(complete+1,complete+128));
    const previous=by("queueFindPrevious");
    const find=backward=>{
      const term=query.value;
      if (!term) {query.focus();return;}
      void operate(async()=>{
        if (search?.term!==term || (!backward && page.truncated && matchIndex>=search.matches.length && search.more)) {
          let found;
          const more=search?.term===term && search.more;
          const prior=more ? search.matches : [];
          if (page.truncated) found=(await request("findLines",{query:term,more})).found;
          else {
            const pattern=new RegExp(RegExp.escape(term),"giu");
            const matches=[];
            for (const [i,row] of source.value.split("\n").entries())
              for (const hit of row.matchAll(pattern)) matches.push({line:start+i,column:hit.index+1});
            found={matches};
          }
          search={term,...found,matches:prior.concat(found.matches)};matchIndex=prior.length;
        }
        const {matches,truncated}=search;
        if (!matches.length) {match.textContent=truncated ? "No match in the searched lines" : "No match";return;}
        const index=(matchIndex+(backward ? matches.length-(matchIndex ? 2 : 1) : 0))%matches.length, hit=matches[index];
        matchIndex=index+1;
        if (hit.line<start || hit.line>complete) await readPage(hit.line,hit.line+127);
        const offset=offsets[hit.line-start]+hit.column-1;
        if (!search || !Number.isFinite(offset) || source.value.slice(offset,offset+term.length).toLowerCase()!==term.toLowerCase())
          throw Error("The source changed. Search again.");
        match.textContent=(index+1)+" of "+matches.length+(truncated ? "+" : "");
        source.focus();source.setSelectionRange(offset,offset+term.length);fromSource();
        source.scrollTop=Math.max(0,(hit.line-start-2)*parseFloat(getComputedStyle(source).lineHeight));
      });
    };
    by("queueLineFind").onsubmit=event=>{event.preventDefault();find(false);};
    previous.onclick=()=>find(true);
    query.onkeydown=source.onkeydown=event=>{
      if (event.key==="Enter" && (event.shiftKey || event.target===source)) {
        event.preventDefault();find(event.shiftKey);
      }
    };
    query.oninput=()=>{search=undefined;match.textContent="";};
    source.onscroll=()=>{gutter.scrollTop=source.scrollTop;};
    source.onselect=source.onkeyup=source.onpointerup=fromSource;
    first.oninput=last.oninput=()=>{
      if (!validate()) return;
      const a=first.valueAsNumber,b=last.valueAsNumber;
      if (search?.matches.length) {
        const index=search.matches.findIndex(hit=>hit.line>=a && hit.line<=b);
        if (index>=0) {
          matchIndex=index+1;match.textContent=matchIndex+" of "+search.matches.length+(search.truncated ? "+" : "");
        } else match.textContent="No loaded hit in selection · last "+matchIndex+" of "+search.matches.length;
      }
      if (a>=start && b<=complete) {
        source.setSelectionRange(offsets[a-start],offsets[b-start+1] ?? source.value.length);
        source.scrollTop=Math.max(0,(a-start-2)*parseFloat(getComputedStyle(source).lineHeight));
      }
    };
    by("queueLineForm").onsubmit=event=>{
      event.preventDefault();
      if (!validate()) return;
      void operate(async()=>{
        result=await request("addLines",{creating,startLine:first.valueAsNumber,endLine:last.valueAsNumber});
        dialog.close();
      });
    };
    dialog.oncancel=event=>{if (busy) event.preventDefault();};
    by("queueLineCancel").onclick=()=>{if (!busy) dialog.close();};
    query.value=match.textContent="";first.value=last.value="1";
    const items=getItems(), position=creating ? items.length+1 : items.findIndex(it=>it.id===item.id)+1;
    by("queueLineTarget").textContent="Follow-up "+position+" · "+excerpt(item,items);
    display(lines.page);
    const closed=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    dialog.showModal();
    await closed;
    source.value=gutter.textContent="";
    if (!result) await request("cancelLines");
    return result;
  }
  async function inspect(preview) {
    const dialog=by("queuePreviewDialog"), image=by("queuePreviewImage");
    const textPreview=attachmentTextPreview(by("queuePreviewText"),by("queuePreviewSource"),by("queuePreviewMarkdown"));
    const numbers=by("queuePreviewNumbers");
    numbers.hidden=!preview.startLine;
    numbers.textContent=preview.startLine ? Array.from({length:preview.endLine-preview.startLine+1},(_,i)=>preview.startLine+i).join("\n") : "";
    by("queuePreviewHeading").textContent=preview.name+(preview.startLine ? " · lines "+preview.startLine+"–"+preview.endLine : "");
    by("queuePreviewText").textContent=preview.text || preview.caption || "";
    textPreview(preview.startLine ? "source" : preview.format);
    image.hidden=!preview.image;
    if (preview.image) {image.src=preview.image;image.alt=preview.name;}
    const closed=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    dialog.showModal();
    await closed;
    image.removeAttribute("src");
    by("queuePreviewText").textContent="";
    textPreview();
  }
  async function manageFiles(action,item,attachmentId) {
    if (working) return;
    const creating=!item, generation=scopeGeneration;
    if (creating) {
      if (!state.runningKey || !state.canQueue) return;
      item={id:crypto.randomUUID(),fileScope:fileScope(),kind:"queue",text:currentText(),turnKey:state.runningKey};
    } else item={...item,fileScope:item.fileScope || fileScope()};
    const editor=edit && controls.get(edit.id+":input");
    const cursor=editor && [editor.selectionStart,editor.selectionEnd];
    working=true;
    render(state);
    try {
      let result=await files(item,action,{attachmentId,creating});
      if (result.lines) result=await pickLines(item,result.lines,creating);
      if (!result) return;
      if (result.preview) { if (generation===scopeGeneration) await inspect(result.preview); return; }
      if (result.summary && generation===scopeGeneration) {
        by("status").textContent=result.summary;
        attachmentNotice={id:item.id,text:result.summary};
      }
      if (creating && !result.items.length) return;
      if (generation!==scopeGeneration || (!creating && !getItems().some(other=>other.id===item.id))) {
        if (creating) await files(item,"abandon");
        else if (action==="holdRemoval") await files(item,"commit");
        return;
      }
      if (action==="holdRemoval") {
        removeItem(item);
      } else {
        // An unreadable manifest can leave several references unavailable.
        // Removing or replacing one must never silently omit the others.
        const available=new Set(result.items.map(ref=>ref.id));
        const missing=(item.attachments || []).filter(ref=>!available.has(ref.id) &&
          !(action==="removeAttachment" && ref.id===attachmentId));
        item.attachments=[...result.items,...missing];
        if (creating) {
          if (!queueWithFiles(item)) {
            await files(item,"abandon");
            by("status").textContent="The follow-up changed while choosing files. Review it and queue again.";
          } else await files(item,"commit");
        } else setItems(getItems().map(other=>other.id===item.id ? {...other,fileScope:item.fileScope,attachments:item.attachments,problem:undefined} : other));
      }
    } catch (error) {if (generation===scopeGeneration) by("status").textContent=error.message;}
    finally {
      working=false;
      render(state);
      if (!creating && generation===scopeGeneration && document.activeElement===document.body && getItems().some(other=>other.id===item.id)) {
        const target=action==="attachmentPreview" ? "preview-"+attachmentId : action==="removeAttachment" ? "files" : "attach-menu";
        focus(item.id,target);
      }
      if (cursor && edit?.id===item.id && generation===scopeGeneration) {
        const input=controls.get(item.id+":input");
        input?.focus(); input?.setSelectionRange(...cursor);
      }
      continueQueue();
    }
  }
  for (const [id,type] of pickers) by(id).onclick=()=>manageFiles(type);
  function releaseRemoval({item},restore=false) {
    const generation=scopeGeneration;
    if (item.attachments?.length) void files(item,restore ? "commit" : "abandon").catch(error=>{
      if (generation===scopeGeneration) by("status").textContent=error.message;
    });
  }
  function clearRemovals() {
    for (const entry of removals.splice(0)) releaseRemoval(entry);
    showRemoval();
  }
  function showRemoval() {
    clearTimeout(removalTimer);
    undo.onblur=null;
    const entry=removals.at(-1);
    removed.hidden=!entry;
    if (!entry) return;
    const count=entry.item.attachments?.length || 0;
    by("removedFollowupStatus").textContent="Removed #"+entry.position+" · "+entry.label+
      (count ? " · "+count+(count===1 ? " file" : " files") : "")+
      (removals.length>1 ? " · "+removals.length+" recoverable" : "");
    removalTimer=setTimeout(()=>{
      if (document.activeElement===undo) undo.onblur=clearRemovals;
      else clearRemovals();
    },30000);
  }
  function removeItem(item) {
    const items=getItems(), index=items.findIndex(other=>other.id===item.id);
    if (removals.length>=10) releaseRemoval(removals.shift());
    // Earlier turns may dispatch while Undo is available. Anchor the gap to
    // its next row, or to the remaining predecessors if it was the last row.
    removals.push({item,nextId:items[index+1]?.id,before:items.slice(0,index).map(other=>other.id),
      position:index+1,label:excerpt(item,items)});
    expanded=expandedFiles=undefined;
    if (attachmentNotice?.id===item.id && by("status").textContent===attachmentNotice.text)
      by("status").textContent="";
    showRemoval();
    setItems(items.filter(other=>other.id!==item.id));
    const next=items[index+1] || items[index-1];
    // Let manageFiles re-enable the adjacent row before returning focus.
    if (next) queueMicrotask(()=>focus(next.id,"summary"));
    else by("prompt").focus();
  }
  undo.onclick=()=>{
    if (!removals.length || undo.disabled) return;
    const {item,nextId,before}=removals.at(-1), items=getItems().slice();
    const next=items.findIndex(other=>other.id===nextId);
    const index=next<0 ? items.findLastIndex(other=>before.includes(other.id))+1 : next;
    // Undo must never dispatch a message, even if the running turn has ended.
    setPaused(true);
    releaseRemoval(removals.pop(),true);
    showRemoval();
    items.splice(index,0,item);
    expanded=item.id;
    setItems(items);
    focus(item.id,"summary");
  };
  function setPaused(next) {
    paused = next;
    store(".queuePaused",paused ? "1" : "");
  }
  function focus(id,action) {
    const target = controls.get(id+":"+action);
    (target && !target.disabled ? target : controls.get(id+":summary"))?.focus();
  }
  toggle.onclick = () => {
    if (edit) return;
    if (paused || state.held) { setPaused(false); resume(); }
    else { setPaused(true); render(state); }
  };
  function action(id,name,label,click) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.onclick = click;
    control.dataset.queueId = id;
    control.dataset.queueAction = name;
    controls.set(id+":"+name,control);
    return control;
  }
  function startEdit(item) {
    // Saving a correction must never dispatch it because the active turn happened to finish.
    setPaused(true);
    edit = {id:item.id,text:item.text};
    store(".queueEdit",JSON.stringify(edit));
    render(state);
    focus(item.id,"input");
  }
  function finishEdit(save) {
    const {id,text} = edit;
    if (save && (!text.trim() || text.length>200000)) return;
    const original=getItems().find(item=>item.id===id);
    discardedEdit=!save && original && text!==original.text ? {...edit,original:original.text} : undefined;
    edit = undefined;
    store(".queueEdit","");
    if (save) setItems(getItems().map(item => item.id === id ? {...item,text} : item));
    else render(state);
    focus(id,"edit");
  }
  by("recoverQueueEdit").onclick=()=>{
    if (edit || !discardedEdit) return;
    const item=getItems().find(item=>item.id===discardedEdit.id);
    if (!item || item.text!==discardedEdit.original) return;
    expanded=item.id;
    const text=discardedEdit.text;
    discardedEdit=undefined;
    startEdit({...item,text});
  };
  function liveSteering(item) {
    return !!state.runningKey && item.kind === "steer" && item.turnKey === state.runningKey;
  }
  function move(item,delta) {
    const items = getItems().slice(), from = items.indexOf(item);
    let to = from+delta;
    while (items[to] && liveSteering(items[to])) to += delta;
    if (from < 0 || !items[to]) return;
    [items[from],items[to]] = [items[to],items[from]];
    setItems(items);
    focus(item.id,delta < 0 ? "up" : "down");
  }
  function render(next) {
    state = next;
    const {revision,busy,held,runningKey,canSend,canQueue} = state;
    const availableScope=fileScope();
    const signature = [revision,busy,held,runningKey,canSend,canQueue,availableScope,paused,expanded,expandedFiles,edit?.id,working];
    if (lastRender?.every((value,i) => value === signature[i])) return;
    lastRender = signature;
    for (const [id,ordinary] of pickers) {
      by(id).hidden=!runningKey;
      by(id).disabled=!canQueue || working || !availableScope;
      by(id).title=canQueue ? "Choose attachments for this follow-up" : "Enter a follow-up message first";
      by(ordinary).hidden=!!runningKey;
    }
    const items = getItems();
    by("recoverQueueEdit").hidden=!!edit || !discardedEdit || !items.some(item=>item.id===discardedEdit.id && item.text===discardedEdit.original);
    undo.disabled=!!edit || working || items.length>=20;
    undo.title=items.length>=20 ? "The queue is full" : "Restore the follow-up and pause automatic sending";
    const oldFocus = document.activeElement;
    const cursor = oldFocus?.dataset?.queueAction === "input" ? [oldFocus.selectionStart,oldFocus.selectionEnd] : undefined;
    controls.clear();
    if (!edit) by("send").removeAttribute("aria-label");
    header.hidden = list.hidden = !items.length;
    const manual = paused || held;
    by("followupQueueCount").textContent = String(items.length);
    by("followupQueueState").textContent = paused ? "Paused" : held ? "Held" : "Automatic";
    toggle.textContent = manual ? "Resume queue" : "Pause queue";
    toggle.disabled = !!edit || working || !canSend && !busy;
    toggle.title = edit ? "Save or cancel the edit before resuming" : toggle.textContent;
    const queued = items.filter(item => !liveSteering(item));
    const rows = items.map((item,index) => {
      const li = document.createElement("li"), open = expanded === item.id, editing = edit?.id === item.id;
      const liveSteer = liveSteering(item);
      const summary = action(item.id,"summary","",() => {
        if (edit) return;
        expanded = open ? undefined : item.id;
        expandedFiles = undefined;
        render(state);
        focus(item.id,"summary");
      });
      summary.className = editing ? "queue-summary queue-editing" : "queue-summary";
      summary.disabled = !!edit;
      summary.setAttribute("aria-expanded",String(open));
      const position = document.createElement("span"), text = document.createElement("span");
      position.className = "queue-position";
      position.textContent = String(index+1);
      text.className = "queue-preview";
      text.textContent = (liveSteer ? "Steering pending · " : "") + item.text;
      summary.append(position,text);
      const short=excerpt(item,items);
      if (!open && short.startsWith("…")) {
        const distinction=document.createElement("span");
        distinction.className="queue-difference"; distinction.textContent=short;
        summary.append(distinction);
      }
      summary.title=item.text;
      li.append(summary);
      const duplicate=items.findIndex((other,i)=>i<index && other.text===item.text && sameFiles(other,item));
      if (duplicate>=0) {
        const badge=document.createElement("small");
        badge.className="queue-duplicate";badge.textContent="Same as #"+(duplicate+1)+" · both queued";
        li.append(badge);
      }
      if (item.attachments?.length) {
        const label=item.attachments.length+(item.attachments.length===1 ? " file" : " files");
        const count=action(item.id,"files",label,()=>{
          expandedFiles=expandedFiles===item.id ? undefined : item.id;
          expanded=item.id;
          render(state);
          focus(item.id,"files");
        });
        count.className="queue-file-count";
        count.disabled=!!edit || liveSteer;
        count.title="Show or hide attached files";
        count.setAttribute("aria-expanded",String(expandedFiles===item.id && open && !editing));
        li.append(count);
      }
      if (item.problem) {
        const note=document.createElement("small");
        note.className="queue-problem";
        note.textContent=item.problem;
        li.append(note);
      }
      if (!open) return li;
      const actions = document.createElement("div");
      actions.className = "queue-row-actions";
      if (editing) {
        const input = document.createElement("textarea");
        input.className = "queue-editor";
        input.setAttribute("aria-label","Edit queued follow-up");
        input.rows = 3; input.maxLength = 200000; input.value = edit.text;
        input.dataset.queueId = item.id; input.dataset.queueAction = "input";
        controls.set(item.id+":input",input);
        const save = action(item.id,"save","Save",() => finishEdit(true));
        save.setAttribute("aria-label","Save");
        save.setAttribute("aria-keyshortcuts","Control+Enter");
        const shortcut=document.createElement("kbd");
        shortcut.textContent="Ctrl+Enter";save.append(" ",shortcut);
        input.onfocus=()=>by("send").setAttribute("aria-label","Send current draft");
        input.onblur=()=>by("send").removeAttribute("aria-label");
        let selection,pasted;
        input.onpaste=event=>{pasted=event.clipboardData?.getData("text/plain");};
        input.onbeforeinput=()=>{selection=[input.selectionStart,input.selectionEnd];};
        function validate() {
          save.disabled = !edit.text.trim() || edit.text.length>200000;
          save.title=edit.text.length>200000 ? "Shorten this follow-up to 200,000 characters." : "";
        }
        validate();
        input.oninput = () => {
          edit.text = editedQueueText(edit.text,input.value,selection,pasted);
          selection=pasted=undefined;
          store(".queueEdit",JSON.stringify(edit));
          validate();
        };
        input.onkeydown = event => {
          if (event.key === "Escape" || event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            finishEdit(event.key === "Enter");
          }
        };
        li.append(input);
        if (item.attachments?.length) {
          const files=document.createElement("div");
          files.className="queue-files";
          for (const ref of item.attachments) {
            const preview=action(item.id,"preview-"+ref.id,ref.label,()=>manageFiles("attachmentPreview",item,ref.id));
            preview.setAttribute("aria-label","Preview "+ref.label); files.append(preview);
          }
          li.append(files);
        }
        actions.append(save,action(item.id,"cancel","Cancel",() => finishEdit(false)));
      } else if (!liveSteer) {
        if (item.attachments?.length && expandedFiles===item.id) {
          const files=document.createElement("div");
          files.className="queue-files";
          for (const ref of item.attachments) {
            const chip=document.createElement("div");
            chip.className="queue-file";
            const preview=action(item.id,"preview-"+ref.id,ref.label,()=>manageFiles("attachmentPreview",item,ref.id));
            const remove=action(item.id,"remove-"+ref.id,"×",()=>manageFiles("removeAttachment",item,ref.id));
            preview.setAttribute("aria-label","Preview "+ref.label);
            remove.setAttribute("aria-label","Remove "+ref.label);
            remove.title="Remove only "+ref.label+" from this follow-up";
            chip.append(preview,remove);
            files.append(chip);
          }
          li.append(files);
        }
        const rank = queued.indexOf(item);
        const up = action(item.id,"up","↑",() => move(item,-1));
        const down = action(item.id,"down","↓",() => move(item,1));
        up.setAttribute("aria-label",up.title="Move up");
        down.setAttribute("aria-label",down.title="Move down");
        up.disabled = rank <= 0; down.disabled = rank < 0 || rank === queued.length-1;
        const change = action(item.id,"edit","Edit",() => startEdit(item));
        change.title = "Edit follow-up and pause automatic sending";
        actions.append(change,up,down);
        if (queued.length>1) {
          const destination=document.createElement("select");
          destination.setAttribute("aria-label","Move follow-up to position");
          destination.add(new Option("Move to…",""));
          queued.forEach((entry,i)=>{
            const option=new Option(i===0 ? "First" : i===queued.length-1 ? "Last" : "Position "+(i+1),String(i+1));
            option.disabled=entry===item;destination.add(option);
          });
          destination.disabled=working;
          destination.onchange=()=>{
            if (!destination.value || working || edit) return;
            const ordered=queued.slice();ordered.splice(rank,1);ordered.splice(Number(destination.value)-1,0,item);
            setItems(items.map(row=>liveSteering(row) ? row : ordered.shift()));
            focus(item.id,"summary");
            by("queueMovement").textContent="Moved to position "+(getItems().indexOf(item)+1);
          };
          actions.append(destination);
        }
        const menu=document.createElement("div"), attach=action(item.id,"attach-menu","Attach ▾");
        attach.setAttribute("aria-label","Attach to follow-up");
        menu.className="queue-attach-menu workbench-menu";
        menu.popover="auto";
        menu.setAttribute("role","group");
        menu.setAttribute("aria-label","Attach to follow-up");
        attach.popoverTargetElement=menu;
        for (const [,type,label] of pickers) menu.append(action(item.id,type,label,()=>{
          menu.hidePopover();
          void manageFiles(type,item);
        }));
        actions.append(attach,menu);
        if (index === 0 && !busy && canSend) actions.append(action(item.id,"send","Send next",sendNext));
        const remove=action(item.id,"remove","Remove follow-up",() => {
          if (item.attachments?.length) return manageFiles("holdRemoval",item);
          removeItem(item);
        });
        remove.setAttribute("aria-label",remove.title="Remove follow-up");
        actions.append(remove);
      }
      if (actions.childElementCount) li.append(actions);
      if (working) for (const control of controls.values()) control.disabled=true;
      return li;
    });
    list.replaceChildren(...rows);
    if (oldFocus?.dataset?.queueId) {
      focus(oldFocus.dataset.queueId,oldFocus.dataset.queueAction);
      if (cursor && edit) controls.get(edit.id+":input")?.setSelectionRange(...cursor);
    }
  }
  return {selectScope,render,get paused(){return paused;},get editing(){return !!edit || working;}};
}
