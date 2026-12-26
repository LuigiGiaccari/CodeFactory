// Search the literal attachment snapshot. Preserve the comparison's <ins> and
// <del> elements, and keep line numbers out of copied text.
function createAttachmentFind(by,dialog,requestCounts) {
  const panel=by("attachmentFind"), toggle=by("attachmentFindToggle");
  const input=by("attachmentQuery"), scope=by("attachmentFindScope"), status=by("attachmentMatchCount");
  const previous=by("attachmentFindPrevious"), next=by("attachmentFindNext"), source=by("attachmentSource");
  const clearQuery=by("attachmentFindClear");
  const attached=by("attachmentText"), current=by("attachmentCurrentText");
  const gutter=document.createElement("span");
  const savings=by("attachmentSavings");
  const picker=by("pendingAttachments"), all=by("findAllAttachments");
  const files=by("attachmentFileHits"), forward=by("attachmentNextFile");
  let ticket=0, timer, jump;
  function refreshCounts() {
    clearTimeout(timer);
    const request=++ticket;
    files.hidden=forward.hidden=true;
    if (all.checked && input.value && !panel.hidden)
      timer=setTimeout(()=>requestCounts(request,input.value),140);
  }
  function counts({request,results}) {
    if (request!==ticket || panel.hidden || !all.checked) return;
    const selected=picker.value;
    files.replaceChildren(...results.map(({id,count,name})=>{
      const option=new Option(name+" ("+(count===null ? "unavailable" : count)+")",id);
      option.disabled=!count;
      return option;
    }));
    files.value=selected;
    files.title=files.selectedOptions[0]?.text || "";
    files.hidden=forward.hidden=false;
    forward.disabled=!results.some(item=>item.count && item.id!==selected);
  }
  function visit(id) {
    if (!id || id===picker.value) return;
    jump={id,query:input.value};
    picker.value=id;
    picker.dispatchEvent(new Event("change"));
  }
  files.onchange=()=>visit(files.value);
  forward.onclick=()=>{
    for (let i=1;i<files.length;i++) {
      const file=files.options[(files.selectedIndex+i)%files.length];
      if (!file.disabled) return visit(file.value);
    }
  };
  all.onchange=()=>{
    scope.disabled=all.checked;
    if (all.checked && scope.value!=="attached") {scope.value="attached";choose();}
    else refreshCounts();
  };
  dialog.addEventListener("close",()=>{jump=undefined;});
  gutter.className="attachment-line-numbers";
  gutter.setAttribute("aria-hidden","true");
  let markdown, sourceDisabled, group, index, pre, position;
  const openSource=by("attachmentOpenSource"), copy=by("attachmentCopyReference"), feedback=by("attachmentCopyStatus");
  let location, target;
  // Use the source location recorded with the snapshot, never its display
  // label. Two excerpts from different repositories can have the same path.
  function pointTo(line) {
    feedback.textContent="";
    target=undefined;
    openSource.hidden=copy.hidden=!location?.path;
    if (!location?.path) return;
    const {path,repository=""}=location, folders=by("sideTreeRepository").options;
    const folder=[...folders].find(option=>option.value===repository);
    const repositoryLabel=folders.length>1 ? folder?.text : "";
    const start=line ?? location.startLine, end=line ?? location.endLine;
    const reference=(repositoryLabel ? repositoryLabel+"::" : "")+path+":"+start+(end>start ? "-"+end : "");
    target={path,line:start,endLine:end,repository,repositoryLabel,reference};
    copy.disabled=!!repository && !folder;
    openSource.disabled=copy.disabled || by("attachmentSourceReview").dataset.status==="unavailable";
    openSource.title=openSource.disabled ? "Source unavailable" : "Open "+reference+" on disk";
    copy.title="Copy "+reference+" for Quick Open (Ctrl+P)";
  }
  openSource.onclick=()=>{
    if (!target || openSource.disabled) return;
    const detail=target;
    dialog.close();
    document.dispatchEvent(new CustomEvent("open-attachment-source",{detail}));
  };
  copy.onclick=async()=>{
    const snapshot=target;
    if (!snapshot) return;
    try {
      await window.codefactory.copyText(snapshot.reference);
      if (target===snapshot) feedback.textContent="Copied "+snapshot.reference;
    } catch {
      if (target===snapshot) feedback.textContent="Could not copy the line reference.";
    }
  };
  function clear() {
    pre?.parentElement.style.removeProperty("--attachment-active-line");
    CSS.highlights.delete("attachment-results");
    CSS.highlights.delete("attachment-current");
    group=undefined;
  }
  function select(at) {
    const use=by("matchExcerpt");
    use.hidden=true;
    const total=group?.offsets.length || 0;
    previous.disabled=next.disabled=total<2;
    if (!total) {
      pointTo();
      status.textContent=input.value ? "No matches" : "";
      return;
    }
    index=(at+total)%total;
    const offset=group.offsets[index], range=renderedTextRange(group,offset,input.value.length);
    const highlight=new Highlight(range);
    highlight.priority=2;
    CSS.highlights.set("attachment-current",highlight);
    const row=pre.textContent.slice(0,offset).match(/\r\n?|\n/g)?.length || 0;
    pre.parentElement.style.setProperty("--attachment-active-line",row);
    const line=(location?.startLine ?? 1)+row;
    if (pre===attached && !by("attachmentSavings").hidden) {
      use.dataset.line=String(line);
      use.hidden=false;
    }
    pointTo(line);
    status.textContent=(index+1)+" of "+total+" · Line "+line;
    const box=pre.parentElement, rect=box.getBoundingClientRect(), hit=range.getBoundingClientRect();
    box.scrollTop+=hit.top-rect.top-(box.clientHeight-hit.height)/2;
    const left=rect.left+gutter.offsetWidth+10;
    if (hit.left<left || hit.right>rect.left+box.clientWidth)
      box.scrollLeft+=hit.left-left-20;
    box.scrollIntoView({block:"nearest"});
  }
  function search() {
    clearQuery.hidden=!input.value;
    refreshCounts();
    clear();
    if (input.value) {
      [group]=renderedTextMatches(pre,literalFindPattern(input.value),"pre");
      if (group) CSS.highlights.set("attachment-results",transcriptHighlights([group],input.value.length));
    }
    select(0);
  }
  // Find and range selection share the same source, gutter and Markdown state.
  function numberLines(source) {
    const lines=1+(source.textContent.match(/\r\n?|\n/g)?.length || 0);
    const start=location?.startLine ?? 1;
    const length=location?.endLine ? Math.min(lines,location.endLine-start+1) : lines;
    gutter.textContent=Array.from({length},(_,i)=>i+start).join("\n");
    source.before(gutter);
  }
  function syncSource() {
    if (pre) return;
    if (savings.open && !savings.hidden) {
      if (!source.hidden && !source.disabled && attached.hidden) {
        markdown={top:attached.parentElement.scrollTop,left:attached.parentElement.scrollLeft};
        source.click();
      }
      numberLines(attached);
    } else {
      gutter.remove();
      if (markdown && !source.hidden && !source.disabled && !attached.hidden) {
        source.click();
        attached.parentElement.scrollTo(markdown.left,markdown.top);
      }
      markdown=undefined;
    }
  }
  savings.addEventListener("toggle",syncSource);
  function restore() {
    if (!pre) return;
    const box=pre.parentElement;
    gutter.remove();
    box.classList.remove("numbered");
    box.scrollTo(position.left,position.top);
    clear();
    pre=undefined;
  }
  function choose() {
    restore();
    pre=scope.value==="current" ? current : attached;
    const box=pre.parentElement;
    position={top:box.scrollTop,left:box.scrollLeft};
    box.classList.add("numbered");
    numberLines(pre);
    search();
  }
  function close(focus=false) {
    if (panel.hidden) return;
    panel.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    input.value="";
    all.checked=scope.disabled=false;
    refreshCounts();
    restore();
    pointTo();
    source.disabled=sourceDisabled;
    by("matchExcerpt").hidden=true;
    syncSource();
    if (focus) {
      toggle.focus({preventScroll:true});
      if (savings.open && !by("jumpAttachmentRange").hidden) by("jumpAttachmentRange").click();
    }
  }
  function open() {
    if (toggle.hidden) return;
    if (panel.hidden) {
      sourceDisabled=source.disabled;
      if (!source.hidden && attached.hidden) {
        markdown={top:attached.parentElement.scrollTop,left:attached.parentElement.scrollLeft};
        source.click();
      }
      source.disabled=true;
      scope.hidden=by("attachmentOnDisk").hidden || current.hidden;
      scope.options[1].textContent=by("attachmentCurrentHeading").textContent;
      scope.value="attached";
      by("allAttachmentFind").hidden=picker.options.length<2;
      panel.hidden=false;
      toggle.setAttribute("aria-expanded","true");
      choose();
    }
    input.focus();
    input.select();
  }
  toggle.onclick=()=>panel.hidden ? open() : close(true);
  input.oninput=search;
  clearQuery.onclick=()=>{
    input.value="";
    search();
    input.focus();
  };
  scope.onchange=choose;
  previous.onclick=()=>select(index-1);
  next.onclick=()=>select(index+1);
  by("attachmentFindClose").onclick=()=>close(true);
  dialog.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==="f") open();
    else if (panel.hidden) return;
    else if (event.key==="Escape") close(true);
    else if (event.key==="F3" || event.key==="Enter" && event.target===input) select(index+(event.shiftKey ? -1 : 1));
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {close,counts,setLocation(value) {location=value;markdown=undefined;syncSource();pointTo();},update(previewReady=false) {
    toggle.hidden=!attached.textContent || !by("attachmentImage").hidden;
    if (panel.hidden) pointTo();
    if (previewReady && jump && !toggle.hidden && jump.id===picker.value && dialog.open) {
      const {query}=jump;
      jump=undefined;
      all.checked=scope.disabled=true;
      input.value=query;
      open();
    }
  }};
}
