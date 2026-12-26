function workspaceJumpEntries(snapshot) {
  const entries = [];
  function add(kind,title,detail,row) {
    entries.push({kind,title,detail,row,search:[title,detail].join(" ").toLowerCase()});
  }
  function addChat(row,project,archived=false) {
    const detail = [archived ? "Archived chat" : "Chat",project || "Standalone",row.folder,row.treeLabel].filter(Boolean).join(" · ");
    add(archived ? "archive" : "chat",row.title || "Untitled conversation",detail,row);
  }
  for (const project of snapshot.projects) {
    add("project",project.name,"Project",project);
    for (const row of project.sessions) addChat(row,project.name);
  }
  for (const row of snapshot.unassigned) addChat(row);
  for (const row of snapshot.archived) addChat(row,row.projectName,true);
  return entries;
}

function createWorkspaceJump(by,api,openResult) {
  const dialog = by("workspaceJumpDialog"), input = by("workspaceJumpInput"), list = by("workspaceJumpList");
  const status = by("workspaceJumpStatus");
  let entries = [], matches = [], selected = 0, request = 0, loaded = false;
  function select(index,scroll) {
    if (!matches.length) return;
    list.children[selected]?.setAttribute("aria-selected","false");
    selected = Math.max(0,Math.min(index,matches.length-1));
    while (selected >= list.childElementCount) appendPage();
    const item = list.children[selected];
    item.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",item.id);
    if (scroll) item.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const entry = matches[index];
    if (!entry) return;
    dialog.close();
    openResult(entry);
  }
  function appendPage() {
    const start = list.childElementCount;
    for (const [offset,entry] of matches.slice(start,start+50).entries()) {
      const index = start+offset, item = document.createElement("li");
      item.id = "workspaceJumpOption"+index;
      item.setAttribute("role","option");
      item.setAttribute("aria-selected","false");
      item.setAttribute("aria-posinset",String(index+1));
      item.setAttribute("aria-setsize",String(matches.length));
      const title = document.createElement("strong"), detail = document.createElement("small");
      title.textContent = entry.title;
      detail.textContent = entry.detail;
      item.append(sidebarGlyph(entry.kind === "project" ? "icon-projects" : "icon-conversations"),title,detail);
      item.onclick = () => choose(index);
      list.append(item);
    }
  }
  function filter() {
    const query = input.value.trim().toLowerCase(), parts = query.split(/\s+/);
    const rank = entry => {
      const title = entry.title.toLowerCase();
      return title === query ? 0 : title.startsWith(query) ? 1 : title.includes(query) ? 2 : 3;
    };
    matches = entries.filter(entry=>parts.every(part=>entry.search.includes(part))).sort((a,b)=>
      rank(a)-rank(b) || Number(b.kind==="project")-Number(a.kind==="project") ||
      (b.row.updatedAt || "").localeCompare(a.row.updatedAt || "") || a.title.localeCompare(b.title));
    list.replaceChildren();
    list.scrollTop = 0;
    input.removeAttribute("aria-activedescendant");
    appendPage();
    select(0,false);
    if (loaded) status.textContent = matches.length ? matches.length+" results" : "No matching projects or chats.";
  }
  list.onscroll = () => {
    if (matches.length > list.childElementCount && list.scrollTop+list.clientHeight >= list.scrollHeight-20) appendPage();
  };
  input.oninput = filter;
  input.onkeydown = event => {
    if (event.isComposing || !["ArrowDown","ArrowUp","Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") choose(selected);
    else select(selected+(event.key === "ArrowDown" ? 1 : -1),true);
  };
  const button = by("workspaceJump");
  if (api.platform.startsWith("macOS")) by("workspaceJumpKey").textContent = "⌘K";
  button.onclick = async () => {
    if (document.querySelector("dialog[open]")) return;
    const ticket = ++request;
    entries = [];
    loaded = false;
    input.value = "";
    filter();
    status.textContent = "Loading projects and chats…";
    dialog.showModal();
    input.focus();
    try {
      const snapshot = await api.sidebarConversations();
      if (ticket !== request || !dialog.open) return;
      entries = workspaceJumpEntries(snapshot);
      loaded = true;
      filter();
    } catch (error) {
      if (ticket === request && dialog.open) status.textContent = error.message || "Could not load projects and chats.";
    }
  };
  document.addEventListener("keydown",event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.isComposing &&
        event.key.toLowerCase() === "k" && !document.querySelector("dialog[open], :popover-open")) {
      event.preventDefault();
      button.click();
    }
  });
}

function createWorkspaceFilters(by,listProjects,selectFilter,getSelected) {
  const prefix = "codefactory.sidebar.filter.", builtin = {id:"waiting-approval",name:"Waiting for my approval",status:"approval"};
  const rules = new Map(), dialog = by("workspaceFilterDialog"), list = by("workspaceFilterList");
  const status = by("workspaceFilterStatus"), project = by("workspaceFilterProject"), name = by("workspaceFilterName");
  const conditions = new Set(Array.from(status.options,option=>option.value));
  function reload() {
    rules.clear();
    rules.set(builtin.id,builtin);
    for (let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const rule = JSON.parse(localStorage.getItem(key));
        if (typeof rule?.name === "string" && conditions.has(rule.status) && typeof rule.projectId === "string")
          rules.set(key,{...rule,id:key});
      } catch { /* Skip an unreadable filter so the other filters remain available. */ }
    }
    const items = [...rules.values()].sort((a,b)=>a === builtin ? -1 : b === builtin ? 1 : a.name.localeCompare(b.name));
    list.replaceChildren(...items.map(rule=>{
      const row = document.createElement("div"), open = document.createElement("button");
      open.type = "button";
      open.textContent = rule.name;
      open.onclick = () => { selectFilter(rule.id); by("workspaceFilterBack").focus(); };
      row.append(open);
      if (rule !== builtin) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.setAttribute("aria-label","Delete filter "+rule.name);
        remove.title = "Delete filter";
        remove.append(sidebarGlyph("icon-delete"));
        remove.onclick = () => {
          localStorage.removeItem(rule.id);
          reload();
          by("workspaceFilterCreate").focus();
        };
        row.append(remove);
      }
      return row;
    }));
    if (getSelected()?.startsWith(prefix) && !rules.has(getSelected())) selectFilter();
  }
  reload();
  window.addEventListener("storage",event=>{
    if (event.storageArea === localStorage && (!event.key || event.key.startsWith(prefix))) reload();
  });
  let suggested = "";
  function suggestName() {
    const next = status.selectedOptions[0].textContent+(project.value ? " in "+project.selectedOptions[0].textContent : "");
    if (!name.value.trim() || name.value === suggested) name.value = next;
    suggested = next;
    name.setCustomValidity("");
  }
  by("workspaceFilterCreate").onclick = () => {
    project.replaceChildren(new Option("All projects",""),...listProjects().map(item=>new Option(item.name,item.id)));
    status.value = "unread";
    name.value = "";
    suggestName();
    dialog.showModal();
  };
  project.onchange = status.onchange = suggestName;
  name.oninput = () => name.setCustomValidity("");
  by("workspaceFilterCancel").onclick = () => dialog.close();
  by("workspaceFilterForm").onsubmit = event => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title || [...rules.values()].some(rule=>rule.name.toLowerCase() === title.toLowerCase())) {
      name.setCustomValidity(title ? "A filter with that name already exists." : "Enter a filter name.");
      name.reportValidity();
      return;
    }
    const id = prefix+crypto.randomUUID();
    localStorage.setItem(id,JSON.stringify({name:title,status:status.value,projectId:project.value}));
    reload();
    dialog.close();
    selectFilter(id);
    by("workspaceFilterBack").focus();
  };
  by("workspaceFilterBack").onclick = () => {
    selectFilter();
    by("workspaceFilters").querySelector("summary").focus();
  };
  return rules;
}
