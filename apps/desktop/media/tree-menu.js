function trashChanges(before,current) {
  function states({paths,changes}) {
    const rows=new Map(paths.map(path=>[path,[]]));
    for (const {path,kind} of changes) rows.get(path)?.push(kind);
    return new Map([...rows].map(([path,kinds])=>[path,kinds.sort().join(", ")]));
  }
  const old=states(before), now=states(current), changes=[];
  for (const [path,state] of now) {
    if (!old.has(path)) changes.push({path,reason:state ? "Added · "+state : "Added"});
    else if (old.get(path)!==state) changes.push({path,reason:(old.get(path)||"Clean")+" → "+(state||"clean")});
  }
  for (const path of old.keys()) if (!now.has(path)) changes.push({path,reason:"Removed"});
  return changes.sort((a,b)=>Number(b.reason==="Added · untracked")-Number(a.reason==="Added · untracked"));
}
if (typeof module!=="undefined") module.exports={trashChanges};

// The menu has its own target. Opening it must not select a different preview
// or overwrite aria-expanded, which describes the folder's children.
function createTreeMenu(by) {
  const menu = by("treeActions"), title = by("treeTarget"), commands = by("treeCommands");
  const root = by("treeRootActions");
  let trigger, prefix = "", typedAt = 0;
  let resolveChanges;
  const gap = 14;
  const clamp = (v,limit) => Math.max(gap,Math.min(v,limit-gap));

  function close(restore = false) {
    const source = trigger;
    if (menu.matches(":popover-open")) menu.hidePopover();
    if (restore) source?.focus({preventScroll:true});
  }
  menu.addEventListener("beforetoggle", event => {
    if (event.newState !== "closed") return;
    trigger?.classList.remove("tree-target");
    root.setAttribute("aria-expanded","false");
    trigger = undefined;
    resolveChanges = undefined;
    prefix = "";
  });

  function verticalSpace(rect) {
    // Anchor to the row even at high zoom or in a narrow pane. Never use
    // the pointer as a vertical anchor, since it can be inside the filename.
    const pane=by("sideFilesPane").getBoundingClientRect();
    const top=Math.max(gap,pane.top+4), bottom=Math.min(innerHeight-gap,pane.bottom-4);
    const above=rect.top-5, below=rect.bottom+5;
    const inside=Math.max(above-top,bottom-below)>=Math.min(200,menu.scrollHeight+2);
    const upRoom=above-(inside ? top : gap), downRoom=(inside ? bottom : innerHeight-gap)-below;
    return {edge:upRoom>downRoom ? above : below, up:upRoom>downRoom,
      room:Math.floor(Math.max(upRoom,downRoom)),pane};
  }
  function position() {
    if (!trigger) return;
    if (!trigger.getClientRects().length) return close();
    const rect = trigger.getBoundingClientRect();
    const {edge,up,room,pane} = verticalSpace(rect);
    menu.style.maxHeight=room+"px";
    const alignRow=trigger!==root && rect.width>=220 && rect.width<=340;
    menu.style.width=alignRow ? rect.width+"px" : "";
    const w = menu.offsetWidth, h = menu.offsetHeight;
    const y = up ? edge-h : edge;
    const x = trigger===root || alignRow ? rect.right-w : Math.min(pane.right-w-4,Math.max(pane.left+4,rect.left));
    menu.style.left = clamp(x,innerWidth-w)+"px";
    menu.style.top = clamp(y,innerHeight-h)+"px";
    positionSubmenu();
  }
  function positionSubmenu() {
    const bounds=menu.getBoundingClientRect();
    const left=bounds.left>innerWidth-bounds.right;
    commands.toggleAttribute("data-open-left",left);
    const submenu = commands.querySelector(":popover-open");
    if (!submenu) return;
    const rect = submenu.previousElementSibling.getBoundingClientRect();
    if (submenu.id==="treeMenu-paths") {
      const room=left ? rect.left : innerWidth-rect.right;
      submenu.style.maxWidth=Math.min(340,innerWidth-gap*2,Math.max(240,room-gap))+"px";
    }
    const w = submenu.offsetWidth, h = submenu.offsetHeight;
    const x = left ? rect.left-w : rect.right;
    // At very narrow widths overlap the menu, keeping the parent item visible.
    let y = rect.top - gap;
    if (x < gap || x+w+gap > innerWidth) y = rect.bottom + h + gap <= innerHeight ? rect.bottom : rect.top - h;
    submenu.style.left = clamp(x,innerWidth-w)+"px";
    submenu.style.top = clamp(y,innerHeight-h)+"px";
  }
  window.addEventListener("resize",position);
  menu.addEventListener("scroll",positionSubmenu);
  by("sideTree").addEventListener("scroll",() => { if (trigger && trigger !== root) close(); });

  function gitActions(kinds=[]) {
    const items = [];
    if (kinds.includes("staged")) items.push(["stageDiff","View staged diff","staged"]);
    if (kinds.includes("unstaged")) items.push(["workDiff","View unstaged diff","rename"]);
    if (kinds.includes("untracked")) items.push(["newDiff","View untracked file diff","untracked"]);
    return items;
  }
  function open(source,path,directory,groups,run,changes) {
    close();
    trigger = source;
    title.title = path;
    const name = document.createElement("bdi");
    const slash = path.lastIndexOf("/");
    name.textContent = path.slice(slash+1);
    title.replaceChildren(directory ? sidebarGlyph("icon-folder") : fileGlyph(path));
    if (slash > 0) {
      const parent = document.createElement("bdi");
      parent.textContent = path.slice(0,slash)+" /";
      title.append(parent);
    }
    title.append(name);
    commands.replaceChildren();
    function appendItems(container,items) {
      for (const [command,label,icon,{shortcut,disabled,children,tooltip,sample} = {}] of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.tabIndex = -1;
        button.setAttribute("role","menuitem");
        button.dataset.command = command;
        if (tooltip) button.title=tooltip;
        button.disabled = !!disabled;
        const caption = document.createElement("span");
        caption.textContent = label;
        if (sample && container!==commands) {
          button.setAttribute("aria-label",label);
          caption.textContent=command==="relative" ? "Relative" : "Full";
          const path=document.createElement("small");
          // Keep the root and the last two components readable. The actual
          // path remains available to keyboard users and is copied verbatim.
          const parts=sample.split(/(?<=[\\/])/);
          if (parts.length>3) {
            const middle=document.createElement("bdi");
            middle.textContent=parts.slice(1,-2).join("");
            const tail=document.createElement("em");
            tail.textContent=parts.slice(-2).join("");
            path.append(parts[0],middle,tail);
          } else path.textContent=sample;
          button.title=sample;
          button.setAttribute("aria-description",sample);
          caption.append(path);
        }
        button.append(sidebarGlyph("icon-"+icon),caption);
        if (shortcut && !disabled) {
          const key = document.createElement("kbd");
          key.setAttribute("aria-hidden","true");
          key.textContent = shortcut.replace("Control","Ctrl").replace("Delete","Del");
          button.setAttribute("aria-keyshortcuts",shortcut);
          button.append(key);
        }
        container.append(button);
        if (!children) {
          button.onclick = () => { close(true); run(command); };
          continue;
        }
        const submenu = document.createElement("div");
        submenu.id = "treeMenu-"+command;
        submenu.className = "workbench-menu";
        submenu.popover = "auto";
        submenu.setAttribute("role","menu");
        submenu.setAttribute("aria-label",label);
        container.append(submenu);
        appendItems(submenu,children);
        button.append(sidebarGlyph("icon-chevron-down"));
        button.setAttribute("aria-haspopup","menu");
        button.setAttribute("aria-expanded","false");
        button.setAttribute("aria-controls",submenu.id);
        button.popoverTargetElement = submenu;
        submenu.addEventListener("beforetoggle",event=>{
          prefix = "";
          button.setAttribute("aria-expanded",String(event.newState==="open"));
        });
        button.onclick = event => {
          event.preventDefault();
          if (submenu.matches(":popover-open")) return submenu.hidePopover();
          submenu.showPopover({source:button});
          positionSubmenu();
          submenu.querySelector("button:enabled").focus({preventScroll:true});
        };
      }
    }
    for (const [index,group] of groups.entries()) {
      if (commands.childElementCount) commands.append(document.createElement("hr"));
      appendItems(commands,group);
      if (directory || index) continue;
      if (changes !== null) {
        appendItems(commands,gitActions(changes));
        continue;
      }
      // Reserve two rows until Git replies. Never rebuild a focused command
      // or move another action under the pointer while the menu is open.
      const loading = document.createElement("div");
      loading.className = "tree-git-loading";
      loading.setAttribute("role","status");
      loading.textContent = "Checking Git status…";
      commands.append(loading);
      resolveChanges = map => {
        const items = gitActions(map.get(path));
        if (!items.length) { loading.textContent = "No Git actions available"; return; }
        const fragment = document.createDocumentFragment();
        appendItems(fragment,items);
        if (items.length===1) {
          loading.textContent = "Git changes";
          loading.classList.add("single");
          loading.after(fragment);
        } else loading.replaceWith(fragment);
      };
    }
    trigger.classList.add("tree-target");
    if (trigger === root) root.setAttribute("aria-expanded","true");
    trigger.focus({preventScroll:true});
    menu.toggleAttribute("data-compact",!directory);
    menu.style.maxHeight="";
    menu.showPopover({source:trigger});
    // Measure with the current font size and zoom before moving focus. Reserve
    // both Git actions while loading, so a reply cannot change the layout.
    const {room}=verticalSpace(trigger.getBoundingClientRect());
    if (menu.scrollHeight+2>room) menu.setAttribute("data-compact","");
    if (menu.scrollHeight+2>room) {
      const locationItems=groups.flat().filter(([key])=>["reveal","terminal","find"].includes(key));
      if (locationItems.length) {
        const fragment=document.createDocumentFragment();
        appendItems(fragment,[["location","Location","folder",{children:locationItems}]]);
        commands.querySelector('[data-command="reveal"]').before(fragment);
        for (const [key] of locationItems) commands.querySelector(':scope > [data-command="'+key+'"]').remove();
      }
    }
    menu.scrollTop = 0;
    position();
    commands.querySelector("button:enabled").focus({preventScroll:true});
  }

  menu.addEventListener("keydown",event => {
    if (event.isComposing || event.altKey) return;
    const level = document.activeElement.closest('[role="menu"]');
    const container = level === menu ? commands : level;
    const items = [...container.querySelectorAll(":scope > button:enabled")];
    const index = items.indexOf(document.activeElement);
    const key = event.key;
    const modified=event.ctrlKey || event.metaKey;
    const chord=modified ? "Control+"+key.toUpperCase() : key;
    const shortcut=!event.shiftKey && items.find(item=>item.getAttribute("aria-keyshortcuts")===chord);
    if (shortcut) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) shortcut.click();
      return;
    }
    if (modified) return;
    if (key === "Tab") return close(true);
    const flipped=commands.hasAttribute("data-open-left");
    if (level !== menu && (key === "Escape" || key === "ArrowLeft" || (flipped && key === "ArrowRight"))) {
      level.hidePopover();
      level.previousElementSibling.focus();
    } else if ((key === "ArrowRight" || (flipped && key === "ArrowLeft")) && items[index]?.hasAttribute("aria-haspopup")) items[index].click();
    else if (key === "Escape") close(true);
    else if (key === "Home") items[0].focus();
    else if (key === "End") items.at(-1).focus();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      items[(index+step+items.length)%items.length].focus();
    } else if (key.length === 1 && key !== " ") {
      const now = performance.now();
      prefix = (now-typedAt > 700 ? "" : prefix)+key.toLowerCase();
      typedAt = now;
      items.find(item=>item.querySelector("span").textContent.toLowerCase().startsWith(prefix))?.focus();
    } else return;
    event.preventDefault();
  });
  return {open,close,finishChanges(map) {
    resolveChanges?.(map);
    resolveChanges = undefined;
    // The Git summary above the tree can appear after the menu opened.
    // Re-anchor to the moved row, including when its actions were already available.
    if (trigger) position();
  }};
}
