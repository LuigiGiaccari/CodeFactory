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
  const sensitive=by("attachmentFindCase"), word=by("attachmentFindWord"), other=by("attachmentOtherMatches");
  const flags=()=>({word:word.checked,matchCase:sensitive.checked});
  function pattern() {
    const literal=literalFindPattern(input.value).source;
    const source=word.checked ? "(?<![\\p{L}\\p{M}\\p{N}_])"+literal+"(?![\\p{L}\\p{M}\\p{N}_])" : literal;
    return new RegExp(source,sensitive.checked ? "gu" : "giu");
  }
  function otherHits() {
    other.hidden=scope.hidden || !input.value || all.checked;
    if (other.hidden) return;
    const side=pre===current ? attached : current;
    const count=Array.from(side.textContent.matchAll(pattern())).length;
    const name=side===current ? scope.options[1].textContent : "Attached";
    other.textContent=name+" ("+count+")"+(count ? " →" : "");
    other.disabled=!count;
    other.title=count ? "Go to the first match in "+name : "No results in "+name;
  }
  const files=by("attachmentFileHits"), forward=by("attachmentNextFile");
  const sourceOnly=by("sourceHits");
  sourceOnly.onchange=()=>{
    all.disabled=sourceOnly.checked;
    search();
  };
  let ticket=0, timer, jump, matches;
  function showCount(local) {
    if (!matches) {
      status.textContent=local;
      return;
    }
    const total=matches.reduce((n,r)=>n+(r.count||0),0);
    const hitFiles=matches.filter(r=>r.count);
    const here=hitFiles.findIndex(r=>r.id===picker.value);
    const prefix=hitFiles.slice(0,here).reduce((n,r)=>n+r.count,0);
    previous.disabled=next.disabled=!total || total===1 && here!==-1;
    status.textContent=!total ? "No matches" : here===-1 ?
      total+" "+(total===1 ? "hit" : "hits")+" in "+hitFiles.length+" "+(hitFiles.length===1 ? "file" : "files")+" · none here" :
      (prefix+index+1)+" of "+total+" · File "+(here+1)+" of "+hitFiles.length+" · "+local.split(" · ").slice(1).join(" · ");
  }
  function refreshCounts() {
    clearTimeout(timer);
    const request=++ticket;
    files.hidden=forward.hidden=true;
    matches=undefined;
    for (const badge of by("attachmentChoices").querySelectorAll(".attachment-hit-count")) badge.remove();
    if (all.checked && input.value && !panel.hidden)
      timer=setTimeout(()=>requestCounts(request,input.value,flags()),140);
  }
  function counts({request,results}) {
    if (request!==ticket || panel.hidden || !all.checked) return;
    const selected=picker.value;
    files.replaceChildren(...results.map(({id,count,name})=>{
      const option=new Option(name+" ("+(count===null ? "unavailable" : count)+")",id);
      option.disabled=!count;
      return option;
    }));
    matches=results;
    for (const [i,option] of Array.from(picker.options).entries()) {
      const row=by("attachmentChoices").children[i], count=results.find(hit=>hit.id===option.value)?.count;
      if (!row || !count) continue;
      const badge=document.createElement("small");
      badge.className="attachment-hit-count";
      badge.textContent=" · "+count+(count===1 ? " hit" : " hits");
      row.querySelector("span").append(badge);
    }
    showCount(status.textContent);
    files.value=selected;
    files.title=files.selectedOptions[0]?.text || "";
    files.hidden=forward.hidden=false;
    forward.disabled=!results.some(item=>item.count && item.id!==selected);
  }
  function step(direction) {
    const total=group?.offsets.length || 0;
    if (matches && (!total || index+direction<0 || index+direction>=total)) {
      const here=matches.findIndex(hit=>hit.id===picker.value);
      for (let i=1;i<matches.length;i++) {
        const candidate=matches[(here+i*direction+matches.length)%matches.length];
        if (candidate.count) return visit(candidate.id,direction<0);
      }
    }
    select(index+direction);
  }
  function visit(id,last=false) {
    if (!id || id===picker.value) return;
    jump={id,query:input.value,last,matches,all:true,...flags()};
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
    sourceOnly.disabled=all.checked;
    scope.disabled=all.checked;
    if (all.checked && scope.value!=="attached") {scope.value="attached";choose();}
    else {refreshCounts();otherHits();select(index || 0);}
  };
  dialog.addEventListener("close",()=>{jump=undefined;});
  gutter.className="attachment-line-numbers";
  gutter.setAttribute("aria-hidden","true");
  let markdown, sourceDisabled, group, index, pre, position;
  const openSource=by("attachmentOpenSource"), copy=by("attachmentCopyReference"), feedback=by("attachmentCopyStatus");
  let location, target, candidate, matchLine;
  // Use the source location recorded with the snapshot, never its display
  // label. Two excerpts from different repositories can have the same path.
  let verify;
  function pointTo(line,span) {
    // Reuse the preview line when a delayed disk check changes the source path.
    matchLine=line;
    feedback.textContent="";
    verify=undefined;
    target=undefined;
    if (location?.excerptParts && !span) {
      const part=location.excerptParts.find(p=>line>=p.at && line<=p.at+p.end-p.start);
      if (!part) {openSource.hidden=copy.hidden=true;return;}
      line=part.start+line-part.at;
    }
    openSource.hidden=copy.hidden=!location?.path;
    if (!location?.path) return;
    const path=candidate || location.path, repository=location.repository || "", folders=by("sideTreeRepository").options;
    openSource.textContent=candidate?"Open candidate":"Open source";
    const folder=[...folders].find(option=>option.value===repository);
    const repositoryLabel=folders.length>1 ? folder?.text : "";
    const start=span?.start ?? line ?? location.startLine, end=span?.end ?? line ?? location.endLine;
    const partial=start===location.startLine && (location.startColumn || location.endColumn!=null) && end===location.endLine;
    const column=partial?(location.startColumn||0)+1:undefined;
    const savedText=partial?attached.textContent.replace(/\r\n?/g,"\n").replace(/\n$/,""):undefined;
    const endColumn=partial?(location.endColumn??(savedText.split("\n").at(-1).length+(start===end?column-1:0))):undefined;
    const referenceAt=(a,b)=>(repositoryLabel ? repositoryLabel+"::" : "")+path+":"+a+
      (partial && endColumn?":"+column+"-"+b+":"+endColumn:b>a?"-"+b:"");
    const reference=referenceAt(start,end);
    copy.textContent=partial && endColumn?"Copy exact reference":"Copy line reference";
    target={path,line:start,endLine:end,repository,repositoryLabel,reference,column,endColumn,savedText};
    copy.disabled=!!repository && !folder;
    openSource.disabled=copy.disabled || by("attachmentSourceReview").dataset.status==="unavailable" || !!location.excerptWarning?.startsWith("Source unavailable");
    openSource.title=openSource.disabled ? "Source unavailable" : "Open "+reference+" on disk";
    copy.title="Copy "+reference+" for Quick Open (Ctrl+P)";
    if (!matchLine || openSource.disabled || !pre) return;
    const saved=target,text=pre.textContent.split(/\r\n?|\n/)[matchLine-(location.startLine||1)];
    if (!text) return;
    // The first and last preview lines may contain only the selected
    // characters. Interior lines still need to match the complete disk line.
    const startColumn=line===location.startLine ? location.startColumn : undefined;
    const limit=line===location.endLine ? location.endColumn : undefined;
    verify=action=>{
      const previous=target;
      openSource.disabled=copy.disabled=true;
      document.dispatchEvent(new CustomEvent("verify-attachment-line",{detail:{path,repository,line:previous.line,text,startColumn,endColumn:limit,
        done:(matches,context={})=>{
          if (previous!==target || !dialog.open) return;
          openSource.disabled=copy.disabled=false;
          if (matches.includes(previous.line) || previous.original) return action?.();
          const selector=document.createElement("select"), description=document.createElement("span");
          selector.setAttribute("aria-label","Choose source line");
          const choose=number=>{
            const ref=referenceAt(number,number);
            target={...saved,line:number,endLine:number,reference:ref,original:number===start};
            openSource.disabled=copy.disabled=false;
            openSource.title="Open "+ref+" on disk";
            copy.title="Copy "+ref+" for Quick Open (Ctrl+P)";
            description.textContent=" Open and copy · "+ref;
            selector.value=number;
          };
          feedback.textContent=matches.length===1 ? "Moved to line "+matches[0]+" · " :
            matches.length ? matches.length+" matches. Choose a line. " : "No exact nearby match. ";
          if (matches.length>1) {
            selector.size=Math.min(5,matches.length+1);
            openSource.disabled=copy.disabled=true;
          }
          for (const n of matches) selector.add(new Option("Line "+n+" · "+context[n],n));
          selector.add(new Option("Original "+start+" · text changed",start));
          selector.selectedIndex=-1;
          selector.onchange=()=>choose(Number(selector.value));
          feedback.append(selector,description);
          if (matches.length===1) {
            choose(matches[0]);
            action?.();
          }
        }
      }}));
    };
    verify();
  }
  const checkedAction=fn=>()=>verify?verify(fn):fn();
  openSource.onclick=checkedAction(()=>{
    if (!target || openSource.disabled) return;
    const detail=target;
    if (candidate) dialog.dispatchEvent(new CustomEvent("visit-candidate",{detail}));
    dialog.close();
    document.dispatchEvent(new CustomEvent("open-attachment-source",{detail}));
  });
  copy.onclick=checkedAction(async()=>{
    const snapshot=target;
    if (!snapshot) return;
    try {
      await window.codefactory.copyText(snapshot.reference);
      if (target===snapshot) feedback.textContent="Copied "+snapshot.reference;
    } catch {
      if (target===snapshot) feedback.textContent="Could not copy the line reference.";
    }
  });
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
      index=0;
      showCount(input.value ? (all.checked && !matches ? "Searching files…" : "No matches") : "");
      return;
    }
    index=(at+total)%total;
    const offset=group.offsets[index], range=renderedTextRange(group,offset,input.value.length);
    const highlight=new Highlight(range);
    highlight.priority=2;
    CSS.highlights.set("attachment-current",highlight);
    const row=pre.textContent.slice(0,offset).match(/\r\n?|\n/g)?.length || 0;
    if (!scope.hidden) pre.dispatchEvent(new CustomEvent("attachment-match",{detail:{row,pattern:pattern(),highlight}}));
    pre.parentElement.style.setProperty("--attachment-active-line",row);
    const line=(location?.startLine ?? 1)+row;
    if (pre===attached && !by("attachmentSavings").hidden) {
      use.dataset.line=String(line);
      use.hidden=false;
    }
    pointTo(line);
    const part=location?.excerptParts?.find(p=>line>=p.at && line<=p.at+p.end-p.start);
    const heading=location?.excerptParts?.find(p=>line===p.at-1);
    use.dataset.headingStart=heading ? String(heading.at) : "";
    use.dataset.headingEnd=heading ? String(heading.at+heading.end-heading.start) : "";
    by("useAttachmentMatch").textContent=heading ? "Use lines "+heading.start+"–"+heading.end : "Use match";
    use.querySelector("label").hidden=!!heading;
    showCount((index+1)+" of "+total+" · "+(heading ? "Generated heading" :
      part ? "Source "+(part.start+line-part.at)+" · Excerpt "+line : "Line "+line));
    const box=pre.parentElement, rect=box.getBoundingClientRect(), hit=range.getBoundingClientRect();
    box.scrollTop+=hit.top-rect.top-(box.clientHeight-hit.height)/2;
    const left=rect.left+gutter.offsetWidth+10;
    if (hit.left<left || hit.right>rect.left+box.clientWidth)
      box.scrollLeft+=hit.left-left-20;
    box.scrollIntoView({block:"nearest"});
  }
  function search() {
    clearQuery.hidden=!input.value;
    otherHits();
    refreshCounts();
    clear();
    if (input.value) {
      [group]=renderedTextMatches(pre,pattern(),"pre");
      if (group && sourceOnly.checked && location?.excerptParts) {
        const starts=[0,...Array.from(pre.textContent.matchAll(/\r\n?|\n/g),x=>x.index+x[0].length)];
        group.offsets=group.offsets.filter(offset=>location.excerptParts.some(({at,start,end})=>
          offset>=starts[at-1] && offset<(starts[at+end-start] ?? Infinity)));
      }
      if (group) CSS.highlights.set("attachment-results",transcriptHighlights([group],input.value.length));
    }
    select(0);
  }
  // Find and range selection share the same source, gutter and Markdown state.
  function numberLines(source) {
    if (source.querySelector(".attachment-diff-line")) { gutter.remove();return; }
    const lines=source.textContent.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g)?.length || 0;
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
    if (scope.hidden || panel.hidden) box.scrollTo(position.left,position.top);
    clear();
    pre=undefined;
  }
  function choose() {
    restore();
    pre=scope.value==="current" ? current : attached;
    dialog.dataset.version=by("attachmentVersion").value=scope.value;
    const box=pre.parentElement;
    position={top:box.scrollTop,left:box.scrollLeft};
    if (!pre.querySelector(".attachment-diff-line")) box.classList.add("numbered");
    numberLines(pre);
    search();
  }
  function close(focus=false) {
    if (panel.hidden) return;
    panel.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    input.value="";
    word.checked=sensitive.checked=false;
    all.checked=all.disabled=scope.disabled=sourceOnly.disabled=sourceOnly.checked=false;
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
      scope.value=scope.hidden ? "attached" : by("attachmentVersion").value;
      by("sourceHitsOnly").hidden=!location?.excerptParts;
      sourceOnly.disabled=all.checked;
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
  sensitive.onchange=word.onchange=search;
  other.onclick=()=>{
    scope.value=pre===current ? "attached" : "current";
    choose();
    input.focus();
  };
  scope.onchange=choose;
  previous.onclick=()=>step(-1);
  next.onclick=()=>step(1);
  by("attachmentFindClose").onclick=()=>close(true);
  dialog.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==="f") open();
    else if (panel.hidden) return;
    else if (event.key==="Escape") close(true);
    else if (event.key==="F3" || event.key==="Enter" && event.target===input) step(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {close,counts,
    listChanged() {
      if (panel.hidden) return;
      by("allAttachmentFind").hidden=picker.options.length<2;
      if (all.checked) {
        refreshCounts();
        select(index || 0);
      }
    },
    comparison:()=>!panel.hidden && input.value && {query:input.value,pattern:pattern(),line:pre===attached ? matchLine : undefined},
    location:()=>location,
    snapshot:()=>!panel.hidden && {query:input.value,side:scope.value,index,...flags()},
    resume(state) {
      open();
      if (panel.hidden) return;
      input.value=state.query;
      sensitive.checked=state.matchCase;
      word.checked=state.word;
      if (!scope.hidden) scope.value=state.side;
      choose();
      if (state.index && group?.offsets.length) select(Math.min(state.index,group.offsets.length-1));
    },
    transfer(id) {
    if (!id || panel.hidden || !input.value) return false;
    jump={id,query:input.value,index,all:all.checked,...flags()};
    return true;
  },setCandidate(path) { candidate=path;pointTo(matchLine); },repository:()=>location?.repository,
  setLocation(value) {
    location=value;
    const links=by("excerptLinks");
    links.hidden=!value?.path || !value.excerptParts?.length;
    links.replaceChildren();
    if (!links.hidden) for (const span of value.excerptParts) {
      const label="lines "+span.start+"–"+span.end;
      const jump=document.createElement("button"), reference=document.createElement("button");
      jump.type=reference.type="button";
      jump.textContent="Open source · "+label;
      reference.textContent="Copy";
      reference.setAttribute("aria-label","Copy reference to "+label);
      jump.disabled=value.excerptWarning?.startsWith("Source unavailable") || false;
      jump.onclick=()=>{pointTo(undefined,span);openSource.click();};
      reference.onclick=()=>{pointTo(undefined,span);copy.click();};
      const pair=document.createElement("span");
      pair.append(jump,reference);
      links.append(pair);
    }
    by("excerptWarning").hidden=!value?.excerptWarning;
    by("excerptWarning").textContent=value?.excerptWarning || "";
    markdown=undefined;syncSource();pointTo();
  },update(previewReady=false) {
    toggle.hidden=!attached.textContent || !by("attachmentImage").hidden;
    if (panel.hidden) pointTo();
    if (previewReady && jump && !toggle.hidden && jump.id===picker.value && dialog.open) {
      const {query,last,matches:results,index:occurrence,all:every,word:whole,matchCase}=jump;
      jump=undefined;
      all.checked=scope.disabled=every;
      word.checked=whole;
      sensitive.checked=matchCase;
      input.value=query;
      open();
      if (last) select(-1);
      else if (occurrence) {
        if (group?.offsets.length>occurrence) select(occurrence);
        else if (group?.offsets.length) status.textContent+=" · Previous occurrence no longer available";
      }
      // Reuse counts for the same immutable snapshots. Otherwise a quick
      // second F3 wraps within this file while the next search is pending.
      if (results?.length===picker.options.length && results.every((hit,i)=>hit.id===picker.options[i].value)) {
        clearTimeout(timer);
        counts({request:ticket,results});
      }
    }
  }};
}
