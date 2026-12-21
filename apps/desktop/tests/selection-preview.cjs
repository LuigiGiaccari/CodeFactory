const assert=require("node:assert/strict");

module.exports=async function verifySelectionPreview(page,selected) {
  const field=page.locator("#sideFilePreview"), add=page.locator("#sideAddSelection");
  await page.waitForFunction(()=>document.activeElement===document.querySelector("#sideFilePreview"));
  assert.equal(await page.locator("#sideLineNumbers").innerText(),"1\n2\n3");
  assert.ok(await page.locator("#sideSearchCurrentFile").isVisible());
  await field.press("Control+f");
  await page.locator("#fileTextHeading").filter({hasText:"Find in swatch.js"}).waitFor();
  await page.locator("#fileTextInput").fill("copper");
  await page.locator("#fileTextInput").press("Enter");
  await page.waitForFunction(()=>{
    const node=document.getElementById("sideFilePreview");
    return node===document.activeElement && node.value.slice(node.selectionStart,node.selectionEnd)==="copper";
  });
  const count=page.locator("#sideSelectionCount");
  await count.filter({hasText:"Lines 2–2 · 1 of 256 lines"}).waitFor();
  await field.press("Shift+ArrowRight");
  assert.equal(await field.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),"copper'");
  assert.equal(await add.isEnabled(),true);
  const word=await field.evaluate(node=>{
    const box=node.getBoundingClientRect(), style=getComputedStyle(node);
    return {x:box.x+parseFloat(style.paddingLeft)+8,y:box.y+parseFloat(style.paddingTop)+parseFloat(style.lineHeight)*1.5};
  });
  await page.mouse.dblclick(word.x,word.y);
  assert.match(await field.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),/^const ?$/);
  await page.locator("#sideRange summary").click();
  await page.locator("#sideRangeStart").fill("2");
  const end=page.locator("#sideRangeEnd"), show=page.getByRole("button",{name:"Highlight lines"});
  await end.fill("4");
  await page.locator("#sideRangeHelp").filter({hasText:"This file ends at line 3."}).waitFor();
  assert.equal(await show.isEnabled(),false);
  assert.equal(await add.isEnabled(),false);
  await end.fill("258");
  await page.locator("#sideRangeHelp").filter({hasText:"Choose at most 256 lines."}).waitFor();
  await end.fill("2");
  await show.click();
  await count.filter({hasText:"Lines 2–2 · 1 of 256 lines"}).waitFor();
  await add.click();
  await page.getByRole("button",{name:"Preview swatch.js · lines 2–2",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),selected+"\r\n");
  await page.locator("#closeAttachments").click();
  console.log("The composer opened its numbered file preview, searched inside a small source file and validated selection bounds before attaching the exact CRLF excerpt.");
};
