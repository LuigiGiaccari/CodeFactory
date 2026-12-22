const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyWorkflowPicker(executablePath) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-workflows-"));
  const home=path.join(root,"home"), workspace=path.join(root,"Survey");
  const config=path.join(home,"desktop"), profile=path.join(home,"profile.json");
  const workflows=path.join(workspace,".codefactory","workflows"), requests=[];
  const provider=http.createServer(async(req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Literal command received."},finish_reason:"stop"}]}));
  });
  let app;
  try {
    await Promise.all([fs.mkdir(config,{recursive:true}),fs.mkdir(workflows,{recursive:true})]);
    await fs.writeFile(path.join(workflows,"review-notes.md"),"Review the $ARGUMENTS notes.");
    await fs.writeFile(path.join(workflows,"review-photos.md"),"Compare field photos.");
    await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+provider.address().port+"/v1",stream:false},
      models:[{id:"sample",priceTier:"free"}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard"}));
    await fs.writeFile(path.join(config,"settings.json"),JSON.stringify({workspace}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env});
    const page=await app.firstWindow(), prompt=page.locator("#prompt"), choices=page.locator("#workflowChoices button");
    await page.locator('#modelList [data-model="sample"]').waitFor({state:"attached"});
    await prompt.fill("/rev");
    await choices.nth(1).waitFor();
    assert.deepEqual(await choices.allTextContents(),["/review-notes","/review-photos"]);
    assert.equal(await choices.first().getAttribute("aria-selected"),"true");
    const preview=page.locator("#workflowPreview");
    await preview.filter({hasText:"Review the"}).waitFor();
    const rows=await choices.evaluateAll(buttons=>buttons.map(button=>button.getBoundingClientRect().toJSON()));
    assert.ok(rows[1].top>=rows[0].bottom,"Workflow choices should occupy separate rows");
    await prompt.press("ArrowDown");
    await preview.filter({hasText:"Compare field photos."}).waitFor();
    assert.equal(await choices.nth(1).getAttribute("aria-selected"),"true");
    assert.equal(await prompt.inputValue(),"/rev");
    await page.keyboard.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="Compare field photos.");
    await prompt.fill("/rev morning");
    await choices.first().waitFor();
    await preview.filter({hasText:"Review the morning notes."}).waitFor();
    await prompt.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="Review the morning notes.");
    assert.equal(requests.length,0);
    await prompt.fill("/review-notz morning");
    await page.locator("#send").click();
    const literal=page.getByRole("button",{name:"Send as text",exact:true});
    await literal.waitFor();
    assert.equal(await prompt.inputValue(),"/review-notz morning");
    assert.equal(requests.length,0);
    await literal.click();
    await page.locator("#chat").getByText("Literal command received.",{exact:true}).waitFor();
    assert.ok(requests.some(req=>req.messages.at(-1).content==="/review-notz morning"));
    console.log("The slash picker filtered by prefix, previewed both keyboard choices offline, preserved arguments and sent an unknown name only after Send as text.");
  } finally {
    if (app) await app.close();
    provider.closeAllConnections();
    if (provider.listening) await new Promise(resolve=>provider.close(resolve));
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
