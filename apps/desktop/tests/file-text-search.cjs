const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyFileTextSearch(page,workspace) {
  const query = "invoiceMismatch", file = "src/reconcile.js";
  const line = "const invoiceMismatchCount = report(\"" + query + "\");";
  const content = "// invoice record\r\n".repeat(6300) + line + "\r\n";
  await fs.writeFile(path.join(workspace,file),content);
  await fs.writeFile(path.join(workspace,"examples","diagnostics.txt"),query);
  await page.locator("#sideFiles").click();
  await page.locator("#sideFindText").click();
  const input = page.locator("#fileTextInput"), results = page.locator("#fileTextResults");
  await input.fill(query);
  const hit = results.locator('[data-path="src/reconcile.js"]');
  await hit.waitFor();
  assert.deepEqual((await results.locator("h3").allTextContents()).sort(),["examples/diagnostics.txt",file]);
  assert.equal(await hit.getAttribute("data-line"),"6301");
  assert.equal(await hit.locator("mark").textContent(),query);
  await hit.click();
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line) + line.lastIndexOf(query);
    return document.activeElement === field && field.selectionStart === start &&
      field.value.slice(start,field.selectionEnd) === query;
  },{line,query});
  await page.locator("#sideAddSelection").click();
  await page.getByRole("button",{name:"Preview "+file+" · lines 6301–6301",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),query);
  await page.locator("#removeAttachment").click();
  await page.locator("#sideFindText").click();
  assert.equal(await input.inputValue(),query);
  await hit.waitFor();
  await fs.writeFile(path.join(workspace,file),content.replaceAll(query,"updatedText"));
  await hit.press("Enter");
  await page.locator("#sidePreviewStatus").filter({hasText:"search match changed"}).waitFor();
  assert.equal(await page.locator("#sideAskSelection").isDisabled(),true);
  await page.locator("#sideFindText").click();
  await input.fill("nomatchinthisworkspace");
  await page.getByText("No matching lines.",{exact:true}).waitFor();
  await input.press("Escape");
  console.log("Find in files grouped matches by path, selected a late match for attachment and detected stale results.");
};
