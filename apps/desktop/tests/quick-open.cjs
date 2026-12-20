const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyQuickOpen(page,workspace) {
  const name = "invoice-total.cjs";
  await fs.mkdir(path.join(workspace,"examples"));
  const files = ["examples/"+name,"src/"+name];
  for (const file of files) {
    const text = Array.from({length:8100},(_,i) => "Line "+(i+1)+" in "+file).join("\r\n");
    await fs.writeFile(path.join(workspace,file),text);
  }
  await page.locator("#sideFindFile").click();
  const input = page.locator("#quickOpenInput");
  await input.fill(name+":8000");
  const options = page.locator("#quickOpenResults [role=option]");
  await options.nth(1).waitFor();
  assert.deepEqual((await options.evaluateAll(nodes => nodes.map(n => n.dataset.path))).sort(),files);
  assert.deepEqual((await options.locator("span").allTextContents()).sort(),["examples/","src/"]);
  await input.press("ArrowDown");
  const chosen = await options.nth(1).getAttribute("data-path");
  await input.press("Enter");
  const selected = "Line 8000 in "+chosen;
  await page.waitForFunction(text=>{
    const field = document.getElementById("sideFilePreview");
    return field.value.slice(field.selectionStart,field.selectionEnd) === text && document.activeElement === field;
  },selected);
  await page.locator("#sideAddSelection").click();
  const chip = page.getByRole("button",{name:"Preview "+chosen+" · lines 8000–8000",exact:true});
  await chip.click();
  await page.waitForFunction(text=>document.getElementById("attachmentText").textContent===text,selected);
  await page.locator("#removeAttachment").click();
  await page.locator("#sideConversations").click();
  await page.locator("#prompt").focus();
  await page.keyboard.press("Control+p");
  await input.fill("src/"+name+":2");
  await input.press("Enter");
  await page.locator("#sideAskSelection:enabled").waitFor();
  await page.locator("#sideAskSelection").click();
  await page.getByRole("button",{name:"Remove src/"+name+" · lines 2–2",exact:true}).click();
  await page.locator("#prompt").fill("");
  console.log("Quick Open distinguished duplicate names and attached the selected source at the requested line.");
  await page.locator("#sideFiles").click();
  await page.getByRole("button",{name:"Find in files",exact:true}).click();
  const search = page.locator("#fileTextInput"), matches = page.locator("#fileTextResults button");
  const query = "Line 8000 in";
  await search.fill(query);
  await page.getByText("2 matching lines in 2 files.",{exact:true}).waitFor();
  assert.deepEqual((await matches.evaluateAll(rows => rows.map(row => row.dataset.path+":"+row.dataset.line))).sort(),files.map(file => file + ":8000"));
  assert.deepEqual((await matches.locator("code").allTextContents()).sort(),files.map(file => query + " " + file));
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
    await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"find-in-files.png")});
  }
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const contentFile = await matches.nth(1).getAttribute("data-path");
  await page.keyboard.press("Enter");
  await page.waitForFunction(({query,contentFile}) => {
    const field = document.getElementById("sideFilePreview");
    return document.getElementById("sideFileTitle").textContent === contentFile &&
      document.getElementById("sidePreviewStatus").textContent.startsWith("Line 8000 ·") &&
      document.activeElement === field && field.value.slice(field.selectionStart,field.selectionEnd) === query;
  },{query,contentFile});
  console.log("Find in files returned both matching snippets and opened line 8000 of the selected file.");
};
