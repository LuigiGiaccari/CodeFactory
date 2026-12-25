function createFileTextSearch(by, search, openMatch, currentFile, excerpts, attached) {
  const dialog = by("fileTextDialog"), input = by("fileTextInput");
  const results = by("fileTextResults"), status = by("fileTextStatus");
  const folder = by("fileTextFolder"), pattern = by("fileTextPattern");
  const filters = by("fileTextFilters"), scope = by("fileTextScope"), chips = by("fileTextChips");
  const repository = by("fileTextRepository");
  const clearPaths = by("fileTextClearPaths");
  const matchCase = by("fileTextMatchCase"), wholeWord = by("fileTextWholeWord");
  let generation = 0, timer, pending, acceptFirst = false;
  const skipped = by("fileTextSkipped"), files = by("fileTextFile"), back = by("fileTextWorkspace");
  const navigation = by("matchNavigation");
  const more = by("fileTextMore"), groups = new Map(), skippedFiles = new Map(), unavailable = new Set();
  let continuation, lineCount = 0, skippedCount = 0;
  let matches = [], selected = -1, scrollTop = 0;
  let selectedPath, selectedRepository;
  const batch=by("fileTextBatch"), context=by("fileTextContext"), add=by("fileTextAdd");
  const preview=by("fileTextPreview"), contents=by("fileTextExcerpts"), body=dialog.querySelector(".file-text-body");
  const notice=by("fileTextBatchNotice"), retry=by("fileTextRetry"), clear=by("fileTextClearSelection");
  let ranges=[], selectionVersion=0, reading=false;

  function showExcerpts(show) {
    body.hidden=show;
    contents.hidden=!show;
    preview.setAttribute("aria-expanded",String(show));
    preview.textContent=show ? "Back to results" : "Preview";
    preview.title=show ? "Return to the matching lines" : "Read the full excerpts before attaching them";
    if (!show) contents.replaceChildren();
  }
  function updateBatch() {
    ++selectionVersion;
    showExcerpts(false);
    retry.hidden=true;
    notice.textContent="";
    ranges=[];
    let count=0;
    const padding=Number(context.value);
    // Visit lines in result order even when the user checks them out of order.
    for (const {lines} of groups.values()) {
      let previous;
      for (const {check,match} of lines.values()) {
        if (!check.checked) continue;
        count++;
        const {path,repository,line,revision}=match;
        const startLine=Math.max(1,line-padding), endLine=line+padding;
        if (previous && previous.revision===revision && startLine<=previous.endLine+1)
          previous.endLine=endLine;
        else {
          previous={path,repository,revision,startLine,endLine};
          ranges.push(previous);
        }
      }
    }
    batch.hidden=!count;
    by("fileTextSelection").textContent=count+" selected · "+ranges.length+(ranges.length===1 ? " excerpt" : " excerpts");
    const available=8-by("attachment").childElementCount;
    const tooMany=ranges.length>available;
    if (tooMany) notice.textContent="A message holds up to eight attachments. "+available+" remaining.";
    else if (ranges.some(range=>range.endLine-range.startLine>=256))
      notice.textContent="Each excerpt can contain up to 256 lines. Reduce the selection or context.";
    preview.disabled=reading || ranges.length>8;
    add.disabled=reading || !count || !!notice.textContent;
  }
  function clearSelection() {
    for (const check of results.querySelectorAll("input:checked")) check.checked=false;
    updateBatch();
  }
  clear.onclick=()=>{clearSelection();input.focus();};
  context.onchange=updateBatch;
  retry.onclick=()=>{refresh();input.focus();};
  async function collect(attach) {
    if (reading || !ranges.length || (attach ? add : preview).disabled) return;
    if (!attach && !contents.hidden) {showExcerpts(false);return;}
    const version=selectionVersion;
    reading=preview.disabled=add.disabled=true;
    retry.hidden=true;
    notice.textContent="Checking selected files…";
    try {
      const selections=await excerpts(ranges,attach);
      if (version!==selectionVersion || !dialog.open) return;
      if (attach) {
        const count=ranges.length;
        clearSelection();
        dialog.close();
        attached(count);
      } else {
        showExcerpts(true);
        for (const item of selections) {
          const label=document.createElement("strong"), code=document.createElement("pre");
          label.textContent=item.name+" · "+(item.startLine===item.endLine ? "line "+item.startLine : "lines "+item.startLine+"–"+item.endLine);
          code.textContent=item.text;
          contents.append(label,code);
        }
        notice.textContent="";
        contents.focus();
      }
    } catch (error) {
      if (version!==selectionVersion || !dialog.open) return;
      showExcerpts(false);
      notice.textContent=error.message.replace(/^Error invoking remote method 'codefactory:files': (?:Error: )?/,"");
      retry.hidden=false;
    } finally {
      reading=false;
      if (version!==selectionVersion) updateBatch();
      else {
        preview.disabled=false;
        add.disabled=ranges.length>8-by("attachment").childElementCount || ranges.some(range=>range.endLine-range.startLine>=256);
      }
    }
  }
  preview.onclick=()=>collect(false);
  add.onclick=()=>collect(true);
  // Only keep the current workspace result set while looking inside a file.
  // Replay the loaded pages on Back, without running a different disk search.
  let pages = [], workspaceResults;
  function parkWorkspace() {
    if (selectedPath || !pages.length) return;
    workspaceResults = {pages,selected,query:input.value,matchCase:matchCase.checked,wholeWord:wholeWord.checked,
      filters:!scope.hidden,scroll:dialog.open ? results.scrollTop : scrollTop,skippedFile:files.value,
      checked:[...results.querySelectorAll('input[type="checkbox"]')].map(check=>check.checked),
      collapsed:[...groups].filter(([,item])=>!item.group.open).map(([key])=>key)};
  }
  function restoreWorkspace() {
    const saved=workspaceResults;
    workspaceResults=selectedPath=selectedRepository=undefined;
    invalidate();
    input.value=saved.query;
    matchCase.checked=saved.matchCase;
    wholeWord.checked=saved.wholeWord;
    setFiltersOpen(saved.filters);
    for (const found of saved.pages) render(found,saved.query);
    results.querySelectorAll('input[type="checkbox"]').forEach((check,i)=>{check.checked=saved.checked[i];});
    updateBatch();
    for (const key of saved.collapsed) groups.get(key).group.open=false;
    if (saved.skippedFile) files.value=saved.skippedFile;
    selected=saved.selected;
    scrollTop=saved.scroll;
    if (matches[selected]) {
      markCurrent();
      navigation.hidden=false;
      updatePosition();
      if (dialog.open) focusResult();
    } else if (dialog.open) {
      results.scrollTop=scrollTop;
      input.focus();
    }
  }

  function setFiltersOpen(open) {
    scope.hidden = !open;
    filters.setAttribute("aria-expanded",String(open));
  }
  filters.onclick = () => setFiltersOpen(scope.hidden);
  clearPaths.onclick = () => {
    folder.value = pattern.value = "";
    updateChips();
    refresh();
    input.focus();
  };

  function updateChips() {
    chips.replaceChildren();
    for (const [field,label] of [[folder,"Folder"],[pattern,"Filename pattern"]]) {
      const value = field.value.trim();
      if (!value) continue;
      const chip = document.createElement("button"), caption = document.createElement("span");
      chip.type = "button";
      chip.title = "Remove " + label.toLowerCase() + " filter: " + value;
      chip.setAttribute("aria-label",chip.title);
      caption.textContent = label + ": " + value;
      chip.append(caption);
      chip.onclick = () => {
        field.value = "";
        updateChips();
        refresh();
        input.focus();
      };
      chips.append(chip);
    }
  }

  function invalidate() {
    generation++;
    clearTimeout(timer);
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
    results.replaceChildren();
    groups.clear();
    updateBatch();
    skippedFiles.clear();
    unavailable.clear();
    lineCount = skippedCount = 0;
    continuation = undefined;
    more.hidden = true;
    more.disabled = false;
    matches = [];
    pages = [];
    selected = -1;
    navigation.hidden = true;
    status.textContent = "";
    clearPaths.hidden = true;
    delete dialog.dataset.empty;
    skipped.hidden = true;
    back.hidden = !selectedPath;
    filters.hidden = by("fileTextWorkspaceScope").hidden = Boolean(selectedPath);
    by("fileTextHeading").textContent = selectedPath ? "Find in " +
      (selectedRepository ? [...repository.options].find(option=>option.value===selectedRepository)?.text + " · " : "") + selectedPath : "Find in files";
    acceptFirst = false;
  }
  function render(found, query) {
    if (!selectedPath) pages.push(found);
    for (const match of found.matches) {
      const key = JSON.stringify([match.repository,match.path]);
      if (!groups.has(key)) {
        const group = document.createElement("details"), heading = document.createElement("summary");
        const name = document.createElement("strong"), directory = document.createElement("span");
        const badge = document.createElement("small");
        const parts = match.path.split("/");
        name.textContent = parts.pop();
        directory.textContent = [match.repositoryLabel,parts.join("/")].filter(Boolean).join(" · ");
        const fullPath = [match.repositoryLabel,match.path].filter(Boolean).join(" · ");
        heading.title = fullPath;
        group.open = true;
        group.className = "file-text-group";
        heading.append(name,directory,badge);
        group.append(heading);
        results.append(group);
        groups.set(key,{group,fullPath,badge,occurrences:0,lines:new Map()});
      }
      const file = groups.get(key);
      const {group,fullPath,lines} = file;
      file.occurrences++;
      if (!lines.has(match.line)) {
        const row = document.createElement("button"), number = document.createElement("small");
        const snippet = document.createElement("code");
        row.type = "button";
        row.dataset.path = match.path;
        row.dataset.line = match.line;
        number.textContent = match.line;
        const first = matches.length;
        row.append(number,snippet);
        row.onclick = event => {
          const occurrence = event.target.closest("mark")?.dataset.occurrence;
          choose(occurrence !== undefined ? Number(occurrence) : matches[selected]?.row === row ? selected : first);
        };
        const wrap=document.createElement("div"),check=document.createElement("input");
        wrap.className="file-text-match";
        check.type="checkbox";
        check.setAttribute("aria-label","Select "+fullPath+", line "+match.line);
        check.title="Select this line for the draft. Use Space to toggle and Ctrl+Enter to add selected excerpts.";
        check.onchange=updateBatch;
        wrap.append(check,row);
        group.append(wrap);
        lines.set(match.line,{row,snippet,check,match});
        lineCount++;
      }
      const line = lines.get(match.line), {row,snippet} = line;
      const start = match.column-1, left = start-match.snippetOffset;
      let cursor = line.end ?? left;
      if (line.trailing) {
        const end = Math.max(cursor,Math.min(left,line.left+line.text.length));
        line.trailing.data = line.text.slice(cursor-line.left,end-line.left);
        if (end < left) snippet.append("…");
        cursor = Math.max(cursor,left);
      } else if (left) snippet.append("…");
      const mark = document.createElement("mark");
      const sourceText = match.text.slice(match.snippetOffset,match.snippetOffset+query.length);
      mark.textContent = sourceText;
      mark.dataset.occurrence = matches.length;
      mark.title = "Column " + match.column;
      const trailing = document.createTextNode(match.text.slice(match.snippetOffset+query.length));
      snippet.append(match.text.slice(cursor-left,match.snippetOffset),mark,trailing);
      matches.push({row,mark,match,query:sourceText});
      Object.assign(line,{left,text:match.text,end:start+query.length,trailing});
      row.setAttribute("aria-label",fullPath + ", line " + match.line + ", " + snippet.textContent);
    }
    for (const {badge,occurrences,lines} of groups.values())
      badge.textContent = occurrences + (occurrences === 1 ? " hit" : " hits") +
        " · " + lines.size + (lines.size === 1 ? " line" : " lines");
    const count = matches.length, fileCount = groups.size;
    continuation = found.continuation;
    more.hidden = !continuation;
    more.textContent = "Load more matches";
    status.textContent = count ? lineCount + " matching line" + (lineCount === 1 ? "" : "s") +
      " in " + fileCount + " file" + (fileCount === 1 ? "." : "s.") : "No matching lines.";
    if (continuation) status.textContent += " Showing the first " + count + " occurrences.";
    else if (count > lineCount) status.textContent += " " + count + " occurrences.";
    if (found.limitReason === "entry") status.textContent += " Workspace scan stopped at the 20,000-entry limit.";
    else if (found.limitReason === "bytes") status.textContent += " Workspace scan stopped at the 32 MiB read limit.";
    else if (found.truncated && !continuation && !found.byteLimited) status.textContent += " Search limit reached.";
    if (selectedPath) {
      status.textContent += " Searched " + selectedPath + (found.throughLine ? " through line " + found.throughLine : " through 0 complete lines") + ".";
      if (found.byteLimited) status.textContent += " Search is limited to the first 8 MiB.";
    } else if (found.skippedCount || skippedCount || found.truncated) {
      skippedCount += found.skippedCount || 0;
      if (skippedCount)
        status.textContent += " Skipped " + skippedCount + (skippedCount === 1 ? " file" : " files") + " over 512 KiB.";
      for (const item of found.skippedFiles || (found.skippedPaths || []).map(path=>({path})))
        skippedFiles.set(JSON.stringify([item.repository,item.path]),item);
      const paths = [...skippedFiles.values()];
      const current = !folder.value.trim() && !pattern.value.trim() && currentFile();
      const inScope = current?.largeFile && (repository.value==="*" || (current.repository || "")===repository.value);
      if (inScope && !paths.some(item => item.path===current.path && (item.repository || "")===(current.repository || ""))) paths.push(current);
      files.replaceChildren(...paths.map(item => {
        const option = new Option(item.repositoryLabel ? item.repositoryLabel + " · " + item.path : item.path,
          item.repository ? JSON.stringify([item.repository,item.path]) : item.path);
        Object.assign(option.dataset,{path:item.path,repository:item.repository || ""});
        option.selected = !!inScope && item.path===current.path && option.dataset.repository===(current.repository || "");
        return option;
      }));
      skipped.hidden = !paths.length;
      if (!folder.value.trim() && !pattern.value.trim() && skippedCount > skippedFiles.size)
        status.textContent += " Open another large file in Files to select it here.";
    }
    for (const label of found.unavailable || []) unavailable.add(label);
    if (unavailable.size) status.textContent += " Unavailable: "+[...unavailable].join(", ")+".";
    dialog.toggleAttribute("data-empty",count===0 && !continuation);
    clearPaths.hidden = count>0 || Boolean(continuation || selectedPath) || !(folder.value.trim() || pattern.value.trim());
    if (acceptFirst) { acceptFirst = false; results.querySelector("details[open] button")?.click(); }
  }
  function fetchPage(query,next) {
    const scope = selectedPath ? {} : {folder:folder.value.trim() || undefined,fileGlob:pattern.value.trim() || undefined};
    return search(query,selectedPath,{...scope,matchCase:matchCase.checked,wholeWord:wholeWord.checked,continuation:next},
      selectedPath ? selectedRepository : repository.value);
  }
  function refresh() {
    invalidate();
    const query = input.value, ticket = generation;
    if (!query.trim()) return;
    status.textContent = "Searching…";
    timer = setTimeout(async () => {
      pending = ticket;
      try {
        const found = await fetchPage(query);
        if (dialog.open && ticket === generation) render(found,query);
      } catch (error) {
        if (dialog.open && ticket === generation)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },160);
  }
  input.oninput = refresh;
  folder.oninput = pattern.oninput = () => { updateChips(); refresh(); };
  repository.onchange = refresh;
  matchCase.onchange = wholeWord.onchange = refresh;
  function markCurrent() {
    const item=matches[selected];
    item.row.setAttribute("aria-current","true");
    item.mark.setAttribute("aria-current","true");
  }
  function choose(index) {
    const item = matches[index];
    if (!item) return;
    matches[selected]?.row.removeAttribute("aria-current");
    matches[selected]?.mark.removeAttribute("aria-current");
    selected = index;
    markCurrent();
    if (dialog.open) {
      scrollTop = results.scrollTop;
      dialog.close();
    }
    openMatch(item.match,item.query);
    navigation.hidden = false;
    updatePosition();
  }
  function updatePosition() {
    by("matchPosition").textContent = (selected+1) + " of " + matches.length + (continuation ? "+" : "");
    by("previousMatch").disabled = by("nextMatch").disabled = matches.length < 2 && !continuation;
  }
  async function loadMore(advance) {
    if (pending !== undefined) return;
    if (!continuation) { refresh(); input.focus(); return; }
    const ticket = generation, query = input.value, before = matches.length, previous = selected;
    pending = ticket;
    more.disabled = true;
    try {
      const found = await fetchPage(query,continuation);
      if (ticket !== generation) return;
      render(found,query);
      if (selected >= 0) updatePosition();
      if (advance && !navigation.hidden && !dialog.open && previous === selected && matches[before]) choose(before);
      else if (dialog.open && matches[before]) resultFocus(matches[before].row).focus();
    } catch (error) {
      if (ticket !== generation) return;
      continuation = undefined;
      if (!dialog.open && !navigation.hidden) dialog.showModal();
      status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      more.textContent = "Search again";
      more.hidden = false;
    } finally {
      if (pending === ticket) { pending = undefined; more.disabled = false; }
    }
  }
  more.onclick = () => loadMore(false);
  function step(offset) {
    if (offset > 0 && selected === matches.length-1 && continuation) void loadMore(true);
    else if (matches.length > 1) choose((selected + matches.length + offset) % matches.length);
  }
  by("previousMatch").onclick = () => step(-1);
  by("nextMatch").onclick = () => step(1);
  function resultFocus(row) {
    return row.closest("details:not([open])")?.querySelector("summary") || row;
  }
  by("backToMatches").onclick = () => {
    if (!matches[selected]) return;
    dialog.showModal();
    focusResult();
  };
  function focusResult() {
    results.scrollTop = scrollTop;
    const row = resultFocus(matches[selected].row);
    row.focus({preventScroll:true});
    row.scrollIntoView({block:"nearest"});
  }
  document.addEventListener("keydown",event => {
    if (event.key !== "F3" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        navigation.hidden || !navigation.getClientRects().length || document.querySelector("dialog[open], :popover-open")) return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  });
  by("fileTextSearchFile").onclick = () => {
    const data = files.selectedOptions[0]?.dataset;
    if (data) { parkWorkspace(); selectedPath = data.path; selectedRepository = data.repository; setFiltersOpen(false); refresh(); input.focus(); }
  };
  back.onclick = () => {
    if (workspaceResults) return restoreWorkspace();
    selectedPath = selectedRepository = undefined;
    refresh();
    input.focus();
  };
  dialog.addEventListener("keydown",event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!contents.hidden) {showExcerpts(false);preview.focus();return;}
      dialog.close();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key==="Enter" && !batch.hidden) {
      event.preventDefault();
      event.stopPropagation();
      add.click();
      return;
    }
    if (!contents.hidden) return;
    const rows = Array.from(results.querySelectorAll("details[open] button"));
    const index = rows.indexOf(event.target);
    const inField = [input,folder,pattern].includes(event.target);
    if (!inField && index < 0) return;
    if (event.key===" " && index>=0) rows[index].previousElementSibling.click();
    else if (event.key === "Enter" && inField) {
      if (rows.length) rows[0].click();
      else if (!matches.length) acceptFirst = true;
    } else if (event.key === "ArrowDown" && rows.length) rows[Math.min(index+1,rows.length-1)].focus();
    else if (event.key === "ArrowUp" && index >= 0) (rows[index-1] || input).focus();
    else return;
    event.preventDefault();
  });
  function showDialog(file) {
    if (file) parkWorkspace();
    else if (workspaceResults) {
      dialog.showModal();
      restoreWorkspace();
      return;
    }
    selectedPath = file?.path;
    selectedRepository = file?.repository;
    if (file) {
      const preview = by("sideFilePreview");
      // The modal restores focus to its opener, including toolbar searches.
      preview.focus({preventScroll:true});
      const selection = preview.value.slice(preview.selectionStart,preview.selectionEnd).replace(/\r?\n$/,"");
      if (selection.trim() && selection.length <= input.maxLength && !/[\r\n]/.test(selection))
        input.value = selection;
    }
    setFiltersOpen(false);
    dialog.showModal();
    input.focus();
    input.select();
    refresh();
  }
  by("sideFindText").onclick = () => showDialog();
  by("sideSearchCurrentFile").onclick = () => showDialog(currentFile());
  function findInPreview(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing ||
        event.key.toLowerCase()!=="f" || !currentFile()) return;
    event.preventDefault();
    showDialog(currentFile());
  }
  by("sidePreviewPane").addEventListener("keydown",findInPreview);
  by("sidePreviewHeader").addEventListener("keydown",findInPreview);
  by("sideFileTabs").addEventListener("keydown",findInPreview);
  dialog.addEventListener("close",() => {
    if (dialog.open || selected >= 0) return;
    if (workspaceResults) restoreWorkspace();
    else invalidate();
  });
  function changeWorkspace(available) {
    if (dialog.open) dialog.close();
    workspaceResults = undefined;
    selectedPath = undefined;
    folder.value = pattern.value = "";
    updateChips();
    setFiltersOpen(false);
    invalidate();
    input.value = "";
    by("sideFindText").disabled = !available;
  }
  function relocate({from,to,directory}) {
    const moved=path=>path===from || (directory && path?.startsWith(from+"/"));
    const affected=match=>!match.repository && moved(match.path);
    if (workspaceResults?.pages.some(page=>page.matches.some(affected))) workspaceResults=undefined;
    if (!selectedRepository && moved(selectedPath)) selectedPath=to+selectedPath.slice(from.length);
    else if (!matches.some(item=>affected(item.match))) return;
    // A continuation belongs to the old file list. Never open a stale path.
    if (dialog.open) refresh();
    else invalidate();
  }
  return {changeWorkspace,relocate,leavePreview() { navigation.hidden = true; }};
}
