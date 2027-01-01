function createDiffFind(by,pane,patch,review,raw,getHunks,changes) {
  const panel=by("projectDiffFind"), toggle=by("projectDiffFindToggle"), query=by("projectDiffQuery");
  const scope=by("projectDiffFindScope");
  const searchRange=by("projectDiffFindRange"), files=by("projectDiffFindFiles"), skipped=by("projectDiffSkipped");
  const destination=by("projectDiffDestination");
  const headers=by("diffHeaders"), includeHeaders=headers.querySelector("input"), back=by("diffRestoreTarget");
  back.onclick=changes.returnToTarget;
  includeHeaders.onchange=()=>refresh();
  const count=by("projectDiffMatchCount"), previous=by("projectDiffFindPrevious"), next=by("projectDiffFindNext");
  new MutationObserver(()=>count.toggleAttribute("data-position",/^\d+ of /.test(count.textContent)))
    .observe(count,{childList:true});
  let groups=[], total=0, selected=-1, opener;
  let search, delay;
  const sensitive=by("projectDiffCase"), word=by("projectDiffWord"), retry=by("diffRetry");
  const patternForQuery=()=>diffPattern(query.value,sensitive.checked,word.checked,true);

  const alternative=by("diffOtherSide"), origin=by("diffSearchOrigin"), duplicates=by("diffDuplicates");
  let beginning, returning;
  const opposite=()=>scope.value==="removed"?"added":"removed";
  function showAlternative(n) {
    alternative.hidden=!n || scope.value==="all";
    if(!alternative.hidden) alternative.textContent="0 "+scope.value+" · Show "+n+" "+opposite();
  }
  alternative.onclick=()=>{scope.value=opposite();start();};
  origin.onclick=()=>{
    if(!beginning) return;
    const point=beginning;
    searchRange.value="current";
    query.value=point.query;
    scope.value=point.scope;
    word.checked=point.word;
    sensitive.checked=point.sensitive;
    cancelSearch();
    beginning=undefined;
    origin.hidden=true;
    const index=changes.rows().findIndex(r=>r.path===point.path && r.kind===point.kind);
    if(index<0) return refresh();
    returning=point;
    if(index===changes.current()) loaded();
    else changes.jump(index);
  };
  function editKey(text) {
    if(text.length>65536) return;
    const lines=[];
    let active=false;
    for(const line of text.split("\n")) {
      if(line.startsWith("diff --git ")) active=false;
      if(line.startsWith("@@ ")) active=true;
      else if(active && /^[+-]/.test(line)) lines.push(line);
    }
    return lines.length ? JSON.stringify(lines) : undefined;
  }
  function showDuplicates() {
    const groups=new Map(), pane=duplicates.querySelector("div");
    pane.replaceChildren();
    for(const [index,row] of search.rows.entries()) if(row.count && row.edits) {
      if(!groups.has(row.edits)) groups.set(row.edits,[]);
      groups.get(row.edits).push(index);
    }
    const sets=[...groups.values()].sort((a,b)=>b.length-a.length);
    duplicates.hidden=!sets.length || sets[0].length<2;
    if(duplicates.hidden) return;
    duplicates.querySelector("summary").textContent=sets[0].length+" identical edits · "+
      sets.slice(1).reduce((n,g)=>n+g.length,0)+" other comparable patches";
    for(const group of sets) {
      const label=document.createElement("strong");
      label.textContent=group.length===1?"Different edit":group.length+" matching edits";
      pane.append(label);
      for(const i of group) {
        const button=document.createElement("button"), row=search.rows[i];
        button.type="button";button.textContent=changes.labels[row.kind]+" · "+row.path;
        button.onclick=()=>{duplicates.open=false;visit(i);};
        pane.append(button);
      }
    }
  }
  let restoring=false;
  function select(index) {
    selected=index;
    CSS.highlights.delete("diff-current");
    if (search) {
      const current=changes.current(), row=search.rows[current];
      if (search.ready) {
        files.value=row?.count ? String(current) : "";
        const n=search.total;
        count.textContent=!n ? "No matches" : row?.count && index>=0 ?
          (row.first+index+1)+" of "+n : n+" "+(n===1?"match":"matches");
      }
      previous.disabled=next.disabled=!search.ready || !search.total || (search.total===1 && index>=0);
    } else {
      count.textContent=!query.value ? "" : (total ? (index+1)+" of "+total : "No matches")+
        (patch.hasAttribute("data-incomplete") ? " in preview" : "");
      previous.disabled=next.disabled=total<2;
    }
    destination.textContent="";
    back.hidden=!changes.requested() || !total || index<0;
    next.title="Next match (Enter)";
    if (!search && total>1) {
      const following=(index+1)%total;
      const group=groups.find(g=>following<g.first+g.offsets.length);
      const offset=group.offsets[following-group.first];
      let line=Number(group.block.closest(".diff-code")?.dataset.sourceLine);
      if (group.block===raw) {
        const hunk=getHunks().findLast(h=>h.range.startOffset<=offset);
        if (hunk) {
          const prefix=raw.textContent.slice(hunk.range.startOffset,offset).split("\n");
          line=hunk.reviewLines[prefix.length-1];
        }
      }
      if (line) {
        next.title="Next match · line "+line+" (Enter)";
        destination.textContent=" · next L"+line;
      }
    }
    if (index<0 || restoring) return;
    const group=groups.find(group=>index<group.first+group.offsets.length);
    const range=renderedTextRange(group,group.offsets[index-group.first],query.value.length);
    const current=new Highlight(range);
    current.priority=2;
    CSS.highlights.set("diff-current",current);
    const hit=range.getBoundingClientRect(), view=patch.getBoundingClientRect();
    const header = group.block.closest(".diff-section")?.firstElementChild;
    const legend=header && review.querySelector(".diff-legend");
    const inset=(legend?.offsetHeight || 0)+(pane.hasAttribute("data-split") && header ? header.offsetHeight : 0);
    if (hit.top<view.top+inset || hit.bottom>view.bottom)
      patch.scrollTop+=hit.top-view.top-inset-(patch.clientHeight-inset-hit.height)/2;
    if (hit.left<view.left || hit.right>view.right)
      patch.scrollLeft+=hit.left-view.left-(patch.clientWidth-hit.width)/2;
    const hunks=getHunks();
    const hunk=raw.hidden ? hunks.findIndex(item=>item.section?.contains(group.block)) :
      hunks.findLastIndex(item=>item.range.startOffset<=range.startOffset);
    const source=group.block.closest(".diff-code");
    let number=Number(source?.dataset.sourceLine);
    if (!raw.hidden && hunk>=0) {
      const prefix=raw.textContent.slice(hunks[hunk].range.startOffset,range.startOffset).split("\n");
      number=hunks[hunk].reviewLines[prefix.length-1];
    }
    const sign=raw.hidden ? source?.matches(".diff-add") ? "+" : source?.matches(".diff-remove") ? "-" : " " :
      raw.textContent[raw.textContent.lastIndexOf("\n",range.startOffset)+1];
    const side=sign==="+"?"Added":sign==="-"?"Removed":"Context";
    const where=document.createElement("span");
    where.textContent=number ? side+" · line "+number : "Git heading";
    destination.prepend(where);
    changes.focusMatch(hunk,number);
  }
  // Match source text, including context when requested. Ignore Git metadata,
  // hunk headers and the +/- prefix in both the scan and the raw patch view.
  function codeOffsets(text,pattern,side=scope.value) {
    let inHunk=false, start=0;
    const offsets=[];
    for (const line of text.split("\n")) {
      if (line.startsWith("diff --git ")) inHunk=false;
      if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) inHunk=true;
      if (inHunk && ((line[0]===" " && side==="all") ||
          (line[0]==="+" && side!=="removed") || (line[0]==="-" && side!=="added"))) {
        for (const hit of line.slice(1).matchAll(pattern)) offsets.push(start+1+hit.index);
      }
      start+=line.length+1;
    }
    return offsets;
  }
  function matches(pattern,side=scope.value) {
    const all=side==="all", added=side!=="removed", removed=side!=="added";
    const positions=searchRange.value==="positions" ? changes.positions() : [];
    const exact=searchRange.value==="columns" || !!positions.length;
    const requested=(searchRange.value==="requested" || exact) && changes.requested();
    const inside=(n,offset)=>positions.length ? positions.some(target=>
      n>=target.first && n<=target.last && (n!==target.first || offset>=Number(target.column)-1) &&
      (n!==target.last || offset+query.value.length<=Number(target.endColumn || target.column))) :
      !exact || (n!==requested.first || offset>=Number(requested.column)-1) &&
      (n!==requested.last || offset+query.value.length<=Number(requested.endColumn || requested.column));
    const accepts=n=>!!positions.length || !requested || (requested.lines ? requested.lines.includes(n) : n>=requested.first && n<=requested.last);
    if (raw.hidden) {
      const rows=renderedTextMatches(review,pattern,"code,.diff-note",".diff-columns,.diff-code > :not(code)");
      if (requested) return rows.filter(group=>{
        const row=group.block.closest(".diff-code");
        const number=Number(row?.dataset.sourceLine);
        if (exact) group.offsets=group.offsets.filter(n=>inside(number,n));
        return row && group.offsets.length && accepts(number) &&
          (all || added && row.matches(".diff-add") || removed && row.matches(".diff-remove"));
      });
      if (all) return search ? rows.filter(({block})=>block.closest(".diff-code")) : rows;
      return rows.filter(({block})=>
        (added && block.closest(".diff-add")) || (removed && block.closest(".diff-remove")));
    }
    if (search) {
      const text=raw.textContent, offsets=codeOffsets(text,pattern);
      return offsets.length ? [{block:raw,nodes:[raw.firstChild],ends:[text.length],offsets}] : [];
    }
    if (all && !requested) {
      const text=raw.textContent, offsets=codeOffsets(text,pattern);
      const full=renderedTextMatches(raw,pattern,"pre");
      const extra=full.reduce((n,group)=>n+group.offsets.length,0)-offsets.length;
      headers.hidden=extra<=0;
      headers.querySelector("span").textContent=extra+" Git heading "+(extra===1?"hit":"hits");
      return includeHeaders.checked ? full : offsets.length ? [{block:raw,nodes:[raw.firstChild],ends:[text.length],offsets}] : [];
    }
    // Use the parsed hunks so +++ and --- file headers never count as edits.
    // Keep offsets in the original raw text, including any CRLF line endings.
    const text=raw.textContent, offsets=[];
    for (const hunk of getHunks()) {
      let start=hunk.range.startOffset;
      for (const [i,line] of hunk.source.entries()) {
        const number=hunk.reviewLines[i];
        if (accepts(number) && (added && line.startsWith("+") || removed && line.startsWith("-") || all && line.startsWith(" ")))
          for (const hit of line.slice(1).matchAll(pattern)) if (inside(number,hit.index)) offsets.push(start+1+hit.index);
        start=text.indexOf("\n",start)+1;
      }
    }
    return offsets.length ? [{block:raw,nodes:[raw.firstChild],ends:[text.length],offsets}] : [];
  }
  function refresh(at=0) {
    if (panel.hidden) return;
    const requested=changes.requested();
    const option=searchRange.querySelector('[value="requested"]');
    option.disabled=!requested;
    headers.hidden=true;
    const multiple=changes.positions().length>1;
    searchRange.querySelector('[value="positions"]').disabled=!multiple;
    if (!multiple && searchRange.value==="positions") searchRange.value="current";
    searchRange.querySelector('[value="columns"]').disabled=!requested?.column;
    if (searchRange.value==="columns" && !requested?.column) searchRange.value=requested?"requested":"current";
    if (!requested && searchRange.value==="requested") searchRange.value="current";
    describeScope();
    groups=[];
    total=0;
    if (query.value && !patch.hidden) {
      const pattern=patternForQuery();
      groups=matches(pattern);
      for (const group of groups) {
        group.first=total;
        total+=group.offsets.length;
      }
    }
    const breakdown=by("diffSideSummary");
    if(!search) showAlternative(query.value && !patch.hidden && !total && scope.value!=="all" ?
      matches(patternForQuery(),opposite()).reduce((n,g)=>n+g.offsets.length,0) : 0);
    breakdown.textContent="";
    if (["requested","columns","positions"].includes(searchRange.value) && total) {
      let added=0,removed=0;
      for (const {block,offsets} of groups) {
        if (block===raw) {
          const text=raw.textContent;
          for (const at of offsets) {
            const sign=text[text.lastIndexOf("\n",at)+1];
            if (sign==="+") added++;
            if (sign==="-") removed++;
          }
        } else if (block.closest(".diff-add")) added+=offsets.length;
        else if (block.closest(".diff-remove")) removed+=offsets.length;
      }
      breakdown.textContent=added+" added · "+removed+" removed · "+(total-added-removed)+" context";
    }
    CSS.highlights.set("diff-results",transcriptHighlights(groups,query.value.length));
    select(total ? Math.max(0,Math.min(at,total-1)) : -1);
  }

  function cancelSearch(keepFilter=false) {
    clearTimeout(delay);
    search=undefined;
    if (!keepFilter) changes.hits([],true);
    files.hidden=skipped.hidden=true;
    duplicates.hidden=alternative.hidden=true;
    files.replaceChildren();
  }
  function publish() {
    let n=0, unavailable=0;
    const options=[], paths=new Set();
    for (const [i,row] of search.rows.entries()) {
      if (!row.revision) unavailable++;
      row.first=n;
      if (!row.count) continue;
      paths.add(row.path);
      n+=row.count;
      options.push(new Option(changes.labels[row.kind]+" · "+row.path+" · "+row.count+
        (row.count===1 ? " match" : " matches"),String(i)));
    }
    search.total=n;
    showAlternative(!n && search.rows.reduce((sum,row)=>sum+(row.other||0),0));
    showDuplicates();
    by("projectDiffFileCount").textContent=options.length!==paths.size ? options.length+" patches" :
      paths.size+" "+(paths.size===1 ? "file" : "files");
    search.ready=true;
    changes.hits(search.rows);
    const placeholder=new Option("Choose a matching change…","");
    placeholder.disabled=true;
    files.replaceChildren(placeholder,...options);
    files.hidden=!n;
    skipped.hidden=!unavailable;
    skipped.querySelector("summary").textContent=unavailable+" skipped · Show reasons";
    const reasons=skipped.querySelector("ul");
    reasons.replaceChildren();
    retry.hidden=!search.rows.some(row=>row.retry);
    for (const row of search.rows) {
      if (row.revision) continue;
      const li=document.createElement("li");
      li.textContent=changes.labels[row.kind]+" · "+row.path+" — "+(row.notice || "This patch is unavailable.");
      reasons.append(li);
    }
    if (!unavailable) skipped.open=false;
  }
  function visit(index,at=0) {
    const row=search.rows[index];
    if (index===changes.current() && changes.revision()===row.revision && total===row.count) {
      select(at);
      return;
    }
    search.target={index,at};
    changes.jump(index);
  }
  retry.onclick=()=>{
    if (search?.ready) scan(search,search.rows.filter(row=>row.retry));
  };
  async function scan(run,rows=run.rows) {
    const pattern=patternForQuery();
    run.ready=false;
    retry.disabled=true;
    for (let i=0;i<rows.length;i+=4) {
      count.textContent="Searching "+i+" of "+rows.length+"…";
      const part=rows.slice(i,i+4);
      const batch=await changes.read(part.map(({path,kind})=>({path,kind}))).catch(()=>[]);
      if (run!==search) return;
      for (const [j,row] of part.entries()) {
        const patch=batch[j];
        row.revision=patch?.revision;
        row.count=row.revision ? codeOffsets(patch.diff,pattern).length : 0;
        row.edits=row.count ? editKey(patch.diff) : undefined;
        row.other=row.revision && scope.value!=="all" ? codeOffsets(patch.diff,pattern,opposite()).length : 0;
        row.notice=patch?.notice || "Could not read the patch.";
        row.retry=!patch || !!patch.retry;
      }
    }
    retry.disabled=false;
    publish();
    const current=changes.current();
    // Keep an explicit file choice if it has hits. Otherwise reveal the
    // first matching patch without moving focus out of the search field.
    if (pane.hidden) {
      run.deferred=true;
      return;
    }
    if (run.total) visit(run.rows[current]?.count ? current : run.rows.findIndex(row=>row.count));
    else if (total && run.rows[current]) changes.jump(current);
    else select(-1);
  }
  const options=by("diffFindOptions");
  function describeScope() {
    const range=searchRange.selectedOptions[0].text, side=scope.selectedOptions[0].text;
    const full=document.createElement("span"), short=document.createElement("span");
    full.textContent=[range,scope.value==="all" ? "Both sides" : side].join(" · ");
    short.textContent=[{current:"File",requested:"Lines",columns:"Columns",positions:"Positions",all:"All files"}[searchRange.value],
      {all:"Both",changes:"Changes",added:"Added",removed:"Removed"}[scope.value]].join(" · ");
    options.replaceChildren(full,short);
    options.title=range+" · "+side;
    options.setAttribute("aria-label","Scope · "+options.title);
  }
  options.onclick=()=>{
    options.setAttribute("aria-expanded",String(options.getAttribute("aria-expanded")!=="true"));
  };
  function start() {
    const across=!panel.hidden && searchRange.value==="all" && !!query.value;
    if(!across) beginning=undefined;
    else if(!beginning) {
      const row=changes.rows()[changes.current()];
      if(row) beginning={path:row.path,kind:row.kind,revision:changes.revision(),index:selected,query:query.value,
        scope:scope.value,word:word.checked,sensitive:sensitive.checked,top:patch.scrollTop,left:patch.scrollLeft,
        hunk:changes.hunk()};
    }
    origin.hidden=!beginning;
    if(beginning) origin.textContent="Return to "+beginning.path;
    cancelSearch(across && by("projectDiffMatchedOnly").checked);
    if (across) {
      changes.pending();
      const run=search={rows:changes.rows().map(({path,kind})=>({path,kind,count:0}))};
      destination.textContent="";
      next.title="Next match (Enter)";
      count.textContent="Searching…";
      delay=setTimeout(()=>scan(run),180);
    }
    refresh();
  }
  function loaded() {
    if(returning) {
      const point=returning;
      returning=undefined;
      const item=changes.rows()[changes.current()];
      if(item?.path===point.path && item.kind===point.kind && changes.revision()===point.revision) {
        refresh(Math.max(0,point.index));
        if(getHunks()[point.hunk]) changes.restore(point.hunk);
        patch.scrollTo(point.left,point.top);
        query.focus({preventScroll:true});
        return;
      }
    }
    // Find must remain available when the first filtered entry is unreadable.
    if (patch.hidden && changes.rows().length) toggle.hidden=false;
    if (!search?.ready) return refresh();
    const current=changes.current(), row=search.rows[current];
    if (!row) return refresh();
    const at=search.target?.index===current ? search.target.at : 0;
    search.target=undefined;
    refresh(at);
    // A user may edit the file between the scan and the next match. Trust
    // only the freshly rendered text, and never navigate to a stale range.
    if (row.count!==total || row.revision!==changes.revision()) {
      if (patch.hasAttribute("data-incomplete")) return start();
      row.count=total;
      row.edits=total ? editKey(raw.textContent) : undefined;
      row.revision=changes.revision();
      publish();
      select(selected);
    }
  }
  function open(origin) {
    if (toggle.hidden) return;
    if (panel.hidden) {
      opener=origin;
      panel.hidden=false;
      if (patch.hidden) searchRange.value="all";
      toggle.setAttribute("aria-expanded","true");
      refresh();
    }
    query.focus();
    query.select();
  }
  function close(restoreFocus=false) {
    if (panel.hidden) return;
    panel.hidden=true;
    beginning=returning=undefined;origin.hidden=true;
    toggle.setAttribute("aria-expanded","false");
    CSS.highlights.delete("diff-results");
    CSS.highlights.delete("diff-current");
    query.value="";
    sensitive.checked=word.checked=false;
    scope.value="all";
    searchRange.value="current";
    cancelSearch();
    groups=[];
    if (restoreFocus) (opener?.isConnected && opener.getClientRects().length ? opener : patch).focus({preventScroll:true});
  }
  function step(direction) {
    if (!search) {
      if (total) select((selected+direction+total)%total);
      return;
    }
    if (!search.ready || !search.total || search.target) return;
    if (selected>=0 && selected+direction>=0 && selected+direction<total) return select(selected+direction);
    const {rows}=search;
    for (let i=1;i<=rows.length;i++) {
      const index=(changes.current()+direction*i+rows.length)%rows.length;
      if (rows[index].count) return visit(index,direction>0 ? 0 : rows[index].count-1);
    }
  }
  query.oninput=sensitive.onchange=word.onchange=scope.onchange=searchRange.onchange=start;
  files.onchange=()=>visit(Number(files.value));
  previous.onclick=()=>step(-1);
  next.onclick=()=>step(1);
  toggle.onclick=()=>panel.hidden ? open(toggle) : close(true);
  by("projectDiffFindClose").onclick=()=>close(true);
  pane.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f" && !toggle.hidden) {
      event.preventDefault();
      open(event.target);
    } else if (panel.contains(event.target) && event.key==="Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.target===query && event.key==="Enter") {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  });
  return {refresh,loaded,close,cancelSearch,
    toggleView(preserve=false) { restoring=preserve;try {refresh(selected);} finally {restoring=false;} },
    resumeMatch() {if (selected>=0 && !panel.hidden) select(selected);},
    hasMatch() {return selected>=0 && !panel.hidden;},
    selectHunkMatch(index) {
      if (panel.hidden || !total) return;
      const hunks=getHunks(), hunk=hunks[index];
      if (!hunk) return;
      if (raw.hidden) {
        const match=groups.find(group=>hunk.section?.contains(group.block));
        if (match) select(match.first);
      } else {
        const end=hunks[index+1]?.range.startOffset ?? raw.textContent.length;
        const offset=groups[0].offsets.findIndex(n=>n>=hunk.range.startOffset && n<end);
        if (offset>=0) select(offset);
      }
    },
    refilter() { if (searchRange.value==="all") start(); else refresh(selected); },
    searchKey() { return scope.value+":"+patternForQuery().toString(); },
    resume() { if (search?.deferred) start(); },
    expandedRevision() { return search?.ready ? search.rows[changes.current()]?.revision : undefined; }
  };
}
