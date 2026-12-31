const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {openWritingTools}=require("../../editor/tests/conversation-tools.cjs");

module.exports=async function verifyCustomizationRescan(app,page,workspace) {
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
    const apply=dialog.locator("#saveCustomizations");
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
    const builtin=dialog.locator(".resource-row").filter({hasText:"Trace a memory"});
    await builtin.getByText("On demand",{exact:true}).waitFor();
    const policyFilter=dialog.locator("#resourceFilter");
    await policyFilter.fill(await builtin.locator("summary").first().evaluate(el=>el.firstChild.textContent));
    const columns=()=>builtin.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length);
    assert.ok(await dialog.locator("#resourcePolicy").isHidden());
    assert.match(await dialog.locator("#resourceCount").innerText(),/Shown on demand/);
    assert.equal(await columns(),3);
    assert.ok(await builtin.locator(".resource-on-demand").getAttribute("aria-label"));
    await policyFilter.fill("");
    assert.equal(await dialog.locator("#resourcePolicy").innerText(),"In chat");
    assert.equal(await columns(),4);
    assert.equal(await builtin.getByRole("checkbox").count(),0);
    assert.ok(await builtin.getByRole("switch").isChecked());
    const summaryTone=()=>dialog.locator(".resource-summary").evaluate(node=>getComputedStyle(node).backgroundColor);
    const emptyTone=await summaryTone();
    assert.equal(await apply.innerText(),"Done");
    await check("fixture-keep").check();
    assert.equal(await apply.innerText(),"Apply changes (1)");
    assert.notEqual(await summaryTone(),emptyTone,"Only active chat selections highlight the chat summary");
    assert.match(await dialog.locator("#resourceChatTokens").textContent(),/~[\d,]+ tokens in chat/);
    const workspaceSummary=await dialog.locator(".resource-bulk").boundingBox();
    const chatSummary=await dialog.locator(".resource-summary").boundingBox();
    assert.ok(chatSummary.y>=workspaceSummary.y+workspaceSummary.height && chatSummary.x===workspaceSummary.x);
    assert.equal(await dialog.locator(".resource-on-demand").first().innerText(),"On demand");
    assert.equal(await dialog.locator(".resource-actions .scope-save").innerText(),"Workspace changes save immediately");
    assert.equal(await dialog.locator("#resourceBulkName").innerText(),"Workspace");
    assert.equal(await dialog.locator(".resource-bulk .scope-save").count(),0);
    assert.match(await dialog.locator("#resourceCount").textContent(),/of \d+ enabled/);
    assert.deepEqual(await dialog.locator(".resource-columns > *").allTextContents(),["Instructions","Tokens","WorkspaceAll","In chat"]);
    const bulk=dialog.getByRole("checkbox",{name:"Enable all skills in this workspace"});
    const aligned=async()=>{
      const group=bulk.locator("..");
      assert.equal(await group.innerText(),"All");
      assert.ok(await bulk.isVisible());
      const all=await group.boundingBox(), individual=await dialog.locator("#resourceRows [role=switch]").first().boundingBox();
      assert.ok(Math.abs((all.x+all.width/2)-(individual.x+individual.width/2))<1,"The labeled All control aligns with individual switches");
    };
    await aligned();
    assert.ok(await check("fixture-keep").evaluate(input=>{
      const enable=input.previousElementSibling;
      return enable.matches('[role="switch"]') && enable.getBoundingClientRect().right<input.getBoundingClientRect().left;
    }),"Workspace enablement precedes the chat selection visually and by keyboard");
    assert.ok(await check("fixture-keep").evaluate(input=>
      getComputedStyle(input.closest(".resource-row")).boxShadow!=="none"));
    const column = await dialog.locator(".resource-columns .resource-tokens").boundingBox();
    const sizes = await dialog.locator("#resourceRows .resource-tokens").evaluateAll(nodes =>
      nodes.map(node=>node.getBoundingClientRect().right));
    assert.ok(sizes.length>=2 && sizes.every(x=>Math.abs(x-column.x-column.width)<2),
      "Token estimates line up with the right edge of their heading");
    const windowSize=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
    try {
      for (const size of [[760,560],[460,440]]) {
        await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),size);
        await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,size);
        const bounds=()=>dialog.evaluate(dialog=>{
          const rows=dialog.querySelector("#resourceRows").getBoundingClientRect();
          const footer=dialog.querySelector(".resource-actions").getBoundingClientRect();
          return {rowsHeight:rows.height,rowsBottom:rows.bottom,footerTop:footer.top,footerBottom:footer.bottom,dialogBottom:dialog.getBoundingClientRect().bottom};
        });
        const before=await bounds();
        await aligned();
        assert.ok(before.rowsHeight>0 && before.rowsBottom<=before.footerTop && before.footerBottom<=before.dialogBottom,JSON.stringify(before));
        assert.ok(await dialog.locator("#resourceRows").evaluate(rows=>{rows.scrollTop=rows.scrollHeight;return rows.scrollTop>0;}));
        assert.deepEqual(await bounds(),before);
      }
    } finally {
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),windowSize);
    }
    const filter=dialog.getByRole("searchbox",{name:"Filter by name"});
    const statusFilter=dialog.getByRole("combobox",{name:"Filter by status"});
    await statusFilter.selectOption("selected");
    assert.ok(await bulk.isDisabled());
    assert.equal(await dialog.locator("#resourceClear").innerText(),"Clear filters to change all");
    assert.equal(await dialog.locator("#resourceBulkCount").innerText(),"All");
    assert.ok(await check("fixture-keep").isChecked());
    assert.equal(await check("fixture-gone").count(),0);
    await statusFilter.selectOption("all");
    await filter.fill("FIXTURE-GONE");
    await showAgents();
    assert.equal(await filter.inputValue(),"");
    await showSkills();
    assert.equal(await filter.inputValue(),"FIXTURE-GONE");
    const result=dialog.locator("#resourceRows details");
    await result.locator("summary").click();
    await result.getByRole("button",{name:"Read instructions"}).click();
    await page.locator("#resourcePreview").filter({hasText:"Inspect the fixture."}).waitFor();
    await page.locator("#resourceDone").click();
    assert.equal(await filter.inputValue(),"FIXTURE-GONE");
    assert.equal(await check("fixture-keep").count(),0);
    await check("fixture-gone").check();
    await filter.fill("");
    assert.ok(await check("fixture-keep").isChecked());
    await showAgents();
    assert.equal(await generic.evaluate(input=>getComputedStyle(input).gridColumnStart),"4");
    await agent.check();
    assert.equal(await dialog.locator("#resourceSelected").textContent(),"3 selected");
    await fs.writeFile(fresh,"Inspect a new fixture.",{flag:"wx"});
    await rescan();
    await dialog.getByRole("status").filter({hasText:"1 added, 0 removed"}).waitFor();
    await rescan();
    await dialog.getByRole("status").filter({hasText:"0 added, 0 removed"}).waitFor();
    await dialog.locator("#resourceChanges").click();
    assert.match(await page.locator("#resourceReviewList").innerText(),/fixture-new/);
    await page.locator("#resourceDone").click();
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
    const disabledRow=dialog.locator(".resource-row").filter({has:page.getByRole("checkbox",{name:"Use fixture-gone in this chat"})});
    assert.equal(await disabledRow.locator(".resource-off").innerText(),"Off");
    assert.ok(await check("fixture-gone").isChecked(),"Unavailable choices remain selected until explicitly cleared");
    assert.ok(await apply.isDisabled());
    await check("fixture-gone").uncheck();
    assert.ok(await apply.isDisabled());
    await showAgents();
    await generic.check();
    assert.ok(await apply.isEnabled());
    await dialog.getByRole("button",{name:"Close skills and agents",exact:true}).click();
    await page.locator("#resourceKeep").click();
    assert.ok(await check("fixture-keep").count()===0);
    await showSkills();
    assert.ok(await check("fixture-keep").isChecked());
    await dialog.getByRole("button",{name:"Close skills and agents",exact:true}).click();
    await page.locator("#resourceDiscard").click();
    await open();
    await apply.waitFor();
    await page.waitForFunction(()=>!document.querySelector("#refreshCustomizations").disabled);
    await showAgents();
    assert.equal(await generic.isChecked(),true);
    await showSkills();
    assert.equal(await check("fixture-keep").isChecked(),false);
    await dialog.getByRole("button",{name:"Close skills and agents",exact:true}).click();
  } finally {
    for (const file of [keep,gone,fresh,reviewer]) await fs.rm(file,{force:true});
  }
};
