// Share the match boundaries between Quick Open and the composer's @ picker,
// including queries that span a folder boundary.
function appendPickerMatch(element,path,start,end,hits) {
  let position = start;
  for (const hit of hits) {
    const from = Math.max(start,hit.index), to = Math.min(end,hit.index+hit[0].length);
    if (from >= to) continue;
    const mark = document.createElement("mark");
    mark.textContent = path.slice(from,to);
    element.append(path.slice(position,from),mark);
    position = to;
  }
  element.append(path.slice(position,end));
}

function renderDesktopMention(row,item,query) {
  const term=query.replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
  const pattern=term && new RegExp(RegExp.escape(term),"giu");
  const name=document.createElement("strong"), parent=document.createElement("span");
  const path=item.path.replaceAll("\\","/"), hits=pattern ? [...path.matchAll(pattern)] : [];
  if (item.kind==="file") {
    const start=path.lastIndexOf("/")+1;
    const dot=path.lastIndexOf(".");
    if (dot>start && path.length-dot<=11) {
      const stem=document.createElement("span"), extension=document.createElement("span");
      appendPickerMatch(stem,path,start,dot,hits);
      appendPickerMatch(extension,path,dot,path.length,hits);
      name.append(stem,extension);
    } else appendPickerMatch(name,path,start,path.length,hits);
    if (start) appendPickerMatch(parent,path,0,start,hits);
    else parent.textContent="./";
    row.append(fileGlyph(path),name,parent);
  } else {
    const symbol=document.createElement("span");
    symbol.className="mention-symbol";
    symbol.setAttribute("aria-hidden","true");
    symbol.textContent="ƒ";
    appendPickerMatch(name,item.label,0,item.label.length,pattern ? [...item.label.matchAll(pattern)] : []);
    const source=document.createElement("span");
    appendPickerMatch(source,path,0,path.length,hits);
    parent.append(source,":"+item.line);
    row.append(symbol,name,parent);
  }
  row.title=[row.getAttribute("aria-label"),item.detail].filter(Boolean).join("\n");
}

function createQuickOpen(by, search, openFile, recentFiles, peek, attach, copy) {
  const dialog = by("quickOpenDialog");
  const input = by("quickOpenInput");
  const results = by("quickOpenResults");
  const status = by("quickOpenStatus");
  const repository = by("quickOpenRepository");
  const toggle = by("quickOpenPreviewToggle"), preview = by("quickOpenPreview");
  const heading = by("quickOpenPreviewPath"), content = by("quickOpenPreviewText"), notice = by("quickOpenPreviewStatus");
  const actions=by("quickOpenRangeActions"), lastLine=by("quickOpenLast"), whole=by("quickOpenFile");
  const add=by("quickOpenAttach"), reference=by("quickOpenCopy");
  const wrap=by("quickOpenWrap");
  let generation = 0, timer, pending, selected = -1, line, column, endLine, acceptFirst = false;
  let recent = [];
  let awaitingWorkspace = false;
  let previewTimer, previewVersion = 0, splitRange, draft=[];
  const refresh=by("quickRefresh"), clamp=by("quickClamp"), partBar=by("quickParts");
  function navigate(query) {
    input.value=query;
    input.oninput();
    setPreview(true);
  }
  refresh.onclick=()=>updatePreview(results.children[selected]);

  function centerTarget() {
    const active=content.querySelector(".quick-line-target");
    if (!active || !content.clientHeight) return;
    const marker=active.querySelector("mark");
    // Keep the requested column visible even when its line wraps many times.
    // Round to a visual line boundary so the preview never opens mid-glyph.
    const height=parseFloat(getComputedStyle(content).lineHeight);
    const markedLine=marker && wrap.getAttribute("aria-pressed")==="true"
      ? Math.floor(marker.offsetTop/height) : 0;
    const target=active.offsetTop+markedLine*height;
    const ideal=target-(content.clientHeight-height)/2;
    const first=content.firstElementChild.offsetTop;
    const max=content.scrollHeight-content.clientHeight;
    const steps=Math.min(Math.round((ideal-first)/height),Math.floor((max-first)/height));
    content.scrollTop=Math.max(0,first+steps*height);
    if (target+height>content.scrollTop+content.clientHeight) content.scrollTop=max;
    content.scrollLeft=marker ? Math.max(0,marker.offsetLeft-content.clientWidth/2) : 0;
  }
  new ResizeObserver(centerTarget).observe(content);
  wrap.onclick=()=>{
    wrap.setAttribute("aria-pressed",String(wrap.getAttribute("aria-pressed")!=="true"));
    centerTarget();
  };

  function referenceFor(start,end=start) {
    const {path,repositoryLabel}=results.children[selected].dataset;
    return (repositoryLabel && repository.options.length>1 ? repositoryLabel+"::" : "")+
      path+":"+start+(end>start ? "-"+end : "");
  }
  function recover(last) {
    actions.hidden=whole.hidden=false;
    lastLine.textContent="Go to last line";
    lastLine.hidden=!last;
    if (last) notice.textContent+=" Available lines 1–"+last+".";
    lastLine.onclick=()=>{
      input.value=referenceFor(last);
      input.focus();
      input.oninput();
    };
    whole.onclick=()=>{
      const {path,repository,repositoryLabel}=results.children[selected].dataset;
      dialog.close();
      openFile(path,undefined,undefined,undefined,repository,repositoryLabel);
    };
  }
  // Keep the search results and the exact selected repository/path. Repeating
  // a basename query when moving to another part can select a different file.
  function showPart(part) {
    line=part.first;
    endLine=part.last;
    input.value=referenceFor(line,endLine);
    status.textContent="";
    setPreview(true);
  }
  async function planRange(option,ticket) {
    const {path,repository}=option.dataset, {start,end}=splitRange;
    let available=end;
    status.textContent="Checking lines in "+option.title+"…";
    try {
      // A one-line read at the requested end bounds the plan even for paged files.
      const tail=await peek(path,repository,end,end);
      available=Math.min(end,tail.lastLine ?? (tail.text ? tail.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/).length : 0));
    } catch (error) {
      const total=error.message.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
      if (!total) throw error;
      available=Number(total);
    }
    if (ticket!==previewVersion || !dialog.open) return;
    if (start>available) {
      status.textContent=option.title+" ends at line "+available+". Change the starting line.";
      return;
    }
    const pieces=[];
    for (let first=start;first<=available;first+=256)
      pieces.push({first,last:Math.min(available,first+255)});
    splitRange.pieces=pieces;
    status.textContent=option.title+" · "+(available<end ? "File ends at "+available+". " : "")+
      (pieces.length===1 ? "One valid range" : pieces.length+" parts · up to 256 lines each");
    const choices=document.createElement("span");
    choices.className="quick-repair";
    for (const [i,part] of pieces.entries()) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent=(i ? "Part "+(i+1)+" · " : "Use lines ")+part.first+"–"+part.last;
      button.onclick=()=>showPart(part);
      choices.append(button);
    }
    status.append(choices);
  }
  function offerRange(file,start,end) {
    const ticket=previewVersion, location=referenceFor(start,end)+(column ? ":"+column : "");
    const {path,repository}=results.children[selected].dataset;
    actions.hidden=add.hidden=reference.hidden=false;
    const slots=8-by("attachment").childElementCount, full=slots<1;
    const split=splitRange, current=split?.pieces?.find(part=>part.first===start && part.last===end);
    const attached=part=>draft.some(({excerpt})=>excerpt && excerpt.revision===file.revision &&
      excerpt.path===path && (excerpt.repository||"")===(repository||"") && excerpt.padding===0 &&
      excerpt.lines.length===part.last-part.first+1 && excerpt.lines.every((n,i)=>n===part.first+i));
    const present=attached({first:start,last:end});
    add.disabled=full || present;
    add.textContent=present ? "Attached" : full ? "No free slots" :
      "Add "+(start===end ? "line "+start : "lines "+start+"–"+end)+" to draft";
    if (current) {
      partBar.hidden=false;
      const pending=split.pieces.filter(part=>!attached(part));
      status.textContent="Requested "+split.start+"–"+split.end+" · "+(split.pieces.length-pending.length)+
        " of "+split.pieces.length+" attached · "+slots+" free slots";
      for (const part of split.pieces) {
        const button=document.createElement("button");
        button.type="button";
        button.textContent=part.first+"–"+part.last+(attached(part) ? " · Attached" : "");
        button.setAttribute("aria-pressed",String(part===current));
        button.onclick=()=>showPart(part);
        partBar.append(button);
      }
      if (pending.length && split.pieces.length>1) {
        const all=document.createElement("button");
        all.type="button";
        all.disabled=slots<pending.length;
        all.textContent=all.disabled ? "Need "+pending.length+" slots" :
          pending.length===2 && split.pieces.length===2 ? "Add both" : "Add remaining ("+pending.length+")";
        all.onclick=()=>submit(pending);
        partBar.append(all);
      }
    }
    add.title=present ? "This range is already in your draft." : full ? "Remove an attachment to make room." : "Attach these lines without sending your draft";
    reference.title="Copy "+location;
    reference.onclick=async()=>{
      try {
        await copy(location);
        if (ticket===previewVersion) notice.textContent="Copied "+location;
      } catch {
        if (ticket===previewVersion) notice.textContent="Copy this reference manually: "+location;
      }
    };
    add.onclick=()=>submit([{first:start,last:end}]);
    async function submit(parts) {
      if (ticket!==previewVersion || !dialog.open) return;
      dialog.inert=true;
      try {
        if (parts.length>1 || parts[0].first!==start) {
          const {first,last}=parts.at(-1), other=await peek(path,repository,first,last);
          if (other.revision!==file.revision) throw Error("The file changed. Refresh the preview before attaching.");
          const available=other.lastLine ?? other.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/).length;
          if (last>available) throw Error("Review the second part. The file ends before line "+last+".");
          if (ticket!==previewVersion || !dialog.open) return;
        }
        await attach(parts.map(({first,last})=>({path,repository,revision:file.revision,startLine:first,endLine:last,
          lines:Array.from({length:last-first+1},(_,i)=>first+i),padding:0})));
        if (ticket!==previewVersion) return;
        if (!current || split.pieces.every(p=>attached(p) || parts.some(part=>part.first===p.first))) dialog.close();
        else updatePreview(results.children[selected]);
      } catch (error) {
        if (ticket===previewVersion) {
          notice.textContent=error.message.replace(/^Error invoking remote method 'codefactory:files': (?:Error: )?/,"");
          refresh.hidden=false;
          add.disabled=true;
          for (const button of partBar.querySelectorAll("button:not([aria-pressed])")) button.disabled=true;
          refresh.focus();
        }
      } finally {dialog.inert=false;}
    }
  }
  function showExcerpt(file,target) {
    if (!file.text) { notice.textContent="Empty file."; recover(0);return; }
    const lines=file.text.split(/\r\n?|\n/);
    if (!lines.at(-1)) lines.pop();
    const first=file.firstLine ?? 1, last=file.lastLine ?? first+lines.length-1-Number(file.truncated);
    const start=target ?? first, end=endLine ?? start;
    if (start<first || end>last) {
      notice.textContent=(endLine ? "Lines "+start+"–"+end+" are" : "Line "+start+" is")+
        (file.truncated && file.hasNext!==false ? " outside this preview." : " outside this file.");
      const total=file.rangeNotice?.match(/\((\d+) lines\)/)?.[1];
      const available=total ? Number(total) : file.truncated && file.hasNext!==false ? 0 : last;
      recover(available);
      if (endLine && start<=available && available<endLine) {
        clamp.hidden=false;
        clamp.textContent="Use lines "+start+"–"+available;
        clamp.onclick=()=>navigate(referenceFor(start,available));
      }
      return;
    }
    // Keep the result list responsive even for generated files with long lines.
    const from=Math.max(first,start-10), to=Math.min(last,Math.max(end,start+19));
    const language=results.children[selected].dataset.path.split(".").at(-1);
    let columnNotice="";
    const rows=[];
    for (let n=from;n<=to;n++) {
      const row=document.createElement("span"), text=lines[n-first];
      row.dataset.line=n;
      if (target && n>=start && n<=end) row.className="quick-line-target";
      const at=n===target && column ? column-1 : -1;
      const left=at>=0 && at<=text.length ? Math.max(0,at-45) : 0;
      if (left) row.append("…");
      if (at>=0 && at<=text.length) {
        const mark=document.createElement("mark");
        mark.textContent=text[at] ?? " ";
        row.append(text.slice(left,at),mark,text.slice(at+1,left+1024));
      } else {
        const snippet=text.slice(0,1024);
        if (!desktopSyntax.paint(row,snippet,language)) row.append(snippet);
        if (at>text.length) columnNotice=" · Column "+column+" is outside this line.";
      }
      if (text.length>left+1024) row.append("…");
      rows.push(row);
    }
    content.replaceChildren(...rows);
    content.style.setProperty("--line-digits",Math.max(4,String(to).length)+"ch");
    content.scrollTop=content.scrollLeft=0;
    centerTarget();
    notice.textContent=(from===to ? "Line "+from : "Lines "+from+"–"+to)+" · Read only"+columnNotice;
    if (columnNotice) {
      actions.hidden=lastLine.hidden=false;
      const lastColumn=lines[start-first].length+1;
      lastLine.textContent="Go to last column ("+lastColumn+")";
      lastLine.onclick=()=>{
        input.value=input.value.replace(/:\d+\s*$/,":"+lastColumn);
        input.focus();
        input.oninput();
      };
    } else if (line && end-start<256) offerRange(file,start,end);
  }
  function updatePreview(option) {
    const ticket=++previewVersion;
    clearTimeout(previewTimer);
    heading.textContent=heading.title="";
    content.replaceChildren();
    partBar.replaceChildren();
    refresh.hidden=clamp.hidden=partBar.hidden=true;
    actions.hidden=whole.hidden=lastLine.hidden=add.hidden=reference.hidden=true;
    notice.textContent="";
    if (!option) return;
    if (splitRange && !line) {
      splitRange.pieces=undefined;
      status.textContent="Checking file…";
      previewTimer=setTimeout(()=>planRange(option,ticket).catch(error=>{
        if (ticket===previewVersion) status.textContent=error.message;
      }),100);
      return;
    }
    if (preview.hidden) return;
    heading.textContent=heading.title=option.title;
    notice.textContent="Loading preview…";
    const target=line ?? recent[selected]?.atLine;
    previewTimer=setTimeout(async()=>{
      try {
        const file=await peek(option.dataset.path,option.dataset.repository,target,endLine);
        if (ticket===previewVersion && dialog.open) showExcerpt(file,target);
      } catch (error) {
        if (ticket===previewVersion && dialog.open) {
          notice.textContent=error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
          const total=notice.textContent.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
          if (total) recover(Number(total));
        }
      }
    },100);
  }
  function setPreview(enabled) {
    preview.hidden=!enabled;
    toggle.setAttribute("aria-expanded",String(enabled));
    updatePreview(results.children[selected]);
    if (dialog.open) {
      input.focus({preventScroll:true});
      results.children[selected]?.scrollIntoView({block:"nearest"});
    }
  }
  toggle.onclick=()=>setPreview(preview.hidden);
  dialog.addEventListener("keydown",event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key==="Escape" && !preview.hidden) setPreview(false);
    else if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase()==="p") setPreview(preview.hidden);
    else return;
    event.preventDefault();
  });

  function select(index) {
    results.children[selected]?.setAttribute("aria-selected","false");
    const option = results.children[index];
    if (selected>=0 && selected!==index && splitRange && line) {
      input.value=splitRange.query;
      line=endLine=undefined;
    }
    selected = option ? index : -1;
    updatePreview(option);
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const option = results.children[index],path = option?.dataset.path;
    if (!path) return;
    if (splitRange && !line) {
      if (selected!==index) select(index);
      else if (splitRange.pieces?.length) showPart(splitRange.pieces[0]);
      return;
    }
    const saved = recent[index];
    dialog.close();
    openFile(path,line,column,saved,option.dataset.repository,option.dataset.repositoryLabel,endLine);
  }
  function reset() {
    splitRange=undefined;
    generation++;
    clearTimeout(timer);
    results.replaceChildren();
    recent = [];
    line = column = endLine = undefined;
    select(-1);
    acceptFirst = false;
    input.setAttribute("aria-expanded","false");
    status.textContent = "";
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
  }
  function render(files,query = "") {
    const term = query.split(":")[0].replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
    const pattern = term && new RegExp(RegExp.escape(term),"giu");
    for (const [i,file] of files.entries()) {
      const {path,repository,repositoryLabel} = file;
      const option = document.createElement("li"), split = path.lastIndexOf("/");
      option.id = "quickOpenOption" + i;
      option.dataset.path = path;
      if (repositoryLabel) Object.assign(option.dataset,{repository:repository || "",repositoryLabel});
      option.title = repositoryLabel ? repositoryLabel+" · "+path : path;
      option.setAttribute("role","option");
      option.setAttribute("aria-selected","false");
      const name = document.createElement("strong"), parent = document.createElement("span");
      const hits = pattern ? [...path.matchAll(pattern)] : [];
      appendPickerMatch(name,path,split+1,path.length,hits);
      if (repositoryLabel) parent.append(repositoryLabel+" · ");
      let start = 0;
      if (split > 0) {
        const normalized = "/"+path.toLowerCase();
        const peers = files.filter(other => other !== file && other.repository === repository)
          .map(other => "/"+other.path.toLowerCase())
          .filter(other => other.endsWith(normalized.slice(normalized.lastIndexOf("/"))));
        if (peers.length) {
          start = path.lastIndexOf("/",split-1)+1;
          while (start && peers.some(other => other.endsWith("/"+path.slice(start).toLowerCase())))
            start = path.lastIndexOf("/",start-2)+1;
          if (hits.length && hits[0].index < start) start = 0;
        }
      }
      if (start) parent.append("…/");
      if (split < 0) parent.append("./");
      else appendPickerMatch(parent,path,start,split+1,hits);
      option.setAttribute("aria-label",option.title);
      option.append(fileGlyph(path),name,parent);
      option.onpointermove=event=>{
        if (!preview.hidden && event.pointerType==="mouse" && selected!==i) select(i);
      };
      option.onclick = () => choose(i);
      results.append(option);
    }
    select(0);
    input.setAttribute("aria-expanded",String(!!files.length));
  }
  input.oninput = () => {
    reset();
    if (awaitingWorkspace) {
      status.textContent = "Loading workspace…";
      return;
    }
    const query=input.value.trim().replace(/^((?![a-z]+:\/\/).+)#L([1-9]\d*)(?:-L([1-9]\d*))?$/i,
      (_,path,first,last)=>path+":"+first+(last ? "-"+last : "")), ticket=generation;
    const range=/^(.+):([1-9]\d*)-([1-9]\d*)$/.exec(query);
    if (range && Number.isSafeInteger(+range[3]) && +range[3]-range[2]>=256)
      splitRange={query,start:+range[2],end:+range[3]};
    if (!query) {
      const scope = repository.value;
      recent = recentFiles(scope);
      status.textContent = recent.length ? "Recently opened files" : "";
      render(recent.map(item => {
        const option = [...repository.options].find(option => option.value === (item.repository || ""));
        return {...item,repositoryLabel:option?.dataset.repositoryLabel || option?.text || item.repositoryLabel};
      }));
      return;
    }
    timer = setTimeout(async () => {
      pending = ticket;
      status.textContent = "Searching…";
      try {
        const found = await search(splitRange ? range[1] : query,repository.value);
        if (generation !== ticket || !dialog.open) return;
        line = found.line;
        column = found.column;
        endLine = found.endLine;
        const files = found.files || found.paths.map(path=>({path}));
        render(files,found.matchPath || query);
        status.textContent = found.truncated ? "Search limit reached. Try a more specific path." :
          !files.length ? "No matching files." : endLine ? "Select lines "+line+"–"+endLine : "";
        if (found.unavailable?.length) status.textContent += " Unavailable: "+found.unavailable.join(", ")+".";
        if (acceptFirst && selected >= 0) choose(selected);
      } catch (error) {
        if (generation === ticket && dialog.open) {
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
        }
      } finally { if (pending === ticket) pending = undefined; }
    },120);
  };
  repository.onchange = () => input.oninput();
  input.onkeydown = event => {
    const last = results.childElementCount-1;
    if (event.isComposing) return;
    if (event.key === "Enter") {
      if (selected >= 0) choose(selected);
      else acceptFirst = true;
    }
    else if (event.key === "ArrowDown" && last >= 0) select(Math.min(last,selected+1));
    else if (event.key === "ArrowUp" && last >= 0) select(Math.max(0,selected-1));
    else return;
    event.preventDefault();
  };
  dialog.addEventListener("close",() => { if (!dialog.open) {setPreview(false);reset();} });
  function open(name) {
    if (dialog.open || by("sideFindFile").disabled || document.querySelector("dialog[open]")) return;
    input.value=typeof name==="string" ? name : "";
    dialog.showModal();
    input.oninput();
    input.focus();
  }
  by("sideFindFile").onclick = open;
  document.addEventListener("keydown",event => {
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      open();
    }
  });
  return {
    open,
    attachments(items) { draft=items; },
    get awaitingWorkspace() { return awaitingWorkspace; },
    changeScope(pending = false) {
      awaitingWorkspace = pending;
      if (!dialog.open) return;
      if (!pending && by("sideFindFile").disabled) dialog.close();
      else input.oninput();
    }
  };
}
