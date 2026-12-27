const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

exports.seedActions = async function(root) {
  const folder=path.join(root,"build tools"), config=path.join(root,".codefactory");
  await Promise.all([fs.mkdir(folder),fs.mkdir(config,{recursive:true})]);
  const action=name=>({command:"node",args:["check.cjs",name],folder:"build tools"});
  await fs.writeFile(path.join(config,"actions.json"),JSON.stringify({
    setup:action("setup"),actions:{Build:action("build"),Test:action("test")}
  }));
  await fs.writeFile(path.join(folder,"check.cjs"),[
    "const fs=require('node:fs');",
    "const name=process.argv[2];",
    "if (name==='setup' && !fs.existsSync('retry.txt')) {fs.writeFileSync('retry.txt','');process.exitCode=7;}",
    "console.log(name+' in '+process.cwd());",
  ].join("\n"));
};

exports.verifyActions = async function({page,app,openReview,clickTool,project}) {
  const panel=page.locator("#projectActions");
  await panel.waitFor();
  const active=await page.locator("#projectActionWorkspace").textContent();
  assert.notEqual(path.resolve(active),path.resolve(project));
  const folder=await fs.realpath(path.join(active,"build tools"));
  for (const [name,state] of [["Setup","failed"],["Setup","succeeded"],["Test","succeeded"]]) {
    await panel.locator("#projectActionName").selectOption(name);
    const review=await openReview(app,()=>panel.getByRole("button",{name:"Review and run action"}).click());
    await review.getByRole("button",{name:"Run once"}).waitFor();
    assert.equal(await review.locator("#directory").textContent(),folder);
    assert.equal(JSON.parse(await review.locator("#executable").textContent()),"node");
    assert.deepEqual(JSON.parse(await review.locator("#arguments").textContent()),["check.cjs",name.toLowerCase()]);
    await review.getByRole("button",{name:"Run once"}).click();
    await page.locator("#jobsDialog[open] #jobState").filter({hasText:new RegExp("^"+state+"\\b")}).waitFor();
    assert.ok((await page.locator("#jobOutput").innerText()).includes(name.toLowerCase()+" in "+folder));
    await page.locator("#closeJobs").click();
    assert.equal(await page.locator("#sessions").inputValue(),"");
    await clickTool(page,"#jobs");
    await page.locator("#jobsDialog[open] #jobOutput").filter({hasText:name.toLowerCase()+" in "+folder}).waitFor();
    await page.locator("#closeJobs").click();
    await clickTool(page,"#trees");
    await panel.waitFor();
  }
  await assert.rejects(fs.stat(path.join(project,"build tools","retry.txt")),{code:"ENOENT"});
  await fs.unlink(path.join(folder,"retry.txt"));
};
