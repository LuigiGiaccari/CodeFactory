(() => {
  const by = id => document.getElementById(id);
  const settings = by("settingsDialog");
  by("settingsToggle").addEventListener("click", () => settings.showModal());
  by("setup").addEventListener("click", () => settings.close());
  const api = window.codefactory;
  const workspaceMenu = by("workspaceMenuToggle");
  by("welcomeWorkspace").onclick = () => api.postMessage({type:"chooseWorkspace"});
  by("welcomeProfile").onclick = () => api.postMessage({type:"setup"});
  api.onMessage(message => {
    if (message.type !== "desktopSetup") return;
    by("activeProfile").textContent = message.profileName || "None selected";
    by("welcomeProfile").hidden = !!message.profileName;
    by("welcomeWorkspace").hidden = !!message.workspace;
    by("setupActions").hidden = !!(message.profileName && message.workspace);
    workspaceMenu.title = message.activePath || "Choose workspace";
    by("sideFileWorkspace").title = message.activePath || "";
    const list = by("recentWorkspaces");
    list.replaceChildren();
    for (const dir of message.recentWorkspaces) {
      const item = document.createElement("button");
      item.type = "button";
      item.title = dir.path;
      const name = document.createElement("strong");
      name.textContent = dir.name;
      const parent = document.createElement("small");
      parent.textContent = dir.parent;
      item.append(name,parent);
      if (dir.path === message.workspace) item.setAttribute("aria-current","true");
      item.onclick = () => api.postMessage({type:"chooseWorkspace",recent:dir.path});
      list.append(item);
    }
  });

  // Return focus to the disclosure before the action opens a dialog or native
  // file picker. Its own close action can then restore focus to a visible button.
  for (const id of ["toolsToggle", "attachToggle", "workspaceMenuToggle"]) {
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
  by("prompt").addEventListener("keydown", event => {
    if (event.key !== "Enter" || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) send.click();
  });
  let lastFocused;
  document.addEventListener("focusin", event => { lastFocused = event.target; });
  function updateComposer() {
    // The shared conversation controller owns the running state, including
    // immediate submit, cancellation, and recovery after a failed request.
    const running = !stop.disabled;
    send.hidden = running;
    stop.hidden = !running;
    attach.disabled = running;
    workspaceMenu.disabled = running;
    if (running && workspaceMenu.popoverTargetElement.matches(":popover-open"))
      workspaceMenu.popoverTargetElement.hidePopover();
    if (running && attach.popoverTargetElement.matches(":popover-open"))
      attach.popoverTargetElement.hidePopover();
    const previous = running ? send : stop;
    if (document.activeElement === document.body && lastFocused === previous)
      (running ? stop : send).focus({ preventScroll: true });
  }
  new MutationObserver(updateComposer).observe(stop, { attributes: true, attributeFilter: ["disabled"] });
  updateComposer();
})();
