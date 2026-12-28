const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async function verifyPinnedFiles(page,workspace) {
  const ledger="src/pinned-ledger.js", receipt="src/pinned-receipt.js", example="src/example.js";
  const name=ref=>path.join(workspace,ref);
  const row=ref=>page.locator('#sideTree [data-path="'+ref+'"]');
  const tab=ref=>page.locator('#sideFileTabs [role="tab"][data-path="'+ref+'"]');
  const preview=page.locator("#sideFilePreview"), pin=page.locator("#sidePinFile");
  const reader=page.getByRole("region",{name:"File preview",exact:true});
  const back=reader.getByRole("button",{name:"Back to chat",exact:true});
  const text=Array.from({length:2600},(_,i)=>"const total"+(i+1)+" = invoice.net + invoice.tax;"+
    (i===0 ? " // "+"wrapped source line ".repeat(9) : "")).join("\n");
  await fs.writeFile(name(ledger),text);
  await fs.writeFile(name(receipt),"export const receipt = 6;\n");
  await page.locator("#sideFilesRefresh").click();
  await row(ledger).click();
  const search=page.getByRole("button",{name:"Search this file",exact:true});
  await search.waitFor();
  const panel=page.getByRole("tabpanel",{name:"Preview · "+ledger,exact:true});
  assert.ok(await panel.isVisible());
  assert.ok(await reader.isVisible());
  assert.ok(await row("src").evaluate(folder=>{
    const active=folder.nextElementSibling;
    const closed=folder.querySelector('use[href="#cf-icon-folder"]'), open=folder.querySelector('use[href="#cf-icon-folder-open"]');
    return getComputedStyle(closed).display==="none" && getComputedStyle(open).display!=="none" &&
      active.querySelector('[aria-current=true]') && getComputedStyle(active).borderLeftColor!==getComputedStyle(active).getPropertyValue("--side-edge");
  }),"The open folder glyph and guide follow the selected file");
  assert.equal(await page.locator("#sideFilesPane #sideFilePreview").count(),0);
  assert.ok(await reader.getByRole("heading",{level:1,name:"pinned-ledger.js",exact:true}).isVisible());
  const folder=reader.locator("#readerFolder"), fullPath=reader.locator("#readerFullPath");
  assert.ok(await page.locator("#conversationTitle").isHidden());
  const folderBox=await folder.boundingBox(), nameBox=await reader.locator("#readerFilename").boundingBox();
  assert.ok(folderBox.x+folderBox.width<nameBox.x && Math.abs(folderBox.y-nameBox.y)<5,
    "The centered preview fits the folder and filename on one breadcrumb line");
  assert.ok((await folder.innerText()).endsWith(" / src"));
  assert.ok((await fullPath.textContent()).endsWith(" / "+ledger));
  await reader.locator("#backToChat").press("Shift+Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"readerFilename");
  assert.ok(await fullPath.isVisible(),"Keyboard focus reveals the complete path");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#centralTabs").isVisible());
  assert.equal(await page.locator('#centralTabs [aria-selected="true"]').count(),1);
  assert.equal(await tab(ledger).getAttribute("aria-selected"),"true");
  const view=reader.locator("#sideViewToggle");
  const option=async button=>{
    if (await view.isVisible()) await view.click();
    await button.click();
    assert.ok(!await page.locator("#sideViewActions:popover-open").count());
  };
  const wrap=reader.locator("#sideWrapLines");
  const place=async below=>{
    const target=reader.locator(below?"#previewBelow":"#previewCenter");
    await option(await view.isVisible()?target:reader.locator("#toggleFileDock"));
    assert.equal(await target.getAttribute("aria-checked"),"true");
    const tools=page.locator(below?"#sidePreviewActions":'#sideFileTabs > span:has([aria-selected="true"])');
    assert.ok(await tools.locator("#sideCloseFile").isVisible());
    assert.ok(await tools.locator("#sidePinFile").isVisible());
  };
  const activeFile=page.locator('#sideFileTabs > span:has([aria-selected="true"])');
  assert.ok(await activeFile.locator("#sideCloseFile").isVisible());
  assert.ok(await activeFile.locator("#sidePinFile").isVisible());
  assert.equal(await wrap.getAttribute("aria-checked"),"false");
  const source=await preview.inputValue();
  await wrap.click();
  assert.equal(await preview.getAttribute("wrap"),"soft");
  assert.equal(await preview.inputValue(),source);
  await page.waitForFunction(()=>{
    const field=document.querySelector("#sideFilePreview"), row=document.querySelector(".wrapped-line");
    return row?.offsetHeight > parseFloat(getComputedStyle(field).lineHeight) && field.scrollWidth<=field.clientWidth+1;
  });
  const gutter=page.locator("#sideLineNumbers"), selectedText=()=>preview.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd));
  assert.ok(await gutter.evaluate(el=>{
    const [long,short]=el.children;
    const marker=getComputedStyle(long,"::after");
    return marker.content.includes("↳") && parseFloat(marker.height)>0 && parseFloat(getComputedStyle(short,"::after").height)===0;
  }),"Only wrapped source lines show a gutter continuation mark");
  const positions=await gutter.evaluate(el=>Array.from(el.children).slice(0,3).map(row=>
    ({x:10,y:row.getBoundingClientRect().top-el.getBoundingClientRect().top+5})));
  await gutter.click({position:positions[1]});
  assert.equal(await selectedText(),source.split("\n")[1]+"\n");
  await gutter.click({position:positions[2],modifiers:["Shift"]});
  assert.equal(await selectedText(),source.split("\n").slice(1,3).join("\n")+"\n");
  await place(true);
  const treeDivider = page.getByRole("separator",{name:"File tree height"});
  await treeDivider.waitFor();
  assert.ok(await page.locator("#sideFilesPane #fileReader").isVisible());
  assert.ok(await page.locator("#conversationTitle").isVisible(),"Docking restores the conversation heading");
  assert.equal(await wrap.getAttribute("aria-checked"),"true");
  await view.press("Enter");
  await reader.locator("#previewCenter:focus").waitFor();
  const placement=reader.getByRole("radiogroup",{name:"Preview location"});
  assert.equal(await placement.getByRole("radio",{checked:true}).count(),1);
  assert.equal(await placement.locator("button > svg").count(),2);
  assert.ok(await reader.getByRole("checkbox",{name:"Wrap lines"}).isChecked());
  await page.keyboard.press("ArrowDown");
  await reader.locator('#previewBelow[aria-checked="true"]:focus').waitFor();
  await page.keyboard.press("ArrowDown");
  assert.ok(await reader.locator("#sideCopyFilePath").evaluate(el=>document.activeElement===el));
  await page.keyboard.press("Escape");
  await reader.locator("#sideViewToggle:focus").waitFor();
  await page.waitForFunction(()=>{
    const field=document.querySelector("#sideFilePreview"), rows=document.querySelector("#sideLineNumbers").children;
    return rows[1]?.dataset.number==="2" && rows[0].offsetHeight > parseFloat(getComputedStyle(field).lineHeight)*2 &&
      field.scrollWidth<=field.clientWidth+1;
  });
  const second=await preview.evaluate(field=>{
    const start=field.value.indexOf("const total2 ");
    field.focus(); field.setSelectionRange(start,start+12);
    return start;
  });
  await page.locator("#sideSelectionCount").filter({hasText:"Line 2 selected"}).waitFor();
  const caret=await preview.evaluate(async field=>{
    const rows=document.querySelector("#sideLineNumbers").children;
    field.scrollTop=rows[1].offsetTop-rows[0].offsetTop;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const number=rows[1];
    const x=field.getBoundingClientRect().left+10, y=number.getBoundingClientRect().top+parseFloat(getComputedStyle(field).lineHeight)/2;
    return document.caretPositionFromPoint(x,y)?.offset;
  });
  assert.equal(caret,second,"The second source number aligns with the native caret at the start of line 2.");
  await wrap.click();
  assert.equal(await preview.getAttribute("wrap"),"off");
  assert.equal(await preview.evaluate(field=>field.value.slice(field.selectionStart,field.selectionEnd)),"const total2");
  assert.ok(await page.locator("#prompt").isVisible());
  const height = Number(await treeDivider.getAttribute("aria-valuenow"));
  await treeDivider.press("ArrowDown");
  assert.ok(Number(await treeDivider.getAttribute("aria-valuenow")) > height);
  const handle = await treeDivider.boundingBox();
  await page.mouse.move(handle.x + handle.width/2,handle.y + handle.height/2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width/2,handle.y + handle.height/2 - 20);
  await page.mouse.up();
  assert.ok(Number(await treeDivider.getAttribute("aria-valuenow")) < height);
  const bounds = await row(ledger).boundingBox(), tree = await page.locator("#sideTree").boundingBox();
  assert.ok(bounds.y >= tree.y-1 && bounds.y+bounds.height <= tree.y+tree.height+1);
  await place(false);
  assert.equal(await preview.getAttribute("wrap"),"soft","The docked preference must not change the main reader");
  assert.equal(await preview.evaluate(field=>field.value.slice(field.selectionStart,field.selectionEnd)),"const total2");
  await wrap.click();
  assert.equal(await preview.getAttribute("wrap"),"off");
  await place(true);
  assert.equal(await wrap.getAttribute("aria-checked"),"false","The dock retains its previous wrap choice");
  await wrap.click();
  await place(false);
  assert.equal(await preview.getAttribute("wrap"),"off");
  assert.equal(await tab(ledger).getAttribute("aria-selected"),"true");
  await tab(ledger).press("Control+f");
  await page.getByRole("heading",{name:"Find in "+ledger,exact:true}).waitFor();
  await page.locator("#fileTextInput").press("Escape");
  await page.locator("#sideNextLines:enabled").click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.startsWith("const total129 ="));
  const prompt=page.locator("#prompt"), initialDraft=await prompt.inputValue();
  const stripTop=async()=>(await page.locator("#centralTabs").boundingBox()).y;
  const readerTabsTop=await stripTop();
  assert.ok(await page.locator("#toolsToggle").evaluate(button=>{
    const rect=button.getBoundingClientRect();
    const tab=document.querySelector("#sideFileTabs").getBoundingClientRect();
    return (rect.left>=tab.right || rect.top>=tab.bottom) &&
      button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
  }),"File header controls remain reachable without covering tabs");
  await back.click();
  await prompt.fill("Review the selected ledger lines.");
  assert.equal(await stripTop(),readerTabsTop,"Returning to chat preserves the tab strip's position");
  await tab(ledger).click();
  await search.waitFor();
  assert.equal(await stripTop(),readerTabsTop,"Opening the preview preserves the tab strip's position");
  await preview.focus();
  const location=await preview.evaluate(node=>{
    const start=node.value.indexOf("const total139");
    node.setSelectionRange(start,start+14,"backward");
    node.scrollTop=100;
    return {start,top:node.scrollTop};
  });
  assert.ok(location.top>0);
  const {width,height:previewHeight}=await preview.boundingBox();
  const focus=reader.getByRole("button",{name:"Focus file",exact:true});
  await option(focus);
  assert.ok(await page.locator("#workspaceSidebar").isHidden());
  assert.ok((await preview.boundingBox()).width>width);
  assert.ok((await preview.boundingBox()).height>=previewHeight,"Focus preserves the compact header");
  assert.ok(await page.locator("#conversationTitle").isHidden());
  for (const control of [back,search,reader.getByRole("button",{name:"Restore side panes"}),tab(ledger),page.locator("#toolsToggle")])
    assert.ok(await control.isVisible());
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#conversationTitle").isHidden());
  assert.ok(await page.locator("#workspaceSidebar").isVisible());
  assert.equal((await preview.boundingBox()).width,width);
  assert.deepEqual(await preview.evaluate(node=>[node.selectionStart,node.selectionEnd,node.selectionDirection,node.scrollTop]),
    [location.start,location.start+14,"backward",location.top]);
  await back.click();
  await reader.waitFor({state:"hidden"});
  assert.ok(await page.locator("#conversationTitle").isVisible());
  assert.equal(await tab(ledger).getAttribute("aria-selected"),"false");
  assert.equal(await prompt.inputValue(),"Review the selected ledger lines.");
  await tab(ledger).click();
  await search.waitFor();
  assert.equal(await tab(ledger).getAttribute("aria-selected"),"true");
  assert.deepEqual(await preview.evaluate(node=>[node.selectionStart,node.selectionEnd,node.selectionDirection,node.scrollTop]),
    [location.start,location.start+14,"backward",location.top]);
  await pin.press("Enter");
  assert.ok(await pin.evaluate(button=>document.activeElement===button),"Pinning keeps the keyboard on the file tab action");
  await row(example).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("sidebarFixture"));
  await row(receipt).click();
  await page.waitForFunction(()=>document.getElementById("sideFilePreview").value.includes("const receipt"));
  assert.equal(await tab(example).count(),0);
  assert.equal(await page.locator('#sideFileTabs [role="tab"]').count(),2);
  await tab(ledger).click();
  await reader.getByRole("heading",{name:"pinned-ledger.js",level:1}).waitFor();
  await tab(receipt).click();
  await reader.getByRole("heading",{name:"pinned-receipt.js",level:1}).waitFor();
  // Arrow to the pinned file, then activate it without leaving the tab strip.
  await tab(receipt).focus();
  await tab(receipt).press("ArrowLeft");
  assert.ok(await tab(ledger).evaluate(node=>node===document.activeElement));
  const tabTip=page.locator("#conversationTabTip");
  assert.ok(await tabTip.isVisible());
  assert.ok((await tabTip.textContent()).includes(ledger));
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
    await page.locator("#sideSelectionCount").filter({hasText:"Line 1 selected"}).waitFor();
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
  // Renaming the pinned file and moving it under a renamed parent should
  // redirect live visits, including the per-visit selection and Quick Open.
  const checkLocation=async ref=>{
    await tab(ref).waitFor();
    await search.waitFor();
    assert.equal(await tab(ref).getAttribute("data-pinned"),"true");
    assert.equal(await page.locator("#readerFilename").textContent(),path.basename(ref));
    assert.ok((await fullPath.textContent()).endsWith(" / "+ref));
    assert.equal(await preview.evaluate(field=>field.value.slice(field.selectionStart,field.selectionEnd)),"updated");
    assert.equal(await fs.readFile(name(ref),"utf8"),ledgerText);
  };
  const editName=async value=>{
    await page.locator("#treeName").fill(value);
    await page.locator("#treeConfirm:enabled").click();
  };
  await fs.mkdir(name("src/batch"));
  await row(ledger).press("F2");
  await editName("renamed-ledger.js");
  const renamed="src/renamed-ledger.js";
  await checkLocation(renamed);
  await row(renamed).press("Control+x");
  await row("src/batch").press("Control+v");
  await page.locator("#treeConfirm:enabled").click();
  await checkLocation("src/batch/renamed-ledger.js");
  await row("src/batch").press("F2");
  await editName("audit");
  const moved="src/audit/renamed-ledger.js";
  await checkLocation(moved);
  assert.ok((await page.locator("#readerFolder").innerText()).endsWith(" / src / audit"));
  await page.keyboard.press("Control+p");
  const recent=page.locator("#quickOpenResults [role=option]");
  await recent.first().waitFor();
  assert.equal(await recent.first().getAttribute("data-path"),moved);
  assert.ok(!(await recent.evaluateAll(nodes=>nodes.map(node=>node.dataset.path))).includes(ledger));
  await page.keyboard.press("Escape");
  await page.locator("#sideFileBack").click();
  await waitText(receiptText);
  await page.locator("#sideFileForward").click();
  await waitText(ledgerText);
  await checkLocation(moved);
  // Comparing does not replace either tab or its highlighted text. Only
  // following a source line should navigate away from the active preview.
  await tab(receipt).click();
  await waitText(receiptText);
  await selectWord("receipt");
  const compare=reader.locator("#sideCompareFile"), comparison=page.locator("#fileCompareDialog");
  const removed=comparison.locator('[data-kind="remove"]');
  await option(compare);
  await removed.filter({hasText:"updated"}).waitFor();
  assert.ok((await comparison.locator("#fileCompareBefore").textContent()).endsWith(" / "+moved));
  assert.ok((await comparison.locator("#fileCompareAfter").textContent()).endsWith(" / "+receipt));
  await comparison.locator("#fileCompareSwap").click();
  await removed.filter({hasText:"receipt"}).waitFor();
  await comparison.locator("#fileCompareBack").click();
  assert.equal(await selectedText(),"receipt");
  await tab(moved).click();
  await waitText(ledgerText);
  await checkLocation(moved);
  await tab(receipt).click();
  await waitText(receiptText);
  assert.equal(await selectedText(),"receipt");
  await option(compare);
  await removed.locator('button[data-line="1"]').waitFor();
  await page.keyboard.press("Control+f");
  await comparison.locator("#fileCompareQuery:focus").fill("receipt");
  await comparison.locator("#fileCompareDiff mark").first().waitFor();
  await removed.locator('button[data-line="1"]').click();
  await comparison.waitFor({state:"hidden"});
  await waitText(ledgerText);
  assert.equal(await selectedText(),ledgerText.trim());
  assert.equal(await tab(moved).getAttribute("data-pinned"),"true");
  await reader.locator("#backToComparison").click();
  await comparison.waitFor();
  assert.equal(await comparison.locator("#fileCompareQuery").inputValue(),"receipt");
  assert.ok(await removed.locator('button[data-line="1"]:focus').isVisible());
  await comparison.locator("#fileCompareBack").click();
  await page.locator("#sideCloseFile").click();
  await waitText(receiptText);
  await page.locator("#sideCloseFile").click();
  await Promise.all([fs.unlink(name(moved)),fs.unlink(name(receipt))]);
  await fs.rmdir(name("src/audit"));
  await prompt.fill(initialDraft);
  await page.locator("#sideFilesRefresh").click();
};
