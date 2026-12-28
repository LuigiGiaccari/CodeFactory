const assert=require("node:assert/strict");

module.exports=async function verifySelectionPreview(page,selected,origin) {
  const field=page.locator("#sideFilePreview"), add=page.locator("#sideAddSelection");
  await page.waitForFunction(()=>document.activeElement===document.querySelector("#sideFilePreview"));
  assert.equal(await page.locator("#sideLineNumbers").innerText(),"1\n2\n3");
  const ink=page.locator("#sideSyntax");
  assert.equal(await ink.textContent(),await field.inputValue());
  assert.equal(await ink.locator(".syntax-string").textContent(),"'copper'");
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
  await count.filter({hasText:"Line 2 selected"}).waitFor();
  assert.deepEqual(await page.locator("#sidePreviewInk").evaluate(node=>[
    node.style.getPropertyValue("--selection-row"),node.style.getPropertyValue("--selection-lines")]),["1","1"]);
  await field.press("Shift+ArrowRight");
  assert.equal(await field.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),"copper'");
  assert.equal(await add.isEnabled(),true);
  await field.scrollIntoViewIfNeeded();
  const drag=await field.evaluate(node=>{
    // Keep the start of this short line in view when Find scrolled to its end.
    // Leave the preview horizontally scrolled whenever the file overflows.
    node.scrollLeft=Math.min(node.scrollWidth-node.clientWidth,parseFloat(getComputedStyle(node).fontSize));
    const start=node.value.indexOf("swatch"), end=start+6, box=node.getBoundingClientRect();
    const rows=[];
    // Measure the native textarea's actual hit regions in viewport coordinates.
    // Their centers stay within the intended caret positions at fractional zoom.
    for (let y=Math.ceil(Math.max(0,box.top));y<Math.min(innerHeight,box.bottom);y+=3) {
      const left=[],right=[];
      for (let x=Math.ceil(Math.max(0,box.left));x<Math.min(innerWidth,box.right);x+=2) {
        const caret=document.caretPositionFromPoint(x,y);
        if (caret?.offsetNode!==node) continue;
        if (caret.offset===start) left.push(x);
        if (caret.offset===end) right.push(x);
      }
      if (left.length && right.length)
        rows.push({x1:left[Math.floor(left.length/2)],x2:right[Math.floor(right.length/2)],y});
    }
    if (start<0 || !rows.length) throw Error("The excerpt has no visible native caret positions.");
    return {...rows[Math.floor(rows.length/2)],start,end,width:node.clientWidth,scrollLeft:node.scrollLeft};
  });
  await page.mouse.move(drag.x1,drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.x2,drag.y,{steps:5});
  await page.mouse.up();
  assert.deepEqual(await field.evaluate(node=>[node.selectionStart,node.selectionEnd,
    node.value.slice(node.selectionStart,node.selectionEnd)]),[drag.start,drag.end,"swatch"]);
  await page.locator("#sideRange summary").click();
  const start=page.locator("#sideRangeStart"), end=page.locator("#sideRangeEnd");
  const columns=page.locator("#sideSelectionColumns"), show=page.getByRole("button",{name:"Highlight lines"});
  const bounds=()=>Promise.all([start.inputValue(),end.inputValue()]);
  assert.deepEqual(await bounds(),["2","2"]);
  assert.equal(await columns.innerText(),"Partial text · 2:7–2:12");
  // Clearing Last line is still a valid request for a single complete line.
  await end.fill("");
  assert.deepEqual(await bounds(),["2",""]);
  await show.click();
  await count.filter({hasText:"Line 2 selected"}).waitFor();
  assert.deepEqual(await bounds(),["2","2"]);
  assert.ok(await columns.isHidden());
  assert.equal(await field.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),selected+"\n");
  const gutter=page.locator("#sideLineNumbers");
  const lineHeight=await gutter.evaluate(el=>parseFloat(getComputedStyle(el).lineHeight));
  const clickLine=(line,extend=false)=>gutter.click({
    position:{x:8,y:8+(line-.5)*lineHeight},modifiers:extend ? ["Shift"] : []
  });
  await clickLine(1,true);
  assert.match(await count.innerText(),/Lines 1–2/);
  assert.deepEqual(await bounds(),["1","2"]);
  await clickLine(3,true);
  assert.match(await count.innerText(),/Lines 2–3/);
  assert.deepEqual(await bounds(),["2","3"]);
  await clickLine(2);
  assert.equal(await count.innerText(),"Line 2 selected · ≈7 text tokens");
  assert.ok(await page.locator("#sideAskSelection").isEnabled());
  await end.fill("4");
  await page.locator("#sideRangeHelp").filter({hasText:"This file ends at line 3."}).waitFor();
  assert.equal(await show.isEnabled(),false);
  assert.equal(await add.isEnabled(),false);
  await page.locator("#sideRangeHelp button").click();
  await count.filter({hasText:"Lines 2–3"}).waitFor();
  assert.equal(await end.inputValue(),"3");
  await end.fill("258");
  await page.locator("#sideRangeHelp").filter({hasText:"This file ends at line 3."}).waitFor();
  await clickLine(2);
  await count.filter({hasText:"Line 2 selected"}).waitFor();
  await add.click();
  await page.waitForFunction(({view,expanded})=>document.body.dataset.sideView===view &&
    document.querySelector("#sideToggle").getAttribute("aria-expanded")===expanded &&
    document.activeElement===document.querySelector("#prompt"),origin);
  await page.getByRole("button",{name:"Preview swatch.js · lines 2–2",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),selected+"\r\n");
  assert.equal(await page.locator("#attachmentReviewHeading").innerText(),"swatch.js · lines 2–2");
  assert.ok(await page.locator("#attachmentsDialog .attachment-picker").isHidden());
  assert.ok(await page.locator("#closeAttachments").evaluate(button=>button===document.activeElement));
  await page.locator("#closeAttachments").click();
  console.log("The "+drag.width+"px preview (horizontal scroll "+drag.scrollLeft+"px) found copper, extended it with Shift+Right, selected exactly 'swatch' by mouse drag and attached the validated CRLF line range.");
};
