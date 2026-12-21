function createQuickOpen(by, search, openFile, recentFiles) {
  const dialog = by("quickOpenDialog");
  const input = by("quickOpenInput");
  const results = by("quickOpenResults");
  const status = by("quickOpenStatus");
  const repository = by("quickOpenRepository");
  let generation = 0, timer, pending, selected = -1, line, column, acceptFirst = false;
  let recent = [];
  let awaitingWorkspace = false;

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
    const option = results.children[index],path = option?.dataset.path;
    if (!path) return;
    const saved = recent[index];
    dialog.close();
    openFile(path,line,column,saved,option.dataset.repository,option.dataset.repositoryLabel);
  }
  function reset() {
    generation++;
    clearTimeout(timer);
    results.replaceChildren();
    recent = [];
    line = column = undefined;
    select(-1);
    acceptFirst = false;
    input.setAttribute("aria-expanded","false");
    status.textContent = "";
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
  }
  function render(files) {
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
      name.textContent = path.slice(split+1);
      parent.textContent = split < 0 ? "./" : path.slice(0,split)+"/";
      if (repositoryLabel) parent.textContent = repositoryLabel+" · "+parent.textContent;
      option.append(name,parent);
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
    const query = input.value.trim(), ticket = generation;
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
        const found = await search(query,repository.value);
        if (generation !== ticket || !dialog.open) return;
        line = found.line;
        column = found.column;
        const files = found.files || found.paths.map(path=>({path}));
        render(files);
        status.textContent = found.truncated ? "Search limit reached. Try a more specific path." :
          files.length ? "" : "No matching files.";
        if (found.unavailable?.length) status.textContent += " Unavailable: "+found.unavailable.join(", ")+".";
        if (acceptFirst && selected >= 0) choose(selected);
      } catch (error) {
        if (generation === ticket && dialog.open)
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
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
  dialog.addEventListener("close",() => { if (!dialog.open) reset(); });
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
  return {
    open,
    get awaitingWorkspace() { return awaitingWorkspace; },
    changeScope(pending = false) {
      awaitingWorkspace = pending;
      if (!dialog.open) return;
      if (!pending && by("sideFindFile").disabled) dialog.close();
      else input.oninput();
    }
  };
}
