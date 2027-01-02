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
  const syncChoice = () => {
    for (const choice of control.querySelectorAll("input")) choice.checked = choice.value === document.documentElement.dataset.themePreference;
  };
  syncChoice();
  document.addEventListener("desktop-theme-changed",syncChoice);
  control.addEventListener("change", async event => {
    try {
      await window.codefactory.setTheme(event.target.value);
    } catch {
      syncChoice();
      document.getElementById("status").textContent = "Could not save your theme preference.";
    }
  });

  const updateButton = document.getElementById("desktop-update");
  const installButton = document.getElementById("desktop-install");
  const settingsInstall = document.getElementById("settings-install");
  const notice = document.getElementById("desktop-update-notice");
  const settings = document.getElementById("settingsDialog");
  const categories = document.getElementById("settingsCategories");
  const category = document.getElementById("settingsCategory");
  const sections = settings.querySelectorAll(".settings-group");
  function showCategory(id) {
    if(id==="settingsUpdates") showInstallLocations();
    category.value = id;
    for (const section of sections) section.hidden = section.id !== id;
    for (const button of categories.children) {
      if (button.value === id) button.setAttribute("aria-current","true");
      else button.removeAttribute("aria-current");
    }
  }
  for (const section of sections) {
    const name = section.querySelector("h3").textContent;
    category.add(new Option(name,section.id));
    const button = document.createElement("button");
    button.type = "button";
    button.value = section.id;
    button.textContent = name;
    button.setAttribute("aria-controls",section.id);
    button.onclick = () => showCategory(section.id);
    categories.append(button);
  }
  category.onchange = () => showCategory(category.value);
  // Keep the actual labels measurable even when the compact selector replaces the row.
  function fitCategories() {
    if (!settings.open) return;
    const compact=matchMedia("(max-width:680px)").matches;
    const focused=document.activeElement;
    const select=compact && categories.scrollWidth>categories.clientWidth;
    settings.toggleAttribute("data-category-select",select);
    if (select && categories.contains(focused)) category.focus();
    if (!select && focused===category) categories.querySelector("[aria-current]")?.focus();
  }
  const categorySize=new ResizeObserver(fitCategories);
  categorySize.observe(categories);
  for (const button of categories.children) categorySize.observe(button);
  document.getElementById("settingsToggle").addEventListener("click", () => {
    if (settings.open) return;
    showCategory("settingsModels");
    settings.showModal();
    fitCategories();
    (category.offsetWidth ? category : categories.firstElementChild).focus();
  });
  async function showInstallLocations() {
    const target=document.getElementById("installLocations");
    target.textContent="Checking installation paths…";
    try {
      const {executable,startMenu,updateHere}=await window.codefactory.installation();
      const lines=["Running copy · "+executable];
      if(startMenu) lines.push("Start menu · v"+startMenu.version+(startMenu.same?" · Same copy":" · Different copy")+"\n"+startMenu.target);
      else if(navigator.platform.startsWith("Win")) lines.push("Start menu · Shortcut unavailable or unverified");
      lines.push(updateHere?"An in-app update targets the running copy.":"Automatic installation is unavailable for this copy.");
      target.textContent=lines.join("\n\n");
    } catch {target.textContent="Could not read the installation paths.";}
  }
  const version = document.getElementById("desktop-version");
  version.textContent = "v" + window.codefactory.currentVersion;
  const updateStatus = document.getElementById("desktop-update-status");
  const restartStatus = document.getElementById("desktop-restart-status");
  function notesLink(id,version) {
    const button=document.getElementById(id);
    button.hidden=!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version);
    if (button.hidden) return;
    const url="https://github.com/LuigiGiaccari/CodeFactory/releases/tag/v"+version;
    button.title=url;
    button.textContent=id==="installedNotes" ? "What’s new" : "What’s new in "+version;
    button.onclick=async()=>{
      const error=document.getElementById("notesError");
      error.textContent="";
      try { await window.codefactory.openConversationLink({url,external:true}); }
      catch {error.textContent="Could not open "+url;}
    };
  }
  notesLink("installedNotes",window.codefactory.currentVersion);
  // Never show an older build’s bundled notes under a newer version.
  const highlights=document.getElementById("installedHighlights");
  const hasNotes=highlights.dataset.version===currentVersion && highlights.childElementCount>0;
  highlights.hidden=!hasNotes;
  let waitingForRestart = false;
  function renderUpdate(state) {
    if (!state) return;
    highlights.hidden=!hasNotes || !["idle","current"].includes(state.phase);
    const checked=document.getElementById("updateChecked");
    checked.hidden=!Number.isFinite(state.checkedAt);
    if (!checked.hidden) checked.textContent="Last checked "+new Date(state.checkedAt).toLocaleString();
    notesLink("offeredNotes",["available","staged","downloading","waiting"].includes(state.phase) && state.offeredVersion);
    const waiting = state.phase === "waiting";
    waitingForRestart = waiting;
    if (waiting) restartStatus.textContent = state.message;
    else if (state.phase !== "staged") restartStatus.textContent = "";
    updateButton.disabled = ["checking", "downloading", "staged", "waiting", "restarting"].includes(state.phase);
    installButton.textContent = settingsInstall.textContent = waiting ? "Cancel scheduled restart" : "Restart to update";
    installButton.hidden = !state.canInstall || (state.phase !== "staged" && !waiting);
    settingsInstall.hidden = installButton.hidden;
    updateButton.hidden = !settingsInstall.hidden;
    notice.hidden = state.phase !== "available" && state.phase !== "error";
    notice.textContent = state.phase === "error" ? "Update issue" : "Update available";
    updateStatus.textContent = state.message === "Updated to CodeFactory "+window.codefactory.currentVersion+"."
      ? "" : state.message;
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
    showCategory("settingsUpdates");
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
    const state = await runUpdate(waitingForRestart ? window.codefactory.cancelUpdateRestart : window.codefactory.installUpdate);
    if (state?.phase !== "restarting") restartStatus.textContent = updateStatus.textContent;
  });
});
