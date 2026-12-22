const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
const assert = require("node:assert/strict");
const path = require("node:path");

module.exports = async function deletedDrafts({app,page,file,selectPath}) {
  const sessionId = await page.locator("#sessions").inputValue();
  assert.ok(sessionId);
  const peer = await openTab(app,()=>page.locator("#newConversationTab").click());
  const row = '[data-session-id="'+sessionId+'"]';
  const select = (window,id) => window.waitForFunction(value=>
    document.querySelector("#sessions").value === value && !document.querySelector("#prompt").readOnly,id);
  try {
    for (const [owner,deleter] of [[page,peer],[peer,page]]) {
      await focusTab(app,owner);
      await owner.locator(row).click();
      await select(owner,sessionId);
      await owner.locator("#prompt").fill("A parked draft that should be deleted");
      await selectPath(app,owner,"#attach",file);
      const attachment = owner.getByRole("button",{name:"Remove "+path.basename(file),exact:true});
      await attachment.waitFor();
      await owner.locator("#new").click();
      await select(owner,"");
      const otherDraft = await owner.locator("#prompt").inputValue();
      await owner.locator("#prompt").fill("Keep this unrelated draft");
      await focusTab(app,deleter);
      await deleter.locator(row).click();
      await select(deleter,sessionId);
      await deleter.locator("#conversationActionsToggle").click();
      await deleter.locator("#deleteChat").click();
      await deleter.locator("#chatRemovalDialog").getByRole("button",{name:"Delete permanently"}).click();
      await select(deleter,"");
      await owner.locator(row).waitFor({state:"detached"});
      assert.equal(await owner.locator("#prompt").inputValue(),"Keep this unrelated draft");
      await focusTab(app,owner);
      await owner.locator("#prompt").fill(otherDraft);
      await selectPath(app,owner,"#importChat",file);
      await select(owner,sessionId);
      assert.equal(await owner.locator("#prompt").inputValue(),"");
      assert.equal(await attachment.count(),0);
      await owner.locator("#new").click();
      await select(owner,"");
    }
  } finally { await focusTab(app,peer); await closeTab(peer); }
  await page.locator(row).click();
  await select(page,sessionId);
};
