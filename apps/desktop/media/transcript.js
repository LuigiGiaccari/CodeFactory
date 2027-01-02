// Desktop-specific controls for the shared conversation renderer.
async function refreshDesktopBranchChecks(button, result) {
  button.disabled = true;
  result.textContent = "Checking the current branch…";
  try {
    const evidence = await window.codefactory.deliveryEvidence();
    const lines = [];
    if (evidence.branch) lines.push("Current branch "+evidence.branch+" · "+(evidence.localHead || "no commits"));
    if (evidence.number) {
      lines.push(evidence.repository+" #"+evidence.number+" · "+evidence.state, "PR head "+evidence.head);
      if (evidence.head !== evidence.localHead) lines.push("The PR head differs from the local checkout.");
      for (const check of evidence.checks) lines.push(check.name+" · "+check.state);
      if (evidence.totalChecks > evidence.checks.length) lines.push("Showing "+evidence.checks.length+" of "+evidence.totalChecks+" checks.");
      if (!evidence.totalChecks && !evidence.notice) lines.push("No checks reported for this head.");
    }
    if (evidence.notice) lines.push(evidence.notice);
    if (evidence.checkedAt) lines.push("Checked "+new Date(evidence.checkedAt).toLocaleString());
    result.textContent = lines.join("\n");
  } catch { result.textContent = "Branch evidence unavailable. Refresh to try again."; }
  finally { button.disabled = false; }
}

// Keep links, code, prose and the text used by search and both clipboard
// formats untouched when adding visual cues to plain values.
function decorateDesktopCell(cell, heading) {
  if (heading.hasAttribute("data-column-group")) cell.dataset.columnGroup="";
  // The Markdown scanner can tag a clock like 10:30 as file “10” line 30.
  // Discard only that tentative link in a complete plain timestamp.
  if (cell.childElementCount && cell.querySelector(":not(span[data-reply-path])")) return;
  const stamp=/^((?:[A-Za-z]{3} \d{1,2}|\d{4}-\d{2}-\d{2})\s+)(\d{1,2}:\d{2}(?::\d{2})?(?: (?:AM|PM|UTC|GMT))?)$/u.exec(cell.textContent);
  if (stamp) {
    const date=document.createElement("span");
    date.className="table-date";
    date.textContent=stamp[1];
    cell.replaceChildren(date,stamp[2]);
    return;
  }
  if (cell.childElementCount || !/^(?:result|status)$/i.test(heading.textContent.trim())) return;
  const value = cell.textContent.trim().toLowerCase();
  if (["pass","passed","review","fail","failed"].includes(value))
    cell.dataset.verdict = value === "review" ? value : value.startsWith("p") ? "pass" : "fail";
}

// Only mark repeated sets of explicit qualifiers, e.g. A (x), A (y), B (x), B (y).
// A coincidental first word or standalone units aren't enough to infer a group.
function tableGroupStarts(labels) {
  const groups=[];
  labels.forEach((text,index)=>{
    const match=/^(.+?)\s+\(([^()]+)\)$/.exec(text.trim());
    if (!match) { groups.push({}); return; }
    if (groups.at(-1)?.name!==match[1]) groups.push({index,name:match[1],parts:[]});
    groups.at(-1).parts.push(match[2]);
  });
  return groups.flatMap(({index,parts},i)=>{
    const before=groups[i-1]?.parts;
    return parts?.length>1 && parts.length===before?.length && new Set(parts).size===parts.length &&
      parts.every((part,j)=>part===before[j]) ? [index] : [];
  });
}

// A collapsed row is visible without choosing to inspect a log. Promote only
// short, plain diagnostic lines, never an invocation or arbitrary output.
function workFailureExcerpt(target, fallback) {
  const line=target?.text || "";
  if (!target?.diagnostic && !/\b(missing|not found|denied|cannot|unable to|invalid|unavailable)\b/i.test(line)) return fallback;
  if (line.length>180 || !/^[\p{L}\p{N}\p{M} .,:()'!?_-]+$/u.test(line) ||
      /password|passwd|secret|token|credential|bearer|auth|cookie|(?:api|private|access)[ _-]?key|--|[\w-]{24,}/i.test(line))
    return fallback;
  return line.replace(/^(?:build|check|command|task|test) (?:failed|incomplete):\s+(?=\S)/i,"");
}
if (typeof module!=="undefined") module.exports={workFailureExcerpt,tableGroupStarts};

function createDesktopTranscript(chat, openRestart, replyDetail = () => document.getElementById("responseDetail")?.value) {
  const brandmark = document.querySelector("#workspaceSidebar .side-brandmark");
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  let workspace = {};
  const pendingReferences = new Set();
  const detailBody = document.getElementById("replyDetailBody");
  let foundRow;
  chat.addEventListener("find-row",()=>{
    foundRow?.removeAttribute("data-find-row");
    const active=CSS.highlights.get("transcript-current")?.values().next().value;
    foundRow=active?.startContainer.parentElement?.closest("tbody tr");
    foundRow?.setAttribute("data-find-row","");
  });
  const containsReference = ref => chat.contains(ref) || detailBody?.contains(ref);
  function queueReference(ref) {
    if (!pendingReferences.size) queueMicrotask(resolveReferences);
    pendingReferences.add(ref);
  }
  async function resolveReferences() {
    const scope = workspace;
    const byPath = new Map();
    for (const ref of pendingReferences) {
      if (!containsReference(ref)) continue;
      const path = ref.dataset.replyPath;
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push(ref);
    }
    pendingReferences.clear();
    if (!scope.key) return;
    const paths = [...byPath.keys()];
    // The host checks a batch of up to 128 distinct paths against the active workspace.
    for (let start = 0; start < paths.length; start += 128) {
      let found;
      try {
        found = await window.codefactory.files({action:"resolveLocations", workspaceKey:scope.key, paths:paths.slice(start, start + 128)});
      } catch { return; }
      if (workspace !== scope) return;
      for (const [raw, path] of found) {
        for (const ref of byPath.get(raw)) {
          if (!containsReference(ref)) continue;
          const line = ref.dataset.line ? Number(ref.dataset.line) : undefined;
          const control = element("button","reply-file",ref.textContent);
          control.type = "button";
          control.title = "Open " + path + (line ? " at line " + line : "") + " in Files";
          control.setAttribute("aria-controls","sidePreviewPane");
          control.onclick = () => control.dispatchEvent(new CustomEvent("open-chat-file",{bubbles:true,detail:{path,line}}));
          ref.replaceChildren(control);
        }
      }
    }
  }
  function setWorkspace(key) {
    if (workspace.key === key) return;
    workspace = {key};
    for (const ref of chat.querySelectorAll("[data-reply-path]")) {
      if (ref.firstElementChild) ref.textContent = ref.textContent;
      queueReference(ref);
    }
  }

  function fileReference(label, destination, implicit) {
    const target = conversationFileTarget(destination,implicit);
    if (!target) return;
    if (target.absolute) return conversationFileControl(label,target);
    const {path,line} = target;
    const refNode = element("span","",label);
    refNode.dataset.replyPath = path;
    if (line) refNode.dataset.line = String(line);
    queueReference(refNode);
    return refNode;
  }

  function clipboardFeedback() {
    const feedback = element("span", "copy-feedback");
    feedback.setAttribute("role", "status");
    let feedbackTimer;
    async function write(text,confirmation="Copied") {
      clearTimeout(feedbackTimer);
      let copied=false;
      try {
        await window.codefactory.copyText(text);
        feedback.textContent = confirmation;
        copied=true;
      } catch {
        feedback.textContent = "Copy failed";
      }
      feedbackTimer = setTimeout(() => { feedback.textContent = ""; }, 2200);
      return copied;
    }
    return {feedback,write};
  }
  function copyControl(label, description, readText) {
    const copy = element("button", "transcript-copy", label);
    copy.type = "button";
    copy.title = description;
    copy.setAttribute("aria-label", description);
    const {feedback,write} = clipboardFeedback();
    copy.onclick = () => write(readText());
    return [copy,feedback];
  }

  function readTableRow(grid, initial, returnTo, {selectedColumns,setColumn,picks,pickFields}, filtered, matches, highlight, matchedCells, comparison) {
    const visible=Array.from(grid.tBodies[0].rows).filter(row=>!row.hidden);
    let rows=visible;
    if (!rows.length) return;
    let position=Math.max(0,rows.indexOf(initial));
    const details=element("dialog","table-record"), fields=element("dl"), heading=element("strong");
    details.setAttribute("aria-label","Row details");
    function action(text,onclick) {
      const control=element("button","side-small",text);
      control.type="button";
      control.onclick=onclick;
      return control;
    }
    function iconAction(icon,title,onClick) {
      const button=action("",onClick);
      button.title=title;
      button.setAttribute("aria-label",title);
      button.append(sidebarGlyph(icon));
      return button;
    }
    const previous=iconAction("icon-back","Previous row",()=>show(position-1));
    const next=iconAction("icon-forward","Next row",()=>show(position+1));
    const nav=element("div","expanded-table-tools record-controls");
    const {write,feedback}=clipboardFeedback();
    const headers=Array.from(grid.tHead.rows[0].cells);
    let chosen=selectedColumns();
    const copyFields=indices=>write(indices.map(i=>
      (headers[i].textContent || "Column "+(i+1))+": "+(rows[position].cells[i]?.textContent || "")).join("\n"));
    const record=action("Copy all "+headers.length+" fields",()=>copyFields(headers.map(h=>h.cellIndex)));
    record.title="Copy full record ("+headers.length+" fields)";
    record.setAttribute("aria-label",record.title);
    const part=action("",()=>copyFields(chosen));
    const source=action("",()=>details.close("source"));
    source.classList.add("record-source");
    const sourceLabel=element("span");
    source.append(sidebarGlyph("icon-back"),sourceLabel);
    const sourceHint=element("small","source-order-note","Going to source clears search and restores the original order. Use Back to filtered table to return.");
    sourceHint.hidden=!grid.closest("dialog").querySelector('.table-search:not([hidden]),th[aria-sort]:not([aria-sort="none"])');
    const selectedOnly=action("Selected fields only",()=>{
      selectedOnly.setAttribute("aria-pressed",String(selectedOnly.getAttribute("aria-pressed")!=="true"));
      show(position);
    });
    selectedOnly.setAttribute("aria-pressed","false");
    const scope=element("select");
    scope.setAttribute("aria-label","Navigate rows");
    scope.add(new Option("All rows","all"));
    scope.add(new Option("Matches ("+(matches?.length || 0)+")","matches"));
    scope.hidden=filtered || !matches?.length || matches.length===visible.length;
    const picked=action("Picked rows only",()=>{
      picked.setAttribute("aria-pressed",String(picked.getAttribute("aria-pressed")!=="true"));
      scope.onchange();
    });
    picked.hidden=!picks.size;
    picked.setAttribute("aria-pressed","false");
    scope.onchange=()=>{
      const current=rows[position];
      scope.disabled=picked.getAttribute("aria-pressed")==="true";
      rows=scope.disabled ? Array.from(grid.tBodies[0].rows).filter(row=>picks.has(row)) : scope.value==="all" ? visible : matches;
      const index=rows.indexOf(current);
      show(index>=0 ? index : Math.max(0,rows.findIndex(row=>row!==pinned)));
    };
    let pinned=comparison.row;
    function copyChanges(all) {
      const current=rows[position];
      const number=row=>Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1;
      const lines=["Field\tPinned row "+number(pinned)+"\tCurrent row "+number(current)];
      for (const header of headers) {
        if (!all && !chosen.includes(header.cellIndex)) continue;
        const before=pinned.cells[header.cellIndex]?.textContent || "", after=current.cells[header.cellIndex]?.textContent || "";
        if (before!==after) lines.push([header.textContent,before,after].map(value=>value.replace(/\s+/g," ")).join("\t"));
      }
      const count=lines.length-1;
      write(lines.join("\n"),"Copied "+count+(count===1 ? " difference" : " differences"));
    }
    const differences=action("Copy differences",()=>copyChanges(false));
    const fullDiff=action("Copy all differences",()=>copyChanges(true));
    const pin=iconAction("icon-pin","Pin row",()=>{
      pinned=pinned ? undefined : rows[position];
      comparison.row=pinned;
      comparison.update();
      allFields.setAttribute("aria-pressed","false");
      show(position);
    });
    const allFields=action("Show all fields",()=>{
      allFields.setAttribute("aria-pressed",String(allFields.getAttribute("aria-pressed")!=="true"));
      show(position);
    });
    const close=iconAction("icon-close","Close row",()=>details.close());
    close.classList.add("record-close");
    const fieldCopy=clipboardFeedback();
    fieldCopy.feedback.classList.add("record-field-status");
    const rowActions=element("div","record-actions");
    rowActions.append(source,pin,record);
    const adopt=action("Use picked columns",()=>{
      headers.forEach(header=>setColumn(header.cellIndex,pickFields.columns.includes(header.cellIndex)));
      selectedOnly.setAttribute("aria-pressed","true");
      show(position);
      (part.hidden ? record : part).focus();
    });
    const pager=element("span","record-pager"), count=element("strong");
    count.setAttribute("role","status");
    pager.append(previous,count,next);
    nav.append(pager,close,rowActions,heading,scope,picked,allFields,adopt,part,differences,fullDiff,selectedOnly,feedback,fieldCopy.feedback,sourceHint);
    heading.setAttribute("role","status");
    const cue=element("span","table-match-cue");
    nav.append(cue);
    function show(i) {
      position=i;
      highlight(rows[i]);
      chosen=selectedColumns();
      count.textContent=(scope.disabled ? "Pick " : filtered || scope.value==="matches" ? "Match " : "Row ")+(i+1)+" of "+rows.length;
      adopt.hidden=!pickFields.columns?.length || pickFields.columns.join()===chosen.join();
      if (!adopt.hidden) adopt.title=pickFields.columns.map(index=>headers[index].textContent).join(", ");
      part.textContent="Copy selected ("+chosen.length+")";
      part.setAttribute("aria-label","Copy selected fields ("+chosen.length+")");
      part.title=chosen.map(i=>headers[i].textContent).join(", ");
      part.hidden=chosen.length===headers.length;
      part.disabled=!chosen.length;
      selectedOnly.hidden=part.hidden || part.disabled;
      if (selectedOnly.hidden) selectedOnly.setAttribute("aria-pressed","false");
      const notes=[];
      if (rows[i].hidden) notes.push("outside filter");
      if (selectedOnly.getAttribute("aria-pressed")==="true" && !chosen.includes(0)) {
        const key=rows[i].cells[0]?.textContent.trim();
        if (key) notes.push((headers[0].textContent || "Column 1")+" "+key.slice(0,48)+(key.length>48 ? "…" : ""));
      }
      const sourceNumber=Number(rows[i].dataset.sourceRow ?? rows[i].sectionRowIndex)+1;
      sourceLabel.textContent="Go to source row "+sourceNumber;
      previous.disabled=i===0;
      next.disabled=i===rows.length-1;
      fields.replaceChildren();
      const excluded=selectedOnly.getAttribute("aria-pressed")==="true" ?
        Array.from(rows[i].cells).filter(cell=>!chosen.includes(cell.cellIndex) && matchedCells.has(cell)) : [];
      cue.hidden=!excluded.length;
      cue.textContent=excluded.map(cell=>"Matched "+(headers[cell.cellIndex]?.textContent || "Column "+(cell.cellIndex+1))+
        " · "+cell.textContent.trim().slice(0,64)+" · excluded from copy").join(" / ");
      const compare=pinned && rows[i]!==pinned;
      const changed=header=>pinned.cells[header.cellIndex]?.textContent!==rows[i].cells[header.cellIndex]?.textContent;
      const different=compare ? headers.filter(changed) : [];
      pin.title=pinned ? "Unpin source row "+(Number(pinned.dataset.sourceRow ?? pinned.sectionRowIndex)+1) : "Pin row";
      pin.setAttribute("aria-label",pin.title);
      pin.setAttribute("aria-pressed",String(!!pinned));
      allFields.hidden=!compare;
      if (compare) {
        const label=row=>(Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1)+" · "+(row.cells[0]?.textContent.trim().slice(0,20) || "");
        notes.push("Pinned row "+label(pinned)+" → Current row "+label(rows[i]));
      }
      const visibleChanges=different.filter(header=>chosen.includes(header.cellIndex));
      differences.hidden=!different.length;
      differences.disabled=!visibleChanges.length;
      differences.textContent="Copy differences · "+visibleChanges.length+(visibleChanges.length===1 ? " field" : " fields");
      fullDiff.hidden=different.length===visibleChanges.length;
      fullDiff.textContent="Copy all differences ("+different.length+")";
      if (pinned?.hidden) notes.push("pin filtered out");
      const all=allFields.getAttribute("aria-pressed")==="true";
      allFields.textContent=all ? "Changes only" : "Show all fields";
      if (compare) notes.push(different.length+" changed"+(fullDiff.hidden ? "" : " · "+visibleChanges.length+" shown"));
      heading.hidden=!notes.length;
      heading.textContent=notes.join(" · ");
      for (const header of !compare ? headers : all ? [...different,...headers.filter(item=>!changed(item))] : different) {
        const value=rows[i].cells[header.cellIndex]?.textContent;
        const label=header.textContent || "Column "+(header.cellIndex+1);
        const copy=iconAction("icon-copy","Copy value for "+label,async()=>{
          const ok=await fieldCopy.write(value || "","Copied "+label);
          if (!copy.isConnected) return;
          copy.replaceChildren(ok ? sidebarGlyph("icon-reviewed") : "!");
          clearTimeout(resetCopy);
          resetCopy=setTimeout(()=>copy.replaceChildren(sidebarGlyph("icon-copy")),2200);
        });
        let resetCopy;
        copy.classList.add("copy-field");
        const included=chosen.includes(header.cellIndex);
        if (!included && selectedOnly.getAttribute("aria-pressed")==="true") continue;
        const term=element("dt"), pick=element("input"), caption=element("label");
        pick.type="checkbox";
        pick.checked=included;
        pick.dataset.column=header.cellIndex;
        pick.setAttribute("aria-label","Include "+label+" in copied fields");
        pick.onchange=()=>{
          const top=fields.scrollTop;
          setColumn(header.cellIndex,pick.checked);
          show(i);
          fields.scrollTop=top;
          (fields.querySelector('[data-column="'+header.cellIndex+'"]') || selectedOnly).focus();
        };
        caption.append(pick," "+label);
        term.append(caption);
        if (included && !part.hidden) {
          term.className="chosen-field";
          term.title="Included in Copy selected fields";
        }
        const field=element("dd",null,value || "—");
        const ranges=matchedCells.get(rows[i].cells[header.cellIndex]);
        if (ranges?.length) {
          field.replaceChildren();
          let offset=0;
          for (const [start,end] of ranges.sort((a,b)=>a[0]-b[0])) {
            if (end<=offset) continue;
            field.append(value.slice(offset,Math.max(offset,start)),element("mark",null,value.slice(Math.max(start,offset),end)));
            offset=end;
          }
          field.append(value.slice(offset));
        }
        if (compare && changed(header)) {
          const prior=element("div","record-values");
          prior.append(element("small",null,"Pinned"),element("span",null,pinned.cells[header.cellIndex]?.textContent || "—"),
            element("small",null,"Current"),element("span"));
          prior.lastElementChild.append(...field.childNodes);
          field.append(prior);
          const baseline=pinned.cells[header.cellIndex]?.textContent || "";
          const pinnedCopy=action("Pinned",()=>write(baseline,"Copied pinned "+label));
          pinnedCopy.setAttribute("aria-label","Copy pinned "+label);
          const currentCopy=action("Current",()=>write(value || "","Copied current "+label));
          currentCopy.setAttribute("aria-label","Copy current "+label);
          const both=action("Both",()=>write(baseline+"\t"+(value || ""),"Copied both "+label+" values"));
          both.setAttribute("aria-label","Copy both "+label+" values");
          const actions=element("details","compare-copy-values");
          const menu=element("summary",null,"Copy");
          menu.setAttribute("aria-label","Copy values for "+label);
          actions.append(menu,pinnedCopy,currentCopy,both);
          fields.append(term,field,actions);
          continue;
        }
        fields.append(term,field,copy);
      }
      fields.scrollTop=0;
      requestAnimationFrame(()=>fields.querySelector("mark")?.scrollIntoView({block:"nearest"}));
    }
    show(position);
    details.append(nav,fields);
    details.onclose=()=>{details.remove();
      const original=details.returnValue==="source";
      returnTo(rows[position].hidden && !original ? initial : rows[position],original);};
    grid.closest("dialog").append(details);
    details.showModal();
  }

  function tableSearch(dialog, grid, wrapper, close, setCopyRows, view, resetColumns, selection, origin, columnStops) {
    const toolbar=element("div","expanded-table-tools");
    const button=(label,title,action)=>{
      const control=element("button","side-small",label);
      control.type="button";
      control.title=title;
      control.setAttribute("aria-label",title);
      control.onclick=action;
      return control;
    };
    const toggle=button("Find","Find in table",open);
    toggle.setAttribute("aria-keyshortcuts","Control+f Meta+f");
    toggle.title="Find in table (Ctrl+F)";
    const panel=element("div","table-search");
    const query=element("input"), count=element("span");
    query.type="search";
    query.placeholder="Find in table";
    query.setAttribute("aria-label",query.placeholder);
    count.setAttribute("role","status");
    const previous=button("↑","Previous table match",()=>move(-1));
    const next=button("↓","Next table match",()=>move(1));
    const filter=element("label","table-filter"), only=element("input"), summary=element("span","table-row-count");
    const column=element("select"), mode=element("select");
    column.setAttribute("aria-label","Search column");
    column.add(new Option("All columns",""));
    for (const cell of grid.tHead.rows[0].cells)
      column.add(new Option(cell.textContent.trim() || "Column "+(cell.cellIndex+1),String(cell.cellIndex)));
    mode.setAttribute("aria-label","Cell matching");
    mode.add(new Option("Contains","contains"));
    mode.add(new Option("Exact cell","exact"));
    mode.add(new Option("Exact numbers","numbers"));
    const precise=button("","Match full numbers only",()=>{mode.value="numbers";refresh();mode.focus();});
    precise.hidden=true;
    mode.add(new Option("All words in one row","words"));
    const reset=button("Clear search","Clear table search",()=>{
      query.value=column.value=""; mode.value="contains"; only.checked=false; index=0; refresh(); query.focus();
    });
    only.type="checkbox";
    filter.append(only,"Matching rows only");
    const main=element("div","table-query-controls"), options=element("div","table-query-options");
    const location=button("","Reveal match",()=>move(0));
    location.hidden=true;
    main.append(query,count,previous,next,button("×","Close table search",hide));
    options.append(column,mode,precise,filter,summary,reset);
    panel.append(main,location,options);
    panel.hidden=true;
    const useHeader=button("Search column","Search the matched column",()=>{
      column.value=useHeader.dataset.column;
      query.value="";
      only.checked=false;
      index=0;
      refresh();
      query.focus();
    });
    useHeader.hidden=true;
    const returnHit=button("Return to match","Return to table match",()=>move(0));
    returnHit.hidden=true;
    const chooseHeader=element("select");
    chooseHeader.setAttribute("aria-label","Matched headings");
    chooseHeader.hidden=true;
    chooseHeader.onchange=()=>targetHeading(grid.tHead.rows[0].cells[Number(chooseHeader.value)]);
    panel.append(chooseHeader,useHeader,returnHit);
    const restore=button("Back to filtered table","Back to filtered table",()=>{});
    restore.hidden=true;
    const pinNote=button("","Inspect pinned row",()=>{
      const record=element("dialog","table-record"), fields=element("dl");
      record.setAttribute("aria-label","Pinned row details");
      for (const cell of comparison.row.cells)
        fields.append(element("dt",null,grid.tHead.rows[0].cells[cell.cellIndex].textContent),
          element("dd",null,cell.textContent || "—"),element("span"));
      record.append(element("strong",null,pinNote.textContent),fields,button("Back to results","Back to results",()=>record.close()));
      record.onclose=()=>{record.remove();pinNote.focus({preventScroll:true});};
      dialog.append(record);
      record.showModal();
    });
    pinNote.hidden=true;
    const comparison={update(){
      const row=comparison.row;
      pinNote.hidden=!row;
      grid.querySelector("[data-pinned-source]")?.removeAttribute("data-pinned-source");
      if (row) row.setAttribute("data-pinned-source","");
      pinNote.textContent=row ? "Pinned source row "+(Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1)+
        " · "+row.cells[0].textContent.trim().slice(0,40)+(row.hidden ? " · filtered out" : "") : "";
      pinNote.setAttribute("aria-label","Inspect "+pinNote.textContent);
    }};
    const alternate=button("","Search matching column",()=>{
      column.value=alternate.dataset.column;
      refresh();
      query.focus();
    });
    alternate.hidden=true;
    panel.append(alternate);
    function readRecord(row) {
      const matchedCells=new Map(), left=wrapper.scrollLeft;
      for (const group of groups) for (const part of group.parts || [group]) {
        const cell=part.block.closest("td");
        if (!cell) continue;
        const ranges=matchedCells.get(cell) || [];
        for (const [i,start] of part.offsets.entries()) ranges.push([start,start+(part.lengths?.[i] ?? query.value.length)]);
        matchedCells.set(cell,ranges);
      }
      const returnReading=(target,original)=>{
        returnTo(target,original);
        if (!original) wrapper.scrollLeft=left;
      };
      readTableRow(grid,row,returnReading,selection,only.checked && !!query.value,panel.hidden ? undefined : matchingRows,highlightRow,matchedCells,comparison);
    }
    function returnTo(row,original) {
      if (original && dialog.open) {
        const sorted=headers.find(cell=>cell.getAttribute("aria-sort")!=="none");
        if (!panel.hidden || sorted) {
          const saved={query:query.value,column:column.value,mode:mode.value,only:only.checked,index,
            open:!panel.hidden,order:sorted?.getAttribute("aria-sort")};
          restore.hidden=false;
          restore.onclick=()=>{
            restore.hidden=true;
            hide();
            sortRows(sorted?.cellIndex ?? -1,saved.order || "none");
            if (saved.open) {
              query.value=saved.query; column.value=saved.column; mode.value=saved.mode;
              only.checked=saved.only; index=saved.index;
              open();
            }
            returnTo(row,false);
          };
        }
        hide();
        sortRows(-1,"none");
      }
      if (!dialog.open || row.hidden || !row.isConnected) return;
      highlightRow(row);
      row.tabIndex=-1;
      row.focus({preventScroll:true});
    }
    function highlightRow(row) {
      if (panel.hidden) read.setAttribute("aria-label",read.textContent="Read row");
      const group=groups.find(g=>g.block.closest("tr")===row);
      if (group) {
        if (row!==activeRow) index=group.first;
        move(0);
      } else {
        activeRow?.removeAttribute("data-table-match");
        activeRow=row;
        location.hidden=true;
        returnHit.hidden=panel.hidden || !total;
        if (!returnHit.hidden) {
          count.textContent="Outside matches";
          returnHit.textContent="Return to "+(total===1 && query.value.length<=34 ? query.value : "hit "+(index+1));
        }
        CSS.highlights.delete("table-current");
        activeRow.setAttribute("data-table-match","");
        // A whole row is wider than the viewport. Keep keyboard selection
        // aligned even when the previous trackpad pan ended between columns.
        const left=wrapper.scrollLeft;
        const {stops}=columnStops();
        row.scrollIntoView({block:"center",inline:"nearest"});
        wrapper.scrollLeft=stops.reduce((best,x)=>Math.abs(x-left)<Math.abs(best-left) ? x : best);
      }
    }
    const read=button("Read row","Read row",()=>readRecord(activeRow));
    const resetView=button("Reset view","Reset table view",()=>{
      restore.hidden=true;
      hide();
      sortRows(-1,"none");
      resetColumns();
      read.setAttribute("aria-label",read.textContent="Read first row");
      wrapper.scrollTo(0,0);
    });
    function inspect(event) {
      const row=event.target.closest("tbody tr");
      if (row && !event.target.closest("a,button")) readRecord(row);
    }
    grid.addEventListener("dblclick",inspect);
    read.title="Read the active or first visible row. Double-click any row for details.";
    toolbar.append(restore,pinNote,close,panel);
    const navigation=wrapper.querySelector(".table-toolbar");
    navigation.querySelector(".table-step + .table-step").after(toggle,read);
    const more=button("More ▾","More table actions",null);
    const menu=element("div","workbench-menu table-more-menu");
    menu.popover="auto";
    more.popoverTargetElement=menu;
    const compact=matchMedia("(max-width: 720px)");
    function arrangeActions() {
      if (menu.matches(":popover-open")) menu.hidePopover();
      more.hidden=!compact.matches;
      if (compact.matches) menu.prepend(read,resetView);
      else {
        toggle.after(read);
        navigation.append(resetView);
      }
    }
    for (const action of [resetView,read]) action.addEventListener("click",()=>{
      if (menu.matches(":popover-open")) menu.hidePopover();
    },{capture:true});
    // The popover takes focus away from the table. Mark exactly which
    // visible row Enter would open, including after filtering or sorting.
    let menuRow, previousLabel;
    menu.addEventListener("beforetoggle",event=>{
      if (event.newState==="open") {
        const rows=Array.from(grid.tBodies[0].rows).filter(row=>!row.hidden);
        menuRow=rows.includes(activeRow) ? activeRow : rows[0];
        if (!menuRow) return;
        previousLabel=read.textContent;
        menuRow.dataset.readTarget="";
        read.setAttribute("aria-label",read.textContent="Read row "+(rows.indexOf(menuRow)+1));
      } else if (menuRow) {
        const row=menuRow;
        menuRow=undefined;
        row.removeAttribute("data-read-target");
        read.setAttribute("aria-label",read.textContent=previousLabel);
        requestAnimationFrame(()=>{
          if (dialog.open && !row.hidden && document.activeElement===more && !menu.matches(":popover-open"))
            returnTo(row,false);
        });
      }
    });
    menu.append(element("small",null,"↑ ↓ Select row · Enter to read"));
    // Reserve room in the toolbar while the native popover is open. Keep
    // Escape, focus restoration and outside-click dismissal native.
    const menuSize=new ResizeObserver(()=>{
      if (menu.offsetHeight) navigation.style.paddingBottom=(menu.offsetHeight+6)+"px";
      else navigation.style.removeProperty("padding-bottom");
    });
    menuSize.observe(menu);
    navigation.append(more,menu);
    arrangeActions();
    compact.addEventListener("change",arrangeActions);
    let matchingRows;
    let groups=[], total=0, index=0, activeRow;
    function move(step) {
      returnHit.hidden=true;
      location.hidden=true;
      activeRow?.removeAttribute("data-table-match");
      activeRow=undefined;
      CSS.highlights.delete("table-current");
      previous.disabled=next.disabled=total<2;
      if (!total) {
        count.textContent=query.value ? "No matches" : "";
        return;
      }
      index=(index+step+total)%total;
      count.textContent=(index+1)+" of "+total;
      const group=groups.find(g=>index<g.first+g.offsets.length);
      const chosenHeader=group.block.closest("th");
      if (chosenHeader) targetHeading(chosenHeader);
      activeRow=group.block.closest("tr");
      const cell=group.block.closest("td");
      if (cell) {
        location.hidden=false;
        location.textContent=(headers[cell.cellIndex]?.textContent || "Column "+(cell.cellIndex+1))+" · "+cell.textContent.trim().slice(0,40);
        location.title="Reveal match · "+cell.textContent;
      }
      activeRow?.setAttribute("data-table-match","");
      const range=renderedTextRange(group,group.offsets[index-group.first],group.lengths?.[index-group.first] ?? query.value.length);
      const current=new Highlight(range);
      current.priority=4;
      CSS.highlights.set("table-current",current);
      revealTranscriptMatch(wrapper,group,range);
    }
    function targetHeading(heading) {
      useHeader.dataset.column=heading.cellIndex;
      useHeader.textContent="Search "+(heading.textContent.trim() || "column "+(heading.cellIndex+1));
      useHeader.title="Search in "+heading.textContent;
    }
    function filterRows() {
      only.disabled=!query.value;
      const active=only.checked && !!query.value;
      const matches=new Set(groups.map(group=>group.block.closest("tr")));
      const rows=Array.from(grid.tBodies[0].rows);
      for (const row of rows) row.hidden=active && !matches.has(row);
      const kept=query.value ? rows.filter(row=>matches.has(row)) : undefined;
      read.disabled=!(active ? kept.length : rows.length);
      summary.textContent=active ? kept.length+" of "+rows.length+" rows" : "";
      view.matchedColumns=new Set();
      if (query.value) for (const group of groups) for (const part of group.parts || [group]) {
        const cell=part.block.closest("td");
        if (cell) view.matchedColumns.add(cell.cellIndex);
      }
      view.matchedCells=new Set(groups.flatMap(group=>(group.parts || [group]).map(part=>part.block.closest("td"))));
      matchingRows=kept;
      comparison.update();
      setCopyRows(kept);
    }
    only.onchange=column.onchange=mode.onchange=()=>refresh();
    function refresh() {
      // Sorting moves the existing cells. Hold the source cell and exact occurrence.
      const current=groups.find(g=>g.block.closest("tr")===activeRow && index>=g.first && index<g.first+g.offsets.length);
      const offset=current?.offsets[index-current.first];
      const literal=mode.value==="numbers" ? conversationLiteralSource(query.value,true) : RegExp.escape(query.value);
      const pattern=query.value && new RegExp(mode.value==="exact" ? "^"+literal+"$" : literal,"giu");
      const value=column.value;
      precise.hidden=true;
      if (mode.value==="contains" && /\d/.test(query.value)) {
        const full=new RegExp(conversationLiteralSource(query.value,true),"iu");
        let exact=0, all=0;
        for (const row of grid.tBodies[0].rows) {
          const cells=value ? [row.cells[Number(value)]] : Array.from(row.cells);
          if (cells.some(cell=>cell && cell.textContent.search(pattern)>=0)) all++;
          if (cells.some(cell=>cell && full.test(cell.textContent))) exact++;
        }
        precise.hidden=!exact || exact>=all;
        precise.textContent="Exact numbers · "+exact+(exact===1 ? " row" : " rows");
        precise.setAttribute("aria-label",precise.textContent);
      }
      const rowMode=mode.value==="words";
      const words=conversationSearchTerms(query.value).map(term=>
        new RegExp(conversationLiteralSource(term,true),"giu"));
      groups=rowMode ? groupedTextMatches(grid,words,true) : pattern ? renderedTextMatches(grid,pattern,"td,th") : [];
      // A word query can span cells. A single-column count includes only
      // rows where all words occur in the same cell.
      const counts=new Map();
      for (const group of groups) {
        if (rowMode) {
          const cells=new Set(group.parts.map(part=>part.block.closest("td")));
          for (const cell of cells) if (words.every(re=>cell.textContent.search(re)>=0))
            counts.set(cell.cellIndex,(counts.get(cell.cellIndex)||0)+1);
        } else {
          const cell=group.block.closest("td,th");
          if (only.checked && cell.matches("th")) continue;
          counts.set(cell.cellIndex,(counts.get(cell.cellIndex)||0)+group.offsets.length);
        }
      }
      const options=[...headers].sort((a,b)=>(counts.get(b.cellIndex)||0)-(counts.get(a.cellIndex)||0));
      column.replaceChildren(new Option("All columns",""),...options.map(cell=>{
        const title=cell.textContent.trim() || "Column "+(cell.cellIndex+1);
        return new Option(title+(query.value ? " · "+(counts.get(cell.cellIndex)||0) : ""),String(cell.cellIndex));
      }));
      column.value=value;
      if (value) groups=rowMode ? groupedTextMatches(grid,words,true,value) :
        groups.filter(group=>group.block.closest("td,th").cellIndex===Number(value));
      const headings=rowMode ? headers.filter(header=>words.length && (!value || header.cellIndex===Number(value)) &&
        words.every(re=>header.textContent.search(re)>=0)) : groups.filter(group=>group.block.matches("th")).map(group=>group.block);
      const heading=headings[0];
      if (only.checked) groups=groups.filter(group=>group.block.closest("td"));
      total=0;
      for (const group of groups) {
        group.first=total;
        total+=group.offsets.length;
      }
      const best=options.find(header=>counts.get(header.cellIndex)>0 && String(header.cellIndex)!==value);
      alternate.hidden=!query.value || !value || !!total || !best;
      if (!alternate.hidden) {
        alternate.dataset.column=best.cellIndex;
        alternate.textContent="Search "+best.textContent+" · "+counts.get(best.cellIndex);
      }
      const kept=groups.find(g=>g.block===current?.block && g.offsets.includes(offset));
      if (kept) index=kept.first+kept.offsets.indexOf(offset);
      else if (current) index=groups.find(g=>g.block.closest("tr")===activeRow)?.first ?? 0;
      else index=Math.min(index,Math.max(0,total-1));
      if (origin && groups.length) {
        const match=groups.find(g=>g.block===origin.cell);
        if (match) {
          const occurrence=match.offsets.indexOf(origin.offset);
          index=match.first+Math.max(0,occurrence);
        }
        origin=undefined;
      }
      filterRows();
      reset.hidden=!query.value && !column.value && mode.value==="contains" && !only.checked;
      CSS.highlights.set("table-results",transcriptHighlights(groups,query.value.length));
      move(0);
      useHeader.hidden=!(heading && !matchingRows?.length);
      read.textContent=useHeader.hidden ? "Read row" : "Read first row";
      read.setAttribute("aria-label",read.textContent);
      chooseHeader.hidden=useHeader.hidden || !only.checked && !rowMode || headings.length<2;
      if (!useHeader.hidden) {
        count.textContent=headings.length===1 ? "Column heading matched · 0 data rows" : headings.length+" headings · 0 data rows";
        const selected=headings.find(cell=>cell===current?.block || String(cell.cellIndex)===useHeader.dataset.column);
        const target=only.checked || rowMode ? selected || heading : groups.find(group=>index<group.first+group.offsets.length).block;
        if (!chooseHeader.hidden) {
          chooseHeader.replaceChildren(...headings.map(cell=>new Option(cell.textContent.trim(),String(cell.cellIndex))));
          chooseHeader.value=String(target.cellIndex);
        }
        targetHeading(target);
      }
    }
    // Keep source indices stable for lossless Markdown copy and restore the
    // original reply order when the expanded view closes.
    const headers=Array.from(grid.tHead.rows[0].cells), body=grid.tBodies[0];
    const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
    const sortStatus=element("span","table-sort-order");
    sortStatus.setAttribute("role","status");
    toolbar.insertBefore(sortStatus,close);
    function sortRows(col,order) {
      const current=Array.from(body.rows);
      const dir=order==="ascending" ? 1 : -1;
      const text=row=>row.cells[col]?.textContent.trim() || "";
      for (const row of current) row.dataset.sourceRow ??=String(row.sectionRowIndex);
      const arranged=current.slice().sort((a,b)=>{
        const original=Number(a.dataset.sourceRow)-Number(b.dataset.sourceRow);
        if (order==="none") return original;
        const x=text(a), y=text(b);
        const delta=x && y && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) ?
          Number(x)-Number(y) : collator.compare(x,y);
        return dir*delta || original;
      });
      for (const cell of headers) cell.setAttribute("aria-sort",cell.cellIndex===col ? order : "none");
      sortStatus.textContent=order==="none" ? "" : (order==="ascending" ? "↑ " : "↓ ")+headers[col].textContent+" · "+order;
      sortStatus.title=sortStatus.textContent;
      if (current.some((row,i)=>arranged[i]!==row)) {
        const fragment=document.createDocumentFragment();
        for (const row of arranged) fragment.append(row);
        body.append(fragment);
      }
      if (!panel.hidden && dialog.open) refresh();
    }
    function sort(event) {
      if (event.target.closest("a,button")) return;
      if (event.type==="keydown" && !["Enter"," "].includes(event.key)) return;
      event.preventDefault();
      const cell=event.currentTarget,prev=cell.getAttribute("aria-sort");
      sortRows(cell.cellIndex,prev==="ascending" ? "descending" : prev==="descending" ? "none" : "ascending");
    }
    for (const cell of headers) {
      cell.tabIndex=0;
      cell.title="Sort ascending, descending or restore original order";
      cell.setAttribute("aria-sort","none");
      cell.addEventListener("click",sort);
      cell.addEventListener("keydown",sort);
    }
    // Cells can arrive while a reply is streaming, or change as file links resolve.
    const observer=new MutationObserver(refresh);
    function open() {
      toggle.hidden=true;
      panel.hidden=false;
      observer.observe(grid,{subtree:true,childList:true,characterData:true});
      refresh();
      query.focus();
      query.select();
    }
    function clear() {
      observer.disconnect();
      query.value="";
      only.checked=false;
      filterRows();
      activeRow?.removeAttribute("data-table-match");
      activeRow=undefined;
      groups=[];
      total=index=0;
      returnHit.hidden=true;
      CSS.highlights.delete("table-current");
      CSS.highlights.delete("table-results");
    }
    function hide() {
      clear();
      panel.hidden=true;
      toggle.hidden=false;
      read.textContent="Read row";
      read.setAttribute("aria-label",read.textContent);
      query.value="";
      column.value="";
      mode.value="contains";
      toggle.focus({preventScroll:true});
    }
    query.oninput=()=>{ index=0; refresh(); };
    function rememberPosition() {
      if (dialog.open) { view.left=wrapper.scrollLeft; view.top=wrapper.scrollTop; }
    }
    wrapper.addEventListener("scroll",rememberPosition);
    dialog.addEventListener("cancel",rememberPosition);
    close.addEventListener("click",rememberPosition,{capture:true});
    dialog.addEventListener("close",()=>{
      toggle.remove();
      read.remove();
      compact.removeEventListener("change",arrangeActions);
      menuSize.disconnect();
      navigation.style.removeProperty("padding-bottom");
      more.remove();
      menu.remove();
      resetView.remove();
      wrapper.removeEventListener("scroll",rememberPosition);
      const sorted=headers.find(cell=>cell.getAttribute("aria-sort")!=="none");
      view.sorted=sorted?.cellIndex;
      view.order=sorted?.getAttribute("aria-sort");
      if (sorted) sortRows(-1,"none");
      for (const cell of headers) {
        cell.removeAttribute("aria-sort");
        cell.removeAttribute("tabindex");
        cell.removeAttribute("title");
        cell.removeEventListener("click",sort);
        cell.removeEventListener("keydown",sort);
      }
      Object.assign(view,{open:!panel.hidden,query:query.value,column:column.value,mode:mode.value,only:only.checked,
        index,signature:grid.textContent,rows:grid.rows.length,matches:query.value ? matchingRows : undefined});
      grid.removeEventListener("dblclick",inspect);
      clear();
    },{once:true});
    dialog.addEventListener("restore-view",()=>{
      if (view.sorted!==undefined) sortRows(view.sorted,view.order);
      if (!view.open) return;
      query.value=view.query;
      column.value=view.column;
      mode.value=view.mode;
      only.checked=view.only;
      index=view.index;
      open();
    },{once:true});
    dialog.onkeydown=event=>{
      if (event.defaultPrevented || event.isComposing || dialog.querySelector(":popover-open,dialog[open]")) return;
      if ((event.target===wrapper || event.target.matches("tbody tr")) &&
          !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey &&
          ["ArrowDown","ArrowUp","Enter"].includes(event.key)) {
        if (event.key==="Enter") readRecord(activeRow);
        else {
          const rows=Array.from(grid.tBodies[0].rows).filter(row=>!row.hidden);
          const step=event.key==="ArrowDown" ? 1 : -1;
          const at=rows.indexOf(activeRow);
          const row=rows[at<0 ? (step>0 ? 0 : rows.length-1) : at+step];
          if (row) {
            highlightRow(row);
            row.tabIndex=-1;
            row.focus({preventScroll:true});
          }
        }
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==="f") open();
      else if (event.key==="Escape" && !panel.hidden) hide();
      else if (event.target===query && event.key==="Enter") move(event.shiftKey ? -1 : 1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    return toolbar;
  }

  const tableSources = new WeakMap();
  function tableControls(grid, markdown) {
    const bar = element("div","table-toolbar");
    const wrapper = grid.parentElement;
    tableSources.set(wrapper, markdown);
    const columns = grid.rows[0].cells;
    for (const index of tableGroupStarts(Array.from(columns,cell=>cell.textContent)))
      columns[index].dataset.columnGroup="";
    // Preserve the exact header text for copy, search and sorting. Only
    // consecutive, explicitly paired UTC and local columns share a label.
    const zonePairs=[];
    for (let i=1;i<columns.length-1;i++) {
      const first=columns[i], second=columns[i+1];
      if (first.childElementCount || second.childElementCount) continue;
      const pair=/^(Start|End) \(UTC\)$/i.exec(first.textContent);
      if (!pair || second.textContent.toLowerCase()!==pair[1].toLowerCase()+" (local)") continue;
      zonePairs.push([first,second]);
      for (const cell of [first,second]) {
        const title=cell.textContent;
        cell.dataset.zoneGroup=pair[1];
        cell.replaceChildren(element("span","zone-context",title.slice(0,pair[1].length+2)),
          element("span","zone-name",title.slice(pair[1].length+2,-1)),element("span","zone-context",")"));
      }
      i++;
    }
    const range = element("span","table-range");
    const pinned=columns[0].textContent.trim().replace(/\s+/g," ") || "Column 1";
    const pin=sidebarGlyph("icon-pin");
    const rangeText=document.createTextNode("");
    range.append(pin,rangeText);
    bar.append(range);
    const steps = [-1,1].map(sign => {
      const step = element("button","table-step");
      step.type = "button";
      step.append(sidebarGlyph(sign < 0 ? "icon-back" : "icon-forward"));
      step.title = "Scroll table " + (sign < 0 ? "left" : "right");
      step.setAttribute("aria-label",step.title);
      step.onclick = () => pageColumns(sign);
      bar.append(step);
      return step;
    });

    // Measure relative to the table, since the first cell itself is sticky.
    // Leave enough space after the last column to align the final page.
    // A native scrollbar or trackpad can still pan inside an oversized cell.
    let lastPage=false, measuredWidth=0;
    // Distribute a page's spare space only for whole columns. Keep naturally
    // oversized cells free to pan. Measure from intrinsic widths on resize.
    function fitColumnPages() {
      for (const cell of columns) cell.style.removeProperty("min-width");
      if (!wrapper.closest(".expanded-table") || columns.length<5 || grid.hasAttribute("data-projected")) return;
      const widths=Array.from(columns,cell=>cell.getBoundingClientRect().width);
      const room=wrapper.clientWidth-widths[0];
      if (room<=0 || grid.getBoundingClientRect().width<=wrapper.clientWidth+1) return;
      for (let first=1;first<columns.length;) {
        let next=first, spare=room;
        while (next<columns.length && widths[next]<=spare+0.5) spare-=widths[next++];
        if (next===first) {first++;continue;}
        const extra=Math.max(0,spare)/(next-first);
        for (let i=first;i<next;i++) columns[i].style.minWidth=widths[i]+extra+"px";
        first=next;
      }
    }
    function columnStops() {
      const bounds=grid.getBoundingClientRect(), pinned=columns[0].getBoundingClientRect().width;
      const available=wrapper.clientWidth-pinned;
      const overflow=Math.max(0,bounds.width-wrapper.clientWidth);
      const stops=[0];
      if (available>0 && overflow>1) {
        for (let i=2;i<columns.length;i++) {
          const x=columns[i].getBoundingClientRect().left-bounds.left-pinned;
          stops.push(x);
          if (x>=overflow-1) break;
        }
        if (stops.at(-1)<overflow-1) stops.push(overflow);
      }
      grid.style.marginInlineEnd=Math.max(0,stops.at(-1)-overflow)+"px";
      measuredWidth=wrapper.clientWidth;
      return {stops,available};
    }
    function pageColumns(sign) {
      const {stops,available}=columnStops(), start=wrapper.scrollLeft;
      // Repeat the last column if the trailing cue covered part of it.
      // Page to a whole column. Free scrolling can still pan inside a value.
      const page=Math.max(1,available-(stops.some(x=>Math.abs(x-start-sign*available)<1.1) ? 0 : 24));
      const step=sign>0 ? stops.findLast(x=>x>start+1 && x<=start+page+1) :
        stops.find(x=>x<start-1 && x>=start-page-1);
      const edge=sign>0 ? stops.find(x=>x>start+1) : stops.findLast(x=>x<start-1);
      if (edge===undefined) return;
      wrapper.scrollLeft=step ?? edge;
    }
    wrapper.addEventListener("keydown",event=>{
      if ((event.target!==wrapper && !event.target.matches("tbody tr")) || event.defaultPrevented || event.isComposing ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (event.key!=="ArrowLeft" && event.key!=="ArrowRight") return;
      event.preventDefault();
      pageColumns(event.key==="ArrowLeft" ? -1 : 1);
    });
    // Adding the sortable headers changes column widths. Restore an aligned
    // page by its leading column, leaving manual pans within a cell alone.
    function alignedColumn() {
      const start=columns[0].getBoundingClientRect().right;
      return Array.from(columns).findIndex((cell,i)=>i>0 && Math.abs(cell.getBoundingClientRect().left-start)<=1.1);
    }

    // The first column stays pinned, even when columns in the middle scroll out.
    function showColumns() {
      const left = wrapper.scrollLeft > 1;
      const end = wrapper.getBoundingClientRect().left+wrapper.clientLeft+wrapper.clientWidth;
      const right = grid.getBoundingClientRect().right > end+1;
      // Window growth clamps scrollLeft before the observer can restore the
      // trailing margin. Retain the reader's end position through that clamp.
      if (wrapper.clientWidth===measuredWidth)
        lastPage=left && wrapper.scrollWidth-wrapper.clientWidth-wrapper.scrollLeft<=1;
      wrapper.toggleAttribute("data-more-left",left);
      wrapper.toggleAttribute("data-more-right",right);
      pin.style.display=left ? "" : "none";
      steps[0].setAttribute("aria-disabled",String(!left));
      steps[1].setAttribute("aria-disabled",String(!right));
      // Repeat the group above Local if UTC has scrolled behind the key.
      const start = columns[0].getBoundingClientRect().right;
      for (const [first,second] of zonePairs)
        second.toggleAttribute("data-shared-zone",!left || first.getBoundingClientRect().left>=start-1);
      if (!left && !right) {
        grid.style.removeProperty("clip-path");
        return;
      }
      let first, last;
      for (let i=1;i<columns.length;i++) {
        const bounds=columns[i].getBoundingClientRect();
        if (bounds.left>=end) break;
        const visible=Math.min(bounds.right,end)-Math.max(bounds.left,start);
        if (visible < Math.min(bounds.width,end-start)-1) continue;
        first ??= i+1;
        last = i+1;
      }
      // Only trim a partial trailing column on a fully aligned page. Preserve
      // arbitrary trackpad positions and oversized values for manual inspection.
      let clip="";
      if (right && last && alignedColumn()>0 && !wrapper.hasAttribute("data-panning")) {
        const edge=columns[last-1].getBoundingClientRect().right;
        if (edge<end-1) clip="inset(0 "+(grid.getBoundingClientRect().right-edge)+"px 0 0)";
      }
      grid.style.clipPath=clip;
      const visible=left ? first : 1;
      const label=pinned.length>18 ? pinned.slice(0,17)+"…" : pinned;
      const text=(left ? label+" pinned · " : "")+(visible ? "Cols " : "")+
        (visible ? visible+(last>visible ? "–"+last : "") : "Partial column")+" of "+columns.length;
      if (rangeText.data!==text) rangeText.data=text;
      range.title=left ? pinned+" stays pinned while scrolling" : "";
    }
    const sizes = new ResizeObserver(entries=>{
      // The view timeline includes any non-overlay horizontal scrollbar.
      // Percentage sticky insets alone would drift by its thickness.
      for (const entry of entries) if (entry.target===wrapper)
        wrapper.style.setProperty("--table-height",entry.borderBoxSize[0].blockSize+"px");
      wrapper.style.setProperty("--table-edge-height",Math.max(0,Math.min(grid.offsetHeight,wrapper.clientHeight-bar.offsetHeight))+"px");
      const atEnd=lastPage && measuredWidth!==wrapper.clientWidth;
      if (measuredWidth!==wrapper.clientWidth) fitColumnPages();
      const {stops}=columnStops();
      if (atEnd) wrapper.scrollLeft=stops.at(-1);
      showColumns();
    });
    sizes.observe(wrapper,{box:"border-box"});
    sizes.observe(grid);
    sizes.observe(bar);
    let horizontal=0;
    wrapper.addEventListener("scroll",()=>{
      if (horizontal===wrapper.scrollLeft) return;
      horizontal=wrapper.scrollLeft;
      wrapper.setAttribute("data-panning","");
      showColumns();
    });
    wrapper.addEventListener("scrollend",()=>{
      wrapper.removeAttribute("data-panning");
      showColumns();
    });
    const expand = element("button","transcript-copy","Expand");
    expand.type = "button";
    expand.setAttribute("aria-label","Expand table");
    expand.setAttribute("aria-haspopup","dialog");
    let view={};
    expand.onclick = () => {
      if (view.rows!==grid.rows.length || view.signature!==grid.textContent) view={};
      // Capture the source cell before moving its DOM nodes into the dialog.
      const active=CSS.highlights.get("transcript-current")?.values().next().value;
      const project=wrapper.closest("#chat")?.projectMatch;
      const current=active && grid.contains(active.startContainer) ? active : project?.range;
      let origin;
      if (current && grid.contains(current.startContainer)) {
        const cell=current.startContainer.parentElement.closest("td,th");
        const prefix=new Range();
        prefix.selectNodeContents(cell);
        prefix.setEnd(current.startContainer,current.startOffset);
        origin={cell,offset:prefix.toString().length};
        const rowQuery=current===project?.range && project.flags?.sameRow && project.query;
        view={...view,open:true,query:rowQuery || current.toString(),column:"",mode:rowQuery ? "words" : "contains",only:false,index:0};
        delete view.left;
        delete view.top;
        CSS.highlights.delete("transcript-current");
        CSS.highlights.delete("transcript-results");
      }
      const dialog = element("dialog","expanded-table");
      let context=wrapper.previousElementSibling;
      while (context && !context.matches("h1,h2,h3,h4,h5,h6,.reply-table")) context=context.previousElementSibling;
      const title=element("strong","table-title",context?.matches("h1,h2,h3,h4,h5,h6") ? context.textContent.trim() : pinned);
      title.title=title.textContent;
      dialog.setAttribute("aria-label","Expanded table · "+title.textContent);
      const close = element("button","dialog-close");
      close.append(sidebarGlyph("icon-close"));
      close.setAttribute("aria-label","Close table");
      close.title="Close table (Esc)";
      close.type = "button";
      close.onclick = () => dialog.close();
      // Move the original so streamed rows, file links and copy actions stay live.
      const spacer = element("div","table-spacer");
      spacer.style.height = wrapper.offsetHeight+"px";
      const {scrollTop,scrollLeft} = wrapper;
      const column=alignedColumn();
      // Reopen where the reader left off, unless they moved in chat since.
      if (view.inlineLeft!==scrollLeft) delete view.left;
      view.inlineLeft=scrollLeft;
      wrapper.replaceWith(spacer);
      spacer.after(dialog);
      const tools=tableSearch(dialog,grid,wrapper,close,setCopyRows,view,resetColumns,{selectedColumns,setColumn,picks,pickFields},origin,columnStops);
      tools.prepend(title);
      dialog.append(tools,wrapper);
      expand.hidden = true;
      setCopyRows(filtered);
      // Only tighten short, uniform tables when it avoids scrolling. Measure
      // the space after the toolbar and the native horizontal scrollbar.
      function fitRows() {
        const rows=grid.tBodies[0]?.rows;
        if (!dialog.open || !rows?.length) return;
        const room=Math.min(parseFloat(getComputedStyle(wrapper).maxHeight)-wrapper.offsetHeight,
          parseFloat(getComputedStyle(dialog).maxHeight)-dialog.offsetHeight);
        const available=wrapper.clientHeight+room-bar.offsetHeight;
        const canFit=()=>{
          const font=parseFloat(getComputedStyle(grid).fontSize);
          if (rows.length*font>available || !matchMedia("(pointer:fine)").matches) return false;
          const visible=Array.from(rows).filter(row=>!row.hidden);
          const height=visible[0]?.getBoundingClientRect().height;
          if (!height || height>font*2.6 || visible.some(row=>Math.abs(row.getBoundingClientRect().height-height)>1)) return false;
          // Account for the .35em to .2em padding change even after fitting,
          // so a second ResizeObserver delivery does not reverse the decision.
          const saving=.3*font*visible.length;
          const full=grid.getBoundingClientRect().height+(wrapper.hasAttribute("data-fit-rows") ? saving : 0);
          return full>available+1 && full-saving<=available+1;
        };
        wrapper.toggleAttribute("data-fit-rows",canFit());
      }
      const fit=new ResizeObserver(fitRows);
      for (const node of [grid,wrapper,tools,bar]) fit.observe(node);
      window.addEventListener("resize",fitRows);
      dialog.onclose = () => {
        removalHistory.length=0;
        fit.disconnect();
        window.removeEventListener("resize",fitRows);
        wrapper.removeAttribute("data-fit-rows");
        expand.hidden = false;
        setCopyRows();
        spacer.replaceWith(wrapper);
        setCopyRows();
        dialog.remove();
        expand.focus({preventScroll:true});
        fitColumnPages();
        columnStops();
        wrapper.scrollTo(scrollLeft,scrollTop);
        if (origin && current===project?.range) chat.dispatchEvent(new Event("restore-search-hit"));
      };
      dialog.showModal();
      fitColumnPages();
      dialog.dispatchEvent(new Event("restore-view"));
      const {stops}=columnStops();
      const start=column>0 ? stops[Math.min(column-1,stops.length-1)] : scrollLeft;
      if (!origin) wrapper.scrollTo(view.left ?? start,view.top ?? scrollTop);
      if (!view.open) wrapper.focus({preventScroll:true});
    };
    const trigger = element("button","transcript-copy","Copy table");
    trigger.type = "button";
    trigger.append(element("span","disclosure-arrow"));
    const menu = element("div","workbench-menu table-copy-menu");
    menu.popover = "auto";
    menu.setAttribute("role","group");
    menu.setAttribute("aria-label","Copy table format");
    trigger.popoverTargetElement = menu;
    menu.addEventListener("toggle",()=>{if (menu.matches(":popover-open")) menu.scrollTop=0;});
    const {feedback,write} = clipboardFeedback();
    const sourceNumber=row=>Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1;
    function spreadsheet(rows,indices,numbers=false) {
      return Array.from(rows ? [...grid.tHead.rows,...rows] : grid.rows,row =>
        (numbers ? (row.parentElement===grid.tHead ? "Source row" : sourceNumber(row))+"\t" : "")+
        Array.from(indices || Array.from(row.cells,cell=>cell.cellIndex),i => {
        const value = row.cells[i]?.textContent ?? "";
        return /["\t\r\n]/.test(value) ? '"' + value.replaceAll('"','""') + '"' : value;
      }).join("\t")).join("\r\n");
    }
    let filtered;
    function copyOption(read,subset) {
      const option = element("button");
      option.type = "button";
      option.onclick = () => {
        menu.hidePopover();
        trigger.focus({preventScroll:true});
        const chosen=selectedColumns();
        const sorted=grid.querySelector('th[aria-sort]:not([aria-sort="none"])');
        if (subset==="last" && !savedMatches()) { setCopyRows(); return; }
        const rows=subset==="last" ? view.matches : subset ? filtered : sorted ? Array.from(grid.tBodies[0].rows) : undefined;
        void write(read(rows,chosen.length===columns.length ? undefined : chosen));
      };
      menu.append(option);
      return option;
    }
    const sheet=copyOption(spreadsheet,true), source=copyOption(markdown,true);
    const allSheet=copyOption(spreadsheet,false), allSource=copyOption(markdown,false);
    const lastLabel=element("strong"), lastSheet=copyOption(spreadsheet,"last"), lastSource=copyOption(markdown,"last");
    function savedMatches() {
      return !expand.hidden && view.matches?.length && view.rows===grid.rows.length && view.signature===grid.textContent;
    }
    const picker=element("details","copy-columns"), caption=element("summary"), choices=[];
    picker.append(caption);
    function choice(name) {
      const input=element("input"), label=element("label");
      input.type="checkbox";
      input.checked=true;
      label.append(input,name);
      picker.append(label);
      return input;
    }
    const selectAll=choice("All columns");
    function selectedColumns() {
      return choices.flatMap((check,i)=>check.checked ? [i] : []);
    }
    for (const column of columns) {
      const check=choice(column.textContent.trim() || "Column "+(column.cellIndex+1));
      check.onchange=()=>setCopyRows(filtered);
      choices.push(check);
    }
    function setColumn(index,checked) {
      choices[index].checked=checked;
      setCopyRows(filtered);
    }
    function resetColumns() {
      for (const check of choices) check.checked=true;
      setCopyRows(filtered);
    }
    selectAll.onchange=()=>{
      for (const check of choices) check.checked=selectAll.checked;
      setCopyRows(filtered);
    };
    const matchedLabel=element("strong"), allLabel=element("strong"), resetCopy=element("button",null,"Reset columns");
    resetCopy.type="button";
    resetCopy.onclick=resetColumns;
    menu.replaceChildren(matchedLabel,sheet,source,allLabel,allSheet,allSource,lastLabel,lastSheet,lastSource,picker,resetCopy);
    const includeHits=element("button","side-small include-hit-columns");
    includeHits.type="button";
    includeHits.onclick=()=>{
      for (const i of view.matchedColumns || []) choices[i].checked=true;
      setCopyRows(filtered);
      trigger.focus();
    };
    const projection=element("button","side-small","Selected columns only");
    projection.type="button";
    projection.onclick=()=>{
      projection.setAttribute("aria-pressed",String(projection.getAttribute("aria-pressed")!=="true"));
      setCopyRows(filtered);
    };
    const preview=element("button","side-small","Preview selected columns");
    preview.type="button";
    preview.onclick=()=>{
      const snapshot=element("dialog","table-record selected-columns");
      let chosen=selectedColumns();
      const scope=element("select");
      scope.setAttribute("aria-label","Rows to preview");
      if (filtered?.length) scope.add(new Option("Matching rows","matches"));
      scope.add(new Option("All rows","all"));
      scope.hidden=!filtered?.length;
      const exit=element("button","side-small","Back to table");
      const copy=element("button","side-small","Copy for spreadsheet");
      copy.type=exit.type="button";
      const table=element("table"), body=element("div","reply-table");
      const omitted=Array.from(view.matchedColumns || []).filter(i=>!chosen.includes(i)).map(i=>columns[i].textContent);
      const note=element("p",null,omitted.length ? "Matches omitted · "+omitted.join(", ") : "");
      note.hidden=!omitted.length;
      const withoutHit=row=>filtered?.includes(row) && !chosen.some(i=>view.matchedCells?.has(row.cells[i]));
      const add=element("button","side-small","Include matching columns");
      add.type="button";
      const chosenRows=()=>filtered?.filter(row=>!withoutHit(row)) || [];
      if (filtered?.some(withoutHit))
        scope.add(new Option("Match selected columns only · "+chosenRows().length,"chosen"));
      add.hidden=!omitted.length;
      add.onclick=()=>{
        for (const i of view.matchedColumns) choices[i].checked=true;
        chosen=selectedColumns();
        setCopyRows(filtered);
        note.hidden=add.hidden=true;
        if (scope.value==="chosen") scope.value="matches";
        scope.querySelector('[value="chosen"]')?.remove();
        scope.onchange();
      };
      const rows=()=>scope.value==="chosen" ? chosenRows() : scope.value==="matches" ? filtered : Array.from(grid.tBodies[0].rows);
      const size=element("strong");
      scope.onchange=()=>{
        table.replaceChildren();
        const count=rows().length;
        size.textContent="Selected columns · "+chosen.length+" · "+count+(count===1 ? " row" : " rows");
        copy.disabled=!count;
        copy.textContent="Copy for spreadsheet";
        const head=table.createTHead(), cells=table.createTBody();
        for (const row of [grid.tHead.rows[0],...rows()]) {
          const header=row===grid.tHead.rows[0];
          const line=(header ? head : cells).insertRow();
          for (const i of chosen) line.append(element(header ? "th" : "td",null,row.cells[i]?.textContent || ""));
          if (!header && withoutHit(row)) line.cells[0].append(element("small","omitted-hit"," · match excluded"));
        }
      };
      scope.onchange();
      body.append(table);
      snapshot.setAttribute("aria-label","Selected columns");
      snapshot.append(size,note,add,scope,copy,exit,body);
      const {scrollLeft,scrollTop}=wrapper;
      menu.hidePopover();
      (grid.closest("dialog") || document.body).append(snapshot);
      snapshot.onclose=()=>{
        snapshot.remove();
        trigger.focus({preventScroll:true});
        wrapper.scrollTo(scrollLeft,scrollTop);
      };
      exit.onclick=()=>snapshot.close();
      copy.onclick=async()=>{
        try { await window.codefactory.copyText(spreadsheet(rows(),chosen)); copy.textContent="Copied"; }
        catch {copy.textContent="Retry copy";}
      };
      snapshot.showModal();
    };
    resetCopy.before(preview);
    const removalHistory=[];
    const picks=new Set(), pickRows=element("button","side-small");
    let pickOrder, includeNumbers=false;
    const pickFields={};
    pickRows.type="button";
    function summarizePicks() {
      const hidden=[...picks].filter(row=>row.hidden).length;
      const expanded=grid.closest(".expanded-table");
      for (const row of grid.tBodies[0].rows) {
        row.toggleAttribute("data-picked",picks.has(row));
        const cell=expanded && picks.size && !row.hidden && !picks.has(row) && row.querySelector("td:not([hidden])");
        const old=row.querySelector(".table-add-pick");
        if (old && old.parentElement===cell) continue;
        old?.remove();
        if (!cell) continue;
        // The label is generated in CSS so cell text stays intact for copy, sort and search.
        const add=element("button","side-small table-add-pick");
        add.type="button";
        add.setAttribute("aria-label","Add source row "+sourceNumber(row)+" to picks");
        add.onclick=event=>{
          event.stopPropagation();
          picks.add(row);
          summarizePicks();
          pickRows.focus({preventScroll:true});
        };
        cell.append(add);
      }
      pickRows.hidden=!grid.closest(".expanded-table");
      pickRows.disabled=!selectedColumns().length;
      pickRows.textContent=picks.size ? "Review "+picks.size+" picked"+(hidden ? " · "+hidden+" hidden" : "") : "Pick rows";
    }
    pickRows.onclick=()=>{
      const dialog=element("dialog","table-record picked-records");
      let chosen=pickFields.columns || selectedColumns();
      const table=element("table"), body=table.createTBody(), head=table.createTHead().insertRow();
      const rows=Array.from(grid.tBodies[0].rows), total=element("strong");
      const {feedback,write}=clipboardFeedback();
      const action=(label,onClick)=>{
        const btn=element("button","side-small",label);
        btn.type="button";
        btn.onclick=onClick;
        return btn;
      };
      const order=element("select"), number=element("input"), label=element("label");
      order.setAttribute("aria-label","Picked row order");
      order.add(new Option("Source order","source"));
      order.add(new Option("Pick order","pick"));
      order.add(new Option("Current table order","table"));
      number.type="checkbox";
      order.value=pickOrder || (grid.querySelector('th[aria-sort]:not([aria-sort="none"])') ? "table" : "source");
      number.checked=includeNumbers;
      label.append(number," Include source row numbers");
      const sourceOrder=[...rows].sort((a,b)=>sourceNumber(a)-sourceNumber(b));
      const ordered=()=>order.value==="pick" ? [...picks] : (order.value==="table" ? rows : sourceOrder).filter(row=>picks.has(row));
      const copy=read=>{
        const chosenRows=ordered();
        const count=chosenRows.length, hidden=chosenRows.filter(row=>row.hidden).length;
        const format=read===markdown ? "Markdown" : "Spreadsheet";
        void write(read(chosenRows,chosen,number.checked),format+" copied · "+count+(count===1 ? " row" : " rows")+" · "+hidden+" outside filter · "+order.selectedOptions[0].textContent+
          (number.checked ? " · with source numbers" : ""));
      };
      const sheet=action("Copy for spreadsheet",()=>copy(spreadsheet)), source=action("Copy as Markdown",()=>copy(markdown));
      const preview=action("Preview picks",()=>{
        preview.setAttribute("aria-pressed",String(preview.getAttribute("aria-pressed")!=="true"));
        sync();
      });
      const close=action("Back to table",()=>dialog.close());
      const actions=element("div","expanded-table-tools");
      function remove(rows) {
        const before=[...picks], removed=rows.filter(row=>picks.delete(row));
        if (!removed.length) return;
        removalHistory.push({before,removed});
        if (removalHistory.length>20) removalHistory.shift();
      }
      const keep=action("",()=>{
        remove([...picks].filter(row=>row.hidden));
        sync();
        undo.focus();
      });
      const undo=action("Undo removal",()=>{
        const {before,removed}=removalHistory.pop();
        const restored=new Set([...picks,...removed]);
        picks.clear();
        for (const row of before) if (restored.has(row)) picks.add(row);
        for (const row of restored) picks.add(row);
        sync();
        (keep.hidden ? preview : keep).focus();
      });
      const matching=rows.filter(row=>!row.hidden), bulk=element("label"), all=element("input"), effect=element("span");
      all.type="checkbox";
      all.setAttribute("aria-label","Select matching rows");
      bulk.append(all," Select matching rows ",effect);
      const entries=new Map();
      all.onchange=()=>{
        if (all.checked) for (const row of matching) picks.add(row);
        else remove(matching);
        sync();
      };
      order.onchange=number.onchange=()=>{
        pickOrder=order.value;
        includeNumbers=number.checked;
        sync();
      };
      const reveal=action("Show in table",()=>{
        dialog.close();
        const filter=grid.closest("dialog")?.querySelector(".table-filter input:checked");
        if (filter) filter.click();
        picks.values().next().value?.scrollIntoView({block:"center"});
      });
      const columnsPanel=element("details","picked-columns"), caption=element("summary");
      const reset=action("Reset to all columns",()=>{
        for (const input of columnInputs) input.checked=true;
        sync();
      });
      let previousFields;
      const undoFields=action("Undo column choice",()=>{
        columnInputs.forEach((input,i)=>input.checked=previousFields.includes(i));
        previousFields=undefined;
        undoFields.hidden=true;
        sync();
        reset.focus();
      });
      undoFields.hidden=true;
      columnsPanel.append(caption,reset,undoFields);
      const columnInputs=Array.from(columns,(column,i)=>{
        const label=element("label"), input=element("input");
        input.type="checkbox";
        input.checked=chosen.includes(i);
        input.onchange=()=>sync();
        label.append(input,column.textContent || "Column "+(i+1));
        const only=action("Only this column",()=>{
          previousFields=chosen;
          undoFields.hidden=false;
          columnInputs.forEach((field,j)=>field.checked=i===j);
          sync();
        });
        only.setAttribute("aria-label","Only this column · "+label.textContent);
        only.setAttribute("aria-keyshortcuts","Alt+Enter");
        only.title="Only this column · Alt+Enter on the checkbox";
        input.onkeydown=event=>{
          if (event.altKey && event.key==="Enter") {event.preventDefault();only.click();}
        };
        const pair=element("span","picked-column");
        pair.append(label,only);
        columnsPanel.append(pair);
        return input;
      });
      actions.append(total,preview,bulk,order,label,keep,reveal,undo,sheet,source,close,feedback);
      const sync=()=>{
        summarizePicks();
        preview.disabled=!picks.size;
        if (!picks.size) preview.setAttribute("aria-pressed","false");
        const filtered=preview.getAttribute("aria-pressed")==="true";
        preview.textContent=filtered ? "Edit picks" : "Preview picks";
        const selected=matching.filter(row=>picks.has(row)).length;
        bulk.hidden=filtered;
        all.checked=selected===matching.length && selected>0;
        all.disabled=!matching.length;
        all.indeterminate=selected>0 && !all.checked;
        effect.textContent=all.checked ? "(remove "+selected+")" : "(add "+(matching.length-selected)+")";
        order.hidden=!filtered;
        head.cells[0].textContent=number.checked ? "Source row · included in copy" : "Source row";
        const view=filtered ? ordered() : rows;
        let next=body.firstElementChild;
        for (const row of view) {
          const tr=entries.get(row);
          if (!tr) continue;
          if (tr!==next) body.moveBefore(tr,next);
          next=tr.nextElementSibling;
        }
        const hidden=rows.filter(row=>row.hidden && picks.has(row)).length;
        total.textContent=picks.size+" picked"+(hidden ? " · includes "+hidden+" outside filter" : "");
        chosen=columnInputs.flatMap((input,i)=>input.checked ? [i] : []);
        if (chosen.length) pickFields.columns=chosen;
        caption.textContent="Export columns · "+chosen.length+" of "+columnInputs.length;
        for (const row of table.rows)
          columnInputs.forEach((input,i)=>row.cells[i+1].hidden=!input.checked);
        sheet.disabled=source.disabled=!picks.size || !chosen.length;
        reveal.hidden=keep.hidden=!hidden;
        keep.textContent=hidden===picks.size ? "Clear all "+hidden+(hidden===1 ? " pick" : " picks") : "Keep matching picks · remove "+hidden;
        undo.hidden=!removalHistory.length;
        if (!undo.hidden) {
          const {removed}=removalHistory.at(-1);
          undo.textContent="Undo removal · "+(removed.length===1 ? "row "+sourceNumber(removed[0]) : removed.length+" rows");
        }
        feedback.textContent="";
        for (const tr of body.rows) {
          const check=tr.querySelector("input");
          check.checked=picks.has(tr.source);
          tr.hidden=filtered && !check.checked || tr.source.hidden && !check.checked;
        }
      };
      head.append(element("th",null,"Source row"),...Array.from(columns,column=>element("th",null,column.textContent)));
      for (const row of rows) {
        if (row.hidden && !picks.has(row) && !removalHistory.some(change=>change.removed.includes(row))) continue;
        const tr=body.insertRow(), label=element("label"), pick=element("input");
        pick.type="checkbox";
        pick.checked=picks.has(row);
        tr.source=row;
        entries.set(row,tr);
        pick.setAttribute("aria-label","Pick source row "+(Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1));
        pick.onchange=()=>{
          if (pick.checked) picks.add(row);
          else remove([row]);
          sync();
          if (tr.hidden) {
            const available=Array.from(body.rows).filter(r=>!r.hidden);
            const next=available.find(r=>r.rowIndex>tr.rowIndex) || available.at(-1);
            (next?.querySelector("input") || close).focus();
          }
        };
        label.append(pick," "+(Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1)+(row.hidden ? " · hidden" : ""));
        tr.insertCell().append(label);
        columnInputs.forEach((_,i)=>tr.insertCell().textContent=row.cells[i]?.textContent);
      }
      dialog.setAttribute("aria-label","Pick rows to copy");
      sync();
      const viewport=element("div","pick-viewport");
      viewport.append(table);
      dialog.append(actions,columnsPanel,viewport);
      grid.closest("dialog").append(dialog);
      dialog.onclose=()=>{dialog.remove();pickRows.focus({preventScroll:true});};
      dialog.showModal();
    };
    function setCopyRows(rows) {
      summarizePicks();
      filtered=rows;
      const total=grid.tBodies[0].rows.length, distinct=!!rows && rows.length!==total;
      const chosen=selectedColumns(), count=chosen.length, partial=count!==columns.length;
      const excluded=Array.from(view.matchedColumns || []).filter(i=>!chosen.includes(i));
      for (const cell of columns) cell.toggleAttribute("data-excluded",!chosen.includes(cell.cellIndex));
      projection.hidden=!partial || !count || !grid.closest(".expanded-table");
      if (projection.hidden) projection.setAttribute("aria-pressed","false");
      const onlySelected=projection.getAttribute("aria-pressed")==="true";
      projection.textContent=onlySelected ? "Show all columns" : "Selected columns only";
      if (onlySelected || grid.hasAttribute("data-projected")) {
        grid.toggleAttribute("data-projected",onlySelected);
        for (const row of grid.rows) for (const cell of row.cells)
          cell.hidden=onlySelected && !chosen.includes(cell.cellIndex);
      }
      includeHits.hidden=!excluded.length;
      includeHits.textContent="Include excluded matches · "+excluded.map(i=>columns[i].textContent).join(", ");
      const quantity=n=>n+(n===1 ? " row" : " rows");
      const label=distinct ? "Copy "+rows.length+(grid.querySelector("tbody tr[hidden]") ? "" : " matching")+
        (rows.length===1 ? " row" : " rows") : "Copy table";
      const hiddenCount=grid.querySelectorAll("tbody tr[hidden]").length;
      trigger.firstChild.data=hiddenCount && !rows?.length ? "Copy matching rows (0)" : partial || rows && !distinct ?
        (rows?.length===0 ? "Copy all " : "Copy ")+quantity(rows?.length || total)+" × "+count+(count===1 ? " column" : " columns") :
        rows?.length===0 ? "Copy all "+quantity(total) : label;
      trigger.title=chosen.map(i=>columns[i].textContent.trim() || "Column "+(i+1)).join(", ") || "Select columns to copy";
      matchedLabel.hidden=sheet.hidden=source.hidden=!distinct;
      matchedLabel.textContent=distinct ? "Matching · "+quantity(rows.length) : "";
      allLabel.hidden=!rows;
      allLabel.textContent=hiddenCount ? "Include "+hiddenCount+" hidden "+(hiddenCount===1 ? "row" : "rows") : "All "+quantity(total);
      lastLabel.hidden=lastSheet.hidden=lastSource.hidden=!savedMatches();
      if (!lastLabel.hidden) {
        const sourceRow=row=>Number(row.dataset.sourceRow ?? row.sectionRowIndex)+1;
        const sorted=view.sorted===undefined ? "" : " · "+columns[view.sorted].textContent+" "+view.order;
        const span=view.matches.length>1 ? "source rows "+sourceRow(view.matches[0])+" → "+sourceRow(view.matches.at(-1)) :
          "source row "+sourceRow(view.matches[0]);
        lastLabel.textContent="Last search · "+view.query+sorted+" · "+view.matches.length+
          (view.matches.length===1 ? " matching row" : " matching rows")+" · "+span;
        lastSheet.textContent="Copy last "+quantity(view.matches.length)+" for spreadsheet";
        lastSource.textContent="Copy last "+quantity(view.matches.length)+" as Markdown";
        lastSheet.disabled=lastSource.disabled=!count;
      }
      preview.hidden=!partial || !count;
      resetCopy.hidden=!partial;
      caption.textContent=!partial ? "All columns" : count+" of "+columns.length+" columns";
      selectAll.checked=!partial;
      selectAll.indeterminate=count>0 && partial;
      sheet.disabled=source.disabled=!rows?.length || !count;
      allSheet.disabled=allSource.disabled=!count;
      for (const [format,matching,all,verb] of [["Spreadsheet",sheet,allSheet," for spreadsheet"],["Markdown",source,allSource," as Markdown"]]) {
        matching.textContent=format;
        matching.setAttribute("aria-label",label+verb);
        all.textContent=rows ? format+" · all "+quantity(total) : "Copy"+verb;
        all.setAttribute("aria-label",(rows ? "Copy all "+quantity(total) : "Copy")+verb);
      }
    }
    setCopyRows();
    bar.append(expand,trigger,menu,feedback,includeHits,projection,pickRows);
    return bar;
  }

  const shortTime = new Intl.DateTimeFormat(undefined, {timeStyle:"short"});
  const shortDateTime = new Intl.DateTimeFormat(undefined, {dateStyle:"short", timeStyle:"short"});
  function showReplyEnd(article, label, date, exactDateTime) {
    const actions = article.querySelector(".reply-actions") || element("footer", "reply-actions");
    const compact = article.classList.contains("short-reply");
    const format = date.toDateString() === new Date().toDateString() ? shortTime : shortDateTime;
    const time = element("time", "turn-end");
    time.dateTime = date.toISOString();
    time.title = label + " · " + exactDateTime;
    time.tabIndex = 0;
    time.setAttribute("aria-label", time.title);
    const prefix = compact && label === "Finished" ? "" : label + " ";
    time.append(element("span", "reply-end-short", prefix + format.format(date)),
      element("span", "reply-end-exact", time.title));
    if (compact) actions.prepend(time);
    else {
      actions.append(time);
      article.append(actions);
    }
  }

  const languageNames = new Map([
    ["js","JavaScript"],["javascript","JavaScript"],["ts","TypeScript"],["typescript","TypeScript"],
    ["jsx","JSX"],["tsx","TSX"],["py","Python"],["python","Python"],["rs","Rust"],["go","Go"],
    ["cpp","C++"],["cs","C#"],["csharp","C#"],["c","C"],["java","Java"],["sh","Shell"],
    ["bash","Bash"],["ps1","PowerShell"],["powershell","PowerShell"],["json","JSON"],["sql","SQL"],
    ["html","HTML"],["css","CSS"],["md","Markdown"],["diff","Diff"],["patch","Patch"]
  ]);
  let nextCodeId = 0;
  function codeBlock(body, language, copyLabel = "Copy code") {
    const block = element("div", "code-block");
    const bar = element("div", "code-toolbar");
    const pre = element("pre");
    const code = element("code");
    code.dataset.language = language;
    const [copy, feedback] = copyControl("Copy", copyLabel, () => code.textContent);
    copy.prepend(sidebarGlyph("icon-copy"));
    const label = languageNames.get(language.toLowerCase()) || language || "Code";
    bar.append(element("span", "code-language", label), feedback);
    const diff = /^(diff|patch)$/i.test(language);
    if (diff) {
      block.classList.add("reply-diff");
      const wrap = element("button","transcript-copy","Wrap");
      wrap.type = "button";
      wrap.setAttribute("aria-label","Wrap diff lines");
      wrap.setAttribute("aria-pressed","false");
      wrap.onclick = () => wrap.setAttribute("aria-pressed", String(block.classList.toggle("wrap-lines")));
      bar.append(wrap);
    }
    bar.append(copy);
    pre.append(code);
    block.append(bar, pre);
    body.append(block);
    let lines = 0, excerpt, toggle;
    function setExpanded(expanded) {
      pre.hidden = !expanded;
      excerpt.hidden = expanded;
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.textContent = expanded ? "Show fewer lines" : "Show all " + lines + " lines";
    }
    return {node:code, appendLine(text) {
      if (diff) {
        const row = element("span","reply-diff-line",text);
        if (!/^(?:---|\+\+\+)(?:\s|$)/.test(text)) {
          if (text.startsWith("+")) row.classList.add("diff-add");
          if (text.startsWith("-")) row.classList.add("diff-remove");
        }
        code.append(row);
      } else code.append(text);
      lines++;
      if (lines === 1 && !diff) block.classList.add("single-line-code");
      if (lines === 2) block.classList.remove("single-line-code");
      if (lines === 18) {
        // Clone the first lines, preserving diff marks and the full source for copying.
        excerpt = element("pre", "code-excerpt");
        const sample = element("code");
        for (const line of Array.from(code.childNodes).slice(0,12)) sample.append(line.cloneNode(true));
        if (!diff) desktopSyntax.paint(sample, sample.textContent, language);
        excerpt.append(sample);
        pre.before(excerpt);
        pre.id = "transcript-code-" + ++nextCodeId;
        toggle = element("button", "code-disclosure");
        toggle.type = "button";
        toggle.setAttribute("aria-controls", pre.id);
        toggle.onclick = () => setExpanded(pre.hidden);
        block.append(toggle);
        setExpanded(false);
      } else if (toggle && pre.hidden) {
        toggle.textContent = "Show all " + lines + " lines";
      }
    }};
  }

  function deliverySection(commands,links) {
    const group = element("section","delivery-evidence");
    const tests = commands.filter(({command,args}) => {
      const executable = command.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd)$/,"");
      if (executable === "node") return args[0] === "--test";
      if (["python","python3","py"].includes(executable)) return args[0] === "-m" && ["pytest","unittest"].includes(args[1]);
      if (["pytest","ctest","vitest","jest"].includes(executable)) return true;
      if (["npm","pnpm","yarn","bun","cargo","go","dotnet"].includes(executable))
        return args[0] === "test" || (args[0] === "run" && args[1] === "test");
      return false;
    });
    const observed = tests.map(test => test.timedOut ? "timed out" : test.cancelled ? "cancelled" :
      Number.isInteger(test.exitCode) ? "exit "+test.exitCode : "exit unconfirmed");
    if (tests.length) group.append(element("h4","","Delivery evidence"),element("p","delivery-tests","Test command results in order: "+observed.join(", ")));
    const refresh = element("button","work-checks");
    const action = element("span","","Check PR status");
    refresh.append(sidebarGlyph("icon-branch"),action);
    refresh.type = "button";
    const remote = element("div","delivery-remote");
    remote.setAttribute("role","status");
    refresh.onclick = async () => {
      await refreshDesktopBranchChecks(refresh,remote);
      action.textContent = "Refresh PR status";
    };
    const footer=element("footer","work-repository");
    if (links.childElementCount) footer.append(links);
    else links.remove();
    footer.append(refresh,remote);
    group.append(footer);
    return group;
  }

  let nextFailureId=0;
  function workSummary(article, work) {
    const {files,commands}=work;
    const count=element("span","work-count");
    if (files.length) {
      count.append(sidebarGlyph("icon-file"),String(files.length),element("span","work-file-unit",files.length===1 ? " file" : " files"),element("span","work-detail"," changed"));
    }
    if (commands.length) count.append(element("span","work-command-count",
      (files.length ? " · " : "")+commands.length+(commands.length===1 ? " command" : " commands")));
    const panel=element("details","turn-work");
    const summary=element("summary");
    const label=element("span","work-heading");
    const title=element("strong","","Work");
    title.append(element("span","work-title-detail"," summary"));
    label.append(title,count);
    summary.append(label);
    panel.append(summary);
    const body=element("div","work-body");
    const outputs=[],failures=[],diagnostics=[];
    const links=element("div","work-links");
    // Files must stay searchable even before delivery evidence is requested.
    body.append(links);
    for (const file of files) {
      const path = element("button","work-file");
      path.append(fileGlyph(file.path),element("span","",file.path));
      path.type = "button";
      path.setAttribute("aria-controls","sideTurnReview");
      path.title = "View recorded change in Files";
      path.onclick = () => path.dispatchEvent(new CustomEvent("open-turn-file",{bubbles:true,detail:file}));
      links.append(path);
    }
    for (const [commandIndex,command] of commands.entries()) {
      // Commands are launched without a shell. Quote empty or ambiguous
      // arguments individually so their original boundaries remain visible.
      const argv=[command.command,...command.args].map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg));
      // Keep one searchable, copyable command. Only the collapsed presentation
      // can elide text, with the final argument protected from trailing clipping.
      const invocation=element("code");
      invocation.dataset.commandIndex=commandIndex;
      const original=argv.join(" ");
      invocation.append(element("span","",argv[0]));
      if (argv.length>1) {
        const middle=argv.slice(1,-1).join(" ");
        if (middle) invocation.dataset.middle="";
        const tail=element("span"), argument=element("bdi",null,argv.at(-1));
        argument.dir="ltr";
        tail.append(argument);
        invocation.append(element("span","",middle ? " "+middle+" " : " "),tail);
      }
      const failed=!command.cancelled && (command.timedOut || command.terminationSignal ||
        (Number.isInteger(command.exitCode) && command.exitCode!==0));
      const heading=element(failed ? "section" : "h4","work-command");
      if (failed) {
        heading.dataset.failed="";
        heading.dataset.executable=command.command.split(/[\\/]/).at(-1);
        heading.setAttribute("aria-label","Failed command");
        failures.push(heading);
      }
      const status=command.terminationSignal ? "Signal " + command.terminationSignal :
        Number.isInteger(command.exitCode) ? "Exit " + command.exitCode : "Exit code unavailable";
      const outcome=[command.cancelled && "Cancelled",command.timedOut && "Timed out",status].filter(Boolean).join(" · ");
      const exit=element("span","work-exit",outcome);
      exit.dataset.commandIndex=commandIndex;
      exit.dataset.stream="status";
      if (failed) heading.dataset.failureStatus=command.timedOut ? "Timed out" : status;
      heading.append(exit);
      if (command.jobId) {
        const open=element("button","work-path","Open output");
        open.type="button";
        open.dataset.openJob=command.jobId;
        open.setAttribute("aria-controls","jobMonitorPanel");
        heading.append(open);
      }
      // Promote the first failure without duplicating any searchable text.
      if (heading===failures[0]) body.prepend(heading);
      else body.append(heading);
      const streams=(failed ? ["stderr","stdout"] : ["stdout","stderr"]).filter(key=>command[key]);
      const raw=failed && streams.length ? element("div","work-raw") : null;
      const container=raw || (failed ? heading : body);
      // Keep each stream intact for copying and search. Lead with the stream
      // containing the diagnostic, falling back to stderr for unclassified output.
      const target=failed ? jobFailureTarget(streams.map(key=>command[key])) : null;
      if (failed) diagnostics.push(workFailureExcerpt(target,outcome));
      if (target?.diagnostic && target.partIndex===1) streams.reverse();
      for (const stream of streams) {
        const output=element("pre","work-output",command[stream]);
        output.dataset.stream=stream;
        output.dataset.commandIndex=commandIndex;
        output.dataset.source=command.command+" · "+(command.combinedOutput ? "output" : stream);
        container.append(element("div","work-stream",command.combinedOutput ? "Combined output" : stream),output);
        outputs.push([output,command[stream]]);
      }
      const toggle=element("button","work-invocation");
      toggle.type="button";
      toggle.setAttribute("aria-expanded","false");
      toggle.title="Expand or collapse command";
      toggle.append(invocation);
      toggle.onclick=()=>toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded")!=="true"));
      const [copy,feedback]=copyControl("","Copy command",()=>original);
      copy.append(sidebarGlyph("icon-copy"));
      // Keep copy and disclosure together when status or output wraps.
      const controls=element("span","work-command-controls");
      controls.append(toggle,copy);
      if (failed) heading.append(controls,feedback);
      else heading.prepend(controls,feedback);
      if (raw) {
        raw.hidden=true;
        const show=element("button","work-raw-toggle");
        show.type="button";
        show.title="Raw output";
        show.setAttribute("aria-label",show.title);
        show.append(sidebarGlyph("icon-terminal"),"Output");
        show.setAttribute("aria-expanded","false");
        show.onclick=()=>{
          raw.hidden=!raw.hidden;
          show.setAttribute("aria-expanded",String(!raw.hidden));
          // Resolve the original offset after any file links split the text into spans.
          if (raw.hidden || !target?.diagnostic || !target.offset) return;
          const output=raw.querySelector(".work-output");
          const walker=document.createTreeWalker(output,NodeFilter.SHOW_TEXT);
          let offset=target.offset;
          for (let node=walker.nextNode();node;node=walker.nextNode()) {
            if (node.length<=offset) {offset-=node.length;continue;}
            const line=new Range();
            line.setStart(node,offset);
            line.setEnd(node,offset+1);
            output.scrollTop+=line.getBoundingClientRect().top-output.getBoundingClientRect().top;
            break;
          }
        };
        heading.append(show,raw);
      }
      if (command.truncated) container.append(element("div","work-stream","Output truncated"));
    }
    if (failures.length) {
      let target=failures[0];
      target.id="work-failure-"+ ++nextFailureId;
      target.tabIndex=-1;
      const jump=element("button","work-failures",failures.length>1 ? failures.length+" failed" : "");
      jump.setAttribute("aria-label",failures.length===1 ? "1 failed command" : failures.length+" failed commands");
      if (failures.length===1) jump.classList.add("single-failure");
      jump.type="button";
      jump.title="Jump to the first failed command and its recorded output";
      jump.setAttribute("aria-controls",target.id);
      function alignFailure() {
        if (!panel.open) return;
        const viewport=chat.getBoundingClientRect();
        const start=target.getBoundingClientRect().top;
        const command=target.querySelector(".work-invocation").getBoundingClientRect().bottom;
        const files=links.getBoundingClientRect().bottom;
        // Include the repository footer when it fits. On short screens,
        // keep the related files and command ahead of the footer.
        const footer=body.querySelector(".work-repository")?.getBoundingClientRect().bottom;
        const end=[footer,files].find(edge=>edge>command && edge-start+6<=viewport.height) ?? command;
        chat.scrollTop+=Math.min(start-viewport.top,Math.max(0,end+6-viewport.bottom));
      }
      function revealFailure() {
        const height=chat.clientHeight;
        alignFailure();
        // Scrolling can reveal Jump to latest, reducing the reading area.
        // Account for that resize before leaving the command at the fold.
        const top=chat.scrollTop;
        requestAnimationFrame(()=>{
          if (chat.clientHeight<height && chat.scrollTop===top) alignFailure();
        });
      }
      // Only a deliberate opening should move the reader. Search, restored
      // panels and incoming output manage their own reading positions.
      summary.onclick=()=>{
        if (!panel.open) panel.addEventListener("toggle",revealFailure,{once:true});
      };
      jump.onclick=event=>{
        event.preventDefault();
        event.stopPropagation();
        panel.open=true;
        panel.dispatchEvent(new Event("reveal-work"));
        target.querySelector('.work-raw-toggle[aria-expanded="false"]')?.click();
        target.focus({preventScroll:true});
        revealFailure();
      };
      if (failures.length===commands.length) count.classList.add("work-all-failed");
      const diagnostic=element("span","work-diagnostic",diagnostics[0]);
      if (files.length) {
        // Measure the full label only on a width change. Compacting the
        // count must not turn into a resize loop as the diagnostic grows.
        const fit=()=>{
          count.classList.remove("compact-count");
          if (!panel.open && diagnostic.scrollWidth>diagnostic.clientWidth)
            count.classList.add("compact-count");
        };
        new ResizeObserver(fit).observe(summary);
        panel.addEventListener("toggle",fit);
      }
      const status=element("span","work-summary-status");
      const executable=element("span","work-executable");
      label.append(jump,executable,diagnostic);
      function showStatus() {
        executable.textContent=target.dataset.executable;
        executable.title=target.querySelector("code").textContent;
        const outcome=target.dataset.failureStatus;
        // A missing diagnostic already falls back to the exit label.
        // Keep only one copy in the heading as the selected failure changes.
        if (diagnostic.textContent===outcome || diagnostic.textContent.startsWith(outcome+" ")) {
          status.remove();
          return;
        }
        status.textContent=outcome;
        diagnostic.before(status);
      }
      showStatus();
      if (failures.length>1) {
        const choose=element("select","work-failure-picker");
        choose.setAttribute("aria-label","Jump to failed command");
        for (const [i,section] of failures.entries()) {
          section.tabIndex=-1;
          if (!section.id) section.id="work-failure-"+ ++nextFailureId;
          const name=section.querySelector("code").textContent;
          choose.add(new Option((i+1)+" · "+name+" · "+section.querySelector(".work-exit").textContent,String(i)));
        }
        choose.onclick=event=>event.stopPropagation();
        choose.syncSelection=(section,source)=>{
          if (section) {
            const index=failures.indexOf(section);
            if (index<0) return;
            choose.selectedIndex=index;
          }
          target=failures[choose.selectedIndex];
          jump.setAttribute("aria-controls",target.id);
          diagnostic.textContent=source || diagnostics[choose.selectedIndex];
          showStatus();
          jump.title="Jump to failed command "+(choose.selectedIndex+1)+" of "+failures.length+" and its recorded output";
        };
        choose.onchange=()=>{choose.syncSelection();jump.click();};
        label.append(choose);
      }
    } else if (commands.some(command=>command.cancelled)) {
      label.append(element("span","work-summary-status","Cancelled"));
    }
    panel.append(body);
    function populateOutputs() {
      if (!panel.open) return;
      panel.removeEventListener("toggle",populateOutputs);
      panel.removeEventListener("reveal-work",populateOutputs);
      const delivery=deliverySection(commands,links);
      if (failures.length) failures[0].after(delivery);
      else body.prepend(delivery);
      for (const [output,text] of outputs) {
        void renderOutputLinks(output,text).then(()=>output.dispatchEvent(new Event("output-links-rendered")));
      }
    }
    panel.addEventListener("toggle",populateOutputs);
    // Find measures the match immediately, before the queued toggle event.
    panel.addEventListener("reveal-work",populateOutputs);
    article.append(panel);
  }

  const restartLauncher = document.getElementById("restart");
  function restartUnavailable() { return restartLauncher.hidden || restartLauncher.disabled; }
  function setUserIndex(article,index) {
    article.dataset.messageIndex = String(index);
    const author = article.querySelector(".turn-author");
    if (article.dataset.restartable === "false" || author.querySelector(".prompt-more")) return;
    const more = element("button","prompt-more","…");
    more.type = "button";
    more.title = "More prompt actions";
    more.setAttribute("aria-label",more.title);
    const menu = element("div","workbench-menu prompt-menu");
    menu.popover = "auto";
    menu.setAttribute("role","group");
    menu.setAttribute("aria-label","Prompt actions");
    more.popoverTargetElement = menu;
    const restart = element("button","restart-from-here","Restart from here");
    restart.type = "button";
    restart.autofocus = true;
    restart.setAttribute("aria-haspopup","dialog");
    restart.setAttribute("aria-controls","restartDialog");
    more.disabled = restart.disabled = restartUnavailable();
    restart.onclick = () => {
      menu.hidePopover();
      more.focus({preventScroll:true});
      openRestart(Number(article.dataset.messageIndex));
    };
    menu.append(restart);
    author.append(more,menu);
  }
  function syncRestart() {
    for (const button of chat.querySelectorAll(".prompt-more,.restart-from-here")) button.disabled = restartUnavailable();
  }

  function renderPrompt(article,text,attachments) {
    const body = article.querySelector(".turn-body");
    const show = content => {
      showConversationPrompt(body,content,fileReference,article);
    };
    const promptLength = attachments?.promptLength, lengths = attachments?.sectionLengths;
    if (!Array.isArray(lengths) || !lengths.length || lengths.length > 8 ||
        !Number.isSafeInteger(promptLength) || promptLength < 0 ||
        !Number.isSafeInteger(attachments.imageNoteLength) || attachments.imageNoteLength < 0) {
      show(text);
      return text;
    }
    let end = promptLength;
    const panels = [];
    for (const length of lengths) {
      const start = end ? end + 2 : 0;
      end = start + length;
      if (!Number.isSafeInteger(length) || length < 1 || end > text.length - attachments.imageNoteLength ||
          (start && text.slice(start-2,start) !== "\n\n")) {
        show(text);
        return text;
      }
      const section = text.slice(start,end);
      const lineBreak = section.indexOf("\n");
      const panel = element("details","sent-attachment");
      const localHeading = attachments.headings?.[panels.length];
      const heading = typeof localHeading==="string" ? localHeading : (lineBreak < 0 ? section : section.slice(0,lineBreak));
      const contents = lineBreak < 0 ? "Image bytes were supplied for this turn only." : section.slice(lineBreak+1);
      panel.append(element("summary","",heading),element("pre","",contents));
      panels.push(panel);
    }
    // Keep any delivered conversation notes after the user's original prompt.
    show(text.slice(0,promptLength) + text.slice(end,text.length-attachments.imageNoteLength));
    article.append(...panels);
    return text.slice(0,promptLength);
  }

  function showUserTurn(article,text,attachments,promptLength) {
    const displayed = renderPrompt(article,text,attachments);
    article.classList.toggle("short-prompt",!!displayed && displayed.length<=64 &&
      !/[\n\r]/.test(displayed) && !article.querySelector(".sent-attachment"));
    const prompt = Number.isSafeInteger(promptLength) && promptLength >= 0 ? displayed.slice(0,promptLength) : displayed;
    const author = article.querySelector(".turn-author");
    author.querySelector(".prompt-actions")?.remove();
    if (!prompt) return;
    const actions = element("span","prompt-actions");
    const [copy,feedback] = copyControl("Copy","Copy prompt",() => prompt);
    copy.prepend(sidebarGlyph("icon-copy"));
    actions.append(feedback,copy);
    const more = author.querySelector(".prompt-more");
    if (more) more.before(actions);
    else author.append(actions);
  }

  function compactReply(body, source) {
    const blocks = Array.from(body.children);
    // Keep an answer whose primary content is a table or code sample inline.
    const first = blocks.find(block => !block.matches("h1,h2,h3,h4,h5,h6"));
    if (!first?.matches("p")) return;
    const renderMarkdown = (reader, text) => markdownReply(reader, {
      fileReference, imageReference:(label,target)=>fileReference(label || target,target,false), headingOffset:2,
    }).append(text,true);

    function linkDetail(nodes, name, render, meta = "", icon = "icon-file-code") {
      const title = icon === "icon-grid" ? name + " · " + meta : name;
      const link = element("button","reply-detail-link");
      link.type = "button";
      link.append(sidebarGlyph(icon),element("span","detail-label",name));
      if (meta) link.append(element("small","detail-meta",meta));
      link.append(element("span","disclosure-arrow"));
      nodes[0].before(link);
      function fold(collapsed) {
        for (const node of nodes) node.toggleAttribute("data-folded-detail",collapsed);
        if (nodes.length === 2 && meta) nodes[0].hidden = !collapsed;
        link.setAttribute("aria-label",collapsed ? title : "Collapse " + name);
        link.setAttribute("aria-expanded",String(!collapsed));
        link.title = collapsed ? "Open " + title + " in details" : "Collapse " + name;
        if (collapsed) link.setAttribute("aria-controls","replyDetailPane");
        else link.removeAttribute("aria-controls");
      }
      link.onclick = () => {
        if (!nodes[0].hasAttribute("data-folded-detail")) fold(true);
        else link.dispatchEvent(new CustomEvent("open-reply-detail",{bubbles:true,detail:{title,render}}));
      };
      for (const node of [link,...nodes]) node.addEventListener("reveal-reply-detail",()=>fold(false));
      fold(true);
    }

    for (const block of blocks) {
      const heading = block.previousElementSibling;
      const named = heading?.matches("h1,h2,h3,h4,h5,h6") && !heading.querySelector("a,button,[data-reply-path]");
      const nodes = named ? [heading,block] : [block];
      if (tableSources.has(block)) {
        const rows = block.querySelector("tbody").rows.length;
        if (rows < 6) continue;
        linkDetail(nodes,named ? heading.textContent : "View table",
          reader=>renderMarkdown(reader,tableSources.get(block)()),rows+" rows","icon-grid");
      } else if (block.matches(".code-block")) {
        const code = block.querySelector("pre:not(.code-excerpt) code");
        const format = code?.dataset.language;
        if (!/^(?:jsonl?|ndjson|csv|tsv|ya?ml|xml|text|log)$/i.test(format)) continue;
        const data = code.textContent;
        if (data.length < 480 && data.trimEnd().split("\n",6).length < 6) continue;
        linkDetail(nodes,named ? heading.textContent : "View " + format.toUpperCase() + " data",
          reader=>{
            const {node} = codeBlock(reader,format,"Copy " + format.toUpperCase());
            desktopSyntax.paint(node,data,format);
          },format.toUpperCase(),"icon-braces");
      }
    }
    // Keep an author's opening and closing remarks verbatim, including a heading
    // introducing the conclusion. Avoid hiding a short passage between two long ones.
    if (source.length < 2400 || !blocks.every(block=>block.matches("p,ul,ol,blockquote,hr,h1,h2,h3,h4,h5,h6"))) return;
    let end = blocks.length;
    if (blocks.at(-1).matches("p")) {
      end--;
      if (blocks[end-1]?.matches("h1,h2,h3,h4,h5,h6")) end--;
    }
    const middle = blocks.slice(blocks.indexOf(first)+1,end);
    if (middle.reduce((size,block)=>size+block.textContent.length,0) >= 1200)
      linkDetail(middle,"Read full reply",reader=>renderMarkdown(reader,source));
  }

  function formatTables(body) {
    for (const grid of body.querySelectorAll(".reply-table table")) {
      const headers=Array.from(grid.tHead.rows[0].cells,cell=>cell.textContent.trim().toLowerCase());
      const dates=grid.querySelectorAll("tbody .table-date");
      if (dates.length>1 && Array.from(dates).every(date=>date.textContent===dates[0].textContent)) {
        // Keep the full cell text in the DOM for copying and row details.
        const date=dates[0].textContent.trim();
        grid.dataset.sharedDate=date;
        grid.tHead.rows[0].cells[0].dataset.sharedDate=date;
      }
      const expected=headers.indexOf("expected"), actual=headers.indexOf("actual");
      if (expected<0 || actual<0) continue;
      for (const row of grid.tBodies[0].rows) {
        const before=row.cells[expected].textContent, cell=row.cells[actual], after=cell.textContent;
        if (before===after || cell.childElementCount || !/^[+-]?\d+(\.\d+)?$/.test(after) ||
            !/^[+-]?\d+(\.\d+)?$/.test(before)) continue;
        const decimal=value=>value.includes(".") ? value.indexOf(".") : value.length;
        const offset=decimal(before)-decimal(after);
        const parts=[];
        let start=0;
        for (let i=0;i<after.length;i++) if (/\d/.test(after[i]) && before[i+offset]!==after[i]) {
          parts.push(after.slice(start,i),element("span","changed-digit",after[i]));
          start=i+1;
        }
        if (start) cell.replaceChildren(...parts,after.slice(start));
      }
    }
  }
  function formatProse(body) {
    for (const paragraph of body.querySelectorAll(":scope > p")) {
      if (paragraph.textContent.length<=180 && !paragraph.querySelector("br,code") && !paragraph.textContent.includes("\n"))
        paragraph.classList.add("balanced-reply");
      // Wrap only ordinary text. No substitutions in copied text or code.
      for (const node of [...paragraph.childNodes]) {
        if (node.nodeType!==Node.TEXT_NODE) continue;
        const text=node.data;
        const units=/\b\d{1,8}(?:[.,]\d+)? +(?:°[CF]|[kmcnµ]?m|[km]?g|[kMGT]?i?B|[µmn]?s|[kMG]?Hz|[km]?W|k?Pa)\b/gu;
        const parts=[];
        let last=0;
        for (const match of text.matchAll(units)) {
          parts.push(text.slice(last,match.index),element("span","reply-unit",match[0]));
          last=match.index+match[0].length;
        }
        if (last) node.replaceWith(...parts,text.slice(last));
      }
    }
  }
  function row(label, text, prepend, index, work, attachments, restartable=true, promptLength) {
    const user = label === "You";
    const article = element("article", "chat-turn");
    article.dataset.role = user ? "user" : "assistant";
    if (Number.isSafeInteger(index)) article.dataset.messageIndex = String(index);
    const body = element("div", "turn-body");
    const author = element("b", "turn-author", label);
    if (!user && brandmark) author.replaceChildren(brandmark.cloneNode(true),element("span","turn-speaker",label));
    article.append(author, body);
    let writer;
    if (user) {
      if (!restartable) article.dataset.restartable = "false";
      showUserTurn(article,text,attachments,promptLength);
      if (restartable && Number.isSafeInteger(index)) setUserIndex(article,index);
    } else {
      body.classList.add("reply-markdown");
      const markdown = markdownReply(body, {
        fileReference, imageReference:(label,target)=>fileReference(label || target,target,false),
        codeBlock, tableControls, decorateCell:decorateDesktopCell, headingOffset:2,
      });
      // The rendered DOM drops Markdown delimiters and contains UI labels.
      // Preserve the original stream, including its line endings, for copying.
      let source = "";
      writer = {
        append(chunk) {
          source += chunk;
          markdown.append(chunk);
        },
        finish(summary, replyIndex) {
          markdown.append("", true);
          formatProse(body);
          formatTables(body);
          for (const code of body.querySelectorAll(".code-block code[data-language]"))
            desktopSyntax.paint(code, code.textContent, code.dataset.language);
          if (Number.isSafeInteger(replyIndex)) article.dataset.messageIndex = String(replyIndex);
          const hasWork = summary?.files.length || summary?.commands.length;
          if (hasWork) workSummary(article, summary);
          if (source) {
            if (replyDetail() === "compact") compactReply(body,source);
            // Only fold a brief paragraph into the header. Keep the footer within
            // reach at the end of longer answers, code, tables and recorded work.
            const compact = !hasWork && body.firstElementChild?.matches("p:only-child") && body.textContent.length <= 160;
            const actions = element(compact ? "span" : "footer", "reply-actions");
            const [copy, feedback] = copyControl(compact ? "" : "Copy reply", "Copy reply as Markdown", () => source);
            copy.prepend(sidebarGlyph("icon-copy"));
            actions.append(copy, feedback);
            if (compact) {
              article.classList.add("short-reply");
              const heading = element("div", "reply-heading");
              author.before(heading);
              heading.append(author,actions);
            } else article.append(actions);
          }
        }
      };
      if (text) {
        writer.append(text);
        writer.finish(work,index);
      }
    }
    if (prepend) chat.prepend(article);
    else chat.append(article);
    return writer;
  }
  // Snap only restored positions and viewport changes, never scroll events.
  // A sticky heading overlays the first row even if its grid is fully visible.
  function alignTableRow() {
    if (!chat.clientHeight || !window.getSelection()?.isCollapsed || chat.querySelector(".expanded-table[open]")) return;
    const top=chat.getBoundingClientRect().top;
    for (const grid of chat.querySelectorAll(".turn-body > .reply-table table")) {
      const box=grid.getBoundingClientRect(), edge=top+grid.tHead.offsetHeight;
      if (box.top>=top || box.bottom<=edge) continue;
      const rows=grid.tBodies[0].rows;
      let start=0, end=rows.length;
      while (start<end) {
        const mid=Math.floor((start+end)/2);
        if (rows[mid].getBoundingClientRect().bottom<edge+1) start=mid+1;
        else end=mid;
      }
      const bounds=rows[start]?.getBoundingClientRect();
      if (bounds && bounds.top<edge-1 && bounds.height<=chat.clientHeight-grid.tHead.offsetHeight)
        chat.scrollTop+=bounds.top-edge;
      break;
    }
  }
  return {row,setUserIndex,syncRestart,showUserTurn,showReplyEnd,setWorkspace,fileReference,alignTableRow};
}
