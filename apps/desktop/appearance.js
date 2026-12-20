let theme = window.codefactory.initialTheme;
document.documentElement.dataset.theme = theme;
document.addEventListener("DOMContentLoaded", () => {
  const about = document.getElementById("aboutDialog");
  const {currentVersion, platform} = window.codefactory;
  const commit = about.dataset.commit, suffix = about.dataset.modified === "true" ? " (local changes)" : "";
  const copyStatus = document.getElementById("buildCopyStatus");
  document.getElementById("aboutVersion").textContent = currentVersion;
  document.getElementById("aboutCommit").textContent = commit ? commit.slice(0,12) + suffix : "Unavailable";
  document.getElementById("aboutPlatform").textContent = platform;
  document.getElementById("copyBuildInfo").onclick = async () => {
    try {
      await window.codefactory.copyText(["CodeFactory " + currentVersion, "Source commit: " + (commit || "Unavailable") + suffix, "Platform: " + platform].join("\n"));
      copyStatus.textContent = "Build info copied.";
    } catch { copyStatus.textContent = "Could not copy build info."; }
  };
  window.codefactory.onMessage(message => {
    if (message.type !== "desktopMenu") return;
    if (message.id === "about") {
      if (!about.open) { copyStatus.textContent = ""; about.showModal(); }
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    document.getElementById(message.id)?.click();
  });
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
  const installButton = document.getElementById("desktop-install");
  const version = document.getElementById("desktop-version");
  version.textContent = "v" + window.codefactory.currentVersion;
  const updateStatus = document.getElementById("desktop-update-status");
  function renderUpdate(state) {
    if (!state) return;
    updateButton.disabled = ["checking", "downloading", "staged", "restarting"].includes(state.phase);
    installButton.hidden = !state.canInstall || state.phase !== "staged";
    updateStatus.textContent = state.message;
  }
  function showUpdateError() {
    updateStatus.textContent = "Could not read the update status. Retry or contact your administrator.";
    updateButton.disabled = false;
    installButton.hidden = true;
  }
  async function runUpdate(action) {
    updateButton.disabled = true;
    installButton.disabled = true;
    try {
      await action();
      renderUpdate(await window.codefactory.updateState());
    } catch { showUpdateError(); }
    finally { installButton.disabled = false; }
  }
  window.codefactory.onUpdateState(renderUpdate);
  void window.codefactory.updateState().then(renderUpdate).catch(showUpdateError);
  updateButton.addEventListener("click", () => runUpdate(window.codefactory.checkForUpdates));
  installButton.addEventListener("click", () => runUpdate(window.codefactory.installUpdate));
});
