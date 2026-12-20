function createFileTextSearch(by, search, openMatch) {
  const dialog = by("fileTextDialog"), input = by("fileTextInput");
  const results = by("fileTextResults"), status = by("fileTextStatus");
  let generation = 0, timer, pending, acceptFirst = false;

  function invalidate() {
    generation++;
    clearTimeout(timer);
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
    results.replaceChildren();
    status.textContent = "";
    acceptFirst = false;
  }
  function render(found, query) {
    const groups = new Map();
    for (const match of found.matches) {
      if (!groups.has(match.path)) groups.set(match.path,[]);
      groups.get(match.path).push(match);
    }
    for (const [path,matches] of groups) {
      const group = document.createElement("section"), heading = document.createElement("h3");
      group.className = "file-text-group";
      heading.textContent = path;
      group.append(heading);
      for (const match of matches.sort((a,b) => a.line-b.line)) {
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
        row.onclick = () => {
          dialog.close();
          openMatch(match,query);
        };
        group.append(row);
      }
      results.append(group);
    }
    const count = found.matches.length, files = groups.size;
    status.textContent = count ? count + " matching line" + (count === 1 ? "" : "s") +
      " in " + files + " file" + (files === 1 ? "." : "s.") : "No matching lines.";
    if (found.truncated) status.textContent += " Search limit reached.";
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
        const found = await search(query);
        if (dialog.open && ticket === generation) render(found,query);
      } catch (error) {
        if (dialog.open && ticket === generation)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },160);
  }
  input.oninput = refresh;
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
    if (event.target !== input && index < 0) return;
    if (event.key === "Enter" && event.target === input) {
      if (rows.length) rows[0].click();
      else acceptFirst = true;
    } else if (event.key === "ArrowDown" && rows.length) rows[Math.min(index+1,rows.length-1)].focus();
    else if (event.key === "ArrowUp" && index >= 0) (rows[index-1] || input).focus();
    else return;
    event.preventDefault();
  });
  by("sideFindText").onclick = () => {
    dialog.showModal();
    input.focus();
    input.select();
    refresh();
  };
  dialog.addEventListener("close",invalidate);
  return function changeWorkspace(available) {
    if (dialog.open) dialog.close();
    invalidate();
    input.value = "";
    by("sideFindText").disabled = !available;
  };
}
