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
    const text=await tip.innerText();
    const title=await control.locator(".side-title").allTextContents();
    assert.ok(text===description || (title.length===1 && text===title[0]+" · "+description));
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
  const pencil = row.locator('.side-status-icon[data-status="draft"]');
  await pencil.waitFor();
  assert.match(await row.getAttribute("aria-label"),/ · Unsent$/);
  const badgeBox=await pencil.boundingBox(), titleBox=await row.locator(".side-title").boundingBox();
  assert.ok(badgeBox.x >= titleBox.x+titleBox.width && badgeBox.width > 0,
    "The draft pencil has a visible column after the title");
  // Exercise an unread reply while the selected chat also has an unsent draft.
  const sample = await row.evaluateHandle(button => {
    const list = document.createElement("ul");
    list.className = "side-session-list";
    list.style.container = "conversation-pane / inline-size";
    list.style.width = "178px";
    const item = button.parentElement.cloneNode(true);
    const chat = item.querySelector("button[data-session-id]");
    chat.dataset.sessionId = "qa-unread-draft";
    showSidebarStatus(chat, {outcome:"complete", unread:true,replyModel:"workspace-model"}, "Unsent text.");
    list.append(item);
    button.closest("ul").after(list);
    return list;
  });
  try {
    const draftIcon = () => sample.$('[data-status="draft"]');
    const actions = await sample.$(".side-more-actions");
    assert.ok(await (await draftIcon()).isVisible(),"The draft pencil stays visible in a narrow row");
    const chat=await sample.$("button[data-session-id]");
    assert.doesNotMatch(await chat.textContent(),/workspace-model/);
    assert.match(await chat.getAttribute("aria-description"),/workspace-model/);
    await (await sample.$(".side-row-status")).hover();
    await actions.hover();
    await sample.evaluate(list=>showSidebarStatus(list.querySelector("button[data-session-id]"),
      {status:"Approval needed",replyModel:"workspace-model"},"Unsent text."));
    await (await draftIcon()).hover();
    await actions.hover();
    await sample.evaluate(list=>{
      list.style.width = "340px";
      showSidebarStatus(list.querySelector("button[data-session-id]"),{outcome:"complete",replyModel:"workspace-model"},"Unsent text.");
    });
    assert.ok(await (await draftIcon()).isVisible(),"The wide row retains its draft pencil");
  } finally { await sample.evaluate(list => list.remove()); }

  // Cross two children before the row's hover delay expires, then stay on the pencil.
  await row.locator(".side-title").hover();
  await pencil.hover();
  await checkHelp(row, /unsent text/i);

  // The full chat title may be visible as help when search is invoked.
  await row.focus();
  await tip.waitFor();
  await page.keyboard.press("Control+Shift+f");
  await page.locator("#sideSessionFilter:focus").waitFor();
  await tip.waitFor({state:"hidden"});
  await page.keyboard.press("Escape");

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
