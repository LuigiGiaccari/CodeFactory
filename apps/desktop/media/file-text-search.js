function createFileTextSearch(by, search, openMatch, currentFile) {
  const dialog = by("fileTextDialog"), input = by("fileTextInput");
  const results = by("fileTextResults"), status = by("fileTextStatus");
  const folder = by("fileTextFolder"), pattern = by("fileTextPattern");
  let generation = 0, timer, pending, acceptFirst = false;
  const skipped = by("fileTextSkipped"), files = by("fileTextFile"), back = by("fileTextWorkspace");
  const navigation = by("matchNavigation");
  let matches = [], selected = -1, scrollTop = 0;
  let selectedPath;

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
    by("fileTextHeading").textContent = selectedPath ? "Find in " + selectedPath : "Find in files";
    acceptFirst = false;
  }
  function render(found, query) {
    const groups = new Map();
    for (const match of found.matches) {
      if (!groups.has(match.path)) groups.set(match.path,[]);
      groups.get(match.path).push(match);
    }
    for (const [path,fileMatches] of groups) {
      const group = document.createElement("section"), heading = document.createElement("h3");
      group.className = "file-text-group";
      heading.textContent = path;
      group.append(heading);
      for (const match of fileMatches.sort((a,b) => a.line-b.line)) {
        const row = document.createElement("button"), number = document.createElement("small");
        const snippet = document.createElement("code"), highlight = document.createElement("mark");
        row.type = "button";
        row.dataset.path = path;
        row.dataset.line = match.line;
        row.setAttribute("aria-label",path + ", line " + match.line + ", " + match.text);
        number.textContent = match.line;
        highlight.textContent = query;
        snippet.append(match.text.slice(0,match.snippetOffset),highlight,match.text.slice(match.snippetOffset+query.length));
        row.append(number,snippet);
        const index = matches.length;
        matches.push({row, match, query});
        row.onclick = () => choose(index);
        group.append(row);
      }
      results.append(group);
    }
    const count = found.matches.length, fileCount = groups.size;
    status.textContent = count ? count + " matching line" + (count === 1 ? "" : "s") +
      " in " + fileCount + " file" + (fileCount === 1 ? "." : "s.") : "No matching lines.";
    if (found.limitReason === "entry") status.textContent += " Workspace scan stopped at the 20,000-entry limit.";
    else if (found.limitReason === "bytes") status.textContent += " Workspace scan stopped at the 32 MiB read limit.";
    else if (found.truncated && !found.byteLimited) status.textContent += " Search limit reached.";
    if (selectedPath) {
      status.textContent += " Searched " + selectedPath + (found.throughLine ? " through line " + found.throughLine : " through 0 complete lines") + ".";
      if (found.byteLimited) status.textContent += " Search is limited to the first 8 MiB.";
    } else if (found.skippedCount || found.truncated) {
      if (found.skippedCount)
        status.textContent += " Skipped " + found.skippedCount + (found.skippedCount === 1 ? " file" : " files") + " over 512 KiB.";
      const paths = found.skippedPaths?.slice() || [];
      const current = !folder.value.trim() && !pattern.value.trim() && currentFile();
      if (current && !paths.includes(current)) paths.push(current);
      files.replaceChildren(...paths.map(path => new Option(path,path)));
      if (current && paths.includes(current)) files.value = current;
      skipped.hidden = !paths.length;
      if (!folder.value.trim() && !pattern.value.trim() && found.skippedCount > found.skippedPaths?.length)
        status.textContent += " Open another large file in Files to select it here.";
    }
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
        const found = await search(query,selectedPath,scope);
        if (dialog.open && ticket === generation) render(found,query);
      } catch (error) {
        if (dialog.open && ticket === generation)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },160);
  }
  input.oninput = refresh;
  folder.oninput = pattern.oninput = refresh;
  function choose(index) {
    const item = matches[index];
    if (!item) return;
    matches[selected]?.row.removeAttribute("aria-current");
    selected = index;
    item.row.setAttribute("aria-current","true");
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
  by("fileTextSearchFile").onclick = () => { selectedPath = files.value; refresh(); input.focus(); };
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
  function showDialog(path) {
    selectedPath = path;
    dialog.showModal();
    input.focus();
    input.select();
    refresh();
  }
  by("sideFindText").onclick = () => showDialog();
  by("sideSearchCurrentFile").onclick = () => showDialog(currentFile());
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
