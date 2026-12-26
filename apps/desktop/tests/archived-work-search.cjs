const {clickTool} = require("../../editor/tests/conversation-tools.cjs");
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
      session.outcome="complete";
      session.messages=[{role:"user",content:"Check the build."},{role:"assistant",content:"The check failed."}];
      session.restartTurns=[{start:0,endIndex:1}];
      await saveTurnWork(home,dir,session,{files:[{path:"docs/shiplist.md"}],
        commands:[
          {command:"prepare",args:[],exitCode:0},
          {command:"watch",args:[],cancelled:true,exitCode:9,terminationSignal:"SIGTERM"},
          {command:"inspect",args:[]},
          {command:"check-release",args:["--target","harbor-nightly"],exitCode:1,
            stdout:"Checking manifests\n"+"Scanning\n".repeat(80),stderr:"Build incomplete"},
          {command:"publish-preview",args:[],timedOut:true,stderr:"Waiting for a connection",
            stdout:"Retrying\n".repeat(50)+"Error: unreachable host\n"+"Closing\n".repeat(50)}
        ]});
      await save();
      return session.sessionId;
    });
    const archived=await withSession(projectHome,workspace,undefined,async(session,_dir,save)=>{
      session.title=archiveTitle;
      session.outcome="complete";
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
    const jump=work.getByRole("button",{name:"2 failed commands",exact:true});
    assert.equal(await work.evaluate(details=>details.open),false);
    await jump.click();
    assert.equal(await work.locator(".work-command[data-failed]:focus code").textContent(),"check-release --target harbor-nightly");
    assert.deepEqual(await work.locator(".work-command[data-failed] code").allTextContents(),["check-release --target harbor-nightly","publish-preview"]);
    assert.equal(await work.locator(".work-output").first().innerText(),"Build incomplete");
    const command=work.locator(".work-body > .work-command:first-child .work-invocation");
    assert.equal(await command.getAttribute("aria-expanded"),"false");
    assert.ok(await command.evaluate(button=>button.previousElementSibling.matches("pre.work-output")));
    await command.press("Enter");
    assert.equal(await command.getAttribute("aria-expanded"),"true");
    await command.press("Space");
    const logs=work.locator(".work-command[data-failed]").last().locator(".work-output");
    assert.ok(await logs.first().evaluate(output=>output.scrollTop>0 && output.innerText.includes("Error: unreachable host")));
    assert.equal(await logs.last().innerText(),"Waiting for a connection");
    assert.ok(await work.getByText("Build incomplete",{exact:true}).evaluate(output=>{
      const bounds=output.getBoundingClientRect(),chat=output.closest("#chat").getBoundingClientRect();
      return bounds.height>0 && bounds.top>=chat.top && bounds.bottom<=chat.bottom;
    }));
    await work.locator("summary").click({position:{x:12,y:12}});
    await chat.press("Control+f");
    await page.locator("#transcriptShowMatches").click();
    await page.locator("#transcriptRole").selectOption("work");
    for (const term of ["Build incomplete","Checking manifests","harbor-nightly","docs/shiplist.md","Exit 1","check-release"]) {
      assert.equal(await work.evaluate(details=>details.open),false);
      await page.locator("#transcriptQuery").fill(term);
      await page.waitForFunction(term=>{
        const range=Array.from(CSS.highlights.get("transcript-current") || [])[0];
        return range?.toString()===term && range.getBoundingClientRect().height>0;
      },term);
      assert.equal(await page.locator("#transcriptMatchCount").textContent(),"1 of 1");
      assert.equal(await page.locator("#transcriptResults mark").textContent(),term);
      assert.equal(await work.evaluate(details=>details.open),true);
      if (term==="harbor-nightly") assert.equal(await command.getAttribute("aria-expanded"),"true");
      await work.locator("summary").click();
    }
    await page.locator("#transcriptQuery").press("Escape");
    await page.locator("#prompt").fill("Keep my unsent draft");
    const reply=chat.locator(".reply-markdown").filter({hasText:"The check failed."});
    await reply.scrollIntoViewIfNeeded();
    const point=await reply.evaluate(el=>{
      const node=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode();
      const range=new Range();
      range.setStart(node,4);
      range.setEnd(node,16);
      const selection=getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const rect=range.getBoundingClientRect();
      return {x:rect.left+3,y:rect.top+rect.height/2};
    });
    await page.mouse.click(point.x,point.y,{button:"right"});
    await page.locator("#quoteInDraft").press("Enter");
    const quote=page.locator("#pastedText details");
    await quote.locator("summary").click();
    assert.equal(await quote.locator("pre").textContent(),"> check failed");
    assert.equal(await quote.locator(".paste-count").textContent(),"1 line · 2 words");
    await quote.getByRole("button",{name:"Go to reply"}).click();
    assert.ok(await chat.evaluate(el=>el===document.activeElement));
    await quote.getByRole("button",{name:"Remove quote 1"}).click();
    assert.equal(await page.locator("#prompt").inputValue(),"Keep my unsent draft");
    await page.locator("#undoPasteRemoval").click();
    await quote.locator("summary").click();
    await quote.getByRole("button",{name:"Go to reply"}).waitFor();
    await quote.getByRole("button",{name:"Remove quote 1"}).click();
    const reader=page.locator("#archiveReader");
    if (await page.locator("#sideFilterToggle").isHidden()) await page.locator("#sideToggle").click();
    await page.locator("#sideArchive > summary").click();
    const preview=page.locator("#sideArchiveRows .side-archive-preview").filter({hasText:archiveTitle});
    await preview.focus();
    const positionBefore=await chat.evaluate(el=>el.scrollTop);
    await preview.press("Enter");
    await reader.getByText("Archived entry 111",{exact:true}).waitFor();
    assert.ok(await reader.locator("#archiveMatches").isHidden());
    assert.equal(await reader.locator("mark").count(),0);
    const local=reader.locator("#archiveQuery"), position=reader.locator("#archiveMatchPosition");
    const messages=reader.locator("#archiveReaderMessages"), selected=reader.locator("mark[aria-current]");
    const pathLabel=reader.locator("#archiveReaderLocation");
    assert.ok(!(await pathLabel.textContent()).includes(workspace));
    await pathLabel.click();
    assert.equal(await reader.locator("#archivePath code").innerText(),workspace);
    await pathLabel.press("Enter");
    await messages.focus();
    const top=await messages.evaluate(el=>{el.scrollTop=328;return el.scrollTop;});
    assert.ok(top>0);
    await messages.press("Control+f");
    assert.ok(await local.evaluate(el=>document.activeElement===el));
    await local.fill("Archived entry");
    await position.getByText("Match 1 of 111",{exact:true}).waitFor();
    assert.equal(await selected.locator("..").innerText(),"Archived entry 0");
    await local.press("Shift+Enter");
    await position.getByText("Match 111 of 111",{exact:true}).waitFor();
    assert.equal(await selected.locator("..").innerText(),"Archived entry 111");
    await local.press("Enter");
    await position.getByText("Match 1 of 111",{exact:true}).waitFor();
    await local.fill("Not in this archive");
    await position.getByText("No matches",{exact:true}).waitFor();
    await reader.getByRole("button",{name:"Clear archive search"}).click();
    assert.equal(await local.inputValue(),"");
    assert.ok(await local.evaluate(el=>document.activeElement===el));
    assert.ok(await reader.locator("#archiveFindToggle").isHidden());
    await local.fill(messageMatch);
    await position.getByText("Match 1 of 2",{exact:true}).waitFor();
    await local.press("Enter");
    assert.equal(await selected.textContent(),"BAROMETER");
    await local.press("Escape");
    assert.ok(await local.isHidden());
    assert.ok(await messages.evaluate(el=>document.activeElement===el));
    assert.equal(await messages.evaluate(el=>el.scrollTop),top);
    await reader.getByText("Archived entry 111",{exact:true}).waitFor();
    assert.equal(await reader.locator("mark").count(),0);
    await reader.getByRole("button",{name:"Earlier messages"}).click();
    await reader.getByText("Archived entry 12",{exact:true}).waitFor();
    // Send shortcuts to the actual focused element after each page change.
    await page.keyboard.press("Control+f");
    assert.ok(await local.evaluate(el=>document.activeElement===el));
    await local.fill("Archived entry");
    await position.getByText("Match 1 of 111",{exact:true}).waitFor();
    await reader.getByRole("button",{name:"Previous archived match"}).click();
    await position.getByText("Match 111 of 111",{exact:true}).waitFor();
    await page.keyboard.press("F3");
    await position.getByText("Match 1 of 111",{exact:true}).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await local.isHidden());
    assert.ok(await messages.evaluate(el=>document.activeElement===el));
    await reader.getByText("Archived entry 12",{exact:true}).waitFor();
    await reader.getByRole("button",{name:"Earlier messages"}).click();
    await reader.getByText("Archived entry 0",{exact:true}).waitFor();
    await reader.press("Escape");
    assert.ok(await preview.evaluate(button=>document.activeElement===button));
    assert.equal(await chat.evaluate(el=>el.scrollTop),positionBefore);
    assert.equal(await page.locator("#sessions").inputValue(),active);
    assert.equal(await page.locator("#prompt").inputValue(),"Keep my unsent draft");
    assert.deepEqual(await listSessions(projectHome,workspace),[]);
    await page.locator("#sideArchiveRows").getByRole("button",{name:"Restore "+archiveTitle}).waitFor();
    await page.keyboard.press("Control+Shift+f");
    const query=page.locator("#sideSessionFilter"),scope=page.locator("#sideChatScope"),results=page.locator("#sideSessionList");
    const source=page.getByRole("combobox",{name:"Match in",exact:true});
    const summary=page.locator("#sideSessionEmpty");
    await scope.selectOption("all");
    await source.selectOption("title");
    await query.fill(archiveTitle);
    await page.locator("#sideSessionEmpty").getByText("No matching conversations.",{exact:true}).waitFor();
    await scope.selectOption("archived");
    await results.getByRole("button",{name:archiveTitle,exact:true}).click();
    await reader.getByText("Archived entry 111",{exact:true}).waitFor();
    assert.match(await reader.locator("#archiveReaderLocation").textContent(),/Delivery/);
    await reader.press("Escape");
    await source.selectOption("user");
    await query.fill("Archived entry");
    await summary.getByText("56 matches in 1 chat",{exact:true}).waitFor();
    assert.ok(await page.locator("#sideSearchMore").isHidden());
    await results.locator(".side-match").click();
    await position.getByText("Match 1 of 56",{exact:true}).waitFor();
    assert.equal(await selected.locator("..").textContent(),"Archived entry 110");
    assert.ok(await reader.locator("article:has(mark) strong").evaluateAll(nodes=>nodes.length>0 && nodes.every(n=>n.textContent==="You")));
    await reader.press("Escape");
    assert.equal(await source.inputValue(),"user");
    await source.selectOption("assistant");
    await summary.getByText("55 matches in 1 chat",{exact:true}).waitFor();
    assert.equal(await results.locator(".side-match-role").textContent(),"CodeFactory");
    await source.selectOption("all");
    // The main window refreshes live session metadata whenever it regains focus.
    // Keep an archived hit from page two available through that refresh.
    await page.locator("#sideSearchMore").waitFor();
    await results.locator("button.side-match-total").click();
    await results.locator(".side-match").nth(59).click();
    await position.getByText("Match 60 of 60 loaded",{exact:true}).waitFor();
    const originalHit=await selected.locator("..").textContent();
    await reader.locator("#archiveFindToggle").click();
    await local.fill(messageMatch);
    await position.getByText("Match 1 of 2",{exact:true}).waitFor();
    await reader.locator("#archiveFindClose").click();
    await position.getByText("Match 60 of 60 loaded",{exact:true}).waitFor();
    assert.equal(await selected.locator("..").textContent(),originalHit);
    assert.equal(await query.inputValue(),"Archived entry");
    console.log("Archived Find searched all 112 messages in three pages, wrapped both ways and restored the reading position and sidebar search.");
    await reader.getByRole("button",{name:"Next archived match"}).click();
    await position.getByText("Match 61 of 111",{exact:true}).waitFor();
    await page.keyboard.press("Shift+F3");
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
    await query.press("Escape");
    await clickTool(page,"#reviewActivity");
    const activity=page.locator("#sideAttentionFilter"), advance=page.locator("#sideReviewNext");
    const current=page.locator("#sideAttentionRows .attention-open[aria-current]");
    await activity.selectOption("complete");
    await advance.waitFor();
    assert.match(await advance.getAttribute("title"),/Updated harbor smoke tests.*Old harbor checklist/);
    await activity.selectOption("failed");
    assert.ok(await advance.isHidden());
    await activity.selectOption("complete");
    const mark=page.getByRole("button",{name:"Mark reviewed: Updated harbor smoke tests",exact:true});
    await current.press("Space");
    await page.locator("#reviewPreviewMark:enabled").waitFor();
    assert.equal(await page.locator("#reviewPreviewReply").textContent(),"The check failed.");
    assert.match(await page.locator("#reviewPreviewFiles").textContent(),/1 file changed/);
    assert.equal(await page.locator("#reviewPreviewFailure code").textContent(),"check-release --target harbor-nightly");
    await page.keyboard.press("Escape");
    await current.and(page.locator(":focus")).waitFor();
    assert.equal(await page.locator("#prompt").inputValue(),"Keep my unsent draft");
    await current.click({button:"right"});
    await page.locator("#sidePreviewResultAction").click();
    await page.locator("#reviewPreviewMark").click();
    await page.locator("#sideAttentionRows .attention-open:focus").filter({hasText:archiveTitle}).waitFor();
    assert.equal(await page.locator("#sessions").inputValue(),active);
    await page.locator("#undoReview").click();
    await advance.waitFor();
    await mark.press("Enter");
    await page.locator("#sideAttentionRows .attention-open:focus").filter({hasText:archiveTitle}).waitFor();
    await page.locator("#undoReview").click();
    await advance.waitFor();
    await advance.press("Enter");
    await current.filter({hasText:archiveTitle}).waitFor({timeout:8000}).catch(async error=>{
      throw Error("Review state: "+await page.evaluate(()=>JSON.stringify([document.querySelector("#sideConversationPane").innerText,
        document.querySelector("#conversationTitle").textContent,document.querySelector("#status").textContent])),{cause:error});
    });
    assert.equal(await activity.inputValue(),"complete");
    assert.equal(await page.locator("#sessions").inputValue(),archived);
    assert.ok(await advance.isHidden());
    await page.locator("#undoReview").click();
    await mark.waitFor();
    assert.equal(await page.locator("#sideAttentionRows .attention-review").count(),2);
    await page.locator("#sideAttentionRows .attention-open").filter({hasText:"Updated harbor smoke tests"}).press("Space");
    await page.locator("#reviewPreviewMark:enabled").waitFor();
    assert.equal(await page.locator("#sessions").inputValue(),archived);
    await page.locator("#reviewPreviewOpen").click();
    await page.waitForFunction(id=>document.getElementById("sessions").value===id,active);
    assert.equal(await page.locator("#prompt").inputValue(),"Keep my unsent draft");
    console.log("Search filtered titles, prompts and replies. Review advanced across projects, kept its filter and supported Undo without marking the destination.");
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
