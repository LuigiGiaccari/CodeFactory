function createQuickOpen(by, search, openFile, recentFiles) {
  const dialog = by("quickOpenDialog");
  const input = by("quickOpenInput");
  const results = by("quickOpenResults");
  const status = by("quickOpenStatus");
  let generation = 0, timer, pending, selected = -1, line, acceptFirst = false;
  let recent = [];

  function select(index) {
    results.children[selected]?.setAttribute("aria-selected","false");
    const option = results.children[index];
    selected = option ? index : -1;
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const path = results.children[index]?.dataset.path;
    if (!path) return;
    const saved = recent[index];
    dialog.close();
    openFile(path,line,saved);
  }
  function reset() {
    generation++;
    clearTimeout(timer);
    results.replaceChildren();
    recent = [];
    line = undefined;
    select(-1);
    acceptFirst = false;
    input.setAttribute("aria-expanded","false");
    status.textContent = "";
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
  }
  function render(paths) {
    for (const [i,path] of paths.entries()) {
      const option = document.createElement("li"), split = path.lastIndexOf("/");
      option.id = "quickOpenOption" + i;
      option.dataset.path = path;
      option.title = path;
      option.setAttribute("role","option");
      option.setAttribute("aria-selected","false");
      const name = document.createElement("strong"), parent = document.createElement("span");
      name.textContent = path.slice(split+1);
      parent.textContent = split < 0 ? "./" : path.slice(0,split)+"/";
      option.append(name,parent);
      option.onclick = () => choose(i);
      results.append(option);
    }
    select(0);
    input.setAttribute("aria-expanded",String(!!paths.length));
  }
  input.oninput = () => {
    reset();
    const query = input.value.trim(), ticket = generation;
    if (!query) {
      recent = recentFiles();
      status.textContent = recent.length ? "Recently opened files" : "";
      render(recent.map(item => item.path));
      return;
    }
    timer = setTimeout(async () => {
      pending = ticket;
      status.textContent = "Searching…";
      try {
        const found = await search(query);
        if (generation !== ticket || !dialog.open) return;
        line = found.line;
        render(found.paths);
        status.textContent = found.truncated ? "Search limit reached. Try a more specific path." :
          found.paths.length ? "" : "No matching files.";
        if (acceptFirst && selected >= 0) choose(selected);
      } catch (error) {
        if (generation === ticket && dialog.open)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
      } finally { if (pending === ticket) pending = undefined; }
    },120);
  };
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
  dialog.addEventListener("close",reset);
  function open() {
    if (dialog.open || by("sideFindFile").disabled || document.querySelector("dialog[open]")) return;
    input.value = "";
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
  return open;
}
