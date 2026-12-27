// The menu has its own target. Opening it must not select a different preview
// or overwrite aria-expanded, which describes the folder's children.
function createTreeMenu(by) {
  const menu = by("treeActions"), title = by("treeTarget"), commands = by("treeCommands");
  const root = by("treeRootActions");
  let trigger, point, prefix = "", typedAt = 0;
  let resolveChanges;
  const gap = 6;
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
    trigger = point = undefined;
    resolveChanges = undefined;
    prefix = "";
  });

  function position() {
    if (!trigger) return;
    if (!trigger.getClientRects().length) return close();
    const rect = trigger.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    // Keep the entire row visible when the tree is docked on either side.
    // In a full-width tree, open beside the pointer, flipping near an edge.
    let x = point?.x ?? rect.left;
    let y = point?.y ?? rect.bottom;
    if (trigger === root) {
      x = rect.right - w;
      y = rect.bottom + gap + h <= innerHeight ? rect.bottom + gap : rect.top - gap - h;
    } else {
      if (rect.right + w + 2*gap <= innerWidth) x = rect.right + gap;
      else if (rect.left >= w + 2*gap) x = rect.left - gap - w;
      else if (!point) x = rect.right - w;
      else if (x + w + gap > innerWidth) x -= w;
      if (y + h + gap > innerHeight && y >= h + gap) y -= h;
    }
    menu.style.left = clamp(x,innerWidth-w)+"px";
    menu.style.top = clamp(y,innerHeight-h)+"px";
    positionSubmenu();
  }
  function positionSubmenu() {
    const submenu = commands.querySelector(":popover-open");
    if (!submenu) return;
    const rect = submenu.previousElementSibling.getBoundingClientRect();
    const w = submenu.offsetWidth, h = submenu.offsetHeight;
    const x = rect.right + w + gap <= innerWidth ? rect.right : rect.left - w;
    // At very narrow widths overlap the menu, keeping the parent item visible.
    let y = rect.top - gap;
    if (x < gap) y = rect.bottom + h + gap <= innerHeight ? rect.bottom : rect.top - h;
    submenu.style.left = clamp(x,innerWidth-w)+"px";
    submenu.style.top = clamp(y,innerHeight-h)+"px";
  }
  window.addEventListener("resize",position);
  menu.addEventListener("scroll",positionSubmenu);
  by("sideTree").addEventListener("scroll",() => { if (trigger && trigger !== root) close(); });

  function gitActions(kinds=[]) {
    const items = [];
    if (kinds.includes("staged")) items.push(["stageDiff","View staged changes","staged"]);
    if (kinds.includes("unstaged")) items.push(["workDiff","View unstaged changes","rename"]);
    if (kinds.includes("untracked")) items.push(["newDiff","View untracked file diff","new-file"]);
    return items;
  }
  function open(source,location,path,directory,groups,run,changes) {
    close();
    trigger = source;
    point = location;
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
      for (const [command,label,icon,{shortcut,disabled,children,tooltip} = {}] of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.tabIndex = -1;
        button.setAttribute("role","menuitem");
        button.dataset.command = command;
        if (tooltip) button.title=tooltip;
        button.disabled = !!disabled;
        const caption = document.createElement("span");
        caption.textContent = label;
        button.append(sidebarGlyph("icon-"+icon),caption);
        if (shortcut) {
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
    menu.showPopover({source:trigger});
    menu.scrollTop = 0;
    position();
    commands.querySelector("button:enabled").focus({preventScroll:true});
  }

  menu.addEventListener("keydown",event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const level = document.activeElement.closest('[role="menu"]');
    const container = level === menu ? commands : level;
    const items = [...container.querySelectorAll(":scope > button:enabled")];
    const index = items.indexOf(document.activeElement);
    const key = event.key;
    if (key === "Tab") return close(true);
    if (level !== menu && (key === "Escape" || key === "ArrowLeft")) {
      level.hidePopover();
      level.previousElementSibling.focus();
    } else if (key === "ArrowRight" && items[index]?.hasAttribute("aria-haspopup")) items[index].click();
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
  }};
}
