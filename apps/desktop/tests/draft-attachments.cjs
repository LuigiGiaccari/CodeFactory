const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {png} = require("../../../tests/attachment-fixture.cjs");

const question = "Which check failed in this screenshot?";
const original = "Reviewed before restart.";

module.exports.prepare = async function({app,page,home,model,selectPath}) {
  const prompt = page.locator("#prompt");
  await page.locator("#mode").selectOption("ask");
  await page.locator("#models").click();
  await page.locator('[data-model="'+model+'"] .model-choice').click();
  await prompt.fill(question);
  await prompt.evaluate((element,bytes)=>{
    const data=new DataTransfer();
    data.items.add(new File([Uint8Array.from(bytes)],"Run.png",{type:"image/png"}));
    element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  },[...png]);
  await page.locator(".attachment-thumbnail").waitFor();
  for (const name of ["notes.txt","check.txt"]) {
    const file=path.join(home,name);
    await fs.writeFile(file,original);
    await selectPath(app,page,"#attach",file);
    if (name==="check.txt") await page.getByRole("button",{name:"3 files",exact:true}).click();
    await page.getByRole("button",{name:"Preview "+name,exact:true}).waitFor();
  }
  await fs.writeFile(path.join(home,"notes.txt"),"Changed after attachment.");
  const location=path.join(home,"desktop","draft-attachments");
  const dirs=await fs.readdir(location);
  assert.equal(dirs.length,1,"Only the active draft owns snapshots");
  const dir=path.join(location,dirs[0]);
  const items=JSON.parse(await fs.readFile(path.join(dir,"items.json")));
  // Simulate one unavailable cached payload without changing the saved manifest.
  await fs.unlink(path.join(dir,items.find(item=>item.name==="check.txt").id));
};

module.exports.verify = async function({app,page,home,model,selectPath,pass}) {
  assert.equal(await page.locator("#prompt").inputValue(),question);
  assert.equal(await page.locator("#mode").inputValue(),"ask");
  assert.equal(await page.locator("#models").evaluate(button=>button.value),model);
  await page.getByRole("button",{name:"Preview Run.png"}).click();
  assert.ok(await page.locator("#draftItemsToggle").isHidden(),"A missing attachment must remain visible for repair");
  await page.waitForFunction(()=>document.querySelector("#attachmentImage").naturalWidth===2);
  await page.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Preview notes.txt"}).click();
  await page.getByText(original,{exact:true}).waitFor();
  await page.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Remove Run.png"}).click();
  await page.getByRole("button",{name:"Reattach check.txt"}).waitFor();
  assert.equal(await page.locator("#send").isDisabled(),true);
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"desktop-draft-recovery.png")});
  await selectPath(app,page,'[aria-label="Reattach check.txt"]',path.join(home,"check.txt"));
  await page.getByRole("button",{name:"Preview check.txt"}).waitFor();
  assert.equal(await page.locator("#send").isEnabled(),true);
  for (const name of ["check.txt","notes.txt"]) await page.getByRole("button",{name:"Remove "+name}).click();
  await page.waitForFunction(()=>document.querySelectorAll(".attachment-chip").length === 0);
  assert.deepEqual(await fs.readdir(path.join(home,"desktop","draft-attachments")),[]);
  const originalProfile = path.join(home,"profile.json");
  const replacementProfile = path.join(home,"replacement-model.json");
  const profile = JSON.parse(await fs.readFile(originalProfile,"utf8"));
  profile.models = [{id:"replacement"}];
  profile.profiles[0].pool = ["replacement"];
  await fs.writeFile(replacementProfile,JSON.stringify(profile));
  await selectPath(app,page,"#setup",replacementProfile);
  await page.getByText("Draft model “"+model+"” is unavailable. Choose a model before sending.").waitFor();
  assert.equal(await page.locator("#send").isDisabled(),true);
  assert.equal(await page.locator("#improve").isDisabled(),true);
  await page.locator("#prompt").press("Control+Enter");
  assert.equal(await page.locator("#prompt").inputValue(),question);
  assert.equal(await page.locator("#chat article").count(),0);
  await page.locator("#models").click();
  await page.locator("#modelAutomatic").click();
  assert.equal(await page.locator("#send").isEnabled(),true);
  assert.equal(await page.locator("#improve").isEnabled(),true);
  await selectPath(app,page,"#setup",originalProfile);
  await page.locator('#modelList [data-model="'+model+'"]').waitFor({state:"attached"});
  assert.equal(await page.locator("#models").evaluate(button=>button.value),"");
  await page.locator("#mode").selectOption("act");
  await page.locator("#prompt").fill("");
  pass("Restart restores the New draft's Ask mode and explicit model; removing that model blocks Send until a replacement is chosen");
  pass("A full restart restores draft text, pasted image and reviewed text; unavailable snapshots block Send until reattached or removed");
};
