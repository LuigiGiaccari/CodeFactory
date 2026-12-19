let theme = window.codefactory.initialTheme;
document.documentElement.dataset.theme = theme;
document.addEventListener("DOMContentLoaded", () => {
  const control = document.getElementById("theme");
  control.value = theme;
  control.addEventListener("change", async () => {
    control.disabled = true;
    try {
      await window.codefactory.setTheme(control.value);
      theme = control.value;
      document.documentElement.dataset.theme = theme;
    } catch {
      control.value = theme;
      document.getElementById("status").textContent = "Could not save your theme preference.";
    } finally {
      control.disabled = false;
    }
  });

  const updateButton = document.getElementById("desktop-update");
  const updateStatus = document.getElementById("desktop-update-status");
  function renderUpdate(state) {
    if (!state) return;
    updateButton.hidden = false;
    const labels = { available: "Install update…", error: "Retry update", downloading: "Preparing update…", scheduled: "Update scheduled" };
    updateButton.textContent = labels[state.phase] || "Check for updates";
    updateButton.disabled = ["checking", "downloading", "scheduled"].includes(state.phase);
    updateStatus.textContent = state.message;
  }
  window.codefactory.onUpdateState(renderUpdate);
  void window.codefactory.updateState().then(renderUpdate);
  updateButton.addEventListener("click", async () => {
    updateButton.disabled = true;
    try { await window.codefactory.checkOrInstallUpdate(); }
    finally { renderUpdate(await window.codefactory.updateState()); }
  });
});
