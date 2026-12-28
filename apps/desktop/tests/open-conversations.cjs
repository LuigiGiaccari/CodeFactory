const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const {openTab,focusTab,closeTab}=require("./conversation-tab.cjs");
const launchCandidate=require("./launch-candidate.cjs");
const fixture=require("../../../tests/conversation-fixture.cjs");

module.exports=async function verifyOpenConversations(executablePath) {
  const {withSession}=await import("../../../packages/engine/sessions.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-open-conversations-"));
  const workspace=path.join(root,"Workshop"),home=path.join(root,"home"),desktop=path.join(home,"desktop");
  const draft="Private unsent first draft",closed="Closed planning chat";
  const snapshots=[];
  const server=http.createServer(async(req,res)=>{
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw),last=body.messages.at(-1);
    if (last.role==="tool") {
      const {instructions,...snapshot}=JSON.parse(last.content);
      snapshots.push(snapshot);
    }
    const completion=fixture.reply(body) || {choices:[{message:{role:"assistant",content:"Done."},finish_reason:"stop"}]};
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify(completion));
  });
  let app;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const ids=[];
    for (const title of ["Build notes","Build notes",closed]) {
      ids.push(await withSession(home,workspace,undefined,async(session,_dir,save)=>{
        session.title=title;
        session.messages=[{role:"user",content:"Check the build"},{role:"assistant",content:"Ready."}];
        await save();
        return session.sessionId;
      }));
    }
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace,selectedSessions:{[workspace]:ids[0]}}));
    const profile=path.join(root,"provider.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
      models:[{id:"sample",priceTier:"free"}],profiles:[{id:"default",pool:["sample"],rules:[]}],defaultProfile:"default"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env});
    const page=await app.firstWindow();
    const selected=(tab,id)=>tab.waitForFunction(id=>document.querySelector("#sessions").value===id,id);
    const addTab=tab=>openTab(app,()=>tab.locator("#newConversationTab").click());
    await selected(page,ids[0]);
    await page.locator("#mode").selectOption("ask");
    const peer=await addTab(page);
    await peer.locator('#sideSessionList button[data-session-id="'+ids[1]+'"]').click();
    await selected(peer,ids[1]);
    const untitled=await addTab(peer);
    await untitled.locator("#prompt").fill(draft);
    await untitled.getByRole("tab",{name:draft+" · Unsent draft",exact:true}).waitFor();
    async function ask(titles) {
      await focusTab(app,page);
      await page.locator("#prompt").fill(fixture.prompts.openChats);
      await page.locator("#send").click();
      const reply="CodeFactory Desktop, all windows — "+titles.length+" open chats: "+titles.join(", ")+".";
      await page.locator('#chat article[data-role="assistant"]').getByText(reply,{exact:true}).waitFor();
      await page.waitForFunction(()=>!document.querySelector("#send").disabled);
      assert.deepEqual(snapshots.at(-1),{scope:"CodeFactory Desktop, all windows",count:titles.length,titles});
    }
    await ask(["Build notes","Build notes","New conversation"]);
    await focusTab(app,peer);
    // Multiple full-width titles use the tab as the heading. Rename stays
    // available from the conversation actions menu at either header height.
    await peer.locator("#conversationActionsToggle").click();
    await peer.locator("#renameChat").click();
    await peer.locator("#renameChatTitle").fill("Installer review");
    await peer.locator("#saveChatTitle").click();
    await peer.locator('#openConversationTabs [role=tab][aria-selected="true"] .tab-title')
      .getByText("Installer review",{exact:true}).waitFor();
    await ask(["Build notes","Installer review","New conversation"]);
    await focusTab(app,peer);
    await Promise.all([peer.waitForEvent("close"),closeTab(peer)]);
    await ask(["Build notes","New conversation"]);
    assert.equal(snapshots.length,3);
    assert.equal(await untitled.locator("#prompt").inputValue(),draft);
    console.log("PASS Open chat counts and titles match the live tabs across a rename and a close, including duplicate and untitled tabs.");
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
