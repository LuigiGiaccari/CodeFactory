async function openTools(frame) {
  if (!await frame.locator("#toolsMenu, #conversationActions").isVisible())
    await frame.locator("#toolsToggle, #moreActions").click();
}

async function clickTool(frame, selector) {
  const action = frame.locator(selector);
  if (!await action.isVisible()) await openTools(frame);
  await action.click();
}

async function openWritingTools(frame) {
  const trigger=frame.locator("#writingTools");
  if (await trigger.count() && !await frame.locator("#writingMenu").isVisible()) await trigger.click();
}

module.exports = { openTools, clickTool, openWritingTools };
