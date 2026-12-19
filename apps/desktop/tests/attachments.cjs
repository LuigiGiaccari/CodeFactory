const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const sample=require("../../../tests/attachment-fixture.cjs");

module.exports=async function verify({app,page,home,port,calls,selectPath,send,waitIdle}) {
  const project=path.join(home,"selected-source");
  await fs.mkdir(project);
  const source=path.join(project,"swatch.js"), image=path.join(project,"swatch.png");
  await fs.writeFile(source,[sample.outside,sample.selected,sample.outside].join("\r\n"));
  await fs.writeFile(image,sample.png);
  const profile=path.join(home,"image-profile.json");
  await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+port+"/v1",stream:false},
    models:[{id:"words"},{id:"pixels",images:true}],profiles:[{id:"sample",pool:["words","pixels"],rules:[]}],defaultProfile:"sample"}));
  await selectPath(app,page,"#setup",profile);
  await page.locator("#modelList [data-model=pixels]").waitFor({state:"attached"});
  await selectPath(app,page,"#chooseWorkspace",project);
  await page.waitForFunction(()=>document.querySelector("#location").textContent==="selected-source");
  await page.locator("#attachToggle").click();
  await page.locator("#attachSelection").waitFor();
  assert.equal(await page.locator("#editorContext").isVisible(),false);
  await page.keyboard.press("Escape");
  await selectPath(app,page,"#attachSelection",source);
  await page.locator("#selectionStart").fill("2");
  await page.locator("#selectionEnd").fill("2");
  await page.locator("#addLines").click();
  await page.locator("#selectionDialog[open]").waitFor({state:"hidden"});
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
  await selectPath(app,page,"#attachImage",image);
  await page.waitForFunction(()=>document.querySelector("#attachment").textContent.includes("swatch.png"));
  await page.locator("#models").click();
  await page.locator("[data-model=words] .model-choice").click();
  const before=calls.length;
  await send(page,sample.prompt);
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("image-capable"));
  assert.equal(calls.length,before);
  assert.equal(await page.locator("#prompt").inputValue(),sample.prompt);
  assert.equal(await page.locator("#attachment .attachment-chip").count(),2);
  await page.locator("#models").click();
  await page.locator("#modelAutomatic").click();
  await page.locator("#send").click();
  await page.getByText(sample.answer,{exact:true}).waitFor();
  await waitIdle(page);
  assert.equal(calls.at(-1).model,"pixels");
  assert.equal(calls.at(-1).tools?.some(tool=>tool.function.name==="editor_context"),false);
  assert.equal(await page.locator("#attachment").textContent(),"");
};
