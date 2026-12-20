const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifySearchKeys(app,page,workspace) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const home = await app.evaluate(() => process.env.CODEFACTORY_HOME);
  await withSession(home,workspace,undefined,async(session,_root,save) => {
    session.title = "Materials comparison";
    session.messages = [
      {role:"user",content:"Review the change in density."},
      {role:"assistant",content:"## Results\n\n" + "Additional measurement.\n\n".repeat(75) +
        "The **change in density** was small.\n\n" + "Another measurement.\n\n".repeat(75)},
    ];
    await save();
  });
  const filter = page.locator("#sideSessionFilter");
  await page.locator("#sideFiles").click();
  await page.locator("#sideToggle").click();
  await page.locator("#prompt").press("Control+Shift+f");
  await page.locator("#sideSessionFilter:focus").waitFor();
  await filter.fill("CHANGE IN DENSITY");
  await page.getByText("2 matches · ↑↓ to choose · Enter to open",{exact:true}).waitFor();
  await filter.press("ArrowDown");
  assert.equal(await page.locator(".side-match:focus .side-match-role").textContent(),"CodeFactory");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator(".side-match:focus .side-match-role").textContent(),"You");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.locator('#chat article.search-hit:focus strong').filter({hasText:/^change in density$/}).waitFor();
  const hit = await page.evaluate(() => {
    const [range] = CSS.highlights.get("conversation-match") || [];
    if (!range) return null;
    const rect = range.getBoundingClientRect(), chat = document.querySelector("#chat").getBoundingClientRect();
    return {text:range.toString(),tag:range.startContainer.parentElement.tagName,visible:rect.top >= chat.top && rect.bottom <= chat.bottom};
  });
  assert.deepEqual(hit,{text:"change in density",tag:"STRONG",visible:true});
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
    await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"conversation-search-match.png")});
  }
  await page.keyboard.press("Control+Shift+f");
  await filter.fill("review the change");
  // Enter during the debounce should open the answer to this query.
  await filter.press("Enter");
  await page.locator('#chat [data-role="user"].search-hit:focus').waitFor();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get("conversation-match")][0].toString()),"Review the change");
  await page.keyboard.press("Control+Shift+f");
  await filter.press("Escape");
  assert.equal(await page.evaluate(() => CSS.highlights.has("conversation-match")),false);
  await page.getByRole("button",{name:"hello",exact:true}).click();
  await page.locator('#chat article[data-message-index="1"]').getByText("sample answer",{exact:true}).waitFor();
  console.log("Conversation search opens from a collapsed Files pane and jumps to a visible, highlighted match with the keyboard.");
};
