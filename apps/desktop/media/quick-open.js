function createQuickOpen(by, search, openFile) {
  const dialog = by("quickOpenDialog");
  const input = by("quickOpenInput");
  const results = by("quickOpenResults");
  const status = by("quickOpenStatus");
  let generation = 0, timer, pending, selected = -1, action = "find", acceptFirst = false;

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
    const {path,line} = results.children[index]?.dataset || {};
    if (!path) return;
    dialog.close();
    openFile(path,line ? Number(line) : undefined);
  }
  function reset() {
    generation++;
    clearTimeout(timer);
    results.replaceChildren();
    select(-1);
    acceptFirst = false;
    input.setAttribute("aria-expanded","false");
    status.textContent = "";
    if (pending) {
      pending = undefined;
      void search(action,"").catch(() => {});
    }
  }
  input.oninput = () => {
    reset();
    const query = input.value, ticket = generation;
    if (!query.trim()) return;
    timer = setTimeout(async () => {
      pending = ticket;
      status.textContent = "Searching…";
      try {
        const found = await search(action,query);
        if (generation !== ticket || !dialog.open) return;
        const content = action === "findContent";
        const matches = content ? found.matches : found.paths.map(path => ({path,line:found.line}));
        for (const [i,{path,line,text}] of matches.entries()) {
          const option = document.createElement("li"), split = path.lastIndexOf("/");
          option.id = "quickOpenOption" + i;
          option.dataset.path = path;
          if (line) option.dataset.line = line;
          option.title = line ? path + ":" + line : path;
          option.setAttribute("role","option");
          option.setAttribute("aria-selected","false");
          const name = document.createElement("strong"), parent = document.createElement("span");
          name.textContent = content ? path + ":" + line : path.slice(split+1);
          parent.textContent = content ? text : split < 0 ? "./" : path.slice(0,split)+"/";
          option.append(name,parent);
          option.onclick = () => choose(i);
          results.append(option);
        }
        select(0);
        input.setAttribute("aria-expanded",String(!!matches.length));
        if (found.truncated) status.textContent = "Search limit reached. Try a more specific search.";
        else if (content) status.textContent = matches.length ? matches.length + (matches.length === 1 ? " matching line." : " matching lines.") : "No matching text.";
        else status.textContent = matches.length ? "" : "No matching files.";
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
  function open(content = false) {
    if (dialog.open || by("sideFindFile").disabled || document.querySelector("dialog[open]")) return;
    action = content ? "findContent" : "find";
    const heading = content ? "Find in files" : "Quick Open";
    by("quickOpenHeading").textContent = heading;
    dialog.querySelector("form button").setAttribute("aria-label","Close " + heading);
    input.placeholder = content ? "Text to find (case-sensitive)" : "Filename or path:line";
    input.setAttribute("aria-label",content ? input.placeholder : "Filename or path and optional line number");
    results.setAttribute("aria-label",content ? "Matching lines" : "Matching files");
    input.value = "";
    dialog.showModal();
    input.focus();
  }
  by("sideFindFile").onclick = () => open();
  by("sideFindContent").onclick = () => open(true);
  document.addEventListener("keydown",event => {
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      open();
    }
  });
  return open;
}
