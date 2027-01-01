// Expanding any interval is bounded, including IDs beyond Number.MAX_SAFE_INTEGER.
function projectRecordList(value) {
  const parts=value.split(/\s*(?:[,;]|\bor\b)\s*/i);
  if (!parts.every(part=>/^\d+(?:\s*[-–]\s*\d+)?$/.test(part))) return;
  const ids=new Set(), repeated=new Set(), append=id=>ids.has(id) ? repeated.add(id) : ids.add(id);
  let range=false;
  for (const [index,part] of parts.entries()) {
    const [left,right]=part.split(/\s*[-–]\s*/);
    range ||= !!right;
    const width=left.startsWith("0") ? left.length : 0;
    const last=BigInt(right || left);
    if (BigInt(left)>last) return {reverse:value.replace(part,right+"-"+left)};
    for (let n=BigInt(left);n<=last;n++) {
      const id=right ? String(n).padStart(width,"0") : left;
      if (!ids.has(id) && ids.size===16) return {ids:[...ids],range,rest:[
        right && n<last ? id+"-"+right : id,...parts.slice(index+1)
      ].join(", ")};
      append(id);
    }
  }
  if (range || parts.length>1) return {ids:[...ids],range,repeated:[...repeated]};
}

if (typeof module!=="undefined") module.exports={projectRecordList};

function createProjectActions(by, api, showProjects, openChat, openRename, actionsButton, navigation) {
  const detail = by("projectContents"), folders = by("projectFolders"), chats = by("projectChats");
  const dialog = by("newProjectDialog"), name = by("newProjectName");
  const status = by("projectChatStatus");
  const multiDialog = by("multiFolderDialog");
  const primary=by("projectPrimary"), choices=by("projectReadFolders");
  const undoFolder = by("undoProjectFolder"), folderStatus = by("projectFolderStatus");
  const search = by("projectChatSearch");
  const filterToggle=by("projectFilterToggle"), filters=by("projectSearchFilters");
  function alignFilters() {
    if (filters.hidden || getComputedStyle(filters).position!=="fixed") return;
    const top=filterToggle.getBoundingClientRect().top;
    filters.style.setProperty("--filter-top",Math.max(12,Math.min(top,innerHeight-filters.offsetHeight-12))+"px");
  }
  new ResizeObserver(alignFilters).observe(filters);
  window.addEventListener("resize",alignFilters);
  detail.addEventListener("scroll",alignFilters,true);
  function showFilters(show) {
    filters.hidden=!show;
    filterToggle.setAttribute("aria-expanded",String(show));
    if (show) alignFilters();
  }
  filterToggle.onclick=()=>showFilters(filters.hidden);
  by("projectFiltersDone").onclick=()=>{showFilters(false);filterToggle.focus();};
  detail.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || filters.hidden || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    showFilters(false);
    filterToggle.focus();
  });
  document.addEventListener("pointerdown",event=>{
    if (!filters.hidden && getComputedStyle(filters).position==="fixed" &&
        !filters.contains(event.target) && !filterToggle.contains(event.target)) showFilters(false);
  });
  const sort=by("projectResultOrder");
  const numberQuery=()=>/\d$/u.test(search.value.trim()) && !whole.checked && !words.checked;
  sort.onchange=()=>search.oninput();
  const whole=by("projectWholeWord"), words=by("projectAllWords");
  const archive=by("projectArchive"), archiveBack=by("projectArchiveBack"), allFolders=by("projectAllFolders");
  let activeSearch, chatRoots = [];
  const match=by("projectMatchIn");
  const source=by("projectChatSource"), sameRow=by("projectSameRow");
  const prefixes=by("projectPrefixes");
  const outside=by("projectOutsideTables");
  outside.onclick=()=>{sameRow.checked=false;search.oninput();search.focus();};
  const allowWords=()=>!["turn","work"].includes(match.value);
  const positions=new Map();
  const workOffer=by("projectSearchWork"), suggestions=by("projectSuggestions");
  const rowOption=()=>allowWords() && words.checked && /[\s,;–-]/.test(search.value.trim());
  // Suggest a bounded set. Never reinterpret code-like IDs until the user accepts.
  let inputOrder=false;
  function orderedRecords() {
    if (!inputOrder) return;
    const ids=search.value.match(/\d+/g);
    if (!ids || !eitherIds(search.value)) return;
    return results.flatMap(hit=>(hit.snippet.rowKeys || []).map((key,occurrence)=>({hit,key,occurrence})))
      .sort((a,b)=>ids.indexOf(a.key)-ids.indexOf(b.key));
  }
  function recordAction(text,run) {
    const button=document.createElement("button");
    button.type="button";
    button.className="side-small";
    button.textContent=text;
    button.onclick=run;
    suggestions.append(button);
    return button;
  }
  function showRecords(incomplete) {
    const ids=[...new Set(search.value.match(/\d+/g))];
    const found=new Set(results.flatMap(hit=>hit.snippet.matchedIds || hit.snippet.rowKeys || []));
    const absent=ids.filter(id=>!found.has(id));
    const label=document.createElement("span");
    label.className="side-muted";
    label.textContent=(ids.length-absent.length)+" of "+ids.length+" IDs found"+(absent.length ?
      " · "+(incomplete ? "Not found yet" : "Missing")+" "+absent.join(", ") : "");
    suggestions.append(label);
    if (absent.length) {
      const copy=recordAction("Copy unmatched",async()=>{
        try {await api.copyText(absent.join("\n"));copy.textContent="Copied unmatched IDs";}
        catch {copy.textContent="Retry copy";}
      });
    }
    if (activeSearch || incomplete || navigation.matchCount(results)<2) return;
    const order=recordAction(inputOrder ? "Use source order" : "Use input order",()=>{
      inputOrder=!inputOrder;
      const records=orderedRecords();
      order.textContent=inputOrder ? "Use source order" : "Use input order";
      order.setAttribute("aria-pressed",String(inputOrder));
      for (const list of chats.querySelectorAll(".project-id-jumps")) {
        const nodes=Array.from(list.children);
        nodes.sort((a,b)=>inputOrder ? ids.indexOf(a.textContent)-ids.indexOf(b.textContent) :
          Number(a.dataset.source)-Number(b.dataset.source));
        list.append(...nodes);
      }
      if (records?.length) openHit(records[0].hit,records[0].occurrence);
      else navigation.updateSearchNavigation();
    });
    order.setAttribute("aria-pressed",String(inputOrder));
  }
  search.addEventListener("paste",event=>{
    const value=event.clipboardData?.getData("text/plain")?.trim();
    if (!value || !/[\n\r]/.test(value) || !/^\d+(?:\s*\r?\n\s*\d+)+$/.test(value)) return;
    const list=value.split(/\s+/).join(", ");
    if (list.length>search.maxLength || !projectRecordList(list)) return;
    event.preventDefault();
    search.setRangeText(list,search.selectionStart,search.selectionEnd,"end");
    search.oninput();
  });
  const eitherIds=query=>/^"\d+"(?: OR "\d+"){1,15}$/.test(query);
  const prefixOption=()=>rowOption() && sameRow.checked && /\d/.test(search.value) && !eitherIds(search.value.trim());
  let originalIds;
  const flags=()=>({matchIn:match.value,wholeWord:whole.checked,allWords:words.checked && allowWords(),sameRow:rowOption() && sameRow.checked,
    numberPrefixes:prefixOption() && prefixes.checked,
    ...(activeSearch && {archivedOnly:true})});
  const searchOptions=()=>({query:search.value.trim(),flags:flags()});
  function resetChoices() {
    outside.hidden=archive.hidden=allFolders.hidden=true;
    suggestions.replaceChildren();
    archiveBack.hidden=!activeSearch;
    source.value=activeSearch ? "archived" : "active";
    match.hidden=source.hidden=!search.value.trim();
    sameRow.parentElement.hidden=!rowOption();
    prefixes.parentElement.hidden=!prefixOption();
    words.parentElement.hidden=!allowWords();
    workOffer.hidden=true;
    match.querySelector('[value="work"]').disabled=!!activeSearch;
    by("projectOtherSpeaker").hidden=true;
    const count=Number(!!searchScope.value)+Object.values(flags()).filter(value=>value && value!=='all').length;
    filterToggle.textContent=count ? "Filters ("+count+")" : "Filters";
    by("projectOrderLabel").hidden=!numberQuery();
  }
  const searchScope = by("projectSearchScope"), more = by("projectSearchMore");
  const pane = by("sideHierarchy");
  const controls=detail.querySelector(".project-folder-bar"), detailHeader=detail.querySelector(".project-detail-heading");
  const detailSize=new ResizeObserver(entries=>{
    for (const {target,borderBoxSize} of entries)
      detail.style.setProperty(target===controls ? "--folder-bar-height" : target===search.parentElement ? "--query-height" : "--detail-height",borderBoxSize[0].blockSize+"px");
    if (controls.contains(document.activeElement) || detailHeader.contains(document.activeElement))
      detail.scrollIntoView({block:"start"});
  });
  detailSize.observe(detailHeader);
  detailSize.observe(controls);
  detailSize.observe(search.parentElement);
  const resultGroups=new Map();
  const summary=by("projectSearchSummary"), editSearch=by("projectEditSearch"), returnExcerpt=by("projectReturnExcerpt");
  // The query bar sticks in compact layouts. Offer a shortcut only if it actually leaves view.
  new IntersectionObserver(([entry])=>{
    editSearch.hidden=entry.isIntersecting;
  },{root:pane}).observe(search);
  let previousExcerpt;
  chats.addEventListener("focusin",event=>{
    const row=event.target.closest("[data-key]");
    if (row && search.value.trim()) {
      previousExcerpt=row.dataset.key;
      returnExcerpt.hidden=false;
    }
  });
  editSearch.onclick=()=>{
    search.focus();
    search.select();
    search.scrollIntoView({block:"center"});
  };
  returnExcerpt.onclick=()=>{
    const target=[...chats.querySelectorAll("button[data-key]")].find(button=>button.dataset.key===previousExcerpt);
    if (target) openHit(results[Number(target.dataset.result)]);
    else returnExcerpt.hidden=true;
  };
  function revealResult(index) {
    const target=chats.querySelector('button[data-result="'+index+'"]');
    const details=target?.closest("details");
    if (details) details.open=true;
    return target;
  }
  let continuation, pages=0, results=[], restore, setup, sourceProject;
  let project, workspace, sessionId, historyRequest = 0, visible = false, running = false;
  let searchTimer, pendingSearch, openFirst = false;
  let missing = new Set();

  function row(list, title, action, selected) {
    const item = document.createElement("li"), button = document.createElement("button");
    const text = document.createElement("span");
    text.textContent = title;
    button.append(text);
    button.type = "button";
    button.onclick = action;
    button.disabled = running;
    if (selected) button.setAttribute("aria-current","true");
    item.append(button);
    list.append(item);
    return button;
  }
  function folderName(path) {
    return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  }
  function folderLabel(path, paths=project.folders) {
    const short = folderName(path);
    return paths.some(other => other !== path && folderName(other) === short) ? path : short;
  }
  function openProject(fields) {
    if (project && (!running || fields.sessionId)) api.postMessage({type:"openProject",id:project.id,...fields});
  }
  function locationLabel(location) {
    const folder = folderLabel(location.folder);
    return location.treeId ? folder + " · " + location.treeLabel : folder;
  }
  function updateSearchLocations(locations) {
    const selected = searchScope.value;
    const options = locations.map(location => new Option(locationLabel(location),
      JSON.stringify({folder:location.folder,treeId:location.treeId})));
    searchScope.replaceChildren(new Option("All project folders",""),...options);
    if (selected && !options.some(option => option.value === selected))
      searchScope.add(new Option("Unavailable location",selected));
    searchScope.value = selected;
    by("projectSearchLocation").hidden = locations.length <= 1 && !locations.some(location => location.treeId) && !selected;
  }
  function positionKey(group,index) {
    return JSON.stringify([project?.id,search.value,searchScope.value,flags(),group,index]);
  }
  function remember(context,preview) {
    if (preview) {
      const index=results.findIndex(row=>row.index===context.index && navigation.searchGroupKey(row)===context.group);
      const target=chats.querySelector('[data-result="'+index+'"] .project-snippet');
      if (target) {
        const count=results[index].snippet.occurrences || 1;
        target.replaceChildren(preview.label);
        const mark=document.createElement("mark");
        mark.textContent=preview.match;
        target.append(mark," · "+count+(count===1 ? " match" : " matches"));
        target.title=target.textContent;
      }
    }
    const key=positionKey(context.group,context.index);
    positions.set(key,context.occurrence);
    if (positions.size>120) positions.delete(positions.keys().next().value);
  }
  function openHit(chat,occurrence,openInTab=false) {
    if (occurrence===undefined)
      occurrence=Math.min(positions.get(positionKey(navigation.searchGroupKey(chat),chat.index)) || 0,(chat.snippet?.occurrences || 1)-1);
    const owner=chat.projectId;
    if (activeSearch) {
      const key=navigation.searchGroupKey(chat);
      const matches=results.filter(item=>item.index!==undefined && navigation.searchGroupKey(item)===key);
      navigation.openArchive({...chat,matches,projectName:project.name},chat.index===undefined ? undefined : chat,
        {...searchOptions(),refresh:()=>refreshHistory()});
      return;
    }
    const searchContext=chat.snippet ? {
      projectId:project.id,scope:searchScope.value,query:search.value,pages,flags:flags(),exchange:chat.snippet.exchange?.map(item=>item.index),
      resultOrder:sort.value,
      top:visible ? pane.scrollTop : navigation.current()?.top || 0,
      group:navigation.searchGroupKey(chat),occurrence
    } : undefined;
    api.postMessage({type:owner ? "openProject" : "openSidebarConversation",id:owner,folder:chat.folder,
      sessionId:chat.sessionId,treeId:chat.treeId,focusIndex:chat.index,focusText:chat.snippet?.match,searchContext,openInTab});
    if (!openInTab) openChat();
  }
  function cancelSearch() {
    if (pendingSearch) void api.searchProject(pendingSearch.id,"").catch(() => {});
    pendingSearch = undefined;
  }
  function focusResult(context) {
    const index=results.findIndex(row=>row.index===context.index && navigation.searchGroupKey(row)===context.group);
    const target=revealResult(index) || search;
    pane.scrollTop=context.top;
    if (context.returning) target.focus({preventScroll:true});
    target.scrollIntoView({block:"nearest"});
  }
  function resume(context) {
    // A filed chat can open its journal in a different project. Keep the
    // search rooted in the project that listed it, without moving the chat.
    activeSearch=undefined;
    sourceProject=context.projectId;
    if (project?.id!==sourceProject && setup) setSetup(setup);
    search.value=context.query;
    match.value=context.flags?.matchIn || "all";
    whole.checked=!!context.flags?.wholeWord;
    words.checked=!!context.flags?.allWords;
    sameRow.checked=!!context.flags?.sameRow;
    prefixes.checked=!!context.flags?.numberPrefixes;
    if (context.resultOrder) sort.value=context.resultOrder;
    if (context.scope && ![...searchScope.options].some(option=>option.value===context.scope))
      searchScope.add(new Option("Search location",context.scope));
    searchScope.value=context.scope;
    restore=context;
    results=[];
    void refreshHistory();
  }
  function back(context) {
    context.returning=true;
    showProjects();
    inspect(context.projectId,"search",false);
    if (!restore) focusResult(context);
  }
  function leaveSource() {
    if (!sourceProject) return false;
    sourceProject=undefined;
    if (project?.id===(detail.dataset.projectId || setup.projectId)) return false;
    setSetup(setup);
    return true;
  }
  function renderFolders() {
    const available=project?.folders.filter(folder=>!missing.has(folder)).length || 0;
    const destination=project && chatFolder(project,[...missing]);
    const start=by("projectNewChat");
    start.disabled=!available;
    start.textContent=destination ? "Chat in "+folderLabel(destination) : "New chat";
    start.title=destination ? "Start a new chat in "+destination : "No available folder";
    by("projectMultiChat").hidden=(project?.folders.length || 0)<2;
    by("projectMultiChat").disabled=available<2;
    const focused = document.activeElement.dataset;
    const undoFocused = document.activeElement === undoFolder;
    const previousRemoval = undoFolder.dataset.path;
    folders.replaceChildren();
    for (const path of project?.folders || []) {
      const disconnected = missing.has(path);
      const button = row(folders,disconnected ? "Locate folder…" : folderLabel(path),() => {
        if (disconnected) api.postMessage({type:"reconnectProjectFolder",id:project.id,folder:path});
        else openProject({folder:path});
      },path === workspace);
      button.dataset.key = path;
      button.title = path;
      if (disconnected) {
        const label = document.createElement("small");
        label.className = "missing-project-folder";
        label.textContent = "Unavailable · " + path;
        button.append(label);
        button.setAttribute("aria-label","Locate folder: " + path);
      } else {
        button.prepend(by("projectFolderGlyph").content.cloneNode(true));
      }
      const actions = document.createElement("button"), menu = document.createElement("div");
      actions.type = "button";
      actions.className = "project-folder-actions";
      actions.textContent = "…";
      actions.dataset.folderActions = path;
      actions.title = "Folder actions for " + folderLabel(path);
      actions.setAttribute("aria-label",actions.title);
      menu.className = "workbench-menu project-folder-menu";
      menu.popover = "auto";
      menu.dataset.dismissOnEscape = "";
      actions.popoverTargetElement = menu;
      menu.onkeydown = event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        menu.hidePopover();
        actions.focus({preventScroll:true});
      };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.autofocus = true;
      remove.textContent = "Remove from project";
      remove.dataset.removeFolder = path;
      remove.disabled = running;
      remove.setAttribute("aria-label","Remove " + folderLabel(path) + " from project");
      remove.setAttribute("aria-description","Remove this folder from the project. Its files and saved chats stay on disk. Add the folder back to reopen its chats.");
      remove.onclick = () => api.postMessage({type:"removeProjectFolder",id:project.id,folder:path});
      menu.append(remove);
      button.parentElement.append(actions,menu);
      if (path === focused.folderActions) actions.focus({preventScroll:true});
      if (path === focused.key || (undoFocused && path === previousRemoval)) button.focus({preventScroll:true});
      if (path === focused.removeFolder) menu.showPopover();
    }
    const removed = project?.removedFolder;
    undoFolder.hidden = !removed;
    undoFolder.disabled = running;
    undoFolder.dataset.path = removed?.path || "";
    let message = removed ? "Removed " + folderName(removed.path) + ". Files and saved chats are kept." : "";
    if (project && !project.folders.length) message += (message ? " " : "") + "Add a folder to start a conversation.";
    folderStatus.textContent = message;
    if (removed && focused.removeFolder === removed.path) undoFolder.focus({preventScroll:true});
  }
  more.onclick = () => {
    if (continuation && !pendingSearch) void refreshHistory(true);
  };
  async function refreshHistory(append = false) {
    const reading=navigation.current();
    if (!append && reading && !restore) return;
    if (!append) { more.hidden = true; continuation = undefined; resetChoices(); }
    more.setAttribute("aria-disabled",String(append));
    const ticket = ++historyRequest;
    clearTimeout(searchTimer);
    searchTimer = undefined;
    if (!project || (!visible && !reading && !restore)) { cancelSearch(); return; }
    const query = search.value.trim();
    const scope = searchScope.value ? JSON.parse(searchScope.value) : undefined;
    if (!query) cancelSearch();
    try {
      if (query) pendingSearch = {id:project.id,ticket};
      const result = query ? await api.searchProject(project.id,query,scope,append ? continuation : undefined,flags()) : await api.projectSessions(project.id);
      // Continuations belong to one window. Replay loaded pages when a hit
      // opens in a different tab, retaining the originating location filter.
      let loaded=append ? pages+1 : 1;
      while (ticket===historyRequest && result.continuation && loaded<restore?.pages) {
        const next=await api.searchProject(project.id,query,scope,result.continuation,flags());
        result.rows.push(...next.rows);
        result.continuation=next.continuation;
        result.truncated=next.truncated;
        loaded++;
      }
      if (ticket !== historyRequest) return;
      updateSearchLocations(result.locations);
      let sessions = query ? result.rows : result.sessions;
      if (!query && scope) sessions = sessions.filter(chat =>
        chat.folder === scope.folder && (!scope.treeId || chat.treeId === scope.treeId));
      if (result.missing.length !== missing.size || result.missing.some(path=>!missing.has(path))) {
        missing = new Set(result.missing);
        renderFolders();
      }
      const focused = chats.contains(document.activeElement) && document.activeElement.dataset;
      const nextIndex = append ? results.length : 0;
      const focusNext = append && document.activeElement === more;
      if (!append) { chats.replaceChildren(); results=[]; resultGroups.clear(); }
      const options=searchOptions();
      pages=loaded;
      // Keep each heading ahead of its excerpts. Reorder the actual rows
      // used by Next and Previous, not just their visual presentation.
      if (numberQuery() && sort.value==="exact") {
        const boundary=new RegExp("(?<![\\p{L}\\p{M}\\p{N}_])"+RegExp.escape(query)+"(?![\\p{L}\\p{M}\\p{N}_])","iu");
        const exact=item=>item.index!==undefined && boundary.test(item.snippet.prefix+item.snippet.match+item.snippet.suffix);
        const grouped=new Map();
        for (const hit of sessions) {
          const key=navigation.searchGroupKey(hit);
          if (!grouped.has(key)) grouped.set(key,[]);
          grouped.get(key).push(hit);
        }
        sessions=Array.from(grouped.values()).sort((a,b)=>Number(b.some(exact))-Number(a.some(exact)))
          .flatMap(rows=>rows.sort((a,b)=>a.index===undefined || b.index===undefined ? 0 : Number(exact(b))-Number(exact(a))));
      }
      const prefixes = !query && conversationTitlePrefixes(sessions.map(chat=>chat.title || "Untitled conversation"));
      // The Folders section above already identifies a project's only location.
      const sharedFolder = project.folders.length === 1 && result.locations.length === 1 ? project.folders[0] : undefined;
      for (const chat of sessions) {
        const title = chat.title || "Untitled conversation";
        const kind=chat.index===undefined ? "Title" :
          (chat.turn ? "Turn "+chat.turn : "Message "+(chat.index+1))+(chat.snippet?.exchange ? "" : " · "+(chat.role==="user" ? "You" : "Reply"));
        const owner = chat.projectId === undefined ? project.id : chat.projectId;
        const hit={...chat,projectId:owner};
        const groupKey=query && navigation.searchGroupKey(hit);
        const group=query && resultGroups.get(groupKey);
        if (query) {
          results.push(hit);
        }
        const currentChat=owner === project.id && chat.sessionId === sessionId && chat.folder === workspace;
        const selected=query && reading ? reading.index===hit.index && reading.group===groupKey : currentChat && !group;
        const button = row(chats,title,null,selected);
        if (activeSearch) {
          button.onclick=button.openInTab=()=>openHit(hit);
          button.setAttribute("aria-haspopup","dialog");
        } else bindConversationLink(button,tab=>openHit(hit,undefined,tab));
        button.disabled = false;
        if (prefixes) {
          setConversationTitle(button.firstChild,title,prefixes.get(title));
          button.firstChild.className = "side-title";
          button.setAttribute("aria-label",title);
          button.setAttribute("aria-description",chat.folder);
        }
        button.dataset.chat = chat.sessionId;
        button.dataset.key = JSON.stringify([owner,chat.folder,chat.treeId,chat.sessionId,chat.index]);
        button.title = title + "\n" + chat.folder;
        if (query) button.dataset.result=String(results.length-1);
        if (group) {
          group.item.classList.add("project-match-group");
          group.count+=chat.snippet.occurrences || 1;
          const countText=group.titleHit ? "1 title · "+(group.count-1)+(group.count===2 ? " message hit" : " message hits") : group.count+" matches";
          if (!group.total) {
            group.total=document.createElement("span");
            group.total.className="project-match-count";
            group.item.querySelector("button[data-chat]").append(group.total);
          }
          group.total.textContent=countText;
          button.parentElement.remove();
          button.firstChild.replaceChildren();
          button.firstChild.className="project-snippet";
          navigation.matchText(button.firstChild,chat.snippet,options);
          if (group.titleHit && !group.hasExcerpt && !chat.snippet.exchange &&
              button.firstChild.textContent.trim()===title.trim()) {
            button.firstChild.textContent=kind;
            button.setAttribute("aria-label",kind+" · "+title);
            button.classList.add("project-repeated-title");
          } else button.firstChild.prepend(kind+(chat.snippet.exchange ? "" : " · "));
          // A title hit has no excerpt. Leave the first message visible and
          // independently navigable even if the title matched as well.
          if (!group.hasExcerpt) {
            group.hasExcerpt=true;
            button.dataset.excerpt="1";
            button.classList.add("project-first-excerpt");
            group.item.append(button);
          } else {
            if (!group.details) {
              group.details=document.createElement("details");
              group.caption=document.createElement("summary");
              const text=document.createElement("span");
              group.caption.append(text);
              group.details.append(group.caption);
              group.caption.title=title;
              group.heading=group.item.querySelector("button[data-chat]");
              group.heading.setAttribute("aria-expanded","false");
              group.details.ontoggle=()=>{
                group.heading.setAttribute("aria-expanded",String(group.details.open));
                if (group.tools) {
                  if (group.details.open) group.caption.append(group.tools);
                  else group.heading.after(group.tools);
                }
                group.update();
              };
              group.update=()=>{
                const current=group.item.querySelector("[aria-current=true]");
                const focused=group.item.contains(document.activeElement) && document.activeElement.dataset?.excerpt;
                const position=Number(focused || current?.dataset.excerpt || 0)-1;
                text.textContent=group.details.open ?
                  (position>=0 ? "Excerpt "+(position+1)+" of "+(group.extra+1)+" · " : "")+"Show fewer" :
                  "Show "+group.extra+" more";
              };
              group.item.addEventListener("focusin",group.update);
              group.item.append(group.details);
            }
            group.extra++;
            button.dataset.excerpt=String(group.extra+1);
            group.details.append(button);
            group.update();
          }
          if (focused?.key===button.dataset.key) revealResult(results.length-1).focus({preventScroll:true});
          continue;
        }
        const actions=activeSearch ? null : actionsButton({...chat,projectId:owner},"project");
        if (query) resultGroups.set(groupKey,{item:button.parentElement,tools:actions,count:chat.snippet.occurrences || 1,
          hasExcerpt:chat.index!==undefined,titleHit:chat.index===undefined,extra:0});
        const showFolder=chat.folder!==sharedFolder || chat.treeId;
        if (showFolder || chat.snippet) {
          const folder = document.createElement("small");
          folder.textContent = [chat.snippet && kind,showFolder && locationLabel(chat)].filter(Boolean).join(" · ");
          button.append(folder);
        }
        showSidebarPin(button,chat.pinned);
        showSidebarUnread(button,chat.unread);
        if (actions) {
          button.parentElement.append(actions);
          const moreActions = actions.querySelector("[data-action-key]");
          if (moreActions.dataset.actionKey === focused?.actionKey) moreActions.focus({preventScroll:true});
        }
        if (chat.snippet) {
          if (chat.index === undefined) {
            button.firstChild.replaceChildren();
            button.firstChild.classList.add("project-title-hit");
            navigation.matchText(button.firstChild,chat.snippet,options);
          }
          else {
            const snippet = document.createElement("span");
            snippet.className = "project-snippet";
            button.dataset.excerpt="1";
            if (chat.snippet.occurrences) snippet.append(chat.snippet.occurrences+" matches · ");
            navigation.matchText(snippet,chat.snippet,options);
            button.append(snippet);
            if (chat.snippet.rowKeys?.length>1) {
              const jumps=document.createElement("div"), seen=new Set();
              jumps.className="project-id-jumps";
              button.parentElement.classList.add("project-match-group");
              chat.snippet.rowKeys.forEach((key,i)=>{
                if (seen.has(key)) return;
                seen.add(key);
                const jump=document.createElement("button");
                jump.type="button";
                jump.className="side-small";
                jump.textContent=key;
                jump.dataset.source=String(i);
                jump.title="Focus match "+(i+1)+" · "+key;
                jump.onclick=()=>openHit(chat,i);
                jumps.append(jump);
              });
              button.parentElement.append(jumps);
            }
          }
        }
        if (button.dataset.key === focused?.key) button.focus({preventScroll:true});
      }
      continuation = result.continuation;
      more.hidden = !continuation;
      if (focusNext) revealResult(nextIndex)?.focus({preventScroll:true});
      const count = query ? navigation.matchCount(results) : chats.childElementCount;
      if (!count && (scope ? missing.has(scope.folder) : missing.size)) status.textContent = "Reconnect an unavailable folder to see its conversations.";
      else if (!query) status.textContent = sessions.length ? "" : scope ? "No conversations in this location." : "No conversations in this project yet.";
      else if (result.truncated) status.textContent = count + " matches shown.";
      else status.textContent = count ? count + (count === 1 ? " match" : " matches") :
        "No matching "+(activeSearch ? "archived " : "active ")+"conversations in "+
          (scope ? searchScope.selectedOptions[0].textContent : "this project")+".";
      const empty=query && !count && !continuation;
      const descriptors=[searchScope.value && searchScope.selectedOptions[0]?.textContent,
        match.value!=="all" && match.selectedOptions[0].textContent, activeSearch && "Archived",
        whole.checked && "Whole word",options.flags.allWords && "All words",options.flags.sameRow && "Same row",options.flags.sameRow && /\d/.test(query) &&
        (eitherIds(query) ? "Either ID" : options.flags.numberPrefixes ? "Partial numbers" : /"[^"]*\d[^"]*"/.test(query) ? "Exact quoted numbers" : "Exact numbers")];
      editSearch.textContent="Edit “"+query+"”"+descriptors.filter(Boolean).map(text=>" · "+text).join("");
      editSearch.title=editSearch.textContent;
      if (query && count && descriptors.some(Boolean) && document.activeElement===search && !filters.hidden)
        filterToggle.onclick();
      summary.hidden=!query || count<6 && !descriptors.some(Boolean);
      workOffer.hidden=true;
      // Preserve the original query until the user applies a suggestion.
      // Avoid replacing a continuation cursor with a speculative search.
      async function suggest(label,text,changes={}) {
        if (text.length>256) return;
        const alternate=await api.searchProject(project.id,text,scope,undefined,{...flags(),...changes}).catch(()=>null);
        if (!alternate || ticket!==historyRequest) return;
        const hits=navigation.matchCount(alternate.rows);
        if (!hits) return;
        const action=document.createElement("button");
        action.type="button";
        action.className="side-small";
        action.textContent=label+" · "+hits+(alternate.truncated ? "+" : "")+
          (changes.sameRow ? hits===1 ? " row" : " rows" : hits===1 ? " match" : " matches");
        action.onclick=()=>{
          if (eitherIds(text)) originalIds={query,partial:prefixes.checked,target:text,rest:list?.rest};
          search.value=text;
          if (changes.wholeWord) whole.checked=true;
          if (changes.numberPrefixes!==undefined) prefixes.checked=changes.numberPrefixes;
          if (changes.matchIn) match.value=changes.matchIn;
          search.oninput();
          search.focus();
        };
        suggestions.append(action);
      }
      const list=options.flags.sameRow && projectRecordList(query);
      function revise(text) {
        search.value=text;
        search.oninput();
        search.focus();
      }
      if (list && !continuation && !append) {
        if (list.reverse) {
          recordAction("Reversed range · Swap bounds to "+list.reverse,()=>revise(list.reverse));
        } else {
          const label=list.rest ? "Limit 16 IDs · Search first batch" : list.range ? "Search range · "+list.ids.length+" IDs" :
            list.ids.length===2 ? "Either ID" : "Any of "+list.ids.length+" IDs";
          const text='"'+list.ids.join('" OR "')+'"';
          if (text.length<=search.maxLength && (list.ids.length>1 || list.rest)) {
            const count=suggestions.childElementCount;
            await suggest(label,text,{sameRow:true,numberPrefixes:false});
            if (ticket!==historyRequest) return;
            if (list.rest && suggestions.childElementCount===count)
              recordAction(label,()=>{ originalIds={query,partial:prefixes.checked,target:text,rest:list.rest};revise(text); });
          }
          if (text.length>search.maxLength) suggestions.append("Split this list into shorter searches. ");
          suggestions.append(list.ids.length+" unique · "+list.ids.join(", "));
          if (list.repeated?.length) recordAction("Remove repeats · "+list.repeated.join(", "),()=>revise(list.ids.join(", ")));
        }
      } else if (options.flags.sameRow && eitherIds(query)) {
        suggestions.replaceChildren();
        if (query===originalIds?.target) {
          if (originalIds.rest) recordAction("Next batch · "+originalIds.rest,()=>revise(originalIds.rest));
          recordAction("Restore original query · “"+originalIds.query+"”",()=>{
            prefixes.checked=originalIds.partial;
            revise(originalIds.query);
          });
        }
        showRecords(!!(result.truncated || continuation || missing.size));
      } else if (!continuation && !append && options.flags.sameRow && !query.includes('"')) {
        const bound=query.replace(/(\S+)\s+(\d+)$/u,'"$1 $2"');
        if (bound!==query) await suggest("Keep "+bound.slice(bound.indexOf('"'))+" together",bound,{sameRow:true,numberPrefixes:false});
        if (ticket!==historyRequest) return;
      }
      if (empty && /\s{2,}/.test(query)) {
        const compact=query.replace(/\s+/g," ");
        await suggest("Use single spaces in “"+compact+"”",compact);
        if (ticket!==historyRequest) return;
      }
      if (empty && match.value==="all" && !options.flags.allWords && /\s/.test(query) && !suggestions.childElementCount) {
        await suggest("Same turn",query,{matchIn:"turn"});
        if (ticket!==historyRequest) return;
      }
      if (empty && !activeSearch && match.value==="all" && !options.flags.sameRow && !options.flags.allWords) {
        const commands=await api.searchProject(project.id,query,scope,undefined,{...flags(),matchIn:"work"});
        if (ticket!==historyRequest) return;
        const hits=navigation.matchCount(commands.rows);
        workOffer.hidden=!hits;
        workOffer.textContent="Recorded commands · "+hits+(commands.truncated ? "+" : "");
        workOffer.onclick=()=>{match.value="work";search.oninput();search.focus();};
      }
      returnExcerpt.hidden=![...chats.querySelectorAll("button[data-key]")].some(row=>row.dataset.key===previousExcerpt);
      if (empty && ["assistant","user"].includes(match.value)) {
        const alternative=match.value==="assistant" ? "user" : "assistant";
        const alternate=await api.searchProject(project.id,query,scope,undefined,{...flags(),matchIn:alternative});
        if (ticket!==historyRequest) return;
        const hits=navigation.matchCount(alternate.rows);
        const recover=by("projectOtherSpeaker");
        recover.hidden=!hits;
        recover.textContent="Search "+(alternative==="assistant" ? "replies" : "my prompts")+" · "+hits+(alternate.truncated ? "+" : "");
        recover.onclick=()=>{match.value=alternative;search.oninput();search.focus();};
      }
      outside.hidden=!empty || !result.outsideTables;
      if (!outside.hidden) {
        status.textContent+=" Same row limits results to tables.";
        outside.textContent="Search outside tables ("+result.outsideTables+")";
        outside.title="Turn off Same row and search all messages with the same terms.";
      }
      archive.hidden=!empty || !!activeSearch;
      allFolders.hidden=!empty || !scope;
      if (activeSearch) status.textContent="Archived · "+status.textContent;
      if (query && count) {
        const titles=results.filter(item=>item.index===undefined).length;
        if (titles) status.textContent+=" · "+titles+(titles===1?" title":" titles")+" · "+
          (count-titles)+((count-titles)===1?" message hit":" message hits");
      }
      if (results.some(hit=>hit.snippet?.splitRows))
        status.textContent+=" · Terms appear in different table rows. Try Same row.";
      if (restore) {
        focusResult(restore);
        restore=undefined;
      }
      if (query && openFirst && document.activeElement === search) {
        const first=chats.querySelector("button[data-chat]:enabled");
        if (openFirst.openInTab) first?.openInTab();
        else first?.click();
      }
    } catch (error) {
      if (ticket === historyRequest) status.textContent = error.message || "Could not load project conversations.";
    } finally {
      if (pendingSearch?.ticket === ticket) pendingSearch = undefined;
      if (ticket === historyRequest) {
        openFirst = false;
        more.removeAttribute("aria-disabled");
        if (navigation.current()) navigation.updateSearchNavigation();
      }
    }
  }
  allFolders.onclick=()=>{
    searchScope.value="";
    searchScope.onchange();
    search.focus();
  };
  source.onchange=()=>{
    if (source.value==="archived") {
      activeSearch={query:search.value,scope:searchScope.value,flags:flags()};
      if (match.value==="work") match.value="all";
    }
    else activeSearch=undefined;
    search.oninput();
  };
  archive.onclick=()=>{
    activeSearch={query:search.value,scope:searchScope.value,flags:flags()};
    if (match.value==="work") match.value="all";
    search.oninput();
    search.focus();
  };
  archiveBack.onclick=()=>{
    if (!activeSearch) return;
    search.value=activeSearch.query;
    searchScope.value=activeSearch.scope;
    match.value=activeSearch.flags.matchIn || "all";
    whole.checked=activeSearch.flags.wholeWord;
    words.checked=activeSearch.flags.allWords;
    sameRow.checked=!!activeSearch.flags.sameRow;
    prefixes.checked=!!activeSearch.flags.numberPrefixes;
    activeSearch=undefined;
    search.oninput();
    search.focus();
  };
  search.oninput = () => {
    inputOrder=false;
    positions.clear();
    if (!search.value.trim()) activeSearch=undefined;
    resetChoices();
    navigation.clear();
    restore=undefined;
    if (!search.value.trim() && leaveSource()) return;
    more.hidden = true; continuation = undefined;
    ++historyRequest;
    openFirst = false;
    summary.hidden=true;
    clearTimeout(searchTimer);
    cancelSearch();
    chats.replaceChildren();
    status.textContent = search.value.trim() ? "Searching…" : "";
    searchTimer = setTimeout(refreshHistory,140);
  };
  match.onchange=whole.onchange=prefixes.onchange=sameRow.onchange=search.oninput;
  words.onchange=()=>{sameRow.checked=false;search.oninput();};
  searchScope.onchange = () => {
    positions.clear();
    navigation.clear();
    restore=undefined;
    cancelSearch();
    openFirst = false;
    chats.replaceChildren();
    status.textContent = search.value.trim() ? "Searching…" : "Loading conversations…";
    void refreshHistory();
  };
  by("projectContents").addEventListener("keydown",event => {
    if (event.isComposing || !search.value.trim() || (event.target !== search && event.target !== more && !chats.contains(event.target))) return;
    const buttons = [...chats.querySelectorAll("button[data-chat]:enabled")].filter(button=>!button.closest("details:not([open])"));
    if (!more.hidden) buttons.push(more);
    const index = buttons.indexOf(event.target);
    const group=event.target.closest(".project-match-group");
    const details=group?.querySelector("details");
    if (details && (event.key==="ArrowRight" || event.key==="ArrowLeft")) {
      const expand=event.key==="ArrowRight";
      if (expand && details.open) {event.preventDefault();return;}
      if (!expand && event.target.closest("details")) group.querySelector("button[data-chat]").focus();
      details.open=expand;
      if (expand) details.querySelector("button[data-chat]")?.focus();
    } else if (event.key === "Enter" && event.target === search) {
      const openInTab=event.ctrlKey || event.metaKey;
      if (buttons.length) {
        if (openInTab) buttons[0].openInTab?.();
        else buttons[0].click();
      } else if (searchTimer || pendingSearch) openFirst = {openInTab};
    } else if (event.key === "ArrowDown" && buttons.length) buttons[Math.min(index+1,buttons.length-1)].focus();
    else if (event.key === "ArrowUp" && index >= 0) (buttons[index-1] || search).focus();
    else return;
    event.preventDefault();
  });
  function setSetup(message) {
    setup=message;
    const items = message.projects || [];
    search.dataset.activeProject=items.find(item=>item.id===message.projectId)?.name || "";
    const previousId = project?.id;
    project = items.find(item => item.id === (sourceProject || detail.dataset.projectId || message.projectId));
    workspace = project?.id===message.projectId ? message.workspace : project?.lastFolder;
    by("projectEmpty").hidden = items.length > 0;
    by("projectEmpty").onclick=()=>by("newProject").click();
    if (previousId !== project?.id) missing.clear();
    if (!detail.hidden) {
      if (!project) closeDetail();
      else by("projectDetailTitle").textContent = project.name;
    }
    by("projectChatScope").hidden = !chatRoots.length || project?.id!==message.projectId;
    renderFolders();
    if (previousId !== project?.id) {
      activeSearch=undefined;
      by("projectChatActionStatus").textContent = "";
      search.value = "";
      prefixes.checked=sameRow.checked=false;
      resetChoices();
      searchScope.replaceChildren(new Option("All project folders",""));
      by("projectSearchLocation").hidden = true;
      openFirst = false;
      chats.replaceChildren();
      status.textContent = project ? "Loading conversations…" : "";
    }
    void refreshHistory();
  }
  by("newProject").onclick = () => {
    if (running) return;
    showProjects();
    if (dialog.open) return;
    name.value = "";
    by("newProjectChoose").disabled = true;
    dialog.showModal();
    name.focus();
  };
  name.oninput = () => { by("newProjectChoose").disabled = !name.value.trim(); };
  by("newProjectCancel").onclick = () => dialog.close();
  by("newProjectForm").onsubmit = event => {
    event.preventDefault();
    if (!name.value.trim() || running) return;
    dialog.close();
    closeDetail();
    api.postMessage({type:"createProject",name:name.value.trim()});
  };
  by("projectAddFolder").onclick = () => api.postMessage({type:"addProjectFolder",id:project.id});
  undoFolder.onclick = () => {
    if (!running && project?.removedFolder) api.postMessage({type:"undoProjectFolderRemoval",id:project.id,token:project.removedFolder.token});
  };


  const explicitReads=new Set();
  function showReadFolders() {
    const shared=by("projectSharedParent"), parentFolder=parentPath(primary.value);
    const common=parentFolder && availableFolders.every(path=>parentPath(path)===parentFolder);
    shared.hidden=!common;
    shared.textContent=common ? parentFolder : "";
    shared.title=parentFolder;
    const primaryParent=by("projectPrimaryParent");
    primaryParent.textContent=primary.value;
    primaryParent.title=primary.value;
    primary.title=primary.value;
    for (const label of choices.querySelectorAll("label")) label.remove();
    for (const path of availableFolders.filter(path => path !== primary.value)) {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox";
      input.value = path;
      input.checked=explicitReads.has(path);
      input.setAttribute("aria-label",path);
      label.title=path;
      const name=document.createElement("strong"), parent=document.createElement("small");
      name.textContent=folderName(path);
      parent.className="scope-parent";
      parent.textContent=path;
      input.setAttribute("aria-description",path);
      label.append(input,name,parent);
      choices.append(label);
    }
    choices.onchange();
  }
  const readFolders=()=>Array.from(choices.querySelectorAll(":checked"),input=>input.value);
  choices.onchange=event=>{
    if (event) {
      const input=event.target;
      if (input.checked) explicitReads.add(input.value);
      else explicitReads.delete(input.value);
    }
    const reads=readFolders(), count=reads.length;
    by("projectScopePreview").textContent="Write · "+folderLabel(primary.value,availableFolders)+"   /   Read · "+(reads.map(path=>folderLabel(path,availableFolders)).join(", ") || "None");
    by("projectScopePreview").hidden=!count;
    by("projectScopeCount").textContent=count ? count+" read folder"+(count===1 ? "" : "s")+" selected" :
      "Choose at least one folder.";
    by("startMultiChat").disabled=!primary.value || !count;
  };
  primary.onchange=showReadFolders;
  function parentPath(path) {
    const base=path.replace(/[\\/]+$/,"");
    const end=Math.max(base.lastIndexOf("/"),base.lastIndexOf("\\"));
    if (end<0) return "";
    return end===2 && /^[A-Za-z]:/.test(base) ? base.slice(0,3) : base.slice(0,end) || base[0];
  }
  function setFolderChoices(available,selected) {
    primary.replaceChildren(...available.map(path=>{
      const name=folderName(path);
      const duplicate=available.some(other=>other!==path && folderName(other)===name);
      return new Option(duplicate ? name+" · "+parentPath(path) : name,path);
    }));
    primary.value=available.includes(selected) ? selected : available[0] || "";
    showReadFolders();
  }
  let multiTarget, availableFolders = [];
  function openMulti(item, unavailable) {
    availableFolders=item.folders.filter(path=>!unavailable.includes(path));
    if (availableFolders.length<2) return;
    multiTarget=item.id;
    explicitReads.clear();
    const preferred=item.id===setup.projectId ? setup.workspace : item.lastFolder;
    setFolderChoices(availableFolders,availableFolders.includes(preferred) ? preferred : availableFolders[0]);
    multiDialog.returnValue = "";
    multiDialog.showModal();
  }
  multiDialog.addEventListener("close",() => {
    if (multiDialog.returnValue === "start" && multiTarget)
      startProjectDraft({id:multiTarget,folder:primary.value,readFolders:readFolders()},openChat);
    multiTarget=undefined;
  });

  function origin(id) {
    return by("sideGroups").querySelector('[data-project-menu="'+CSS.escape(id)+'"]') || by("newProject");
  }
  function closeDetail(restoreFocus=false) {
    if (detail.hidden) return;
    const id=detail.dataset.projectId;
    showFilters(false);
    detail.hidden=true;
    delete detail.dataset.projectId;
    visible=false;
    if (!navigation.current()) {
      sourceProject=undefined;
      setSetup(setup);
    }
    if (restoreFocus) origin(id).focus();
  }
  function inspect(id,kind,focus=true) {
    if (!setup?.projects.some(item=>item.id===id)) return;
    if (focus) navigation.clear();
    sourceProject=undefined;
    detail.dataset.projectId=id;
    for (const [tab,value] of detailTabs) {
      tab.setAttribute("aria-selected",String(value===kind));
      tab.tabIndex=value===kind ? 0 : -1;
    }
    by("projectFolderDetail").hidden=kind!=="folders";
    by("projectSearchDetail").hidden=kind!=="search";
    detail.hidden=false;
    visible=true;
    setSetup(setup);
    if (focus) {
      detail.scrollIntoView({block:"start"});
      (kind==="folders" ? by("projectAddFolder") : search).focus({preventScroll:true});
    }
  }
  const detailTabs=[[by("projectFolderTab"),"folders"],[by("projectSearchTab"),"search"]];
  for (const [tab,kind] of detailTabs) {
    tab.onclick=()=>inspect(detail.dataset.projectId,kind);
    tab.onkeydown=event=>{
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      const [next,value]=event.key==="Home" ? detailTabs[0] : event.key==="End" ? detailTabs[1] :
        detailTabs.find(([button])=>button!==tab);
      inspect(detail.dataset.projectId,value);
      next.focus();
    };
  }
  function chatFolder(item,unavailable) {
    const preferred=item.id===setup.projectId ? setup.workspace : item.lastFolder;
    const available=item.folders.filter(folder=>!unavailable.includes(folder));
    return available.includes(preferred) ? preferred : available[0];
  }
  function newChat(item,unavailable) {
    startProjectDraft({id:item.id,folder:chatFolder(item,unavailable)},openChat);
  }
  by("projectNewChat").onclick=()=>newChat(project,[...missing]);
  by("projectMultiChat").onclick=()=>openMulti(project,[...missing]);
  by("closeProjectDetail").onclick=()=>closeDetail(true);
  document.addEventListener("search-current-project",()=>{
    const open=id=>{showProjects();inspect(id,"search");};
    const items=setup?.projects || [];
    if (items.some(item=>item.id===setup.projectId)) return open(setup.projectId);
    const picker=document.createElement("dialog"), heading=document.createElement("h2");
    heading.textContent="Choose a project to search";
    picker.setAttribute("aria-label",heading.textContent);
    picker.append(heading,items.length?"Search conversations in its folders.":"Create a project to search across its folders.");
    for (const item of [...items,null]) {
      const button=document.createElement("button");
      button.textContent=item?.name || "Cancel";
      button.onclick=()=>{picker.close();if (item) open(item.id);};
      picker.append(document.createElement("br"),button);
    }
    picker.onclose=()=>picker.remove();
    document.body.append(picker);picker.showModal();
  });

  const menu=by("projectRowMenu");
  let menuTarget;
  function updateAvailability(id,unavailable) {
    const menuOpen=menu.matches(":popover-open") && menuTarget?.id===id;
    const choosing=multiDialog.open && multiTarget===id;
    if (!menuOpen && !choosing) return;
    const item=setup.projects.find(row=>row.id===id);
    if (!item) return;
    const available=item.folders.filter(path=>!unavailable.includes(path));
    if (choosing && (available.length!==availableFolders.length || available.some((path,i)=>path!==availableFolders[i]))) {
      availableFolders=available;
      if (available.length<2) multiDialog.close("cancel");
      else setFolderChoices(available,primary.value);
    }
    if (menuOpen) configureMenu(item,unavailable);
  }
  function configureMenu(item,unavailable) {
    menuTarget.unavailable=unavailable;
    const count=item.folders.filter(path=>!unavailable.includes(path)).length;
    for (const action of menu.querySelectorAll("[data-command]")) {
      const command=action.dataset.command;
      action.hidden=command==="multi" && item.folders.length<2;
      action.disabled=(command==="multi" && count<2) || (command==="chat" && !count) ||
        (command==="open" && running);
    }
  }
  // A project row can be rebuilt while its native popover is still open.
  // Position against the current trigger instead of relying on an implicit CSS anchor.
  function positionProjectMenu() {
    if (!menu.matches(":popover-open")) return;
    if (!menuTarget.trigger.isConnected) menuTarget.trigger=origin(menuTarget.id);
    const trigger=menuTarget.trigger;
    const rect=trigger.getBoundingClientRect();
    if (!rect.width || trigger===by("newProject") || rect.bottom<0 || rect.top>innerHeight) {
      menu.hidePopover();
      return;
    }
    trigger.setAttribute("aria-expanded","true");
    const gap=5, edge=8, {offsetWidth:w,offsetHeight:h}=menu;
    const below=rect.bottom+gap;
    const top=below+h<=innerHeight-edge ? below : rect.top-h-gap>=edge ? rect.top-h-gap : rect.top;
    const beside=rect.right+gap+w<=innerWidth-edge ? rect.right+gap : rect.left-w-gap;
    const left=top===rect.top ? beside : rect.right-w;
    menu.style.left=Math.max(edge,Math.min(left,innerWidth-w-edge))+"px";
    menu.style.top=Math.max(edge,Math.min(top,innerHeight-h-edge))+"px";
  }
  const menuSize=new ResizeObserver(()=>{
    // Growing search results can push the active row entirely out of view.
    if (menu.matches(":popover-open")) origin(menuTarget.id).scrollIntoView({block:"nearest",inline:"nearest"});
    positionProjectMenu();
  });
  function showMenu(id,trigger,unavailable=[]) {
    const item=setup?.projects.find(row=>row.id===id);
    if (!item) return;
    if (menu.matches(":popover-open")) menu.hidePopover();
    menuTarget={id,trigger};
    configureMenu(item,unavailable);
    by("projectMenuName").textContent=item.name;
    menu.setAttribute("aria-label","Actions for project "+item.name);
    trigger.setAttribute("aria-expanded","true");
    menu.showPopover({source:trigger});
    positionProjectMenu();
    menuSize.observe(menu);
    // Search results and sidebar sections can move the trigger without scrolling.
    menuSize.observe(detail);
    menuSize.observe(by("sideSavedViews"));
    window.addEventListener("resize",positionProjectMenu);
    pane.addEventListener("scroll",positionProjectMenu);
    menu.querySelector("button:enabled:not([hidden])").focus();
  }
  menu.addEventListener("beforetoggle",event=>{
    if (event.newState!=="closed") return;
    menuSize.disconnect();
    window.removeEventListener("resize",positionProjectMenu);
    pane.removeEventListener("scroll",positionProjectMenu);
    menuTarget?.trigger.setAttribute("aria-expanded","false");
  });
  menu.onkeydown=event=>{
    const commands=[...menu.querySelectorAll("button:enabled:not([hidden])")];
    const index=commands.indexOf(document.activeElement);
    if (event.key==="Escape") {
      menu.hidePopover();
      menuTarget.trigger.focus();
    } else if (event.key==="ArrowDown") commands[(index+1)%commands.length].focus();
    else if (event.key==="ArrowUp") commands[(index+commands.length-1)%commands.length].focus();
    else if (event.key==="Home") commands[0].focus();
    else if (event.key==="End") commands.at(-1).focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  menu.onclick=event=>{
    const command=event.target.closest("[data-command]")?.dataset.command;
    if (!command || !menuTarget) return;
    const {id,trigger,unavailable}=menuTarget;
    const item=setup.projects.find(row=>row.id===id);
    menu.hidePopover();
    trigger.focus({preventScroll:true});
    if (!item) return;
    if (command==="open") api.postMessage({type:"openProject",id:item.id});
    else if (command==="chat") newChat(item,unavailable);
    else if (command==="multi") openMulti(item,unavailable);
    else if (command==="rename") openRename({projectId:item.id},item.name,()=>origin(item.id));
    else inspect(item.id,command);
  };
  api.onMessage(message => {
    if (message.type === "clear" || message.type === "workflowState") {
      chatRoots = message.state?.projectRoots || [];
      by("projectChatScope").hidden = !chatRoots.length || project?.id!==setup?.projectId;
      by("projectChatScope").textContent = chatRoots.length ? "This chat can also read " + chatRoots.join(", ") : "";
    }
    if (message.type === "desktopSetup") setSetup(message);
    if (message.type === "sidebarHistoryChanged" && project) void refreshHistory();
    if (message.type === "ready" || message.type === "clear" || message.type === "resumed") {
      // The ready event follows resumed and belongs to the same journal. It
      // must not replace the search with the journal owner's project history.
      if (message.type==="ready" && sourceProject && message.sessionId===sessionId) return;
      sessionId = message.sessionId;
      if (message.searchContext?.projectId) return;
      if (leaveSource()) return;
      void refreshHistory();
    }
    if (message.type === "running" || message.type === "finished" || (message.type === "error" && !message.background)) {
      running = message.type === "running";
      if (menu.matches(":popover-open")) updateAvailability(menuTarget.id,menuTarget.unavailable);
      by("newProject").disabled=running;
      by("projectAddFolder").disabled=running;
      renderFolders();
    }
  });
  window.addEventListener("focus",() => void refreshHistory());
  return {
    openHit,remember,resume,back,inspect,showMenu,updateAvailability,closeDetail,
    orderedRecords,
    ordering:()=>inputOrder ? "Input order" : numberQuery() && sort.value==="exact" ? "Exact numbers first" : "Newest first",
    messages:()=>results.map(hit=>({group:hit,hit})),
    get continuation(){ return continuation; },
    get pending(){ return !!pendingSearch; },
    loadMore:()=>refreshHistory(true),
    setVisible(next) {
      if (visible === next) return;
      visible = next;
      if (visible && sourceProject && search.value.trim()) return;
      if (!visible && !navigation.current() && leaveSource()) return;
      void refreshHistory();
    }
  };
}
