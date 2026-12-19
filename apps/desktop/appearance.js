let theme = window.codefactory.initialTheme;
document.documentElement.dataset.theme = theme;
document.addEventListener("DOMContentLoaded", () => {
const label = document.createElement("label");
label.id = "theme-label";
label.append("Theme");
const control = document.createElement("select");
control.id = "theme";
control.add(new Option("Dark", "dark"));
control.add(new Option("Light", "light"));
control.value = theme;
label.append(control);
document.querySelector("header").append(label);
const updateButton = document.createElement("button");
updateButton.type = "button";
updateButton.id = "desktop-update";
updateButton.hidden = true;
const updateStatus = document.createElement("span");
updateStatus.id = "desktop-update-status";
updateStatus.setAttribute("role", "status");
document.querySelector("header").append(updateButton, updateStatus);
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
control.addEventListener("change", async () => {
  control.disabled = true;
  try {
    await window.codefactory.setTheme(control.value);
    theme=control.value;
    document.documentElement.dataset.theme=theme;
  }
  catch {
    control.value = theme;
    document.querySelector("#status").textContent = "Could not save your theme preference.";
  } finally { control.disabled = false; }
});
});
