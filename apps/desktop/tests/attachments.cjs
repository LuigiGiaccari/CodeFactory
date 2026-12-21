const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const sample=require("../../../tests/attachment-fixture.cjs");

module.exports=async function verify({app,page,home,port,calls,selectPath,waitIdle}) {
  const project=path.join(home,"selected-source");
  await fs.mkdir(project);
  const source=path.join(project,"swatch.js"), image=path.join(project,"swatch.png");
  await fs.writeFile(source,[sample.outside,sample.selected,sample.outside].join("\r\n"));
  await fs.writeFile(image,sample.png);
  const profile=path.join(home,"image-profile.json");
  await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+port+"/v1",stream:false},
    models:[{id:"words"},{id:"pixels",images:true}],profiles:[
      {id:"sample",pool:["words","pixels"],rules:[]},{id:"text",pool:["words"],rules:[]}],defaultProfile:"sample"}));
  await selectPath(app,page,"#setup",profile);
  await page.locator("#modelList [data-model=pixels]").waitFor({state:"attached"});
  await selectPath(app,page,"#chooseWorkspace",project);
  await page.waitForFunction(()=>document.querySelector("#location").textContent==="selected-source");
  await page.locator("#attachToggle").click();
  await page.locator("#attachSelection").waitFor();
  assert.equal(await page.locator("#editorContext").isVisible(),false);
  await page.keyboard.press("Escape");
  const origin=await page.evaluate(()=>({
    view:document.body.dataset.sideView,expanded:document.querySelector("#sideToggle").getAttribute("aria-expanded")
  }));
  await selectPath(app,page,"#attachSelection",source);
  await require("./selection-preview.cjs")(page,sample.selected,origin);
  await selectPath(app,page,"#attachImage",image);
  await page.waitForFunction(()=>document.querySelector("#attachment").textContent.includes("swatch.png"));
  const review=page.locator("#attachmentsDialog[open]");
  await page.locator("#attachment .attachment-thumbnail").waitFor();
  assert.equal(await page.locator("#attachment .attachment-chip").count(),2);
  const size=await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0], previous=window.getContentSize();
    window.setContentSize(460,550);
    return previous;
  });
  try {
    await page.waitForFunction(()=>window.innerWidth<=520);
    assert.ok(await page.locator("#attachment").evaluate(list=>list.scrollWidth<=list.clientWidth+1));
    const sendButton=await page.locator("#send").boundingBox();
    assert.ok(sendButton && sendButton.y+sendButton.height<=await page.evaluate(()=>innerHeight));
    const narrowSource=path.join(project,"excerpt-navigation.txt");
    await fs.writeFile(narrowSource,"Example excerpt.");
    const toggle=page.locator("#sideToggle");
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    await selectPath(app,page,"#attachSelection",narrowSource);
    const preview=page.locator("#sideFilePreview");
    await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="Example excerpt." &&
      document.activeElement===document.querySelector("#sideFilePreview"));
    await preview.press("Control+a");
    await page.locator("#sideAddSelection").click();
    await page.waitForFunction(()=>document.querySelector("#sideToggle").getAttribute("aria-expanded")==="false" &&
      document.activeElement===document.querySelector("#prompt"));
    await page.getByRole("button",{name:"Remove excerpt-navigation.txt · lines 1–1",exact:true}).click();
  } finally {
    await app.evaluate(({BrowserWindow},previous)=>BrowserWindow.getAllWindows()[0].setContentSize(...previous),size);
  }
  await page.getByRole("button",{name:"Preview swatch.js · lines 2–2"}).press("Enter");
  await review.locator("#attachmentText").getByText(sample.selected,{exact:true}).waitFor();
  assert.equal((await review.locator("#attachmentText").textContent()).includes(sample.outside),false);
  await review.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Preview swatch.png"}).click();
  await page.waitForFunction(()=>document.querySelector("#attachmentImage").naturalWidth===2);
  await review.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Remove swatch.png"}).press("Enter");
  await page.waitForFunction(()=>!document.querySelector("#attachment").textContent.includes("swatch.png"));
  assert.equal(await page.locator(":focus").getAttribute("aria-label"),"Preview swatch.js · lines 2–2");
  await require("./clipboard-images.cjs")(page,calls);
  await page.locator("#models").click();
  await page.locator("[data-model=words] .model-choice").click();
  const before=calls.length;
  const prompt = page.locator("#prompt"), submit = page.locator("#send");
  await prompt.fill(sample.prompt);
  await page.getByText("This model cannot accept images.").waitFor();
  assert.equal(await submit.isDisabled(),true);
  await prompt.press("Control+Enter");
  assert.equal(calls.length,before);
  assert.equal(await prompt.inputValue(),sample.prompt);
  assert.equal(await page.locator("#chat article").count(),0);
  assert.equal(await page.locator("#attachment .attachment-chip").count(),2);
  const choose = page.getByRole("button",{name:"Choose image-capable model",exact:true});
  await choose.press("Enter");
  assert.equal(await page.locator("#modelList [data-model=words]").count(),0);
  await page.locator("#modelAutomatic").press("Enter");
  await submit.click();
  await page.getByText(sample.answer,{exact:true}).waitFor();
  await waitIdle(page);
  assert.equal(calls.at(-1).model,"pixels");
  assert.equal(calls.at(-1).tools?.some(tool=>tool.function.name==="editor_context"),false);
  assert.equal(await page.locator("#attachment").textContent(),"");

  await selectPath(app,page,"#attachImage",image);
  await page.getByRole("button",{name:"Preview swatch.png"}).waitFor();
  await page.locator("#settingsToggle").click();
  await page.locator("#presets").selectOption("text");
  await page.locator("#closeSettings").click();
  await page.getByText("This routing profile cannot accept images.").waitFor();
  assert.equal(await submit.isDisabled(),true);
  await choose.press("Enter");
  assert.equal(await page.locator("#modelAutomatic").isVisible(),false);
  await page.locator("[data-model=pixels] .model-choice").press("Enter");
  assert.equal(await prompt.inputValue(),"");
  assert.equal(await prompt.evaluate(node => node === document.activeElement),true);
  assert.equal(calls.length,before+1,"Attaching and selecting a compatible model does not send");
  await prompt.press("Control+Enter");
  await page.getByText(sample.imageOnlyAnswer,{exact:true}).waitFor();
  await waitIdle(page);
  assert.equal(calls.length,before+2);
  assert.equal(calls.at(-1).model,"pixels");
  await page.locator("#chat article[data-role=user]").last().locator("summary").filter({hasText:"Image: swatch.png (2×1)"}).waitFor();
  assert.equal(await page.locator("#attachment").textContent(),"");
  await submit.click();
  assert.equal(await page.locator("#cancel").isEnabled(),false);
  assert.equal(calls.length,before+2,"A blank message with no image stays local");

  const checklist=path.join(project,"checkout-checks.txt");
  const contents=Array.from({length:36},(_,index)=>"Check "+(index+1)+" <ready>").join("\r\n");
  await fs.writeFile(checklist,contents);
  await selectPath(app,page,"#attach",checklist);
  await page.getByRole("button",{name:"Preview checkout-checks.txt"}).waitFor();
  await prompt.fill("Review the checkout checklist");
  await submit.click();
  await waitIdle(page);
  assert.ok(calls.at(-1).messages.at(-1).content.endsWith(contents));
  const session=await page.locator("#sessions").inputValue();
  const turn=page.locator("#chat article[data-role=user]").last();
  async function checkReceipt() {
    const receipt=turn.locator(".sent-attachment");
    const summary=receipt.locator("summary");
    await summary.waitFor();
    assert.equal(await summary.textContent(),"Attachment: checkout-checks.txt");
    assert.equal(await turn.locator(".turn-body").textContent(),"Review the checkout checklist");
    assert.equal(await receipt.getAttribute("open"),null);
    assert.equal(await receipt.locator("pre").isVisible(),false);
    await summary.press("Enter");
    await receipt.locator("pre").waitFor();
    assert.equal(await receipt.locator("pre").textContent(),contents);
    await summary.press("Enter");
    await receipt.locator("pre").waitFor({state:"hidden"});
  }
  await fs.writeFile(checklist,"Changed after sending.");
  await checkReceipt();
  await page.locator("#new").click();
  await page.locator("#chat article").first().waitFor({state:"detached"});
  await page.locator("#sideConversations").click();
  await page.locator('[data-session-id="'+session+'"]').click();
  await checkReceipt();
  await page.keyboard.press("Control+Shift+f");
  await page.locator("#sideSessionFilter").fill("Check 31 <ready>");
  await page.locator(".side-match").click();
  const found=turn.locator(".sent-attachment[open] pre");
  await found.waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"Check 31 <ready>");
  await page.keyboard.press("Control+Shift+f");
  await page.locator("#sideSessionFilter").press("Escape");
  await turn.locator("summary").click();
  assert.equal(calls.length,before+3,"Reviewing a sent receipt uses the saved snapshot");
  await page.locator("#settingsToggle").click();
  await page.locator("#presets").selectOption("sample");
  await page.locator("#closeSettings").click();
  await require("./attachment-origins.cjs").verify({app,page,root:project,calls,waitIdle});
};
