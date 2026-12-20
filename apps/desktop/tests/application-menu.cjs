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
  await click("settingsToggle");
  await page.locator("#settingsDialog[open]").waitFor();
  await page.locator("#closeSettings").click();

  const expanded = await page.locator("#sideToggle").getAttribute("aria-expanded");
  await click("sideToggle");
  await page.waitForFunction(value => document.querySelector("#sideToggle").getAttribute("aria-expanded") !== value, expanded);
  await click("sideToggle");
  await page.waitForFunction(value => document.querySelector("#sideToggle").getAttribute("aria-expanded") === value, expanded);
};
