const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");
const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");

module.exports = async function verifySearchNavigation(executablePath) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-search-navigation-")));
  const workspace=path.join(root,"Harbor"), home=path.join(root,"data"), desktop=path.join(home,"desktop");
  const project={id:randomUUID(),name:"Delivery",folders:[workspace]};
  let app, native;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    async function seed(scope,title,messages) {
      return withSession(scope,workspace,null,async(session,_dir,save)=>{
        session.title=title;
        session.messages=messages.map((content,i)=>({role:i%2 ? "assistant" : "user",content}));
        await save();
        return session.sessionId;
      });
    }
    const active=await seed(home,"Local notes",["Tide first","Tide second","Tide third",
      ...Array.from({length:62},(_,i)=>"Berth reading "+(i+1)),
      "Set the **harbor** threshold before sailing.\n\nCheck the Harbor Threshold at noon.\n\nConfirm the harbor threshold at sunset. Read the [signal book](https://example.test/hidden-destination).\n\n"+
        "| Gauge | Setting |\n| --- | --- |\n| Dock | **Lower** limit |\n\n"+
        "```txt\nKeep **literal** symbols.\n```",
      "Literal **harbor** threshold in a user prompt."]);
    const projectChat = await seed(path.join(desktop,"projects",project.id),"Project notes",["Tide fourth"]);
    const spare = await seed(home,"Chart notes",["Read the chart."]);
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace,projects:[project],selectedSessions:{[workspace]:active}}));
    const profile=path.join(home,"provider.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1"},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow();
    page.setDefaultTimeout(12000);
    native=await app.browserWindow(page);
    // Windows can defer the responsive layout until the chat window is shown.
    await native.evaluate(win=>{
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.setContentSize(720,650);
    });
    await page.waitForFunction(id=>document.querySelector("#sessions").value===id,active,{polling:100});
    await page.waitForFunction(()=>matchMedia("(max-width:760px)").matches &&
      document.querySelector("#sideToggle").getAttribute("aria-expanded")==="false",null,{polling:100});
    await page.keyboard.press("Control+Shift+f");
    const query=page.locator("#sideSessionFilter");
    await query.fill("Tide");
    await page.getByText("4 matches in 2 chats",{exact:true}).waitFor();
    const list=page.locator("#sideSessionList");
    await list.locator("button.side-match-total").click();
    await list.locator(".side-match").nth(3).waitFor();
    const order=await list.locator(".side-match .side-snippet").allTextContents();
    const start=order.indexOf("Tide first");
    const next=order[start+1] ? 1 : -1;
    const controls=page.locator("#chatSearchNavigation");
    const move=step=>controls.getByRole("button",{name:step>0 ? "Next search match" : "Previous search match"});
    async function expectHit(text) {
      await page.locator("#chat article.search-hit:focus .turn-body").filter({hasText:text}).waitFor();
      await controls.getByText("Match "+(order.indexOf(text)+1)+" of 4",{exact:true}).waitFor();
      assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"false");
    }
    await list.locator(".side-match").filter({hasText:"Tide first"}).press("Enter");
    await expectHit(order[start]);
    const followup=page.locator("#useFollowup");
    assert.equal(await followup.getAttribute("aria-describedby"),"suggestionOrigin suggestionText");
    assert.match(await followup.locator("#suggestionOrigin").textContent(),/^Latest reply · Turn \d+$/);
    await controls.getByRole("button",{name:"Quote result"}).click();
    const quote=page.locator(".reply-quote");
    await quote.locator("summary").click();
    assert.match(await quote.innerText(),/Tide first/);
    await quote.getByRole("button",{name:/Remove quote/}).click();
    assert.equal(await page.locator("#prompt").inputValue(),"");
    await move(next).press("Enter");
    await expectHit(order[start+next]);
    await move(-next).press("Enter");
    await expectHit(order[start]);
    await controls.getByRole("button",{name:"Back to search"}).click();
    await list.locator(".side-match:focus .side-snippet").filter({hasText:"Tide first"}).waitFor();
    assert.equal(await query.inputValue(),"Tide");
    assert.equal(await list.locator("button.side-match-total").getAttribute("aria-expanded"),"true");
    await list.locator(".side-match").filter({hasText:"Tide fourth"}).click();
    await expectHit("Tide fourth");
    assert.ok(await move(order.indexOf("Tide fourth")===0 ? -1 : 1).isDisabled());
    await page.locator("#sideToggle").click();
    assert.ok(await page.locator("#sideHierarchy").isVisible(),"Opening a hit in another workspace must keep its ordinary Chats hierarchy available");
    await page.locator("#sideClose").click();
    await controls.getByRole("button",{name:"Back to search"}).click();
    await list.locator(".side-match:focus").filter({hasText:"Tide fourth"}).waitFor();
    await query.fill("Project notes");
    await list.getByRole("button",{name:"Project notes",exact:true}).click();
    assert.ok(await controls.isHidden());
    await page.keyboard.press("Control+Shift+f");
    await query.fill("Berth reading");
    const more=list.locator("button.side-match-total");
    await more.waitFor();
    assert.equal(await more.getAttribute("aria-expanded"),"false");
    await list.locator(".side-match").first().press("Enter");
    await controls.getByText("Match 1 of 60 loaded",{exact:true}).waitFor();
    await move(1).press("Enter");
    await controls.getByText("Match 2 of 60 loaded",{exact:true}).waitFor();
    await controls.getByRole("button",{name:"Back to search"}).click();
    await list.locator(".side-match:focus").waitFor();
    assert.equal(await more.getAttribute("aria-expanded"),"true");
    assert.ok(await list.locator(".side-match").nth(1).evaluate(node=>node===document.activeElement));
    await list.locator(".side-match").nth(59).press("Enter");
    await controls.getByText("Match 60 of 60 loaded",{exact:true}).waitFor();
    await move(1).click();
    await controls.getByText("Match 61 of 62",{exact:true}).waitFor();
    await controls.getByRole("button",{name:"Back to search"}).click();
    await page.waitForFunction(()=>document.querySelectorAll("#sideSessionList .side-match")[60]===document.activeElement);
    await query.press("Escape");
    console.log("Narrow chat search stepped between matching messages, restored the exact result and expanded group across project contexts, and excluded title-only navigation.");

    await page.keyboard.press("Control+Shift+f");
    await query.fill("harbor threshold");
    await page.getByText("3 matches in 1 chat",{exact:true}).waitFor();
    await list.locator(".side-match mark").first().waitFor();
    assert.equal(await list.locator(".side-match").count(),1,"User prompt punctuation stays literal");
    await list.locator(".side-match").click();
    await page.waitForFunction(()=>CSS.highlights.get("conversation-match")?.values().next().value?.toString()==="harbor threshold");
    const phrase=await page.evaluate(()=>{
      const [range]=CSS.highlights.get("conversation-match");
      return [range.startContainer.parentElement.tagName,range.endContainer.parentElement.tagName];
    });
    assert.deepEqual(phrase,["STRONG","P"]);
    assert.equal(await page.evaluate(()=>CSS.highlights.get("conversation-results").size),3);
    await controls.getByText("Match 1 of 3",{exact:true}).waitFor();
    await move(1).click();
    await controls.getByText("Match 2 of 3",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"Harbor Threshold");
    await move(1).click();
    await controls.getByText("Match 3 of 3",{exact:true}).waitFor();
    assert.ok(await move(1).isDisabled());
    await move(-1).press("Enter");
    await controls.getByText("Match 2 of 3",{exact:true}).waitFor();
    await controls.getByRole("button",{name:"Back to search"}).click();
    await query.fill("hidden-destination");
    await page.getByText("No matching conversations.",{exact:true}).waitFor();
    for (const phrase of ["signal book","Lower limit","**literal** symbols"]) {
      await query.fill(phrase);
      await list.locator(".side-match").filter({hasText:phrase}).click();
      await page.waitForFunction(phrase=>CSS.highlights.get("conversation-match")?.values().next().value?.toString()===phrase,phrase);
      await controls.getByRole("button",{name:"Back to search"}).click();
    }
    await query.press("Escape");
    console.log("All chats matched rendered Markdown, highlighted across inline boundaries and table cells, and preserved literal prompts and fenced code.");

    await fs.writeFile(path.join(workspace,"a.txt"),"tide ".repeat(55)+"\n");
    await fs.writeFile(path.join(workspace,"b.txt"),"tide at noon\n");
    await native.evaluate(win=>win.setContentSize(1200,760));
    await page.waitForFunction(()=>!matchMedia("(max-width:760px)").matches &&
      document.querySelector("#sideToggle").getAttribute("aria-expanded")==="true",null,{polling:100});
    await page.locator("#sideConversations").click();
    const saved=list.locator('button[data-session-id="'+spare+'"]');
    const draft="Keep my notes while comparing the two readings.";
    await page.locator("#prompt").fill(draft);
    const peer=await openTab(app,()=>saved.click({button:"middle"}));
    await peer.waitForFunction(id=>document.getElementById("sessions").value===id,spare);
    await focusTab(app,page);
    await saved.click({button:"right"});
    const destinations=page.locator("#sideOpenAction");
    if (await destinations.isVisible()) await destinations.click();
    await page.getByRole("menuitem",{name:"Open in new tab",exact:true}).click();
    await peer.waitForFunction(()=>{
      const {active,current}=document.getElementById("openConversationTabs").dataset;
      return active===current;
    });
    assert.equal(await peer.locator("#openConversationTabs [role=tab]").count(),2);
    await closeTab(peer);
    await page.keyboard.press("Control+Shift+f");
    await query.fill("Tide fourth");
    const hit=list.locator(".side-match").filter({hasText:"Tide fourth"});
    const matchTab=await openTab(app,()=>hit.press("Control+Enter"));
    await matchTab.waitForFunction(id=>document.getElementById("sessions").value===id,projectChat);
    await matchTab.locator("#chat article.search-hit:focus .turn-body").filter({hasText:"Tide fourth"}).waitFor();
    await matchTab.waitForFunction(()=>CSS.highlights.get("conversation-match")?.values().next().value?.toString()==="Tide fourth");
    await closeTab(matchTab);
    await hit.waitFor();
    assert.equal(await query.inputValue(),"Tide fourth");
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    assert.equal(await page.locator("#sessions").inputValue(),active);
    await query.press("Escape");
    console.log("Saved chat tab gestures preserved the original draft and search, reused an open tab and focused the exact message in a different project.");
    await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
    await page.locator("#sideFindText").click();
    await page.locator("#fileTextInput").fill("tide");
    const results=page.locator("#fileTextResults");
    const first=results.locator("details").filter({has:page.locator('summary[title="a.txt"]')});
    const toggle=first.locator("summary");
    await toggle.getByText("50 hits · 1 line",{exact:true}).waitFor();
    assert.ok(await page.locator("#fileTextNavigation").isHidden());
    await page.locator(".file-text-page #fileTextNextFile").filter({hasText:"Skip to next file"}).waitFor();
    await toggle.press("Enter");
    assert.ok(await first.locator("button").isHidden());
    await page.getByRole("button",{name:"Load more matches"}).click();
    await toggle.getByText("55 hits · 1 line",{exact:true}).waitFor();
    await page.locator("#fileTextNavigation #fileTextNextFile").waitFor();
    assert.ok(await first.locator("button").isHidden());
    assert.ok(await toggle.evaluate(el=>el===document.activeElement));
    const second=results.locator("details").filter({has:page.locator('summary[title="b.txt"]')});
    assert.equal(await second.locator("summary small").textContent(),"1 hit");
    assert.ok(await second.locator("summary").isHidden());
    await second.locator("button .file-text-path").getByText("b.txt",{exact:true}).waitFor();
    await second.locator("button").press("Enter");
    await page.locator("#matchPosition").getByText("56 of 56",{exact:true}).waitFor();
    await page.locator("#backToMatches").click();
    assert.ok(await first.locator("button").isHidden());
    assert.ok(await second.locator("button").evaluate(el=>el===document.activeElement));
    await toggle.press("Space");
    await first.locator("button").waitFor();
    assert.equal(await first.locator("mark").count(),55);
    console.log("File result groups retained keyboard disclosure state and occurrence counts through pagination, source navigation and Back to results.");
  } finally {
    await native?.dispose();
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
