const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function planDrafts(page,home,original,reviewed) {
  const dialog=page.locator("#planDialog"), leave=page.locator("#planLeave");
  const field=dialog.getByRole("textbox",{name:"Plan Markdown"});
  const status=dialog.getByRole("status");
  const open=()=>clickTool(page,"#showPlan");
  const sessionId=await page.locator("#sessions").inputValue();
  const plans=path.join(home,"plans");
  const files=await fs.readdir(plans,{recursive:true});
  const relative=files.find(file=>path.basename(file)==="PLAN.md" && path.basename(path.dirname(file))===sessionId);
  assert.ok(relative,"Expected the fixture conversation's private plan");
  const savedPath=path.join(plans,relative);

  await open();
  await dialog.getByRole("button",{name:"Edit plan"}).click();
  await field.fill("A temporary draft");
  await page.keyboard.press("Escape");
  await leave.getByRole("button",{name:"Keep editing"}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),"planKeep");
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"plan-unsaved-changes.png")});
  await leave.getByRole("button",{name:"Keep editing"}).click();
  assert.equal(await field.inputValue(),"A temporary draft");
  await dialog.getByRole("button",{name:"Close saved plan"}).click();
  await leave.getByRole("button",{name:"Discard changes"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await fs.readFile(savedPath,"utf8"),original);

  await open();
  await dialog.getByRole("button",{name:"Edit plan"}).click();
  const recovered=reviewed+"Review this additional step.\n";
  await field.fill(recovered);
  await page.reload();
  await open();
  await field.waitFor();
  assert.equal(await field.inputValue(),recovered);
  assert.equal(await status.textContent(),"Unsaved draft restored.");

  const competingEdit=original+"\nAnother window reviewed this step.\n";
  await fs.writeFile(savedPath,competingEdit);
  await dialog.getByRole("button",{name:"Close saved plan"}).click();
  await leave.getByRole("button",{name:"Save and close"}).click();
  await status.filter({hasText:"plan changed"}).waitFor();
  assert.equal(await fs.readFile(savedPath,"utf8"),competingEdit);
  assert.equal(await field.inputValue(),recovered);
  await dialog.getByRole("button",{name:"Review latest saved plan"}).click();
  await dialog.locator("#planText").filter({hasText:"Another window reviewed"}).waitFor();
  assert.equal(await field.inputValue(),recovered);
  await page.keyboard.press("Escape");
  await leave.getByRole("button",{name:"Save and close"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await fs.readFile(savedPath,"utf8"),recovered);
  await open();
  await dialog.getByRole("button",{name:"Edit plan"}).waitFor();
  assert.equal(await dialog.locator("#planText").textContent(),recovered);
  await dialog.getByRole("button",{name:"Edit plan"}).click();
  await field.fill(reviewed);
  await dialog.getByRole("button",{name:"Save plan",exact:true}).click();
  await status.filter({hasText:"Plan saved."}).waitFor();
  assert.equal(await fs.readFile(savedPath,"utf8"),reviewed);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
};
