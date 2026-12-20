function createChangedFiles(by,read,closePreview,showRecorded,visible) {
  const all = by("sideAllFilter"), changed = by("sideChangedFilter");
  const list = by("sideChangedList"), status = by("sideChangedStatus");
  let active = false, ticket = 0, workspaceKey, sessionId;

  async function open(path,turn,button) {
    const request = ++ticket;
    try {
      const file = await read({action:"turnFile",workspaceKey,sessionId,path,start:turn.start});
      if (request !== ticket || !visible()) return;
      showRecorded(file,turn.number);
      list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
      button.setAttribute("aria-current","true");
    } catch {
      if (request === ticket) status.textContent = "Could not read the recorded change. Refresh to try again.";
    }
  }
  async function refresh() {
    const request = ++ticket;
    list.replaceChildren();
    if (!active) return;
    if (!sessionId) { status.textContent = "No recorded file changes in this chat."; return; }
    status.textContent = "Loading changed files…";
    try {
      const files = await read({action:"chatChanges",workspaceKey,sessionId});
      if (request !== ticket) return;
      status.textContent = files.length ? files.length + (files.length === 1 ? " file changed" : " files changed") :
        "No recorded file changes in this chat.";
      const rows = document.createDocumentFragment();
      for (const {path,turns} of files) {
        const row = document.createElement("li"), name = document.createElement("div");
        name.className = "changed-path";
        name.textContent = path;
        const actions = document.createElement("div");
        actions.className = "changed-turns";
        for (const turn of turns) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Turn " + turn.number;
          button.setAttribute("aria-label","Turn " + turn.number + " · " + path);
          button.setAttribute("aria-controls","sideTurnReview");
          button.onclick = () => open(path,turn,button);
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
  function filter(on) {
    if (active === on) return;
    active = on;
    closePreview();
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
    if (active) closePreview();
    void refresh();
  }
  return {all:()=>filter(false),setScope,refresh,active:()=>active};
}
