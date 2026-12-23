// The menu has its own target. Opening it must not select a different preview
// or overwrite aria-expanded, which describes the folder's children.
function createTreeMenu(by) {
  const menu = by("treeActions"), title = by("treeTarget"), commands = by("treeCommands");
  const root = by("treeRootActions");
  let trigger, point, prefix = "", typedAt = 0;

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
    prefix = "";
  });

  function position() {
    if (!trigger) return;
    if (!trigger.getClientRects().length) return close();
    const rect = trigger.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight, gap = 6;
    const clamp = (v,limit) => Math.max(gap,Math.min(v,limit-gap));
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
  }
  window.addEventListener("resize",position);
  by("sideTree").addEventListener("scroll",() => { if (trigger && trigger !== root) close(); });

  function open(source,location,path,directory,groups,run) {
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
    for (const group of groups) {
      if (commands.childElementCount) commands.append(document.createElement("hr"));
      for (const [command,label,icon,shortcut,disabled] of group) {
        const button = document.createElement("button");
        button.type = "button";
        button.tabIndex = -1;
        button.setAttribute("role","menuitem");
        button.dataset.command = command;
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
        button.onclick = () => { close(true); run(command); };
        commands.append(button);
      }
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
    const items = [...commands.querySelectorAll("button:enabled")];
    const index = items.indexOf(document.activeElement);
    const key = event.key;
    if (key === "Tab") return close(true);
    if (key === "Escape") close(true);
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
  return {open,close};
}
