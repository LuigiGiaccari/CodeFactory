// Use the original row's navigation request for every gesture. In particular,
// a match within a conversation carries a message index and search context.
function bindConversationLink(button,open) {
  button.type = "button";
  button.setAttribute("aria-keyshortcuts","Control+Enter");
  button.openInTab = () => open(true);
  button.onclick = event => open(event.ctrlKey || event.metaKey);
  button.onmousedown = event => {
    if (event.button === 1) event.preventDefault(); // Avoid middle-button autoscroll.
  };
  button.onauxclick = event => {
    if (event.button === 1) button.openInTab();
  };
  button.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (!event.repeat) button.openInTab();
  };
  return button;
}

function createConversationMenu({by,api,workspace,hierarchy,openName,errorText}) {
  const sidebar = by("workspaceSidebar"), menu = by("sideRowMenu");
  const root = by("sideMenuRoot"), choices = by("sideMenuChoices"), share = by("sideShareDialog");
  let current, shareTarget, parentItem;

  function triggerFor(key) {
    return sidebar.querySelector('[data-action-key="'+CSS.escape(key)+'"]');
  }
  function label(control,name) {
    control.title = name;
    control.setAttribute("aria-label",name);
  }
  function pinAction(session) {
    return session.pinned ? "unpin" : "pin";
  }
  async function organize({target,status,session},options) {
    if (options.action==="moveSection") return hierarchy().moveSection([{target,session}],options.section);
    try {
      const notice = await api.organizeConversation({...target,...options});
      if (notice) {
        status.textContent=notice;
        status.removeAttribute("title");
        if (options.action==="copy" || options.action==="copyLink" || options.action==="exportLink") {
          const label=document.createElement("span");
          label.textContent=" · "+(session.title || "Untitled conversation");
          label.tabIndex=0;
          status.title=label.title=notice+label.textContent;
          const message=document.createElement("span");
          message.textContent=notice;
          status.replaceChildren(message,label);
        }
      }
    } catch (error) { status.textContent = errorText(error); }
  }
  function controls(session,source="local") {
    const {sessionId,folder,treeId} = session;
    const target = source === "local" ? {sessionId,workspaceKey:workspace()} :
      {sessionId,projectId:session.projectId ?? null,folder,treeId};
    const group = document.createElement("span");
    group.className = "side-row-tools";
    const pin = document.createElement("button"), more = document.createElement("button");
    pin.type = more.type = "button";
    pin.className = "side-quick-pin";
    pin.append(sidebarGlyph("icon-pin"));
    more.className = "side-more-actions";
    more.textContent = "⋯";
    const key = JSON.stringify([source,target,session.index]);
    more.dataset.actionKey = key;
    if (source === "local") more.dataset.actionsFor = sessionId;
    more.setAttribute("aria-haspopup","menu");
    more.setAttribute("aria-controls",menu.id);
    more.setAttribute("aria-expanded","false");
    more.chatAction = {target,key,source,status:by(source === "project" ? "projectChatActionStatus" : "sideOrganizeStatus")};
    more.onclick = () => {
      if (menu.matches(":popover-open") && current.key === key) close();
      else open(more);
    };
    pin.onclick = async () => {
      if (pin.disabled) return;
      pin.disabled = true;
      try { await organize(more.chatAction,{action:pinAction(more.chatAction.session)}); }
      finally { pin.disabled = false; }
    };
    group.append(pin,more);
    update(group,session);
    return group;
  }
  function update(group,session) {
    const pin = group.firstElementChild, more = group.lastElementChild;
    const entry = more.chatAction, name = session.title || "Untitled conversation";
    entry.session = session;
    pin.setAttribute("aria-pressed",String(!!session.pinned));
    label(pin,(session.pinned ? "Unpin " : "Pin ")+name);
    label(more,(entry.source === "active" ? "Actions for active conversation " : "Actions for ")+name);
    if (current?.key === entry.key && menu.matches(":popover-open")) {
      more.setAttribute("aria-expanded","true");
      current.session = session;
      updateMenu();
    }
  }
  for (const item of root.querySelectorAll("button")) {
    const caption = document.createElement("span");
    caption.textContent = item.textContent;
    item.replaceChildren(sidebarGlyph("icon-"+item.dataset.icon),caption);
    if (item.hasAttribute("aria-keyshortcuts")) {
      const shortcut = document.createElement("kbd");
      shortcut.textContent = item.getAttribute("aria-keyshortcuts");
      shortcut.setAttribute("aria-hidden","true");
      item.append(shortcut);
    } else if (item.getAttribute("aria-haspopup") === "menu") {
      item.setAttribute("aria-controls",choices.id);
      item.setAttribute("aria-expanded","false");
      item.append(sidebarGlyph("icon-chevron-down"));
    }
  }
  function updateMenu() {
    const {session,target} = current;
    const heading = by("sideMenuTarget");
    heading.textContent = heading.title = session.title || "Untitled conversation";
    const result = target.workspaceKey ? hierarchy().status(session.sessionId) : session;
    current.reviewed = !!result?.reviewed;
    current.reviewRevision = result && (!result.status || result.status === "Open") &&
      ["complete","cancelled","failed"].includes(result.outcome) ? result.updatedAt : undefined;
    by("sidePreviewResultAction").hidden = current.source !== "attention" || !!session.windowId || !current.reviewRevision;
    by("sideReviewAction").hidden = !current.reviewRevision;
    by("sideReviewAction").querySelector("span").textContent = current.reviewed ? "Return to review" : "Mark reviewed";
    by("sidePinAction").querySelector("span").textContent = session.pinned ? "Unpin" : "Pin";
    by("sideReadAction").querySelector("span").textContent = session.unread ? "Mark as read" : "Mark as unread";
  }
  function position() {
    if (!menu.matches(":popover-open")) return;
    const bounds = triggerFor(current.key)?.getBoundingClientRect();
    if (!bounds) { menu.hidePopover(); return; }
    const inset=14, edge=sidebar.getBoundingClientRect().right+4;
    const x = edge+menu.offsetWidth <= innerWidth-inset ? edge : current.point?.x ?? bounds.right - menu.offsetWidth;
    const y = current.point?.y ?? (bounds.bottom + 3 + menu.offsetHeight <= innerHeight ? bounds.bottom + 3 : bounds.top - menu.offsetHeight - 3);
    menu.style.left = Math.max(inset,Math.min(x,innerWidth-menu.offsetWidth-inset))+"px";
    menu.style.top = Math.max(inset,Math.min(y,innerHeight-menu.offsetHeight-inset))+"px";
  }
  function showRoot() {
    root.hidden = false;
    choices.hidden = true;
    menu.setAttribute("aria-label","Conversation actions");
    parentItem?.setAttribute("aria-expanded","false");
    menu.scrollTop = 0;
  }
  function open(trigger,point,source) {
    if (menu.matches(":popover-open")) menu.hidePopover();
    const row = trigger.closest(".side-match-group") || trigger.closest("li");
    const openInTab = source?.closest("button")?.openInTab ||
      row?.querySelector('button[aria-keyshortcuts~="Control+Enter"]')?.openInTab;
    current = {...trigger.chatAction,point,openInTab};
    const groupOpen=!!openInTab && (innerHeight<680 || (point?.y ?? row?.getBoundingClientRect().top)>innerHeight-500);
    by("sideOpenAction").hidden = !groupOpen;
    by("sideTabAction").hidden = !openInTab || groupOpen;
    by("sideWindowAction").hidden = groupOpen;
    current.status.textContent = "";
    showRoot();
    updateMenu();
    trigger.setAttribute("aria-expanded","true");
    menu.showPopover({source:trigger});
    position();
    const preview=by("sidePreviewResultAction");
    (preview.hidden ? by("sidePinAction") : preview).focus({preventScroll:true});
  }
  function close() {
    menu.hidePopover();
    triggerFor(current.key)?.focus({preventScroll:true});
  }
  function rowTrigger(element) {
    return element.closest(".side-session-row,.side-scoped-row,#projectChats li,#sideAttentionRows li,.side-match-group")?.querySelector("[data-action-key]");
  }
  sidebar.addEventListener("contextmenu",event => {
    const trigger = rowTrigger(event.target);
    if (!trigger) return;
    event.preventDefault();
    open(trigger,{x:event.clientX,y:event.clientY},event.target);
  });
  sidebar.addEventListener("keydown",event => {
    if (!(event.key === "ContextMenu" || event.shiftKey && event.key === "F10")) return;
    const trigger = rowTrigger(event.target);
    if (!trigger) return;
    event.preventDefault();
    open(trigger,undefined,event.target);
  });
  window.addEventListener("resize",position);
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") triggerFor(current.key)?.setAttribute("aria-expanded","false");
  });
  function run(action,extras) {
    close();
    return organize(current,{action,...extras});
  }
  function editName(section) {
    const {key,target,session} = current;
    close();
    openName(target,section ? "" : session.title,() => triggerFor(key),section,session);
  }
  function submenu(item,options) {
    parentItem = item;
    const back = document.createElement("button");
    back.type = "button";
    back.setAttribute("role","menuitem");
    back.setAttribute("aria-label","Back to conversation actions");
    back.append(sidebarGlyph("icon-back"),item.querySelector("span").textContent);
    back.onclick = () => { showRoot(); position(); item.focus(); };
    choices.replaceChildren(back);
    for (const [title,action,selected,shortcut] of options) {
      if (!action) {
        const heading=document.createElement("div");
        heading.className="side-destination-heading";
        heading.textContent=title;
        choices.append(heading);
        continue;
      }
      const choice = document.createElement("button");
      choice.type = "button";
      choice.setAttribute("role",selected === undefined ? "menuitem" : "menuitemradio");
      if (selected !== undefined) {
        choice.setAttribute("aria-checked",String(selected));
        choice.setAttribute("aria-label",title);
      }
      choice.textContent = title;
      if (shortcut) {
        choice.setAttribute("aria-keyshortcuts",shortcut);
        const key=document.createElement("kbd");
        key.setAttribute("aria-hidden","true");
        key.textContent=shortcut;
        choice.append(key);
      }
      choice.onclick = action;
      choices.append(choice);
    }
    item.setAttribute("aria-expanded","true");
    menu.setAttribute("aria-label",item.querySelector("span").textContent);
    root.hidden = true;
    choices.hidden = false;
    menu.scrollTop = 0;
    position();
    (choices.querySelector("button:not(:first-child)") || back).focus();
  }
  by("sidePinAction").onclick = () => run(pinAction(current.session));
  by("sideNameAction").onclick = () => editName(false);
  by("sideTabAction").onclick = () => {
    close();
    current.openInTab();
  };
  by("sideReadAction").onclick = () => run(current.session.unread ? "markRead" : "markUnread");
  by("sidePreviewResultAction").onclick = () => {
    const {session}=current;
    close();
    void hierarchy().previewResult(session);
  };
  by("sideReviewAction").onclick = async () => {
    const {target,status,session,reviewRevision,reviewed}=current;
    close();
    try { await hierarchy().setReviewed({...target,updatedAt:reviewRevision},session.title,!reviewed); }
    catch (error) { status.textContent=errorText(error); }
  };
  const inspect=entry=>api.organizeConversation({...entry.target,action:"inspectConversation"});
  const from=by("sideShareStart"), to=by("sideShareEnd"), range=by("sideShareRange");
  const shareActions=[["sideShareCopy","copy"],["sideCleanCopy","copy"],["sideShareSave","export"],["sideShareFileLink","exportLink"]];
  function previewShare() {
    const {turns}=shareTarget.preview;
    const start=from.valueAsNumber, end=to.valueAsNumber, invalid=![start,end].every(Number.isSafeInteger) || start<1 || end<start || end>turns.length;
    const section=by("sideSharePreview");
    for (const [id] of shareActions) by(id).disabled=invalid;
    if (invalid) {
      section.textContent="Choose a range from 1 to "+turns.length+".";
      return;
    }
    const label="Turns "+start+"–"+end+" of "+turns.length;
    range.querySelector("summary").textContent="Preview and select · "+label;
    const preview=turns.slice(start-1,Math.min(end,start+11)).map(({prompt,reply},i)=>
      "Turn "+(start+i)+" · "+prompt+(reply ? "\nReply · "+reply : ""));
    section.textContent="Excerpts only · Copy and export include full messages.\n"+preview.join("\n\n")+
      (end-start>=12 ? "\n… "+(end-start-11)+" more selected turns" : "");
  }
  from.oninput=to.oninput=previewShare;
  by("sideShareReset").onclick=()=>{from.value=1;to.value=to.max;previewShare();};
  async function showShare(entry) {
    shareTarget=entry;
    by("sideShareName").textContent=entry.session.title || "Untitled conversation";
    const origin=by("sideShareOrigin");
    origin.textContent="Checking conversation…";
    range.hidden=true;
    range.open=false;
    for (const [id] of shareActions) by(id).disabled=true;
    share.showModal();
    try {
      const preview=await inspect(entry);
      if (entry!==shareTarget || !share.open) return;
      const count=preview.turns.length;
      origin.textContent=[preview.project,count+" turn"+(count===1 ? "" : "s"),preview.turns[0]?.prompt,entry.target.sessionId.slice(0,8)].filter(Boolean).join(" · ");
      if (!count) return;
      entry.preview=preview;
      from.max=to.max=count;
      range.hidden=false;
      by("sideShareReset").click();
    } catch (error) {if (entry===shareTarget) origin.textContent=errorText(error);}
  }
  by("sideShareAction").onclick=()=>{close();void showShare(current);};
  by("sideShareLink").onclick=()=>{share.close();void organize(shareTarget,{action:"copyLink"});};
  for (const [id,action] of shareActions) by(id).onclick=()=>{
    const {revision,turns}=shareTarget.preview;
    const selected=from.valueAsNumber===1 && to.valueAsNumber===turns.length ? undefined :
      {from:from.valueAsNumber,to:to.valueAsNumber,revision};
    share.close();
    void organize(shareTarget,{action,clean:id==="sideCleanCopy",range:selected});
  };
  by("sideCopyAction").onclick = event => submenu(event.currentTarget,[
    ["Conversation as Markdown",() => run("copy")],["Title",() => run("copyTitle")],["Conversation ID",() => run("copyId")],["Conversation link",() => run("copyLink")]
  ]);
  by("sideMoveAction").onclick = event => {
    const {projects,projectId,sections} = hierarchy().destinations();
    const {session,target} = current;
    const owner = Object.hasOwn(target,"projectId") ? target.projectId : projectId;
    const filed = Object.hasOwn(session,"sidebarProjectId") ? session.sidebarProjectId : owner;
    const section = session.section || "";
    const options = [["Projects"],
      ...[{id:null,name:"Standalone chats"},...projects].map(({id,name})=>
        [name,() => run("moveProject",{destinationProjectId:id}),id === filed]),
      ["Custom sections"],
      ["No section",() => run("moveSection",{section:""}),!section],
      ...sections.map(name => [name,() => run("moveSection",{section:name}),name === section]),
      ["New section…",() => editName(true)]];
    submenu(event.currentTarget,options);
  };
  by("sideForkAction").onclick = async event => {
    const entry=current;
    submenu(event.currentTarget,[
    ["From latest message",() => run("forkLatest")],["From an earlier message…",() => run("fork")]
    ]);
    const summary=document.createElement("div");
    summary.className="side-fork-summary";
    summary.setAttribute("role","status");
    choices.append(summary);
    try {
      const {turns}=await inspect(entry);
      if (!summary.isConnected || entry!==current) return;
      if (!turns.length) {summary.textContent="No saved turns.";return;}
      const turn=document.createElement("select"), text=document.createElement("div");
      turn.setAttribute("aria-label","Inspect earlier turns");
      for (let i=turns.length;i>0;i--) turn.add(new Option("Turn "+i+" of "+turns.length,i));
      turn.onkeydown=event=>{if (event.key==="Escape") turn.blur();};
      turn.onchange=()=>{
        const {prompt,reply}=turns[Number(turn.value)-1];
        text.textContent=prompt+(reply ? "\nReply · "+reply : "");
      };
      turn.onchange();
      summary.append(turn,text);
      position();
    } catch (error) {summary.textContent=errorText(error);}
  };
  const openActions=[by("sideTabAction"),by("sideWindowAction")];
  by("sideOpenAction").onclick = event => submenu(event.currentTarget,openActions.map(button=>
    [button.querySelector("span").textContent,()=>button.click(),undefined,button.getAttribute("aria-keyshortcuts")]));
  for (const [id,action] of [["sideReportAction","report"],["sideWindowAction","openWindow"],
    ["sideArchiveAction","archivePrompt"],["sideDeleteAction","deletePrompt"]]) by(id).onclick = async () => {
    if (!["archivePrompt","deletePrompt"].includes(action)) return run(action);
    const entry=current;
    close();
    try {
      const preview=await inspect(entry);
      if (current!==entry) return;
      if (!preview.open) {
        const accepted=await window.confirmSidebarRemoval(preview,entry.session,action==="archivePrompt" ? "archive" : "delete");
        if (!accepted) return;
        return organize(entry,{action,removalDecision:accepted,reviewedRevision:preview.revision});
      }
      return organize(entry,{action});
    } catch (error) {entry.status.textContent=errorText(error);}
  };
  menu.addEventListener("keydown",event => {
    if (event.target.closest(".side-fork-summary") && event.key!=="Escape") return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const items = [...(root.hidden ? choices : root).querySelectorAll("button:not([hidden])")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "Tab") { close(); return; }
    if (event.key === "Escape" || (event.key === "ArrowLeft" && root.hidden)) {
      if (root.hidden) choices.firstElementChild.click();
      else close();
    } else if (event.key === "ArrowRight" && items[index]?.getAttribute("aria-haspopup") === "menu") items[index].click();
    else if (event.key === "Home") items[0].focus();
    else if (event.key === "End") items.at(-1).focus();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index+step+items.length)%items.length].focus();
    } else {
      const key=event.key===" " ? "Space" : event.key.toUpperCase();
      const available=!root.hidden && !by("sideOpenAction").hidden ? items.concat(openActions) : items;
      const shortcut = available.find(item => item.getAttribute("aria-keyshortcuts") === key);
      if (!shortcut) return;
      if (!event.repeat) shortcut.click();
    }
    event.preventDefault();
    event.stopPropagation();
  });
  function reconcile() {
    if (menu.matches(":popover-open") && !triggerFor(current.key)) menu.hidePopover();
  }
  function reset() {
    if (menu.matches(":popover-open")) menu.hidePopover();
    if (share.open) share.close();
  }
  return {controls,update,triggerFor,reconcile,reset,showShare,organize};
}
