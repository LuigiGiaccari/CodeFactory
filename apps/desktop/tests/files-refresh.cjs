const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyFileRefresh(page, workspace) {
  const folder = path.join(workspace,"src","orders");
  await fs.mkdir(folder);
  // Open a file from the second page to exercise both directory depth and
  // pagination. The filesystem determines which entries fall on each page.
  for (let first = 0; first < 505; first += 50) {
    const count = Math.min(50,505-first);
    await Promise.all(Array.from({length:count}, (_,i) => fs.writeFile(path.join(folder,`quote-${first+i}.js`),"")));
  }
  const refresh = page.locator("#sideFilesRefresh");
  await refresh.click();
  const orders = page.locator('#sideTree [data-path="src/orders"]');
  await orders.click();
  const files = page.locator('#sideTree [data-path^="src/orders/"]');
  const more = page.getByRole("button",{name:"Load more",exact:true});
  await more.waitFor();
  const firstPage = new Set(await files.evaluateAll(rows => rows.map(row=>row.dataset.path)));
  assert.equal(firstPage.size,500);
  await more.click();
  await page.waitForFunction(()=>document.querySelectorAll('#sideTree [data-path^="src/orders/"]').length===505);
  const name = (await files.evaluateAll(rows=>rows.map(row=>row.dataset.path))).find(name=>!firstPage.has(name));
  const file = path.join(workspace,name);
  const text = ["export const quotes = [", ...Array.from({length:150}, (_,i) =>
    `  {order: ${i+1}, subtotal: 100},`), "];"].join("\n");
  await fs.writeFile(file,text);
  const row = page.locator(`#sideTree [data-path="${name}"]`);
  await row.click();
  await page.waitForFunction(value=>document.getElementById("sideFilePreview").value===value,text);
  // Revealing the preview must expand the closed ancestors and page forward to the file.
  await page.locator('#sideTree [data-path="src"]').click();
  await row.waitFor({state:"detached"});
  const view=page.locator("#sideViewToggle");
  if (await view.isVisible()) await view.click();
  await page.locator("#sideRevealFile").click();
  await page.waitForFunction(path=>document.activeElement?.dataset.path===path,name);
  assert.equal(await row.getAttribute("aria-current"),"true");
  assert.equal(await files.count(),505);
  const preview = page.locator("#sideFilePreview");
  await preview.focus();
  await preview.evaluate(node => node.setSelectionRange(400,430));
  const top = await preview.evaluate(node => { node.scrollTop = 320; return node.scrollTop; });
  assert.ok(top>0);
  await page.locator("#sideTree").evaluate(node => { node.scrollTop = 0; });

  const updated = text.replaceAll("subtotal: 100","subtotal: 120");
  await fs.writeFile(file,updated);
  await fs.writeFile(path.join(folder,"new.js"),"// New quote");
  await refresh.click();
  await page.waitForFunction(value=>document.getElementById("sideFilePreview").value===value,updated);
  await page.locator('#sideTree [data-path="src/orders/new.js"]').waitFor({state:"attached"});
  assert.equal(await files.count(),506);
  assert.equal(await orders.getAttribute("aria-expanded"),"true");
  assert.equal(await row.getAttribute("aria-current"),"true");
  assert.equal(await page.locator("#sideFileTitle").getAttribute("data-path"),name);
  assert.equal(await preview.evaluate(node=>node.scrollTop),top);
  assert.equal(await page.locator("#sideAddSelection").isDisabled(),true);
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
    await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"files-refreshed.png")});
  }

  // Keep the replacement above the 64 KiB paging threshold while removing
  // the currently displayed page.
  await fs.writeFile(file,("Original quote".padEnd(180,".")+"\n").repeat(1200));
  await page.locator("#sideFindFile").click();
  await page.locator("#quickOpenInput").fill(name+":900");
  await page.locator("#quickOpenInput").press("Enter");
  const status = page.locator("#sidePreviewStatus");
  await status.filter({hasText:"Lines 880–1007"}).waitFor();
  await preview.focus();
  const pagePosition = await preview.evaluate(node => {
    node.setSelectionRange(32,70,"backward");
    node.scrollTop = 128;
    return [node.selectionStart,node.selectionEnd,node.selectionDirection,node.scrollTop];
  });
  await page.locator("#sideNextLines").click();
  await status.filter({hasText:"Lines 1008–1135"}).waitFor();
  await fs.unlink(path.join(folder,"new.js"));
  await refresh.click();
  await page.locator('#sideTree [data-path="src/orders/new.js"]').waitFor({state:"detached"});
  await status.filter({hasText:"Lines 1008–1135"}).waitFor();
  await page.locator("#sidePreviousLines").click();
  await status.filter({hasText:"Lines 880–1007"}).waitFor();
  assert.deepEqual(await preview.evaluate(node => [
    node.selectionStart,node.selectionEnd,node.selectionDirection,node.scrollTop
  ]),pagePosition);
  await fs.writeFile(file,("Updated quote".padEnd(180,".")+"\n").repeat(500));
  await refresh.click();
  await status.filter({hasText:"previous page no longer exists"}).waitFor();
  assert.ok((await preview.inputValue()).startsWith("Updated quote"));
  assert.equal(await preview.evaluate(node=>node.scrollTop),0);
  assert.equal(await page.locator("#sidePreviousLines").isDisabled(),true);
  await page.locator("#sideNextLines").click();
  await status.filter({hasText:"Lines 129–256"}).waitFor();

  await fs.unlink(file);
  await refresh.click();
  await page.locator("#sidePreviewStatus").getByText("This file no longer exists in the workspace.",{exact:true}).waitFor();
  await row.waitFor({state:"detached"});
  assert.equal(await preview.inputValue(),"");
  assert.equal(await page.locator("#sideAddSelection").isDisabled(),true);
  assert.equal(await orders.getAttribute("aria-expanded"),"true");
  await page.locator("#sideCloseFile").click();
  await orders.click();
  await fs.rm(folder,{recursive:true});
  console.log("Files refreshed a second-page preview in place, preserved expansion and scroll, and reported a removed file.");
};
