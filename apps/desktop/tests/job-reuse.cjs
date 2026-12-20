const assert = require("node:assert/strict");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

const jobLog=require("./job-log.cjs");
const args=["-e",jobLog.script,"two words",""];
const expected=JSON.stringify(args.slice(2));

exports.start = async function start(page,review) {
  await clickTool(page,"#jobs");
  await page.locator("#jobCommand").fill("node");
  for (const [i,value] of args.entries()) {
    await page.locator("#addJobArg").click();
    await page.locator("#jobArgs input").nth(i).fill(value);
  }
  const approval=await review(()=>page.locator("#jobStart").click());
  await approval.getByRole("button",{name:"Run once"}).click();
  await page.locator("#jobOutput").filter({hasText:expected}).waitFor();
  await page.locator("#jobReuse").waitFor();
  const id=await page.locator("#jobList").inputValue();
  await page.locator("#closeJobs").click();
  return id;
};

exports.restore = async function restore(page,review,root,id) {
  await clickTool(page,"#jobs");
  await page.locator("#jobReuse").waitFor();
  assert.equal(await page.locator("#jobList").inputValue(),id);
  await jobLog.afterRestart(page);
  await clickTool(page,"#jobs");
  await page.locator("#jobReuse").waitFor();
  assert.equal(await page.locator("#jobCommand").inputValue(),"");
  await page.getByRole("button",{name:"Use this command again"}).press("Enter");
  assert.equal(await page.locator("#jobCommand").inputValue(),"node");
  assert.deepEqual(await page.locator("#jobArgs input").evaluateAll(inputs=>inputs.map(input=>input.value)),args);
  assert.equal(path.relative(root,await page.locator("#jobDirectory").textContent()),"");
  assert.equal(await page.locator("#jobList option").count(),1);
  await page.locator("#jobArgs input").nth(2).fill("edited argument");
  const approval=await review(()=>page.locator("#jobStart").click());
  assert.deepEqual(JSON.parse(await approval.locator("#arguments").textContent()),[...args.slice(0,2),"edited argument",""]);
  await approval.getByRole("button",{name:"Decline"}).click();
  await page.locator("#jobStart:enabled").waitFor();
  await page.locator("#jobRefresh").click();
  assert.equal(await page.locator("#jobList option").count(),1);
  await page.locator("#closeJobs").click();
};
