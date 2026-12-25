const assert = require("node:assert/strict");
const selection = require("./job-output-selection.cjs");

// The same stream emits the first diagnostic and enough progress lines to
// evict it from the live tail. The job-reuse test reopens the app before Find.
exports.script = [
  "console.log('build-diagnostic.cjs:2:3 missing-file.cjs:1:1');",
  "console.log('compiler ERROR CF123 first occurrence');",
  "console.log('progress line\\n'.repeat(8000));",
  "console.log('    at '+require('node:path').resolve(\"O'Brien Labs/stack-entry.cjs\")+':2:3');",
  "console.log('compiler ERROR CF123 second occurrence');",
  "console.log(JSON.stringify(process.argv.slice(1)));",
  "process.exitCode=2;",
].join(" ");

exports.afterRestart = async function afterRestart(page) {
  const dialog = page.locator("#jobsDialog");
  assert.ok(!(await dialog.locator("#jobOutput").textContent()).includes("first occurrence"));
  await dialog.getByRole("button",{name:"Find in output"}).click();
  const panel = page.locator("#jobMonitorPanel");
  const query=panel.getByLabel("Find in saved output");
  await panel.getByRole("button",{name:"Back to live output"}).click();
  await panel.getByRole("button",{name:"Jump to error"}).press("Enter");
  await panel.locator("#jobLogExcerpt mark").filter({hasText:"compiler ERROR CF123 first occurrence"}).waitFor();
  await query.fill("diagnostic.cjs");
  const link=panel.locator("#jobLogExcerpt").getByRole("button",{name:"build-diagnostic.cjs:2:3",exact:true});
  await link.waitFor();
  assert.equal(await link.evaluate(node=>getComputedStyle(node).paddingBlockStart),"0px");
  assert.equal(await link.locator("mark").textContent(),"diagnostic.cjs");
  assert.equal(await panel.locator("#jobLogExcerpt .source-location").count(),1);
  await link.press("Enter");
  await page.waitForFunction(()=>{
    const preview=document.getElementById("sideFilePreview");
    return document.activeElement===preview && preview.value.startsWith("// Job source\n") &&
      preview.selectionStart==="// Job source\n  ".length;
  });
  await page.locator("#backToChat").click();
  assert.equal(await query.inputValue(),"diagnostic.cjs");
  assert.equal(await panel.locator("#jobLogCount").textContent(),"1 of 1");
  assert.equal(await link.locator("mark").textContent(),"diagnostic.cjs");
  await page.locator("#sideConversations").click();
  await query.fill("stack-entry.cjs");
  await panel.locator("#jobLogExcerpt").getByRole("button",{name:/O'Brien Labs[\\/]stack-entry\.cjs:2:3$/}).press("Enter");
  await page.waitForFunction(()=>{
    const preview=document.getElementById("sideFilePreview");
    return document.activeElement===preview && preview.value.startsWith("// Stack source\n") &&
      preview.selectionStart==="// Stack source\n  ".length;
  });
  await page.locator("#sideConversations").click();
  await panel.getByLabel("Find in saved output").fill("error CF123");
  await panel.getByText("1 of 2",{exact:true}).waitFor();
  assert.equal(await panel.locator("#jobLogExcerpt mark").textContent(),"ERROR CF123");
  assert.ok((await panel.locator("#jobLogExcerpt").textContent()).includes("first occurrence"));
  const text="compiler ERROR CF123 first occurrence";
  const originalDraft=await page.locator("#prompt").inputValue();
  const command=await panel.locator("#jobMonitorCommand").textContent();
  await selection.selectText(panel.locator("#jobLogExcerpt"),text);
  await panel.locator("#jobAskOutput:enabled").click();
  const chip=await selection.review(page,command,"exit 2",text);
  await chip.locator(".attachment-remove").click();
  await chip.waitFor({state:"detached"});
  if (!originalDraft) {
    assert.equal(await page.locator("#prompt").inputValue(),"What does this job output mean?");
    await page.locator("#prompt").fill("");
  } else assert.equal(await page.locator("#prompt").inputValue(),originalDraft);
  await panel.getByRole("button",{name:"Next match"}).click();
  await panel.getByText("2 of 2",{exact:true}).waitFor();
  assert.ok((await panel.locator("#jobLogExcerpt").textContent()).includes("second occurrence"));
  await panel.getByRole("button",{name:"Previous match"}).press("Enter");
  await panel.getByText("1 of 2",{exact:true}).waitFor();
  await panel.getByRole("button",{name:"Back to live output"}).click();
  await panel.locator("#jobMonitorOutput").filter({hasText:"second occurrence"}).waitFor();
  assert.ok(!(await panel.locator("#jobMonitorOutput").textContent()).includes("first occurrence"));
  await panel.getByRole("button",{name:"Close job output"}).click();
};
