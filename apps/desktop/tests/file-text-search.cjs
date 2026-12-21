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
  assert.deepEqual(await hit.locator("mark").allTextContents(),[query,query]);
  await page.locator("#fileTextStatus").filter({hasText:"3 occurrences."}).waitFor();
  await hit.locator("mark").nth(1).click();
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line) + line.lastIndexOf(query);
    return document.activeElement === field && field.selectionStart === start &&
      field.value.slice(start,field.selectionEnd) === query;
  },{line,query});
  const fieldAtMatch = page.locator("#sideFilePreview");
  await fieldAtMatch.press("Shift+F3");
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line)+line.indexOf(query);
    return document.activeElement===field && field.selectionStart===start && field.selectionEnd===start+query.length;
  },{line,query});
  await page.locator("#backToMatches").click();
  assert.ok(await hit.evaluate(row=>row===document.activeElement));
  assert.equal(await hit.locator("mark").first().getAttribute("aria-current"),"true");
  await hit.press("Enter");
  await fieldAtMatch.press("F3");
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line)+line.lastIndexOf(query);
    return field.selectionStart===start && field.selectionEnd===start+query.length;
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

  const catalog = "src/catalog.txt", marker = "reviewReleaseHandoff";
  const rows = Array.from({length:4200},(_,i) => i === 899 ? marker : String(i+1) + " audit " + "x".repeat(145));
  await fs.writeFile(path.join(workspace,catalog),rows.join("\r\n"));
  await page.locator("#sideFindText").click();
  await input.fill(marker);
  const status = page.locator("#fileTextStatus");
  await status.filter({hasText:"Skipped 1 file over 512 KiB."}).waitFor();
  assert.equal(await results.locator("button").count(),0);
  await page.getByLabel("Skipped large file").selectOption(catalog);
  await page.locator("#fileTextDialog").getByRole("button",{name:"Search this file",exact:true}).click();
  await status.filter({hasText:"through line 4200"}).waitFor();
  await results.getByRole("button",{name:catalog+", line 900, "+marker,exact:true}).click();
  const range = page.locator("#sidePreviewStatus"), field = page.locator("#sideFilePreview");
  await range.filter({hasText:"Lines 880–1007"}).waitFor();
  const selected = () => field.evaluate(n => n.value.slice(n.selectionStart,n.selectionEnd));
  assert.equal(await selected(),marker);
  const originalTop = await field.evaluate(n => n.scrollTop);
  await page.getByRole("button",{name:"Next lines",exact:true}).click();
  await range.filter({hasText:"Lines 1008–1135"}).waitFor();
  assert.ok((await field.inputValue()).includes(rows[1019]));
  await page.locator("#sideFindFile").click();
  await page.locator("#quickOpenInput").fill("examples/diagnostics.txt");
  await page.locator("#quickOpenInput").press("Enter");
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="invoiceMismatch");
  await page.getByRole("button",{name:"Back in Files"}).click();
  await range.filter({hasText:"Lines 1008–1135"}).waitFor();
  assert.ok((await field.inputValue()).includes(rows[1019]));
  await page.getByRole("button",{name:"Previous lines",exact:true}).click();
  await range.filter({hasText:"Lines 880–1007"}).waitFor();
  assert.equal(await selected(),marker);
  assert.equal(await field.evaluate(n => n.scrollTop),originalTop);
  await page.locator("#sideAddSelection").click();
  await page.getByRole("button",{name:"Preview "+catalog+" · lines 900–900",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),marker);
  await page.locator("#removeAttachment").click();
  await page.locator("#sideRange summary").click();
  await page.locator("#sideRangeStart").fill("3800");
  await page.locator("#sideRangeEnd").fill("4055");
  await page.getByRole("button",{name:"Highlight lines"}).click();
  await page.locator("#sideSelectionCount").filter({hasText:"Lines 3800–4055 · 256 of 256 lines"}).waitFor();
  await page.locator("#sideAddSelection").click();
  await page.getByRole("button",{name:"Preview "+catalog+" · lines 3800–4055",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),rows.slice(3799,4055).join("\r\n")+"\r\n");
  await page.locator("#removeAttachment").click();
  for (const [name,text,notice] of [
    ["too-many-lines.txt",Array(257).fill("a").join("\r\n"),"257 of 256 lines"],
    ["wide-unicode.txt","界".repeat(22000),"64 KiB"],
  ]) {
    await fs.writeFile(path.join(workspace,name),text);
    await page.locator("#sideFindFile").click();
    await page.locator("#quickOpenInput").fill(name);
    await page.locator("#quickOpenInput").press("Enter");
    await page.waitForFunction(name=>document.getElementById("sideFileTitle")?.dataset.path===name &&
      document.activeElement===document.getElementById("sideFilePreview"),name);
    await field.press("Control+a");
    await page.locator("#sideSelectionCount").filter({hasText:notice}).waitFor();
    assert.equal(await page.locator("#sideAddSelection").isEnabled(),false);
  }
  console.log("Find in files identified a skipped catalog, searched it through line 4200 and restored the line 900 selection after paging.");
};
