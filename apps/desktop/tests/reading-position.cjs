const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const launchCandidate=require("./launch-candidate.cjs");
const {openTab,focusTab,closeTab}=require("./conversation-tab.cjs");

module.exports=async function verifyReadingPosition(executablePath) {
  const {withSession}=await import("../../../packages/engine/sessions.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-reading-position-"));
  const home=path.join(root,"home"), workspace=path.join(root,"Harbor"), desktop=path.join(home,"desktop");
  let app;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    async function seed(title,lines) {
      return withSession(home,workspace,null,async(session,_dir,save)=>{
        session.title=title;
        session.messages=lines.map((content,i)=>({role:i%2 ? "assistant" : "user",content}));
        await save();
        return session.sessionId;
      });
    }
    const id=await seed("Harbor inspection",Array.from({length:160},(_,i)=>
      i%2 ? "Reading "+i+" — The instrument log is consistent with the earlier survey." :
      "Reading "+i+" — Check the instrument log for this station."));
    const other=await seed("Equipment checklist",["Review the spares list.","The spare gauge is ready."]);
    const spare=await seed("Station notes",["Check the calibration.","The calibration is current."]);
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace,selectedSessions:{[workspace]:id}}));
    const profile=path.join(home,"profile.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1",stream:false},
      models:[{id:"sample",priceTier:"free"}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env});
    let page=await app.firstWindow();
    const select=async (session,tab=page)=>{
      await tab.locator('#sideSessionList button[data-session-id="'+session+'"]').click();
      await tab.waitForFunction(id=>document.querySelector("#sessions").value===id,session);
    };
    const article=i=>page.locator('#chat article[data-message-index="'+i+'"]');
    const offset=e=>e.getBoundingClientRect().top-document.querySelector("#chat").getBoundingClientRect().top;
    const scrollToReading=async (i,tab=page)=>{
      const target=tab.locator('#chat article[data-message-index="'+i+'"]');
      await target.evaluate(e=>{
        const chat=document.querySelector("#chat");
        chat.scrollTop+=e.getBoundingClientRect().top-chat.getBoundingClientRect().top+12;
      });
      assert.ok(Math.abs((await target.evaluate(offset))+12)<2);
    };
    const visit=async i=>{
      await scrollToReading(i);
      await select(other);
      const current=page.locator('#sideSessionList button[data-session-id="'+other+'"]');
      // Selecting the row dismisses its help and leaves the pointer on it.
      // Enter it again even when switching chats leaves the list stationary.
      await page.locator("#prompt").hover();
      await current.hover();
      const tip=page.getByRole("tooltip").filter({hasText:"Updated"});
      await tip.waitFor();
      const box=await current.boundingBox();
      assert.ok((await tip.boundingBox()).x>=box.x+box.width,"The chat tooltip leaves the next row clickable");
      await select(id);
    };
    await article(159).waitFor();
    await visit(123);
    await page.waitForFunction(()=>Math.abs(document.querySelector('[data-message-index="123"]').getBoundingClientRect().top-
      document.querySelector("#chat").getBoundingClientRect().top+12)<2);
    // The same saved conversation can be read from two different tabs.
    // Returning in the first must keep that tab's own place.
    await select(other);
    const peer=await openTab(app,()=>page.locator("#newConversationTab").click());
    await select(id,peer);
    await scrollToReading(140,peer);
    await Promise.all([peer.waitForEvent("close"),closeTab(peer)]);
    await page.locator("#switchConversationTab").waitFor();
    const restored=await openTab(app,()=>page.keyboard.press("Control+Shift+t"));
    await restored.waitForFunction(id=>document.querySelector("#sessions").value===id,id);
    await restored.waitForFunction(()=>Math.abs(document.querySelector('[data-message-index="140"]').getBoundingClientRect().top-
      document.querySelector("#chat").getBoundingClientRect().top+12)<2);
    await select(spare,restored);
    await focusTab(app,page);
    await select(id);
    assert.ok(Math.abs((await article(123).evaluate(offset))+12)<2,"Reading positions belong to each tab");
    // Load beyond the most recent page and leave a complete missing page between
    // this older location and the latest messages.
    while(!await article(15).count()) {
      const first=await page.locator('#chat article[data-message-index]').first().getAttribute("data-message-index");
      await page.locator("#earlier").click();
      await page.waitForFunction(first=>document.querySelector('#chat article[data-message-index]').dataset.messageIndex!==first,first);
    }
    await visit(15);
    await article(15).waitFor();
    assert.ok(Math.abs((await article(15).evaluate(offset))+12)<2,"Restore an older message at its original offset");
    const back=page.getByRole("button",{name:"Back to reading position",exact:true});
    await page.locator("#jumpLatest").click();
    await back.waitFor();
    await focusTab(app,restored);
    assert.equal(await restored.locator("#backToReading").isVisible(),false);
    await focusTab(app,page);
    await select(other);
    assert.equal(await back.isVisible(),false);
    await select(id);
    await back.click();
    await article(15).waitFor();
    assert.ok(Math.abs((await article(15).evaluate(offset))+12)<2,"Jump back across a missing history page");
    await back.waitFor({state:"hidden"});
    // The same phrase occurs in 80 replies. Anchor the selected text to the
    // original reply, rather than finding the first occurrence after a restart.
    const passage="instrument log";
    const point=await article(15).locator(".reply-markdown p").evaluate((body,text)=>{
      body.scrollIntoView({block:"center"});
      const node=body.firstChild, start=node.data.indexOf(text);
      const range=new Range();
      range.setStart(node,start);
      range.setEnd(node,start+text.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const box=range.getClientRects()[0];
      return [box.x+2,box.y+box.height/2];
    },passage);
    await page.mouse.click(...point,{button:"right"});
    await page.locator("#bookmarkPassage").click();
    assert.equal(await page.locator("#bookmarkPreview").textContent(),passage);
    assert.equal(await page.locator("#bookmarksTitle").innerText(),"Save bookmark");
    await page.locator("#bookmarkLabel").fill("x".repeat(120));
    assert.ok(await page.locator("#saveBookmark").isEnabled());
    await page.locator("#bookmarkLabel").fill("x".repeat(160));
    assert.equal((await page.locator("#bookmarkLabel").inputValue()).length,160);
    assert.ok(await page.locator("#saveBookmark").isDisabled());
    await page.locator("#bookmarkLabel").fill("Cross-check the log");
    await page.locator("#saveBookmark").click();
    const jump=page.locator("#bookmarkList .bookmark-jump");
    await jump.getByText("Jump",{exact:true}).waitFor();
    assert.equal(await page.locator("#bookmarkNotice").textContent(),"Bookmark saved.");
    assert.ok(await page.locator("#bookmarksHeading svg").isVisible());
    assert.ok(await jump.evaluate(button=>{
      const start=id=>document.querySelector(id).getBoundingClientRect().left;
      const box=button.parentElement.querySelector("input").getBoundingClientRect();
      return Math.abs(start("#bookmarksHeading")-start("#bookmarkNotice"))<1 &&
        Math.abs(start("#bookmarkNotice")-box.left)<=2 && box.right<button.querySelector("strong").getBoundingClientRect().left;
    }));
    await page.locator("#bookmarkList input").check();
    await page.locator("#bookmarkSearch").fill("no matching saved passage");
    assert.match(await page.locator("#passagesSelected").innerText(),/1 hidden/);
    assert.equal(await page.locator("#reviewPassages").innerText(),"Preview selected (1)");
    await page.locator("#reviewPassages").click();
    assert.ok(await page.locator("#bookmarkSearch").isHidden());
    assert.ok(await page.locator("#passageOrder").isHidden());
    assert.ok(await page.locator("#passageQuestions").isVisible());
    assert.equal(await page.locator("#passageReview kbd").innerText(),"Ctrl+Z");
    assert.match(await page.locator("#passageSummary").innerText(),/1 selected/);
    const sample=page.locator("#passageReview pre");
    assert.ok(await sample.locator(".passage-block[aria-current=true]").evaluate(block=>{
      const style=getComputedStyle(block);
      return style.textDecorationLine==="none" && style.borderInlineStartStyle==="solid";
    }),"The current insertion has one leading marker without word underlines");
    const heading=await sample.locator("strong").textContent();
    assert.match(heading,/Cross-check the log/);
    await page.locator("#passageQuestions").uncheck();
    assert.equal(await sample.textContent(),heading+"\n"+passage);
    await page.locator("#passageQuestions").check();
    assert.equal(await sample.textContent(),heading+"\nQuestion · Reading 14 — Check the instrument log for this station.\n"+passage);
    const quoted=await sample.textContent();
    await page.locator("#passageRemove").click();
    assert.equal(await sample.textContent(),"");
    await page.locator("#undoPassageRemoval").click();
    assert.equal(await sample.textContent(),quoted);
    await page.locator("#backToPassages").click();
    assert.equal(await page.locator("#bookmarkSearch").inputValue(),"no matching saved passage");
    if (await page.locator("#bookmarkDisplay").isVisible()) await page.locator("#bookmarkDisplay").click();
    assert.ok(await page.locator("#bookmarkOrder").isVisible());
    assert.ok(await page.locator("#bookmarkChoices").isVisible());
    await page.locator("#bookmarkNotice").getByRole("button",{name:"Clear filter"}).click();
    await jump.waitFor();
    assert.equal(await page.locator("#bookmarkSearch").inputValue(),"");
    assert.ok(await page.locator("#bookmarkNotice").isHidden());
    await page.locator("#closeBookmarks").click();
    // Move again, then quit directly without navigating to a different chat.
    // The restart must read this updated position from the disposable profile.
    await scrollToReading(17);
    await app.close();
    app=await launchCandidate({executablePath,env});
    page=await app.firstWindow();
    await article(17).waitFor();
    await page.waitForFunction(()=>Math.abs(document.querySelector('[data-message-index="17"]').getBoundingClientRect().top-
      document.querySelector("#chat").getBoundingClientRect().top+12)<2);
    const loadGaps=async()=>{
      const gap=page.getByRole("button",{name:"Load messages between these turns"}).first();
      while(await gap.count()) {
        const cursor=await gap.getAttribute("data-before");
        await gap.click();
        await page.waitForFunction(cursor=>document.querySelector(".history-gap")?.dataset.before!==cursor,cursor);
      }
    };
    await loadGaps();
    // Refine a query after moving to another match. Returning should keep the
    // origin of the entire search, even if it is now between two loaded pages.
    await scrollToReading(77);
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+f");
    const query=page.locator("#transcriptQuery");
    for (const index of [122,17]) {
      await query.fill("Reading "+index+" —");
      await page.waitForFunction(index=>{
        const row=document.querySelector('[data-message-index="'+index+'"]').getBoundingClientRect();
        const view=document.querySelector("#chat").getBoundingClientRect();
        return row.top>view.top && row.top<view.bottom;
      },index);
    }
    await query.press("Escape");
    await select(other);
    await select(id);
    await article(17).waitFor();
    assert.equal(await article(77).count(),0);
    await page.locator("#backToReading").click();
    await article(77).waitFor();
    assert.ok(Math.abs((await article(77).evaluate(offset))+12)<2,"Return to the position before the first match");
    await loadGaps();
    const indexes=await page.locator('#chat article[data-message-index]').evaluateAll(rows=>rows.map(e=>Number(e.dataset.messageIndex)));
    assert.deepEqual(indexes,Array.from({length:indexes.length},(_,i)=>indexes[0]+i));
    await page.keyboard.press("Control+Shift+f");
    await page.locator("#sideSessionFilter").fill("Reading 83");
    await page.locator(".side-match").filter({hasText:"Reading 83"}).click();
    await page.locator('#chat article[data-message-index="83"].search-hit:focus').waitFor();
    await page.keyboard.press("Control+Shift+f");
    await page.locator("#sideSessionFilter").press("Escape");
    await page.locator("#jumpLatest").click();
    await select(other);
    const openBookmarks=async()=>{
      await page.locator("#conversationActionsToggle").click();
      await page.locator("#showBookmarks").click();
    };
    await openBookmarks();
    assert.equal(await page.locator("#bookmarkList li").count(),0);
    await page.locator("#closeBookmarks").click();
    await select(id);
    await page.waitForFunction(()=>{
      const chat=document.querySelector("#chat");
      return chat.scrollHeight-chat.clientHeight-chat.scrollTop<3;
    });
    await page.locator("#dismissReadingReturn").click();
    assert.equal(await page.locator("#backToReading").isVisible(),false);
    assert.equal(await article(15).count(),0);
    await page.locator("#prompt").fill("Preserve my draft.");
    await openBookmarks();
    await page.locator("#bookmarkList .bookmark-jump").filter({hasText:"Cross-check the log"}).click();
    await page.waitForFunction(text=>{
      const range=Array.from(CSS.highlights.get("bookmark-passage") || [])[0];
      return range?.toString()===text && range.startContainer.parentElement.closest("article").dataset.messageIndex==="15";
    },passage);
    await page.locator("#backToReading").click();
    await openBookmarks();
    await page.locator("#bookmarkList .bookmark-more").click();
    await page.locator("#bookmarkList .bookmark-remove").click();
    assert.equal(await page.locator("#bookmarkList li").count(),0);
    assert.ok(await page.locator("#bookmarkTools").isHidden());
    assert.ok(await page.locator("#bookmarkChoices").isHidden());
    await page.locator("#bookmarkNotice button").click();
    assert.equal(await page.locator("#bookmarkList .bookmark-jump strong").textContent(),"Cross-check the log");
    assert.ok(await page.locator("#bookmarkList .bookmark-jump").evaluate(node=>node===document.activeElement));
    await page.locator("#bookmarkList .bookmark-more").click();
    await page.locator("#bookmarkList .bookmark-remove").click();
    await page.locator("#closeBookmarks").click();
    assert.equal(await page.locator("#prompt").inputValue(),"Preserve my draft.");
    await page.locator("#prompt").fill("");
    console.log("A labeled passage survived restart, stayed in its own chat and reopened the original text on an unloaded page.");
    for (const session of [other,spare]) {
      const recent=await openTab(app,()=>page.locator('#sideSessionList button[data-session-id="'+session+'"]').click({button:"middle"}));
      await recent.waitForFunction(id=>document.querySelector("#sessions").value===id,session);
      await Promise.all([recent.waitForEvent("close"),closeTab(recent)]);
    }
    await page.locator("#switchConversationTab").click();
    const closed=page.locator("#tabChoices [data-closed]");
    await closed.nth(1).waitFor();
    assert.deepEqual(await closed.locator("strong").allTextContents(),["Station notes","Equipment checklist"]);
    await page.locator("#tabQuery").fill("Harbor checklist");
    assert.equal(await closed.count(),1);
    const reopened=await openTab(app,()=>page.locator("#tabQuery").press("Enter"));
    await reopened.waitForFunction(id=>document.querySelector("#sessions").value===id,other);
    const latest=await openTab(app,()=>reopened.keyboard.press("Control+Shift+t"));
    await latest.waitForFunction(id=>document.querySelector("#sessions").value===id,spare);
    await latest.locator("#reopenConversationTab").waitFor({state:"hidden"});
    console.log("The tab switcher reopened an older chat by folder and title, leaving the most recent tab for Ctrl+Shift+T.");
    console.log("Chats restored independent tab offsets and older history after restart. Jump and Find returned to the original passage across tabs and unloaded pages without duplicating turns.");
  } finally {
    if(app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(e=>{console.error(e);process.exitCode=1;});
