function createFileTextSearch(by, search, openMatch, currentFile) {
  const dialog = by("fileTextDialog"), input = by("fileTextInput");
  const results = by("fileTextResults"), status = by("fileTextStatus");
  const folder = by("fileTextFolder"), pattern = by("fileTextPattern");
  const repository = by("fileTextRepository");
  let generation = 0, timer, pending, acceptFirst = false;
  const skipped = by("fileTextSkipped"), files = by("fileTextFile"), back = by("fileTextWorkspace");
  const navigation = by("matchNavigation");
  let matches = [], selected = -1, scrollTop = 0;
  let selectedPath, selectedRepository;

  function invalidate() {
    generation++;
    clearTimeout(timer);
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
    results.replaceChildren();
    matches = [];
    selected = -1;
    navigation.hidden = true;
    status.textContent = "";
    skipped.hidden = true;
    back.hidden = !selectedPath;
    by("fileTextScope").hidden = Boolean(selectedPath);
    by("fileTextHeading").textContent = selectedPath ? "Find in " +
      (selectedRepository ? [...repository.options].find(option=>option.value===selectedRepository)?.text + " · " : "") + selectedPath : "Find in files";
    acceptFirst = false;
  }
  function render(found, query) {
    const groups = new Map();
    for (const match of found.matches) {
      const key = JSON.stringify([match.repository,match.path]);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(match);
    }
    let lines = 0;
    for (const fileMatches of groups.values()) {
      const {path,repositoryLabel} = fileMatches[0];
      const group = document.createElement("section"), heading = document.createElement("h3");
      group.className = "file-text-group";
      heading.textContent = repositoryLabel ? repositoryLabel + " · " + path : path;
      group.append(heading);
      const byLine = new Map();
      for (const match of fileMatches) {
        if (!byLine.has(match.line)) byLine.set(match.line,[]);
        byLine.get(match.line).push(match);
      }
      lines += byLine.size;
      for (const [line,occurrences] of [...byLine].sort((a,b) => a[0]-b[0])) {
        const row = document.createElement("button"), number = document.createElement("small");
        const snippet = document.createElement("code");
        row.type = "button";
        row.dataset.path = path;
        row.dataset.line = line;
        number.textContent = line;
        const first = matches.length;
        let last, cursor;
        for (const match of occurrences.sort((a,b) => a.column-b.column)) {
          const start = match.column-1, left = start-match.snippetOffset;
          if (cursor === undefined) {
            if (left) snippet.append("…");
            cursor = left;
          } else if (cursor < left) {
            const end = Math.min(left,last.left+last.text.length);
            snippet.append(last.text.slice(cursor-last.left,end-last.left));
            if (end < left) snippet.append("…");
            cursor = left;
          }
          const mark = document.createElement("mark");
          mark.textContent = query;
          mark.dataset.occurrence = matches.length;
          mark.title = "Column " + match.column;
          snippet.append(match.text.slice(cursor-left,match.snippetOffset),mark);
          matches.push({row,mark,match,query});
          cursor = start+query.length;
          last = {left,text:match.text};
        }
        snippet.append(last.text.slice(cursor-last.left));
        row.setAttribute("aria-label",heading.textContent + ", line " + line + ", " + snippet.textContent);
        row.append(number,snippet);
        row.onclick = event => {
          const occurrence = event.target.closest("mark")?.dataset.occurrence;
          choose(occurrence !== undefined ? Number(occurrence) : matches[selected]?.row === row ? selected : first);
        };
        group.append(row);
      }
      results.append(group);
    }
    const count = matches.length, fileCount = groups.size;
    status.textContent = count ? lines + " matching line" + (lines === 1 ? "" : "s") +
      " in " + fileCount + " file" + (fileCount === 1 ? "." : "s.") : "No matching lines.";
    if (count > lines) status.textContent += " " + count + " occurrences.";
    if (found.limitReason === "entry") status.textContent += " Workspace scan stopped at the 20,000-entry limit.";
    else if (found.limitReason === "bytes") status.textContent += " Workspace scan stopped at the 32 MiB read limit.";
    else if (found.truncated && !found.byteLimited) status.textContent += " Search limit reached.";
    if (selectedPath) {
      status.textContent += " Searched " + selectedPath + (found.throughLine ? " through line " + found.throughLine : " through 0 complete lines") + ".";
      if (found.byteLimited) status.textContent += " Search is limited to the first 8 MiB.";
    } else if (found.skippedCount || found.truncated) {
      if (found.skippedCount)
        status.textContent += " Skipped " + found.skippedCount + (found.skippedCount === 1 ? " file" : " files") + " over 512 KiB.";
      const paths = found.skippedFiles?.slice() || (found.skippedPaths || []).map(path=>({path}));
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
      if (!folder.value.trim() && !pattern.value.trim() && found.skippedCount > (found.skippedFiles || found.skippedPaths || []).length)
        status.textContent += " Open another large file in Files to select it here.";
    }
    if (found.unavailable?.length) status.textContent += " Unavailable: "+found.unavailable.join(", ")+".";
    if (acceptFirst) results.querySelector("button")?.click();
  }
  function refresh() {
    invalidate();
    const query = input.value, ticket = generation;
    if (!query.trim()) return;
    status.textContent = "Searching…";
    timer = setTimeout(async () => {
      pending = ticket;
      try {
        const scope = selectedPath ? {} : {folder:folder.value.trim() || undefined,fileGlob:pattern.value.trim() || undefined};
        const found = await search(query,selectedPath,scope,selectedPath ? selectedRepository : repository.value);
        if (dialog.open && ticket === generation) render(found,query);
      } catch (error) {
        if (dialog.open && ticket === generation)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },160);
  }
  input.oninput = refresh;
  folder.oninput = pattern.oninput = refresh;
  repository.onchange = refresh;
  function choose(index) {
    const item = matches[index];
    if (!item) return;
    matches[selected]?.row.removeAttribute("aria-current");
    matches[selected]?.mark.removeAttribute("aria-current");
    selected = index;
    item.row.setAttribute("aria-current","true");
    item.mark.setAttribute("aria-current","true");
    if (dialog.open) {
      scrollTop = results.scrollTop;
      dialog.close();
    }
    openMatch(item.match,item.query);
    navigation.hidden = false;
    by("matchPosition").textContent = (index+1) + " of " + matches.length;
    by("previousMatch").disabled = by("nextMatch").disabled = matches.length < 2;
  }
  function step(offset) {
    if (matches.length > 1) choose((selected + matches.length + offset) % matches.length);
  }
  by("previousMatch").onclick = () => step(-1);
  by("nextMatch").onclick = () => step(1);
  by("backToMatches").onclick = () => {
    if (!matches[selected]) return;
    dialog.showModal();
    results.scrollTop = scrollTop;
    const row = matches[selected].row;
    row.focus({preventScroll:true});
    row.scrollIntoView({block:"nearest"});
  };
  document.addEventListener("keydown",event => {
    if (event.key !== "F3" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        navigation.hidden || !navigation.getClientRects().length || document.querySelector("dialog[open], :popover-open")) return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  });
  by("fileTextSearchFile").onclick = () => {
    const data = files.selectedOptions[0]?.dataset;
    if (data) { selectedPath = data.path; selectedRepository = data.repository; refresh(); input.focus(); }
  };
  back.onclick = () => { selectedPath = undefined; refresh(); input.focus(); };
  dialog.addEventListener("keydown",event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
      return;
    }
    const rows = Array.from(results.querySelectorAll("button"));
    const index = rows.indexOf(event.target);
    const inField = [input,folder,pattern].includes(event.target);
    if (!inField && index < 0) return;
    if (event.key === "Enter" && inField) {
      if (rows.length) rows[0].click();
      else acceptFirst = true;
    } else if (event.key === "ArrowDown" && rows.length) rows[Math.min(index+1,rows.length-1)].focus();
    else if (event.key === "ArrowUp" && index >= 0) (rows[index-1] || input).focus();
    else return;
    event.preventDefault();
  });
  function showDialog(file) {
    selectedPath = file?.path;
    selectedRepository = file?.repository;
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
  dialog.addEventListener("close",() => { if (!dialog.open && selected < 0) invalidate(); });
  function changeWorkspace(available) {
    if (dialog.open) dialog.close();
    selectedPath = undefined;
    folder.value = pattern.value = "";
    invalidate();
    input.value = "";
    by("sideFindText").disabled = !available;
  }
  return {changeWorkspace, leavePreview() { navigation.hidden = true; }};
}
