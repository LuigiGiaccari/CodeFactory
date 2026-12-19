const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {setTimeout:delay} = require("node:timers/promises");

// Drive the same installed chat in both clients. Only OS-native approval
// differs between the hosts; controls and process results are shared.
exports.verify = async function verify(frame,{workspace,approveJob}) {
  const folder=await fs.mkdtemp(path.join(workspace,"job-fixture-"));
  const build=path.join(folder,"build.cjs");
  await fs.writeFile(build,[
    "if (process.argv[2] === 'watch') {",
    "  console.error('Tests are watching');",
    "  setTimeout(()=>{},60000);",
    "} else {",
    "  console.log('Build succeeded');",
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
    await dialog.locator("#jobCommand").fill("node");
    await dialog.locator("#jobArgs").fill(JSON.stringify([path.relative(workspace,build),task]));
    await approveJob(()=>dialog.locator("#jobStart").click());
    await frame.waitForFunction(old=>{
      const current=document.querySelector("#jobList").value;
      return current && current!==old && !document.querySelector("#jobStart").disabled;
    },previous);
  };
  try {
    await frame.locator("#moreActions").click();
    await frame.locator("#jobs").click();
    await start("build");
    await refresh("succeeded","Build succeeded");
    const first=await selected.inputValue();
    assert.ok(first);
    await start("watch");
    await refresh("running","Tests are watching");
    const watch=await selected.inputValue();
    assert.ok(watch && watch!==first);
    await dialog.locator("#closeJobs").click();
    await frame.locator("#moreActions").click();
    await frame.locator("#jobs").click();
    await selected.selectOption(watch);
    await refresh("running","Tests are watching");
    await dialog.locator("#jobCancel").click();
    await refresh("cancelled","Tests are watching");
    await selected.selectOption(first);
    await refresh("succeeded","Build succeeded");
    await dialog.locator("#closeJobs").click();
  } finally { await fs.unlink(build); await fs.rmdir(folder); }
};
