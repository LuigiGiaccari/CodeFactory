const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const quality = require("../../../tests/quality-fixture.cjs");
const { clickTool } = require("./conversation-tools.cjs");

exports.verify = async function(frame,{workspace,home=process.env.CODEFACTORY_HOME,inlineRestart=false,selectSession=id=>frame.locator("#sessions").selectOption(id)}) {
  const {id,file} = await quality.seed(home,workspace);
  await frame.locator("#new").click();
  await frame.locator("#sessions option[value='"+id+"']").waitFor({state:"attached"});
  await selectSession(id);
  const rows = frame.locator("#chat article");
  await rows.last().getByText("Pending: validate catalog.csv against the sample rows.",{exact:true}).waitFor();
  const current = await rows.count();
  assert.ok(current>0 && current<quality.count);
  await frame.locator("#earlier").click();
  await frame.waitForFunction(count=>document.querySelectorAll("#chat article").length>count,current);
  if (inlineRestart) {
    const earlier=frame.locator('#chat article[data-role="user"]').first();
    const index=Number(await earlier.getAttribute("data-message-index"));
    const ordinal=quality.messages().slice(0,index+1).filter(m=>m.role==="user").length;
    const composer=frame.locator("#prompt");
    const sourceDraft="Compare the original catalog observations.", forkDraft="Check the alternate catalog result.";
    await composer.fill(sourceDraft);
    await earlier.getByRole("button",{name:"Restart from here"}).click();
    await frame.locator("#forkKeep:enabled").waitFor();
    assert.equal(await frame.locator("#restartTurn").inputValue(),String(ordinal));
    await frame.locator("#forkKeep").click();
    await frame.waitForFunction(text=>document.querySelector("#prompt").value===text,quality.messages()[index].content);
    const forkId=await frame.locator("#sessions").inputValue();
    assert.notEqual(forkId,id);
    await composer.fill(forkDraft);
    const origin=frame.locator("#restartOrigin");
    await frame.locator('[data-actions-for="'+id+'"]').click();
    await frame.locator("#sideNameAction").click();
    await frame.locator("#sideNameForm input").fill("Catalog evidence");
    await frame.locator("#sideNameSave").click();
    await frame.getByRole("button",{name:"Restarted from Catalog evidence · Turn "+ordinal,exact:true}).waitFor();
    await origin.press("Enter");
    await frame.locator('#chat article[data-message-index="'+index+'"]:focus .restart-point-label').waitFor();
    await frame.locator("#returnToRestart:enabled").waitFor();
    assert.equal(await frame.locator("#sessions").inputValue(),id);
    assert.equal(await composer.inputValue(),sourceDraft);
    await frame.locator("#returnToRestart").press("Enter");
    await origin.waitFor();
    assert.equal(await frame.locator("#sessions").inputValue(),forkId);
    assert.equal(await composer.inputValue(),forkDraft);
    await origin.click();
    await frame.locator("#returnToRestart:enabled").waitFor();
  }
  await clickTool(frame,"#compact");
  await frame.waitForFunction(()=>document.querySelector("#status").textContent==="Context compacted.");
  const after = JSON.parse(await fs.readFile(file,"utf8"));
  assert.ok(after.historyParts.messages.length>1);
  assert.equal(after.compaction.strategy,"summary");
  assert.match(after.compaction.summary,/comet manifest/);
  const chat = await rows.count();
  const draft = frame.locator("#prompt");
  await draft.fill(quality.draft);
  await frame.locator("#composer #improve").click();
  await frame.waitForFunction(value=>document.querySelector("#prompt").value===value,quality.suggestion);
  assert.equal(await rows.count(),chat);
  const useFollowup=frame.locator("#useFollowup");
  for (const action of ["type","tab","click"]) {
    await draft.fill(quality.progress);
    await frame.locator("#send").click();
    await useFollowup.waitFor({state:"visible"});
    const preview=await draft.getAttribute("placeholder");
    assert.equal(preview,quality.followup);
    assert.equal(await draft.inputValue(),"");
    const beforeAction=await rows.count();
    if (action==="type") {
      await draft.fill("Use my own prompt instead.");
      assert.notEqual(await draft.getAttribute("placeholder"),preview);
    } else {
      if (action==="tab") await draft.press("Tab");
      else await useFollowup.click();
      assert.equal(await draft.inputValue(),preview);
    }
    await useFollowup.waitFor({state:"hidden"});
    assert.equal(await rows.count(),beforeAction);
  }
  const completed=JSON.parse(await fs.readFile(file,"utf8"));
  assert.equal(completed.messages.length+completed.historyParts.messages.reduce((n,part)=>n+part.count,0),quality.count+6);
  assert.ok(completed.ledger.filter(row=>row.kind==="suggestion" && row.status==="success").length>=4);
  await frame.locator("#new").click();
  await frame.waitForFunction(()=>document.querySelector("#promptHint").textContent==="Tab to accept");
  assert.equal(await useFollowup.isVisible(),false);
  assert.equal(await draft.inputValue(),"");
  const starter=await draft.getAttribute("placeholder");
  await draft.press("Tab");
  assert.equal(await draft.inputValue(),starter);
  await draft.fill("");
};
