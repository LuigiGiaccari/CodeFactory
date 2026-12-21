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
    const stored = Number(localStorage.getItem(key()));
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
    if (view && !drag && (event.key === key() || event.key === null)) restore();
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
