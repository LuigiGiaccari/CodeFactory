const {projectAction} = require("./project-actions.cjs");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const {setTimeout:delay}=require("node:timers/promises");
const launchCandidate=require("./launch-candidate.cjs");

module.exports=async function usageEditsAndProjectScope(executablePath) {
  const {withSession,readManifest,listSessions}=await import("../../../packages/engine/sessions.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-budget-and-folders-"));
  const home=path.join(root,"home"),desktop=path.join(home,"desktop"),profile=path.join(home,"provider.json");
  const folders=["Controls","Sensors","Reference"].map(name=>path.join(root,name)), missing=path.join(root,"Offline");
  const project={id:randomUUID(),name:"Calibration",folders:[...folders,missing]};
  let release,requested,app;
  const hold=new Promise(resolve=>{release=resolve;}),received=new Promise(resolve=>{requested=resolve;});
  const server=http.createServer(async(req,res)=>{
    for await (const chunk of req) { /* Consume the local fixture's request. */ }
    requested();
    await hold;
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Finished the fixture turn."},finish_reason:"stop"}],
      usage:{prompt_tokens:5,completion_tokens:4}}));
  });
  try {
    await Promise.all([fs.mkdir(desktop,{recursive:true}),...folders.map(folder=>fs.mkdir(folder))]);
    const id=await withSession(home,folders[0],null,async(session,_root,save)=>{
      session.title="Inspect usage";
      session.messages=[{role:"user",content:"Fixture setup"},{role:"assistant",content:"Ready."}];
      session.spendingBudget={currency:"USD",amount:5};
      await save();
      return session.sessionId;
    });
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({
      workspace:folders[0],projects:[project],selectedSessions:{[folders[0]]:id}
    }));
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",
      stream:false,timeoutMs:90000},models:[{id:"fixture",priceTier:"free"}],
      profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1180,800));
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,id);
    await page.locator("#prompt").fill("Run a synthetic usage refresh.");
    await page.locator("#send").click();
    let timeout;
    try {
      await Promise.race([received,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error("Fixture request did not start.")),15000);})]);
    } finally { clearTimeout(timeout); }
    const open=async()=>{
      await page.locator("#openInsights").click();
      await page.locator("#usageEditThreshold").click();
      await page.locator("#usageBudgetDetails[open]").waitFor();
    };
    const amount=page.locator("#budgetAmount"),currency=page.locator("#budgetCurrency"),save=page.locator("#saveBudget");
    const status=page.locator("#budgetStatus");
    await open();
    await status.filter({hasText:"USD 5"}).waitFor();
    const edit=page.locator("#usageEditThreshold");
    assert.ok(await page.locator("#usageBudgetDetails > summary").isHidden());
    assert.ok(await page.locator("#budgetForm").evaluate(form=>{
      const box=form.getBoundingClientRect();
      return box.top>=document.getElementById("conversationSpending").getBoundingClientRect().bottom &&
        box.bottom<=document.getElementById("conversationOverview").getBoundingClientRect().top;
    }),"The budget editor opens immediately below the meters");
    await currency.fill("EUR");
    await amount.fill("123.45");
    await edit.press("Enter");
    await amount.waitFor({state:"hidden"});
    assert.ok(await edit.evaluate(button=>document.activeElement===button));
    await edit.press("Enter");
    assert.equal(await amount.inputValue(),"123.45");
    assert.ok(await amount.evaluate(input=>document.activeElement===input));
    await status.filter({hasText:"Unsaved threshold changes"}).waitFor();
    assert.ok(await save.isDisabled());
    release();
    await page.locator("#saveBudget:enabled").waitFor();
    assert.equal(await currency.inputValue(),"EUR");
    assert.equal(await amount.inputValue(),"123.45");
    await save.click();
    await status.filter({hasText:"EUR 123.45"}).waitFor();
    await page.locator("#insightCost").filter({hasText:"Unknown of EUR 123.45"}).waitFor();
    assert.deepEqual((await readManifest(home,folders[0],id)).spendingBudget,{currency:"EUR",amount:123.45});
    await amount.fill("12");
    await page.locator("#closeInsights").click();
    // The test's second writer can race a background session update. Acquire
    // the real lock before changing the saved threshold, keeping the UI draft.
    const deadline=performance.now()+5000;
    for (;;) {
      try {
        await withSession(home,folders[0],id,async(session,_root,save)=>{
          assert.deepEqual(session.spendingBudget,{currency:"EUR",amount:123.45});
          session.spendingBudget={currency:"USD",amount:24};
          await save();
        });
        break;
      } catch (error) {
        if (error.code!=="SESSION_BUSY" || performance.now()>=deadline) throw error;
        await delay(50);
      }
    }
    await open();
    await status.filter({hasText:"The saved threshold changed to USD 24"}).waitFor();
    assert.equal(await amount.inputValue(),"12");
    await page.locator("#discardBudgetEdit").click();
    assert.equal(await currency.inputValue(),"USD");
    assert.equal(await amount.inputValue(),"24");
    await amount.fill("333");
    await page.locator("#closeInsights").click();
    await page.locator("#prompt").fill("Start a second turn in this chat.");
    await page.locator("#send").click();
    await page.locator("#chat").getByText("Finished the fixture turn.",{exact:true}).nth(1).waitFor();
    await open();
    await status.filter({hasText:"Unsaved threshold changes"}).waitFor();
    assert.equal(await amount.inputValue(),"333");
    await page.locator("#closeInsights").click();
    await projectAction(page,"folders",project.name);
    await page.locator("#projectFolders").getByRole("button",{name:"Locate folder: "+missing}).waitFor();
    await projectAction(page,"multi",project.name);
    const dialog=page.locator("#multiFolderDialog"),primary=dialog.getByLabel("Writable folder for edits and commands");
    const start=dialog.getByRole("button",{name:"Create conversation"});
    assert.equal(await primary.inputValue(),folders[0]);
    assert.deepEqual(await primary.locator("option").evaluateAll(options=>options.map(o=>o.value)),folders);
    assert.deepEqual(await primary.locator("option").allTextContents(),folders.map(folder=>path.basename(folder)));
    assert.equal(await dialog.locator("#projectSharedParent").textContent(),path.dirname(folders[0]));
    await primary.focus();
    assert.ok(await dialog.locator("#projectPrimaryParent").isVisible());
    assert.equal(await dialog.locator("#projectPrimaryParent").textContent(),folders[0]);
    assert.equal(await dialog.locator("#projectReadFolders #projectScopeCount").textContent(),"Choose at least one folder.");
    assert.ok(await start.isDisabled());
    await dialog.getByLabel(folders[1],{exact:true}).check();
    await dialog.getByLabel(folders[2],{exact:true}).check();
    assert.equal(await dialog.locator("#projectScopeCount").textContent(),"2 read folders selected");
    await primary.selectOption(folders[1]);
    assert.equal(await dialog.locator("#projectScopeCount").textContent(),"1 read folder selected");
    assert.equal(await dialog.getByRole("checkbox",{name:folders[1],exact:true}).count(),0);
    assert.ok(await dialog.getByLabel(folders[2],{exact:true}).isChecked());
    assert.ok(!await dialog.getByLabel(folders[0],{exact:true}).isChecked());
    await primary.selectOption(folders[0]);
    assert.ok(await dialog.getByLabel(folders[1],{exact:true}).isChecked());
    await primary.selectOption(folders[1]);
    await dialog.getByLabel(folders[2],{exact:true}).uncheck();
    assert.ok(await start.isDisabled());
    await dialog.getByLabel(folders[0],{exact:true}).check();
    await start.click();
    await page.waitForFunction(folder=>document.querySelector("#projectChatScope").textContent==="This chat can also read "+folder,folders[0]);
    const scopeHome=path.join(desktop,"projects",project.id);
    const created=await listSessions(scopeHome,folders[1]);
    assert.equal(created.length,1);
    assert.deepEqual((await readManifest(scopeHome,folders[1],created[0].sessionId)).projectRoots,[folders[0]]);
    await open();
    await page.locator("#saveBudget:enabled").waitFor();
    assert.notEqual(await amount.inputValue(),"333");
    assert.ok(await page.locator("#discardBudgetEdit").isHidden());
    console.log("Usage preserves pending edits through completion, saves them, identifies concurrent changes and clears them for a different chat. Multi-folder chat stores only the chosen writable and read scopes.");
  } finally {
    release();
    if (app) await app.close();
    server.closeAllConnections();server.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
