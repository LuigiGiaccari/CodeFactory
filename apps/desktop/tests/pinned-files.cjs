const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async function verifyPinnedFiles(page,workspace) {
  const ledger="src/pinned-ledger.js", receipt="src/pinned-receipt.js", example="src/example.js";
  const name=ref=>path.join(workspace,ref);
  const row=ref=>page.locator('#sideTree [data-path="'+ref+'"]');
  const tab=ref=>page.locator('#sideFileTabs [role="tab"][data-path="'+ref+'"]');
  const preview=page.locator("#sideFilePreview"), pin=page.locator("#sidePinFile");
  const text=Array.from({length:2600},(_,i)=>"const total"+(i+1)+" = invoice.net + invoice.tax;").join("\n");
  await fs.writeFile(name(ledger),text);
  await fs.writeFile(name(receipt),"export const receipt = 6;\n");
  await page.locator("#sideFilesRefresh").click();
  await row(ledger).click();
  const search=page.getByRole("button",{name:"Search this file",exact:true});
  await search.waitFor();
  const panel=page.getByRole("tabpanel",{name:"Preview · "+ledger,exact:true});
  assert.ok(await panel.isVisible());
  const tabBox=await tab(ledger).boundingBox();
  for (const action of [search,pin,page.getByRole("button",{name:"Close file preview"})]) {
    const box=await action.boundingBox();
    assert.ok(box && box.x>=tabBox.x+tabBox.width-1 && Math.abs(box.y+box.height/2-tabBox.y-tabBox.height/2)<=2,
      "Active file tab and preview actions share one row");
  }
  await tab(ledger).press("Control+f");
  await page.getByRole("heading",{name:"Find in "+ledger,exact:true}).waitFor();
  await page.locator("#fileTextInput").press("Escape");
  await page.locator("#sideNextLines:enabled").click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.startsWith("const total129 ="));
  await preview.focus();
  const location=await preview.evaluate(node=>{
    const start=node.value.indexOf("const total139");
    node.setSelectionRange(start,start+14,"backward");
    node.scrollTop=100;
    return {start,top:node.scrollTop};
  });
  assert.ok(location.top>0);
  await pin.click();
  await row(example).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("sidebarFixture"));
  await row(receipt).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("const receipt"));
  assert.equal(await tab(example).count(),0);
  assert.equal(await page.locator('#sideFileTabs [role="tab"]').count(),2);
  // Narrow the actual Files pane with the last tab active. The divider keeps focus.
  const divider=page.locator("#sideDivider");
  const widthKey="codefactory.paneWidth.files";
  const savedWidth=await page.evaluate(key=>localStorage.getItem(key),widthKey);
  try {
    await divider.press("End");
    await divider.press("Home");
    await page.waitForFunction(()=>{
      const strip=document.getElementById("sideFileTabs"), active=document.getElementById("sideFileTitle");
      const viewport=strip.getBoundingClientRect(), bounds=active.getBoundingClientRect();
      return strip.scrollWidth>strip.clientWidth && bounds.left>=viewport.left-1 && bounds.right<=viewport.right+1;
    });
    assert.ok(await divider.evaluate(node=>node===document.activeElement));
    await divider.press("End");
    assert.equal(await tab(receipt).getAttribute("aria-selected"),"true");
  } finally {
    await page.evaluate(({key,value})=>{
      if (value===null) localStorage.removeItem(key);
      else localStorage.setItem(key,value);
      window.dispatchEvent(new Event("resize"));
    },{key:widthKey,value:savedWidth});
  }
  // Arrow to the pinned file, then activate it without leaving the tab strip.
  await tab(receipt).focus();
  await tab(receipt).press("ArrowLeft");
  assert.ok(await tab(ledger).evaluate(node=>node===document.activeElement));
  await tab(ledger).press("Enter");
  await page.waitForFunction(expected=>{
    const node=document.getElementById("sideFilePreview");
    return node.value.startsWith("const total129 =") && node.selectionStart===expected.start &&
      node.selectionEnd===expected.start+14 && node.selectionDirection==="backward" && node.scrollTop===expected.top;
  },location);
  assert.ok(await tab(ledger).evaluate(node=>node===document.activeElement));
  await tab(receipt).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("const receipt"));
  // The replacement still needs paging, but the selected page no longer exists.
  const replacement=Array.from({length:110},(_,i)=>("updated line "+(i+1)+" ").padEnd(720,".")).join("\n");
  await fs.writeFile(name(ledger),replacement);
  await tab(ledger).click();
  await page.locator("#sidePreviewStatus").filter({hasText:"File changed since this visit."}).waitFor();
  assert.ok((await preview.inputValue()).startsWith("updated line 1 "));
  const replacementTop=await preview.evaluate(node=>node.scrollTop);
  assert.equal(await preview.evaluate(node=>node.selectionEnd),0);
  await tab(receipt).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("const receipt"));
  await tab(ledger).click();
  await search.waitFor();
  assert.deepEqual({firstLine:(await preview.inputValue()).match(/^updated line \d+/)?.[0],top:replacementTop},
    {firstLine:"updated line 1",top:0},"Reopening an unchanged replacement should preserve its reset position");
  await tab(receipt).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("const receipt"));
  await fs.writeFile(name(ledger),"export const updated = true;\n");
  await tab(ledger).click();
  await page.locator("#sidePreviewStatus").filter({hasText:"File changed since this visit."}).waitFor();
  assert.equal(await preview.inputValue(),"export const updated = true;\n");
  assert.equal(await preview.evaluate(node=>node.selectionEnd),0);
  await tab(ledger).press("Delete");
  assert.equal(await tab(ledger).getAttribute("data-pinned"),"false");
  assert.ok(await tab(ledger).evaluate(node=>node===document.activeElement));
  assert.equal(await page.locator('#sideFileTabs [role="tab"]').count(),1);
  await page.locator("#sideCloseFile").click();
  await page.locator("#sideFileTabs").waitFor({state:"hidden"});
  // Two visits to one pin can have different selections in Back/Forward history.
  const ledgerText="export const updated = true;\n", receiptText="export const receipt = 6;\n";
  const waitText=value=>page.waitForFunction(text=>document.getElementById("sideFilePreview").value===text,value);
  const selectWord=async word=>{
    await preview.focus();
    await preview.evaluate((field,text)=>{
      const start=field.value.indexOf(text);
      field.setSelectionRange(start,start+text.length);
    },word);
    await page.locator("#sideSelectionCount").filter({hasText:"Lines 1–1"}).waitFor();
  };
  await row(ledger).click();
  await waitText(ledgerText);
  await selectWord("const");
  await pin.click();
  await row(receipt).click();
  await waitText(receiptText);
  await tab(ledger).click();
  await waitText(ledgerText);
  await selectWord("updated");
  await tab(receipt).click();
  await waitText(receiptText);
  for (const [direction,contents,selected] of [
    ["Back",ledgerText,"updated"],["Back",receiptText,""],["Back",ledgerText,"const"],
    ["Forward",receiptText,""],["Forward",ledgerText,"updated"],
  ]) {
    await page.locator("#sideFile"+direction).click();
    await waitText(contents);
    assert.equal(await preview.evaluate(field=>field.value.slice(field.selectionStart,field.selectionEnd)),selected);
  }
  await page.locator("#sideCloseFile").click();
  await waitText(receiptText);
  await page.locator("#sideCloseFile").click();
  await Promise.all([fs.unlink(name(ledger)),fs.unlink(name(receipt))]);
  await page.locator("#sideFilesRefresh").click();
};
