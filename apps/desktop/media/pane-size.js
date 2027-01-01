function createPaneResizer(updateBrowserBounds) {
  const divider = document.getElementById("sideDivider");
  const sidebar = document.getElementById("workspaceSidebar");
  const minimum = () => {
    if (view === "browser") return 280;
    if (view === "files") return 240;
    // Wide windows include a 52px icon rail alongside the navigation tree.
    return innerWidth >= 1100 ? 256 : 204;
  };
  const chatMinimum = 400;
  const key = () => "codefactory.paneWidth." + view;
  const maximum = () => {
    const drawer = document.getElementById("projectToolDrawer");
    const dockedWidth = getComputedStyle(drawer).gridColumnStart === "drawer" ? drawer.offsetWidth : 0;
    return innerWidth - chatMinimum - document.getElementById("projectToolRail").offsetWidth - dockedWidth;
  };
  let view, drag;

  function apply(width) {
    const style = document.body.style;
    if (Number.isFinite(width)) {
      width = Math.max(minimum(), Math.min(maximum(), Math.round(width)));
      style.setProperty("--side-width", width + "px");
    } else {
      style.removeProperty("--side-width");
      width = Math.round(sidebar.getBoundingClientRect().width);
    }
    divider.setAttribute("aria-valuenow", width);
    divider.setAttribute("aria-valuetext", width + " pixels");
  }

  function restore() {
    if (!view) return;
    divider.setAttribute("aria-valuemin", minimum());
    divider.setAttribute("aria-valuemax", maximum());
    // Search starts at the chat list width until the user resizes it separately.
    const stored = Number(localStorage.getItem(key()) ??
      (view === "chatSearch" ? localStorage.getItem("codefactory.paneWidth.conversations") : null));
    apply(stored > 0 ? stored : undefined);
  }
  function save() {
    localStorage.setItem(key(), divider.getAttribute("aria-valuenow"));
  }
  function endDrag(commit) {
    if (!drag) return;
    const { pointerId } = drag;
    drag = undefined;
    document.body.classList.remove("side-resizing");
    if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
    if (commit) save();
    else restore();
    updateBrowserBounds();
  }
  divider.addEventListener("pointerdown", event => {
    if (!view || drag || event.button !== 0 || !event.isPrimary) return;
    drag = { pointerId: event.pointerId, offset: event.clientX - sidebar.getBoundingClientRect().width };
    divider.focus();
    divider.setPointerCapture(event.pointerId);
    // The native browser surface otherwise receives pointer events outside the divider.
    document.body.classList.add("side-resizing");
    updateBrowserBounds();
    event.preventDefault();
  });
  divider.addEventListener("pointermove", event => {
    if (drag?.pointerId === event.pointerId) apply(event.clientX - drag.offset);
  });
  divider.addEventListener("pointerup", event => {
    if (drag?.pointerId === event.pointerId) {
      apply(event.clientX - drag.offset);
      endDrag(true);
    }
  });
  divider.addEventListener("lostpointercapture", event => {
    if (drag?.pointerId === event.pointerId) endDrag(false);
  });
  divider.addEventListener("pointercancel", event => {
    if (drag?.pointerId === event.pointerId) endDrag(false);
  });
  window.addEventListener("blur", () => endDrag(false));
  divider.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") { endDrag(false); return; }
    if (!view || drag) return;
    const width = Number(divider.getAttribute("aria-valuenow"));
    const targets = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: minimum(), End: maximum() };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    apply(targets[event.key]);
    save();
  });

  window.addEventListener("resize", () => { endDrag(false); restore(); });
  window.addEventListener("storage", event => {
    if (!view || drag) return;
    if (event.key === key() || event.key === null ||
      (view === "chatSearch" && event.key === "codefactory.paneWidth.conversations" && !localStorage.getItem(key()))) restore();
  });
  return function selectPane(name, tab) {
    endDrag(false);
    view = name;
    divider.hidden = !view;
    if (!view) { document.body.style.removeProperty("--side-width"); return; }
    divider.setAttribute("aria-label", tab.title + " pane width");
    divider.setAttribute("aria-controls", tab.getAttribute("aria-controls"));
    restore();
  };
}

// A short window keeps the compact picker. Use the actual pane width here:
// sidebar resizing can change it without a window resize.
function createDiffSplit(pane, divider, shortWindow) {
  const key = "codefactory.changedFilesWidth";
  const min = 224;
  let width = Number(localStorage.getItem(key)) || 276, drag;
  function resize(value = width) {
    const split = pane.parentElement.hasAttribute("data-reading") && pane.clientWidth >= 720 && !shortWindow.matches;
    pane.toggleAttribute("data-split",split);
    divider.hidden = !split;
    if (!split) return;
    const max = pane.clientWidth - 448;
    const pixels = Math.max(min, Math.min(max,Math.round(value)));
    pane.style.setProperty("--changes-width",pixels+"px");
    divider.setAttribute("aria-valuemin",min);
    divider.setAttribute("aria-valuemax",max);
    divider.setAttribute("aria-valuenow",pixels);
    divider.setAttribute("aria-valuetext",pixels+" pixels");
  }
  function save() {
    width = Number(divider.getAttribute("aria-valuenow"));
    localStorage.setItem(key,width);
  }
  divider.onkeydown = event => {
    const value = Number(divider.getAttribute("aria-valuenow"));
    const targets = {ArrowLeft:value-16,ArrowRight:value+16,Home:min,End:Number(divider.getAttribute("aria-valuemax"))};
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    resize(targets[event.key]);
    save();
  };
  divider.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = {id:event.pointerId,x:event.clientX,width:Number(divider.getAttribute("aria-valuenow"))};
    divider.setPointerCapture(event.pointerId);
    divider.focus();
    event.preventDefault();
  };
  divider.onpointermove = event => {
    if (drag?.id === event.pointerId) resize(drag.width + event.clientX - drag.x);
  };
  divider.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    resize(drag.width + event.clientX - drag.x);
    drag = undefined;
    save();
  };
  divider.onlostpointercapture = () => { drag = undefined; resize(); };
  new ResizeObserver(()=>resize()).observe(pane);
  shortWindow.addEventListener("change",()=>resize());
}

function createFileTreeSplit(tree, divider, reader) {
  const pane = tree.parentElement;
  const home = reader.parentElement, next = reader.nextSibling;
  const key = "codefactory.fileTreeHeight";
  let height = Number(localStorage.getItem(key)) || 0;
  let start, scrolledAway=false;
  const show=document.getElementById("sideActiveFile");
  function offscreen() {
    const row=tree.querySelector('[aria-current="true"]');
    if (!row || !tree.clientHeight) return false;
    const item=row.getBoundingClientRect(), box=tree.getBoundingClientRect();
    return item.bottom>box.bottom+1 || item.top<box.top-1;
  }
  show.onclick=()=>reveal();
  tree.addEventListener("scroll",()=>{scrolledAway=offscreen();show.hidden=!scrolledAway;});
  new ResizeObserver(()=>{ if (!scrolledAway) reveal(); else show.hidden=!offscreen(); }).observe(tree);
  function reveal() {
    show.hidden=true;
    scrolledAway=false;
    const row = tree.querySelector('[aria-current="true"]');
    if (!row || !tree.clientHeight) return;
    const item = row.getBoundingClientRect(), box = tree.getBoundingClientRect();
    if (item.bottom > box.bottom) tree.scrollTop += item.bottom-box.bottom;
    else if (item.top < box.top) tree.scrollTop += item.top-box.top;
  }
  function resize(value = height) {
    if (divider.hidden) return;
    const space = pane.clientHeight - (tree.getBoundingClientRect().top - pane.getBoundingClientRect().top);
    const max = Math.max(70, Math.round(space - 174)), min = Math.min(max, 100);
    const pixels = Math.min(max,Math.max(min,Math.round(value || space * .38)));
    tree.style.setProperty("--tree-height",pixels+"px");
    divider.setAttribute("aria-valuemin",min);
    divider.setAttribute("aria-valuemax",max);
    divider.setAttribute("aria-valuenow",pixels);
    divider.setAttribute("aria-valuetext",pixels+" pixels");
    if (!scrolledAway) reveal();
  }
  function save() {
    height = Number(divider.getAttribute("aria-valuenow"));
    localStorage.setItem(key,height);
  }
  divider.onkeydown = event => {
    const value = Number(divider.getAttribute("aria-valuenow"));
    const targets = {ArrowUp:value-16,ArrowDown:value+16,Home:Number(divider.getAttribute("aria-valuemin")),End:Number(divider.getAttribute("aria-valuemax"))};
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    resize(targets[event.key]);
    save();
  };
  divider.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    start = {id:event.pointerId,y:event.clientY,height:tree.offsetHeight};
    divider.setPointerCapture(event.pointerId);
    divider.focus();
    event.preventDefault();
  };
  divider.onpointermove = event => {
    if (start?.id === event.pointerId) resize(start.height + event.clientY - start.y);
  };
  divider.onpointerup = event => {
    if (start?.id !== event.pointerId) return;
    resize(start.height + event.clientY - start.y);
    start = undefined;
    save();
  };
  divider.onlostpointercapture = () => { start = undefined; resize(); };
  new ResizeObserver(()=>resize()).observe(pane);
  return {
    reveal,
    set(docked) {
      if (reader.hasAttribute("data-docked") === docked) return;
      reader.toggleAttribute("data-docked",docked);
      divider.hidden = !docked;
      if (docked) pane.moveBefore(reader,null);
      else home.moveBefore(reader,next);
      resize();
      reveal();
    },
  };
}
