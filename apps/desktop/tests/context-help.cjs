const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {openTools, clickTool} = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function verifyContextHelp(app, page, workspace, requests) {
  const tip = page.locator('[role="tooltip"]:popover-open');
  const prompt = page.locator("#prompt");
  const calls = requests.length;
  async function checkHelp(control, expected) {
    const description = await control.getAttribute("aria-description");
    assert.match(description || "", expected);
    await tip.filter({hasText:description}).waitFor();
    assert.equal(await tip.innerText(), description);
    assert.ok(await tip.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    }), "The full tooltip should be on screen");
    await page.keyboard.press("Escape");
    await tip.waitFor({state:"hidden"});
  }
  async function hover(control, expected) {
    await control.hover();
    await checkHelp(control, expected);
  }

  await prompt.fill("Review the attached fixture.");
  const session = await page.locator("#sessions").inputValue();
  const row = page.locator('[data-session-id="'+session+'"]');
  const badge = row.getByText("Unsent", {exact:true});
  await badge.waitFor();
  const badgeBox=await badge.boundingBox(), titleBox=await row.locator(".side-title").boundingBox();
  assert.ok(badgeBox.y >= titleBox.y+titleBox.height,"The selected chat's draft badge sits below its title");
  // The selected chat can still be unread while a different window has focus.
  const overlaps=await badge.evaluate(marker=>{
    const button=marker.parentElement, status=button.querySelector(".side-row-status");
    const original=status.dataset.label;
    try {
      return ["Unread reply","Approval needed"].filter(label=>{
        status.dataset.label=label;
        const badge=marker.getBoundingClientRect(), tools=button.nextElementSibling.getBoundingClientRect();
        return badge.bottom>tools.top && badge.right>tools.left;
      });
    } finally {
      if (original===undefined) delete status.dataset.label;
      else status.dataset.label=original;
    }
  });
  assert.deepEqual(overlaps,[],"Pin and More must leave the Unsent badge accessible");
  // Cross two children before the row's hover delay expires, then stay on the badge.
  await row.locator(".side-title").hover();
  await badge.hover();
  await checkHelp(row, /unsent text/i);

  // Tab through the controls so focus help works even when the pointer stays in the sidebar.
  await page.locator("#mode").focus();
  await page.keyboard.press("Tab");
  const permissions = page.locator("#actPermissions");
  assert.ok(await permissions.evaluate(node => node === document.activeElement));
  await checkHelp(permissions, /approv|allow|permission/i);
  await page.keyboard.press("Tab");
  const model = page.locator("#models");
  assert.ok(await model.evaluate(node => node === document.activeElement));
  await checkHelp(model, /model/i);

  await page.locator("#openInsights").click();
  const usage = page.locator("#insightsDialog[open]");
  const tokens = usage.locator("#usageTokenDetails");
  if (await tokens.getAttribute("open") === null) await tokens.locator(":scope > summary").click();
  const cache = usage.locator("#usageHits");
  await hover(cache, /cache/i);
  const detail = usage.locator("#insightHitsHelp");
  await detail.waitFor();
  assert.equal(await detail.innerText(), await cache.getAttribute("aria-description"));
  await page.locator("#closeInsights").click();

  const file = path.join(workspace, "context-help.txt");
  await fs.writeFile(file, "Synthetic attachment for scheduled follow-up help.");
  await page.locator("#attachToggle").click();
  await app.evaluate(({dialog}, file) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return {canceled:false, filePaths:[file]};
    };
  }, file);
  await page.locator("#attach").click();
  const remove = page.getByRole("button", {name:"Remove context-help.txt", exact:true});
  await remove.waitFor();
  await openTools(page);
  await hover(page.locator("#compact"), /summari|context/i);
  assert.ok(await page.locator("#toolsMenu").isVisible(), "Escape should dismiss help and leave Tools open");
  await clickTool(page, "#manageSchedule");
  await page.locator("#scheduleAttachmentNote").waitFor();
  const save = page.locator("#saveSchedule");
  await hover(save, /only the message text/i);
  assert.ok(await page.locator("#scheduleDialog").isVisible(), "Escape should leave the schedule editor open");
  assert.equal(await page.locator("#schedulePrompt").inputValue(), "Review the attached fixture.");
  await page.locator("#closeSchedule").click();
  await remove.click();
  await prompt.fill("");
  assert.equal(requests.length, calls, "Reading contextual help should make zero provider requests");
  console.log("PASS All six help topics appeared in the desktop app. Keyboard and pointer help dismissed without closing Tools or the schedule editor.");
};
