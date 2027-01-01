const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {png} = require("../../../tests/attachment-fixture.cjs");

module.exports = async function verifyAttachmentPalette(app,page,workspace) {
  const field = page.locator("#commandInput");
  async function search(query) {
    await page.keyboard.press("Control+Shift+p");
    await field.fill(query);
  }
  await page.locator("#prompt").focus();
  await search("snippet");
  const selected = page.getByRole("option",{name:"Attach highlighted lines"});
  assert.equal(await selected.getAttribute("aria-disabled"),"true");
  assert.equal(await page.locator("#"+await selected.getAttribute("aria-describedby")).textContent(),"Select lines in a file first.");
  assert.equal(await field.getAttribute("aria-activedescendant"),null);
  await field.press("Enter");
  assert.ok(await field.isVisible());
  await field.press("Escape");
  await page.locator("#attachToggle").click();
  assert.ok(await page.getByRole("button",{name:"Choose file and lines…",exact:true}).isEnabled());
  assert.ok(await page.locator("#attachHighlighted").isDisabled());
  assert.ok(await page.locator("#attachHighlighted").isHidden());
  assert.ok(await page.locator("#attachHighlightDetail").isHidden());
  await page.keyboard.press("Escape");

  const source = "palette-excerpt.txt", image = "palette-picture.png";
  await fs.writeFile(path.join(workspace,source),"Private prefix\r\nChosen line\r\nPrivate suffix");
  await fs.writeFile(path.join(workspace,image),png);
  for (const [query,label,file] of [["upload document","Attach files…",source],["screenshot","Attach image…",image]]) {
    await search(query);
    await app.evaluate(({dialog},{file,imageOnly})=>{
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async (_window,options)=>{
        dialog.showOpenDialog = original;
        if (!options.properties.includes("multiSelections") || !!options.filters !== imageOnly)
          throw Error("Unexpected attachment dialog options");
        return {canceled:false,filePaths:[file]};
      };
    },{file:path.join(workspace,file),imageOnly:file===image});
    await page.getByRole("option",{name:label}).click();
    await page.getByRole("button",{name:"Preview "+file,exact:true}).waitFor();
    await page.getByRole("button",{name:"Remove "+file,exact:true}).click();
  }

  await page.keyboard.press("Control+p");
  const quick = page.locator("#quickOpenInput");
  await quick.fill(source+":2");
  await page.locator("#quickOpenResults [role=option]").first().waitFor();
  await quick.press("Enter");
  await page.locator("#sideAddSelection:enabled").waitFor();
  // Open through Tools too. Clicking its disclosure must retain the excerpt.
  await page.locator("#toolsToggle").click();
  await page.locator("#openCommandPalette").click();
  await field.fill("selected lines");
  assert.equal(await selected.getAttribute("aria-disabled"),null);
  assert.equal(await selected.locator("small").textContent(),source+" · lines 2–2");
  assert.equal(await selected.getAttribute("aria-selected"),"true");
  await field.press("Enter");
  await page.getByRole("button",{name:"Preview "+source+" · lines 2–2",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#attachmentText").textContent==="Chosen line");
  await page.locator("#removeAttachment").click();
  await page.locator("#attachmentsDialog[open]").waitFor({state:"hidden"});
  await app.evaluate(({dialog},file)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async(_win,options)=>{
      dialog.showOpenDialog=original;
      if (options.buttonLabel!=="Select source file") throw Error("Unexpected picker: "+options.buttonLabel);
      return {canceled:false,filePaths:[file]};
    };
  },path.join(workspace,source));
  await search("choose file and lines");
  await field.press("Enter");
  await page.locator("#sideFilePreview:visible").waitFor();
  await page.locator("#sideRange").evaluate(el=>{el.open=true;});
  await page.locator("#sideRangeStart").fill("3");
  await page.locator("#sideRangeEnd").fill("3");
  await page.locator("#sideRangeForm button").click();
  await page.locator("#sideAddSelection:enabled").waitFor();
  await page.locator("#backToChat").click();
  await page.locator("#attachToggle").click();
  assert.equal(await page.locator("#attachHighlightDetail").innerText(),source+" · lines 3–3");
  await page.locator("#attachHighlighted").click();
  await page.getByRole("button",{name:"Remove "+source+" · lines 3–3",exact:true}).click();
  console.log("The palette staged a file, an image and the exact selected line, and explained a missing selection.");
};
