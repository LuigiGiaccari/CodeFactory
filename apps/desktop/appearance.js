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
      const paths = await window.codefactory.installation();
      await window.codefactory.copyText(["CodeFactory " + currentVersion, "Source commit: " + (commit || "Unavailable") + suffix,
        "Platform: " + platform, "Executable: " + paths.executable, "Desktop data folder: " + paths.dataFolder,
        "Provider profile: " + paths.profile].join("\n"));
      copyStatus.textContent = "Build info copied.";
    } catch { copyStatus.textContent = "Could not copy build info."; }
  };
  window.codefactory.onMessage(async message => {
    if (message.type !== "desktopMenu") return;
    if (message.id === "about") {
      if (!about.open) {
        copyStatus.textContent = "";
        const fields = [document.getElementById("aboutExecutable"),document.getElementById("aboutDataFolder"),document.getElementById("aboutProfile")];
        fields.forEach(field => { field.textContent = "Loading…"; });
        about.showModal();
        try {
          const {executable,dataFolder,profile} = await window.codefactory.installation();
          fields.forEach((field,index) => { field.textContent = [executable,dataFolder,profile][index]; });
        } catch { fields.forEach(field => { field.textContent = "Unavailable"; }); }
      }
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    document.getElementById(message.id)?.click();
  });
  const control = document.getElementById("theme");
  control.value = document.documentElement.dataset.theme;
  control.addEventListener("change", async () => {
    control.disabled = true;
    try {
      await window.codefactory.setTheme(control.value);
    } catch {
      control.value = document.documentElement.dataset.theme;
      document.getElementById("status").textContent = "Could not save your theme preference.";
    } finally {
      control.disabled = false;
    }
  });

  const updateButton = document.getElementById("desktop-update");
  const installButton = document.getElementById("desktop-install");
  const settingsInstall = document.getElementById("settings-install");
  const notice = document.getElementById("desktop-update-notice");
  const settings = document.getElementById("settingsDialog");
  const version = document.getElementById("desktop-version");
  version.textContent = "v" + window.codefactory.currentVersion;
  const updateStatus = document.getElementById("desktop-update-status");
  const restartStatus = document.getElementById("desktop-restart-status");
  function renderUpdate(state) {
    if (!state) return;
    if (state.phase !== "staged") restartStatus.textContent = "";
    updateButton.disabled = ["checking", "downloading", "staged", "restarting"].includes(state.phase);
    installButton.hidden = !state.canInstall || state.phase !== "staged";
    settingsInstall.hidden = installButton.hidden;
    updateButton.hidden = !settingsInstall.hidden;
    notice.hidden = state.phase !== "available" && state.phase !== "error";
    notice.textContent = state.phase === "error" ? "Update issue" : "Update available";
    updateStatus.textContent = state.message;
  }
  function showUpdateError() {
    updateStatus.textContent = "Could not read the update status. Retry or contact your administrator.";
    updateButton.disabled = false;
    updateButton.hidden = false;
    installButton.hidden = true;
    settingsInstall.hidden = true;
    notice.textContent = "Update issue";
    notice.hidden = false;
  }
  async function runUpdate(action) {
    updateButton.disabled = true;
    installButton.disabled = true;
    settingsInstall.disabled = true;
    try {
      await action();
      const state = await window.codefactory.updateState();
      renderUpdate(state);
      return state;
    } catch { showUpdateError(); }
    finally { installButton.disabled = false; settingsInstall.disabled = false; }
  }
  window.codefactory.onUpdateState(renderUpdate);
  void window.codefactory.updateState().then(renderUpdate).catch(showUpdateError);
  function showUpdateSettings() {
    if (!settings.open) settings.showModal();
    (settingsInstall.hidden ? updateButton : settingsInstall).focus();
  }
  notice.addEventListener("click", showUpdateSettings);
  updateButton.addEventListener("click", () => {
    showUpdateSettings();
    void runUpdate(window.codefactory.checkForUpdates);
  });
  for (const button of [installButton, settingsInstall]) button.addEventListener("click", async () => {
    if (button === settingsInstall) settings.close();
    restartStatus.textContent = "";
    const state = await runUpdate(window.codefactory.installUpdate);
    if (state?.phase !== "restarting") restartStatus.textContent = updateStatus.textContent;
  });
});
