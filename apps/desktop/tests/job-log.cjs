const assert = require("node:assert/strict");

// The same stream emits the first diagnostic and enough progress lines to
// evict it from the live tail. The job-reuse test reopens the app before Find.
exports.script = [
  "console.log('compiler ERROR CF123 first occurrence');",
  "console.log('progress line\\n'.repeat(8000));",
  "console.log('compiler ERROR CF123 second occurrence');",
  "console.log(JSON.stringify(process.argv.slice(1)));",
  "process.exitCode=2;",
].join(" ");

exports.afterRestart = async function afterRestart(page) {
  const dialog = page.locator("#jobsDialog");
  assert.ok(!(await dialog.locator("#jobOutput").textContent()).includes("first occurrence"));
  await dialog.getByRole("button",{name:"Find in output"}).click();
  const panel = page.locator("#jobMonitorPanel");
  await panel.getByLabel("Find in saved output").fill("error CF123");
  await panel.getByText("Match 1 of 2",{exact:true}).waitFor();
  assert.equal(await panel.locator("mark").textContent(),"ERROR CF123");
  assert.ok((await panel.locator("#jobLogExcerpt").textContent()).includes("first occurrence"));
  await panel.getByRole("button",{name:"Next match"}).click();
  await panel.getByText("Match 2 of 2",{exact:true}).waitFor();
  assert.ok((await panel.locator("#jobLogExcerpt").textContent()).includes("second occurrence"));
  await panel.getByRole("button",{name:"Back to live output"}).click();
  await panel.locator("#jobMonitorOutput").filter({hasText:"second occurrence"}).waitFor();
  assert.ok(!(await panel.locator("#jobMonitorOutput").textContent()).includes("first occurrence"));
  await panel.getByRole("button",{name:"Close job output"}).click();
};
