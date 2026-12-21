module.exports = async function verifyThemeWindows(app,page,selectSetting) {
  function expectTheme(win,theme) {
    return win.waitForFunction(theme => {
      const expected = theme === "light" ? "rgb(251, 252, 252)" : "rgb(24, 29, 33)";
      return document.getElementById("theme")?.value === theme && getComputedStyle(document.body).backgroundColor === expected;
    },theme);
  }
  await page.locator("#modelList [data-model]").first().waitFor({state:"attached"});
  const opening = app.waitForEvent("window");
  await page.locator("#parallel").click();
  const peer = await opening;
  try {
    await expectTheme(peer,"dark");
    await selectSetting(page,"#theme","light");
    await expectTheme(peer,"light");
    await peer.reload();
    await expectTheme(peer,"light");
    await selectSetting(peer,"#theme","dark");
    await expectTheme(page,"dark");
    await expectTheme(peer,"dark");
    await selectSetting(page,"#theme","light");
    await expectTheme(peer,"light");
  } finally { await peer.close(); }
};
