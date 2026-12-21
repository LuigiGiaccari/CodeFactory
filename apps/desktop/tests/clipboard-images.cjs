const assert = require("node:assert/strict");
const {png} = require("../../../tests/attachment-fixture.cjs");

module.exports = async function verifyClipboardImages(page, calls) {
  const before = calls.length;
  const prompt = page.locator("#prompt");
  await prompt.fill("Unsent draft");
  for (const invalid of [null, {images:[null]}, {images:[{name:12,bytes:[]}]}]) {
    await assert.rejects(page.evaluate(value=>window.codefactory.pasteImages(value && {conversationKey:"test",...value}),invalid), /Paste (up to eight images|a named image)/);
  }
  async function paste(images, text = "") {
    return prompt.evaluate((element, {images, text}) => {
      const data = new DataTransfer();
      if (text) data.setData("text/plain",text);
      for (const {name, bytes, type} of images)
        data.items.add(new File([Uint8Array.from(bytes)],name,{type}));
      const event = new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true});
      return element.dispatchEvent(event);
    }, {images,text});
  }
  const image = {name:"Screenshot.png", type:"image/png", bytes:[...png]};
  assert.equal(await paste([], "Normal text"), true, "Text-only paste keeps its native textarea action");
  await paste([image,{...image,bytes:[1,2,3]}]);
  await page.getByRole("status").filter({hasText:"intact, static PNG"}).waitFor();
  assert.equal(await page.locator(".attachment-chip[data-kind=image]").count(), 0, "Invalid batch is rejected together");
  await paste(Array(8).fill(image));
  await page.getByRole("status").filter({hasText:"maximum eight"}).waitFor();
  assert.equal(await page.locator(".attachment-chip[data-kind=image]").count(), 0, "Existing code selection counts toward the limit");
  assert.equal(await paste([image], "Caption"), true, "An image with a caption keeps ordinary text paste");
  const thumbnail = page.locator(".attachment-chip[data-kind=image] .attachment-thumbnail");
  await thumbnail.waitFor();
  await page.getByRole("button",{name:"Preview Screenshot.png"}).click();
  await page.waitForFunction(()=>document.querySelector("#attachmentImage").naturalWidth === 2);
  const preview=await page.locator("#attachmentImage").getAttribute("src");
  await page.locator("#closeAttachments").click();
  await prompt.evaluate(el=>{el.focus();el.setSelectionRange(2,7,"backward");});
  await page.getByRole("button",{name:"Remove Screenshot.png"}).click();
  await thumbnail.waitFor({state:"detached"});
  await page.locator("#undoAttachmentRemoval").click();
  await thumbnail.waitFor();
  assert.deepEqual(await prompt.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd,el.selectionDirection]),[true,2,7,"backward"]);
  await page.getByRole("button",{name:"Preview Screenshot.png"}).click();
  await page.waitForFunction(src=>document.querySelector("#attachmentImage").src===src,preview);
  await page.locator("#closeAttachments").click();
  await page.getByRole("button",{name:"Remove Screenshot.png"}).click();
  await thumbnail.waitFor({state:"detached"});
  assert.equal(await paste([image]), false, "Image-only paste is handled by the composer");
  await thumbnail.waitFor();
  assert.equal(await prompt.inputValue(), "Unsent draft");
  assert.equal(calls.length, before, "Pasting and previewing an image leaves it local until Send");
};
