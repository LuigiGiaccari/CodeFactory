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
