const assert = require("node:assert/strict");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function memoryDrafts(page,app) {
  const dialog=page.locator("#memoryDialog");
  const leave=page.locator("#memoryLeave");
  const text=dialog.locator("#memoryText");
  const rows=dialog.locator("#memoryRows");
  const origin=dialog.locator("#memoryOriginFilter");
  const active=rows.locator('[aria-current="true"]');
  const noteButton=id=>rows.locator('[data-note-id="'+id+'"]');
  const newNote=dialog.locator("#memoryNew");
  const open=()=>clickTool(page,"#memory");
  const findNote=note=>rows.getByRole("button").filter({hasText:note}).getAttribute("data-note-id");
  const prefix="A build detail for the private fixture workspace. ".repeat(2);
  const original=prefix+"Use the local build number.";
  const edited=prefix+"Use the reviewed build number.";
  const fresh="Run the workspace checks.";

  await open();
  await dialog.locator("#memoryFields:not(:disabled)").waitFor();
  assert.ok(await newNote.isHidden() && await text.isVisible(),"A wide empty memory opens directly in the first note");
  assert.ok(await dialog.evaluate(el=>{
    const bounds=id=>el.querySelector(id).getBoundingClientRect();
    const scope=bounds("#memoryScope"), apply=bounds("#memoryApplyMode"), note=bounds("#memoryText");
    return scope.top===apply.top && scope.right<apply.left && apply.bottom<note.top &&
      Math.abs(scope.left-note.left)<1 && Math.abs(apply.right-note.right)<1 &&
      bounds("#memoryOpenFile").width<note.width;
  }),"Scope and timing share a row aligned to the note edges and the Markdown action is compact");
  assert.ok(await dialog.locator("#memoryQuery").isHidden() && await dialog.locator("#memoryFilter").isHidden());
  assert.ok(await origin.isHidden());
  if (await dialog.locator("#memoryLevels").isHidden()) await dialog.locator("#memorySettings > summary").click();
  await require("../../editor/tests/memory-levels.cjs")(page);
  await text.fill(original);
  await dialog.locator("#memorySave").click();
  const id=await findNote(original.slice(0,80));
  await noteButton(id).click();
  const applyMode=dialog.getByRole("combobox",{name:"Apply note"});
  assert.equal(await applyMode.inputValue(),"relevant");
  assert.equal(await active.locator("small b").innerText(),"When relevant");
  await applyMode.selectOption("always");
  assert.equal(await active.locator("small b").innerText(),"Always");
  await dialog.locator("#memorySave").click();
  await dialog.locator("#memoryFields:not(:disabled)").waitFor();
  await text.fill(edited);
  await newNote.click();
  await dialog.locator("#memoryScope").selectOption("workspace");
  await text.fill(fresh);
  await noteButton(id).click();
  assert.equal(await text.inputValue(),edited);
  assert.match(await active.innerText(),/Unsaved/);
  const query=dialog.locator("#memoryQuery"), filter=dialog.locator("#memoryFilter");
  await query.fill("reviewed private");
  assert.equal(await active.getAttribute("data-note-id"),id);
  await dialog.locator("#memoryNext").click();
  assert.equal(await text.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"private");
  assert.equal(await text.inputValue(),edited);
  await query.fill("REVIEWED");
  assert.equal(await active.getAttribute("data-note-id"),id);
  assert.match(await active.innerText(),/….*reviewed/);
  assert.equal(await active.locator("mark").innerText(),"reviewed");
  assert.equal(await active.locator("small b").innerText(),"Always");
  await filter.selectOption("workspace");
  assert.equal(await dialog.locator("#memoryMatches").innerText(),"No matching notes.");
  assert.ok(await query.isVisible() && await filter.isVisible() && await dialog.locator("#memoryIntro").isHidden());
  await dialog.locator("#memoryReset").click();
  assert.equal(await query.inputValue(),"");
  assert.equal(await filter.inputValue(),"");
  await origin.selectOption("learned");
  assert.equal(await dialog.locator("#memoryMatches").innerText(),"No matching notes.");
  assert.ok(await origin.isVisible() && await dialog.locator("#memoryIntro").isHidden());
  await dialog.locator("#memoryReset").click();
  assert.equal(await origin.inputValue(),"");
  assert.ok(await noteButton(id).isVisible());
  await query.fill("REVIEWED");
  await filter.selectOption("user");
  assert.equal(await active.getAttribute("data-note-id"),id);
  assert.equal(await text.inputValue(),edited);
  await query.fill("");
  await filter.selectOption("");
  await page.keyboard.press("Escape");
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"memory-unsaved-notes.png")});
  assert.equal(await leave.locator("#memoryDraftReview button").count(),2);
  await leave.getByRole("button",{name:"Keep editing"}).click();
  await newNote.click();
  assert.equal(await text.inputValue(),fresh);
  assert.equal(await dialog.locator("#memoryScope").inputValue(),"workspace");

  await dialog.locator("#closeMemory").click();
  await leave.getByRole("button",{name:"Save",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  await open();
  const second=await findNote(fresh);
  assert.equal(await findNote(edited.slice(0,80)),id);
  await noteButton(id).click();
  await text.fill("Discard this change.");
  await dialog.locator("#closeMemory").click();
  await leave.getByRole("button",{name:"Discard",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  await open();
  await dialog.locator("#memoryFields:not(:disabled)").waitFor();
  const size=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
  const resize=async dimensions=>{
    await app.evaluate(({BrowserWindow},next)=>BrowserWindow.getAllWindows()[0].setContentSize(...next), dimensions);
    await page.waitForFunction(([width,height])=>innerWidth===width && innerHeight===height, dimensions);
  };
  await resize([640,640]);
  try {
    const settings=dialog.locator("#memorySettings > summary");
    await dialog.locator("#memoryLevels").waitFor({state:"hidden"});
    assert.match(await settings.innerText(),/Memory (on|off)/);
    await settings.press("Enter");
    assert.ok(await dialog.locator("#memoryLevels").isVisible());
    await settings.press("Enter");
    await noteButton(id).focus();
    await noteButton(id).press("Enter");
    assert.ok(await rows.isHidden());
    assert.ok(await text.evaluate(el=>document.activeElement===el));
    await resize([640,420]);
    assert.ok(await dialog.evaluate(element=>{
      const body=element.querySelector(".memory-editor-body"), footer=element.querySelector(".memory-actions");
      const before=footer.getBoundingClientRect();
      body.scrollTop=body.scrollHeight;
      return body.scrollTop>0 && before.top===footer.getBoundingClientRect().top &&
        before.bottom<=element.getBoundingClientRect().bottom && before.top>=0;
    }),"Scrolling a short note editor keeps both actions in view");
    await dialog.locator("#memoryBack").press("Enter");
    assert.ok(await noteButton(id).evaluate(el=>document.activeElement===el));
    assert.ok(await text.isHidden());
  } finally { await resize(size); }
  await noteButton(id).click();
  assert.equal(await text.inputValue(),edited);
  await filter.selectOption("workspace");
  await newNote.click();
  assert.equal(await dialog.locator("#memoryScope").inputValue(),"workspace");
  await filter.selectOption("");
  await origin.selectOption("manual");
  await noteButton(id).click();
  await dialog.locator("#memoryRemove").click();
  await noteButton(id).waitFor({state:"detached"});
  await dialog.locator("#memoryUndoRemove").click();
  await noteButton(id).waitFor();
  assert.equal(await active.getAttribute("data-note-id"),id);
  assert.equal(await text.inputValue(),edited);
  assert.equal(await applyMode.inputValue(),"always");
  for (const key of [id,second]) {
    await noteButton(key).click();
    assert.equal(await applyMode.inputValue(),key===id ? "always" : "relevant");
    await dialog.locator("#memoryRemove").click();
    await noteButton(key).waitFor({state:"detached"});
  }
  await dialog.locator("#closeMemory").click();
};
