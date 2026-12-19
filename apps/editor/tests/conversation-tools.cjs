// Desktop groups conversation actions under Tools. The editor shows them inline.
async function openTools(frame) {
  const toggle = frame.locator("#toolsToggle");
  if (await toggle.count() && !await frame.locator("#toolsMenu").isVisible())
    await toggle.click();
}

async function clickTool(frame, selector) {
  await openTools(frame);
  await frame.locator(selector).click();
}

module.exports = { openTools, clickTool };
