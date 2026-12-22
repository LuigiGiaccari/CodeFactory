const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {setTimeout:delay} = require("node:timers/promises");
const { clickTool } = require("./conversation-tools.cjs");

// Drive the same installed chat in both clients. Only OS-native approval
// differs between the hosts; controls and process results are shared.
exports.verify = async function verify(frame,{workspace,approveJob,inspectMonitor,checkpoint}) {
  const folder=await fs.mkdtemp(path.join(workspace,"job-fixture-"));
  const build=path.join(folder,"build task.cjs");
  const advance=path.join(folder,"advance");
  const failureLocation='"'+path.relative(workspace,build)+'":5:3';
  await fs.writeFile(build,[
    "if (process.argv[2] === 'watch') {",
    "  console.error('Tests are watching');",
    ...(inspectMonitor ? [
      "  console.log('Initial scan complete.');",
      "  const fs=require('node:fs');",
      "  const advance=require('node:path').join(__dirname,'advance');",
      "  const timer=setInterval(()=>{if(fs.existsSync(advance)){clearInterval(timer);console.log('progress line\\n'.repeat(3500)+'Tests are watching · next batch');}},100);",
    ] : []),
    "  setTimeout(()=>{},60000);",
    "} else if (process.argv[2] === 'fail') {",
    `  console.error('Background check failed', ${JSON.stringify(failureLocation)}); process.exitCode = 3;`,
    "} else {",
    "  console.log('Build succeeded', JSON.stringify(process.argv.slice(2)));",
    "}",
  ].join("\n"));
  const dialog=frame.locator("#jobsDialog[open]");
  const selected=dialog.locator("#jobList");
  const refresh=async (state,marker)=>{
    const deadline=Date.now()+20000;
    do {
      if ((await dialog.locator("#jobState").textContent()).toLowerCase().includes(state) &&
          (await dialog.locator("#jobOutput").textContent()).includes(marker)) return;
      await dialog.locator("#jobRefresh").click();
      await delay(180);
    } while (Date.now()<deadline);
    assert.fail("Job did not show "+state+" and "+marker+". Displayed: "+await dialog.locator("#jobState").textContent());
  };
  const start=async task=>{
    const previous=await selected.inputValue();
    if (await dialog.locator("#jobLaunch").isHidden()) await dialog.getByRole("button",{name:"New job",exact:true}).click();
    await dialog.locator("#jobCommand").fill("node");
    const args=dialog.locator("#jobArgs input");
    const values=[path.relative(workspace,build),task,"two words",""];
    if (await args.count()===0) {
      for (const _ of values) await dialog.locator("#addJobArg").click();
      await dialog.locator("#addJobArg").click();
      await dialog.getByRole("button",{name:"Remove argument 5",exact:true}).click();
    }
    for (const [i,value] of values.entries()) await args.nth(i).fill(value);
    await frame.waitForFunction(()=>!!document.querySelector("#jobDirectory").textContent);
    assert.equal(path.relative(workspace,await dialog.locator("#jobDirectory").textContent()),"");
    const preview=await dialog.locator("#jobCommandPreview").textContent();
    assert.ok(preview.includes(JSON.stringify(values[0])) && preview.endsWith('"two words" ""'),preview);
    if (task==="build" && process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
      await dialog.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"background-job-arguments.png")});
    await approveJob(()=>dialog.locator("#jobStart").click());
    await frame.waitForFunction(old=>{
      const current=document.querySelector("#jobList").value;
      return current && current!==old && !document.querySelector("#jobStart").disabled;
    },previous);
  };
  try {
    await clickTool(frame,"#jobs");
    await start("build");
    await refresh("succeeded",'Build succeeded ["build","two words",""]');
    const first=await selected.inputValue();
    assert.ok(first);
    await checkpoint?.("Verified background build output");
    await start("watch");
    await refresh("running","Tests are watching");
    const watch=await selected.inputValue();
    assert.ok(watch && watch!==first);
    await dialog.locator("#closeJobs").click();
    if (inspectMonitor) await inspectMonitor({watch,first,workspace,advance:()=>fs.writeFile(advance,"next")});
    await clickTool(frame,"#jobs");
    await selected.selectOption(watch);
    if (!inspectMonitor) {
      await refresh("running","Tests are watching");
      await dialog.locator("#jobCancel").click();
    }
    await refresh("cancelled","Tests are watching");
    await selected.selectOption(first);
    await refresh("succeeded","Build succeeded");
    if (inspectMonitor) {
      await start("fail");
      await refresh("failed","Background check failed");
    }
    await dialog.locator("#closeJobs").click();
    if (inspectMonitor) await inspectMonitor({failed:true});
  } finally { await fs.rm(advance,{force:true}); await fs.unlink(build); await fs.rmdir(folder); }
};
