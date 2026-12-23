function createChangedFiles(by,read,closePreview,showRecorded,visible,onFiles,onFilter) {
  const all = by("sideAllFilter"), changed = by("sideChangedFilter");
  const list = by("sideChangedList"), status = by("sideChangedStatus");
  let active = false, ticket = 0, workspaceKey, sessionId;
  let openTicket = 0, selectedTurn;

  function selectTurn(path,number) {
    selectedTurn = number ? {path,number} : undefined;
    for (const button of list.querySelectorAll("button"))
      markTurn(button);
  }
  function markTurn(button) {
    if (selectedTurn && button.dataset.path === selectedTurn.path && Number(button.dataset.turn) === selectedTurn.number)
      button.setAttribute("aria-current","true");
    else button.removeAttribute("aria-current");
  }
  async function open(path,turn) {
    const request = ++openTicket;
    try {
      const file = await read({action:"turnFile",workspaceKey,sessionId,path,start:turn.start});
      if (request !== openTicket || !visible()) return;
      showRecorded(file,turn.number);
    } catch {
      if (request === openTicket) status.textContent = "Could not read the recorded change. Refresh to try again.";
    }
  }
  async function refresh() {
    const request = ++ticket;
    ++openTicket;
    list.replaceChildren();
    if (!active && !visible()) return;
    if (!sessionId) { status.textContent = "No recorded file changes in this chat."; return; }
    status.textContent = "Loading changed files…";
    try {
      const files = await read({action:"chatChanges",workspaceKey,sessionId});
      if (request !== ticket) return;
      onFiles(files);
      if (!active) return;
      status.textContent = files.length ? files.length + (files.length === 1 ? " file changed" : " files changed") :
        "No recorded file changes in this chat.";
      const rows = document.createDocumentFragment();
      for (const {path,turns} of files) {
        const row = document.createElement("li"), name = document.createElement("div");
        name.className = "changed-path";
        name.append(fileGlyph(path),path);
        const actions = document.createElement("div");
        actions.className = "changed-turns";
        for (const turn of turns) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Turn " + turn.number;
          button.setAttribute("aria-label","Turn " + turn.number + " · " + path);
          button.setAttribute("aria-controls","sideTurnReview");
          button.dataset.path = path;
          button.dataset.turn = turn.number;
          markTurn(button);
          button.onclick = () => open(path,turn);
          actions.append(button);
        }
        row.append(name,actions);
        rows.append(row);
      }
      list.append(rows);
    } catch {
      if (request === ticket) status.textContent = "Could not load changed files. Refresh to try again.";
    }
  }
  function filter(on,keepPreview = false) {
    if (active === on) return;
    active = on;
    onFilter();
    if (!keepPreview) closePreview();
    by("sideFilesPane").dataset.filter = on ? "changed" : "all";
    all.setAttribute("aria-pressed",String(!on));
    changed.setAttribute("aria-pressed",String(on));
    list.hidden = status.hidden = !on;
    void refresh();
  }
  all.onclick = () => filter(false);
  changed.onclick = () => filter(true);
  function setScope(key,id) {
    if (workspaceKey === key && sessionId === id) return;
    workspaceKey = key;
    sessionId = id;
    selectedTurn = undefined;
    onFiles([]);
    if (active) closePreview();
    void refresh();
  }
  return {all:keepPreview=>filter(false,keepPreview),filter,selectTurn,cancelOpen:()=>++openTicket,setScope,refresh,active:()=>active};
}
