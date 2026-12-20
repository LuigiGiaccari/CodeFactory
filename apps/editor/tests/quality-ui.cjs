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
    await earlier.getByRole("button",{name:"Restart from here"}).click();
    await frame.locator("#forkKeep:enabled").waitFor();
    assert.equal(await frame.locator("#restartTurn").inputValue(),String(ordinal));
    await frame.locator("#closeRestart").click();
  }
  await clickTool(frame,"#compact");
  await frame.waitForFunction(()=>document.querySelector("#status").textContent==="Context compacted.");
  const after = JSON.parse(await fs.readFile(file,"utf8"));
  assert.ok(after.historyParts.messages.length>1);
  assert.equal(after.compaction.strategy,"summary");
  assert.match(after.compaction.summary,/comet manifest/);
  const chat = await rows.count();
  const draft = frame.locator("#prompt"),dialog=frame.locator("#suggestDialog[open]");
  await draft.fill(quality.draft);
  for (const use of [false,true]) {
    await frame.locator("#composer #improve").click();
    await dialog.waitFor();
    await frame.waitForFunction(value=>document.querySelector("#suggestionText").value===value,quality.suggestion);
    if (use) await dialog.locator("#autoFollowups").check();
    await dialog.locator(use?"#useSuggestion":"#closeSuggestion").click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(),use?quality.suggestion:quality.draft);
    assert.equal(await rows.count(),chat);
  }
  const result = JSON.parse(await fs.readFile(file,"utf8"));
  assert.equal(result.ledger.filter(row=>row.kind==="suggestion" && row.status==="success").length,2);
  assert.equal(result.messages.length+result.historyParts.messages.reduce((n,part)=>n+part.count,0),quality.count);
  await draft.fill("");
  // The opt-in belongs to this saved conversation, including after switching away.
  await frame.locator("#new").click();
  await selectSession(id);
  await rows.last().getByText("Pending: validate catalog.csv against the sample rows.",{exact:true}).waitFor();
  await frame.waitForFunction(()=>document.querySelector("#autoFollowups").checked);
  const resumedRows=await rows.count();
  await frame.locator("#composer #suggest").click();
  assert.equal(await dialog.locator("#autoFollowups").isChecked(),true);
  await frame.waitForFunction(value=>document.querySelector("#suggestionText").value===value,quality.idea);
  assert.equal(await draft.inputValue(),"");
  const editedIdea=quality.idea+" Include the sample filenames.";
  await dialog.locator("#suggestionText").fill(editedIdea);
  await dialog.locator("#useSuggestion").click();
  assert.equal(await draft.inputValue(),editedIdea);
  assert.equal(await rows.count(),resumedRows);
  for (const action of ["dismissFollowup","useFollowup"]) {
    await draft.fill(quality.progress);
    await frame.locator("#send").click();
    await frame.locator("#followupPreview").getByText(quality.followup,{exact:true}).waitFor();
    assert.equal(await draft.inputValue(),"");
    await frame.locator("#"+action).click();
    await frame.locator("#followupPreview").waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(),action==="useFollowup"?quality.followup:"");
  }
  const completed=JSON.parse(await fs.readFile(file,"utf8"));
  assert.equal(completed.ledger.filter(row=>row.kind==="suggestion" && row.status==="success").length,5);
  assert.equal(completed.messages.length+completed.historyParts.messages.reduce((n,part)=>n+part.count,0),quality.count+4);
  await draft.fill("");
};
