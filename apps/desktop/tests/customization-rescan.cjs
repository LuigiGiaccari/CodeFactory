const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async function verifyCustomizationRescan(page,workspace) {
  const skills=path.join(workspace,".codefactory","skills"), agents=path.join(workspace,".codefactory","agents");
  await Promise.all([fs.mkdir(skills,{recursive:true}),fs.mkdir(agents,{recursive:true})]);
  const keep=path.join(skills,"fixture-keep.md"), gone=path.join(skills,"fixture-gone.md");
  const fresh=path.join(skills,"fixture-new.md"), reviewer=path.join(agents,"fixture-reviewer.md");
  try {
    for (const file of [keep,gone,reviewer]) await fs.writeFile(file,"Inspect the fixture.",{flag:"wx"});
    const dialog=page.locator("#customizationsDialog"), agent=dialog.locator("#customAgent");
    const check=name=>dialog.getByRole("checkbox",{name:new RegExp(name)});
    const apply=dialog.getByRole("button",{name:"Apply",exact:true});
    const open=()=>page.locator("#customizations").click();
    const rescan=()=>dialog.getByRole("button",{name:"Rescan files"}).click();
    await open();
    await check("fixture-keep").check();
    await check("fixture-gone").check();
    await agent.selectOption("workspace:.codefactory/agents/fixture-reviewer.md");
    await fs.writeFile(fresh,"Inspect a new fixture.",{flag:"wx"});
    await rescan();
    await check("fixture-new").waitFor();
    assert.ok(await check("fixture-keep").isChecked());
    assert.ok(await check("fixture-gone").isChecked());
    assert.match(await agent.inputValue(),/fixture-reviewer/);
    await Promise.all([fs.unlink(gone),fs.unlink(reviewer)]);
    await rescan();
    await dialog.getByRole("status").filter({hasText:"Unavailable selections:"}).waitFor();
    const warning=await dialog.locator("#customizationsStatus").innerText();
    assert.match(warning,/fixture-gone/);
    assert.match(warning,/fixture-reviewer/);
    assert.ok(await check("fixture-keep").isChecked());
    assert.ok(await apply.isDisabled());
    await check("fixture-gone").uncheck();
    assert.ok(await apply.isDisabled());
    await agent.selectOption("");
    assert.ok(await apply.isEnabled());
    await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
    await open();
    await apply.waitFor();
    await page.waitForFunction(()=>!document.querySelector("#refreshCustomizations").disabled);
    assert.equal(await check("fixture-keep").isChecked(),false);
    assert.equal(await agent.inputValue(),"");
    await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  } finally {
    for (const file of [keep,gone,fresh,reviewer]) await fs.rm(file,{force:true});
  }
};
