const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {png} = require("../../../tests/attachment-fixture.cjs");

const prompt = "Review the public method in revision.js";
const targetedPrompt = "Review the timeout again using a targeted edit.";
const note = "Preserve the public interface.";
const nameComment = "Keep the public method name.";
const valueComment = "Use an integer for the default timeout.";
const filename = "revision.js";
const limits=Array.from({length:10},(_,i)=>"// Option "+i+"\nexport const enabled"+i+" = false;\n").join("");
const current = "export function existing() { return 1; }\n\n// Default in seconds\nexport const timeout = 30;\n"+limits;
const first = current.replace("existing","renamed").replace("30","3.5").replaceAll(" = false;"," = true;");
const revised = current.replace("30","4");

function reply(body) {
  const user = body.messages.findLast(message=>message.role==="user")?.content;
  if (user !== prompt && user !== targetedPrompt) return;
  const last = body.messages.at(-1);
  const second = last.role === "tool";
  const targeted = user === targetedPrompt;
  if (targeted && second && !last.content.includes(valueComment)) return;
  if (!targeted && second && ![note,filename,nameComment,valueComment,"Old lines 1 · New lines 1","Old lines 4 · New lines 4",
    "+ export function renamed()", "- export const timeout = 30;"].every(part=>last.content.includes(part))) return;
  const edit = targeted ? {name:"replace_text",arguments:JSON.stringify({path:filename,oldText:"timeout = 4",newText:second?"timeout = 5":"timeout = 5.5"})} :
    {name:"write_file",arguments:JSON.stringify({path:filename,content:second?revised:first})};
  const message = {role:"assistant",content:null,tool_calls:[{id:second?"revised-edit":"initial-edit",type:"function",
    function:edit}]};
  return {choices:[{message,finish_reason:"tool_calls"}],usage:{prompt_tokens:4,completion_tokens:2}};
}

async function verify({app,page,root,calls,openReview,send,waitIdle,pass}) {
  const text = path.join(root,"facts.txt"), image = path.join(root,"reference.png"), binary = path.join(root,"invalid.bin");
  await fs.writeFile(text,"Facts for review");
  await fs.writeFile(image,png);
  await fs.writeFile(binary,Buffer.from([0,2,4]));
  const before = calls.length;
  await app.evaluate(({dialog},files)=>{
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async (_window,options)=>{
      dialog.showOpenDialog = original;
      if (!options.properties.includes("multiSelections")) throw Error("The picker only accepts one file.");
      return {canceled:false,filePaths:files};
    };
  },[text,image,binary]);
  await page.locator("#attachToggle").click();
  await page.locator("#attach").click();
  await page.locator("#status").filter({hasText:"invalid.bin"}).waitFor();
  assert.match(await page.locator("#status").innerText(),/2 files attached.*invalid.bin.*UTF-8/s);
  await page.getByRole("button",{name:"Preview facts.txt",exact:true}).click();
  await page.locator("#attachmentText").getByText("Facts for review",{exact:true}).waitFor();
  await page.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Remove facts.txt",exact:true}).click();
  await page.locator("#undoAttachmentRemoval").waitFor();
  await fs.writeFile(text,"Edited after the original attachment was removed.");
  await page.locator("#undoAttachmentRemoval").click();
  await page.getByRole("button",{name:"Preview facts.txt",exact:true}).click();
  assert.deepEqual(await page.locator(".attachment-name").allTextContents(),["facts.txt","reference.png"]);
  await page.locator("#attachmentText").getByText("Facts for review",{exact:true}).waitFor();
  await page.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Remove facts.txt",exact:true}).click();
  await page.getByRole("button",{name:"Remove reference.png",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector("#attachment").childElementCount);
  // Chromium's native drag data carries filesystem-backed Files, as Explorer does.
  const cdp = await page.context().newCDPSession(page);
  try {
    const box = await page.locator("#prompt").boundingBox();
    const payload = {x:Math.round(box.x+10),y:Math.round(box.y+10),data:{items:[],files:[image,text,binary],dragOperationsMask:1}};
    for (const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,...payload});
  } finally { await cdp.detach(); }
  await page.getByRole("button",{name:"Preview reference.png",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#attachmentImage").naturalWidth===2);
  await page.locator("#closeAttachments").click();
  assert.equal(await page.locator("#attachment .attachment-chip").count(),2);
  assert.equal(calls.length,before);
  await page.getByRole("button",{name:"Remove facts.txt",exact:true}).click();
  await page.getByRole("button",{name:"Remove reference.png",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector("#attachment").childElementCount);
  pass("Mixed picker and Explorer drop stage individual text and image snapshots, explain skipped files and send nothing");

  const target = path.join(root,filename);
  await fs.writeFile(target,current);
  const original = await openReview(app,()=>send(page,prompt));
  await original.getByRole("button",{name:"Request changes…"}).click();
  assert.equal(await original.locator("#send-revision").isDisabled(),true);
  await original.locator("#cancel-revision").click();
  await original.locator("#comment-hunk").click();
  await original.locator("#hunk-note").fill("Temporary wording");
  const picker=original.getByLabel("Jump to change");
  await picker.selectOption({label:"Change 12 · Old 24 · New 24"});
  assert.equal(await original.locator("#change-position").textContent(),"Change 12 of 12");
  await picker.selectOption({label:"Change 2 · Old 4 · New 4"});
  assert.match(await picker.locator("option").first().textContent(),/Comment$/);
  await original.locator("#comment-hunk").click();
  await original.locator("#hunk-note").fill(valueComment);
  await original.locator("#remove-hunk-note").click();
  assert.equal(await original.locator("#hunk-note").isHidden(),true);
  await original.locator("#comment-hunk").click();
  await original.locator("#hunk-note").fill(valueComment);
  await original.getByRole("button",{name:"Full proposed file"}).click();
  await original.getByRole("button",{name:"Request changes…"}).click();
  await original.getByLabel("What should change in this proposal?").fill(note);
  await original.getByRole("button",{name:"Change 1 · Temporary wording",exact:true}).press("Enter");
  assert.equal(await original.locator("#hunk-note").evaluate(node=>node===document.activeElement),true);
  assert.equal(await original.locator("#change-position").textContent(),"Change 1 of 12");
  assert.ok(await original.locator("#replacement-diff").isVisible());
  assert.equal(await original.locator("#hunk-note").inputValue(),"Temporary wording");
  await original.locator("#hunk-note").fill(nameComment);
  const unsent=original.getByRole("dialog",{name:"You have unsent review feedback"});
  await original.locator("#decline").press("Escape");
  await unsent.waitFor();
  assert.equal(await unsent.getByRole("button",{name:"Keep reviewing"}).evaluate(el=>el===document.activeElement),true);
  await unsent.press("Escape");
  await unsent.waitFor({state:"hidden"});
  assert.equal(await original.locator("#hunk-note").inputValue(),nameComment);
  assert.equal(await original.locator("#hunk-note").evaluate(el=>el===document.activeElement),true);
  await original.getByRole("button",{name:"Request changes…"}).click();
  assert.equal(await original.locator("#send-revision").isEnabled(),true);
  assert.deepEqual(await original.locator("#revision-summary li").allTextContents(),["Change 1 · "+nameComment,"Change 2 · "+valueComment]);
  assert.equal(await original.getByLabel("What should change in this proposal?").inputValue(),note);
  const nativeReview=await app.browserWindow(original);
  await nativeReview.evaluate(win=>win.close());
  await unsent.waitFor();
  await unsent.getByRole("button",{name:"Keep reviewing"}).click();
  assert.equal(await original.getByLabel("What should change in this proposal?").inputValue(),note);
  assert.equal(await original.locator("#revision-note").evaluate(el=>el===document.activeElement),true);
  await original.locator("#cancel-revision").click();
  await original.locator("#decline").click();
  const next = await openReview(app,()=>unsent.getByRole("button",{name:"Send feedback"}).click());
  assert.equal(await next.locator("#hunk-note").isHidden(),true);
  assert.equal(await next.getByLabel("Jump to change").isVisible(),false);
  await next.locator("#comment-hunk").click();
  await next.locator("#hunk-note").fill("Check this latest proposal.");
  await next.getByRole("button",{name:"Compare with previous proposal"}).click();
  assert.equal(await next.getByLabel("Jump to change").locator("option").count(),12);
  assert.equal(await next.locator("#previous-general").textContent(),note);
  assert.deepEqual(await next.locator("#previous-comments article p").allTextContents(),[nameComment,valueComment]);
  await next.getByRole("button",{name:"Show change 2"}).click();
  assert.match(await next.locator("#replacement-diff .removed code").innerText(),/timeout = 3.5/);
  assert.match(await next.locator("#replacement-diff .added code").innerText(),/timeout = 4/);
  await next.locator("#previous-file summary").click();
  await next.waitForFunction(expected=>document.querySelector("#previous-file pre").textContent === expected,first);
  await next.getByRole("button",{name:"Request changes…"}).click();
  await next.getByRole("button",{name:"Change 1 · Check this latest proposal.",exact:true}).click();
  assert.equal(await next.locator("#compare-previous").getAttribute("aria-pressed"),"false");
  assert.equal(await next.locator("#hunk-note").inputValue(),"Check this latest proposal.");
  assert.equal(await next.getByLabel("Jump to change").isVisible(),false);
  await next.locator("#remove-hunk-note").click();
  await next.getByRole("button",{name:"Full proposed file"}).click();
  assert.equal(await next.locator("#complete-proposal").textContent(),revised);
  assert.equal(await fs.readFile(target,"utf8"),current);
  await next.getByRole("button",{name:"Apply change"}).click();
  await waitIdle(page);
  assert.equal(await fs.readFile(target,"utf8"),revised);
  pass("Edited comments from two changes and general feedback reach a fresh review without writing the first proposal");
  const targeted = await openReview(app,()=>send(page,targetedPrompt));
  await targeted.locator("#contents").getByText(/timeout = 5.5/).waitFor();
  assert.equal(await targeted.locator("#compare-previous").isVisible(),false);
  await targeted.locator("#comment-hunk").click();
  await targeted.locator("#hunk-note").fill(valueComment);
  await targeted.locator("#request-revision").click();
  const nextTarget = await openReview(app,()=>targeted.locator("#send-revision").click());
  await nextTarget.locator("#compare-previous").click();
  assert.match(await nextTarget.locator("#replacement-diff .removed code").innerText(),/timeout = 5.5/);
  assert.match(await nextTarget.locator("#previous-comments").innerText(),/Edited · revised line 4/);
  await nextTarget.locator("#compare-previous").click();
  assert.match(await nextTarget.locator("#contents .diff-removed").innerText(),/timeout = 4/);
  await nextTarget.locator("#comment-hunk").click();
  await nextTarget.locator("#hunk-note").fill("Do not apply this edit.");
  await nextTarget.locator("#decline").click();
  await nextTarget.getByRole("button",{name:"Discard feedback and decline"}).click();
  await waitIdle(page);
  assert.equal(await fs.readFile(target,"utf8"),revised);
  pass("A separate targeted-edit request compares its own prior proposal and retains the workspace file when declined");
}

module.exports = {verify,reply};
