const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {png} = require("../../../tests/attachment-fixture.cjs");

const prompt = "Compare the four attached samples.";
function reply(body) {
  const content = body.messages.at(-1)?.content;
  if (Array.isArray(content) && content[0]?.text.startsWith(prompt))
    return {choices:[{message:{role:"assistant",content:"Compared all four samples."},finish_reason:"stop"}]};
}

async function verify({app,page,root,calls,waitIdle}) {
  const files=[], names=[], headings=[];
  for (const folder of ["eastern","western"]) {
    const dir=path.join(root,folder,"assets");
    await fs.mkdir(dir,{recursive:true});
    for (const base of ["sample.txt","swatch.png"]) {
      const file=path.join(dir,base), name=folder+"/assets/"+base;
      const isImage=base==="swatch.png";
      await fs.writeFile(file,isImage ? png : folder.toUpperCase()+" CONTENT");
      files.push(file);
      names.push(name);
      headings.push(isImage ? "Image: "+name+" (2×1)" : "Attachment: "+name);
    }
  }
  async function pick(files) {
    await app.evaluate(({dialog},files)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:files};
      };
    },files);
    await page.locator("#attachToggle").click();
    await page.locator("#attach").click();
  }
  await pick(files.slice(0,2));
  await page.getByRole("button",{name:"Preview sample.txt",exact:true}).waitFor();
  await pick([files[2]]);
  const stack=page.getByRole("button",{name:"3 files",exact:true});
  await stack.waitFor();
  assert.equal(await stack.locator("#draftItemsCount").innerText(),"3 files");
  assert.doesNotMatch(await stack.locator("#draftFileOthers").textContent(),/^\+/);
  assert.ok((await stack.getAttribute("title")).includes(names[2]));
  assert.ok(await stack.locator(".file-share").isHidden());
  await stack.click();
  await page.getByRole("button",{name:"Remove "+names[2],exact:true}).click();
  await page.getByRole("button",{name:"Preview sample.txt",exact:true}).waitFor();
  await pick(files.slice(2));
  for (const name of names) {
    await page.getByRole("button",{name:"Preview "+name,exact:true}).click();
    assert.deepEqual(await page.locator("#pendingAttachments option").allTextContents(),names);
    assert.equal(await page.locator("#pendingAttachments option:checked").textContent(),name);
    const choice=page.getByRole("radio",{name,exact:true});
    assert.ok(await choice.isChecked());
    await choice.press("ArrowDown");
    const next=names[(names.indexOf(name)+1)%names.length];
    await page.locator("#selectedAttachmentName").getByText(next,{exact:true}).waitFor();
    await page.getByRole("radio",{name:next,exact:true}).press("ArrowUp");
    await page.locator("#selectedAttachmentName").getByText(name,{exact:true}).waitFor();
    if (name.endsWith(".png"))
      await page.waitForFunction(label=>document.querySelector("#attachmentImage").alt===label && document.querySelector("#attachmentImage").naturalWidth===2,name);
    else
      await page.locator("#attachmentText").getByText(name.split("/")[0].toUpperCase()+" CONTENT",{exact:true}).waitFor();
    await page.locator("#closeAttachments").click();
  }
  await page.locator("#prompt").fill(prompt);
  await page.locator('#openInsights[aria-busy="false"]').waitFor({state:"attached"});
  await page.locator("#attachment .attachment-tokens:visible").nth(3).waitFor();
  // A fresh estimate replaces the labels after typing. Read the share, its owner
  // and the figures it represents together, before another render can detach it.
  const snapshot=await page.waitForFunction(()=>{
    const list=document.querySelector("#attachment");
    const bars=list.querySelectorAll(".file-share"), mark=bars[0];
    if (!mark?.getClientRects().length) return;
    const owner=mark.closest(".attachment-open");
    return {
      shares:bars.length, scales:list.querySelectorAll(".file-scale").length,
      costs:[...list.querySelectorAll(".attachment-tokens")].map(part=>Number(part.lastChild.textContent.replace(/\D/g,""))),
      title:mark.title, description:owner.ariaDescription, largest:owner.dataset.hint,
      share:mark.textContent,
      summary:document.querySelector("#draftFileCost").textContent,
      other:document.querySelector("#draftFileOthers").textContent
    };
  });
  const {shares,scales,costs,title,description,largest,share,summary,other}=await snapshot.jsonValue();
  await snapshot.dispose();
  assert.equal(shares,1);
  assert.equal(scales,0,"Tiny scale bars should not displace attachment names");
  assert.equal(costs.length,4);
  const total=costs.reduce((sum,value)=>sum+value,0);
  assert.equal(title,Math.round(100*Math.max(...costs)/total)+"% of file tokens");
  assert.ok(description.includes(title) && title.startsWith(share+" "),"The token share has a named denominator");
  assert.ok(await page.locator(".attachment-folder").count()>=2);
  assert.equal(summary,"· ≈"+total.toLocaleString()+" file tokens");
  const dominates=Math.max(...costs)>total/2;
  assert.equal(await page.locator("#draftFileOthers").isVisible(),dominates);
  assert.equal(await page.locator("#draftFileNames").isVisible(),dominates);
  const expectedShare=dominates ? title : "";
  assert.equal(other,expectedShare);
  await page.locator("#draftItemsToggle").click();
  assert.ok(await page.locator(".draft-items-header > #composerInfo").isVisible());
  assert.equal(await page.locator("#draftFileOthers").textContent(),expectedShare);
  assert.equal(await page.locator("#draftFileNames").textContent(),dominates ? names.find(name=>largest.includes(name)) : "");
  await page.locator("#draftItemsToggle").click();
  await page.locator("#openInsights").click();
  const sources=page.locator("#draftTokenSources");
  for (const summary of ["Tokens, context and models","Estimated tokens by source"]) {
    const toggle=page.locator("#insightsDialog summary").filter({hasText:summary});
    if (!await toggle.evaluate(el=>el.parentElement.open)) await toggle.click();
  }
  for (const name of names) await sources.locator("button").filter({hasText:name}).waitFor();
  await sources.locator("button").filter({hasText:names[2]}).click();
  assert.equal(await page.locator("#pendingAttachments option:checked").textContent(),names[2]);
  await page.locator("#backToUsage").click();
  const restored=sources.locator("button").filter({hasText:names[2]});
  await restored.waitFor();
  assert.ok(await restored.evaluate(el=>el===document.activeElement));
  await page.locator("#closeInsights").click();
  assert.equal(await page.locator("#prompt").inputValue(),prompt);
  await page.locator("#send").click();
  await page.getByText("Compared all four samples.",{exact:true}).waitFor();
  await waitIdle(page);
  const outgoing=calls.at(-1).messages.at(-1).content;
  assert.deepEqual(outgoing.map(part=>part.type),["text","image_url","image_url"]);
  assert.equal((outgoing[0].text.match(/Attachment: sample\.txt/g)||[]).length,2);
  assert.equal((outgoing[0].text.match(/Image: swatch\.png/g)||[]).length,2);
  assert.doesNotMatch(JSON.stringify(outgoing),/eastern|western|assets\/|assets\\/);
  async function checkReceipt() {
    const summaries=page.locator("#chat article[data-role=user]").last().locator(".sent-attachment summary");
    await summaries.nth(3).waitFor();
    assert.deepEqual(await summaries.allTextContents(),headings);
  }
  await checkReceipt();
  const session=await page.locator("#sessions").inputValue();
  await page.locator("#new").click();
  await page.locator("#chat article").first().waitFor({state:"detached"});
  await page.locator("#sideConversations").click();
  await page.locator('[data-session-id="'+session+'"]').click();
  await checkReceipt();
}

module.exports={reply,verify};
