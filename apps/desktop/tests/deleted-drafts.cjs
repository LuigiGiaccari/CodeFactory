const assert = require("node:assert/strict");
const path = require("node:path");

module.exports = async function deletedDrafts({app,page,file,openReview,selectPath,queueApproval}) {
  const sessionId = await page.locator("#sessions").inputValue();
  assert.ok(sessionId);
  const peer = await openReview(app,()=>page.locator("#parallel").click());
  const row = '[data-session-id="'+sessionId+'"]';
  const select = (window,id) => window.waitForFunction(value=>
    document.querySelector("#sessions").value === value && !document.querySelector("#prompt").readOnly,id);
  try {
    for (const [owner,deleter] of [[page,peer],[peer,page]]) {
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
      await deleter.locator(row).click();
      await select(deleter,sessionId);
      await queueApproval(app,["Confirm"]);
      await deleter.locator("#conversationActionsToggle").click();
      await deleter.locator("#deleteChat").click();
      await select(deleter,"");
      await owner.locator(row).waitFor({state:"detached"});
      assert.equal(await owner.locator("#prompt").inputValue(),"Keep this unrelated draft");
      await owner.locator("#prompt").fill(otherDraft);
      await selectPath(app,owner,"#importChat",file);
      await select(owner,sessionId);
      assert.equal(await owner.locator("#prompt").inputValue(),"");
      assert.equal(await attachment.count(),0);
    }
  } finally { await peer.close(); }
  await page.locator(row).click();
  await select(page,sessionId);
};
