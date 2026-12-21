const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifySearchKeys(app,page,workspace) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const home = await app.evaluate(() => process.env.CODEFACTORY_HOME);
  const sessionId = await withSession(home,workspace,undefined,async(session,_root,save) => {
    session.title = "Materials comparison";
    session.messages = [
      {role:"user",content:"Review the change in density."},
      {role:"assistant",content:"## Results\n\n" + "Additional measurement.\n\n".repeat(75) +
        "The **change in density** was small.\n\n" + "Another measurement.\n\n".repeat(75) +
        "```js\n" + "sample();\n".repeat(30) + "recordFinalReading();\n```"},
    ];
    await save();
    return session.sessionId;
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
  const [workspaceKey] = await Promise.all([
    page.evaluate(()=>new Promise(resolve=>window.codefactory.onMessage(message=>{
      if (message.type==="location") resolve(message.workspaceKey);
    }))),
    page.keyboard.press("Enter"),
  ]);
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
  // A pin refreshes every open window's session list during the search debounce.
  // Enter should still open the first result for the user's original query.
  const scope = {workspaceKey,sessionId};
  await filter.press("Enter");
  await page.evaluate(scope=>window.codefactory.organizeConversation({...scope,action:"pin"}),scope);
  await page.locator('#chat [data-role="user"].search-hit:focus').waitFor();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get("conversation-match")][0].toString()),"Review the change");
  await page.keyboard.press("Control+Shift+f");
  await filter.press("Escape");
  assert.equal(await page.evaluate(() => CSS.highlights.has("conversation-match")),false);
  await page.keyboard.press("Control+Shift+f");
  await filter.fill("recordFinalReading");
  await filter.press("Enter");
  await page.locator('#chat article.search-hit .code-disclosure[aria-expanded="true"]').waitFor();
  assert.ok(await page.evaluate(() => {
    const range = [...CSS.highlights.get("conversation-match")][0];
    const bounds = range.getBoundingClientRect(), chat = document.querySelector("#chat").getBoundingClientRect();
    return range.toString() === "recordFinalReading" && bounds.top >= chat.top && bounds.bottom <= chat.bottom;
  }));
  await page.keyboard.press("Control+Shift+f");
  await filter.press("Escape");
  await page.evaluate(scope=>window.codefactory.organizeConversation({...scope,action:"unpin"}),scope);
  await page.getByRole("button",{name:"hello",exact:true}).click();
  await page.locator('#chat article[data-message-index="1"]').getByText("sample answer",{exact:true}).waitFor();
  console.log("Conversation search opens from a collapsed Files pane and jumps to a visible, highlighted match with the keyboard.");
};
