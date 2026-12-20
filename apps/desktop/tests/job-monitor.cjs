const assert = require("node:assert/strict");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function inspectMonitor(app,page,{watch,first,failed,workspace}) {
  const toggle = page.locator("#jobMonitorToggle");
  const panel = page.locator("#jobMonitorPanel");
  const output = panel.locator("#jobMonitorOutput");
  if (failed) {
    await toggle.filter({hasText:"Failed · exit 3"}).waitFor();
    await toggle.click();
    await output.filter({hasText:"Background check failed"}).waitFor();
    await page.locator("#prompt").fill("What failed on this line?");
    const ref = output.locator(".source-location");
    await ref.waitFor();
    await ref.press("Enter");
    await page.waitForFunction(() => {
      const field = document.getElementById("sideFilePreview");
      return document.activeElement === field && field.selectionStart === field.value.split("\n").slice(0,4).join("\n").length+3;
    });
    assert.ok(await panel.isVisible());
    assert.equal(await page.locator("#prompt").inputValue(),"What failed on this line?");
    await page.locator("#prompt").fill("");
    await page.locator("#sideConversations").click();
    await page.locator("#jobMonitorClose").click();
    return;
  }
  const sessionId = await page.locator("#sessions").inputValue();
  await toggle.filter({hasText:/Job running · \d/}).waitFor();
  // Returning to a saved conversation discovers its worker from disk.
  await page.locator("#new").click();
  await toggle.waitFor({state:"hidden"});
  await page.locator('[data-session-id="'+sessionId+'"]').click();
  await toggle.filter({hasText:/Job running · \d/}).waitFor();
  await toggle.press("Enter");
  await output.filter({hasText:"Tests are watching"}).waitFor();
  const select = page.locator("#jobMonitorSelect");
  assert.equal(await select.inputValue(),watch);
  await select.selectOption(first);
  await output.filter({hasText:"Build succeeded"}).waitFor();
  await page.locator("#jobMonitorClose").press("Enter");
  await clickTool(page,"#jobs");
  await page.locator("#jobOutput").filter({hasText:"Build succeeded"}).waitFor();
  assert.equal(await page.locator("#jobList").inputValue(),first);
  await page.locator("#closeJobs").click();
  await toggle.click();
  await select.selectOption(first);
  await output.filter({hasText:"Build succeeded"}).waitFor();
  await panel.getByRole("button",{name:"Use this command again"}).press("Enter");
  const dialog=page.locator("#jobsDialog[open]");
  await dialog.getByText("Command copied.",{exact:false}).waitFor();
  assert.equal(await dialog.locator("#jobList").inputValue(),first);
  assert.equal(await dialog.locator("#jobCommand").inputValue(),"node");
  assert.equal(path.relative(workspace,await dialog.locator("#jobDirectory").textContent()),"");
  const argv=await dialog.locator("#jobArgs input").evaluateAll(inputs=>inputs.map(input=>input.value));
  assert.ok(argv[0].endsWith("build task.cjs"));
  assert.deepEqual(argv.slice(1),["build","two words",""]);
  const labels=await dialog.locator("#jobList option").allTextContents();
  assert.ok(labels.some(label=>label.includes('build "two words" ""')));
  assert.ok(labels.some(label=>label.includes('watch "two words" ""')));
  const [approval]=await Promise.all([app.waitForEvent("window"),dialog.locator("#jobStart").click()]);
  await approval.getByRole("button",{name:"Run once"}).waitFor();
  assert.deepEqual(JSON.parse(await approval.locator("#arguments").textContent()),argv);
  await approval.getByRole("button",{name:"Decline"}).click();
  await dialog.locator("#jobStart:enabled").waitFor();
  assert.equal(await dialog.locator("#jobList option").count(),labels.length);
  await dialog.locator("#closeJobs").click();
  await select.selectOption(watch);
  await output.filter({hasText:"Tests are watching"}).waitFor();
  await page.locator("#prompt").fill("Follow up on the build");
  const original = await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    const size=win.getContentSize();
    win.setContentSize(460,620);
    return size;
  });
  try {
    await page.waitForFunction(()=>innerWidth<=520);
    const bounds = await panel.boundingBox();
    const send = await page.locator("#send").boundingBox();
    assert.ok(bounds && send && bounds.x>=0 && bounds.width+bounds.x<=460 && bounds.y+bounds.height<=send.y);
    await page.locator("#jobMonitorCancel").click();
    await toggle.filter({hasText:"Cancelled"}).waitFor();
  } finally {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),original);
  }
  await page.locator("#jobMonitorClose").press("Enter");
  await panel.waitFor({state:"hidden"});
  assert.equal(await page.locator("#prompt").inputValue(),"Follow up on the build");
  await page.locator("#prompt").fill("");
};
