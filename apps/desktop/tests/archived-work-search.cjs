const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyArchivedWorkSearch(executablePath) {
  const {withSession,organizeSession,listSessions}=await import("../../../packages/engine/sessions.js");
  const {saveTurnWork}=await import("../../../packages/engine/history.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-archived-work-search-"));
  const workspace=path.join(root,"Harbor"),home=path.join(root,"profile"),desktop=path.join(home,"desktop");
  // Use the same physical folder in a project to check the scope of reads and restore.
  const project={id:randomUUID(),name:"Delivery",folders:[workspace]};
  const projectHome=path.join(desktop,"projects",project.id);
  const archiveTitle="Old harbor checklist",messageMatch="barometer";
  let app;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    const active=await withSession(home,workspace,undefined,async(session,dir,save)=>{
      session.title="Harbor smoke tests";
      session.messages=[{role:"user",content:"Check the build."},{role:"assistant",content:"The check failed."}];
      session.restartTurns=[{start:0,endIndex:1}];
      await saveTurnWork(home,dir,session,{files:[{path:"docs/shiplist.md"}],
        commands:[{command:"check-release",args:["--target","harbor-nightly"],exitCode:1,
          stdout:"Checking manifests",stderr:"Build incomplete"}]});
      await save();
      return session.sessionId;
    });
    const archived=await withSession(projectHome,workspace,undefined,async(session,_dir,save)=>{
      session.title=archiveTitle;
      session.messages=Array.from({length:112},(_,i)=>({role:i%2 ? "assistant" : "user",
        content:i===55 ? "Measure the barometer before boarding. Check the BAROMETER again." : "Archived entry "+i}));
      await save();
      return session.sessionId;
    });
    await organizeSession(projectHome,workspace,{sessionId:archived,action:"archive"});
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace,projects:[project],selectedSessions:{[workspace]:active}}));
    const profile=path.join(home,"provider.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:48999/v1"},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow();
    const chat=page.locator("#chat"), work=chat.locator(".turn-work");
    await work.locator("summary").waitFor({timeout:15000}).catch(async error=>{
      throw Error("Could not resume smoke tests: "+(await page.locator("body").innerText()).slice(0,3200),{cause:error});
    });
    await chat.press("Control+f");
    for (const term of ["Build incomplete","Checking manifests","harbor-nightly","docs/shiplist.md","Exit 1","check-release"]) {
      assert.equal(await work.evaluate(details=>details.open),false);
      await page.locator("#transcriptQuery").fill(term);
      await page.waitForFunction(term=>{
        const range=Array.from(CSS.highlights.get("transcript-current") || [])[0];
        return range?.toString()===term && range.getBoundingClientRect().height>0;
      },term);
      assert.equal(await page.locator("#transcriptMatchCount").textContent(),"1 of 1");
      assert.equal(await work.evaluate(details=>details.open),true);
      await work.locator("summary").click();
    }
    await page.locator("#transcriptQuery").press("Escape");
    await page.locator("#prompt").fill("Keep my unsent draft");
    await page.keyboard.press("Control+Shift+f");
    const query=page.locator("#sideSessionFilter"),scope=page.locator("#sideChatScope"),results=page.locator("#sideSessionList");
    await scope.selectOption("all");
    await query.fill(archiveTitle);
    await page.locator("#sideSessionEmpty").getByText("No matching conversations.",{exact:true}).waitFor();
    await scope.selectOption("archived");
    await results.getByRole("button",{name:archiveTitle,exact:true}).click();
    const reader=page.locator("#archiveReader");
    await reader.getByText("Archived entry 111",{exact:true}).waitFor();
    assert.match(await reader.locator("#archiveReaderLocation").textContent(),/Delivery/);
    await reader.press("Escape");
    // The main window refreshes live session metadata whenever it regains focus.
    // Keep an archived hit from page two available through that refresh.
    await query.fill("Archived entry");
    await page.locator("#sideSearchMore").waitFor();
    await results.locator(".side-more-matches summary").click();
    await results.locator(".side-match").nth(59).click();
    const position=reader.locator("#archiveMatchPosition");
    await position.getByText("Match 60 of 60 loaded",{exact:true}).waitFor();
    await reader.getByRole("button",{name:"Next archived match"}).click();
    await position.getByText("Match 61 of 111",{exact:true}).waitFor();
    await reader.press("Shift+F3");
    await position.getByText("Match 60 of 111",{exact:true}).waitFor();
    await reader.press("Escape");
    const oldest=results.locator(".side-match").filter({hasText:/Archived entry 0$/});
    await oldest.click();
    await reader.getByText("Archived entry 0",{exact:true}).waitFor();
    await withSession(home,workspace,active,async(session,_dir,save)=>{
      session.title="Updated harbor smoke tests";
      await save();
    });
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].emit("focus"));
    await page.waitForFunction(()=>document.querySelector("#conversationTitle").textContent==="Updated harbor smoke tests");
    await reader.press("Escape");
    assert.equal(await results.locator(".side-match").count(),111,"A live history refresh discarded archived pages");
    assert.equal(await oldest.evaluate(button=>document.activeElement===button),true,"Return keyboard focus to the opened archive hit");
    await query.fill(messageMatch);
    await results.locator(".side-match").click();
    await reader.locator("mark[aria-current]").getByText(messageMatch,{exact:true}).waitFor();
    assert.equal(await reader.locator("mark").count(),2);
    await reader.press("F3");
    await position.getByText("Match 2 of 2",{exact:true}).waitFor();
    assert.equal(await reader.locator("mark[aria-current]").textContent(),"BAROMETER");
    await reader.getByRole("button",{name:"Earlier messages"}).click();
    await reader.getByText("Archived entry 0",{exact:true}).waitFor();
    await reader.getByRole("button",{name:"Newer messages"}).click();
    await reader.locator("mark[aria-current]").waitFor();
    await reader.getByRole("button",{name:"Latest messages"}).click();
    await reader.getByText("Archived entry 111",{exact:true}).waitFor();
    await reader.press("Escape");
    assert.deepEqual(await listSessions(projectHome,workspace),[]);
    await results.getByRole("button",{name:"Restore "+archiveTitle}).waitFor();
    await results.locator(".side-match").click();
    await reader.getByRole("button",{name:"Restore conversation"}).click();
    await reader.waitFor({state:"hidden"});
    await page.locator("#sideSessionEmpty").getByText("No matching conversations.",{exact:true}).waitFor();
    assert.deepEqual((await listSessions(projectHome,workspace)).map(s=>s.sessionId),[archived]);
    await scope.selectOption("all");
    await results.locator(".side-match").waitFor();
    assert.equal(await page.locator("#sessions").inputValue(),active);
    assert.equal(await page.locator("#prompt").inputValue(),"Keep my unsent draft");
    console.log("Desktop Find expanded and highlighted recorded paths, commands, arguments and exit codes. Archived title and message hits opened read-only across project homes, paged around the match, and restored without disturbing the current draft.");
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
