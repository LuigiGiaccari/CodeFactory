const assert = require("node:assert/strict");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function memoryDrafts(page) {
  const dialog=page.locator("#memoryDialog");
  const leave=page.locator("#memoryLeave");
  const text=dialog.locator("#memoryText");
  const list=dialog.locator("#memoryList");
  const open=()=>clickTool(page,"#memory");
  const findNote=note=>page.waitForFunction(label=>Array.from(document.querySelector("#memoryList").options)
    .find(option=>option.value && option.text.endsWith(label))?.value,note).then(handle=>handle.jsonValue());
  const original="Use the local build number.";
  const edited="Use the reviewed build number.";
  const fresh="Run the workspace checks.";

  await open();
  await text.fill(original);
  await dialog.locator("#memorySave").click();
  const id=await findNote(original);
  await list.selectOption(id);
  await text.fill(edited);
  await list.selectOption("");
  await dialog.locator("#memoryScope").selectOption("workspace");
  await text.fill(fresh);
  await list.selectOption(id);
  assert.equal(await text.inputValue(),edited);
  assert.match(await list.locator("option:checked").textContent(),/Unsaved/);
  await page.keyboard.press("Escape");
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"memory-unsaved-notes.png")});
  await leave.getByRole("button",{name:"Keep editing"}).click();
  await list.selectOption("");
  assert.equal(await text.inputValue(),fresh);
  assert.equal(await dialog.locator("#memoryScope").inputValue(),"workspace");

  await dialog.locator("#closeMemory").click();
  await leave.getByRole("button",{name:"Save",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  await open();
  const second=await findNote(fresh);
  assert.equal(await findNote(edited),id);
  await list.selectOption(id);
  await text.fill("Discard this change.");
  await dialog.locator("#closeMemory").click();
  await leave.getByRole("button",{name:"Discard"}).click();
  await dialog.waitFor({state:"hidden"});
  await open();
  await list.selectOption(id);
  assert.equal(await text.inputValue(),edited);
  for (const key of [id,second]) {
    await list.selectOption(key);
    await dialog.locator("#memoryRemove").click();
    await list.locator('option[value="'+key+'"]').waitFor({state:"detached"});
  }
  await dialog.locator("#closeMemory").click();
};
