const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifySearchKeys(app,page,workspace) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const home = await app.evaluate(() => process.env.CODEFACTORY_HOME);
  const sessionId = await withSession(home,workspace,undefined,async(session,_root,save) => {
    session.title = "Materials comparison";
    session.messages = [
      {role:"user",content:"Which density unit should we use?"},
      {role:"assistant",content:"## Density units\n\nUse kilograms per cubic metre."},
      {role:"user",content:"Review the change in density."},
      {role:"assistant",content:"## Results\n\n" + "Additional measurement.\n\n".repeat(75) +
        "The **change in density** was small.\n\n" + "Another measurement.\n\n".repeat(75) +
        "```js\n" + "sample();\n".repeat(30) + "recordFinalReading();\n```"},
    ];
    await save();
    return session.sessionId;
  });
  const filter = page.locator("#sideSessionFilter");
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator("#sideToggle").click();
  await page.locator("#prompt").press("Control+Shift+f");
  await page.locator("#sideSessionFilter:focus").waitFor();
  await filter.fill("density");
  await page.locator("#sideSessionEmpty").getByText("4 matches in 1 chat",{exact:true}).waitFor();
  const rows=page.locator("#sideSessionList .side-match:visible");
  assert.equal(await rows.count(),1);
  assert.equal(await page.locator("#sideSessionList .side-match-total").innerText(),"4 matches");
  assert.equal(await page.locator("#sideSessionList .side-message-count:visible").count(),0);
  assert.ok(await rows.first().evaluate(row=>row.clientHeight<=parseFloat(getComputedStyle(row).lineHeight)+1),
    "Collapsed chat results use one line of context");
  const mark=rows.first().locator("mark").first();
  assert.ok(await mark.evaluate(node=>{
    const row=node.closest(".side-match"), box=node.getBoundingClientRect();
    return row.querySelector(".side-match-role svg") && box.right<=row.getBoundingClientRect().right;
  }),"The speaker icon leaves room for the complete first match");
  assert.ok(await mark.evaluate(node=>["rgb(217, 180, 105)","rgb(255, 223, 141)"].includes(getComputedStyle(node).backgroundColor)),
    "Chat matches share Find in files' amber highlight");
  const disclosure=page.locator("#sideSessionList button[aria-label='4 matches in Materials comparison']");
  assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
  await filter.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.ok(await disclosure.evaluate(el=>el===document.activeElement));
  await disclosure.press("Enter");
  await rows.nth(3).waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
  assert.equal(await rows.count(),4);
  const question=rows.filter({hasText:"Which density unit"}).locator(".side-snippet");
  assert.equal(await question.textContent(),"Which density unit should we use?");
  assert.equal(await question.locator("mark").evaluate(node=>node.previousSibling.textContent)," ");
  assert.equal(await rows.nth(2).locator(".side-snippet").innerText(),"Density units Use kilograms per cubic metre.");
  await page.keyboard.press("ArrowDown");
  assert.ok(await rows.nth(1).evaluate(el=>el===document.activeElement));
  assert.ok(await rows.first().evaluate(row=>getComputedStyle(row).whiteSpace==="normal" && row.scrollHeight<=row.clientHeight+1),
    "Expanded matches show the full snippet");
  assert.ok(await mark.evaluate(node=>getComputedStyle(node).backgroundColor!=="rgba(0, 0, 0, 0)" &&
    getComputedStyle(node).textDecorationLine==="none"),"Other matches keep a soft highlight");
  assert.ok(await rows.nth(1).locator("mark").first().evaluate(node=>["rgb(217, 180, 105)","rgb(255, 223, 141)"].includes(getComputedStyle(node).backgroundColor)));
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");
  await disclosure.waitFor();
  assert.equal(await rows.count(),1);
  await filter.fill("CHANGE IN DENSITY");
  await page.getByText("2 matches in 1 chat",{exact:true}).waitFor();
  await filter.press("ArrowDown");
  assert.equal(await page.locator(".side-match:focus .side-speaker-label").textContent(),"CodeFactory");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await rows.nth(1).waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator(".side-match:focus .side-speaker-label").textContent(),"You");
  await page.keyboard.press("ArrowUp");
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
  await page.locator("#chatSearchWithin").filter({hasText:/Turn 2 · 1 of 2 in chat/}).waitFor();
  await page.locator("#chatSearchLocal").check();
  assert.match(await page.locator("#chatSearchOrder").textContent(),/Newest first/);
  assert.equal(await page.locator("#chatSearchNavigation span[role=status]").first().getAttribute("id"),"chatSearchWithin");
  assert.ok(await page.locator("#previousChatHit").isDisabled());
  assert.ok(await page.locator("#nextChatHit").isEnabled());
  await page.locator("#chatSearchLocal").uncheck();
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
