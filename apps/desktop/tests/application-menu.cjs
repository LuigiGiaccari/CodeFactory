const assert = require("node:assert/strict");

module.exports = async function checkApplicationMenu(app, page) {
  const menu = await app.evaluate(({ BrowserWindow, Menu }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const menu = Menu.getApplicationMenu();
    return {
      visible: window.isMenuBarVisible(),
      labels: menu.items.map(item => item.label.replaceAll("&", "")),
      edit: menu.items[1].submenu.items.map(item => item.role),
    };
  });
  assert.ok(menu.visible);
  assert.deepEqual(menu.labels, ["File", "Edit", "View", "Help"]);
  for (const role of ["undo", "redo", "cut", "copy", "paste", "selectall"]) assert.ok(menu.edit.includes(role));

  const click = id => app.evaluate(({ BrowserWindow, Menu }, id) => {
    const item = Menu.getApplicationMenu().getMenuItemById(id);
    item.click(undefined, BrowserWindow.getAllWindows()[0], {});
  }, id);
  await click("troubleshoot");
  await page.locator("#reportDialog[open] #dismissReport").click();
  await click("settingsToggle");
  const settings = page.locator("#settingsDialog[open]");
  await settings.waitFor();
  assert.ok(await settings.locator("#settingsModels").isVisible());
  assert.ok(await settings.locator("#settingsUpdates").isHidden());
  const updatesCategory = settings.getByRole("button",{name:"Updates",exact:true});
  await updatesCategory.press("Enter");
  assert.equal(await updatesCategory.getAttribute("aria-current"),"true");
  const highlights=settings.locator("#installedHighlights");
  assert.ok(await highlights.locator("li").count()<=3);
  if (await highlights.isVisible())
    assert.equal(await highlights.getAttribute("data-version"),require("../package.json").version);
  const bounds = await app.evaluate(({BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows()[0], previous = window.getBounds();
    window.setContentSize(560,480);
    return previous;
  });
  try {
    const picker = settings.getByRole("combobox",{name:"Settings category"});
    const tabs=settings.locator("#settingsCategories button");
    await page.waitForFunction(()=>innerWidth===560);
    assert.deepEqual(await tabs.evaluateAll(items=>[items.length,new Set(items.map(item=>item.offsetTop)).size]),[4,1]);
    assert.ok(await updatesCategory.isVisible() && await picker.isHidden());
    // Simulate translated labels that no longer fit in the compact row.
    const first=tabs.first(), label=await first.textContent();
    await updatesCategory.focus();
    await first.evaluate(button=>button.textContent=button.textContent.repeat(8));
    await picker.waitFor();
    assert.equal(await picker.inputValue(),"settingsUpdates");
    assert.ok(await picker.evaluate(el=>document.activeElement===el));
    await picker.selectOption("settingsAppearance");
    await first.evaluate((button,label)=>button.textContent=label,label);
    await updatesCategory.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.value),"settingsAppearance");
    await updatesCategory.click();
    const compact=await settings.boundingBox();
    await settings.locator('#settingsCategories [value="settingsAppearance"]').click();
    const full=await settings.boundingBox();
    assert.ok(compact.height<=full.height+1 && Math.abs(compact.y-full.y)<1 &&
      Math.abs(compact.width-full.width)<1,"Updates fits its content while keeping category navigation in place");
    await updatesCategory.click();
    assert.ok(await settings.locator("#settingsUpdates").evaluate(panel=>panel.scrollHeight<=panel.clientHeight+1),
      "Installed highlights and update actions fit the compact panel");
    await settings.locator('#settingsCategories [value="settingsAppearance"]').click();
    const themes = settings.getByRole("group",{name:"Theme",exact:true});
    const placement = settings.getByRole("group",{name:"Tool placement",exact:true});
    assert.ok((await themes.boundingBox()).y < (await placement.boundingBox()).y);
    for (const tool of ["Files","Browser"]) {
      const group = placement.getByRole("radiogroup",{name:tool,exact:true});
      const originalSide = await group.getByRole("radio",{checked:true}).inputValue();
      const preview = side => placement.locator(".placement-"+side+" .preview-"+tool.toLowerCase()).isVisible();
      await group.getByText("Left",{exact:true}).click();
      assert.equal(await group.getByRole("radio",{checked:true}).inputValue(),"left");
      assert.deepEqual([await preview("left"),await preview("right")],[true,false]);
      assert.equal(await page.locator("#rail"+tool).evaluate(button=>button.hidden),true);
      await group.getByRole("radio",{checked:true}).press("ArrowRight");
      assert.equal(await group.getByRole("radio",{checked:true}).inputValue(),"right");
      assert.deepEqual([await preview("left"),await preview("right")],[false,true]);
      await group.getByRole("radio",{checked:true}).press("ArrowRight");
      assert.equal(await group.getByRole("radio",{checked:true}).inputValue(),"both");
      assert.deepEqual([await preview("left"),await preview("right")],[true,true]);
      assert.ok(await placement.locator(".preview-"+tool.toLowerCase()).evaluateAll(icons=>
        icons.every(icon=>getComputedStyle(icon).outlineStyle==="solid")));
      assert.equal(await page.locator("#rail"+tool).evaluate(button=>button.hidden),false);
      assert.equal(await page.locator("#side"+tool).evaluate(button=>button.hidden),false);
      await group.locator('input[value="'+originalSide+'"]').press("Space");
      assert.equal(await group.getByRole("radio",{checked:true}).inputValue(),originalSide);
    }
    const original = await themes.getByRole("radio",{checked:true}).inputValue();
    const other = original === "light" ? "dark" : "light";
    await themes.getByRole("radio",{checked:true}).press("ArrowRight");
    await page.waitForFunction(value=>document.documentElement.dataset.theme === value,other);
    assert.equal(await themes.getByRole("radio",{checked:true}).inputValue(),other);
    await themes.getByRole("radio",{checked:true}).press("ArrowLeft");
    await page.waitForFunction(value=>document.documentElement.dataset.theme === value,original);
    await updatesCategory.click();
    const close = await settings.getByRole("button",{name:"Close settings"}).boundingBox();
    assert.ok(close && close.y >= 0 && close.y + close.height <= 480);
  } finally {
    await app.evaluate(({BrowserWindow},bounds)=>BrowserWindow.getAllWindows()[0].setBounds(bounds),bounds);
    await updatesCategory.waitFor();
  }
  assert.equal(await settings.locator("#desktop-version").innerText(), "v"+require("../package.json").version);
  assert.match(await settings.locator(".installed-build").textContent(),/^Running version v/);
  await settings.locator("#installLocations").filter({hasText:"Running copy"}).waitFor();
  assert.ok(await settings.getByRole("button",{name:"Check for updates"}).isVisible());
  await page.locator("#closeSettings").click();
  const setUpdate = state => app.evaluate(({BrowserWindow},state) =>
    BrowserWindow.getAllWindows()[0].webContents.send("codefactory:update-state",state),state);
  const originalUpdate = await page.evaluate(() => window.codefactory.updateState());
  try {
    await setUpdate({phase:"available",message:"A desktop update is available.",canInstall:false});
    await page.getByRole("button",{name:"Update available"}).click();
    await settings.getByText("A desktop update is available.").waitFor();
    await page.locator("#closeSettings").click();
    await setUpdate({phase:"staged",message:"Ready to restart.",canInstall:true});
    await page.locator("header #desktop-install").waitFor();
    await click("settingsToggle");
    await updatesCategory.click();
    const blocker = "Wait for the file attachment to finish, then select Restart to update.";
    await app.evaluate(({BrowserWindow}, blocker) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      let state, attempts = 0;
      contents.ipc.handle("codefactory:update", async (_event, action) => {
        if (action !== "install") throw Error("Expected a restart request");
        const dialog = await contents.executeJavaScript('document.querySelector("dialog[open]")?.id');
        state = dialog ? {phase:"staged", message:"Unexpected open dialog: " + dialog} :
          ++attempts === 1 ? {phase:"staged", message:blocker} : {phase:"restarting",message:"Restarting…"};
      });
      contents.ipc.handle("codefactory:update-state", () => ({...state, canInstall:true}));
    }, blocker);
    try {
      await settings.getByRole("button",{name:"Restart to update"}).click();
      const status = page.locator("#desktop-restart-status");
      await status.waitFor();
      assert.equal(await status.innerText(), blocker);
      assert.equal(await settings.count(), 0);
      await page.locator("header #desktop-install").click();
      await page.locator("header #desktop-install").waitFor({state:"hidden"});
      await status.waitFor({state:"hidden"});
      assert.equal(await settings.count(), 0);
    } finally {
      await app.evaluate(({BrowserWindow}) => {
        const {ipc} = BrowserWindow.getAllWindows()[0].webContents;
        ipc.removeHandler("codefactory:update");
        ipc.removeHandler("codefactory:update-state");
      });
    }
    await setUpdate({phase:"error",message:"Update check failed.",canInstall:true});
    await page.getByRole("button",{name:"Update issue"}).click();
    await settings.getByText("Update check failed.").waitFor();
    await page.locator("#closeSettings").click();
  } finally { await setUpdate(originalUpdate); }

  const expanded = await page.locator("#sideToggle").getAttribute("aria-expanded");
  await click("sideToggle");
  await page.waitForFunction(value => document.querySelector("#sideToggle").getAttribute("aria-expanded") !== value, expanded);
  await click("sideToggle");
  await page.waitForFunction(value => document.querySelector("#sideToggle").getAttribute("aria-expanded") === value, expanded);

  await click("about");
  const about = page.getByRole("dialog",{name:"About CodeFactory"});
  await about.waitFor();
  const {version,platform,executable,dataFolder,profile} = await app.evaluate(({app}) => ({
    executable:process.execPath, dataFolder:app.getPath("userData"), profile:process.env.CODEFACTORY_PROFILE,
    version:app.getVersion(), platform:({win32:"Windows",linux:"Linux",darwin:"macOS"}[process.platform] || process.platform) + " " + process.arch,
  }));
  const revision = await about.getAttribute("data-commit");
  const modified = await about.getAttribute("data-modified") === "true";
  if (process.env.CODEFACTORY_QA_EXPECTED_COMMIT) {
    assert.equal(revision,process.env.CODEFACTORY_QA_EXPECTED_COMMIT);
    assert.equal(modified,false);
  }
  const suffix = modified ? " (local changes)" : "";
  assert.equal(await page.locator("#aboutVersion").textContent(),version);
  assert.equal(await page.locator("#aboutCommit").textContent(),revision ? revision.slice(0,12)+suffix : "Unavailable");
  assert.equal(await page.locator("#aboutPlatform").textContent(),platform);
  await about.getByText(executable,{exact:true}).waitFor();
  assert.equal(await page.locator("#aboutDataFolder").textContent(),dataFolder);
  assert.equal(await page.locator("#aboutProfile").textContent(),profile);
  assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].getTitle()),"CodeFactory " + version + " — workspace");
  await app.evaluate(({clipboard}) => {
    globalThis.buildTestClipboard = {original:clipboard.writeText};
    clipboard.writeText = text => { globalThis.buildTestClipboard.text = text; };
  });
  try {
    await about.getByRole("button",{name:"Copy build info"}).click();
    await about.getByText("Build info copied.").waitFor();
    assert.equal(await app.evaluate(() => globalThis.buildTestClipboard.text),
      ["CodeFactory " + version,"Source commit: " + (revision || "Unavailable") + suffix,"Platform: " + platform,
        "Executable: " + executable,"Desktop data folder: " + dataFolder,"Provider profile: " + profile].join("\n"));
  } finally {
    await app.evaluate(({clipboard}) => { clipboard.writeText = globalThis.buildTestClipboard.original; delete globalThis.buildTestClipboard; });
  }
  await about.getByRole("button",{name:"Done"}).click();
  console.log("Help > About displayed the version, source revision and platform, and copied the full build identity.");
};
