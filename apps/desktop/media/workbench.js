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
