function workspaceJumpEntries(snapshot,sections=[],rules=[],pending=row=>!row.status && !row.reviewed && ["complete","failed","cancelled"].includes(row.outcome)) {
  const entries = [];
  const suffixes = new Map(), counts = new Map();
  function add(kind,title,detail,row,group) {
    entries.push({kind,title,detail,row,group,search:[title,detail].join(" ").toLowerCase()});
  }
  function addChat(row,project,archived=false) {
    // Count each physical folder once, however many chats it contains.
    if (row.folder && !suffixes.has(row.folder)) {
      const path = row.folder.replace(/[\\/]+$/,"");
      const parts = [row.folder];
      for (const match of path.matchAll(/[\\/]+/g)) parts.unshift(path.slice(match.index+match[0].length));
      suffixes.set(row.folder,parts);
      for (const part of parts) counts.set(part,(counts.get(part) || 0)+1);
    }
    const detail = [archived ? "Archived chat" : "Chat",project || "Standalone",row.section,row.folder,row.treeLabel].filter(Boolean).join(" · ");
    add(archived ? "archive" : "chat",row.title || "Untitled conversation",detail,row,project || "Standalone");
    if (!archived) {
      const entry=entries.at(-1);
      const outcome=row.status==="Running" || row.running ? "running" : ["Approval needed","Answer needed"].includes(row.status) ?
        "waiting" : row.outcome==="cancelled" ? "stopped" : row.outcome;
      entry.outcome=outcome;
      entry.metadata=[outcome==="complete" ? "Completed" : outcome,
        pending(row) ? "Needs review · Ready for review" : row.reviewed && "Reviewed",
        row.currentWindow && "Current",row.openTab && "Open tab "+row.openTab.number,row.unread && "Unread",
        (row.hasDraft || row.firstDraft) && "Draft"].filter(Boolean);
      entry.search+=" "+entry.metadata.join(" ").toLowerCase();
    }
  }
  for (const rule of rules) {
    const project=snapshot.projects.find(item=>item.id===rule.projectId);
    const scope=rule.search?.scope || rule.scope;
    const label=rule.search?.local ? "This chat" : project?.name || ({folder:"Current folder",project:"This project",archived:"Archived chats",inclusive:"Active and archived"})[scope] || "Active chats";
    add("filter",rule.name,[label,rule.search?.query || rule.title || rule.status].filter(Boolean).join(" · "),rule,"Saved filters");
  }
  for (const name of sections) add("section",name,"Custom section",{name});
  for (const project of snapshot.projects) {
    add("project",project.name,"Project",project);
    for (const row of project.sessions) addChat(row,project.name);
  }
  for (const row of snapshot.unassigned) addChat(row);
  // A first turn can pause for a decision before it has a saved session.
  // Saved chats already carry their live status in the workspace snapshot.
  for (const row of snapshot.active || []) {
    if (!row.sessionId && row.windowId && ["Approval needed","Answer needed"].includes(row.status))
      addChat(row,snapshot.projects.find(project=>project.id===row.projectId)?.name);
  }
  for (const row of snapshot.archived) addChat(row,row.projectName,true);
  const identities=new Map();
  for (const entry of entries) if (entry.row.sessionId) {
    const key=(entry.title+" | "+entry.detail).toLowerCase(), first=identities.get(key);
    if (!first) { identities.set(key,entry); continue; }
    for (const item of [first,entry]) {
      const row=item.row, summary=(row.lastMessage || row.firstPrompt || row.updatedAt || "").toString();
      const when=Date.parse(summary);
      item.distinction=[Number.isFinite(when) ? new Date(when).toLocaleString() : summary.slice(0,55),row.sessionId.slice(0,8)].filter(Boolean).join(" · ");
    }
  }
  for (const entry of entries) {
    const {folder,treeLabel} = entry.row;
    const short = suffixes.get(folder)?.find(part=>counts.get(part)===1) || folder;
    entry.caption = entry.kind==="filter" ? entry.detail : entry.kind==="project" ? "Project" : entry.kind==="section" ? "Custom section" :
      [entry.kind==="archive" && "Archived chat",entry.row.section,short,treeLabel].filter(Boolean).join(" · ") || "Chat";
  }
  return entries;
}

// Group only adjacent hits so the title ranking and keyboard order stay intact.
function workspaceJumpGroups(matches) {
  const groups=[];
  for (let start=0; start<matches.length;) {
    const first=matches[start];
    let end=start+1;
    while (first.group && first.kind==="chat" && first.row.folder && end<matches.length &&
      matches[end].group===first.group && matches[end].kind==="chat" &&
      matches[end].row.folder===first.row.folder && matches[end].caption===first.caption) end++;
    const shared = end-start>1;
    const previous=matches[start-1];
    const followsProject=first.kind==="chat" && previous?.kind==="project" && previous.title===first.group;
    for (let i=start;i<end;i++) {
      const entry=matches[i];
      groups.push({
        heading:i!==start || !first.group ? "" : followsProject ? (shared ? first.caption : "") :
          first.group+(shared ? " / "+first.caption : ""),
        caption:shared ? "" : entry.caption,
      });
    }
    start=end;
  }
  return groups;
}
if (typeof module !== "undefined") module.exports = {workspaceJumpEntries,workspaceJumpGroups,savedFilterSignature};

function createWorkspaceJump(by,api,openResult,listSections,listRules=()=>[],reviewBadge=()=>"",searchMessages,reviewInfo=()=>({})) {
  const titleOnly=by("jumpTitlesOnly"), notes=by("jumpNotes");
  const dialog = by("workspaceJumpDialog"), input = by("workspaceJumpInput"), list = by("workspaceJumpList");
  const status = by("workspaceJumpStatus"), hint=by("workspaceJumpHint"), outcome=by("jumpOutcome");
  const location=by("workspaceJumpLocation"), path=location.querySelector("details");
  const actions={filter:"Open saved filter",archive:"Preview archive",section:"Reveal section",project:"Open project"};
  function shortcut(keys,action) {
    const label=document.createElement("span"), key=document.createElement("kbd");
    key.textContent=keys;
    label.append(key," "+action);
    hint.append(label);
  }
  path.ontoggle=()=>{
    if (path.open) list.children[selected]?.scrollIntoView({block:"nearest"});
  };
  let entries = [], matches = [], groups = [], selected = 0, request = 0, loaded = false, highlight, shortNames;
  function nextOtherChat() {
    return matches[selected]?.row.currentWindow ? matches.findIndex(entry=>entry.kind==="chat" && !entry.row.currentWindow) : -1;
  }
  function select(index,scroll) {
    if (!matches.length) return;
    list.children[selected]?.setAttribute("aria-selected","false");
    selected = Math.max(0,Math.min(index,matches.length-1));
    while (selected >= list.childElementCount) appendPage();
    const item = list.children[selected];
    item.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",item.id);
    const {row,kind,group,caption}=matches[selected],folder=row.folder;
    hint.replaceChildren();
    shortcut("Enter",actions[kind] || "Switch here");
    if (nextOtherChat()>=0) shortcut("Shift+Enter","Switch to next chat");
    if (kind==="chat" && !row.windowId)
      shortcut(api.platform.startsWith("macOS") ? "⌘Enter" : "Ctrl+Enter","Open or focus tab");
    status.textContent = matches.length+(matches.length===1 ? " result" : " results");
    // Keep the disclosure outside the listbox. A disclosure inside a list
    // option would share its activation target and lose keyboard semantics.
    location.hidden=false;
    location.firstElementChild.textContent=folder ? [group,caption].filter(Boolean).join(" / ") : group || "Workspace";
    path.hidden=!folder;
    path.lastElementChild.textContent=folder || "";
    if (!folder) path.open=false;
    if (scroll) item.scrollIntoView({block:"nearest"});
  }
  function choose(index,openInTab=false) {
    const entry = matches[index];
    if (!entry) return;
    dialog.close();
    openResult(entry,openInTab);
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
      const state = entry.kind==="chat" && conversationStatus(entry.row,false);
      const exceptional = state && ["waiting","failed","stopped"].includes(state[0]);
      const open=entry.row.currentWindow ? "Current" : entry.row.openTab ? "Tab "+entry.row.openTab.number : "";
      const review=state && needsConversationReview(entry.row), warning=state && reviewBadge(entry.row);
      const unread=state && entry.row.unread;
      const draft=state && (entry.row.hasDraft || entry.row.firstDraft);
      if (state) item.className="jump-chat";
      item.title = [entry.title,entry.distinction,entry.matchLabel,open,exceptional && state[1],draft && "Draft",unread && "Unread",review && "Needs review",warning,entry.detail].filter(Boolean).join(" · ");
      item.setAttribute("aria-label",item.title);
      // Chats start with a location heading. Give project-first results the
      // same inset so filtering cannot move the first title under the pointer.
      if (groups[index].heading && (index || groups.slice(1).some(group=>group.heading)))
        item.dataset.group = groups[index].heading;
      appendSearchHighlights(title,entry.title,entry.matchLabel ? undefined : highlight);
      if (!highlight && entry.kind==="chat" && shortNames.has(entry.title))
        title.dataset.caption=shortNames.get(entry.title);
      detail.textContent = [entry.distinction,entry.matchLabel,warning,groups[index].caption].filter(Boolean).join(" · ");
      const body=document.createElement("div");
      body.append(exceptional ? sidebarStatusGlyph(state[0]) :
        sidebarGlyph(entry.kind === "project" ? "icon-projects" : "icon-conversations"),title);
      if (open || exceptional || review || unread || draft) {
        const badge=document.createElement("span");
        if (open) badge.className="jump-open";
        badge.textContent=[open,exceptional && state[1]].filter(Boolean).join(" · ");
        if (unread) badge.append(badge.textContent ? " · Unread" : "Unread");
        if (draft) badge.append(sidebarStatusGlyph("draft"));
        if (review) badge.append(sidebarGlyph("icon-review"));
        body.append(badge);
      }
      if (entry.kind==="project" || entry.kind==="section") detail.className="jump-kind";
      if (detail.textContent) body.append(detail);
      item.append(body);
      item.onclick = event => choose(index,event.ctrlKey || event.metaKey);
      list.append(item);
    }
  }
  let pausedNotes=false, either=false;
  const reset=by("jumpReset"), alternative=by("jumpAlternative");
  reset.onclick=()=>{
    outcome.value="";
    either=titleOnly.checked=notes.checked=pausedNotes=false;
    filter();
    input.focus();
  };
  alternative.onclick=()=>{either=!either;filter();input.focus();};
  function filter() {
    by("clearJumpOutcome").hidden=!outcome.value;
    const query = input.value.trim().toLowerCase(), parts = query.split(/\s+/);
    if (!titleOnly.checked && pausedNotes) { notes.checked=true; pausedNotes=false; }
    if (titleOnly.checked && notes.checked) { pausedNotes=true; notes.checked=false; }
    by("jumpNotesReason").hidden=!titleOnly.checked;
    const alternatives=query.split(/\s+or\s+/iu).map(word=>word.trim()).filter(Boolean);
    if (alternatives.length!==2) either=false;
    alternative.hidden=alternatives.length!==2;
    alternative.textContent=either ? "Restore original search" : "Either title · "+alternatives.join(" or ");
    reset.hidden=!outcome.value && !titleOnly.checked && !notes.checked && !either;
    by("jumpActions").hidden=reset.hidden && alternative.hidden;
    highlight = query ? new RegExp((either ? alternatives : parts).map(RegExp.escape).join("|"),"giu") : undefined;
    const rank = entry => {
      const title = entry.title.toLowerCase();
      return title === query ? 0 : title.startsWith(query) ? 1 : title.includes(query) ? 2 : 3;
    };
    hint.textContent="";
    location.hidden=true;
    path.open=false;
    notes.disabled=titleOnly.checked;
    const eligible=(entry,mode=outcome.value)=>mode==="skipped" ? entry.skipped : mode==="commands" ? entry.commands : !mode || entry.outcome===mode;
    const haystack=(entry,includeLocation=false)=>titleOnly.checked && !includeLocation ? entry.title.toLowerCase() :
      entry.search+(entry.skipped ? " skipped" : "")+(notes.checked && entry.note ? " "+entry.note.toLowerCase() : "");
    const contains=(entry,locations=false)=>either ? entry.kind==="chat" && alternatives.some(word=>entry.title.toLowerCase().includes(word)) :
      parts.every(part=>haystack(entry,locations).includes(part));
    for (const entry of entries) {
      entry.matchLabel="";
      if (!query || titleOnly.checked || either) continue;
      const metadata=[...(entry.metadata || []),entry.skipped && "Skipped"].filter(Boolean);
      entry.matchLabel=metadata.find(label=>label.toLowerCase().includes(query)) ||
        metadata.find(label=>parts.some(part=>!entry.title.toLowerCase().includes(part) && label.toLowerCase().includes(part))) || "";
    }
    matches = entries.filter(entry=>eligible(entry) && contains(entry)).sort((a,b)=>
      rank(a)-rank(b) || Number(b.kind==="project")-Number(a.kind==="project") ||
      (b.row.updatedAt || "").localeCompare(a.row.updatedAt || "") || a.title.localeCompare(b.title));
    shortNames=sidebarCaptions(entries.filter(entry=>entry.kind==="chat").map(entry=>entry.title));
    groups=workspaceJumpGroups(matches);
    list.replaceChildren();
    list.scrollTop = 0;
    input.removeAttribute("aria-activedescendant");
    appendPage();
    select(0,false);
    if (loaded && !matches.length) {
      status.textContent = "No matching projects, sections or chats.";
      const offer=(label,action)=>{
        const button=document.createElement("button");
        button.type="button";
        button.textContent=label;
        button.onclick=action;
        status.append(button);
      };
      const locations=titleOnly.checked && entries.filter(entry=>eligible(entry) && contains(entry,true)).length;
      const relaxed=outcome.value && entries.filter(entry=>contains(entry)).length;
      if (locations) offer("Include locations ("+locations+")",()=>{titleOnly.checked=false;filter();input.focus();});
      if (relaxed) offer("Any status ("+relaxed+")",()=>{outcome.value="";filter();input.focus();});
      if (outcome.value==="failed" && entries.some(entry=>eligible(entry,"commands") && contains(entry)))
        offer("Show chats with failed commands",()=>{outcome.value="commands";filter();input.focus();});
      if (parts.length<=12 && query.length<=160) {
        const choices=new Set();
        for (const entry of entries) {
          if (!eligible(entry)) continue;
          const missing=parts.filter(part=>!haystack(entry).includes(part));
          if (missing.length!==1 || missing[0].length<4 || missing[0].length>40) continue;
          const term=missing[0];
          for (const word of entry.title.toLowerCase().match(/[\p{L}\d]+/gu) || []) {
            if (Math.abs(term.length-word.length)>1 || word.length<3) continue;
            const [a,b]=term.length>word.length ? [term,word] : [word,term];
            let i=0;
            while (i<b.length && a[i]===b[i]) i++;
            if (a.slice(i+1)===b.slice(i+Number(a.length===b.length))) choices.add(parts.map(part=>part===term ? word : part).join(" "));
          }
        }
        if (choices.size===1) {
          const word=[...choices][0];
          offer("Try "+word,()=>{input.value=word;filter();input.focus();});
        }
      }
      if (query && searchMessages) offer("Search messages",()=>{dialog.close();searchMessages(input.value);});
    }
  }
  list.onscroll = () => {
    if (matches.length > list.childElementCount && list.scrollTop+list.clientHeight >= list.scrollHeight-20) appendPage();
  };
  input.oninput=()=>{either=false;filter();};
  outcome.onchange = titleOnly.onchange = notes.onchange = filter;
  by("clearJumpOutcome").onclick=()=>{ outcome.value=""; filter(); input.focus(); };
  input.onkeydown = event => {
    if (event.isComposing || !["ArrowDown","ArrowUp","Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") {
      const other=event.shiftKey ? nextOtherChat() : -1;
      choose(other<0 ? selected : other,event.ctrlKey || event.metaKey);
    }
    else select(selected+(event.key === "ArrowDown" ? 1 : -1),true);
  };
  const button = by("workspaceJump");
  if (api.platform.startsWith("macOS")) by("workspaceJumpKey").textContent = "⌘K";
  by("workspaceJump").title="Jump to chat or project ("+by("workspaceJumpKey").textContent+")";
  button.onclick = async () => {
    if (document.querySelector("dialog[open]")) return;
    const ticket = ++request;
    entries = [];
    loaded = false;
    input.value = outcome.value = "";
    pausedNotes=either=titleOnly.checked=notes.checked=false;
    filter();
    status.textContent = "Loading projects and chats…";
    dialog.showModal();
    input.focus();
    try {
      const snapshot = await api.sidebarConversations();
      if (ticket !== request || !dialog.open) return;
      entries = workspaceJumpEntries(snapshot,listSections(),listRules(),needsConversationReview);
      for (const entry of entries) if (entry.kind==="chat") Object.assign(entry,reviewInfo(entry.row));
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

function savedFilterSignature(rule) {
  if (rule.search) {
    const {query,scope,match,local,flags}=rule.search;
    return JSON.stringify([query.trim(),scope,match,!!local,Object.keys(flags || {}).filter(k=>flags[k]).sort()]);
  }
  const title=rule.title?.trim() || "";
  const statuses=[...new Set([rule.status,...(rule.statuses || [])].filter(Boolean))].sort();
  return JSON.stringify([statuses,rule.projectId || "",rule.scope || "all",rule.matchCase ? title : title.toLowerCase(),
    !!(title && rule.titleWords),!!(title && rule.matchCase),!!(title && rule.wholeWord)]);
}
function createWorkspaceFilters(by,listProjects,selectFilter,getSelected,matches,openMessageSearch,previewMessages) {
  let editing, undoTimer;
  const undo=by("workspaceFilterUndo");
  function action(rule,label,icon,onClick) {
    const button=document.createElement("button");
    button.type="button";
    button.title=label+" filter";
    button.setAttribute("aria-label",button.title+" "+rule.name);
    button.append(sidebarGlyph("icon-"+icon));
    button.onclick=onClick;
    return button;
  }
  const prefix = "codefactory.sidebar.filter.", builtin = {id:"waiting-approval",name:"Waiting for my approval",status:"approval"};
  const rules = new Map(), dialog = by("workspaceFilterDialog"), list = by("workspaceFilterList");
  const status = by("workspaceFilterStatus"), project = by("workspaceFilterProject"), name = by("workspaceFilterName");
  const conditions = new Set(Array.from(status.options,option=>option.value));
  const titleQuery=by("workspaceTitleQuery"), extra=by("workspaceStatuses");
  const checks=Array.from(status.options).filter(option=>option.value).map(option=>{
    const label=document.createElement("label"), input=document.createElement("input");
    input.type="checkbox";
    input.value=option.value;
    input.onchange=suggestName;
    label.append(input,option.textContent);
    extra.append(label);
    return input;
  });
  const selected=()=>checks.filter(input=>input.checked && !input.disabled).map(input=>input.value);
  const scope=by("titleScope"), every=by("titleEvery"), whole=by("titleWhole"), exact=by("titleCase");
  let baseline, search;
  const criteria=()=>search ? {status:"",projectId:"",search} : {status:status.value,statuses:selected(),
    title:titleQuery.value.trim(),projectId:project.value,scope:scope.value,titleWords:every.checked,wholeWord:whole.checked,matchCase:exact.checked};
  rules.edit=id=>show(rules.get(id));
  rules.open=id=>{
    const rule=rules.get(id);
    if (!rule) return;
    if (rule.search) return openMessageSearch(rule.search);
    selectFilter(id);
    by("workspaceFilterBack").focus();
  };
  rules.update=(id,rule)=>{
    const original=rules.get(id);
    if (!original) return;
    show({...rule,id},false,matches(original));
    const changes=[original.title && !rule.title && "Remove title “"+original.title+"”",
      original.status && !rule.status && "Allow any status",original.projectId && !rule.projectId && "Include all projects"];
    by("workspaceFilterDelta").textContent=changes.filter(Boolean).join(" · ");
    by("workspaceFilterTitle").textContent="Update "+original.name;
  };
  rules.createTitle=(title,projectId,flags,results)=>show({name:title.slice(0,100),title,status:"",projectId,...flags},false,results);
  rules.createMessage=search=>show({name:search.query.slice(0,100),search});
  rules.fork=rule=>show(rule,true);
  let previewTimer, autoName;
  function checkName() {
    const warning=by("filterNameClash"), value=name.value.trim();
    const used=text=>[...rules.values()].find(rule=>rule.id!==editing && rule.name.toLowerCase()===text.toLowerCase());
    const existing=used(value);
    warning.hidden=!existing;
    warning.replaceChildren();
    if (!existing) return;
    let suffix=2;
    const candidate=()=>value.slice(0,100-String(suffix).length-1)+" "+suffix;
    while (used(candidate())) suffix++;
    const unique=document.createElement("button"), inspect=document.createElement("details"), summary=document.createElement("summary");
    unique.type="button";
    unique.textContent="Use "+candidate();
    unique.onclick=()=>{name.value=candidate();name.oninput();name.focus();};
    summary.textContent="Inspect existing filter";
    const projectName=listProjects().find(project=>project.id===existing.projectId)?.name;
    inspect.append(summary,[existing.search?.query || existing.title,existing.status || "Any status",...(existing.statuses || []),projectName,
      existing.search?.scope || existing.scope].filter(Boolean).join(" · "));
    warning.append("That name is already in use. ",unique,inspect);
  }
  function preview() {
    clearTimeout(previewTimer);
    const signature=savedFilterSignature(criteria());
    const same=[...rules.values()].find(rule=>rule.id!==editing && rule.id!==builtin.id && savedFilterSignature(rule)===signature);
    const warning=by("duplicateFilter");
    warning.hidden=!same;
    if (same) {
      warning.textContent="Same rules as “"+same.name+"”. Open existing filter";
      warning.onclick=()=>{
        dialog.close();
        if (!by("sideSearch").hidden) by("sideFilterToggle").click();
        rules.open(same.id);
      };
    }
    const region=by("workspaceRulePreview");
    region.replaceChildren();
    if (search) {
      const label=(id,value)=>Array.from(by(id).options).find(opt=>opt.value===value)?.textContent;
      region.textContent=[search.query,label("sideChatMatch",search.match),label("sideChatScope",search.scope),
        search.local && "This chat",search.flags.wholeWord && "Whole word",search.flags.exactNumbers && "Exact numbers",search.flags.matchCase && "Match case",
        search.flags.titleWords && "All title words",search.flags.messageWords && "All message words"].filter(Boolean).join(" · ");
      if (!search.query) return;
      const result=document.createElement("p");
      result.textContent="Checking matches…";
      region.append(result);
      previewTimer=setTimeout(async()=>{
        if (!dialog.open || !result.isConnected) return;
        try {
          const {groups,truncated}=await previewMessages(search);
          if (!dialog.open || !result.isConnected) return;
          result.textContent=groups.length+" matching chat"+(groups.length===1 ? "" : "s")+(truncated ? " so far · partial results" : "");
          for (const group of groups.slice(0,2)) {
            const row=document.createElement("div");
            row.textContent=row.title=group.title || "Untitled chat";
            region.append(row);
          }
        } catch { result.textContent="Preview unavailable. Open the saved search to retry."; }
      },260);
      return;
    }
    const rows=matches(criteria());
    if (!rows) { region.textContent="Loading matches…";return; }
    const count=document.createElement("strong");
    count.textContent=rows.length ? rows.length+" matching chat"+(rows.length===1 ? "" : "s") : "No matches yet. Save to watch for future chats.";
    region.append(count);
    if (!rows.length && status.value) {
      const unrestricted=matches({...criteria(),status:"",statuses:[]});
      if (unrestricted?.length) {
        const button=document.createElement("button");
        button.type="button";
        button.textContent="Any status ("+unrestricted.length+")";
        button.onclick=()=>{status.value="";suggestName();status.focus();};
        region.append(" ",button);
      }
    }
    if (baseline) {
      const key=row=>JSON.stringify([row.projectId ?? null,row.folder,row.treeId ?? null,row.sessionId]);
      const old=new Set(baseline.map(key)), current=new Set(rows.map(key));
      for (const [label,group] of [["Gained",rows.filter(row=>!old.has(key(row)))],["Kept",rows.filter(row=>old.has(key(row)))],
        ["Dropped",baseline.filter(row=>!current.has(key(row)))]]) {
        const details=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent=label+" "+group.length+" · compared with loaded results";
        details.append(summary);
        for (const row of group) {
          const item=document.createElement("p");
          item.textContent=(row.title || "Untitled conversation")+(label==="Dropped" ?
            !row.titleMatch && row.matches?.length ? " · Message hit outside the title rule" : " · Outside the current title, scope or status" : "");
          details.append(item);
        }
        region.append(details);
      }
    }
    if (rows.length>3) {
      const details=document.createElement("details"), summary=document.createElement("summary");
      summary.textContent="Show all "+rows.length+" matching chats";
      details.append(summary);
      for (const row of rows) {
        const sample=document.createElement("p");
        sample.textContent=[listProjects().find(project=>project.id===row.projectId)?.name,row.folder,row.title || "New conversation"].filter(Boolean).join(" · ");
        details.append(sample);
      }
      region.append(details);
      details.ontoggle=()=>{for (const sample of region.querySelectorAll(":scope > div")) sample.hidden=details.open;};
    }
    for (const row of rows.slice(0,3)) {
      const sample=document.createElement("div");
      sample.textContent=sample.title=row.title || "New conversation";
      region.append(sample);
    }
  }
  function reload() {
    rules.clear();
    rules.set(builtin.id,builtin);
    for (let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const rule = JSON.parse(localStorage.getItem(key));
        if (typeof rule?.name === "string" && conditions.has(rule.status) && typeof rule.projectId === "string")
          rules.set(key,{...rule,id:key,title:typeof rule.title==="string" ? rule.title : "",statuses:Array.isArray(rule.statuses) ? rule.statuses.filter(value=>value && conditions.has(value)) : []});
      } catch { /* Skip an unreadable filter so the other filters remain available. */ }
    }
    const items = [...rules.values()].sort((a,b)=>a === builtin ? -1 : b === builtin ? 1 : a.name.localeCompare(b.name));
    list.replaceChildren(...items.map(rule=>{
      const row = document.createElement("div"), open = document.createElement("button");
      open.type = "button";
      open.title=rule.name;
      if (rule.name.length>28) {
        const first=document.createElement("span"), last=document.createElement("span");
        const head=rule.name.slice(0,18), tail=rule.name.slice(-16);
        first.textContent=(head.replace(/\s+\S*$/,"") || head)+"…";
        last.textContent="…"+(tail.replace(/^\S*\s+/,"") || tail);
        const tailWord=rule.name.trim().split(/\s+/).at(-1);
        if (items.some(row=>row!==rule && row.name.startsWith(head))) {
          last.textContent="… "+tailWord;
          last.className="filter-ending";
        }
        open.append(first,last);
        open.onfocus=()=>{open.textContent=rule.name;};
        open.onblur=()=>open.replaceChildren(first,last);
      } else open.textContent = rule.name;
      open.setAttribute("aria-label",rule.name);
      const count=document.createElement("small");
      count.dataset.filterId=rule.id;
      row.append(open,count);
      open.onclick=()=>rules.open(rule.id);

      if (rule !== builtin) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.setAttribute("aria-label","Delete filter "+rule.name);
        remove.title = "Delete filter";
        remove.append(sidebarGlyph("icon-delete"));
        remove.onclick = () => {
          localStorage.removeItem(rule.id);
          reload();
          clearTimeout(undoTimer);
          undo.hidden=false;
          undo.textContent="Undo delete “"+rule.name+"”";
          undo.onclick=()=>{
            if (rules.has(rule.id) || [...rules.values()].some(item=>item.name.toLowerCase()===rule.name.toLowerCase())) {
              show(rule,true);
              return;
            }
            localStorage.setItem(rule.id,JSON.stringify(rule));
            reload();
            undo.hidden=true;
            [...list.querySelectorAll("small")].find(item=>item.dataset.filterId===rule.id)?.previousElementSibling.focus();
          };
          undo.focus();
          undoTimer=setTimeout(()=>{if (document.activeElement===undo) by("workspaceFilterCreate").focus();undo.hidden=true;},15000);
        };
        const tools=document.createElement("details"), more=document.createElement("summary");
        more.textContent="•••";
        more.setAttribute("aria-label","Actions for filter "+rule.name);
        more.title="Filter actions";
        const buttons=[action(rule,"Edit","rename",()=>show(rule)),action(rule,"Duplicate","copy",()=>show(rule,true)),remove];
        tools.append(more,...buttons);
        for (const item of buttons) {
          item.append(item.title.split(" ")[0]);
          item.addEventListener("click",()=>{tools.open=false;});
        }
        tools.onkeydown=event=>{
          if (event.key==="Escape") {event.stopPropagation();tools.open=false;more.focus();}
        };
        row.append(tools);
      }
      return row;
    }));
    if (getSelected()?.startsWith(prefix)) selectFilter(rules.has(getSelected()) ? getSelected() : undefined);
    rules.refreshCounts();
  }
  rules.refreshCounts=()=>{
    for (const badge of list.querySelectorAll("small[data-filter-id]")) {
      const rule=rules.get(badge.dataset.filterId);
      if (rule.search) {
        badge.textContent="Search";
        badge.title="Run the saved message search with current conversations";
        continue;
      }
      const count=matches(rule)?.length;
      badge.textContent=String(count ?? "…");
      badge.title=count==null ? "Loading matches" : count+" matching chats";
      badge.previousElementSibling.setAttribute("aria-description",badge.title);
    }
  };
  reload();
  window.addEventListener("storage",event=>{
    if (event.storageArea === localStorage && (!event.key || event.key.startsWith(prefix))) reload();
  });
  let suggested = "";
  function suggestName() {
    for (const input of checks) {
      input.disabled=!status.value || input.value===status.value;
      input.parentElement.hidden=input.disabled;
    }
    by("workspaceOtherStatuses").hidden=!status.value || !!search;
    const picked=by("pickedStatuses");
    picked.replaceChildren();
    for (const option of checks.filter(input=>input.checked && !input.disabled && !search)) {
      const remove=document.createElement("button");
      remove.type="button";
      remove.className="side-small";
      remove.textContent=option.parentElement.textContent+" ×";
      remove.setAttribute("aria-label","Remove "+option.parentElement.textContent);
      remove.onclick=()=>{option.checked=false;suggestName();status.focus();};
      picked.append(remove);
    }
    const labels=[status.selectedOptions[0].textContent,...checks.filter(input=>input.checked && !input.disabled).map(input=>input.parentElement.textContent)];
    const next = ([titleQuery.value.trim(),labels.join(" or "),scope.value!=="all" && scope.selectedOptions[0]?.textContent,
      every.checked && "All words",whole.checked && "Whole word",exact.checked && "Match case"].filter(Boolean).join(" · ")+(project.value ? " in "+project.selectedOptions[0].textContent : "")).slice(0,100);
    preview();
    if (!search && autoName && (!name.value.trim() || name.value === suggested)) name.value = next;
    checkName();
    suggested = next;
    name.setCustomValidity("");
  }
  by("workspaceFilterCreate").onclick = () => show();
  function show(rule,duplicate=false,results) {
    baseline=results;
    by("workspaceFilterDelta").textContent="";
    autoName=!rule;
    search=rule?.search && structuredClone(rule.search);
    const editor=by("messageCriteria");
    editor.hidden=editor.disabled=!search;
    by("useQueryName").hidden=!search;
    if (search) {
      autoName=!duplicate && (rule.autoName ?? rule.name===search.query.slice(0,100));
      for (const [field,id] of [["scope","sideChatScope"],["match","sideChatMatch"]]) {
        const select=by("filterMessage"+field);
        select.replaceChildren(...Array.from(by(id).options,o=>new Option(o.textContent,o.value)));
        select.value=search[field];
        select.onchange=()=>{search[field]=select.value;preview();};
      }
      for (const option of editor.querySelectorAll("input[type=checkbox]")) {
        const target=option.name==="local" ? search : search.flags;
        option.checked=!!target[option.name];
        option.onchange=()=>{target[option.name]=option.checked;preview();};
      }
      const query=by("filterMessageQuery");
      query.value=search.query;
      query.oninput=()=>{
        search.query=query.value.trim();
        if (autoName) {name.value=search.query.slice(0,100);name.setCustomValidity("");checkName();}
        preview();
      };
      by("useQueryName").onclick=()=>{autoName=true;query.oninput();name.focus();};
    }
    for (const field of [status,titleQuery,project]) field.parentElement.hidden=!!search;
    by("titleOptions").hidden=!!search;
    scope.value=rule?.scope || "all";
    every.checked=!!rule?.titleWords;
    whole.checked=!!rule?.wholeWord;
    exact.checked=!!rule?.matchCase;
    editing=duplicate ? undefined : rule?.id;
    by("workspaceFilterTitle").textContent=editing ? "Edit saved filter" : duplicate ? "Duplicate saved filter" : "Create saved filter";
    project.replaceChildren(new Option("All projects",""),...listProjects().map(item=>new Option(item.name,item.id)));
    if (rule?.projectId && !listProjects().some(item=>item.id===rule.projectId))
      project.add(new Option("Unavailable project",rule.projectId));
    project.value=rule?.projectId || "";
    status.value = rule?.status ?? "unread";
    titleQuery.value=rule?.title || "";
    for (const input of checks) input.checked=!!rule?.statuses?.includes(input.value);
    by("workspaceOtherStatuses").open=!!rule?.statuses?.length;
    suggested="";
    name.value = rule ? rule.name+(duplicate ? " copy" : "") : "";
    suggestName();
    dialog.showModal();
  }
  project.onchange = status.onchange = suggestName;
  titleQuery.oninput=scope.onchange=every.onchange=whole.onchange=exact.onchange=suggestName;
  name.oninput = () => {autoName=false;name.setCustomValidity("");checkName();};
  by("workspaceFilterCancel").onclick = () => dialog.close();
  by("workspaceFilterForm").onsubmit = event => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title || [...rules.values()].some(rule=>rule.id!==editing && rule.name.toLowerCase() === title.toLowerCase())) {
      name.setCustomValidity(title ? "A filter with that name already exists." : "Enter a filter name.");
      name.reportValidity();
      return;
    }
    const id = editing || prefix+crypto.randomUUID();
    localStorage.setItem(id,JSON.stringify({name:title,...criteria(),...(search && {autoName})}));
    reload();
    dialog.close();
    if (!by("sideSearch").hidden) by("sideFilterToggle").click();
    if (search) return openMessageSearch(search);
    selectFilter(id);
    by("workspaceFilterBack").focus();
  };
  by("workspaceFilterBack").onclick = () => {
    selectFilter();
    by("sideLibrary").open=true;
    by("workspaceFilters").querySelector("summary").focus();
  };
  return rules;
}
