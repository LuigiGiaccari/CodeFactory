const assert = require("node:assert/strict");

module.exports = async function verifyTranscriptFind(app,page,workspace) {
  const {withSession}=await import("../../../packages/engine/sessions.js");
  const home=await app.evaluate(()=>process.env.CODEFACTORY_HOME);
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.title="Archive lookup";
    session.messages=Array.from({length:160},(_,i)=>({
      role:i%2 ? "assistant" : "user",
      content:i===17 ? "The **copper** compass and copper compass." : i===61 ? "A COPPER COMPASS." : "Entry "+i,
    }));
    const lines=Array.from({length:24},(_,line)=>"const sample"+line+" = "+line+";");
    session.messages[149].content=["~~~js",...lines,"~~~"].join("\n");
    session.messages[142].content=["Check the journal.",...Array(20).fill("Settlement recorded."),"Locate the disputed transfer."].join("\n");
    await save();
    return session.sessionId;
  });
  await page.locator("#new").click();
  await page.locator('[data-session-id="'+id+'"]').click();
  const chat=page.locator("#chat"), field=page.locator("#transcriptQuery"), count=page.locator("#transcriptMatchCount");
  await chat.locator('[data-message-index="159"]').waitFor();
  assert.equal(await chat.locator('[data-message-index="61"]').count(),0);
  await chat.press("Control+f");
  await field.fill("copper compass");
  await count.getByText("1 of 1 in loaded messages",{exact:true}).waitFor();
  const hit=()=>page.evaluate(()=>{
    const [range]=CSS.highlights.get("transcript-current");
    return [range.startContainer.parentElement.closest("article").dataset.messageIndex,range.toString()];
  });
  assert.deepEqual(await hit(),["61","COPPER COMPASS"]);
  await field.press("Shift+Enter");
  await count.getByText("2 of 3 in loaded messages",{exact:true}).waitFor();
  assert.deepEqual(await hit(),["17","copper compass"]);
  await field.press("Shift+Enter");
  assert.deepEqual(await hit(),["17","copper compass"]);
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("transcript-current")][0].startContainer.parentElement.tagName),"STRONG");
  await field.press("Shift+Enter");
  await count.getByText("3 of 3",{exact:true}).waitFor();
  assert.deepEqual(await hit(),["61","COPPER COMPASS"]);
  await field.press("Enter");
  await count.getByText("1 of 3",{exact:true}).waitFor();
  const toggle=page.locator("#transcriptShowMatches"), list=page.locator("#transcriptResults");
  const filter=page.locator("#transcriptRole");
  await toggle.click();
  assert.equal(await list.locator('[role="group"]').count(),2);
  assert.deepEqual(await list.locator("mark").allTextContents(),["copper compass","copper compass","COPPER COMPASS"]);
  await list.locator("button").nth(1).click();
  assert.deepEqual(await hit(),["17","copper compass"]);
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("transcript-current")][0].startContainer.parentElement.tagName),"P");
  await list.locator("button").last().click();
  assert.deepEqual(await hit(),["61","COPPER COMPASS"]);
  await filter.selectOption("user");
  assert.equal(await count.textContent(),"No matches");
  await filter.selectOption("assistant");
  assert.equal(await count.textContent(),"1 of 3");
  const original=await page.evaluate(()=>[innerWidth,innerHeight]);
  async function resize(size) {
    await app.evaluate(({BrowserWindow},s)=>BrowserWindow.getAllWindows()[0].setContentSize(...s),size);
    await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,size);
  }
  try {
    await resize([500,540]);
    const height=await chat.evaluate(el=>el.clientHeight);
    await list.locator("button").first().press("ArrowDown");
    await page.keyboard.press("Enter");
    await list.waitFor({state:"hidden"});
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    assert.match(await toggle.innerText(),/Replies/);
    assert.ok(await chat.evaluate(el=>el.clientHeight)>height);
    assert.ok(await field.evaluate(el=>document.activeElement===el));
    assert.equal(await count.textContent(),"2 of 3");
    await field.press("Enter");
    assert.deepEqual(await hit(),["61","COPPER COMPASS"]);
    await toggle.click();
    assert.equal(await filter.inputValue(),"assistant");
    assert.equal(await list.locator("[aria-current=true]").getAttribute("data-index"),"2");
  } finally { await resize(original); }
  await filter.selectOption("all");
  await field.fill("Entry ");
  await list.locator('button[data-index="39"]').waitFor();
  assert.equal(await list.locator("button").count(),40);
  try {
    await resize([540,505]);
    const drawer=page.locator("#transcriptMatchPanel");
    assert.ok(await chat.evaluate(panel=>panel.clientHeight>0 && getComputedStyle(panel).visibility==="visible"));
    await page.locator("#transcriptCompact").click();
    assert.equal(await list.locator("button:visible").count(),1);
    await page.locator("#transcriptCompact").click();
    assert.equal(await field.inputValue(),"Entry ");
    const target=list.locator('button[data-index="18"]');
    await target.scrollIntoViewIfNeeded();
    const top=await drawer.evaluate(panel=>panel.scrollTop);
    assert.ok(top>0);
    await target.click();
    await drawer.waitFor({state:"hidden"});
    await toggle.click();
    assert.equal(await list.locator("[aria-current=true]").getAttribute("data-index"),"18");
    assert.ok(Math.abs((await drawer.evaluate(panel=>panel.scrollTop))-top)<4);
  } finally { await resize(original); }
  await page.locator("#transcriptPageNext").click();
  await list.locator('button[data-index="40"]').click();
  assert.deepEqual(await hit(),["41","Entry "]);
  await toggle.click();
  assert.deepEqual(await hit(),["41","Entry "]);
  assert.equal(await field.inputValue(),"Entry ");
  assert.ok(await page.locator("#backToReading").isVisible());
  const disclosure=chat.locator('[data-message-index="149"] .code-disclosure');
  assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
  await field.fill("Show all 24 lines");
  await count.getByText("No matches",{exact:true}).waitFor();
  await field.fill("sample0 =");
  await count.getByText("1 of 1",{exact:true}).waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
  await disclosure.click();
  await field.fill("sample23 =");
  await count.getByText("1 of 1",{exact:true}).waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
  assert.deepEqual(await hit(),["149","sample23 ="]);
  assert.ok(await page.evaluate(()=>[...CSS.highlights.get("transcript-current")][0].getBoundingClientRect().height>0));
  const promptDisclosure=chat.locator('[data-message-index="142"] .prompt-disclosure');
  assert.equal(await promptDisclosure.getAttribute("aria-expanded"),"false");
  await field.fill("disputed transfer");
  await count.getByText("1 of 1",{exact:true}).waitFor();
  assert.equal(await promptDisclosure.getAttribute("aria-expanded"),"true");
  assert.deepEqual(await hit(),["142","disputed transfer"]);
  await field.fill("sample answer");
  await count.getByText("No matches",{exact:true}).waitFor();
  await field.press("Escape");
  assert.ok(await chat.evaluate(element=>element===document.activeElement));
  assert.equal(await page.evaluate(()=>CSS.highlights.has("transcript-current")),false);
  await page.locator("#conversationActionsToggle").click();
  await page.locator("#findInConversation").click();
  await field.waitFor();
  await page.locator("#new").click();
  await field.waitFor({state:"hidden"});
  console.log("Find in this conversation paged through 160 saved messages, highlighted inline Markdown across nodes, wrapped in both directions and stayed in the active chat.");
};
