const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");
const {createProject,projectHome,workspaceIdentity} = require("../projects.cjs");
const {openTab,focusTab} = require("./conversation-tab.cjs");
const {clickTool} = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function memorySource(executablePath) {
  const {withSession,followupPreference}=await import("../../../packages/engine/sessions.js");
  const {privateActions}=await import("../../../packages/engine/private-state.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-memory-source-"));
  const home=path.join(root,"profile"), desktop=path.join(home,"desktop");
  const local=path.join(root,"Data"), remote=path.join(root,"Reports");
  const project=createProject("Bench",[local,remote]), journal=projectHome(home,project);
  const memory=privateActions({home,sessionHome:journal,projectMemoryHome:journal,config:{}});
  const decision="Use metric units for all test reports.";
  let app;
  try {
    await Promise.all([desktop,local,remote].map(dir=>fs.mkdir(dir,{recursive:true})));
    async function seed(workspace,prompt) {
      const sessionId=await withSession(journal,workspace,null,async(session,_dir,save)=>{
        session.title=prompt;
        session.messages=[{role:"user",content:prompt},{role:"assistant",content:"Ready."}];
        await save();
        return session.sessionId;
      });
      await followupPreference(journal,{workspace,sessionId,enabled:false});
      return sessionId;
    }
    const active=await seed(local,"Check the samples"), source=await seed(remote,decision);
    for (const [sessionId,text] of [[source,decision],[randomUUID(),"Source was removed."]]) {
      await memory.collectTurnMemory({workspace:remote,sessionId,index:0,onSave:()=>{},
        items:[{text,kind:"decision",key:randomUUID()}]});
    }
    for (const line of ["First batch","Second batch"])
      await memory.addMemory({workspace:local,scope:"project",text:"Inspection\n\n"+line});
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({
      workspace:local,projects:[project],projectId:project.id,selectedSessions:{[workspaceIdentity(project,local)]:active}
    }));
    const profile=path.join(home,"provider.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1",stream:false},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"default",pool:["fixture"],rules:[]}],defaultProfile:"default"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow();
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,active);
    await clickTool(page,"#memory");
    const rows=page.locator("#memoryRows");
    await rows.getByText("First batch").waitFor();
    await rows.getByText("Second batch").waitFor();
    await page.locator("#memoryOriginFilter").selectOption("learned");
    assert.equal(await rows.locator("button").count(),2);
    await rows.getByText("Source was removed.").click();
    await page.locator("#memoryOrigin").click();
    await page.locator("#memoryStatus").filter({hasText:"no longer available"}).waitFor();
    await rows.getByText(decision).click();
    const draft="Keep this note edit.";
    await page.locator("#memoryText").fill(draft);
    const target=await openTab(app,()=>page.locator("#memoryOrigin").click());
    await target.waitForFunction(id=>document.querySelector("#sessions")?.value===id,source);
    await target.locator("#chat").getByText(decision,{exact:true}).waitFor();
    await focusTab(app,page);
    assert.equal(await page.locator("#memoryText").inputValue(),draft);
    assert.equal(await page.locator("#sessions").inputValue(),active);
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
