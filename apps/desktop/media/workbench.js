function showDesktopConfirmation(status, text, kind) {
  // Expire only this notice. A newer error or confirmation must survive its timer.
  const notice = document.createElement("span");
  if (kind) notice.className = kind+"-confirmation";
  notice.textContent = text;
  status.replaceChildren(notice);
  setTimeout(() => notice.remove(), 3500);
}

function createImagePaste(by, updateSend) {
  const prompt = by("prompt"), status = by("status");
  let conversationKey, pending = false;
  const formats = new Map([["image/png","png"], ["image/jpeg","jpg"], ["image/webp","webp"]]);
  window.codefactory.onMessage(message => {
    if (message.type === "clear") conversationKey = undefined;
    if (message.type === "location" || message.type === "running") conversationKey = message.conversationKey;
  });
  const composer = by("composer");
  composer.addEventListener("dragover", event => {
    if (event.dataTransfer.types.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = pending || !by("cancel").disabled || !by("promptRecall").hidden ? "none" : "copy";
    }
  });
  composer.addEventListener("drop", async event => {
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    event.preventDefault();
    if (!by("promptRecall").hidden) {status.textContent="Return to your draft to attach files.";return;}
    if (pending || !conversationKey || !by("cancel").disabled) {
      status.textContent = "Wait a moment, then drop the files again.";
      return;
    }
    const key = conversationKey;
    pending = true;
    updateSend();
    try { await window.codefactory.dropFiles(files,key); }
    catch (error) {
      if (conversationKey === key) status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:drop-files': Error: /,"");
    } finally { pending = false; updateSend(); }
  });
  prompt.addEventListener("paste", async event => {
    const data = event.clipboardData;
    const files = Array.from(data?.files || []).filter(file => file.type.startsWith("image/"));
    if (!files.length) return;
    // Let the textarea insert any accompanying plain text normally.
    if (!data.getData("text/plain")) event.preventDefault();
    if (!by("promptRecall").hidden) {status.textContent="Return to your draft to attach images.";return;}
    if (!conversationKey || !by("cancel").disabled || pending) {
      status.textContent = "Wait a moment, then paste the image again.";
      return;
    }
    const key = conversationKey;
    pending = true;
    updateSend();
    try {
      if (files.length > 8) throw Error("Paste up to eight images at a time.");
      if (files.some(file => !formats.has(file.type))) throw Error("Paste a static PNG, JPEG or WebP image.");
      if (files.some(file => file.size > 4*1024*1024)) throw Error("Choose an image of up to 4 MiB.");
      if (files.reduce((sum,file) => sum + file.size,0) > 8*1024*1024) throw Error("The attached images exceed 8 MiB.");
      const images = await Promise.all(files.map(async file => {
        const extension = formats.get(file.type);
        const name = file.name || "Pasted image";
        const suffix = name.split(".").pop().toLowerCase();
        const matches = name.includes(".") && (suffix === extension || extension === "jpg" && suffix === "jpeg");
        return {name:matches ? name : name+"."+extension, bytes:new Uint8Array(await file.arrayBuffer())};
      }));
      if (key !== conversationKey) return;
      await window.codefactory.pasteImages({conversationKey:key, images});
      if (key === conversationKey) showDesktopConfirmation(status, files.length === 1 ? "Image attached." : files.length + " images attached.","attachment");
    } catch (error) {
      if (key === conversationKey) status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:paste-images': Error: /, "");
    } finally {
      pending = false;
      updateSend();
    }
  });
  return () => pending;
}

function createDesktopPlanReader(source) {
  const article = document.createElement("article");
  const progress = document.getElementById("planProgress");
  article.id = "planDocument";
  article.className = "reply-markdown";
  article.setAttribute("aria-label", "Saved plan");
  article.hidden = true;
  source.closest('#planOriginal').after(article);
  return visible => {
    article.hidden = !visible;
    progress.hidden = true;
    if (visible) {
      article.replaceChildren();
      markdownReply(article, {headingOffset:2}).append(source.textContent, true);
      const tasks = article.querySelectorAll(".reply-task > input[type=checkbox]");
      if (tasks.length) {
        const complete = Array.from(tasks).filter(task => task.checked).length;
        const bar = progress.querySelector("progress");
        bar.max = tasks.length;
        bar.value = complete;
        progress.querySelector("span").textContent = complete + " of " + tasks.length + " complete";
        progress.hidden = false;
      }
      article.parentElement.scrollTop = 0;
    }
  };
}

function memoryOriginLabel(origin) {
  if (!origin) return "Handwritten";
  return ["Learned "+(origin.kind || "note"),origin.folder,origin.edited && "Edited"].filter(Boolean).join(" · ");
}

function createDesktopMemoryBrowser(by, describeNote) {
  const dialog = by("memoryDialog");
  const levels = by("memoryLevels");
  dialog.replaceChildren(by("desktopMemoryLayout").content);
  by("desktopMemoryLevels").replaceWith(levels);
  const settings = by("memorySettings"), short = matchMedia("(max-height: 650px)");
  function fitSettings() {
    settings.open = !short.matches || levels.contains(document.activeElement);
  }
  fitSettings();
  dialog.addEventListener("beforetoggle", event => { if (event.newState === "open") fitSettings(); });
  short.addEventListener("change", fitSettings);
  const picker = by("memoryList"), rows = by("memoryRows"), newNote = by("memoryNew");
  const query = by("memoryQuery"), filter = by("memoryFilter"), reset = by("memoryReset");
  const originFilter = by("memoryOriginFilter");
  reset.onclick = () => {
    query.value = filter.value = originFilter.value = "";
    query.dispatchEvent(new Event("input"));
    (query.hidden ? newNote : query).focus();
  };
  const buttons = new Map(), compact = matchMedia("(max-width: 700px)");
  const headings = new Map(), editor=by("memoryText");
  const pattern=terms=>terms.length ? new RegExp([...terms].sort((a,b)=>b.length-a.length).map(RegExp.escape).join("|"),"giu") : null;
  let hits=[], index=-1, notePosition="";
  function showPosition() {
    by("memoryInlineSearch").value=query.value;
    by("memoryPosition").textContent=notePosition+(index<0?"":(index+1)+" of ")+hits.length+
      (hits.length===1?" occurrence":" occurrences")+" in this note";
    by("memoryPrevious").hidden=hits.length<=1;
    by("memoryNext").hidden=!hits.length;
    by("memoryNext").textContent=hits.length===1 ? "Go to match" : "Next match";
  }
  function navigate(step) {
    if (!hits.length) return;
    index=index<0 ? (step<0 ? hits.length-1 : 0) : (index+step+hits.length)%hits.length;
    const hit=hits[index];
    editor.focus();
    editor.setSelectionRange(hit.index,hit.index+hit[0].length);
    // Reveal the range without rewriting the value or changing the browser undo stack.
    const copy=editor.cloneNode();
    copy.removeAttribute("id");
    const style=getComputedStyle(editor);
    Object.assign(copy.style,{position:"fixed",visibility:"hidden",font:style.font,width:editor.clientWidth+"px",
      lineHeight:style.lineHeight,boxSizing:"border-box",padding:style.padding,height:"0",minHeight:"0",border:"none"});
    document.body.append(copy);
    copy.value=editor.value.slice(0,hit.index+hit[0].length);
    editor.scrollTop=Math.max(0,copy.scrollHeight-editor.clientHeight/2);
    copy.remove();
    showPosition();
  }
  by("memoryInlineSearch").oninput=event=>{
    query.value=event.target.value;
    query.dispatchEvent(new Event("input"));
  };
  by("memoryPrevious").onclick=()=>navigate(-1);
  by("memoryNext").onclick=()=>navigate(1);
  function choose(id) {
    picker.value = id;
    picker.dispatchEvent(new Event("change"));
    dialog.dataset.memoryView = "edit";
    by("memoryText").focus();
  }
  function browse(focus) {
    dialog.dataset.memoryView = "list";
    if (focus) (buttons.get(picker.value) || (choices.hidden ? newNote : personal)).focus();
  }
  newNote.onclick = () => choose("");
  const choices=by("memoryChoices"), personal=by("memoryPersonal"), project=by("memoryProjectDraft");
  function startNote(value) {
    choose("");
    const scope=by("memoryScope");
    scope.value=value;
    scope.dispatchEvent(new Event("change"));
  }
  personal.onclick=()=>startNote("user");
  project.onclick=()=>startNote(project.value);
  by("memoryBack").onclick = () => browse(true);
  compact.addEventListener("change", () => {
    if (dialog.open && compact.matches && by("memoryEditor").contains(document.activeElement))
      dialog.dataset.memoryView = "edit";
  });
  function updateRow(button, id) {
    const note = describeNote(id);
    const preview = button.firstElementChild;
    preview.replaceChildren();
    appendSearchHighlights(preview,note.preview,pattern(note.terms));
    const excerpt=button.children[1], group=headings.get(note.preview.slice(0,44)) || [];
    const other=group.find(entry=>entry.id!==id && entry.body!==note.body);
    let detail=note.excerpt;
    if (other) {
      let pos=0;
      while (pos<note.body.length && note.body[pos]===other.body[pos]) pos++;
      const from=Math.max(0,pos-12);
      if (pos<note.preview.length || !detail) detail=(from ? "…" : "")+note.body.slice(from,from+95);
    }
    excerpt.hidden=!detail || group.length<2;
    excerpt.textContent=excerpt.hidden ? "" : detail;
    const mode = document.createElement("b");
    mode.textContent = note.applyMode === "always" ? "Always" : "When relevant";
    button.lastElementChild.replaceChildren(note.scope+" · ",mode,note.dirty ? " · Unsaved" : "",note.outside ? " · Outside search" : "",
      document.createElement("br"),memoryOriginLabel(note.origin));
  }
  function render() {
    const enabled = by("memoryEnabled").checked, learning = by("memoryLearning");
    const turns=by("memoryTurnLearning").checked;
    const source=turns && learning.checked ? "Learning from turns and errors" :
      turns ? "Learning from turns · Error learning off" :
      learning.checked ? "Learning from errors · Turn learning off" : "Turn and error learning off";
    const state=by("memorySettingsState");
    state.textContent=enabled ? "Memory on" : "Memory off";
    state.dataset.enabled=String(enabled);
    by("memoryLearningScope").textContent=enabled && !learning.disabled ? source : "";
    rows.replaceChildren();
    buttons.clear();
    headings.clear();
    for (const option of picker.options) {
      if (!option.value) continue;
      const {preview,body}=describeNote(option.value), prefix=preview.slice(0,44);
      if (!headings.has(prefix)) headings.set(prefix,[]);
      headings.get(prefix).push({id:option.value,body});
    }
    for (const option of picker.options) {
      if (!option.value) continue;
      const id = option.value, item = document.createElement("li"), button = document.createElement("button");
      button.type = "button";
      button.dataset.noteId = id;
      button.append(document.createElement("span"), document.createElement("small"),document.createElement("small"));
      updateRow(button, id);
      button.onclick = () => choose(id);
      item.append(button);
      rows.append(item);
      buttons.set(id, button);
    }
    // The shared picker keeps a New note option during loading and filtering.
    const matches = by("memoryMatches"), intro = by("memoryIntro");
    const noResults = !matches.hidden && !Array.from(buttons.keys()).some(id=>!describeNote(id).outside);
    const empty = noResults && !query.value.trim() && !filter.value && !originFilter.value;
    query.hidden = filter.hidden = originFilter.hidden = empty;
    intro.hidden = !empty;
    const options=Array.from(by("memoryScope").options);
    personal.querySelector("small").textContent=options.find(option=>option.value==="user")?.textContent || "All projects";
    const target=options.find(option=>option.value==="project") || options.find(option=>option.value==="workspace");
    project.hidden=!target;
    if (target) {
      project.value=target.value;
      project.querySelector("span").textContent=target.value==="project" ? "Add project note" : "Add folder note";
      project.querySelector("small").textContent=target.textContent;
    }
    reset.hidden = !noResults || empty;
    by("memoryListHeading").textContent = empty ? "No saved notes" : "Saved notes";
    if (empty) {
      matches.hidden = true;
      intro.textContent = by("memoryScope").options.length > 1
        ? "Save a preference for all your chats or a note just for this project."
        : "Save a preference to use across your chats.";
    }
  }
  function select() {
    const id = picker.value;
    for (const button of buttons.values()) button.removeAttribute("aria-current");
    const active = buttons.get(id);
    if (active) active.setAttribute("aria-current", "true");
    by("memoryEditorHeading").textContent = id ? describeNote(id).scope + " note" : "New note";
    by("memoryScopeField").hidden = !!id;
    by("memoryRemove").hidden = !id;
  }
  function draft() {
    const re=pattern(describeNote(picker.value).terms);
    hits=re ? Array.from(editor.value.matchAll(re)) : [];
    index=-1;
    const matching=[...buttons.keys()].filter(id=>!describeNote(id).outside);
    const pos=matching.indexOf(picker.value);
    notePosition=pos<0?"":"Note "+(pos+1)+" of "+matching.length+" · ";
    const others=!!re && matching.length>(pos<0 ? 0 : 1);
    by("memoryFind").hidden=!re && document.activeElement!==by("memoryInlineSearch");
    for (const [id,step] of [["memoryPriorNote",-1],["memoryNextNote",1]]) {
      const control=by(id);
      control.hidden=!others;
      control.onclick=()=>{
        choose(matching[pos<0 ? (step>0 ? 0 : matching.length-1) : (pos+step+matching.length)%matching.length]);
        navigate(step);
      };
    }
    by("memoryPrevious").hidden=by("memoryNext").hidden=!hits.length;
    const matches=by("memoryMatches");
    if (re) matches.textContent=matching.length ? matching.length+" matching "+(matching.length===1 ? "note" : "notes") : "No matching notes.";
    showPosition();
    const active = buttons.get(picker.value);
    if (active) updateRow(active, picker.value);
    const dirty=describeNote("").dirty;
    choices.hidden=dirty || by("memoryIntro").hidden;
    newNote.hidden=!choices.hidden;
    newNote.textContent=dirty ? "New note · Unsaved" : "New note";
  }
  return {render,select,draft,browse,choose};
}

function attachmentTextPreview(source,toggle,rendered) {
  function showSource(show) {
    toggle.setAttribute("aria-pressed",String(show));
    source.hidden = !toggle.hidden && !show;
    rendered.hidden = !source.hidden;
    source.parentElement.scrollTo(0,0);
  }
  toggle.onclick = ()=>showSource(source.hidden);
  return function textPreview(format) {
    toggle.hidden = format!=="markdown";
    source.classList.toggle("attachment-prose",format==="prose");
    rendered.replaceChildren();
    if (!toggle.hidden) markdownReply(rendered,{headingOffset:3,interactiveLinks:false}).append(source.textContent,true);
    showSource(false);
  };
}

function draftItemDisclosure(by) {
  const toggle = by("draftItemsToggle"), panel = by("draftItems");
  const attachments = by("attachment"), excerpts = by("pastedText");
  let draft, expanded = false, items = [], largestId, largestShare, fileTokens;
  const info=by("composerInfo"), settings=info.parentElement, header=toggle.parentElement;
  // Measure the actual remainder after the count and live usage controls.
  // Visibility leaves the flex measurement unchanged as the estimate updates.
  const estimate=by("draftFileCost");
  new ResizeObserver(()=>{
    estimate.toggleAttribute("data-clipped",estimate.scrollWidth>estimate.clientWidth);
  }).observe(estimate);
  // Use one set of live budget controls and preserve focus as the side pane changes width.
  function placeUsage() {
    const inline=!toggle.hidden && !expanded && !excerpts.childElementCount &&
      items.every(item=>item.kind!=="selection");
    const parent=inline ? header : settings;
    if (info.parentElement!==parent) parent.moveBefore(info,null);
  }
  function render() {
    const total = items.length, pastes = excerpts.childElementCount;
    const selections = items.filter(item=>item.kind==="selection");
    const files = total-selections.length;
    let summary = selections.length && selections.length+(selections.length===1 ? " excerpt" : " excerpts");
    // Search batches retain source paths. Manual selections may only have display names.
    if (selections.length && selections.every(item=>item.excerpt)) {
      const paths = new Set(selections.map(({excerpt})=>JSON.stringify([excerpt.repository,excerpt.path])));
      summary = paths.size===1 ? selections[0].excerpt.name+" · "+summary : summary+" from "+paths.size+" files";
    }
    // Keep small drafts directly editable and never conceal a required reattachment.
    const grouped = total+pastes >= 3 && !attachments.querySelector('[data-kind="missing"]');
    if (!total && !pastes) expanded = false;
    if (grouped && panel.contains(document.activeElement)) expanded = true;
    const label = [
      files && files+(files===1 ? " file" : " files"),
      summary,
      pastes && pastes+(pastes===1 ? " paste" : " pastes")
    ].filter(Boolean).join(" · ");
    const count = by("draftItemsCount");
    if (count.textContent !== label) count.textContent = label;
    // A name earns space in the summary only when a single file accounts
    // for a majority of all estimated file tokens.
    const names = grouped && files===total && !pastes ? items.map(item=>item.name) : [];
    const largest=names.length && items.find(item=>item.id===largestId);
    by("draftFileNames").textContent=largest?.name || "";
    const others=by("draftFileOthers");
    others.replaceChildren();
    if (largest) {
      const units=document.createElement("span");
      units.textContent=" of file tokens";
      others.append(largestShare,units);
    }
    toggle.setAttribute("aria-describedby","draftFileCost draftFileNames draftFileOthers");
    let cost="";
    if (pastes && (Number.isFinite(fileTokens) || !total)) {
      const pasted=[...excerpts.children].reduce((sum,item)=>sum+Number(item.dataset.tokens || 0),0);
      cost="≈"+((fileTokens || 0)+pasted).toLocaleString()+" tokens · "+(total ? "files + pastes" : "pasted text");
      estimate.textContent="· "+cost;
      estimate.title="Pasted text ≈"+pasted.toLocaleString()+" tokens (4 bytes per token). Excludes conversation history.";
    } else {
      estimate.replaceChildren();
      estimate.removeAttribute("title");
      if (Number.isFinite(fileTokens) && total) {
        const unit=document.createElement("span");
        unit.textContent="file ";
        estimate.append("· ≈"+fileTokens.toLocaleString()+" ",unit,"tokens");
      }
    }
    toggle.title = [label,cost,...names.map(name=>name===largest?.name ? name+" · "+others.textContent : name)].filter(Boolean).join("\n");
    if (largest) toggle.dataset.hint=largest.name+" · "+others.textContent;
    else delete toggle.dataset.hint;
    if (!grouped && document.activeElement===toggle) by("prompt").focus();
    toggle.hidden = !grouped;
    toggle.setAttribute("aria-expanded",String(expanded));
    panel.hidden = grouped && !expanded;
    placeUsage();
  }
  toggle.onclick = () => { expanded = !expanded; render(); };
  // Paste edits, undo and draft restoration rebuild the excerpt rows independently of files.
  new MutationObserver(render).observe(excerpts,{childList:true});
  return {
    update(key,next) {
      if (draft!==key) { draft=key; expanded=false; }
      items=next;
      largestId=fileTokens=undefined;
      render();
    },
    setLargest(tokens,id,share) {
      if (id===largestId && share===largestShare && tokens===fileTokens) return;
      fileTokens=tokens;
      largestId=id;
      largestShare=share;
      render();
    }
  };
}

function attachmentComparison(by) {
  const bar=by("attachmentChanges"), position=by("attachmentChangePosition");
  const previous=by("attachmentChangePrevious"), next=by("attachmentChangeNext");
  const saved=by("attachmentText"), current=by("attachmentCurrentText");
  const oldLines=by("attachmentOldLines"), newLines=by("attachmentNewLines");
  // Keep the copied text byte-for-byte intact, including line endings. There
  // is one marker per change, even on the empty side of an insert or delete.
  function paint(pre,heading,lines,changes,side,tag) {
    let cursor=0, selected;
    const startLine=Number(pre.dataset.startLine || 1);
    const fragment=document.createDocumentFragment();
    function appendLines(parent,first,end) {
      for (let i=first;i<end;i++) {
        const node=document.createElement("span");
        node.className="attachment-diff-line";
        node.dataset.line=String(startLine+i);
        node.textContent=lines[i];
        parent.append(node);
      }
    }
    const markers=changes.map(change=>{
      const start=change[side+"Start"], end=change[side+"End"];
      const mark=document.createElement(tag);
      appendLines(fragment,cursor,start);
      appendLines(mark,start,end);
      fragment.append(mark);
      cursor=end;
      return mark;
    });
    appendLines(fragment,cursor,lines.length);
    pre.replaceChildren(fragment);
    return index=>{
      const change=changes[index], start=change[side+"Start"], end=change[side+"End"];
      const range=start===end ? (start===lines.length ? (pre.dataset.endLine?"End of excerpt":"End of file") : "Before line "+(start+startLine)) :
        end===start+1 ? "Line "+(start+startLine) : "Lines "+(start+startLine)+"–"+(end+startLine-1);
      heading.textContent=" · "+range+(saved.dataset.columns||"");
      selected?.removeAttribute("aria-current");
      selected=markers[index];
      selected.setAttribute("aria-current","true");
      const box=pre.parentElement;
      const top=selected.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop;
      box.scrollTo(0,top-box.clientHeight/3);
    };
  }
  let reveal;
  for (const pre of [saved,current]) pre.addEventListener("attachment-match",event=>{
    reveal?.(pre===saved ? "old" : "new",event.detail);
  });
  return diff=>{
    reveal=undefined;
    bar.hidden=!diff;
    oldLines.textContent=newLines.textContent="";
    previous.onclick=next.onclick=null;
    if (!diff) {
      for (const pre of [saved,current]) if (pre.childElementCount) pre.textContent=pre.textContent;
      return;
    }
    const {changes=[],before,after,notice,grouped}=diff;
    previous.hidden=next.hidden=changes.length<2;
    if (!changes.length) { position.textContent=notice || "No line changes"; return; }
    const showOld=paint(saved,oldLines,before,changes,"old","del");
    const showNew=paint(current,newLines,after,changes,"new","ins");
    const summaries=changes.map((change,i)=>{
      const left=saved.querySelectorAll("del")[i], right=current.querySelectorAll("ins")[i];
      const details=[];
      for (let j=0;j<Math.min(left.children.length,right.children.length);j++) {
        const nodes=[left.children[j],right.children[j]];
        const [a,b]=nodes.map(node=>Array.from(node.textContent));
        let start=0,end=0;
        while (start<a.length && a[start]===b[start]) start++;
        while (end<Math.min(a.length,b.length)-start && a.at(-end-1)===b.at(-end-1)) end++;
        const parts=[a,b].map((chars,index)=>{
          const mark=document.createElement("mark");
          mark.textContent=chars.slice(start,chars.length-end).join("");
          nodes[index].replaceChildren(chars.slice(0,start).join(""),mark,chars.slice(chars.length-end).join(""));
          return mark.textContent.slice(0,40)||"∅";
        });
        const description="Replaced "+parts[0]+" with "+parts[1];
        for (const node of nodes) node.setAttribute("aria-description",description);
        details.push(description);
      }
      return details.length===1 ? " · "+details[0] : "";
    });
    const sum=side=>changes.reduce((total,c)=>total+c[side+"End"]-c[side+"Start"],0);
    const counts=" · −"+sum("old")+" +"+sum("new");
    let index=0;
    function show(i) {
      index=(i+changes.length)%changes.length;
      position.textContent=(grouped ? "Grouped changes" : "Change "+(index+1)+" of "+changes.length)+counts+summaries[index];
      showOld(index);
      showNew(index);
    }
    reveal=(side,{row,pattern,highlight})=>{
      const hit=changes.findIndex(c=>row>=c[side+"Start"] && row<c[side+"End"]);
      const peer=side==="old" ? current : saved;
      let mark;
      if (hit>=0) {
        show(hit);
        mark=peer.querySelector("[aria-current]");
      } else {
        const other=side==="old" ? "new" : "old";
        const last=changes.filter(c=>c[side+"End"]<=row).at(-1);
        const mapped=row+(last ? last[other+"End"]-last[side+"End"] : 0);
        const first=Number(peer.dataset.startLine || 1);
        mark=peer.querySelector('[data-line="'+(first+mapped)+'"]');
        if (!mark) return;
        const oldRow=side==="old" ? row : mapped;
        const newRow=side==="old" ? mapped : row;
        oldLines.textContent=" · Match on line "+(first+oldRow);
        newLines.textContent=" · Match on line "+(first+newRow);
        position.textContent="Match · Attached "+(first+oldRow)+" → Disk "+(first+newRow)+" · Change "+(index+1)+" of "+changes.length;
      }
      const [group]=renderedTextMatches(mark,pattern,"pre",undefined,true);
      if (!group || group.offsets.length!==1) return;
      const range=renderedTextRange(group,group.offsets[0],group.lengths[0]);
      highlight.add(range);
      const box=peer.parentElement, rect=box.getBoundingClientRect(), target=range.getBoundingClientRect();
      box.scrollTop+=target.top-rect.top-(box.clientHeight-target.height)/2;
      if (target.left<rect.left || target.right>rect.right) box.scrollLeft+=target.left-rect.left-50;
      if (hit>=0) position.textContent+=" · Matching lines aligned";
    };
    previous.onclick=()=>show(index-1);
    next.onclick=()=>show(index+1);
    show(0);
  };
}

function attachmentSavings(by) {
  const panel=by("attachmentSavings"), start=by("attachmentStart"), end=by("attachmentEnd");
  const output=by("attachmentProjection");
  const repair=by("repairAttachmentRange"), jump=by("jumpAttachmentRange"), combine=by("combineRanges");
  const offer=by("combineRangesLabel");
  jump.onclick=()=>{
    const height=Number.parseFloat(getComputedStyle(pre).lineHeight);
    const line=start.valueAsNumber-Number(start.min);
    if (Number.isFinite(line) && height) box.scrollTop=Math.max(0,(line-1)*height);
    box.scrollIntoView({block:"nearest"});
  };
  combine.onchange=()=>start.oninput?.();
  // Match the request meter's four serialized UTF-8 bytes per token. Only
  // compare the text. Reattaching as a selection may change the heading.
  const encoder=new TextEncoder();
  const tokens=text=>Math.ceil((encoder.encode(JSON.stringify(text)).length-2)/4);
  const excerpt=by("attachmentExcerpt"), apply=by("applyAttachmentLines");
  const toggle=by("toggleAttachmentExcerpt"), pre=by("attachmentText"), box=pre.parentElement;
  const selection=by("useAttachmentSelection"), join=by("matchExcerpt"), padding=by("matchContext");
  let span;
  toggle.onclick=()=>{
    excerpt.hidden=!excerpt.hidden;
    toggle.setAttribute("aria-expanded",String(!excerpt.hidden));
    start.oninput?.();
  };
  panel.ontoggle=()=>{
    box.classList.toggle("trimming",panel.open);
  };
  document.addEventListener("selectionchange",()=>{
    const sel=getSelection();
    if (!sel?.rangeCount || !panel.open || sel.isCollapsed || !pre.contains(sel.anchorNode) || !pre.contains(sel.focusNode)) {
      if (document.activeElement!==selection) selection.hidden=true;
      return;
    }
    const range=sel.getRangeAt(0), prefix=range.cloneRange();
    prefix.selectNodeContents(pre);
    prefix.setEnd(range.startContainer,range.startOffset);
    const breaks=text=>(text.match(/\r\n?|\n/g) || []).length;
    const a=Number(start.min)+breaks(prefix.toString());
    span=[a,a+breaks(range.toString().replace(/(?:\r\n?|\n)$/,""))];
    selection.hidden=false;
  });
  selection.onmousedown=e=>e.preventDefault();
  selection.onclick=()=>{
    if (!span) return;
    [start.value,end.value]=span;
    start.oninput();
    getSelection().removeAllRanges();
    selection.hidden=true;
    start.focus();
  };
  by("useAttachmentMatch").onclick=()=>{
    if (!padding.reportValidity() || !start.oninput) return;
    const line=Number(join.dataset.line), extra=padding.valueAsNumber || 0;
    start.value=join.dataset.headingStart || Math.max(Number(start.min),line-extra);
    end.value=join.dataset.headingEnd || Math.min(Number(end.max),line+extra);
    panel.open=true;
    start.oninput();
    requestAnimationFrame(()=>{
      const [hit]=CSS.highlights.get("attachment-current") || [];
      if (hit) box.scrollTop+=hit.getBoundingClientRect().top-box.getBoundingClientRect().top-
        (box.clientHeight-hit.getBoundingClientRect().height)/2;
    });
  };
  const remembered=new Map();
  let remember;
  const pending=by("pendingTrim"), query=by("attachmentQuery");
  function refresh(format,location,canTrim) {
    remember?.();
    remember=undefined;
    pending.hidden=true;
    box.classList.remove("trimming");
    selection.hidden=join.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    span=undefined;
    panel.hidden=true;
    panel.open=false;
    apply.hidden=!canTrim;
    combine.checked=false;
    offer.hidden=jump.hidden=repair.hidden=true;
    excerpt.hidden=true;
    excerpt.textContent="";
    start.oninput=end.oninput=null;
    if (!format || !canTrim) return;
    const text=by("attachmentText").textContent;
    const lines=text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
    if (lines.length<2) return;
    const first=location?.startLine ?? 1, last=first+lines.length-1;
    start.value=start.min=end.min=first;
    end.value=end.max=start.max=last;
    const full=tokens(text), keep=by("keepAttachmentRange"), tray=by("keptAttachmentRanges");
    let keptRanges=[], editing;
    const cancel=by("cancelRangeAdjustment"), jumps=by("excerptJumps"), legend=by("rangeLegend");
    cancel.hidden=jumps.hidden=legend.hidden=true;
    keep.textContent="Keep range";
    function finishEdit(updated) {
      const {ranges,previous}=editing;
      editing=undefined;
      keep.textContent="Keep range";
      cancel.hidden=true;
      [start.value,end.value]=previous;
      displayKept(updated || ranges);
      start.oninput();
      start.focus();
    }
    cancel.onclick=()=>finishEdit();
    function displayKept(ranges) {
      keptRanges=ranges;
      tray.hidden=!ranges.length;
      tray.replaceChildren(...ranges.map(([a,b],i)=>{
        const remove=document.createElement("button"), edit=document.createElement("button"), group=document.createElement("span");
        const label=a+"–"+b;
        remove.type=edit.type="button";
        remove.className=edit.className="side-small";
        edit.textContent="Edit "+label;
        remove.textContent="×";
        remove.setAttribute("aria-label",remove.title="Remove lines "+label);
        const others=()=>ranges.filter((_,n)=>n!==i);
        edit.disabled=remove.disabled=!!editing;
        remove.onclick=()=>{displayKept(others());start.oninput();};
        edit.onclick=()=>{
          editing={ranges,previous:[start.value,end.value]};
          displayKept(others());
          start.value=a;end.value=b;
          keep.textContent="Update range";
          cancel.hidden=false;
          start.oninput();
          start.focus();
        };
        group.append(edit,remove);
        return group;
      }));
    }
    const id=by("pendingAttachments").value;
    const saved=remembered.get(id);
    pending.hidden=!saved?.closed;
    displayKept(saved?.ranges || []);
    if (saved) {
      start.value=saved.start;
      end.value=saved.end;
      combine.checked=saved.combine;
      panel.open=saved.open;
    }
    remember=()=>{
      const closed=!by("attachmentsDialog").open;
      if (closed && !keptRanges.length && start.valueAsNumber===first && end.valueAsNumber===last) return remembered.delete(id);
      remembered.set(id,{ranges:editing?.ranges || keptRanges,start:editing?.previous[0] ?? start.value,end:editing?.previous[1] ?? end.value,combine:combine.checked,open:panel.open,
        closed,query:query.value,context:padding.value});
    };
    by("resumeTrim").onclick=()=>{
      panel.open=true;
      if (saved?.query) {
        if (by("attachmentFind").hidden) by("attachmentFindToggle").click();
        query.value=saved.query;
        padding.value=saved.context;
        query.dispatchEvent(new Event("input"));
        query.focus();
      } else start.focus();
    };
    by("resetTrim").onclick=()=>{
      remembered.delete(id);
      if (editing) finishEdit();
      pending.hidden=true;
      start.value=first;
      end.value=last;
      combine.checked=false;
      displayKept([]);
      start.oninput();
      if (!by("attachmentFind").hidden) by("attachmentFindClose").click();
      start.focus();
    };
    keep.onclick=()=>{
      if (editing) return finishEdit(JSON.parse(panel.dataset.ranges));
      displayKept(JSON.parse(panel.dataset.ranges));
      start.oninput();
      (by("attachmentFind").hidden ? start : by("attachmentQuery")).select();
    };
    start.oninput=end.oninput=()=>{
      const a=start.valueAsNumber, b=end.valueAsNumber;
      toggle.disabled=apply.disabled=keep.disabled=true;
      apply.textContent="Apply selected lines";
      repair.hidden=jump.hidden=offer.hidden=true;
      box.style.removeProperty("--range-tints");
      jumps.hidden=legend.hidden=true;
      excerpt.hidden=true;
      if (!Number.isInteger(a) || !Number.isInteger(b) || a<first || b>last || a>b) {
        output.textContent="Choose a range within lines "+first+"–"+last+".";
        if (Number.isInteger(a) && Number.isInteger(b)) {
          const clamp=n=>Math.min(last,Math.max(first,n));
          const lo=clamp(Math.min(a,b)), hi=clamp(Math.max(a,b));
          repair.hidden=false;
          const reversed=a>b && b>=first && a<=last;
          if (reversed) output.textContent="Start follows end.";
          repair.textContent=(reversed ? "Swap to " : "Use lines ")+lo+"–"+hi;
          repair.onclick=()=>{start.value=lo;end.value=hi;start.oninput();start.focus();};
        }
        return;
      }
      // Overlaps and touching intervals consume one slot, keeping original line numbers.
      const ranges=[];
      for (const [lo,hi] of [...keptRanges,[a,b]].sort((x,y)=>x[0]-y[0])) {
        const lastRange=ranges.at(-1);
        if (lastRange && lo<=lastRange[1]+1) lastRange[1]=Math.max(lastRange[1],hi);
        else ranges.push([lo,hi]);
      }
      panel.dataset.ranges=JSON.stringify(ranges);
      const spans=location?.excerptParts ? ranges.flatMap(([low,high])=>location.excerptParts.flatMap(({at,start,end})=>{
        const lo=Math.max(low,at), hi=Math.min(high,at+end-start);
        return lo>hi ? [] : [{lo,hi,source:[start+lo-at,start+hi-at]}];
      })) : ranges.map(source=>({lo:source[0],hi:source[1],source}));
      if (!spans.length || spans.length>8) {
        output.textContent="Select between one and eight source ranges, excluding headings.";
        return;
      }
      const parts=spans.map(({lo,hi})=>lines.slice(lo-first,hi-first+1).join(""));
      excerpt.textContent=parts.length===1 ? parts[0] :
        parts.map((part,i)=>"Lines "+spans[i].source.join("–")+"\n"+part).join("\n");
      const keepCombined=spans.length>ranges.length;
      offer.hidden=ranges.length<2 || keepCombined;
      if (offer.hidden) combine.checked=keepCombined;
      const kept=combine.checked ? tokens(excerpt.textContent) : parts.reduce((sum,part)=>sum+tokens(part),0);
      panel.dataset.saved=String(full-kept);
      output.textContent="Text ≈ "+kept.toLocaleString()+" tokens · save ≈ "+(full-kept).toLocaleString()+" tokens"+
        (combine.checked ? " · 1 slot · text snapshot · File formatting added on attach" : ranges.length>1 ? " · "+ranges.length+" slots" : "");
      if (location?.excerptParts)
        output.textContent+=" · Source lines "+spans.map(part=>part.source.join("–")).join(", ");
      if (parts[0]===text || excerpt.textContent===text) return;
      jump.hidden=false;
      if (ranges.some(([lo,hi])=>hi-lo>=256)) { output.textContent+=" · Select up to 256 lines per range."; return; }
      excerpt.hidden=toggle.getAttribute("aria-expanded")!=="true";
      toggle.disabled=false;
      if (combine.checked && encoder.encode(excerpt.textContent).length>64000) {
        output.textContent+=" · Shorten the excerpt to 64 KB.";return;
      }
      if (!combine.checked && ranges.length+by("pendingAttachments").options.length>9) {
        output.textContent+=" · Too many ranges for eight slots. Combine to keep all.";return;
      }
      if (ranges.length>8) {output.textContent+=" · Keep up to eight ranges.";return;}
      apply.textContent=combine.checked ? "Apply combined excerpt" : "Apply selected lines";
      keep.disabled=ranges.length===8 || JSON.stringify(keptRanges)===panel.dataset.ranges;
      apply.disabled=false;
      if (editing) {keep.disabled=false;apply.disabled=true;}
      const stops=[...new Set([a,b+1,...keptRanges.flatMap(([l,h])=>[l,h+1])])].sort((x,y)=>x-y);
      const tints=[];
      for (let i=0;i<stops.length-1;i++) {
        const lo=stops[i], active=lo>=a && lo<=b, kept=keptRanges.some(([l,h])=>l<=lo && lo<=h);
        if (!active && !kept) continue;
        const color=active ? (kept ? "--range-both" : "--range-active") : "--range-kept";
        tints.push("linear-gradient(var("+color+") 0 0) 0 "+(lo-first)+"lh/100% "+(stops[i+1]-lo)+"lh no-repeat");
      }
      box.style.setProperty("--range-tints",tints.join(","));
      legend.hidden=!keptRanges.length;
      jumps.hidden=excerpt.hidden || spans.length<2;
      if (!jumps.hidden) {
        const reveal=index=>{
          const offset=parts.slice(0,index).reduce((n,part)=>n+2+(part.match(/\r\n?|\n/g) || []).length,0);
          excerpt.scrollTop=offset*Number.parseFloat(getComputedStyle(excerpt).lineHeight);
          box.scrollTop=(spans[index].lo-first)*Number.parseFloat(getComputedStyle(pre).lineHeight);
        };
        jumps.replaceChildren(...spans.map(({source},i)=>{
          const button=document.createElement("button");
          button.type="button";
          button.textContent="View "+source.join("–");
          button.onclick=()=>reveal(i);
          return button;
        }));
        reveal(Math.max(0,spans.findIndex(({lo,hi})=>a<=hi && b>=lo)));
      }
      const height=Number.parseFloat(getComputedStyle(pre).lineHeight);
      if (height && ((a-first)*height<box.scrollTop || (a-first+1)*height>box.scrollTop+box.clientHeight))
        box.scrollTop=Math.max(0,(a-first-1)*height);
    };
    start.oninput();
    panel.hidden=false;
  }
  refresh.beforeClose=()=>{remember?.();remember=undefined;};
  refresh.prune=items=>{
    const ids=new Set(items.map(item=>item.id));
    for (const id of remembered.keys()) if (!ids.has(id)) remembered.delete(id);
  };
  return refresh;
}
function createAttachmentChips(by, post, review) {
  const list = by("attachment");
  const disclosure = draftItemDisclosure(by);
  const dialog = by("attachmentsDialog");
  dialog.replaceChildren(by("desktopAttachmentLayout").content);
  const savings=attachmentSavings(by);
  dialog.setAttribute("aria-labelledby","attachmentReviewHeading");
  const heading=by("attachmentReviewHeading"), defaultHeading=heading.textContent;
  const actions=dialog.querySelector(".attachment-preview-header"), sourceBar=by("attachmentSourceReview");
  const picker = by("pendingAttachments");
  by("swapChoose").onclick=()=>post("replaceDraftFile",{id:by("swapTarget").value,draftKey:sourceDraft});
  let trim;
  const trimBox=by("attachmentText").parentElement;
  const restore=original=>post("undoAttachmentTrim",{draftKey:sourceDraft,id:picker.value,original});
  by("undoTrim").onclick=()=>restore(false);
  by("restoreOriginalTrim").onclick=()=>restore(true);
  by("applyAttachmentLines").onclick=()=>{
    by("applyAttachmentLines").disabled=true;
    trim={id:picker.value,from:by("attachmentStart").value,to:by("attachmentEnd").value,
      ranges:JSON.parse(by("attachmentSavings").dataset.ranges),
      saved:by("attachmentSavings").dataset.saved,top:trimBox.scrollTop,left:trimBox.scrollLeft,
      lines:by("attachmentEnd").max-by("attachmentStart").min+1};
    post("applyAttachmentLines",{id:picker.value,draftKey:sourceDraft,
      startLine:by("attachmentStart").valueAsNumber,endLine:by("attachmentEnd").valueAsNumber,ranges:trim.ranges,combine:by("combineRanges").checked});
  };
  const choices = by("attachmentChoices");
  const warnings=by("attachmentWarnings"), reviewChanges=by("reviewAttachmentChanges");
  const nextFile=by("nextAffectedAttachment");
  const warningLabels={changed:"Changed",unavailable:"Unavailable"};
  const chipFor=id=>[...list.children].find(node=>node.dataset.id===id);
  function nextAffected(advancing=false) {
    const options=Array.from(picker.options);
    for (let step=1;step<options.length;step++) {
      const {value}=options[(picker.selectedIndex+step)%options.length];
      if (chipFor(value)?.dataset.sourceWarning && chipFor(value).dataset.sourceKey!==chipFor(picker.value)?.dataset.sourceKey) {
        if (advancing) continueComparison={id:value,compare:!by("attachmentOnDisk").hidden};
        return value;
      }
    }
  }
  nextFile.onclick=()=>{
    const next=nextAffected();
    if (!next) return;
    continueComparison={id:next,compare:!by("attachmentOnDisk").hidden,find:search.snapshot()};
    picker.value=next;
    picker.dispatchEvent(new Event("change"));
    focusReview();
  };
  function reviewWarnings() {
    let remaining=0;
    for (const option of picker.options) {
      const chip=chipFor(option.value), issue=warningLabels[chip?.dataset.sourceWarning];
      const warning=issue || chip?.dataset.sourceResolution;
      const row=choices.children[option.index];
      const radio=row.querySelector("input"), caption=row.querySelector("span");
      const badge=caption.querySelector(".attachment-badge");
      if (issue) remaining++;
      if (badge?.textContent===warning) continue;
      option.label=option.dataset.name+(warning ? " · "+warning : "");
      if (warning) {
        const tag=badge || document.createElement("small");
        tag.className="attachment-badge";
        tag.dataset.state=issue ? "warning" : warning==="Updated" ? "updated" : "kept";
        tag.textContent=warning;
        if (!badge) caption.append(tag);
        radio.setAttribute("aria-description",warning);
      } else {
        badge.remove();
        radio.removeAttribute("aria-description");
      }
    }
    by("attachmentReviewProgress").hidden=!remaining && !checking;
    const count=by("attachmentRemaining"), message=checking ? "Checking files…" : remaining+" remaining";
    if (count.textContent!==message) count.textContent=message;
    nextFile.hidden=checking || !nextAffected();
  }
  let sourceDraft, sourceRequest=0, checking=false;
  function checkSources() {
    checking=!!(dialog.open && sourceDraft && list.childElementCount);
    if (checking) reviewWarnings();
    if (sourceDraft && list.childElementCount)
      post("checkAttachmentSources",{draftKey:sourceDraft,request:++sourceRequest,batch:checking});
  }
  window.addEventListener("focus",checkSources);
  by("projectDiffRefresh").addEventListener("click",checkSources);
  document.addEventListener("visibilitychange",()=>{ if (!document.hidden) checkSources(); });
  dialog.addEventListener("close",checkSources);
  function updateWarnings() {
    const changed=list.querySelectorAll('[data-source-warning="changed"]');
    const unavailable=list.querySelectorAll('[data-source-warning="unavailable"]');
    const first=changed[0] || unavailable[0];
    const sources=new Set([...unavailable].map(chip=>chip.dataset.sourceKey)).size;
    const message=[
      changed.length && (changed.length===1 ? "1 attachment changed" : changed.length+" attachments changed"),
      unavailable.length && (sources<unavailable.length ?
        (sources===1 ? "1 file" : sources+" files")+" unavailable · "+unavailable.length+" excerpts" :
        unavailable.length===1 ? "1 source unavailable" : unavailable.length+" sources unavailable")
    ].filter(Boolean).join(" · ");
    const count=by("attachmentWarningCount");
    if (count.textContent!==message) count.textContent=message;
    if (!first && document.activeElement===reviewChanges) by("prompt").focus({preventScroll:true});
    warnings.hidden=!first;
    reviewChanges.onclick=first ? ()=>review(first.dataset.id) : null;
    if (dialog.open) reviewWarnings();
  }
  function checked({draftKey,id,request,status,diff,results}) {
    if (draftKey!==sourceDraft || request!==sourceRequest) return;
    checking=false;
    for (const item of results || [{id,status,diff}]) sourceWarning(item.id,item.status,item.diff);
    updateWarnings();
  }
  function clearShare() {
    for (const open of list.querySelectorAll(".attachment-open[data-share]")) {
      delete open.dataset.share;
      open.querySelector(".attachment-tokens")?.removeAttribute("title");
      open.querySelector(".file-share")?.remove();
      describeAttachment(open);
    }
  }
  function describeAttachment(open,description=open.dataset.sourceDescription) {
    open.dataset.sourceDescription=description || "";
    const source=description || (open.dataset.share && open.dataset.hint);
    open.ariaDescription=[source,open.dataset.share].filter(Boolean).join(" · ") || null;
  }
  function sourceWarning(id,status,diff) {
    const chip=chipFor(id);
    if (!chip) return;
    const open=chip.querySelector(".attachment-open");
    delete chip.dataset.sourceResolution;
    if (status==="kept") chip.dataset.sourceResolution="Kept snapshot";
    else if (status==="current" && chip.hasAttribute("data-updated")) chip.dataset.sourceResolution="Updated";
    if (status==="changed" || status==="unavailable") {
      chip.dataset.sourceWarning=status;
      describeAttachment(open,status==="changed" ? (diff ? "Git diff changed. Review the attached snapshot." :
        "File changed on disk. Review the attached copy.") :
        "Source unavailable. The attached copy is preserved.");
    } else {
      delete chip.dataset.sourceWarning;
      describeAttachment(open,status==="kept"?"Kept snapshot · You chose the attached copy after the source changed.":open.dataset.path || "");
    }
  }
  const textPreview=attachmentTextPreview(by("attachmentText"),by("attachmentSource"),by("attachmentMarkdown"));
  const compact = matchMedia("(max-width: 700px)");
  const compare=by("compareAttachment"), keep=by("keepAttachment"), updateSource=by("updateAttachment");
  const search=createAttachmentFind(by,dialog,(request,query,flags)=>post("searchAttachments",{request,query,...flags,draftKey:sourceDraft}));
  const displayChanges=attachmentComparison(by), source=by("attachmentSource");
  let comparison, continueComparison, restoreMarkdown=false;
  dialog.addEventListener("close",()=>{continueComparison=undefined;});
  function showComparison(open) {
    if (open || !by("attachmentOnDisk").hidden) search.close();
    by("attachmentCurrentText").classList.toggle("attachment-prose",by("attachmentText").classList.contains("attachment-prose"));
    by("attachmentSavedHeading").hidden=by("attachmentOnDisk").hidden=!open;
    compare.setAttribute("aria-expanded",String(open));
    compare.textContent=open ? "Hide comparison" : "Compare";
    if (open) {
      restoreMarkdown=!source.hidden && by("attachmentText").hidden;
      if (restoreMarkdown) source.click();
      source.disabled=true;
    } else {
      source.disabled=false;
      if (restoreMarkdown) source.click();
      restoreMarkdown=false;
    }
    dialog.dataset.version="attached";
    const side=by("attachmentVersion");
    side.value="attached";
    side.onchange=()=>{
      dialog.dataset.version=side.value;
      const findSide=by("attachmentFindScope");
      if (!by("attachmentFind").hidden && !findSide.disabled) {
        findSide.value=side.value;
        findSide.onchange();
      }
    };
    displayChanges(open ? comparison : undefined);
    search.update();
  }
  compare.onclick=()=>showComparison(by("attachmentOnDisk").hidden);
  const reselect=by("reselectDiff");
  reselect.onclick=()=>{
    dialog.close();
    const diffs=by("railDiffs");
    if (diffs.getAttribute("aria-expanded")==="true") by("projectDiffRefresh").click();
    else diffs.click();
  };
  let resumeSource, findVersion=0;
  dialog.addEventListener("visit-candidate",event=>{
    const key=sourceDraft, id=picker.value, path=event.detail.path, back=by("backToCandidate");
    const find=search.snapshot();
    back.dataset.path=path;
    back.dataset.repository=event.detail.repository || "";
    back.hidden=false;
    back.onclick=()=>{
      back.hidden=true;
      if (key!==sourceDraft || !chipFor(id)) return;
      resumeSource={id,path,find};
      review(id);
    };
  });
  function showSourceStatus(result) {
    const bar=by("attachmentSourceReview");
    const status=result?.status, candidate=result?.candidate;
    const locate=by("locateAttachment"), path=by("attachmentCandidate"), form=by("locateAttachmentForm");
    const propose=by("compareCandidate"), cancel=by("cancelCandidate");
    locate.hidden=!result || !!result.diff || status!=="unavailable";
    form.hidden=!candidate && !result?.invalidLocation;
    const find=by("findCandidate"), suggestions=by("candidateMatches");
    path.hidden=find.hidden=propose.hidden=!!candidate;
    ++findVersion;
    suggestions.replaceChildren();
    path.oninput=()=>{++findVersion;suggestions.replaceChildren();};
    find.onclick=()=>{
      const name=(path.value.trim() || search.location()?.path || chipFor(result.id)?.querySelector(".attachment-open").dataset.hint || "").split(/[/\\]/).at(-1);
      const ticket=++findVersion;
      suggestions.textContent="Searching for "+name+"…";
      document.dispatchEvent(new CustomEvent("find-attachment-source",{detail:{name,repository:search.repository(),saved:by("attachmentText").textContent,location:search.location(),done:paths=>{
        if (ticket!==findVersion || !dialog.open) return;
        suggestions.textContent=paths.length?"Results for "+name:"No similar filenames for "+name+". Try the relative path.";
        for (const {path:ref,label} of paths) {
          const button=document.createElement("button");
          button.type="button";
          button.className="side-small";
          button.textContent=ref;
          button.onclick=()=>{path.value=ref;propose.click();};
          suggestions.append(" ",button," · "+label+" ");
        }
      }}}));
    };
    locate.onclick=()=>{form.hidden=false;locate.hidden=true;path.value="";path.focus();};
    propose.onclick=()=>post("resolveAttachmentSource",{id:result.id,request:result.request,locate:path.value});
    path.onkeydown=event=>{
      if (event.key==="Enter") {event.preventDefault();propose.click();}
    };
    cancel.onclick=()=>{
      showSourceStatus({id:result.id,request:result.request,status:"unavailable"});
      locate.focus();
    };
    if (status && status!=="failed" && !candidate) {
      sourceWarning(result.id,status,result.diff);
      updateWarnings();
    }
    if (bar.contains(document.activeElement)) focusReview();
    bar.hidden=!status;
    bar.dataset.status=status || "";
    const descriptions={current:"Matches file on disk",changed:"File changed on disk",kept:"Original kept",
      unavailable:"Source unavailable. The attached copy is preserved.",failed:"Could not save this update. Reopen the preview to retry."};
    const diff=result?.diff;
    if (diff) Object.assign(descriptions,{current:"Matches current Git change",changed:"Git diff changed",
      unavailable:"Git change unavailable. Your snapshot is preserved. Choose the change again in File diffs."});
    reselect.hidden=!diff || status!=="unavailable";
    keep.textContent=diff ? "Keep snapshot" : "Keep original";
    updateSource.textContent=candidate ? "Confirm new source" : diff ? "Replace" : "Update";
    by("attachmentCurrentHeading").textContent=diff ? "Current Git change" : "On disk";
    by("attachmentSourceStatus").textContent=result?.changedAgain ?
      (diff ? "The diff changed again. Review the latest version." : "File changed again. Review the latest copy.") : descriptions[status] || "";
    if (candidate) by("attachmentSourceStatus").textContent=(result.changedAgain ? "File changed again. Review " : "Check new source · ")+candidate;
    if (result?.shortened && !result.invalidLocation) {
      const current=search.location(),{line,length}=result.shortened;
      const reselect=document.createElement("button");
      reselect.type="button";
      reselect.textContent="Reselect on line "+line;
      reselect.onclick=()=>{
        dialog.close();
        document.dispatchEvent(new CustomEvent("open-attachment-source",{detail:{path:current.path,repository:current.repository,line}}));
      };
      locate.hidden=true;
      by("attachmentSourceStatus").replaceChildren("Line "+line+" now has "+length+" characters. The saved columns no longer fit. ",reselect);
    }
    if (result?.invalidLocation) by("attachmentSourceStatus").textContent="Cannot use that path. Check the file and its location in this repository.";
    if (candidate && result.duplicate) {
      const inspect=document.createElement("button");
      inspect.type="button";
      inspect.className="side-small";
      inspect.textContent="Inspect existing attachment";
      inspect.onclick=()=>{
        picker.value=result.duplicate;
        picker.dispatchEvent(new Event("change"));
      };
      suggestions.append("Already attached · "+candidate+" ",inspect);
      updateSource.textContent="Confirm and keep both";
    }
    search.setCandidate(candidate);
    if (resumeSource && result && !candidate) {
      const returning=resumeSource;
      resumeSource=undefined;
      if (returning.id===result.id && status==="unavailable") {
        resumeSource=returning;
        path.value=returning.path;
        propose.click();
      }
    }
    const changed=status==="changed" || status==="kept";
    keep.hidden=!!candidate || status!=="changed";
    compare.hidden=updateSource.hidden=!changed;
    const refresh=changed && result.changedAgain && !by("attachmentOnDisk").hidden;
    showComparison(false);
    comparison=result?.comparison;
    const image=by("attachmentCurrentImage");
    image.hidden=!result?.image;
    if (result?.image) image.src=result.image;
    else image.removeAttribute("src");
    by("attachmentCurrentText").textContent=result?.text || "";
    by("attachmentCurrentText").hidden=!!result?.image;
    if (result && continueComparison?.id===result.id) {
      if (continueComparison.compare && changed) showComparison(true);
      if (continueComparison.find) search.resume(continueComparison.find);
      continueComparison=undefined;
    }
    if (result?.parts) {
      keep.hidden=compare.hidden=updateSource.hidden=true;
      const status=by("attachmentSourceStatus");
      status.textContent="Review "+result.parts.length+(result.parts.length===1?" section":" sections");
      for (const {start,end,at,text,part,revision} of result.parts) {
        const details=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Lines "+start+"–"+end+(text?" changed":" unavailable");
        details.append(summary);
        if (text) {
          const preview=document.createElement("pre"), refresh=document.createElement("button");
          preview.textContent="Attached\n"+part+"\nOn disk\n"+text;
          preview.className="attachment-part-comparison";
          refresh.textContent="Refresh lines "+start+"–"+end;
          refresh.type="button";
          refresh.onclick=()=>post("resolveAttachmentSource",{id:result.id,request:result.request,part:at,revision});
          details.append(refresh,preview);
        }
        status.append(details);
      }
      return;
    }
    if (result?.group) {
      const status=by("attachmentSourceStatus"), {paired,choices}=result.group;
      if (paired) status.append(" · Keep excerpts from the same line together.");
      else if (choices.length>1) status.append(" · Choose a destination from the matching lines.");
      for (const {kind,rows,token} of choices) {
        const card=document.createElement("span"), related=document.createElement("button");
        card.className="source-destinations";
        related.type="button";
        related.className="side-small";
        related.textContent=kind==="Keep" ? "Keep originals" : kind==="Update" ?
          "Update "+rows.length+(rows.length===1?" excerpt":" excerpts")+" at line "+rows[0].to :
          kind+" "+rows.length+" exact matches";
        related.onclick=()=>{
          related.disabled=true;
          post("resolveAttachmentSource",{id:result.id,request:result.request,revision:result.revision,group:token,
            ...(candidate && {locate:candidate,keepBoth:result.duplicate})});
        };
        if (rows.some(row=>row.related)) card.append("Matched a repeated value using its companion on the same line.");
        for (const {from,to,end,start,stop,preview} of rows) {
          const code=document.createElement("code");
          code.append(from+" → "+to+(end>from?"–"+(to+end-from):"")+"  ");
          if (preview) {
            const {text,offset}=preview, mark=document.createElement("mark");
            const low=start-offset,high=end===from && stop!==undefined ? stop-offset : text.length;
            mark.textContent=text.slice(low,high);
            code.append(offset?"…":"",text.slice(0,low),mark,text.slice(high),text.length===4096?"…":"");
          }
          card.append(code);
        }
        card.append(related);
        status.append(card);
      }
    }
    if (!changed) return;
    if (refresh || candidate) showComparison(true);
    if (candidate && resumeSource?.id===result.id && resumeSource.path===candidate) {
      if (resumeSource.find) search.resume(resumeSource.find);
      resumeSource=undefined;
    }
    const selected=search.location();
    const sample=value=>value && value.length<=40 && !value.includes("\n")?value:"";
    const original=sample(by("attachmentText").textContent), disk=sample(result.text);
    if (!candidate && !diff && selected?.priorText!==undefined && original) {
      keep.textContent="Keep "+original;
      if (disk) updateSource.textContent="Update to "+disk;
      const previous=sample(selected.priorText);
      if (previous) by("priorAttachment").querySelector("summary").textContent="Undo would restore "+previous;
    }
    if (selected?.endLine && !diff) {
      const status=by("attachmentSourceStatus"),context=document.createElement("button");
      context.type="button";
      context.className="side-small";
      context.textContent="Inspect surrounding lines";
      context.onclick=()=>{
        dialog.close();
        document.dispatchEvent(new CustomEvent("open-attachment-source",{detail:{...selected,
          path:candidate||selected.path,line:Math.max(1,selected.startLine-3),endLine:selected.endLine+3}}));
      };
      status.append(" · Compared lines "+selected.startLine+"–"+selected.endLine+" ",context);
      if (!candidate && !result.group?.paired && !selected.excerptParts && selected.path) {
        const version=findVersion;
        document.dispatchEvent(new CustomEvent("verify-attachment-line",{detail:{path:selected.path,
          repository:selected.repository,line:selected.startLine,startColumn:selected.startColumn,endColumn:selected.endColumn,
          text:by("attachmentText").textContent,done:matches=>{
            if (!dialog.open || version!==findVersion || matches.length!==1 || matches[0]===selected.startLine) return;
            const follow=document.createElement("button"), line=matches[0];
            follow.type="button";
            follow.className="side-small";
            follow.textContent="Follow moved excerpt · "+line+"–"+(line+selected.endLine-selected.startLine);
            follow.title="Keep the exact saved text and update its source lines. Update uses the original coordinates.";
            follow.onclick=()=>{
              follow.disabled=true;
              post("resolveAttachmentSource",{id:result.id,request:result.request,revision:result.revision,follow:line});
            };
            if (disk && original) status.append(" · Update at "+selected.startLine+" uses "+disk+". Follow to "+line+" keeps "+original+".");
            status.append(" ",follow);
          }}}));
      }
    }
    const {id,request,revision}=result;
    keep.disabled=updateSource.disabled=false;
    keep.onclick=updateSource.onclick=event=>{
      keep.disabled=updateSource.disabled=true;
      post("resolveAttachmentSource",{id,request,revision,keep:event.currentTarget===keep,...(candidate && {locate:candidate,keepBoth:result.duplicate})});
    };
  }
  function syncReview() {
    const count = picker.options.length, current = picker.selectedOptions[0];
    if (!current) return;
    search.listChanged();
    for (const radio of choices.querySelectorAll("input")) radio.checked=radio.value===current.value;
    reviewWarnings();
    by("attachmentPosition").textContent = (picker.selectedIndex+1)+" of "+count;
    dialog.toggleAttribute("data-single",count===1);
    const selectedPath=chipFor(current.value)?.querySelector(".attachment-open").dataset.path;
    heading.textContent=selectedPath || current.textContent || defaultHeading;
    heading.title=heading.textContent;
    by("selectedAttachmentName").textContent = current.textContent;
    const eligible=[...picker.options].filter(o=>!["image","missing"].includes(chipFor(o.value)?.dataset.kind));
    const compare=by("compareSnapshots"), second=by("snapshotSecond");
    compare.hidden=eligible.length<2 || !eligible.includes(current);
    compare.onclick=()=>{
      const first=by("snapshotFirst"), panel=by("snapshotComparison");
      const choose=(select,except,value)=>{
        select.replaceChildren(...eligible.filter(o=>o.value!==except).map(o=>new Option(o.textContent,o.value)));
        if (value && value!==except) select.value=value;
      };
      choose(first,null,current.value);
      function updatePair(reverse=false) {
        const [left,right]=reverse ? [second.value,first.value] : [first.value,second.value];
        choose(second,left,right);
        for (const option of first.options) option.disabled=option.value===second.value;
        first.value=left;
        panel.dataset.change=reverse ? panel.dataset.change : "";
        by("snapshotLines").replaceChildren();
        by("snapshotPosition").textContent="Comparing…";
        for (const button of panel.querySelectorAll("button:not(#snapshotClose)")) button.disabled=true;
        post("compareSnapshots",{draftKey:sourceDraft,first:first.value,second:second.value});
      }
      first.onchange=second.onchange=()=>updatePair();
      by("snapshotSwap").onclick=()=>updatePair(true);
      second.replaceChildren();
      updatePair();
      by("snapshotClose").onclick=()=>by("snapshotComparison").close();
      by("snapshotComparison").showModal();
    };
    if (count===1 && !actions.contains(sourceBar)) actions.prepend(sourceBar);
    else if (count>1 && actions.contains(sourceBar)) actions.after(sourceBar);
    by("removeAttachment").setAttribute("aria-label","Remove "+current.textContent);
    picker.title = current.textContent;
  }
  function focusReview() {
    if (picker.options.length===1) by("closeAttachments").focus();
    else (compact.matches ? picker : choices.querySelector(":checked"))?.focus();
  }
  let reviewWidth=0;
  const measureName=document.createElement("canvas").getContext("2d");
  new ResizeObserver(()=>{
    if (!dialog.open || !picker.options.length || reviewWidth===(choices.clientWidth || picker.clientWidth)) return;
    listReview();reviewWarnings();
  }).observe(choices);
  function listReview() {
    const options=Array.from(picker.options);
    reviewWidth=choices.clientWidth || picker.clientWidth;
    const style=getComputedStyle(choices);
    measureName.font="600 "+style.getPropertyValue("--type-control")+" "+style.fontFamily;
    const fits=option=>measureName.measureText(option.textContent).width+24<=reviewWidth;
    // Drop a shared prefix only through a complete word or path boundary.
    const first=options[0]?.textContent || "";
    let prefix="";
    if (options.length>1 && !options.every(fits)) for (const match of first.matchAll(/[-_./\\\s]+/g)) {
      const next=first.slice(0,match.index+match[0].length);
      if (!options.every(o=>o.textContent.startsWith(next) && o.textContent.length>next.length)) break;
      prefix=next;
    }
    const focused=choices.contains(document.activeElement);
    choices.replaceChildren(...options.map(option=>{
      const label=document.createElement("label"), radio=document.createElement("input"), text=document.createElement("span");
      radio.type="radio"; radio.name="attachmentChoice"; radio.value=option.value;
      label.title=option.textContent; radio.setAttribute("aria-label",option.textContent);
      // Avoid stripping the filename and leaving only "1) · lines 38–38".
      option.dataset.name=option.label=option.textContent.includes(" (attachment ") ? option.textContent : option.textContent.slice(prefix.length);
      text.textContent=option.label;
      radio.checked=option.selected;
      radio.onchange=()=>{picker.value=radio.value;picker.dispatchEvent(new Event("change"));};
      label.append(radio,text);
      return label;
    }));
    if (focused) focusReview();
  }
  function button(className, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.onclick = action;
    return node;
  }
  // Keep the relative path available to assistive technology even if the
  // visible file name fits. Only surface a hint when it adds information.
  function fitChip(name) {
    const open=name.parentElement;
    open.toggleAttribute("data-clipped",name.scrollWidth>name.clientWidth ||
      Array.from(name.children).some(part=>part.scrollWidth>part.clientWidth));
  }
  const chipSizes=new ResizeObserver(entries=>{
    for (const {target} of entries) fitChip(target);
  });
  function labelChip(chip,item,diff) {
    chip.dataset.sourceKey=item.sourceKey || item.id;
    const missing = item.kind==="missing";
    const open=chip.querySelector(".attachment-open"), remove=chip.querySelector(".attachment-remove");
    open.setAttribute("aria-label",missing ? "Reattach "+item.name : "Preview "+item.label);
    remove.setAttribute("aria-label",remove.title="Remove "+item.label);
    const path=item.path && item.path!==item.name ? item.path : "";
    if (path) open.dataset.path=path;
    else delete open.dataset.path;
    if (!chip.dataset.sourceWarning) describeAttachment(open,path);
    open.dataset.hint=path ? path+item.label.slice(item.name.length) : item.label;
    const name=chip.querySelector(".attachment-name");
    const symbol=chip.querySelector(".attachment-symbol");
    if (diff) {
      delete symbol.dataset.type;
      symbol.replaceChildren(sidebarGlyph("icon-diff"));
      const file=document.createElement("span"), details=document.createElement("span");
      file.textContent=diff.filename;
      details.className="attachment-patch";
      details.textContent=diff.label.slice(diff.filename.length);
      name.replaceChildren(file,details);
      open.dataset.path=diff.path;
      return;
    }
    delete open.dataset.snapshot;
    if (item.snapshotRanges?.length) {
      const summary=item.snapshotRanges.length+" ranges · snapshot";
      name.textContent=item.name.replace(/ · excerpts$/,"")+" · "+summary;
      const info=name.textContent+" · "+item.snapshotRanges.map(pair=>pair.join("–")).join(", ")+" · Disk edits are not followed";
      open.dataset.hint=info;
      open.dataset.snapshot="";
      open.setAttribute("aria-label","Preview "+info);
      describeAttachment(open,info);
      return;
    }
    const displayName=item.excerpt?.name || item.name;
    const extension=/\.([a-z0-9]{1,5})$/i.exec(displayName)?.[1];
    if (symbol) symbol.dataset.type=missing ? "!" : extension?.toUpperCase() || "FILE";
    // Let CSS shorten just the first part, keeping a distinctive suffix and the full accessible name.
    const suffix=missing ? " · Missing · Reattach" : displayName.match(/[^.\s/\\_-]{1,8}(?:\.[\p{L}\p{N}]{1,10})?$/u)?.[0];
    const label=missing ? item.name+suffix : displayName;
    const folder=label.lastIndexOf("/");
    if (!missing && folder>=0) {
      const path=document.createElement("span"), file=document.createElement("span");
      path.className="attachment-folder";
      path.textContent=label.slice(0,folder+1);
      file.textContent=label.slice(folder+1);
      name.replaceChildren(path,file);
    } else if (suffix && suffix.length<label.length) {
      const stem=document.createElement("span"), tail=document.createElement("span");
      stem.textContent=label.slice(0,-suffix.length);
      tail.textContent=suffix;
      name.replaceChildren(stem,tail);
    } else name.textContent=label;
    if (item.kind==="selection") {
      const columns=item.columns ? " · cols "+item.columns.first+"–"+(item.columns.last??"end") : "";
      chip.querySelector(".attachment-range").textContent=item.label.slice(item.name.length)+columns;
      if (columns && item.excerptLabel) name.textContent=item.excerptLabel;
      const label=columns && item.excerptLabel ? " · "+item.excerptLabel : "";
      open.dataset.hint+=columns+label;
      open.setAttribute("aria-label","Preview "+item.label+columns+label);
      if (columns && !chip.dataset.sourceWarning) describeAttachment(open,(path || item.name)+columns);
    }
  }
  function add(item,before,diff) {
    const chip = document.createElement("li");
    chip.className = "attachment-chip";
    chip.dataset.id = item.id;
    chip.dataset.kind = item.kind;
    const missing = item.kind === "missing";
    const open = button("attachment-open",missing ? ()=>post("reattach",{id:item.id}) : ()=>review(item.id));
    if (!missing) open.setAttribute("aria-haspopup", "dialog");
    const icon = document.createElement("span");
    icon.className = "attachment-symbol";
    icon.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "attachment-name";
    open.append(icon, name);
    if (item.kind === "selection") {
      const range = document.createElement("span");
      range.className = "attachment-range";
      open.append(range);
    }
    const cost=document.createElement("small");
    cost.className="attachment-tokens";
    cost.hidden=true;
    cost.title="Estimated input tokens for this attachment";
    const remove = button("attachment-remove", () => post("removeAttachment", {id:item.id}));
    open.append(cost);
    chip.append(open, remove);
    labelChip(chip,item,diff);
    list.insertBefore(chip,before);
    if (item.kind === "image") post("attachmentThumbnail", {id:item.id});
  }
  let removal;
  by("undoAttachmentRemoval").onclick = () => {
    if (removal) post("undoAttachmentRemoval",removal);
  };
  function update(items,undo,draftKey,resolvedId) {
    savings.prune(items);
    const annotations=items.filter(item=>item.annotationComment), reviewAnnotations=by("reviewAnnotations"), group=by("annotationBatch");
    if (group.open) group.close();
    reviewAnnotations.hidden=!annotations.length;
    reviewAnnotations.textContent="Review "+annotations.length+" image comments";
    reviewAnnotations.onclick=()=>{
      const choices=by("annotationChoices"), convert=by("convertAnnotations");
      choices.replaceChildren();
      for (const item of annotations) {
        const label=document.createElement("label"),box=document.createElement("input"),note=document.createElement("span");
        box.type="checkbox";
        box.checked=true;
        box.value=item.id;
        note.textContent=item.name+" · "+item.annotationComment;
        label.append(box,note);
        choices.append(label);
        const detail={id:item.id};
        document.dispatchEvent(new CustomEvent("capture-draft",{detail}));
        if (detail.draft) {
          const {comment,name}=detail.draft, field=document.createElement("select");
          field.setAttribute("aria-label","Comment to use for "+item.name);
          field.add(new Option("Original · "+item.annotationComment,"original"));
          field.add(new Option("Paused edit · "+comment,"draft"));
          field.options[1].disabled=!comment.trim();
          const block=document.createElement("div");
          block.append("Paused edit · "+comment,field);
          choices.append(block);
          box.onchange=()=>{field.disabled=!box.checked;};
          box.pendingComment=()=>field.value==="draft"?{id:item.id,comment,name}:undefined;
        }
      }
      const selected=()=>Array.from(choices.querySelectorAll("input:checked"),box=>box.value);
      choices.onchange=()=>{
        const count=selected().length, remaining=items.filter(item=>item.kind==="image").length-count;
        convert.disabled=!count;
        convert.textContent="Convert "+count+" to text";
        by("annotationRemaining").textContent=remaining?remaining+" images will still need an image-capable model.":"No images will remain.";
      };
      choices.onchange();
      convert.onclick=()=>{
        group.close();
        const edits=[...choices.querySelectorAll("input:checked")].map(box=>box.pendingComment?.()).filter(Boolean);
        post("keepAnnotationText",{draftKey,ids:selected(),edits});
      };
      by("cancelAnnotationBatch").onclick=()=>group.close();
      group.showModal();
    };
    by("reusedAttachments").hidden=true;
    if (by("snapshotComparison").open) by("snapshotComparison").close();
    const undoFocused = document.activeElement===by("undoAttachmentRemoval");
    removal=undo && {id:undo.id,draftKey};
    if (trim && undo?.trimmed && undo.id===trim.id)
      trim.current=items[Array.from(picker.options).findIndex(option=>option.value===trim.id)]?.id ?? trim.current;
    else if (trim && (!trim.current || !items.some(item=>item.id===trim.id) || sourceDraft!==draftKey)) trim=undefined;
    by("savedTrim").hidden=true;
    by("removedAttachmentName").textContent=undo ? (undo.batch ? "Attached " : undo.trimmed ? "Shortened " : undo.swapped ? "Replaced " : "Removed ")+undo.label+"." : "";
    by("removedAttachment").hidden=!undo;
    const pending = new Map(items.map(item => [item.id,item]));
    const diffNames=diffChipNames(items);
    const starter=by("attachmentMessageHint").dataset;
    const filename=diffNames.size===1 && diffNames.values().next().value.path.split("/").at(-1);
    // Keep unusual paths out of the suggestion. The attachment itself retains the exact path.
    const safeName=filename && /^[\p{L}\p{N}_.-]{1,96}$/u.test(filename);
    if (!diffNames.size) delete starter.change;
    else if (diffNames.size>1) starter.change="Review the attached changes and suggest a focused test.";
    else starter.change=(safeName ? "Review the change in "+filename : "Review the attached change")+" and suggest a test.";
    if (safeName) starter.changeFilename=filename;
    else delete starter.changeFilename;
    const previous = [...list.children];
    const focused = previous.findIndex(chip => chip.contains(document.activeElement));
    for (const chip of previous) {
      const item=pending.get(chip.dataset.id);
      if (item) {labelChip(chip,item,diffNames.get(item.id));pending.delete(item.id);}
      else {
        chipSizes.unobserve(chip.querySelector(".attachment-name"));
        chip.remove();
      }
    }
    items.forEach((item,index)=>{
      if (pending.has(item.id)) add(item,list.children[index] || null,diffNames.get(item.id));
    });
    const updates=by("attachmentSourceUndo");
    const history=document.createElement("details");
    history.open=!!updates.querySelector("details[open]");
    updates.replaceChildren();
    const undoHistory=items.filter(item=>item.updated).sort((a,b)=>b.updateOrder-a.updateOrder);
    const summary=document.createElement("summary");
    summary.textContent="Earlier updates ("+(undoHistory.length-1)+")";
    history.append(summary);
    for (const item of items) {
      chipFor(item.id).toggleAttribute("data-updated",!!(item.updated || item.groupUpdated));
    }
    for (const item of undoHistory) {
      const undo=document.createElement("button"), dismiss=document.createElement("button");
      undo.type=dismiss.type="button";
      undo.className=dismiss.className="side-small";
      undo.textContent="Undo update · "+(item.updateCount>1 ? item.updateCount+" excerpts" : item.name);
      dismiss.textContent="Dismiss";
      dismiss.setAttribute("aria-label","Dismiss undo for "+item.name);
      undo.onclick=()=>post("undoSourceUpdate",{draftKey,id:item.id});
      dismiss.onclick=()=>post("dismissSourceUpdate",{draftKey,id:item.id});
      (item===undoHistory[0] ? updates : history).append(undo,dismiss);
    }
    if (undoHistory.length>1) updates.append(history);
    updates.hidden=!updates.childElementCount;
    by("attachmentChips").hidden = !items.length;
    by("attachmentCapacity").hidden=!items.length;
    by("attachmentCapacity").textContent=items.length+" of 8 attachments"+(items.length===8 ? " · Draft full" : "");
    by("attachToggle").title=items.length ? "Attach · "+items.length+" of 8" : "Attach";
    by("attachToggle").querySelector(".toolbar-label").textContent=items.length===8 ? "8 of 8" : "Attach";
    by("swapFile").hidden=items.length!==8;
    by("swapTarget").replaceChildren(...(items.length===8 ? items.map(item=>new Option(item.label,item.id)) : []));
    by("draftFileCost").textContent="";
    clearShare();
    disclosure.update(draftKey,items);
    for (const name of list.querySelectorAll(".attachment-name")) {
      chipSizes.observe(name);
      fitChip(name);
    }
    if (sourceDraft!==draftKey) by("backToCandidate").hidden=true;
    sourceDraft=draftKey;
    if (resolvedId) sourceWarning(resolvedId);
    updateWarnings();
    checkSources();
    if (focused >= 0 && !previous[focused].isConnected) {
      const next = list.children[Math.min(focused, list.children.length - 1)];
      (next?.querySelector(".attachment-open") || by("prompt")).focus();
    }
    if (undoFocused && !undo) by("prompt").focus({preventScroll:true});
  }
  async function thumbnail({id,image,width,height}) {
    const chip = chipFor(id);
    if (!chip) return;
    // Keep only a small bitmap in the composer. The original remains in the draft for preview and Send.
    const source = new Image();
    source.src = image;
    try { await source.decode(); } catch { return; }
    if (!chip.isConnected) return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 64 / Math.max(width,height));
    canvas.width = Math.max(1,Math.round(width * scale));
    canvas.height = Math.max(1,Math.round(height * scale));
    canvas.getContext("2d").drawImage(source,0,0,canvas.width,canvas.height);
    canvas.className = "attachment-thumbnail";
    canvas.setAttribute("aria-hidden", "true");
    chip.querySelector(".attachment-symbol")?.replaceWith(canvas);
  }
  function snapshot(m) {
    if (m.draftKey!==sourceDraft) return;
    if (m.type==="reusedAttachments") {
      const row=by("reusedAttachments");
      row.replaceChildren();
      for (const id of new Set(m.ids)) {
        const chip=chipFor(id);
        if (!chip) continue;
        const copy=button("side-small",()=>post("copyAttachment",{draftKey:sourceDraft,id}));
        copy.disabled=list.children.length>=8;
        copy.textContent="Add another copy";
        row.append(chip.querySelector(".attachment-name").textContent+" already attached. ",copy);
        if (!chip.offsetWidth && by("draftItemsToggle").getAttribute("aria-expanded")==="false") by("draftItemsToggle").click();
        chip.querySelector(".attachment-open").focus();
      }
      row.hidden=!row.hasChildNodes();
      return;
    }
    if (m.draftKey===sourceDraft) renderSnapshotPair(by,m,search.comparison(),dialog);
  }
  return {snapshot,update,checked,thumbnail,syncReview,listReview,focusReview,nextAffected,showSourceStatus,searchCounts:search.counts,checkSources,transferSearch:search.transfer,
    attachmentCosts(rows=[]) {
      clearShare();
      const costs=new Map(rows.map(row=>[row.attachmentId,row.tokens]));
      let total=0, largest, max=-1;
      let known=0;
      for (const chip of list.children) {
        const cost=chip.querySelector(".attachment-tokens"), tokens=costs.get(chip.dataset.id);
        const unknown=!Number.isFinite(tokens) || tokens<0;
        cost.hidden=unknown && !rows.length;
        cost.textContent=unknown ? "Unknown" : "≈ "+tokens.toLocaleString()+" tokens";
        if (unknown) continue;
        total+=tokens;
        known++;
        if (tokens>max) {largest=chip; max=tokens;}
      }
      const complete=known===list.childElementCount;
      if (total && known>1) for (const chip of list.children) {
        const tokens=costs.get(chip.dataset.id);
        if (!Number.isFinite(tokens) || tokens<0) continue;
        const cost=chip.querySelector(".attachment-tokens");
        const percent=100*tokens/total;
        const share=Math.round(percent)+"%";
        const title=share+" of "+(complete ? "" : "known ")+"file tokens";
        cost.title=title;
        if (chip===largest) {
          const mark=document.createElement("span");
          mark.className="file-share";
          mark.textContent=share;
          mark.title=title;
          mark.setAttribute("aria-hidden","true");
          cost.prepend(mark);
        }
        const open=cost.parentElement;
        open.dataset.share=title;
        describeAttachment(open);
      }
      if (complete && total && max>total/2) disclosure.setLargest(total,largest.dataset.id,Math.round(100*max/total)+"%");
      else disclosure.setLargest(complete ? total : undefined);
    },
    annotationText(id,caption) {
      const offer=by("keepAnnotation");
      document.dispatchEvent(new CustomEvent("show-annotation-edit",{detail:{id}}));
      if (!caption) return;
      offer.hidden=false;
      offer.querySelector("pre").textContent=caption.replace(/^Viewport [^\n]+\nRegion [^\n]+\n/,"");
      offer.querySelector("button").onclick=()=>post("keepAnnotationText",{draftKey:sourceDraft,id});
    },
    textPreview(format,location,canTrim) {
      const prior=by("priorAttachment"), offer=by("keepAnnotation");
      by("editAttachedCapture").hidden=true;
      prior.open=offer.open=false;
      offer.hidden=true;
      const columns=location && (location.startColumn || location.endColumn!=null)?
        " · cols "+((location.startColumn||0)+1)+"–"+(location.endColumn??"end"):"";
      by("attachmentText").dataset.columns=columns;
      prior.hidden=location?.priorText===undefined;
      prior.querySelector("summary").textContent="Preview previous text"+columns;
      prior.querySelector("pre").textContent=location?.priorText||"";
      savings.beforeClose();
      search.close();
      savings(format,location,canTrim);
      textPreview(format);
      by("attachmentText").dataset.startLine=by("attachmentCurrentText").dataset.startLine=String(location?.startLine ?? 1);
      by("attachmentText").dataset.endLine=by("attachmentCurrentText").dataset.endLine=String(location?.endLine ?? "");
      search.setLocation(location);
      search.update(Boolean(format));
      by("savedTrim").hidden=true;
      if (format && location?.trimRanges) {
        by("savedTrimSummary").textContent="Saved lines "+location.trimRanges.map(pair=>pair.join("–")).join(", ");
        by("savedTrim").hidden=false;
      }
      if (format && location?.trimRanges && trim?.current && removal?.id===trim.id && picker.value===trim.current) {
        const removed=trim.lines-trim.ranges.reduce((n,[a,b])=>n+b-a+1,0);
        by("savedTrimSummary").textContent+=" · "+removed+
          " lines removed · ≈ "+Number(trim.saved).toLocaleString()+" tokens saved";
        by("savedTrim").hidden=false;
      } else if (format && trim?.current && !removal && picker.value===trim.id) {
        const saved=trim;
        trim=undefined;
        by("attachmentSavings").open=true;
        by("attachmentStart").value=saved.from;
        by("attachmentEnd").value=saved.to;
        by("attachmentStart").oninput?.();
        by("attachmentStart").focus({preventScroll:true});
        requestAnimationFrame(()=>{ if (picker.value===saved.id) trimBox.scrollTo(saved.left,saved.top); });
      }
    }};
}

function setupInferenceViewport(by) {
  const chart=by("inferenceChart"), viewport=by("inferenceViewport");
  const range=by("visibleInferences"), locate=by("locateInference");
  const fit=by("fitInferences"), earlier=by("earlierFailure"), later=by("laterFailure");
  const labels=by("inferenceLabels"), locatePinned=by("locatePinned");
  chart.before(viewport);
  const explanation=by("unknownBreakdown");
  const inputLegend=document.createElement("li"), swatch=document.createElement("i");
  swatch.className="mix-unknown";
  swatch.dataset.input="";
  inputLegend.append(swatch,"Input · breakdown unavailable");
  chart.nextElementSibling.append(inputLegend);
  chart.nextElementSibling.after(explanation);
  // Keep the per-call explanation available for ranked rows without a chart.
  const missing=by("inferenceMissing");
  function syncBreakdown() {
    const inChart=chart.dataset.layout==="chart" && chart.querySelector(".mix-unknown") && by("singleInference").hidden;
    if (inChart) {
      if (missing.parentElement!==explanation) explanation.append(missing);
      missing.open=true;
    } else if (missing.parentElement===explanation) {
      by("inferenceDetails").after(missing);
      missing.open=false;
    }
  }
  new MutationObserver(syncBreakdown).observe(missing,{attributes:true,attributeFilter:["hidden"]});
  const selection=()=>chart.querySelector('[aria-pressed="true"]');
  function failureLink(button,bar,count) {
    button.hidden=!bar;
    if (!bar) return;
    const text="#"+bar.dataset.index+" failed · "+bar.dataset.tokens+" tokens"+(count>1 ? " +"+(count-1) : "");
    button.textContent=button===earlier ? "← "+text : text+" →";
    button.title=(count===1 ? "Show the failed call" : "Show the nearest of "+count+" failed calls")+
      (button===earlier ? " to the left" : " to the right");
    button.onclick=()=>{
      // Use ordinary selection so the user's filters and surrounding calls stay in place.
      bar.click();
      bar.focus({preventScroll:true});
    };
  }
  const edgeLabel=bar=>"#"+bar.dataset.index+" · "+bar.dataset.tokens+" tokens"+(bar.hasAttribute("data-failed") ? " · failed" : "");
  function showRange() {
    if (viewport.hidden || !chart.clientWidth) return;
    const bounds=chart.getBoundingClientRect();
    const visible=[];
    let before, after, beforeCount=0, afterCount=0;
    const current=selection();
    for (const bar of chart.children) {
      const box=bar.getBoundingClientRect();
      if (box.right<=bounds.left) {
        if (bar!==current && bar.hasAttribute("data-failed")) { before=bar; beforeCount++; }
      } else if (box.left>=bounds.right) {
        if (bar!==current && bar.hasAttribute("data-failed")) { after??=bar; afterCount++; }
      } else visible.push({bar, center:box.left-bounds.left+box.width/2});
    }
    if (!visible.length) return;
    // A selected failure already has its own “Selected” shortcut.
    failureLink(earlier,before,beforeCount);
    failureLink(later,after,afterCount);
    locate.toggleAttribute("data-failed",current?.hasAttribute("data-failed"));
    const pinned=chart.querySelector("[data-pinned]");
    locatePinned.hidden=!pinned || pinned===current || visible.some(({bar})=>bar===pinned);
    if (!locatePinned.hidden) {
      const left=pinned.getBoundingClientRect().right<=bounds.left;
      locatePinned.textContent=(left ? "← " : "")+"Pinned "+edgeLabel(pinned)+(left ? "" : " →");
      locatePinned.onclick=()=>pinned.scrollIntoView({block:"nearest",inline:"center"});
    }
    const fitted=chart.hasAttribute("data-fit");
    fit.hidden=!fitted && chart.scrollWidth<=chart.clientWidth;
    fit.setAttribute("aria-pressed",String(fitted));
    fit.textContent=fitted ? "Restore zoom" : "Fit all "+chart.childElementCount;
    fit.title=fitted ? "Restore full-size bars" : "Fit all calls on this page into the chart";
    const first=visible[0].bar.dataset.index, last=visible.at(-1).bar.dataset.index;
    // The chart already labels the selected bar. Offer a shortcut when it scrolls out of view.
    locate.hidden=visible.some(({bar})=>bar.getAttribute("aria-pressed")==="true");
    const count=Number(chart.dataset.matchingCount) || chart.childElementCount;
    const order=by("inferenceOrder");
    const start=Number(chart.dataset.firstMatch);
    const rank=bar=>start+Array.prototype.indexOf.call(chart.children,bar);
    const from=start ? rank(visible[0].bar) : first;
    const to=start ? rank(visible.at(-1).bar) : last;
    const label=(order.value ? order.selectedOptions[0].textContent+" · " : "")+
      (start ? "Showing "+from+(from===to ? "" : "–"+to)+" of "+count :
        "Calls "+first+(first===last ? "" : "–"+last));
    if (range.textContent!==label) range.textContent=label;
    // Keep labels outside the scrolling chart so they never change its scroll width.
    // Reserve room for failed calls after interactive and pinned labels.
    for (const item of visible) {
      const {bar}=item;
      item.priority=bar.matches(":hover") ? 5 : bar.matches(":focus-visible") ? 4 : bar===current ? 3 :
        bar===pinned ? 2 : bar.hasAttribute("data-failed") ? 1.5 : bar.dataset.index===first || bar.dataset.index===last ? 1 :
          !order.value && Number(bar.dataset.index)%5===0 ? .5 : 0;
    }
    const candidates=visible.filter(item=>item.priority).sort((a,b)=>b.priority-a.priority);
    const markers=candidates.map(({bar})=>{
      const marker=document.createElement("span");
      marker.textContent="#"+bar.dataset.index;
      if (bar.hasAttribute("data-failed")) {
        marker.textContent+=" failed";
        marker.className="failed";
      }
      if (bar===current) marker.classList.add("selected");
      if (bar===pinned) marker.classList.add("pinned");
      return marker;
    });
    labels.replaceChildren(...markers);
    const widths=markers.map(marker=>marker.offsetWidth);
    const occupied=[];
    markers.forEach((marker,i)=>{
      const left=Math.max(0,Math.min(bounds.width-widths[i],candidates[i].center-widths[i]/2));
      const right=left+widths[i];
      if (occupied.some(span=>left<span.right+6 && right>span.left-6)) marker.remove();
      else {
        marker.style.left=left+"px";
        marker.style.setProperty("--bar-center",Math.max(1,Math.min(widths[i]-1,candidates[i].center-left))+"px");
        occupied.push({left,right});
      }
    });
  }
  // The dialog can receive its history before the disclosure is open. Reveal
  // the current call on layout or selection, never in response to manual scrolling.
  let manualFit;
  function reveal() {
    syncBreakdown();
    const current=selection();
    viewport.hidden=!current || chart.dataset.layout!=="chart" || !by("singleInference").hidden;
    if (viewport.hidden) {
      chart.removeAttribute("data-fit");
      return;
    }
    if (!chart.clientWidth) return;
    locate.textContent="Selected · "+edgeLabel(current);
    // Keep bars at least 7px wide plus a 1px gutter unless the user opts in.
    const pinned=chart.querySelector("[data-pinned]");
    const comparing=pinned && pinned!==current;
    const canFit=chart.clientWidth>=8*chart.childElementCount;
    const fitted=chart.hasAttribute("data-fit");
    chart.toggleAttribute("data-fit",manualFit ?? !!(comparing && canFit && (fitted || chart.scrollWidth>chart.clientWidth)));
    const bounds=chart.getBoundingClientRect(), bar=current.getBoundingClientRect();
    if (bar.right>bounds.right-4) chart.scrollLeft+=bar.right-bounds.right+4;
    else if (bar.left<bounds.left+4) chart.scrollLeft+=bar.left-bounds.left-4;
    showRange();
  }
  locate.onclick=()=>{
    reveal();
    selection()?.focus({preventScroll:true});
  };
  fit.onclick=()=>{
    manualFit=!chart.hasAttribute("data-fit");
    reveal();
  };
  chart.addEventListener("scroll",showRange);
  chart.addEventListener("pointerover",showRange);
  chart.addEventListener("focusin",showRange);
  chart.addEventListener("focusout",showRange);
  chart.addEventListener("pointerleave",showRange);
  new ResizeObserver(reveal).observe(chart);
  new MutationObserver(reveal).observe(chart,{subtree:true,attributes:true,attributeFilter:["data-pinned","data-matching-count"]});
  new MutationObserver(reveal).observe(chart,{childList:true,subtree:true,attributes:true,attributeFilter:["aria-pressed"]});
}

// Reuse the shared controller's form, including its inert state while submitting.
function setupScheduleLayout(by) {
  const dialog = by("scheduleDialog"), form = by("scheduleForm");
  const layout = by("desktopScheduleLayout").content;
  const heading = layout.querySelector(".decision-heading"), body = layout.querySelector(".decision-body");
  const actions = layout.querySelector(".tools"), existing = layout.querySelector(".schedule-existing");
  const title=heading.querySelector(".schedule-title > div");
  title.prepend(by("scheduleHeading"),by("scheduleDraftStatus"));
  dialog.setAttribute("aria-describedby","scheduleDestination");
  const message = body.querySelector(".schedule-message");
  message.append(by("scheduleLength"));
  by("schedulePrompt").autofocus = true;
  by("schedulePrompt").placeholder="Check the north pier seals";
  message.after(by("schedulePrompt"));
  body.querySelector(".schedule-time").append(by("scheduleAt").closest("label"),by("scheduleFrequency").closest("label"));
  const guidance = body.querySelector(".schedule-guidance");
  guidance.append(dialog.querySelector(":scope > p"));
  body.append(by("scheduleRecurrence"),by("scheduleTimeScope").parentElement,by("schedulePreview"),guidance,by("scheduleAttachmentNote"));
  const filesKept=document.createElement("small");
  filesKept.id="scheduleFilesKept";
  filesKept.hidden=true;
  actions.prepend(filesKept,by("discardScheduleDraft"),by("cancelScheduleEdit"));
  actions.append(by("saveSchedule"));
  existing.append(guidance.cloneNode(true),by("cancelSchedule"),by("editSchedule"));
  form.replaceChildren(body,actions);
  dialog.replaceChildren(heading,form,by("scheduledDetails"),by("scheduleStatus"),existing);
  by("dismissSchedule").onclick = () => by("closeSchedule").click();
}

// Keep the editor's controls and handlers while using the desktop dialog layout.
function setupWorkflowDialogs(by) {
  for (const [dialog,button] of [["jobsDialog","closeJobs"],["rulesDialog","closeRules"]]) {
    const root=by(dialog), title=root.querySelector("h2"), close=by(button);
    const heading=document.createElement("div");
    heading.className="decision-heading";
    title.before(heading);
    if (!title.id) title.id="rulesHeading";
    root.setAttribute("aria-labelledby",title.id);
    close.classList.add("dialog-close");
    close.title=close.getAttribute("aria-label") || close.textContent;
    close.setAttribute("aria-label",close.title);
    close.replaceChildren(sidebarGlyph("icon-close"));
    heading.append(title,close);
  }

  const jobs=by("desktopJobLayout").content;
  const chatJobs=by("chatJobContent"), launch=by("jobLaunch");
  by("closeJobs").before(by("jobScopeControls"));
  by("jobScopeControls").append(by("jobRefresh"),by("jobConfigure"));
  by("jobScopeLabel").firstChild.textContent="Scope ";
  const refreshJobs=by("jobRefresh");
  refreshJobs.setAttribute("aria-label",refreshJobs.title="Refresh jobs");
  refreshJobs.replaceChildren(sidebarGlyph("icon-reload"));
  chatJobs.prepend(chatJobs.querySelector("[role=status]"));
  chatJobs.append(launch);
  const location=jobs.querySelector(".job-location"), folder=location.querySelector(".job-folder");
  const jobHeading=document.createElement("h3");
  jobHeading.textContent="New job";
  launch.prepend(jobHeading);
  by("jobCommand").placeholder="e.g. node";
  by("jobCommand").setAttribute("aria-required","true");
  by("jobCommand").closest("label").firstChild.textContent="Program (required) ";
  const fullCommand=by("jobLongEdit");
  fullCommand.querySelector("summary").textContent="Edit full command";
  location.prepend(by("jobCommand").closest("label"),by("addJobArg"),fullCommand,by("jobArgs"));
  by("jobFolder").setAttribute("aria-describedby","jobWorkspacePath jobFolderError");
  by("jobFolder").before(jobs.querySelector("#jobWorkspaceName"));
  folder.append(by("jobFolder").closest("label"),by("jobBrowseFolder"));
  by("jobFields").prepend(location,jobs.querySelector("#jobWorkspacePath"),jobs.querySelector("#jobFolderError"));
  const preview=jobs.querySelector(".job-preview");
  preview.querySelector(".job-command-line").prepend(by("jobCommandPreview"));
  by("jobsDialog").addEventListener("close",()=>{preview.open=false;});
  by("jobPreview").replaceWith(preview);
  preview.id="jobPreview";
  preview.querySelector(".job-directory code").id="jobDirectory";
  const footer=jobs.querySelector(".job-footer");
  const draftActions=document.createElement("fieldset");
  draftActions.id="jobDraftActions";
  draftActions.setAttribute("aria-label","Command draft");
  draftActions.append(by("jobClear"),by("jobRecovery"),by("jobForgotten"));
  footer.prepend(preview,draftActions);
  footer.append(by("jobStart"));
  by("chatJobContent").after(footer);
  by("dismissJob").onclick=()=>by("jobsDialog").close();

  by("treeCreateForm").querySelector("summary").replaceChildren(by("desktopWorktreePrompt").content);
  const branch=by("treeCurrentBranch"), title=document.createElement("div");
  title.className="tree-branch";
  title.append(sidebarGlyph("icon-branch"),branch);
  for (const id of ["projectActionWorkspace","treeSelectedPath"]) {
    const path=by(id), card=by("desktopTreeLocation").content.firstElementChild.cloneNode(true);
    card.id=id+"Location";
    const name=card.querySelector("strong");
    name.id=id+"Name";
    if (id==="projectActionWorkspace") {
      name.replaceWith(title);
      title.append(name);
    }
    const short=card.querySelector("summary");
    short.id=id+"Short";
    function fitPath() {
      const full=path.textContent;
      if (!full || !short.clientWidth) return;
      short.textContent=full;
      if (short.scrollWidth<=short.clientWidth) return;
      const separator=full.includes("\\") ? "\\" : "/";
      const parts=full.split(separator).filter(Boolean);
      const root=full.startsWith(separator) ? separator : parts.shift()+separator;
      for (let count=parts.length-1;count>=1;count--) {
        const suffix="…"+separator+parts.slice(-count).join(separator);
        for (const prefix of [root,""]) {
          short.textContent=prefix+suffix;
          if (short.scrollWidth<=short.clientWidth) return;
        }
      }
      short.textContent=parts.at(-1) || full;
    }
    new ResizeObserver(fitPath).observe(short);
    new MutationObserver(fitPath).observe(path,{childList:true});
    card.querySelector("details").id=id+"Details";
    path.before(card);
    card.querySelector("details").append(path);
    const copy=card.querySelector("button");
    card.append(copy);
    copy.setAttribute("aria-describedby",id);
    copy.onclick=async()=>{
      const full=path.textContent;
      try {
        await window.codefactory.copyText(full);
        if (path.textContent===full) by("treesDialog").querySelector("[role=status]").textContent="Full path copied.";
      } catch {
        card.querySelector("details").open=true;
        by("treesDialog").querySelector("[role=status]").textContent="Could not copy. Select the full path below.";
      }
    };
  }
  const rules=by("desktopRulesLayout").content.querySelector(".decision-body");
  by("rulesPath").autofocus=true;
  by("rulesPath").closest("label").firstChild.textContent="Path ";
  by("rulesPath").placeholder="e.g. src/main.js";
  rules.querySelector(".rule-lookup").append(by("rulesPath").closest("label"),by("lookupRules"),by("ruleRecent"),by("rulePin"));
  const tools=by("ruleTools"), heading=rules.querySelector("h3");
  const find=document.createElement("details"), summary=document.createElement("summary");
  summary.textContent="Find in instructions";
  find.className="rule-search";
  find.append(summary,by("ruleFind").parentElement);
  find.ontoggle=()=>{if (find.open) by("ruleFind").focus();};
  const sourceHeader=document.createElement("div");
  sourceHeader.className="rule-source-heading";
  sourceHeader.append(heading,find);
  rules.append(tools,sourceHeader,by("ruleSources"),by("rulesDialog").querySelector("[role=status]"));
  by("rulesDialog").append(rules);
}

function setupConversationDialogs(by) {
  const heading = by("desktopRenameLayout").content.querySelector(".decision-heading");
  by("renameChatForm").prepend(heading);
  heading.prepend(by("renameChatHeading"));
  by("closeChatRename").onclick = () => by("renameChatDialog").close();
  by("saveChatTitle").before(by("cancelChatRename"));

  const dialog = by("restartDialog"), layout = by("desktopRestartLayout").content;

  by("restartHeading").textContent = "Restart or summarize";
  by("forkKeep").textContent = "Open draft in new chat";
  by("summarizeThrough").textContent = "Summarize in this chat";
  dialog.querySelector(".decision-body > p").remove();
  by("forkKeep").before(layout.querySelector("#cancelRestart"));
  by("cancelRestart").onclick = () => dialog.close();
  const search=document.createElement("div"), query=by("restartQuery").closest("label");
  search.className="restart-search";
  query.before(search);
  search.append(query,by("restartScope").closest("label"));
  by("restartContext").before(layout);
  dialog.addEventListener("close", () => { by("restartNew").checked = true; });
}

function setupPermissionLayout(by) {
  const dialog = by("actPermissionsDialog"), layout = by("desktopPermissionLayout").content;
  dialog.querySelector(".decision-heading").append(layout.querySelector("button"));
  by("dismissPermissions").onclick = () => by("cancelPermissions").click();
  const summary = by("permissionSummary");
  summary.setAttribute("role","status");
  dialog.querySelector(".decision-body").prepend(summary);
  const fields = by("permissionFields"), master = fields.querySelector(".permission-master");
  const counts=document.createElement("span");
  counts.id="permissionCount";
  fields.querySelector("legend").replaceChildren(counts);
  by("permissionFullLabel").textContent="Set all to Auto";
  // Keep the original inputs as the Auto values consumed by the shared permission controller.
  for (const label of fields.querySelectorAll("label:not(.permission-master)")) {
    const auto = label.querySelector("input"), ask = document.createElement("input");
    const row = document.createElement("div"), name = document.createElement("span");
    name.id = auto.id+"Label";
    name.textContent = label.textContent.trim();
    row.className = "permission-row";
    row.setAttribute("role","radiogroup");
    row.setAttribute("aria-labelledby",name.id);
    row.append(name);
    ask.id = auto.id+"Ask";
    for (const [input,value] of [[ask,"Ask"],[auto,"Auto"]]) {
      input.type = "radio";
      input.name = auto.id;
      const option = document.createElement("label");
      option.append(input,value);
      row.append(option);
    }
    label.replaceWith(row);
  }
  master.append(layout.querySelector("small"));
  const presets=document.createElement("div");
  presets.id="permissionPresets";
  presets.setAttribute("role","group");
  const scope=document.createElement("small");
  scope.id="permissionBulkScope";
  presets.setAttribute("aria-labelledby",scope.id);
  presets.append(master);
  fields.querySelector("legend").after(scope,presets);
  const review=document.createElement("div");
  review.id="permissionReview";
  review.hidden=true;
  review.setAttribute("aria-label","Pending permission changes");
  review.setAttribute("role","group");
  fields.after(review);
}

(() => {
  const by = id => document.getElementById(id);
  const settings = by("settingsDialog");
  setupScheduleLayout(by);
  setupWorkflowDialogs(by);
  setupPermissionLayout(by);
  setupConversationDialogs(by);
  const titleButton = by("conversationTitle"), rename = by("renameChat");
  titleButton.onclick = () => rename.click();
  const syncTitle = () => { titleButton.disabled = rename.hidden || rename.disabled; };
  by("conversationActionsMenu").addEventListener("beforetoggle", event => {
    if (event.newState === "open") by("conversationMenuTitle").textContent=titleButton.textContent;
  });
  syncTitle();
  new MutationObserver(syncTitle).observe(rename,{attributes:true,attributeFilter:["hidden","disabled"]});
  // Keep the primary review action anchored when the visible selection changes.
  const gitScope=by("gitReviewScope"),gitRefresh=by("gitReviewRefresh");
  gitScope.setAttribute("aria-label","Changes to review");
  gitScope.parentElement.replaceChildren(gitScope);
  gitRefresh.before(by("gitReviewPath"),by("gitReviewFiltersToggle"));
  gitRefresh.setAttribute("aria-label","Refresh");
  gitRefresh.replaceChildren(sidebarGlyph("icon-reload"));
  by("gitReviewFiltersToggle").hidden=false;
  by("gitReviewFilter").querySelector('[value="excluded"]').textContent="Unavailable";
  const bounds=document.createElement("details"), caption=document.createElement("summary");
  caption.textContent="Batch details";
  bounds.append(caption,by("gitReviewOther"));
  const allowance=document.createElement("progress");
  allowance.id="gitReviewAllowance";
  allowance.setAttribute("aria-label","Estimated input token use");
  allowance.hidden=true;
  const used=document.createElement("span");
  used.id="gitReviewUsed";
  used.hidden=true;
  by("gitReviewLimits").append(used,allowance,by("gitReviewIncluded"),bounds);
  const reviewBar=document.createElement("div");
  reviewBar.className="git-review-runbar";
  const batchScope=document.createElement("small");
  batchScope.id="gitBatchScope";
  batchScope.setAttribute("role","status");
  reviewBar.append(batchScope,by("gitReviewNextBatch"),by("gitReviewRestore"),by("gitReviewVisible"),by("runGitReview"));
  by("gitReviewDialog").append(reviewBar);
  const modelDialog = by("modelDialog");
  for (const [dialog,close] of [["routerDialog","routerClose"],["restartDialog","closeRestart"],["planDialog","closePlan"]]) {
    by(dialog).querySelector(".decision-heading").append(by(close));
  }
  const resourceLayout = by("desktopResourceLayout").content;
  const resourceHeader = resourceLayout.querySelector(".decision-heading");
  const resourceTitle = by("customizationsHeading"), resourceClose = by("cancelCustomizations");
  resourceTitle.before(resourceHeader);
  resourceClose.className = "dialog-close";
  resourceClose.setAttribute("aria-label","Close skills and agents");
  resourceClose.title = "Close skills and agents";
  resourceClose.replaceChildren(resourceHeader.querySelector("svg"));
  resourceHeader.append(resourceTitle,resourceClose);
  const columns = by("resourceFields").querySelector(".resource-columns");
  const [name,inChat] = columns.children;
  inChat.id="resourcePolicy";
  const totals = resourceLayout.querySelector(".resource-totals"), bulk = by("resourceFields").querySelector(".resource-bulk");
  bulk.before(totals);
  const workspace=totals.querySelector(".resource-bulk");
  workspace.firstElementChild.prepend(by("resourceBulkName"));
  workspace.append(by("resourceCount"));
  by("saveCustomizations").before(workspace.querySelector(".scope-save"));
  const chatNote=totals.querySelector(".resource-summary .scope-save");
  chatNote.parentElement.after(chatNote);
  bulk.className="resource-enable-all";
  bulk.prepend("Workspace");
  const all=document.createElement("span");
  const bulkCount=document.createElement("span");
  bulkCount.id="resourceBulkCount";
  bulkCount.textContent="All";
  all.append(by("toggleResourceGroup"),bulkCount);
  bulk.append(all);
  columns.removeAttribute("aria-hidden");
  columns.replaceChildren(name,resourceLayout.querySelector(".resource-tokens"),bulk,inChat);
  by("resourceSelected").removeAttribute("role");
  by("resourceChatTokens").before(by("resourceSelected"),resourceLayout.querySelector("#resourceActive"));
  by("resourceChatTokens").after(resourceLayout.querySelector("#resourcePending"),resourceLayout.querySelector("#resourceReturn"));
  by("resourceFilter").after(resourceLayout.querySelector("#resourceSearchScope"));
  by("resourceStatusFilter").append(new Option("Inactive choices","inactive"));
  by("resourceFilter").parentNode.after(resourceLayout.querySelector(".resource-tools"));
  by("customizationsDialog").querySelector(".resource-note").remove();
  const router = by("routerDialog"), routerEditor = by("routerEditor");
  const routerLayout = by("desktopRouterLayout").content;
  by("routerOrder").after(routerLayout.querySelector("#routerProfileFile"));
  const selectors = routerLayout.querySelector(".router-selectors");
  for (const id of ["routerPreset","routerTarget"]) {
    const label = router.querySelector('label[for="'+id+'"]');
    label.append(by(id));
    selectors.append(label);
  }
  selectors.append(by("routerOrderMode").closest("label"));
  routerEditor.prepend(selectors);
  const moves = by("routerMoves");
  by("routerOrder").before(routerLayout.querySelector(".router-columns"));
  moves.prepend(routerLayout.querySelector(".router-selected"));
  by("routerOrder").after(moves);
  for (const [id,label] of [["routerFirst","⇈ First"],["routerUp","↑ Up"],["routerDown","↓ Down"]]) {
    const control = by(id);
    control.title = control.textContent;
    control.textContent = label;
  }
  const routingDetails = routerLayout.querySelector("#routerDetails");
  routingDetails.append(by("routerHelp"));
  routerEditor.append(routingDetails);
  const suggestionSettings = routerLayout.querySelector("#routerSuggestions");
  suggestionSettings.append(router.querySelector('label[for="suggestionModel"]'),by("suggestionModel"),by("suggestionModelHelp"));
  routerEditor.after(suggestionSettings);
  const modelLayout = by("desktopModelLayout").content;
  const routing = modelLayout.querySelector(".model-routing"), footer = modelLayout.querySelector(".model-footer");
  const searchRow=modelLayout.querySelector(".model-search-row");
  modelDialog.querySelector(".model-top").after(searchRow);
  const modelSearch=by("modelSearch"), searchHint=modelSearch.placeholder;
  searchRow.prepend(modelSearch);
  modelSearch.setAttribute("aria-description",searchHint);
  const measureHint=document.createElement("canvas").getContext("2d");
  new ResizeObserver(([entry])=>{
    measureHint.font=getComputedStyle(modelSearch).font;
    modelSearch.placeholder=entry.contentRect.width>=measureHint.measureText(searchHint).width+8 ? searchHint : "Search models";
  }).observe(modelSearch);
  by("modelEmpty").after(modelLayout.querySelector("#modelUnknown"), modelLayout.querySelector("#modelAlternatives"));
  searchRow.append(modelLayout.querySelector("#modelSort"));
  const filterRow = modelLayout.querySelector(".model-filter-row");
  by("modelFilters").before(filterRow);
  const restrictions=document.createElement("span");
  restrictions.className="model-restrictions";
  restrictions.setAttribute("role","group");
  restrictions.setAttribute("aria-label","Additional filters");
  const favorites=by("modelFilters").querySelector('[data-filter="favorites"]');
  favorites.textContent="Starred only";
  favorites.setAttribute("aria-description","Show only models saved to Favorites.");
  restrictions.append(favorites,by("modelFitFilter"),modelLayout.querySelector("#modelReplyFilter"),modelLayout.querySelector("#modelSampleFilter"));
  by("modelFilters").append(restrictions);
  const modelResults=modelDialog.querySelector(".model-results");
  const limitRow=document.createElement("div"), limits=modelLayout.querySelector("#modelLimits");
  limitRow.className="model-limit-row";
  limitRow.append(limits,modelLayout.querySelector(".model-calculator"));
  filterRow.append(by("modelFilters"),modelResults);
  filterRow.after(limitRow,routing);
  // Only a short, passive count can share the summary. Leave Clear filters in tab order.
  const fitCount=new ResizeObserver(()=>{
    const short=by("modelClearFilters").hidden && !limits.hidden && modelResults.offsetWidth<100;
    const wrap=by("modelFilters").offsetWidth+modelResults.offsetWidth+12>filterRow.clientWidth;
    const home=short && wrap ? limitRow : filterRow;
    if (modelResults.parentNode!==home) home.append(modelResults);
  });
  for (const el of [by("modelFilters"),filterRow,modelResults,limits]) fitCount.observe(el);
  by("modelList").after(modelLayout.querySelector("#modelCapacityDetail"));
  by("closeModels").before(by("modelAutomatic"));
  const draftFields=document.createElement("div");
  draftFields.className="model-draft-fields";
  draftFields.append(by("modelDraftEstimate"),footer.querySelector("#replyEstimateLabel"));
  draftFields.append(footer.querySelector("#estimateProblem"),footer.querySelector("#clearEstimate"));
  by("modelColumns").before(draftFields);
  footer.append(by("modelKeys"));
  modelDialog.append(footer);

  const usageDetails = by("desktopUsageDetails");
  const mailDialog=by("mailDialog"), mailToolbar=mailDialog.querySelector(".mail-toolbar");
  by("mailHeading").before(by("desktopMailIcon").content);
  mailDialog.querySelector(".mail-heading").append(by("closeMail"));
  mailDialog.querySelector(".mail-body").before(mailToolbar);
  const inboxTitle=mailToolbar.querySelector("h3"), refresh=by("refreshMail");
  const subject=document.createElement("span");
  subject.className="mail-subject";
  const mailbox=document.createElement("div"), inbox=document.createElement("button"), sent=by("mailSentToggle");
  mailbox.className="mailbox-switch";
  mailbox.setAttribute("role","group");
  mailbox.setAttribute("aria-label","Mailbox");
  inbox.id="mailInboxToggle";
  inbox.type="button";
  inbox.textContent=inboxTitle.textContent;
  inbox.setAttribute("aria-controls","inbox");
  sent.setAttribute("aria-controls","mailSent");
  inbox.setAttribute("aria-pressed","true");
  sent.setAttribute("aria-pressed","false");
  mailbox.append(inbox,sent);
  inboxTitle.replaceWith(mailbox);
  mailDialog.querySelector(".mail-heading").append(subject);
  const syncInbox=()=>{
    subject.title=subject.textContent="For "+by("conversationTitle").textContent;
    subject.tabIndex=0;
  };
  new MutationObserver(syncInbox).observe(by("conversationTitle"),{childList:true,subtree:true,characterData:true});
  syncInbox();
  refresh.setAttribute("aria-label",refresh.title="Refresh inbox");
  refresh.replaceChildren(sidebarGlyph("icon-reload"),"Refresh");
  mailToolbar.insertBefore(refresh,by("newMail"));
  mailToolbar.append(by("sendMail"));
  by("newMail").hidden=false;
  by("mailCompose").hidden=true;

  // Keep the shared editor forms expanded in VS Code. Desktop has a fixed action footer.
  const mcpHelp=by("mcpOverview").querySelector(".mcp-help");
  const profile=document.createElement("small");
  profile.id="mcpProfile";
  profile.tabIndex=0;
  by("mcpOverview").before(profile);
  mcpHelp.before(by("mcpEmpty"));
  mcpHelp.textContent="Act can use enabled servers in chats with this profile.";
  for (const id of ["adoName","adoCollection","adoPatEnv","adoVersion"]) {
    const input=by(id),label=input.parentElement,caption=document.createElement("span");
    caption.className="ado-label";
    caption.append(label.firstChild);
    label.prepend(caption);
    input.required=true;
  }
  const patHint=document.createElement("small");
  patHint.id="adoVariableHelp";
  patHint.textContent="Never paste a token here.";
  by("adoPatEnv").previousElementSibling.textContent="Environment variable name";
  by("adoPatEnv").placeholder="e.g. AZURE_DEVOPS_PAT";
  by("adoPatEnv").setAttribute("aria-describedby","adoVariableHelp adoTokenHint");
  by("adoName").setAttribute("aria-describedby","adoNameHint");
  by("adoCollection").setAttribute("aria-describedby","adoCollectionHint");
  const save=by("adoForm").querySelector("button[type=submit]");
  const needed=document.createElement("div");
  needed.id="adoRequired";
  needed.setAttribute("aria-live","polite");
  save.before(needed);
  for (const id of ["adoName","adoCollection","adoPatEnv","adoVersion"]) {
    const field=by(id), required=document.createElement("small"), error=document.createElement("small");
    required.className="ado-required";
    required.textContent="Required";
    required.setAttribute("aria-hidden","true");
    error.className="ado-problem";
    error.id=id+"Problem";
    error.setAttribute("role","status");
    error.hidden=required.hidden=true;
    field.previousElementSibling.append(required);
    field.after(error);
    field.setAttribute("aria-describedby",[(field.getAttribute("aria-describedby") || ""),error.id].join(" ").trim());
  }
  by("adoAuth").closest(".ado-field").before(patHint);
  save.setAttribute("aria-describedby",needed.id);
  by("adoDefaults").open=false;
  by("adoDefaults").addEventListener("invalid",()=>{by("adoDefaults").open=true;},true);
  by("adoDialog").addEventListener("close",()=>{by("adoDefaults").open=false;});
  const timeout=by("mcpTimeout").parentElement;
  by("mcpCommand").parentElement.after(by("mcpProgram"),timeout,by("mcpEnabled").parentElement);
  by("mcpArgs").before(by("mcpAddArg"));
  by("mcpEnv").before(by("mcpAddEnv"));

  const reportForm=by("reportForm"), reportFiling=by("reportFiling");
  by("closeReport").hidden=false;
  by("closeReport").onclick=()=>by("reportDialog").close();
  reportForm.querySelector('label[for="description"]').textContent="What happened, and what did you expect?";
  by("description").removeAttribute("placeholder");
  reportFiling.querySelector("summary").hidden=false;
  by("reportDialog").addEventListener("beforetoggle",event=>{
    if (event.newState==="open") reportFiling.open=false;
  });
  reportForm.querySelector(".report-receipt").append(by("openLocalReport"));
  const reportFooter=reportForm.querySelector(".report-footer");
  const receipt=document.createElement("button"), inspect=document.createElement("button");
  receipt.type=inspect.type="button";
  receipt.hidden=inspect.hidden=true;
  receipt.id="reportSavedLink";inspect.id="reportHiddenSelection";
  receipt.onclick=()=>by("openLocalReport").click();
  reportFooter.prepend(inspect,receipt);
  const nextSave=document.createElement("span");
  nextSave.id="reportNextSave";
  nextSave.setAttribute("role","status");
  reportFooter.append(nextSave,by("saveLocalReport"));
  const usageDialog = by("insightsDialog");
  const estimate = by("insightContext"), nextRequest = by("nextRequestOverview");
  estimate.previousElementSibling.remove();
  by("usageContextShare").before(estimate);
  by("usageSpendingShare").before(by("insightCost"));
  const usageOverview = by("desktopUsageTotals").content.querySelector("#conversationOverview");
  usageDialog.querySelector(".usage-overview").replaceWith(by("usageMeters"),usageOverview);
  usageOverview.prepend(by("insightOverviewHeading"));
  const summaryActions=usageDialog.querySelector(".usage-exports"), summaryToggle=by("summaryToggle"), summaryMenu=by("summaryMenu");
  by("copySummary").textContent="Copy whole conversation summary";
  by("copySummary").after(by("copyMatchingCalls"));
  by("inferenceFailure").append(" ",by("copyFailure"));
  const compactUsage=matchMedia("(max-width: 650px)");
  by("saveSummary").textContent="Export summary (Markdown)";
  function fitSummaryActions() {
    if (summaryMenu.matches(":popover-open")) summaryMenu.hidePopover();
    const restore=summaryActions.contains(document.activeElement) || document.activeElement===summaryToggle;
    summaryToggle.hidden=!compactUsage.matches;
    (compactUsage.matches ? summaryMenu : usageOverview).append(summaryActions);
    if (restore) (compactUsage.matches ? summaryToggle : by("copySummary")).focus({preventScroll:true});
  }
  compactUsage.addEventListener("change",fitSummaryActions);
  fitSummaryActions();
  const budgetSection=by("usageBudgetDetails"), editThreshold=by("usageEditThreshold");
  by("usageMeters").append(budgetSection);
  budgetSection.querySelector("summary").hidden=true;
  budgetSection.ontoggle=()=>{
    const expanded=budgetSection.open;
    editThreshold.setAttribute("aria-expanded",String(expanded));
    editThreshold.title=expanded ? "Close budget editor" : "Edit threshold";
    editThreshold.setAttribute("aria-label",editThreshold.title);
    editThreshold.querySelector("use").setAttribute("href",expanded ? "#cf-icon-close" : "#cf-icon-rename");
  };
  // Keep the failure shortcut outside the native disclosure's click target.
  const historyEntry=by("usageHistoryEntry"), historyDetails=by("usageInferenceDetails");
  historyDetails.before(historyEntry);
  historyEntry.prepend(historyDetails);
  usageOverview.after(by("providerBudgetInline"));
  by("usageTokenDetails").querySelector("summary").after(by("usageMix"));
  const historyStats=by("inferenceHistoryStats");
  by("budgetForm").after(by("proposedThreshold"));
  by("inferenceModel").before(by("inferenceOrder"));
  const filters=by("usageFilters");
  by("inferenceOrder").before(filters);
  filters.onclick=()=>{
    filters.setAttribute("aria-expanded",String(filters.getAttribute("aria-expanded")!=="true"));
    filters.textContent=filters.getAttribute("aria-expanded")==="true" ? filters.dataset.expanded || "Filters ▴" : filters.dataset.scope;
    by("callComparison").classList.remove("metrics-open");
    if (filters.getAttribute("aria-expanded")==="true") revealUsageControls(historyHeader);
  };
  by("failedInferences").after(by("exportCalls"));
  const historyHeader=by("exportCalls").closest(".summary-header");
  historyHeader.before(by("callNavigation"),by("callComparison"));
  const navigation=by("callNavigation");
  new ResizeObserver(()=>{
    usageDialog.style.setProperty("--call-nav-height",navigation.offsetHeight+"px");
  }).observe(navigation);
  historyHeader.after(by("matchingUsage"),by("usageCauses"),by("exportCallOptions"));
  historyHeader.before(by("interveningCalls"));
  historyDetails.querySelector("summary").after(by("usageOverviewBack"));
  by("usageOverviewBack").onclick=()=>{
    historyDetails.open=false;
    usageBody.scrollTop=0;
    by("closeInsights").focus({preventScroll:true});
  };
  const exportOptions=by("exportCallOptions"), usageBody=usageDialog.querySelector(".insights-body");
  // Only repair a clipped meter after changing layout. Never snap a user's scroll.
  function alignHistory() {
    if (!usageDialog.open || !historyDetails.open || !usageBody.scrollTop) return;
    const edge=usageBody.getBoundingClientRect().top;
    const budget=by("conversationSpending").getBoundingClientRect();
    if (budget.top<edge && budget.bottom>edge)
      historyDetails.querySelector("summary").scrollIntoView({block:"start"});
  }
  historyDetails.addEventListener("toggle",alignHistory);
  window.addEventListener("resize",alignHistory);
  // On short windows, keep the comparison and selected rows in the normal scroll flow.
  const exportToggle=by("exportCalls"), shortUsage=matchMedia("(max-height: 640px)");
  function revealUsageControls(panel) {
    requestAnimationFrame(()=>{
      if (!usageDialog.open || !panel.offsetHeight) return;
      const comparison=by("callComparison");
      const top=comparison.hidden ? panel : comparison;
      const height=panel.getBoundingClientRect().bottom-top.getBoundingClientRect().top;
      // Include the complete comparison when it fits above the expanded controls.
      if (height+navigation.offsetHeight+8<=usageBody.clientHeight)
        top.scrollIntoView({block:"start"});
      else panel.scrollIntoView({block:"nearest"});
    });
  }
  let exportScroll;
  by("callExportScope").setAttribute("aria-labelledby","exportScopeHeading");
  by("closeCallExport").onclick=()=>{
    closeInlineExport();
    if (exportOptions.matches(":popover-open")) exportOptions.hidePopover();
    exportToggle.focus();
    exportToggle.scrollIntoView({block:"nearest"});
  };
  function closeInlineExport() {
    if (!exportOptions.hasAttribute("data-inline")) return;
    exportOptions.removeAttribute("data-inline");
    exportOptions.popover="auto";
    exportToggle.setAttribute("aria-expanded","false");
    if (exportScroll!==undefined && usageDialog.open) usageBody.scrollTop=exportScroll;
    exportScroll=undefined;
  }
  exportToggle.addEventListener("click",event=>{
    if (exportOptions.hasAttribute("data-inline")) {
      event.preventDefault();
      closeInlineExport();
    } else if (shortUsage.matches && !exportOptions.matches(":popover-open")) {
      event.preventDefault();
      exportScroll=usageBody.scrollTop;
      exportOptions.removeAttribute("popover");
      exportOptions.removeAttribute("style");
      exportOptions.dataset.inline="";
      exportToggle.setAttribute("aria-expanded","true");
      revealUsageControls(exportOptions);
    }
  });
  usageDialog.addEventListener("keydown",event=>{
    if (event.key==="Escape" && exportOptions.hasAttribute("data-inline")) {
      event.preventDefault();
      closeInlineExport();
      exportToggle.focus({preventScroll:true});
    }
  });
  usageDialog.addEventListener("close",closeInlineExport);
  shortUsage.addEventListener("change",()=>{
    if (!usageDialog.open) return;
    const focused=exportOptions.contains(document.activeElement) ? document.activeElement : null;
    if (shortUsage.matches && exportOptions.matches(":popover-open")) {
      exportOptions.hidePopover();
      exportScroll=usageBody.scrollTop;
      exportOptions.removeAttribute("popover");
      exportOptions.removeAttribute("style");
      exportOptions.dataset.inline="";
      revealUsageControls(exportOptions);
    } else if (!shortUsage.matches && exportOptions.hasAttribute("data-inline")) {
      closeInlineExport();
      exportOptions.showPopover({source:exportToggle});
      positionExport();
    } else return;
    exportToggle.setAttribute("aria-expanded","true");
    requestAnimationFrame(()=>{
      if (!focused || !exportOptions.contains(focused)) return;
      focused.focus({preventScroll:true});
      focused.scrollIntoView({block:"nearest"});
    });
  });
  function positionExport() {
    if (!usageDialog.open || !exportOptions.matches(":popover-open")) return;
    const bounds=usageDialog.getBoundingClientRect(), trigger=by("exportCalls").getBoundingClientRect();
    const top=bounds.top+8, bottom=bounds.bottom-8;
    const above=trigger.top-6-top, below=bottom-trigger.bottom-6;
    const style=exportOptions.style;
    style.maxWidth=bounds.width-16+"px";
    const placeAbove=above>=exportOptions.scrollHeight+2 || above>=below;
    style.maxHeight=Math.min(bottom-top,Math.max(above,below))+"px";
    const box=exportOptions.getBoundingClientRect();
    const y=placeAbove ? trigger.top-6-box.height : trigger.bottom+6;
    style.top=Math.max(top,Math.min(y,bottom-box.height))+"px";
    style.left=Math.max(bounds.left+8,Math.min(trigger.right,bounds.right-8)-box.width)+"px";
  }
  exportOptions.addEventListener("toggle",positionExport);
  usageBody.addEventListener("scroll",positionExport);
  window.addEventListener("resize",positionExport);
  new ResizeObserver(positionExport).observe(exportOptions);
  by("newerInferences").after(by("latestInference"));
  historyStats.append(by("insightStart").closest("dl"),by("inferenceTotals"),by("inferenceMix"));
  by("inferenceHistoryFull").after(historyStats);
  const callDetails=document.createElement("div");
  callDetails.className="call-details";
  by("inferenceDetails").before(callDetails);
  callDetails.append(by("selectedInference"),by("inferenceFailure"),by("inferenceDetails"),by("inferenceMissing"));
  setupInferenceViewport(by);
  usageDetails.remove();
  function resetUsageView() {
    for (const section of usageDialog.querySelectorAll(".usage-section")) section.open=false;
    historyStats.open=false;
    usageDialog.querySelector(".insights-body").scrollTop=0;
  }
  resetUsageView();
  // A queued close event can arrive after the next visit has already opened.
  const expandedHistories=new Set();
  const api = window.codefactory;
  let usageChat;
  window.codefactory.onMessage(message=>{
    if (message.type==="location") usageChat=message.draftKey;
  });
  usageDialog.addEventListener("beforetoggle",event=>{
    if (event.newState==="closed") {
      if (usageChat && historyDetails.open) expandedHistories.add(usageChat);
      else expandedHistories.delete(usageChat);
      resetUsageView();
    } else if (expandedHistories.has(usageChat)) {
      historyDetails.open=true;
      requestAnimationFrame(()=>{
        if (usageDialog.open && historyDetails.open && !budgetSection.open)
          (by("inferenceFailure").hidden ? historyDetails : by("inferenceFailure")).scrollIntoView({block:"center"});
      });
    }
  });
  by("setup").addEventListener("click", () => settings.close());
  // Swap native dialogs rather than nesting them. Detail dialogs keep their
  // existing cancel, pending-write and unsaved-change handling.
  for (const prefix of ["mcp","ado","router"]) {
    const detail=by(prefix+"Dialog"), trigger=by(prefix+"Settings"), close=by(prefix+"Close");
    const back=document.createElement("button");
    back.className="settings-back";
    back.type="button";
    back.textContent="← Settings";
    back.setAttribute("aria-label","Back to settings");
    detail.querySelector(".decision-heading").prepend(back);
    let destination;
    detail.addEventListener("beforetoggle",event=>{
      if (event.newState!=="open") return;
      destination=null;
      back.hidden=!settings.open;
      if (settings.open) settings.close();
    });
    function leave(to) {
      if (close.disabled) return;
      destination=to;
      close.click();
    }
    by("settingsDiscardDialog").addEventListener("close",()=>{
      if (detail.open) destination=null;
    });
    back.onclick=()=>leave("settings");
    if (prefix==="router") by("routerProfileFile").onclick=()=>leave("profile");
    close.addEventListener("click",event=>{ if (event.isTrusted) destination=null; },true);
    detail.addEventListener("cancel",()=>{ destination=back.hidden ? null : "settings"; },true);
    detail.addEventListener("close",()=>{
      if (detail.open || !destination) return;
      if (destination==="profile") settings.querySelector('[data-settings-file="profile"]').click();
      else {
        settings.showModal();
        trigger.focus({preventScroll:true});
      }
      destination=null;
    });
  }
  const removalDialog = by("chatRemovalDialog");
  let removalRequest;
  function finishRemoval(choice) {
    const request = removalRequest;
    removalRequest = undefined;
    removalDialog.close();
    if (request?.resolve) {request.resolve(choice);return;}
    if (request) api.postMessage({type:"resolveChatRemoval",conversationKey:request.conversationKey,ticket:request.ticket,choice});
  }
  let sidebarDecision,removalDraftKey;
  const removalAttachments=new Set();
  function showRemovalDetail(preview,draft,hasDraft) {
    const details=by("chatRemovalDraft");
    details.hidden=!hasDraft;
    details.open=false;
    details.querySelector("p").textContent=draft || "Review attachments and queued messages in the chat before deleting.";
    by("chatRemovalDetail").textContent=[preview?.project,preview?.turns?.[0]?.prompt,preview?.key?.split(".").at(-1)?.slice(0,8),
      hasDraft ? "Unsent draft" : "No unsent draft in this tab"].filter(Boolean).join(" · ");
  }
  function removalText(key) {
    if (key===removalDraftKey) return by("prompt").value;
    return (api.secondary ? sessionStorage : localStorage).getItem("codefactory.draft."+key) || "";
  }
  window.confirmSidebarRemoval=async (preview,session,choice)=>{
    if (removalRequest || document.querySelector("dialog[open]")) return false;
    const text=removalText(preview.key);
    by("chatRemovalTitle").textContent=session.title || "Untitled conversation";
    const archive=choice==="archive";
    by("chatRemovalHeading").textContent=archive ? "Archive this conversation?" : "Delete this conversation?";
    removalDialog.querySelector('[value="delete"]').hidden=archive;
    removalDialog.querySelector('[value="archive"]').hidden=!archive;
    by("chatRemovalHelp").textContent=archive ? "Restore an archived conversation from Archived chats." :
      "Deleting permanently removes this conversation and its draft.";
    showRemovalDetail(preview,text,!!(text || removalAttachments.has(preview.key) || session.hasDraft || session.draftTab || session.firstDraft));
    const accepted=await new Promise(resolve=>{
      removalRequest={resolve};
      removalDialog.showModal();
    });
    if (accepted!==choice) return false;
    // The host issues its one-use removal ticket only once it owns the selected
    // session. Reuse this explicit decision only for this exact navigation.
    sidebarDecision={nonce:crypto.randomUUID(),choice,text,key:preview.key,expires:Date.now()+10000};
    return sidebarDecision.nonce;
  };
  removalDialog.querySelector("form").onsubmit = event => {
    event.preventDefault();
    finishRemoval(event.submitter?.value || "cancel");
  };
  removalDialog.oncancel = event => { event.preventDefault(); finishRemoval("cancel"); };
  const fileDialog = by("settingsFileDialog"), externalFile = by("openSettingsFileExternally");
  const createNote = by("createMemoryFromFile");
  const noteActions={user:"Create personal note",project:"Create project note",workspace:"Create folder note"};
  createNote.onclick = () => {
    const kind = selectedFile?.kind, memory = by("memory");
    if (!noteActions[kind] || memory.disabled) return;
    fileDialog.close();
    memory.dataset.newScope = kind;
    memory.click();
    delete memory.dataset.newScope;
  };
  const filePath = by("settingsFilePath"), fileContents = by("settingsFileContents"), fileStatus = by("settingsFileStatus");
  const profileTools=by("profileTools"), format=by("profileFormat"), find=by("profileFind"), term=by("profileTerm");
  let rawProfile="", formattedProfile, formatted=false, matches=[], hit=-1;
  function showHit(step) {
    matches[hit]?.removeAttribute("aria-current");
    hit=matches.length ? (hit+matches.length+step)%matches.length : -1;
    by("profileCount").textContent=term.value ? (hit+1)+" of "+matches.length : "";
    by("profileBack").disabled=by("profileNext").disabled=hit<0;
    const mark=matches[hit];
    if (!mark) return;
    for (let parent=mark.closest("details");parent;parent=parent.parentElement.closest("details")) parent.open=true;
    mark.setAttribute("aria-current","true");
    mark.scrollIntoView({block:"nearest"});
  }
  function drawProfile() {
    const top=fileContents.scrollTop;
    matches=[];
    hit=-1;
    const needle=find.hidden ? "" : term.value;
    const re=needle && new RegExp(RegExp.escape(needle),"giu");
    function write(node,text) {
      let last=0;
      if (re) for (const match of text.matchAll(re)) {
        const mark=document.createElement("mark");
        mark.textContent=match[0];
        node.append(text.slice(last,match.index),mark);
        matches.push(mark);
        last=match.index+match[0].length;
      }
      node.append(text.slice(last));
    }
    fileContents.replaceChildren();
    format.textContent=formatted ? "Raw JSON" : "Format JSON";
    format.setAttribute("aria-pressed",String(formatted));
    if (!formatted) write(fileContents,rawProfile);
    else {
      let node=fileContents;
      for (const line of formattedProfile.split("\n")) {
        if (/[{[]$/.test(line)) {
          const block=document.createElement("details"), title=document.createElement("summary");
          block.open=true;
          block.append(title);
          node.append(block);
          node=block;
          write(title,line);
        } else {
          write(node,line+"\n");
          if (/^\s*[}\]],?$/.test(line)) node=node.parentElement;
        }
      }
    }
    fileContents.scrollTop=top;
    showHit(1);
  }
  format.onclick=()=>{formatted=!formatted;drawProfile();};
  const openFind=()=>{find.hidden=false;term.focus();term.select();};
  by("profileSearch").onclick=openFind;
  by("profileBack").onclick=()=>showHit(-1);
  by("profileNext").onclick=()=>showHit(1);
  term.oninput=drawProfile;
  by("profileEnd").onclick=()=>{
    find.hidden=true;
    term.value="";
    for (const mark of matches) mark.replaceWith(mark.textContent);
    matches=[];
    fileContents.focus({preventScroll:true});
  };
  window.addEventListener("keydown",event=>{
    if (!fileDialog.open || profileTools.hidden) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") openFind();
    else if (!find.hidden && event.key==="Escape") by("profileEnd").click();
    else if (!find.hidden && (event.key==="F3" || event.key==="Enter" && event.target===term)) showHit(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  const rawMemory=by("settingsRawMemory"), notesView=by("settingsMemoryNotes");
  function showMemoryFile(raw) {
    fileContents.hidden=!raw;
    notesView.hidden=raw;
    rawMemory.textContent=raw ? "Readable notes" : "Raw Markdown";
  }
  rawMemory.onclick=()=>showMemoryFile(fileContents.hidden);
  function displayNotes(notes,kind) {
    const scope={user:"User · all projects",workspace:"Project · current folder",project:"Project · all folders"}[kind];
    notesView.replaceChildren(...notes.map(note=>{
      const item=document.createElement("article"), label=document.createElement("small"), text=document.createElement("p");
      label.textContent=[scope,memoryOriginLabel(note.origin),note.applyMode==="always" ? "Always apply" : "When relevant"].join(" · ");
      text.textContent=note.text;
      const edit=document.createElement("button");
      edit.type="button";
      edit.textContent="Edit";
      edit.className="side-small";
      edit.style.float="right";
      edit.title="Edit this note in Memory";
      edit.onclick=()=>{
        const memory=by("memory"), editor=by("memoryDialog"), request=selectedFile;
        if (memory.disabled) {fileStatus.textContent="Finish the current turn to edit this note.";return;}
        const position=notesView.scrollTop;
        editor.dataset.returnNote=memory.dataset.editId=note.id;
        memory.click();
        delete memory.dataset.editId;
        if (!editor.open) {delete editor.dataset.returnNote;return;}
        editor.addEventListener("close", async ()=>{
          delete editor.dataset.returnNote;
          try {
            const result=await api.settingsFile(kind);
            if (selectedFile!==request || !fileDialog.open || result.file!==request.path) return;
            fileContents.textContent=result.text || "";
            displayNotes(result.notes || [],kind);
            notesView.scrollTop=position;
            const i=result.notes?.findIndex(current=>current.id===note.id);
            notesView.children[i]?.querySelector("button")?.focus({preventScroll:true});
          } catch (error) {if (selectedFile===request) fileStatus.textContent=error.message;}
        },{once:true});
      };
      item.append(edit,label,text);
      return item;
    }));
    if (!notes.length) notesView.textContent="No notes saved in this file.";
    rawMemory.hidden=false;
    showMemoryFile(false);
  }
  let selectedFile;
  fileDialog.addEventListener("beforetoggle", event => {
    if (event.newState !== "closed") return;
    selectedFile = undefined;
    fileDialog.classList.remove("center-file");
    profileTools.hidden=find.hidden=true;
    term.value=rawProfile="";
    formattedProfile=undefined;
    formatted=false;
    matches=[];
    createNote.hidden = true;
    notesView.hidden=rawMemory.hidden=true;
    notesView.replaceChildren();
    fileContents.hidden=false;

    fileContents.textContent = filePath.textContent = fileStatus.textContent = "";
    externalFile.hidden = true;
  });
  fileDialog.querySelector("form").addEventListener("submit",event => {
    if (!fileDialog.classList.contains("center-file")) return;
    event.preventDefault();
    fileDialog.close();
    settings.showModal();
  });
  for (const button of settings.querySelectorAll("[data-settings-file]")) {
    button.onclick = async () => {
      const request = {kind:button.dataset.settingsFile};
      selectedFile = request;
      by("settingsFileHeading").textContent = {profile:"Provider profile file",user:"User memory file",project:"Project notes · all folders",workspace:"Project notes · current repository"}[request.kind];
      fileStatus.textContent = "Loading file…";
      settings.close();
      document.querySelector("main").append(fileDialog);
      fileDialog.classList.add("center-file");
      fileDialog.show();
      try {
        const result = await api.settingsFile(request.kind);
        if (selectedFile !== request) return;
        filePath.textContent = request.path = result.file;
        fileContents.textContent = result.text || "";
        if (request.kind==="profile" && result.text) {
          profileTools.hidden=false;
          rawProfile=result.text;
          try { formattedProfile=JSON.stringify(JSON.parse(rawProfile),null,2); }
          catch { formattedProfile=undefined; }
          format.hidden=!formattedProfile;
          drawProfile();
        }
        if (result.notes) displayNotes(result.notes,request.kind);
        fileStatus.textContent = result.missing ? (request.kind === "profile"
          ? "This profile file does not exist. Use Choose profile in Settings to select a file."
          : "This memory file does not exist yet. Save a note for this scope in Memory to create it.") : "";
        externalFile.hidden = !result.canOpen;
        if (result.missing && noteActions[request.kind]) {
          createNote.textContent = noteActions[request.kind];
          createNote.hidden = false;
          createNote.disabled = by("memory").disabled;
        }
      } catch (error) {
        if (selectedFile === request) fileStatus.textContent = error.message;
      }
    };
  }
  externalFile.onclick = async () => {
    const request = selectedFile;
    if (!request?.path) return;
    try { await api.settingsFile(request.kind,request.path); }
    catch (error) { if (selectedFile === request) fileStatus.textContent = error.message; }
  };
  const workspaceMenu = by("workspaceMenuToggle");
  function comparableName(name) {
    return name.normalize("NFC").toLowerCase().replace(/[\p{P}\s]+/gu,"");
  }
  by("starterActions").onclick = event => {
    const text=event.target.closest("[data-starter]")?.dataset.starter, draft=by("prompt");
    if (!text || draft.value || draft.readOnly || draft.disabled) return;
    draft.setRangeText(text,0,0,"end");
    draft.dispatchEvent(new Event("input",{bubbles:true}));
    draft.focus();
  };
  by("welcomeWorkspace").onclick = () => api.postMessage({type:"chooseWorkspace"});
  by("welcomeProfile").onclick = () => api.postMessage({type:"setup"});
  api.onMessage(message => {
    if (message.type==="location") removalDraftKey=message.draftKey;
    if (message.type==="attached" || message.type==="deletedChatDraft") {
      if (message.items?.length) removalAttachments.add(message.draftKey);
      else removalAttachments.delete(message.draftKey);
    }
    if (message.type === "chooseChatRemoval") {
      const pending=sidebarDecision;
      sidebarDecision=undefined;
      const text=removalDraftKey && removalText(removalDraftKey);
      if (pending && pending.nonce===message.removalDecision && pending.key===removalDraftKey && pending.choice===message.choice && pending.expires>=Date.now() && pending.text===text) {
        api.postMessage({type:"resolveChatRemoval",conversationKey:message.conversationKey,ticket:message.ticket,choice:message.choice});
        return;
      }
      const identity={key:removalDraftKey,turns:[{prompt:by("chat").querySelector(".user .turn-body")?.innerText.slice(0,220)}]};
      showRemovalDetail(identity,text,!!(text || removalAttachments.has(removalDraftKey)));
      removalRequest = message;
      by("chatRemovalTitle").textContent = message.title;
      const archive = message.choice !== "delete", remove = message.choice !== "archive";
      removalDialog.querySelector('[value="archive"]').hidden = !archive;
      removalDialog.querySelector('[value="delete"]').hidden = !remove;
      by("chatRemovalHeading").textContent = archive && remove ? "Archive or delete this conversation?"
        : archive ? "Archive this conversation?" : "Delete this conversation?";
      const archiveHelp = "Restore an archived conversation from Archived chats." +
        (api.secondary ? " Reopen it in this tab to continue its private draft." : "");
      by("chatRemovalHelp").textContent = [archive && archiveHelp,remove && "Deleting permanently removes the conversation and its draft."].filter(Boolean).join(" ");
      if (!removalDialog.open) removalDialog.showModal();
    } else if (removalDialog.open && (message.type === "clear" ||
        (message.type === "dismissChatRemoval" && message.conversationKey === removalRequest?.conversationKey))) {
      removalRequest?.resolve?.("cancel");
      removalRequest = undefined;
      removalDialog.close();
    }
    if (message.type === "ready") {
      const firstMessage = !message.sessionId;
      by("composer").closest("main").classList.toggle("new-conversation",firstMessage);

      by("useFollowup").setAttribute("aria-label",firstMessage ? "Use suggested first message in draft" : "Use suggested follow-up in draft");
    }
    if (message.type !== "desktopSetup") return;
    by("checkBranchPR").disabled = !message.workspace;
    const project = message.projects?.find(item => item.id === message.projectId);
    const projectLabel = by("activeProjectName");
    projectLabel.hidden = !project;
    projectLabel.title = project?.name || "";
    // Let CSS trim the middle only when the header runs out of room. Keep
    // joined characters intact at the split, including emoji and accents.
    const letters = [...new Intl.Segmenter().segment(projectLabel.title)].map(part=>part.segment);
    const tail = document.createElement("span");
    tail.textContent = letters.splice(Math.ceil(letters.length * .65)).join("");
    const start = document.createElement("span");
    start.textContent = letters.join("");
    projectLabel.replaceChildren(start,tail);
    const folder = message.recentWorkspaces.find(dir => dir.path === message.activePath);
    by("starterHeading").hidden = !message.profileName || !message.workspace;
    const projectName = project && comparableName(project.name);
    by("location").hidden = !!(projectName && project.folders.length === 1 && folder &&
      project.folders[0] === folder.path && comparableName(folder.name) === projectName);
    workspaceMenu.setAttribute("aria-description",[project?.name,message.activePath].filter(Boolean).join(" · "));
    by("activeProfile").textContent = message.profileName || "None selected";
    by("settingsProfile").textContent = message.profileName || "No profile selected";
    by("settingsProfile").title = message.profileName || "";
    // Only the profile filename belongs in this heading. Never echo paths or URLs.
    const safeProfile=/^[\p{L}\p{N} _.()-]{1,255}$/u.test(message.profileName || "");
    const profile=by("mcpProfile");
    profile.hidden=!safeProfile;
    profile.title=profile.textContent=safeProfile ? "Profile · "+message.profileName : "";
    const workspaceMemory = settings.querySelector('[data-settings-file="workspace"]');
    workspaceMemory.disabled = !message.activePath || !message.profileName;
    const path = message.activePath || "Choose a workspace";
    by("memoryRepository").textContent=message.activePath ? " · "+(path.split(/[\\/]/).filter(Boolean).at(-1) || path) : "";
    const split = Math.max(0,path.lastIndexOf("/"),path.lastIndexOf("\\"));
    const prefix=path.slice(0,split);
    const parentStart=Math.max(0,prefix.lastIndexOf("/"),prefix.lastIndexOf("\\"));
    const pathStart=document.createElement("span"), parentName=document.createElement("span"), folderName=document.createElement("span");
    pathStart.textContent=prefix.slice(0,parentStart);
    parentName.textContent=prefix.slice(parentStart);
    folderName.textContent=path.slice(split);
    by("memoryWorkspace").title=path;
    by("memoryWorkspace").replaceChildren(pathStart,parentName,folderName);
    workspaceMemory.title = !message.profileName ? "Choose a provider profile" : message.activePath || "Choose a workspace";
    const projectMemory = settings.querySelector('[data-settings-file="project"]');
    projectMemory.hidden = !project;
    projectMemory.disabled = workspaceMemory.disabled || !message.projectMemoryAvailable;
    by("memoryProject").textContent = project?.name || "";
    by("memoryProject").title = project?.name || "";
    by("welcomeProfile").hidden = !!message.profileName;
    by("welcomeWorkspace").hidden = !!message.workspace;
    by("setupActions").hidden = !!(message.profileName && message.workspace);
    workspaceMenu.title = message.activePath || "Choose workspace";
    const list = by("recentWorkspaces");
    list.replaceChildren();
    const standalone = by("openWorkspaceStandalone");
    standalone.hidden = !project || !message.workspace;
    if (!standalone.hidden) {
      standalone.textContent = "Open " + message.recentWorkspaces[0].name + " without a project";
      standalone.onclick = () => api.postMessage({type:"chooseWorkspace",recent:message.workspace,standaloneProjectId:project.id});
    }
    for (const dir of message.recentWorkspaces) {
      const item = document.createElement("button");
      item.type = "button";
      item.title = dir.path;
      const name = document.createElement("strong");
      name.textContent = dir.name;
      const parent = document.createElement("small");
      parent.textContent = dir.parent;
      item.append(name,parent);
      if (dir.path === message.workspace) {
        item.setAttribute("aria-current","true");
        if (project) parent.textContent = project.name + " · " + dir.parent;
      } else item.onclick = () => api.postMessage({type:"chooseWorkspace",recent:dir.path});
      list.append(item);
    }
  });

  // Return focus to the disclosure before the action opens a dialog or native
  // file picker. Its own close action can then restore focus to a visible button.
  for (const id of ["conversationActionsToggle", "toolsToggle", "attachToggle", "workspaceMenuToggle", "writingTools", "summaryToggle"]) {
    const trigger = by(id);
    const panel = trigger.popoverTargetElement;
    panel.addEventListener("click", event => {
      // Copy confirms in place and leaves the conversation ID available.
      const action=event.target.closest("button");
      if (!panel.matches(":popover-open") || !action || action.id==="copyConversationId" || action.closest("#moreTools")) return;
      panel.hidePopover();
      trigger.focus({ preventScroll: true });
    }, { capture: true });
  }

  const send = by("send");
  by("refreshBranchPR").onclick = () => refreshDesktopBranchChecks(by("refreshBranchPR"),by("branchChecksResult"));
  by("checkBranchPR").onclick = () => {
    by("branchChecksDialog").showModal();
    by("refreshBranchPR").click();
  };
  by("usageFromWritingTools").onclick = () => by("openInsights").click();
  const stop = by("cancel");
  const attach = by("attachToggle");
  const prompt = by("prompt"), expand = by("expandPrompt");
  // Keep the original suggestion control, including its cursor and draft handlers.
  const insert=by("insertFollowup");
  const editor=prompt.parentElement;
  function showDraftEdge() {
    editor.toggleAttribute("data-more-text",prompt.scrollTop+prompt.clientHeight+1<prompt.scrollHeight);
  }
  new ResizeObserver(showDraftEdge).observe(prompt);
  prompt.addEventListener("scroll",showDraftEdge);
  prompt.addEventListener("input",showDraftEdge);
  const suggestion=by("suggestionText"), reveal=by("expandSuggestion");
  function indicateInsertion() {
    const offered=suggestion.textContent;
    if (!offered || prompt.value || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    requestAnimationFrame(()=>{
      if (prompt.value===offered)
        editor.animate([{boxShadow:"inset 3px 0 var(--accent)"},{boxShadow:"inset 3px 0 transparent"}],900);
    });
  }
  by("useFollowup").addEventListener("click",indicateInsertion,{capture:true});
  prompt.addEventListener("keydown",event=>{ if (event.key==="Tab") indicateInsertion(); },{capture:true});
  const short=matchMedia("(max-height:680px)");
  function fitSuggestion() {
    const compact=(short.matches || by("composer").clientWidth < 430) && !!suggestion.clientWidth && !suggestion.closest(".new-conversation");
    const expanded=compact && reveal.ariaExpanded==="true";
    reveal.ariaExpanded=String(expanded);
    reveal.ariaLabel=reveal.title=expanded ? "Collapse suggestion" : "Expand suggestion";
    reveal.hidden=!compact || (!expanded && suggestion.scrollHeight<=suggestion.clientHeight+1 && suggestion.scrollWidth<=suggestion.clientWidth && !suggestion.textContent.includes("\n"));
  }
  reveal.onclick=()=>{
    reveal.ariaExpanded=String(reveal.ariaExpanded!=="true");
    fitSuggestion();
  };
  new MutationObserver(()=>{
    reveal.ariaExpanded="false";
    fitSuggestion();
  }).observe(suggestion,{childList:true,subtree:true,characterData:true});
  new ResizeObserver(fitSuggestion).observe(suggestion);
  short.addEventListener("change",fitSuggestion);
  by("writingMenu").addEventListener("focusin",event=>{
    event.target.closest(".response-options")?.scrollIntoView({block:"nearest"});
  });
  new ResizeObserver(([entry])=>{
    const narrow=entry.contentRect.width<380, container=narrow ? by("writingMenu") : expand.parentElement;
    if (insert.parentElement!==container)
      container.insertBefore(insert,narrow ? by("improveWithPastes") : expand);
  }).observe(editor);
  const improve = by("improve");
  new ResizeObserver(([entry])=>{
    const compact=entry.contentRect.width < 350;
    if (compact && improve.parentElement!==by("writingMenu")) by("writingMenu").prepend(improve);
    if (!compact && improve.parentElement===by("writingMenu")) by("writingTools").before(improve);
  }).observe(by("composer"));
  function expandEditor(expanded,focus=true) {
    if (expanded && !by("jobMonitorPanel").hidden) by("jobMonitorClose").click();
    expand.setAttribute("aria-expanded",String(expanded));
    showDraftEdge();
    expand.textContent=expanded ? "Collapse" : "Expand";
    expand.setAttribute("aria-label",expanded ? "Collapse editor" : "Expand editor");
    expand.title=expanded ? "Collapse editor (Esc)" : "Expand editor (Ctrl+Shift+Enter)";
    if (focus) prompt.focus({preventScroll:true});
  }
  expand.onclick=()=>expandEditor(expand.getAttribute("aria-expanded")!=="true");
  for (const id of ["jobMonitorToggle","jobFindInOutput"]) by(id).addEventListener("click",()=>{
    if (expand.getAttribute("aria-expanded")==="true") expandEditor(false,false);
  },{capture:true});
  by("composer").addEventListener("keydown",event=>{
    if (event.isComposing || event.altKey || event.metaKey || document.querySelector("dialog[open], :popover-open")) return;
    const expanded=expand.getAttribute("aria-expanded")==="true";
    const shortcut=event.key==="Enter" && event.ctrlKey && event.shiftKey;
    if (!shortcut && !(expanded && event.key==="Escape" && !event.ctrlKey && !event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) expandEditor(!expanded);
  },{capture:true});
  api.onMessage(message=>{
    if (["clear","running"].includes(message.type) && expand.getAttribute("aria-expanded")==="true") expandEditor(false,false);
  });
  by("prompt").addEventListener("keydown", event => {
    if (event.key !== "Enter" || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) send.click();
  });
  let lastFocused;
  document.addEventListener("focusin", event => { lastFocused = event.target; });
  function updateComposer() {
    // The shared conversation controller owns the running state, including
    // immediate submit, cancellation, and recovery after a failed request.
    const running = !stop.disabled;
    send.hidden = running;
    stop.hidden = !running;
    attach.disabled = running && by("queueWithFiles").hidden;
    by("undoAttachmentRemoval").disabled = running;
    workspaceMenu.disabled = running;
    if (running && workspaceMenu.popoverTargetElement.matches(":popover-open"))
      workspaceMenu.popoverTargetElement.hidePopover();
    if (attach.disabled && attach.popoverTargetElement.matches(":popover-open"))
      attach.popoverTargetElement.hidePopover();
    const previous = running ? send : stop;
    if (document.activeElement === document.body && lastFocused === previous)
      (running ? stop : send).focus({ preventScroll: true });
  }
  new MutationObserver(updateComposer).observe(stop, { attributes: true, attributeFilter: ["disabled"] });
  new MutationObserver(updateComposer).observe(by("queueWithFiles"), { attributes:true,attributeFilter:["hidden"] });
  updateComposer();
})();

(() => {
  const api = window.codefactory, bar = document.getElementById("openConversationTabs");
  const reader = document.getElementById("fileReader");
  const strip = document.getElementById("centralTabs"), files = document.getElementById("sideFileTabs");
  const add = document.getElementById("newConversationTab"), title = document.querySelector(".conversation-title-row");
  const transcript = document.getElementById("chat"), main = document.querySelector("main");
  const prompt = document.getElementById("prompt"), tip = document.getElementById("conversationTabTip");
  const switcher = document.getElementById("tabSwitcher"), showTabs = document.getElementById("switchConversationTab");
  const reopen = document.getElementById("reopenConversationTab");
  reopen.onclick = () => {
    if (reopen.hidden) return;
    switcher.close();
    api.postMessage({type:"reopenConversationTab",id:recentTabs[0].id});
  };
  const query = document.getElementById("tabQuery"), choices = document.getElementById("tabChoices");
  const path = document.getElementById("tabChoicePath"), folder = document.getElementById("tabFolder");
  const shortFolder=document.getElementById("tabFolderShort");
  function bindCopy(button,getValue,feedback) {
    const initial=feedback.textContent;
    let timer;
    button.onclick=async event=>{
      event.stopPropagation();
      const value=getValue();
      if (!value) return;
      let message;
      try { await api.copyText(value); message="Copied"; }
      catch { message="Copy failed"; }
      if (value!==getValue()) return;
      feedback.textContent=message;
      feedback.toggleAttribute("data-feedback",true);
      clearTimeout(timer);
      timer=setTimeout(()=>{feedback.textContent=initial;feedback.removeAttribute("data-feedback");},1800);
    };
  }
  bindCopy(document.getElementById("copyConversationId"),()=>document.getElementById("conversationRef").title,
    document.getElementById("copyIdStatus"));
  const copyFolder=document.getElementById("copyTabFolder");
  bindCopy(copyFolder,()=>path.textContent,copyFolder.querySelector("[role=status]"));
  function folderSuffix(value) {
    const pieces=path=>path.split(/[\\/]/).filter(Boolean);
    const parts=pieces(value), separator=value.includes("\\") ? "\\" : "/";
    const others=[...localTabs,...otherTabs,...recentTabs]
      .filter(tab=>tab.folder && tab.folder!==value).map(tab=>pieces(tab.folder));
    for (let count=1;count<parts.length;count++) {
      const suffix=parts.slice(-count).join(separator);
      if (others.every(other=>other.slice(-count).join(separator)!==suffix)) return suffix;
    }
    return value;
  }
  const closeSelected = document.getElementById("closeSelectedTab"), reason = document.getElementById("tabCloseReason");
  const finished = document.getElementById("finishedTabsDialog"), finishedList = document.getElementById("finishedTabsList");
  const confirmFinished = document.getElementById("confirmCloseFinishedTabs");
  const selectedTab = () => localTabs.find(tab=>"tabChoice-"+tab.id===query.getAttribute("aria-activedescendant"));
  function closeBackground(tab) {
    if (tab?.closeToken && !tab.closeBlock) api.postMessage({type:"closeBackgroundTabs",tokens:[tab.closeToken]});
  }
  closeSelected.onclick = () => {
    closeBackground(selectedTab());
    query.focus();
  };
  let previewTokens, skipped;
  const cleanup=document.getElementById("closeFinishedTabs"), reviewMatches=document.getElementById("reviewMatchedTabs");
  cleanup.onclick = () => {
    // Freeze the matching local tabs at preview time. A later update may
    // invalidate a selection, but must never add another tab to the batch.
    const matches=localTabs.filter(tab=>choices.querySelector("#tabChoice-"+tab.id));
    previewTokens = new Set(matches.filter(tab=>!tab.finishedBlock).map(tab=>tab.closeToken));
    skipped=new Set();
    const note=document.getElementById("finishedTabsScope");
    note.hidden=!query.value.trim();
    note.textContent="Matching “"+query.value.trim()+"” · "+matches.length+" of "+localTabs.length+" tabs in this window";
    renderFinished();
    finished.showModal();
  };
  function selectedTokens() {
    return localTabs.filter(tab=>!tab.finishedBlock && previewTokens.has(tab.closeToken) &&
      !skipped.has(tab.closeToken) && choices.querySelector("#tabChoice-"+tab.id)).map(tab=>tab.closeToken);
  }
  function updateConfirmation() {
    const count=selectedTokens().length;
    confirmFinished.disabled = !count;
    confirmFinished.textContent = count ? "Close "+count+(count===1 ? " tab" : " tabs") : "No tabs to close";
  }
  function renderFinished() {
    const focused=document.activeElement;
    const focusId=finishedList.contains(focused) && focused.id;
    const scroll=finishedList.scrollTop;
    finishedList.replaceChildren();
    const closing = [], kept = [];
    for (const tab of localTabs) {
      if (!choices.querySelector("#tabChoice-"+tab.id)) continue;
      const block = tab.finishedBlock || (!previewTokens.has(tab.closeToken) && "Changed since preview");
      const row = document.createElement("li"), status = document.createElement("small");
      row.title = [tab.title,tab.project,tab.tree,tab.folder].filter(Boolean).join(" · ");
      const title=document.createElement("span"), location=document.createElement("small");
      title.textContent=tab.title;
      title.className="finished-title";
      location.textContent=[tab.project || "Standalone chats",tab.folder?.split(/[\\/]/).filter(Boolean).at(-1),tab.tree].filter(Boolean).join(" · ");
      title.append(location);
      if (!block) {
        const toggle=document.createElement("input"), label=document.createElement("label");
        toggle.type="checkbox";
        toggle.checked=!skipped.has(tab.closeToken);
        toggle.id="finishTab-"+tab.id;
        label.append(toggle,title);
        row.append(label);
        function sync() {
          row.toggleAttribute("data-closing",toggle.checked);
          status.textContent=toggle.checked ? "Close" : "Keep";
        }
        toggle.onchange=()=>{
          if (toggle.checked) skipped.delete(tab.closeToken);
          else skipped.add(tab.closeToken);
          sync();
          updateConfirmation();
        };
        sync();
      } else {
        row.append(title);
        status.textContent="Keep · "+block;
      }
      row.append(status);
      (block ? kept : closing).push(row);
    }
    finishedList.append(...closing,...kept);
    finishedList.scrollTop=scroll;
    if (focusId) document.getElementById(focusId)?.focus({preventScroll:true});
    updateConfirmation();
  }
  for (const [id,keep] of [["keepFinished",true],["selectFinished",false]]) {
    document.getElementById(id).onclick=()=>{
      skipped=keep ? new Set(previewTokens) : new Set();
      renderFinished();
    };
  }
  confirmFinished.onclick = () => {
    const tokens = selectedTokens();
    finished.close();
    query.focus();
    if (tokens.length) api.postMessage({type:"closeBackgroundTabs",finished:true,tokens});
  };
  function highlight(choice) {
    choices.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected","false");
    const selectedFolder=choice?.dataset.folder || "";
    if (path.textContent!==selectedFolder) {
      shortFolder.parentElement.open=false;
      copyFolder.querySelector("[role=status]").textContent="Copy path";
      path.textContent=selectedFolder;
    }
    folder.hidden=!selectedFolder;
    shortFolder.title=selectedFolder;
    shortFolder.textContent=folderSuffix(selectedFolder);
    const tab = localTabs.find(item=>"tabChoice-"+item.id===choice?.id);
    closeSelected.hidden = closeSelected.disabled = !tab || !!tab.closeBlock;
    const owner=tab || otherTabs.find(item=>"tabChoice-"+item.id===choice?.id);
    const parked=document.getElementById("tabParked");
    parked.hidden=!owner?.parkedCount;
    parked.textContent=owner?.privateCount ? "Review "+owner.privateCount+" only in this tab" : "Open drafts";
    parked.onclick=async()=>{
      switcher.close();
      try { await api.focusSidebarConversation(owner.id,owner.privateCount ? "private" : true); }
      catch (error) { document.getElementById("status").textContent=error.message; }
    };
    reason.textContent = tab ? tab.closeBlock==="Current tab" ? "Enter · Return to chat" :
      tab.closeBlock==="Unsent draft" ? "Enter · Resume draft" : tab.closeBlock || "" :
      choice && !choice.hasAttribute("data-closed") ? "Close in its own window" : "";
    const activate=document.getElementById("activateTabChoice");
    activate.hidden=!choice;
    activate.textContent=choice?.hasAttribute("data-closed") ? "Reopen chat" :
      tab?.closeBlock==="Current tab" ? "Return to chat" : tab?.closeBlock==="Unsent draft" ? "Resume draft" : "Switch to chat";
    activate.onclick=()=>choice?.click();
    reason.hidden=!reason.textContent || reason.textContent.startsWith("Enter ·");
    closeSelected.title=closeSelected.hidden ? "" : "Close “"+tab.title+"” without switching chats.";
    if (!choice) return query.removeAttribute("aria-activedescendant");
    choice.setAttribute("aria-selected","true");
    query.setAttribute("aria-activedescendant",choice.id);
    choice.scrollIntoView({block:"nearest"});
  }
  // The folder and filter controls can change height after highlighting the current tab.
  const keepSelectionVisible=new ResizeObserver(()=>{
    if (switcher.open) choices.querySelector('[aria-selected=true]')?.scrollIntoView({block:"nearest"});
  });
  keepSelectionVisible.observe(choices);
  let localTabs = [], otherTabs = [], recentTabs = [];
  const windows=document.getElementById("tabLocationFilter"), states=document.getElementById("tabStatusFilter");
  const alternate=document.getElementById("previousActiveChat");
  const filterToggle=document.getElementById("tabFilterToggle"), filters=document.getElementById("tabFilters");
  function showFilters(show) {
    filters.hidden=!show;
    filterToggle.setAttribute("aria-expanded",String(show));
  }
  let filtersExpanded=false;
  filterToggle.onclick=()=>showFilters(filtersExpanded=filters.hidden);
  function updateFilterChips() {
    const activeCount=Number(!!states.value)+Number(!!windows.value);
    filterToggle.textContent=activeCount ? "Filters ("+activeCount+")" : "Filters";
    const chips=document.getElementById("tabAppliedFilters");
    // Keep a focused chip connected as background tabs publish their state.
    for (const select of [windows,states]) {
      let chip=chips.querySelector('[aria-controls="'+select.id+'"]');
      if (!select.value) {
        chip?.remove();
        continue;
      }
      if (!chip) {
        chip=document.createElement("button");
        chip.type="button";
        chip.setAttribute("aria-controls",select.id);
        chip.onclick=()=>{select.value="";renderChoices();query.focus();};
        chips.append(chip);
      }
      const label=select.selectedOptions[0].textContent.replace(/ \(\d+\)$/,"");
      chip.textContent=label+" ×";
      chip.setAttribute("aria-label","Remove "+label);
    }
  }
  const activity=[];
  alternate.onclick=()=>{
    if (alternate.disabled) return;
    if (switcher.open) switcher.close();
    api.postMessage({type:"selectConversationTab",id:activity[1]});
  };
  function options(select,values) {
    const current=select.value;
    select.replaceChildren(...values.map(([value,label,count])=>new Option(value ? label+" ("+count+")" : label,value)));
    if (current) select.value=current;
  }
  const needsReview=tab=>tab.sessionId && !tab.running && !tab.status && !tab.reviewed && ["complete","failed","cancelled"].includes(tab.outcome);
  const statuses=[["","All statuses",()=>true],["review","Needs review",needsReview],["running","Running",tab=>tab.running],
    ["draft","Drafts",tab=>tab.draft || tab.queued || tab.parkedCount],["failed","Failed",tab=>tab.outcome==="failed"],
    ["unread","Unread",tab=>tab.markedUnread || Number.isSafeInteger(tab.unreadIndex)],["finished","Ready to close",tab=>!tab.finishedBlock]];
  function tabStatus(tab) {
    const unread = tab.markedUnread ? "manual" : Number.isSafeInteger(tab.unreadIndex);
    const [symbol,label] = conversationStatus({...tab,unread,open:!!tab.sessionId},tab.draft && !tab.outcome);
    const alsoDraft = tab.draft && symbol !== "draft";
    const labels = [symbol !== "saved" && label,alsoDraft && "Unsent draft",unreadDescription(unread)].filter(Boolean);
    return {symbol,description:labels.join(" · "),labels,unread,alsoDraft};
  }
  function renderChoices() {
    const previous = query.getAttribute("aria-activedescendant");
    const terms = query.value.toLowerCase().trim().split(/\s+/);
    choices.replaceChildren();
    const found=[];
    for (const tab of [...localTabs,...otherTabs]) {
      const current = String(tab.id) === bar.dataset.current;
      const remote = tab.windowId !== localTabs[0]?.windowId;
      const state = tabStatus(tab);
      const eligibility=remote || current ? "" : tab.finishedBlock || "Ready to close";
      const parked=tab.parkedCount ? tab.parkedCount+" parked draft"+(tab.parkedCount===1 ? "" : "s")+
        (Number.isInteger(tab.privateCount) ? (tab.privateCount ? " · "+tab.privateCount+" only in this tab" : "")+
          (tab.parkedCount>tab.privateCount ? " · "+(tab.parkedCount-tab.privateCount)+" saved" : "") : "") : "";
      const read = state.symbol === "complete" && !tab.reviewed && !state.unread;
      const visibleLabels = read ? state.labels.filter(label=>label!=="Reply read") : [...state.labels];
      if (needsReview(tab) && !visibleLabels.includes("Needs review")) visibleLabels.push("Needs review");
      const tabNumber=remote ? undefined : localTabs.indexOf(tab)+1;
      const lookup=query.value.trim().match(/^tab\s*#?\s*(\d+)$/i);
      if (lookup && Number(lookup[1])!==tabNumber) continue;
      const number=tabNumber && "Tab "+tabNumber;
      const status = [...new Set([current && "Current",...visibleLabels,parked,eligibility].filter(Boolean))].join(" · ");
      const scope = [remote && "Window "+tab.windowId,tab.project || "Standalone chats",tab.tree];
      const context = [...scope,tab.folder].filter(Boolean).join(" · ");
      const searchable = [tab.title,number,context,status].join(" ").toLowerCase();
      if (!lookup && !terms.every(term=>searchable.includes(term))) continue;
      found.push({tab,current,remote,state,status,scope,context,eligibility,parked,number});
    }
    const closed=recentTabs.filter(tab=>{
      const text=["Recently closed",tab.title,tab.project || "Standalone chats",tab.folder,tab.tree].join(" ").toLowerCase();
      return terms.every(term=>text.includes(term));
    });
    const inScope=found.filter(({remote})=>!windows.value || windows.value===(remote ? "other" : "local"));
    states.disabled=windows.value==="closed";
    if (states.disabled) states.value="";
    options(states,statuses.map(([value,title,test])=>[value,title,inScope.filter(({tab})=>test(tab)).length]));
    const test=statuses.find(([value])=>value===states.value)[2];
    const byStatus=found.filter(({tab})=>test(tab));
    const localCount=byStatus.filter(item=>!item.remote).length;
    options(windows,[["","All locations",byStatus.length+(states.value?0:closed.length)],["local","This window",localCount],
      ["other","Other windows",byStatus.length-localCount],["closed","Recently closed",closed.length]]);
    const matches=inScope.filter(({tab})=>test(tab));
    const closedVisible=!states.value && (!windows.value || windows.value==="closed");
    const total=windows.value==="local" ? localTabs.length : windows.value==="other" ? otherTabs.length : localTabs.length+otherTabs.length;
    document.getElementById("tabMatchSummary").textContent=matches.length+(query.value.trim() ? " of "+total : "")+" open"+
      (closedVisible && closed.length ? " · "+closed.length+" recently closed" : "");
    updateFilterChips();
    // Keep keyboard order identical to the tab strip. Only shorten a run of
    // neighboring results in the same folder and window, after filtering.
    const local=matches.filter(item=>!item.remote);
    const eligible=local.filter(({tab})=>!tab.finishedBlock).length;
    cleanup.textContent="Close finished tabs ("+eligible+")…";
    cleanup.disabled=!eligible;
    cleanup.hidden=!eligible;
    const reviewable=local.filter(({tab})=>needsReview(tab));
    reviewMatches.hidden=eligible>0 || !reviewable.length;
    reviewMatches.textContent="Review "+reviewable.length+(reviewable.length===1 ? " chat" : " chats");
    reviewMatches.onclick=()=>{
      switcher.close();
      document.dispatchEvent(new CustomEvent("review-matching-tabs",{detail:reviewable.map(({tab})=>tab)}));
    };
    const highlightTerms=terms[0] ? new RegExp(terms.map(term=>RegExp.escape(term)).join("|"),"giu") : "";
    const prefixes = conversationTitlePrefixes(matches.map(({tab})=>tab.title));
    let lastContext, lastPrefix;
    for (const [index,{tab,current,remote,state,status,scope,context,eligibility,parked,number}] of matches.entries()) {
      const shared = prefixes.get(tab.title);
      const next = matches[index+1];
      const continuesGroup = context === lastContext && lastPrefix === shared;
      const startsGroup = context === next?.context && prefixes.get(next.tab.title) === shared;
      const prefix = continuesGroup || startsGroup ? shared : "";
      const item = document.createElement("li"), detail = document.createElement("small");
      item.id = "tabChoice-"+tab.id;
      item.setAttribute("role","option");
      item.setAttribute("aria-current",String(current));
      item.setAttribute("aria-selected","false");
      item.dataset.folder = tab.folder || "";
      // Keep the title and draft state adjacent in the accessible name.
      item.title = [tab.title,status,number,context].filter(Boolean).join(" · ");
      item.setAttribute("aria-label",item.title);
      if (context !== lastContext) {
        const location = document.createElement("span");
        location.className = "tab-location";
        const folder = tab.folder?.split(/[\\/]/).filter(Boolean).at(-1) || tab.folder;
        location.textContent = [...scope,folder].filter(Boolean).join(" · ");
        item.append(location);
      }
      if (prefix && !continuesGroup) {
        const heading = document.createElement("span");
        heading.className = "tab-group-title";
        appendSearchHighlights(heading,prefix.replace(/[\s/\\:._–—-]+$/u,"") || prefix,highlightTerms);
        item.append(heading);
      }
      if (prefix) item.className="tab-prefix-member";
      lastContext = context;
      lastPrefix = prefix;
      const row = document.createElement("span"), label = document.createElement("strong");
      row.className = "tab-choice-row";
      appendSearchHighlights(label,tab.title.slice(prefix.length),highlightTerms);
      const read = state.symbol === "complete" && !tab.reviewed && !state.unread;
      const position=document.createElement("span");
      position.className="tab-choice-number";
      position.textContent=number || "";
      position.setAttribute("aria-hidden","true");
      row.append(position,label);
      if (!read && state.symbol!=="draft" && !(state.symbol==="complete" && needsReview(tab))) row.append(sidebarStatusGlyph(state.symbol));
      for (const text of status.split(" · ")) {
        if (!text || text==="Needs review") continue;
        const label=document.createElement("span");
        if (text==="Unsent draft") {
          label.className="tab-choice-draft";
          label.append(sidebarStatusGlyph("draft"),"Draft");
        } else label.textContent=text;
        detail.append(label);
      }
      if (needsReview(tab)) {
        const review=document.createElement("span"), eye=sidebarGlyph("icon-review");
        review.className="tab-choice-review";
        eye.classList.add("review-marker");
        review.append(eye,"Needs review");
        detail.append(review);
      }
      if (detail.textContent) row.append(detail);
      item.append(row);
      item.onclick = async () => {
        switcher.close();
        if (!remote) return api.postMessage({type:"selectConversationTab",id:tab.id});
        try { await api.focusSidebarConversation(tab.id); }
        catch (error) { document.getElementById("status").textContent=error.message; }
      };
      choices.append(item);
    }
    let firstClosed = true;
    for (const tab of closedVisible ? closed : []) {
      const location = [tab.project || "Standalone chats",tab.folder?.split(/[\\/]/).filter(Boolean).at(-1),tab.tree].filter(Boolean).join(" · ");
      const item = document.createElement("li"), row = document.createElement("span");
      item.dataset.closed = "";
      item.id = "tabChoice-"+tab.id;
      item.setAttribute("role","option");
      item.setAttribute("aria-selected","false");
      item.setAttribute("aria-label","Reopen "+tab.title+" · "+location);
      item.dataset.folder = tab.folder || "";
      item.title = [tab.title,location,tab.folder].filter(Boolean).join(" · ");
      if (firstClosed) {
        const heading = document.createElement("span");
        heading.className = "tab-group-title";
        heading.textContent = "Recently closed";
        item.append(heading);
        firstClosed = false;
      }
      const label = document.createElement("strong"), context = document.createElement("small");
      appendSearchHighlights(label,tab.title,highlightTerms);
      context.textContent = location;
      row.className = "tab-choice-row";
      row.append(label,sidebarGlyph("icon-restart"),context);
      item.append(row);
      item.onclick = () => {
        switcher.close();
        api.postMessage({type:"reopenConversationTab",id:tab.id});
      };
      choices.append(item);
    }
    const empty=document.getElementById("tabEmpty"), clear=document.getElementById("clearTabQuery");
    empty.hidden=!!choices.childElementCount;
    empty.firstElementChild.textContent="No matching tabs.";
    clear.hidden=!query.value.trim();
    clear.onclick=()=>{query.value="";renderChoices();query.focus();};
    const findDrafts=document.getElementById("findTabDrafts");
    findDrafts.hidden=!query.value.trim() || windows.value==="other" || windows.value==="closed";
    findDrafts.title="Search draft text for “"+query.value.trim()+"”";
    findDrafts.textContent="Drafts";
    if (!findDrafts.hidden) findDrafts.dispatchEvent(new CustomEvent("count-drafts",{detail:query.value.trim()}));
    highlight((previous && document.getElementById(previous)) || choices.querySelector('[aria-current=true]') || choices.firstElementChild);
  }
  windows.onchange=states.onchange=renderChoices;
  showTabs.onclick = () => {
    windows.value=states.value="";
    showFilters(filtersExpanded);
    query.value = "";
    query.removeAttribute("aria-activedescendant");
    switcher.showModal();
    renderChoices();
  };
  query.oninput = renderChoices;
  query.onkeydown = event => {
    if (event.ctrlKey && !event.altKey && event.shiftKey && !event.metaKey && !event.isComposing && event.key==="Delete") {
      event.preventDefault();
      if (!event.repeat) closeSelected.click();
      return;
    }
    if (event.isComposing || !["Enter","ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const item = choices.querySelector('[aria-selected=true]');
    if (event.key === "Enter") item?.click();
    else if (event.key === "ArrowDown") highlight(item?.nextElementSibling || choices.firstElementChild);
    else highlight(item?.previousElementSibling || choices.lastElementChild);
  };
  document.addEventListener("keydown",event=>{
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing || showTabs.hidden ||
        document.querySelector("dialog[open]:not(#tabSwitcher), :popover-open:not([popover=manual])")) return;
    if (event.shiftKey && event.key==="F6" && !alternate.disabled) {
      event.preventDefault();
      if (!event.repeat) alternate.click();
      return;
    }
    if (event.shiftKey && event.key.toLowerCase()==="t" && !reopen.hidden) {
      event.preventDefault();
      if (!event.repeat) reopen.click();
      return;
    }
    if (switcher.open) return;
    if (event.shiftKey && event.key.toLowerCase()==="a") {
      event.preventDefault();
      showTabs.click();
    } else if (event.key==="Tab" && localTabs.length>1) {
      event.preventDefault();
      const current = bar.querySelector('[data-id="'+bar.dataset.current+'"]');
      const next = event.shiftKey ? current.previousElementSibling || bar.lastElementChild :
        current.nextElementSibling || bar.firstElementChild;
      next.firstElementChild.click();
    }
  });
  let tabLocation, tabDraftKey, previousDraftTitle, hasSavedTitle, hasFiles;
  const pending = document.getElementById("pendingTurns"), recall = document.getElementById("promptRecall");
  const pasted = document.getElementById("pastedText");
  // A secondary tab owns its sessionStorage. Closing it also drops drafts and
  // follow-ups parked in other chats previously visited in this renderer.
  const privateFiles = new Set();
  let parkedDraft = false, parkedQueue = false, parkedCount=0, privateCount=0;
  document.addEventListener("private-draft-saved",checkParkedDrafts);
  if (!api.secondary) window.addEventListener("storage",event=>{
    if (event.key?.startsWith("codefactory.draft.")) checkParkedDrafts();
  });
  function checkParkedDrafts() {
    parkedDraft = parkedQueue = false;
    const parked=new Set(privateFiles);
    parked.delete(tabDraftKey);
    const storage=api.secondary ? sessionStorage : localStorage;
    for (let i=0;i<storage.length;i++) {
      const key = storage.key(i);
      const match = /^codefactory\.draft\.([a-f0-9]{64}\.[^.]+)(\.pending)?$/.exec(key);
      if (!match || match[1]===tabDraftKey) continue;
      const value = storage.getItem(key)?.trim();
      if (!value) continue;
      if (!match[2]) parkedDraft = true;
      else if (value !== "[]") parkedQueue = true;
      if (!match[2] || value!=="[]") parked.add(match[1]);
    }
    const turns=window.promptEdits?.list() || [], edits=turns.filter(row=>!row.saved).length;
    parkedCount=parked.size+turns.length;
    parkedDraft ||= !!edits;
    privateCount=edits+(api.secondary ? Math.min(parked.size,privateDraftGuard?.keys().length ?? parked.size) : 0);
    reportDraftTitle();
  }
  function reportDraftTitle() {
    if (!tabLocation) return;
    // Recalled history has its own temporary editor. The saved composer is the parked draft.
    const text = recall.hidden ? prompt.value :
      (api.secondary ? sessionStorage : localStorage).getItem("codefactory.draft."+tabDraftKey) || "";
    const firstLine = hasSavedTitle ? "" : text.trimStart().split(/\r?\n/,1)[0].trim();
    const value = firstLine.length > 160 ? firstLine.slice(0,159)+"…" : firstLine;
    const report = {title:value,parkedCount,privateCount,hasDraft:!!text.trim() || !!hasFiles,queued:!pending.hidden || parkedQueue,
      editing:parkedDraft || privateFiles.size>0 || !recall.hidden || !!pasted.querySelector("summary")};
    const signature = JSON.stringify(report);
    if (signature === previousDraftTitle) return;
    previousDraftTitle = signature;
    api.postMessage({type:"draftTabTitle",conversationKey:tabLocation,...report});
  }
  document.addEventListener("draft-input",reportDraftTitle);
  const watchComposer = new MutationObserver(api.secondary ? checkParkedDrafts : reportDraftTitle);
  for (const node of [pending,recall]) watchComposer.observe(node,{attributeFilter:["hidden"]});
  watchComposer.observe(pasted,{childList:true});
  function showTabTip(tab) {
    const truncated = [...(tab?.querySelectorAll(".tab-title span") || [])].some(part=>
      part.dataset.short || part.scrollWidth>part.clientWidth || (part.textContent && !part.offsetWidth));
    if (!tab?.matches('[role="tab"]:focus-visible') || !(truncated || files.contains(tab) || tab.closest(".draft-tab"))) {
      tip.hidePopover();
      return;
    }
    tip.textContent = tab.title;
    const bounds = tab.getBoundingClientRect();
    tip.style.top = bounds.bottom+4+"px";
    tip.showPopover();
    tip.style.left = Math.max(4,Math.min(bounds.left,innerWidth-tip.offsetWidth-4))+"px";
  }
  strip.addEventListener("focusin",event=>showTabTip(event.target));
  strip.addEventListener("focusout",()=>tip.hidePopover());
  strip.addEventListener("keydown",event=>{ if (event.key === "Escape") tip.hidePopover(); });
  let unreadTab, readFrame;
  function checkVisibleReply() {
    if (!unreadTab || readFrame) return;
    readFrame = requestAnimationFrame(() => {
      readFrame = undefined;
      if (!unreadTab || document.hidden || !document.hasFocus() || main.inert || document.querySelector("dialog[open]") ||
          document.getElementById("sessions").value !== unreadTab.sessionId) return;
      const {sessionId,unreadIndex:index} = unreadTab;
      const article = transcript.querySelector('article[data-role="assistant"][data-message-index="'+index+'"]');
      if (!article) return;
      const row = article.getBoundingClientRect(), viewport = transcript.getBoundingClientRect();
      const top = Math.max(row.top,viewport.top), bottom = Math.min(row.bottom,viewport.bottom);
      if (bottom > top && article.contains(document.elementFromPoint((row.left+row.right)/2,(top+bottom)/2)))
        api.postMessage({type:"readReply",sessionId,index});
    });
  }
  window.addEventListener("focus",checkVisibleReply);
  window.addEventListener("resize",checkVisibleReply);
  document.addEventListener("visibilitychange",checkVisibleReply);
  document.addEventListener("close",checkVisibleReply,true);
  // A transient overlay or a native focus change can hide the reply during
  // its first check. Reuse the same visibility test when the reader returns.
  transcript.addEventListener("click",checkVisibleReply);
  transcript.addEventListener("focusin",checkVisibleReply);
  document.addEventListener("toggle",event=>{
    if (event.newState==="closed" && event.target.matches("[popover]")) checkVisibleReply();
  },true);
  transcript.addEventListener("scroll",checkVisibleReply,{passive:true});
  new ResizeObserver(checkVisibleReply).observe(transcript);
  new MutationObserver(checkVisibleReply).observe(main,{attributes:true,attributeFilter:["inert"]});
  function updateTabStrip() {
    const show = localTabs.length + otherTabs.length > 1 || files.childElementCount > 0;
    const parent = show ? bar.parentElement : header;
    if (show) strip.hidden = false;
    if (add.parentElement !== parent) parent.moveBefore(add,show ? null : document.getElementById("conversationActionsToggle"));
    if (showTabs.parentElement !== parent) parent.moveBefore(showTabs,add);
    if (!show && strip.contains(document.activeElement)) add.focus({preventScroll:true});
    strip.hidden = !show;
  }
  new MutationObserver(()=>{ updateTabStrip(); markSelected(); }).observe(files,{childList:true});
  const overflow=document.createElement("span"), stack=sidebarGlyph("icon-tab-stack"), pendingEye=sidebarGlyph("icon-review");
  overflow.className="tab-overflow";
  showTabs.prepend(overflow);
  const header=document.querySelector("body > header");
  function fitTabStrip() {
    const groups=[...bar.children], current=groups.find(group=>group.dataset.id===bar.dataset.current);
    header.classList.remove("tab-names-chat");
    overflow.replaceChildren();
    showTabs.removeAttribute("aria-description");
    if (showTabs.dataset.tabHint) showTabs.title=showTabs.dataset.tabHint;
    groups.forEach(group=>group.hidden=false);
    if (!current || !strip.clientWidth) return;
    // Keep a contiguous set around the selected conversation. Let flex layout
    // account for the preview, close targets and status icons at the current scale.
    let start=0, end=groups.length-1, hidden=0, reviews=0, unread=0;
    const active=groups.indexOf(current);
    while (start<end && (bar.scrollWidth>bar.clientWidth || strip.scrollWidth>strip.clientWidth)) {
      const group=groups[active-start>end-active ? start++ : end--];
      if (group.contains(document.activeElement)) showTabs.focus({preventScroll:true});
      group.hidden=true;
      if (group.classList.contains("unread")) unread++;
      if (group.querySelector(".review-marker")) reviews++;
      overflow.replaceChildren(stack,"+"+(++hidden));
      if (reviews) overflow.append(pendingEye);
    }
    if (hidden) {
      const breakdown=[hidden+(hidden===1 ? " hidden tab" : " hidden tabs"),
        unread && unread+" unread", reviews && reviews+" need"+(reviews===1 ? "s" : "")+" review"].filter(Boolean).join(" · ");
      showTabs.setAttribute("aria-description",breakdown);
      showTabs.title=breakdown+" · "+showTabs.dataset.tabHint;
    }
    const label=current.querySelector(".tab-title");
    const full=[...label.children].every(part=>!part.textContent || fitCaption(part));
    header.classList.toggle("tab-names-chat",groups.length>1 && full && label.scrollWidth<=label.clientWidth);
  }
  new ResizeObserver(fitTabStrip).observe(strip);
  // Keep the full label in the sizing flow so switching to the shorter
  // caption never changes the tab's width, close target or active underline.
  const measure=document.createElement("span");
  measure.setAttribute("aria-hidden","true");
  measure.style.cssText="position:fixed;top:0;left:0;visibility:hidden;white-space:pre;width:max-content;pointer-events:none";
  document.body.append(measure);
  const captions=new WeakMap();
  function fitCaption(target,width=target.getBoundingClientRect().width) {
    if (!width) return false;
    if (target.scrollWidth<=target.clientWidth) {
      delete target.dataset.short;
      return true;
    }
    const options=captions.get(target);
    if (!options) return false;
    const style=getComputedStyle(target);
    measure.style.font=style.font;
    measure.style.letterSpacing=style.letterSpacing;
    const fit=options.find(phrase=>{
      measure.textContent=phrase;
      return measure.getBoundingClientRect().width<=width;
    });
    target.dataset.short=fit || options.at(-1);
    // Only a complete, collision-checked caption can replace the heading.
    return !!fit;
  }
  const captionSizes=new ResizeObserver(entries=>{
    for (const {target,contentRect} of entries) fitCaption(target,contentRect.width);
  });
  function markSelected() {
    for (const group of bar.children) {
      const current = group.dataset.id === bar.dataset.current;
      group.firstElementChild.setAttribute("aria-selected",String(current && (reader.hidden || reader.hasAttribute("data-docked"))));
    }
    fitTabStrip();
  }
  new MutationObserver(markSelected).observe(reader,{attributes:true,attributeFilter:["hidden","data-docked"]});
  const confirmClose = document.getElementById("closeConversationTabDialog");
  const close = () => api.postMessage({type:"closeConversationTab"});
  api.onMessage(message => {
    if (message.type === "location" || message.type === "ready") {
      if (tabLocation !== message.conversationKey) {
        previousDraftTitle = undefined;
        hasSavedTitle = false;
        hasFiles = false;
        tabLocation = message.conversationKey;
      }
      if (message.type === "location") {
        tabDraftKey = message.draftKey;
        privateFiles.delete(message.adoptFrom);
      }
      if (message.type === "ready") hasSavedTitle = message.sessions?.some(row=>row.sessionId === message.sessionId && row.title);
      queueMicrotask(checkParkedDrafts);
    }
    if (message.draftKey && (message.type==="attached" || message.type==="deletedChatDraft")) {
      if (message.items?.length) privateFiles.add(message.draftKey);
      else privateFiles.delete(message.draftKey);
      queueMicrotask(checkParkedDrafts);
    }
    if (message.type === "attached" && message.draftKey === tabDraftKey) {
      hasFiles = !!message.items?.length;
      queueMicrotask(reportDraftTitle);
    }
    if (message.type === "showConversationTab") {
      window.dispatchEvent(new CustomEvent("codefactory:show-conversation"));
      return;
    }
    if (message.type === "backgroundCloseFailed") {
      reason.hidden=false;
      (switcher.open ? reason : document.getElementById("status")).textContent = "The tabs changed. Nothing closed. Check the tabs and try again.";
      return;
    }
    if (message.type !== "conversationTabs") {
      if (["finished","ready","resumed","historyPage"].includes(message.type)) checkVisibleReply();
      return;
    }
    const {current} = message;
    const untitled=message.tabs.filter(tab=>!tab.sessionId && tab.title==="New conversation");
    const tabs=message.tabs.map(tab=>!untitled.includes(tab) ? tab : {...tab,
      title:untitled.length===1 ? "New chat" : "New chat "+(untitled.indexOf(tab)+1)});
    localTabs = tabs;
    for (let i=activity.length-1;i>=0;i--)
      if (activity[i]===message.active || !tabs.some(tab=>tab.id===activity[i])) activity.splice(i,1);
    activity.unshift(message.active);
    alternate.hidden=alternate.disabled=activity.length<2;
    otherTabs = message.otherTabs || [];
    recentTabs = message.recent || [];
    unreadTab = current === message.active && tabs.find(tab => tab.id === current && Number.isSafeInteger(tab.unreadIndex));
    checkVisibleReply();
    const titles = tabs.map(tab => tab.title);
    const prefixes = conversationTitlePrefixes(titles), compactTitles=compactTabTitles(titles,prefixes);
    const candidates=tabCaptionOptions(titles,compactTitles), shortNames=sidebarCaptions(titles);
    bar.dataset.current = String(current);
    bar.dataset.active = String(message.active);
    const previous = new Map(Array.from(bar.children,el => [el.dataset.id,el]));
    for (const tab of tabs) {
      const key = String(tab.id), selected = tab.id === current;
      let group = previous.get(key);
      if (!group) {
        group = document.createElement("span");
        group.dataset.id = key;
        const select = document.createElement("button"), dismiss = document.createElement("button");
        select.type = dismiss.type = "button";
        select.setAttribute("role","tab");
        const label = document.createElement("span");
        label.className = "tab-title";
        select.append(sidebarStatusGlyph("saved"),label);
        select.onclick = () => api.postMessage({type:"selectConversationTab",id:tab.id});
        dismiss.append(sidebarGlyph("icon-close"));
        dismiss.onmousedown = event=>{ if (key !== bar.dataset.current) event.preventDefault(); };
        dismiss.onclick = () => {
          if (key !== bar.dataset.current) return closeBackground(localTabs.find(item=>item.id===tab.id));
          const recalling=!document.getElementById("promptRecall").hidden;
          const parked=api.secondary ? [...privateDraftGuard.keys(),...privateDraftGuard.edits()] : [];
          const active=(recalling ? !!sessionStorage.getItem("codefactory.draft."+tabDraftKey)?.trim() : !!document.getElementById("prompt").value.trim()) ||
            !!document.querySelector("#attachment button, #pastedText summary, #pendingTurns li");
          if (api.secondary && (parked.length || active || recalling)) {
            document.getElementById("reviewTabDrafts").hidden=!parked.length;
            document.getElementById("saveCloseConversationTab").textContent=parked.length ? "Save drafts and close" : "Save draft and close";
            confirmClose.dataset.active=String(active);
            const saved=!!document.getElementById("sessions").value;
            const workspace=!!document.getElementById("welcomeWorkspace").hidden;
            delete document.getElementById("saveCloseConversationTab").dataset.blocked;
            document.getElementById("saveCloseConversationTab").hidden=!workspace;
            document.getElementById("closeConversationTabStatus").textContent=parked.length
              ? "Save drafts to keep this tab’s private work. Discard removes the unsaved items below."
              : recalling
              ? "Save the parked draft to reopen it in Chats." : saved
              ? "Save to continue this draft when you reopen the conversation." : workspace
                ? "Save this first message as a draft in Chats." : "Choose a workspace to save this draft in Chats.";
            confirmClose.showModal();
            void privateDraftGuard.describeClose(active);
          }
          else close();
        };
        group.append(select,dismiss);
        bar.append(group);
      }
      previous.delete(key);
      const [select,dismiss] = group.children;
      const label=select.lastElementChild, approval=tab.status==="Approval needed";
      const compact=approval ? "" : compactTitles.get(tab.title);
      setConversationTitle(label,approval ? "Approval needed · "+tab.title : tab.title,approval ? "" : prefixes.get(tab.title));
      const tail=label.lastElementChild;
      if (compact) {
        // A neighbor can change the shortest safe caption without resizing this tab.
        const names=candidates.get(tab.title), short=shortNames.get(tab.title);
        const preferred=names.includes(short) ? short : names[0];
        const options=[preferred,...names.filter(name=>name!==preferred)];
        measure.style.font=getComputedStyle(tail).font;
        measure.textContent=preferred;
        group.style.setProperty("--caption-width",Math.ceil(measure.getBoundingClientRect().width)+"px");
        if (captions.get(tail)?.join("\n")!==options.join("\n")) captionSizes.unobserve(tail);
        captions.set(tail,options);
        tail.dataset.compact=compact;
        captionSizes.observe(tail);
      } else if (!compact && tail.dataset.compact) {
        captionSizes.unobserve(tail);
        captions.delete(tail);
        delete tail.dataset.compact;
        delete tail.dataset.short;
      }

      const {symbol,description,unread,alsoDraft} = tabStatus(tab);
      const icon = select.firstElementChild;
      icon.dataset.status = symbol;
      icon.querySelector("use").setAttribute("href","#cf-status-"+symbol);
      const pencil = select.querySelector(".side-status-icon + .side-status-icon");
      if (alsoDraft && !pencil) icon.after(sidebarStatusGlyph("draft"));
      if (!alsoDraft) pencil?.remove();
      group.classList.toggle("unread",!!unread);
      group.classList.toggle("draft-tab",!!tab.draft);
      const review=!selected && needsReview(tab), marker=group.querySelector(".review-marker");
      if (review && !marker) {
        const eye=sidebarGlyph("icon-review");
        eye.classList.add("review-marker");
        group.append(eye);
      } else if (!review) marker?.remove();
      select.title = [tab.title,description,review && "Needs review"].filter(Boolean).join(" · ");
      select.setAttribute("aria-label",select.title);
      group.classList.toggle("running",!!tab.running);
      dismiss.className = selected ? "close-conversation-tab" : "close-background-tab";
      dismiss.hidden = tabs.length === 1;
      dismiss.disabled = selected ? tab.running : !!tab.closeBlock;
      dismiss.setAttribute("aria-label",selected ? "Close conversation tab" : "Close background tab: "+tab.title);
      dismiss.title = selected ? (tab.running ? "Stop the turn before closing this tab" : "Close conversation tab") :
        tab.closeBlock ? tab.closeBlock+" · Open the tab to manage it." : "Close “"+tab.title+"” without switching chats";
    }
    for (const group of previous.values()) group.remove();
    reopen.hidden = !recentTabs.length;
    reopen.title = recentTabs.length ? "Reopen "+recentTabs[0].title : "";
    showTabs.hidden = tabs.length + otherTabs.length < 2 && reopen.hidden;
    showTabs.dataset.tabHint = "Search open and recently closed tabs (Ctrl+Shift+A) · " + (reopen.hidden ?
      "Switch with Ctrl+Tab or Ctrl+Shift+Tab" : "Reopen closed chat (Ctrl+Shift+T)");
    if (switcher.open) renderChoices();
    if (finished.open) renderFinished();
    updateTabStrip();
    markSelected();
  });
})();

function renderSnapshotPair(by,m,find,parent) {
  const panel=by("snapshotComparison"), views=[by("snapshotFirst"),by("snapshotSecond")];
  if (!panel.open || views[0].value!==m.first || views[1].value!==m.second) return;
  const lines=by("snapshotLines"), changes=[], blocks=[], hits=[], fragment=document.createDocumentFragment();
  const starts=m.starts.slice(), ends=[m.left,m.right].map((text,i)=>starts[i]+text.split("\n").length-1);
  let contiguous=false;
  for (const pair of alignDraftLines(m.left,m.right)) {
    const row=document.createElement("div"), different=pair[0]!==pair[1];
    const numbers=pair.map((text,i)=>text===undefined ? null : starts[i]++);
    if (different) {
      if (!contiguous) blocks.push({start:changes.length});
      const block=blocks.at(-1);
      block.end=changes.length;
      row.className="different";
      changes.push({row,pair,numbers,following:[...starts],block:blocks.length-1});
    }
    contiguous=different;
    const a=pair[0] || "", b=pair[1] || "";
    let prefix=0,suffix=0;
    if (different) {
      while (prefix<a.length && a[prefix]===b[prefix]) prefix++;
      while (suffix<Math.min(a.length,b.length)-prefix && a.at(-1-suffix)===b.at(-1-suffix)) suffix++;
    }
    pair.forEach((text,i)=>{
      const cell=document.createElement("span");
      row.append(cell);
      cell.dataset.line=numbers[i] ?? "";
      if (!text) {
        const label=text===undefined ? "No line" : numbers[i]===ends[i] && numbers[i]>m.starts[i] ? "Final newline" : "Empty line";
        cell.dataset.empty=label;
        cell.setAttribute("aria-label",label);
        return;
      }
      const hitsHere=find ? [...text.matchAll(find.pattern)] : [];
      let at=0;
      const append=end=>{
        const stop=text.length-suffix;
        if (different && at<stop && end>prefix) {
          if (at<prefix) cell.append(text.slice(at,prefix));
          const value=document.createElement(i ? "ins" : "del");
          value.textContent=text.slice(Math.max(prefix,at),Math.min(stop,end));
          cell.append(value);
          at=Math.min(stop,end);
        }
        cell.append(text.slice(at,end));at=end;
      };
      for (const hit of hitsHere) {
        append(hit.index);
        const mark=document.createElement("mark");
        mark.textContent=hit[0];
        cell.append(mark);
        hits.push({mark,line:numbers[i],change:different ? changes.length-1 : -1,side:i,next:changes.length});
        at+=hit[0].length;
      }
      append(text.length);
    });
    fragment.append(row);
  }
  lines.replaceChildren(fragment);
  const position=by("snapshotPosition"), blockLabel=by("snapshotBlock"), insert=by("snapshotInsert");
  const insertBlock=by("snapshotInsertBlock");
  const blocked=()=>by("prompt").readOnly || !by("promptRecall").hidden;
  let at=0, match=0;
  function show(index) {
    insert.disabled=insertBlock.disabled=!changes.length || blocked();
    changes[at]?.row.classList.remove("current");
    hits[match]?.mark.classList.remove("snapshot-active");
    if (!changes.length) {
      position.textContent="Identical snapshots";blockLabel.textContent="";return;
    }
    at=(index+changes.length)%changes.length;
    panel.dataset.change=String(at);
    const {row,block}=changes[at], {start,end}=blocks[block];
    row.classList.add("current");
    row.scrollIntoView({block:"center"});
    position.textContent="Change "+(at+1)+" of "+changes.length;
    const range=[0,1].map(side=>{
      const first=changes[start].numbers[side],last=changes[end].numbers[side];
      return first ? "L"+first+(last && last!==first ? "–"+last : "") : "—";
    });
    blockLabel.textContent="Block "+(block+1)+" of "+blocks.length+" · "+range.join(" / ");
  }
  const matches=by("snapshotMatches");
  matches.hidden=!find;
  function hitAt(index) {
    if (!hits.length) {
      matches.querySelector("output").textContent=find.query+" · No matches";
      return;
    }
    const next=(index+hits.length)%hits.length;
    const {mark,change}=hits[next];
    if (change>=0) show(change);
    else if (changes.length) {
      changes[at]?.row.classList.remove("current");
      at=-1;
      panel.dataset.change="";
      insert.disabled=insertBlock.disabled=true;
      position.textContent="Unchanged match · Choose a change to insert";
      blockLabel.textContent="";
    }
    hits[match].mark.classList.remove("snapshot-active");
    match=next;
    mark.classList.add("snapshot-active");
    mark.scrollIntoView({block:"center"});
    matches.querySelector("output").textContent=find.query+" · "+(match+1)+" of "+hits.length;
  }
  for (const direction of [-1,1]) {
    const prev=direction<0, change=by(prev ? "snapshotPrevious" : "snapshotNext");
    const block=by(prev ? "snapshotBlockBack" : "snapshotBlockNext"), target=by(prev ? "snapshotHitBack" : "snapshotHitNext");
    const unchanged=hits.some(hit=>hit.change<0);
    change.disabled=!changes.length || changes.length===1 && !unchanged;
    block.disabled=!blocks.length || blocks.length===1 && !unchanged;
    target.disabled=hits.length<2;
    const adjacent=()=>hits[match].next+(prev ? -1 : 0);
    change.onclick=()=>show(at<0 ? adjacent() : at+direction);
    block.onclick=()=>show(at<0 ? adjacent() : blocks[(changes[at].block+direction+blocks.length)%blocks.length].start);
    target.onclick=()=>hitAt(match+direction);
  }
  by("snapshotSwap").disabled=false;
  function insertSelection(whole) {
    if (at<0 || !changes.length || blocked()) return;
    const {start,end}=blocks[changes[at].block];
    const chosen=whole ? changes.slice(start,end+1) : [changes[at]];
    const text=chosen.map(({pair,numbers,following,row})=>views.map((view,i)=>{
      const name=view.selectedOptions[0].textContent;
      if (numbers[i]) return name+"#L"+numbers[i]+" · "+(pair[i] || row.children[i].dataset.empty);
      const next=following[i];
      const gap=next===m.starts[i] ? "before L"+next : next>ends[i] ? "after L"+(next-1) : "between L"+(next-1)+" and L"+next;
      return name+" · No line ("+gap+")";
    }).join("\n")).join("\n");
    by("prompt").dispatchEvent(new CustomEvent("insert-snapshot-change",{detail:{text,done:()=>{panel.close();parent.close();}}}));
  }
  insert.onclick=()=>insertSelection(false);
  insertBlock.onclick=()=>insertSelection(true);
  const saved=panel.dataset.change;
  show(Number(saved) || 0);
  if (find) {
    hitAt(Math.max(0,hits.findIndex(hit=>hit.line===find.line && hit.side===0)));
    if (saved!=="") show(Number(saved));
  }
}
