const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");

const jobLog=require("./job-log.cjs");
const args=["-e",jobLog.script+" console.log('Working from ' + process.cwd());","two words",""];
const expected=JSON.stringify(args.slice(2));
const relative="packages/example app";

exports.start = async function start(page,review,root,browse) {
  const cwd=path.join(root,relative);
  await fs.mkdir(cwd,{recursive:true});
  await fs.writeFile(path.join(root,"build-diagnostic.cjs"),"// Root version\n");
  await fs.writeFile(path.join(cwd,"build-diagnostic.cjs"),"// Job source\n  failedBuild();\n");
  for (const [folder,comment] of [["O'Brien Labs","Stack source"],["Labs","Other file"]]) {
    await fs.mkdir(path.join(cwd,folder));
    await fs.writeFile(path.join(cwd,folder,"stack-entry.cjs"),"// "+comment+"\n  failedBuild();\n");
  }
  await clickTool(page,"#jobs");
  const emptyHistory=page.getByText("No background jobs.",{exact:true});
  await page.locator("#jobFields:enabled #jobCommand").waitFor();
  assert.ok(await emptyHistory.isHidden());
  assert.ok(await page.locator("#jobCommand").evaluate(input=>document.activeElement===input));
  assert.ok(await page.locator("#addJobArg").evaluate(button=>
    button.getBoundingClientRect().bottom<=document.getElementById("jobFolder").getBoundingClientRect().top));
  assert.ok(await page.locator("#jobCommand").evaluate(input=>
    Math.abs(input.getBoundingClientRect().right-document.getElementById("jobFolder").getBoundingClientRect().right)<1),
  "Program and working folder share the same action column");
  const configure=page.locator("#jobScopeControls #jobConfigure");
  assert.ok(await page.locator("#jobScopeControls #jobRefresh").isVisible());
  assert.ok(await page.locator("#jobScopeControls").getByRole("button",{name:"Refresh jobs",exact:true}).isVisible());
  assert.equal(await page.locator("#jobScopeLabel").evaluate(label=>getComputedStyle(label).columnGap),"8px");
  assert.equal(await configure.getAttribute("aria-expanded"),"true");
  await page.locator("#jobCommand").fill("node");
  await configure.press("Enter");
  assert.ok(await page.locator("#jobLaunch").isHidden());
  assert.ok(await emptyHistory.isVisible());
  assert.ok(await page.locator("#jobStart").isHidden());
  await configure.press("Space");
  assert.equal(await page.locator("#jobCommand").inputValue(),"node");
  assert.ok(await page.locator("#jobCommand").evaluate(input=>document.activeElement===input));
  await page.getByLabel("Working folder in workspace").fill("../outside");
  assert.ok(await page.locator("#jobStart").isDisabled());
  await browse(cwd);
  await page.waitForFunction(folder=>document.querySelector("#jobFolder").value===folder,relative);
  assert.equal(path.relative(cwd,await page.locator("#jobDirectory").textContent()),"");
  for (const [i,value] of args.entries()) {
    await page.locator("#addJobArg").click();
    await page.locator("#jobArgs input").nth(i).fill(value);
  }
  await page.locator("#addJobArg").click();
  await page.getByRole("button",{name:"Remove argument 5",exact:true}).click();
  assert.equal(await page.locator("#jobArgs input").count(),args.length);
  const approval=await review(()=>page.locator("#jobStart").click());
  await approval.getByRole("button",{name:"Run once"}).waitFor();
  assert.equal(await approval.locator("#directory").textContent(),await fs.realpath(cwd));
  await approval.getByRole("button",{name:"Run once"}).click();
  await page.locator("#jobOutput").filter({hasText:expected}).waitFor();
  await page.locator("#jobOutput").filter({hasText:"Working from "+await fs.realpath(cwd)}).waitFor();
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
  assert.ok(await page.locator("#jobLaunch").isHidden());
  assert.equal(await page.locator("#jobConfigure").getAttribute("aria-expanded"),"false");
  await page.getByRole("button",{name:"Edit and rerun"}).press("Enter");
  assert.equal(await page.locator("#jobCommand").inputValue(),"node");
  assert.deepEqual(await page.locator("#jobArgs input").evaluateAll(inputs=>inputs.map(input=>input.value)),args);
  assert.equal(await page.getByLabel("Working folder in workspace").inputValue(),relative);
  assert.equal(path.relative(path.join(root,relative),await page.locator("#jobDirectory").textContent()),"");
  assert.equal(await page.locator("#jobList option").count(),1);
  await page.locator("#jobArgs input").nth(2).fill("edited argument");
  const approval=await review(()=>page.locator("#jobStart").click());
  await approval.getByRole("button",{name:"Decline"}).waitFor();
  assert.equal(await approval.locator("#directory").textContent(),await fs.realpath(path.join(root,relative)));
  assert.deepEqual(JSON.parse(await approval.locator("#arguments").textContent()),[...args.slice(0,2),"edited argument",""]);
  await approval.getByRole("button",{name:"Decline"}).click();
  await page.locator("#jobStart:enabled").waitFor();
  await page.locator("#jobRefresh").click();
  assert.equal(await page.locator("#jobList option").count(),1);
  await page.locator("#closeJobs").click();
};
