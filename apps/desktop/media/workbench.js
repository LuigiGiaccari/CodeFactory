function createAttachmentChips(by, post, review) {
  const list = by("attachment");
  function button(className, label, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.title = label;
    node.setAttribute("aria-label", label);
    node.onclick = action;
    return node;
  }
  function add(item) {
    const chip = document.createElement("li");
    chip.className = "attachment-chip";
    chip.dataset.id = item.id;
    chip.dataset.kind = item.kind;
    const open = button("attachment-open", "Preview " + item.label, () => review(item.id));
    open.setAttribute("aria-haspopup", "dialog");
    const icon = document.createElement("span");
    icon.className = "attachment-symbol";
    icon.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = item.name;
    open.append(icon, name);
    if (item.kind === "selection") {
      const range = document.createElement("span");
      range.className = "attachment-range";
      range.textContent = item.label.slice(item.name.length);
      open.append(range);
    }
    const remove = button("attachment-remove", "Remove " + item.label, () => post("removeAttachment", {id:item.id}));
    chip.append(open, remove);
    list.append(chip);
    if (item.kind === "image") post("attachmentThumbnail", {id:item.id});
  }
  function update(items) {
    const ids = new Set(items.map(item => item.id));
    const previous = [...list.children];
    const focused = previous.findIndex(chip => chip.contains(document.activeElement));
    const visible = new Set();
    for (const chip of previous) {
      if (ids.has(chip.dataset.id)) visible.add(chip.dataset.id);
      else chip.remove();
    }
    for (const item of items) if (!visible.has(item.id)) add(item);
    by("attachmentChips").hidden = !items.length;
    if (focused >= 0 && !previous[focused].isConnected) {
      const next = list.children[Math.min(focused, list.children.length - 1)];
      (next?.querySelector(".attachment-open") || by("prompt")).focus();
    }
  }
  async function thumbnail({id,image,width,height}) {
    const chip = [...list.children].find(node => node.dataset.id === id);
    if (!chip) return;
    // Keep only a small bitmap in the composer. The original remains in the draft for preview and Send.
    const source = new Image();
    source.src = image;
    try { await source.decode(); } catch { return; }
    if (!chip.isConnected) return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 64 / Math.max(width,height));
    canvas.width = Math.max(1,Math.round(width * scale));
    canvas.height = Math.max(1,Math.round(height * scale));
    canvas.getContext("2d").drawImage(source,0,0,canvas.width,canvas.height);
    canvas.className = "attachment-thumbnail";
    canvas.setAttribute("aria-hidden", "true");
    chip.querySelector(".attachment-symbol")?.replaceWith(canvas);
  }
  return {update,thumbnail};
}

(() => {
  const by = id => document.getElementById(id);
  const settings = by("settingsDialog");
  by("settingsToggle").addEventListener("click", () => settings.showModal());
  by("setup").addEventListener("click", () => settings.close());

  // Return focus to the disclosure before the action opens a dialog or native
  // file picker. Its own close action can then restore focus to a visible button.
  for (const id of ["toolsToggle", "attachToggle"]) {
    const trigger = by(id);
    const panel = trigger.popoverTargetElement;
    panel.addEventListener("click", event => {
      if (!event.target.closest("button")) return;
      panel.hidePopover();
      trigger.focus({ preventScroll: true });
    }, { capture: true });
  }

  const send = by("send");
  const stop = by("cancel");
  const attach = by("attachToggle");
  let lastFocused;
  document.addEventListener("focusin", event => { lastFocused = event.target; });
  function updateComposer() {
    // The shared conversation controller owns the running state, including
    // immediate submit, cancellation, and recovery after a failed request.
    const running = !stop.disabled;
    send.hidden = running;
    stop.hidden = !running;
    attach.disabled = running;
    if (running && attach.popoverTargetElement.matches(":popover-open"))
      attach.popoverTargetElement.hidePopover();
    const previous = running ? send : stop;
    if (document.activeElement === document.body && lastFocused === previous)
      (running ? stop : send).focus({ preventScroll: true });
  }
  new MutationObserver(updateComposer).observe(stop, { attributes: true, attributeFilter: ["disabled"] });
  updateComposer();
})();
