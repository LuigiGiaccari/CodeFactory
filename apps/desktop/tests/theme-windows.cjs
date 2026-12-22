const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
module.exports = async function verifyThemeWindows(app,page,selectSetting) {
  function expectTheme(win,theme) {
    return win.waitForFunction(theme => {
      const expected = theme === "light" ? "rgb(251, 252, 252)" : "rgb(24, 29, 33)";
      return document.querySelector("#theme input:checked")?.value === theme && getComputedStyle(document.body).backgroundColor === expected;
    },theme);
  }
  await page.locator("#modelList [data-model]").first().waitFor({state:"attached"});
  const peer = await openTab(app,()=>page.locator("#newConversationTab").click());
  try {
    await expectTheme(peer,"dark");
    await focusTab(app,page);
    await selectSetting(page,"#theme","light");
    await expectTheme(peer,"light");
    await focusTab(app,peer);
    await peer.reload();
    await expectTheme(peer,"light");
    await selectSetting(peer,"#theme","dark");
    await expectTheme(page,"dark");
    await expectTheme(peer,"dark");
    await focusTab(app,page);
    await selectSetting(page,"#theme","light");
    await expectTheme(peer,"light");
  } finally { await focusTab(app,peer); await closeTab(peer); }
};
