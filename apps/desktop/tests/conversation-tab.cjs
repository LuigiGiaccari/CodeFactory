const assert = require("node:assert/strict");

async function openTab(app, action) {
  const count = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length);
  const before = await count();
  const [page] = await Promise.all([app.context().waitForEvent("page"),action()]);
  await page.locator("#openConversationTabs [role=tab][aria-selected=true]").waitFor();
  assert.equal(await count(),before,"Concurrent chats share one native window");
  return page;
}

async function focusTab(app, page) {
  const id = await page.locator("#openConversationTabs").getAttribute("data-current");
  for (const visible of app.context().pages()) {
    const active = await visible.evaluate(() => {
      const tabs = document.getElementById("openConversationTabs")?.dataset;
      return tabs && tabs.active === tabs.current;
    }).catch(() => false);
    if (!active) continue;
    if (visible !== page) await visible.locator('#openConversationTabs [data-id="'+id+'"] [role=tab]').click();
    await page.waitForFunction(id => document.getElementById("openConversationTabs").dataset.active === id,id);
    return;
  }
  throw Error("No active conversation tab");
}

async function closeTab(page) {
  const close = page.getByRole("button",{name:"Close conversation tab",exact:true});
  await close.click();
  const confirm = page.locator("#confirmCloseConversationTab");
  if (!page.isClosed() && await confirm.isVisible().catch(() => false)) await confirm.click();
}

async function clickAndWaitForTabClose(page,button) {
  // Electron may destroy the view before Playwright receives the mouse-up
  // acknowledgement. The surviving tab must still restore the expected draft.
  await button.click({trial:true});
  await Promise.all([page.waitForEvent("close"),button.click().catch(error=>{
    if (!page.isClosed() || !error.message.includes("Target page, context or browser has been closed")) throw error;
  })]);
}

module.exports = {openTab,focusTab,closeTab,clickAndWaitForTabClose};
