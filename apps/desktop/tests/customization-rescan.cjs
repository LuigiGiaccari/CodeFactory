const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {openWritingTools}=require("../../editor/tests/conversation-tools.cjs");

module.exports=async function verifyCustomizationRescan(page,workspace) {
  const skills=path.join(workspace,".codefactory","skills"), agents=path.join(workspace,".codefactory","agents");
  await Promise.all([fs.mkdir(skills,{recursive:true}),fs.mkdir(agents,{recursive:true})]);
  const keep=path.join(skills,"fixture-keep.md"), gone=path.join(skills,"fixture-gone.md");
  const fresh=path.join(skills,"fixture-new.md"), reviewer=path.join(agents,"fixture-reviewer.md");
  try {
    for (const file of [keep,gone,reviewer]) await fs.writeFile(file,"Inspect the fixture.",{flag:"wx"});
    const dialog=page.locator("#customizationsDialog");
    const check=name=>dialog.getByRole("checkbox",{name:"Use "+name+" in this chat"});
    const agent=dialog.getByRole("radio",{name:"Use fixture-reviewer in this chat"});
    const generic=dialog.getByRole("radio",{name:"Generic agent"});
    const apply=dialog.getByRole("button",{name:"Apply to chat",exact:true});
    const showSkills=()=>dialog.getByRole("button",{name:"Skills",exact:true}).click();
    const showAgents=()=>dialog.getByRole("button",{name:"Agents",exact:true}).click();
    const open=async()=>{
      await openWritingTools(page);
      await page.locator("#customizations").click();
    };
    const rescan=()=>dialog.getByRole("button",{name:"Rescan files"}).click();
    await open();
    await showSkills();
    await require("./find-diff-and-customizations.cjs").filterSkills(dialog);
    await check("fixture-keep").check();
    await check("fixture-gone").check();
    await showAgents();
    await agent.check();
    assert.equal(await dialog.locator("#resourceSelected").textContent(),"3 selected");
    await fs.writeFile(fresh,"Inspect a new fixture.",{flag:"wx"});
    await rescan();
    await dialog.getByRole("status").filter({hasText:"1 added, 0 removed"}).waitFor();
    assert.ok(await agent.isChecked());
    await showSkills();
    await check("fixture-new").waitFor();
    assert.ok(await check("fixture-keep").isChecked());
    assert.ok(await check("fixture-gone").isChecked());
    await Promise.all([fs.unlink(gone),fs.unlink(reviewer)]);
    await rescan();
    await dialog.getByRole("status").filter({hasText:"Unavailable selections:"}).waitFor();
    const warning=await dialog.locator("#customizationsStatus").innerText();
    assert.match(warning,/fixture-gone/);
    assert.match(warning,/fixture-reviewer/);
    assert.match(warning,/0 added, 2 removed/);
    assert.ok(await check("fixture-keep").isChecked());
    assert.ok(await apply.isDisabled());
    await check("fixture-gone").uncheck();
    assert.ok(await apply.isDisabled());
    await showAgents();
    await generic.check();
    assert.ok(await apply.isEnabled());
    await dialog.getByRole("button",{name:"Close",exact:true}).click();
    await open();
    await apply.waitFor();
    await page.waitForFunction(()=>!document.querySelector("#refreshCustomizations").disabled);
    assert.equal(await generic.isChecked(),true);
    await showSkills();
    assert.equal(await check("fixture-keep").isChecked(),false);
    await dialog.getByRole("button",{name:"Close",exact:true}).click();
  } finally {
    for (const file of [keep,gone,fresh,reviewer]) await fs.rm(file,{force:true});
  }
};
