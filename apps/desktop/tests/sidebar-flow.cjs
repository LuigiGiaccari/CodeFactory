const {clickTool} = require("../../editor/tests/conversation-tools.cjs");
const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
const captureCopy = require("./capture-copy.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const {once} = require("node:events");
const {setTimeout: delay} = require("node:timers/promises");

async function eventually(check) {
  const end = Date.now()+15000;
  while (Date.now()<end) {
    if (await check()) return;
    await delay(80);
  }
  assert.fail("Timed out waiting for the browser pane: "+check.toString());
}

module.exports = async function verifySidebar(app,page,workspace,finishSecondConversation) {
  const history=page.locator("[data-session-id]");
  assert.equal(await history.count(),1);
  // Hold a real click while New clears the active chat and refreshes its history.
  const saved = await history.getAttribute("data-session-id");
  await history.hover();
  await page.mouse.down();
  try {
    await page.evaluate(()=>document.getElementById("new").click());
    await page.waitForFunction(()=>!document.getElementById("sessions").value && !document.getElementById("prompt").readOnly);
  } finally { await page.mouse.up(); }
  await page.waitForFunction(id=>document.getElementById("sessions").value===id,saved);
  const recent = page.getByRole("heading", { name:"All chats", exact:true });
  const create = page.getByRole("button", { name:"New chat", exact:true });
  const recentBox = await recent.boundingBox(), createBox = await create.boundingBox();
  assert(recentBox && createBox && createBox.width > recentBox.width && createBox.y + createBox.height <= recentBox.y);
  assert.equal(await page.locator("#sideSessionFilter").isVisible(),false);
  const unassigned = page.locator('#sideGroups [data-project=""]');
  assert.equal(await page.locator("#sideChatViews").count(),0);
  await unassigned.getByRole("button",{name:"Standalone chats",exact:true}).click();
  await history.waitFor({state:"hidden"});
  await unassigned.getByRole("button",{name:"Standalone chats",exact:true}).press("Enter");
  await history.waitFor();
  const readingWindow = await app.browserWindow(page);
  try {
    // The renderer can retain DOM focus while the native window is in the
    // background. Only a reply visible in the foreground may be marked read.
    // Another native window may take focus between the click and the read receipt.
    // Reacquire only when needed. Never clear the unread marker from the test.
    const chatReply=page.locator('#chat article[data-role="assistant"] .turn-body').last();
    const until=Date.now()+30000;
    let read=false;
    do {
      await readingWindow.evaluate(win=>{
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        win.webContents.focus();
      });
      await chatReply.click();
      const state=await page.waitForFunction(()=>{
        if (!document.hasFocus()) return "blurred";
        if (document.querySelector('#sideSessionList [aria-current="true"]:not([data-unread])')) return "read";
      },null,{timeout:Math.max(1,until-Date.now())});
      read=await state.jsonValue()==="read" && await readingWindow.evaluate(win=>win.isFocused());
      await state.dispose();
    } while (!read && Date.now()<until);
    assert.ok(read,"The visible reply must be marked read while the native chat window is focused");
  } finally { await readingWindow.dispose(); }
  assert.equal(await history.locator(".side-status-icon").count(),1);
  assert.ok(await history.locator(".side-open-here .side-status-icon").isVisible());
  // A project with only pending replies summarizes review at the group level.
  // The individual marker must still be discoverable without opening the chat.
  if (await history.evaluate(row=>!!row.closest(".side-group[data-all-pending]"))) {
    assert.ok(await history.locator("xpath=ancestor::*[@data-all-pending][1]").locator(".side-group-review").first().isVisible());
    await history.hover();
  }
  await history.locator(".side-review-marker").waitFor();
  const updated=history.locator(".side-chat-meta time");
  await updated.waitFor({state:"attached"});
  assert.ok((await history.getAttribute("aria-description")).includes(await updated.getAttribute("title")),
    "The update time stays available in contextual help");
  assert.equal(await page.locator("#sideHierarchy .side-session-list .side-title").count(),1);
  assert.notEqual(await history.evaluate(el=>getComputedStyle(el).boxShadow),"none");
  const sidebarWidth = () => page.locator("#workspaceSidebar").evaluate(side=>side.clientWidth);
  const beforeSearch = await sidebarWidth();
  await page.getByRole("button", { name:"Search messages" }).click();
  assert.equal(await sidebarWidth(),beforeSearch,"Opening all-chat search keeps the current conversation pane width");
  assert.equal(await page.locator("#sideSessionFilter").evaluate(input=>input===document.activeElement),true);
  await page.locator("#sideSessionFilter").fill("no matching conversation");
  await page.getByText("No matching conversations.",{exact:true}).waitFor();
  await page.locator("#sideSessionFilter").fill("hello");
  await page.locator(".side-match-heading mark").filter({hasText:"hello"}).waitFor();
  const currentMatch = page.locator('.side-match-group[aria-current="true"]');
  assert.notEqual(await currentMatch.evaluate(item=>getComputedStyle(item).boxShadow),"none");
  await page.locator("#sideSessionFilter").press("ArrowDown");
  assert.ok(await currentMatch.locator(".side-match-heading:focus-visible").evaluate(node=>getComputedStyle(node).outlineStyle!=="none"));
  assert.ok(await currentMatch.evaluate(item=>{
    const count=item.querySelector(".side-match-total").getBoundingClientRect();
    const tools=item.querySelector(".side-row-tools"), actions=tools.getBoundingClientRect();
    const title=item.querySelector(".side-match-heading").getBoundingClientRect();
    const jump=item.querySelector(".side-match-jump")?.getBoundingClientRect();
    // In a narrow pane the count shares the Jump to message row. Keep both
    // destinations clear of the keyboard actions, including at rounded sizes.
    const besideJump=jump && count.top>=title.bottom &&
      Math.abs(count.top+count.height/2-jump.top-jump.height/2)<1 && actions.right<=count.left;
    return item.getBoundingClientRect().right-count.right<10 && actions.top>=title.bottom &&
      (actions.top>=count.bottom || besideJump) && getComputedStyle(tools).opacity==="1" &&
      actions.width>0 && (!jump || (jump.width>0 && jump.right<=actions.left));
  }),"Counts align at the edge and keyboard actions below the title leave the message and count unobstructed");
  await page.locator("#sideSessionFilter").fill("sample answer");
  await page.mouse.move(0,0);
  const snippet=currentMatch.locator(".side-match-meta .side-match").filter({hasText:"sample answer"});
  assert.ok(await snippet.evaluate(button=>!matchMedia("(hover:hover)").matches ||
    button.offsetWidth>=button.closest(".side-match-group").clientWidth-1),
    "A resting match uses the full row below its title and count");
  await page.locator(".side-match").click();
  assert.equal(await page.locator("#chat article.search-hit:focus .turn-body").textContent(),"sample answer");
  await page.locator("#sideSessionFilter").press("Escape");
  assert.equal(await page.locator("#chat article.search-hit").count(),0);
  assert.equal(await page.locator("#sideFilterToggle").getAttribute("aria-expanded"),"false");
  assert.equal(await page.locator("#sideFilterToggle").evaluate(button=>button===document.activeElement),true);
  assert.equal(await sidebarWidth(),beforeSearch);
  assert.ok(await page.locator("#centralTabs").isHidden());
  const peer=await openTab(app,()=>page.locator("header #newConversationTab").press("Enter"));
  await peer.locator("#centralTabs #newConversationTab").waitFor();
  try {
    await peer.locator("#modelList [data-model=sample]").waitFor({state:"attached"});
    await peer.locator("#prompt").fill("A second workspace conversation");
    await peer.locator("#send").click();
    await peer.locator('#chat article[data-role="assistant"] .turn-body').filter({hasText:"sample"}).waitFor({state:"attached"});
    await focusTab(app,page);
    finishSecondConversation();
    const savedPeer = page.locator("[data-session-id]").filter({hasText:"A second workspace conversation"});
    await savedPeer.and(page.locator("[data-unread]")).locator('[data-status="complete"]').waitFor();
    assert.equal(await page.locator("#sideHierarchy .side-session-list .side-title").count(),2);
    const queueChip=page.locator("#sideQueueFilter"), queryField=page.locator("#sideSessionFilter");
    const searchQueue=async label=>{
      await page.locator("#sideFilterToggle").click();
      await queueChip.filter({hasText:label}).waitFor();
      await queryField.fill("sample");
    };
    const pendingTab = status=>page.getByRole("tab",{
      name:"A second workspace conversation · "+status+" · Needs review",exact:true
    });
    const unreadTab = pendingTab("Completed · Unread reply");
    await unreadTab.locator('[data-status="complete"]').waitFor({state:"attached"});
    assert.equal(await unreadTab.locator("..").locator(".review-marker").getAttribute("aria-hidden"),"true",
      "The tab name already announces the review state");
    assert.ok(await unreadTab.locator('[data-status="complete"]').isHidden(),"The unread dot replaces the routine check");
    const status = control => control.evaluate(button=>{
      const icon=button.querySelector(".side-status-icon");
      return [icon.querySelector("use").getAttribute("href"),getComputedStyle(icon).color,
        getComputedStyle(button.querySelector(".side-chat-meta,.tab-title"),"::before").width];
    });
    assert.deepEqual(await status(unreadTab),await status(savedPeer));
    const activity=page.locator("#sideAttentionReview");
    await clickTool(page,"#reviewActivity");
    assert.ok(await page.locator("#sideGroups").isHidden(),"Review replaces the normal chat list");
    const review=activity.getByRole("list",{name:"Completed replies"});
    await review.locator(".attention-review").nth(1).waitFor();
    assert.deepEqual(await review.locator(".attention-workspace").allTextContents(),[path.basename(workspace)]);
    assert.equal(await review.locator(".attention-open small").count(),0);
    assert.equal(await review.locator('.attention-open[aria-keyshortcuts~="Control+Enter"][aria-keyshortcuts~="Space"]').count(),2,
      "Each grouped reply offers both open in tab and preview");
    const unreadReview=review.locator(".attention-open[data-unread]");
    await unreadReview.waitFor();
    assert.match(await unreadReview.getAttribute("aria-description"),/Unread reply · Ready for review/);
    await page.locator("#prompt").fill("Check this response before sending.");
    const reviewDraft=review.locator('.attention-open:has([data-status="draft"])');
    await reviewDraft.locator('[data-status="draft"]').waitFor();
    assert.equal(await reviewDraft.getAttribute("aria-current"),"true");
    assert.equal(await review.locator('.attention-open[aria-current]').count(),1);
    assert.notEqual(await reviewDraft.evaluate(button=>getComputedStyle(button.parentElement).boxShadow),"none");
    const markReviewed=reviewDraft.locator("..").locator(".attention-review");
    await markReviewed.hover();
    assert.equal(await markReviewed.evaluate(button=>getComputedStyle(button,"::after").content),'"Mark reviewed"');
    assert.match(await reviewDraft.getAttribute("aria-description"),/Ready for review · Unsent draft/);
    assert.ok(await reviewDraft.evaluate(row=>row.parentElement.querySelector(".attention-review") &&
      !row.hasAttribute("data-unread")),"A read reply can have both a draft and a review action");
    await unreadReview.press("Space");
    await page.locator("#reviewPreviewMark:enabled").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#reviewPreviewDialog").waitFor({state:"hidden"});
    await unreadReview.and(page.locator(":focus")).waitFor();
    assert.equal(await page.locator("#prompt").inputValue(),"Check this response before sending.");
    assert.equal(await reviewDraft.getAttribute("aria-current"),"true");
    await page.locator("#prompt").fill("");
    await reviewDraft.waitFor({state:"detached"});
    const unreadFilter = page.locator("#sideUnreadFilter");
    await unreadFilter.filter({hasText:"Unread 1"}).click();
    assert.ok(await activity.isHidden());
    assert.equal(await page.locator("#sideHierarchy .side-session-list .side-title").count(),1);
    await searchQueue("Unread");
    await page.locator("#sideSessionList .side-match-group").filter({hasText:"A second workspace conversation"}).waitFor();
    assert.equal(await page.locator("#sideSessionList .side-match-group").count(),1);
    await queueChip.click();
    await page.locator("#sideSessionList .side-match-group").nth(1).waitFor();
    assert.equal(await queryField.inputValue(),"sample");
    assert.ok(await queueChip.isHidden());
    await queryField.press("Escape");
    await savedPeer.waitFor();
    await page.locator("#sideNextUnread").press("Enter");
    await peer.waitForFunction(()=>document.querySelector("#openConversationTabs").dataset.active ===
      document.querySelector("#openConversationTabs").dataset.current);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].focus());
    await peer.locator("#sideSessionList [data-session-id]").filter({hasText:"A second workspace conversation"})
      .locator('[data-label="Reply read"]').waitFor({state:"attached"});
    await focusTab(app,page);
    await page.locator("#sideUnreadEmpty").waitFor();
    await pendingTab("Reply read").waitFor();
    await unreadFilter.click();
    await clickTool(page,"#reviewActivity");
    await review.locator(".attention-review").nth(1).waitFor();
    assert.equal(await unreadReview.count(),0,"Reading an answer does not mark it reviewed");
    await page.locator("#sideAllChatsFilter").press("Enter");
    assert.ok(await activity.isHidden());
    await page.locator("#sideFilterToggle").click();
    await page.locator("#sideSessionFilter").fill("sample");
    await page.locator("#sideSessionList .side-match-group").nth(1).waitFor();
    assert.equal(await page.locator("#sideSessionList .side-match-location").count(),1,
      "Consecutive chats from this workspace share one location");
    await page.locator("#sideSessionFilter").press("Escape");
    await savedPeer.locator('[data-status="complete"]').waitFor({state:"attached"});
    assert.equal(await page.locator("#chat article").first().locator(".turn-body").textContent(),"hello");
    const actions = page.getByRole("button",{name:"Actions for A second workspace conversation",exact:true});
    const peerSession = await actions.getAttribute("data-actions-for");
    const peerRow = page.locator('[data-session-id="'+peerSession+'"]');
    const rowControls = page.locator(".side-session-row").filter({has:peerRow});
    const savedSize=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(960,720));
    await page.waitForFunction(()=>innerWidth===960);
    await peerRow.hover();
    assert.ok(await rowControls.locator(".side-quick-pin").isHidden());
    await actions.click();
    await page.locator("#sidePinAction:focus").waitFor();
    await page.keyboard.press("Escape");
    // Wide lists also expose a direct pin action for pointer users.
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,900));
    await page.waitForFunction(()=>innerWidth===1440);
    const pin = rowControls.getByRole("button",{name:"Pin A second workspace conversation",exact:true});
    await page.locator("#prompt").focus();
    await page.locator("#prompt").hover();
    if (await page.evaluate(()=>matchMedia("(hover:hover)").matches))
      assert.ok(await pin.isHidden());
    const statusBox=await peerRow.locator(".side-row-status").boundingBox();
    await peerRow.hover();
    assert.ok(await pin.isVisible());
    const pinBox=await pin.boundingBox(), titleBox=await peerRow.locator(".side-title").boundingBox();
    const metaBox=await peerRow.locator(".side-chat-meta").boundingBox();
    if (await page.evaluate(()=>matchMedia("(hover:hover)").matches)) {
      assert.ok(pinBox.x>=titleBox.x+titleBox.width-1 && pinBox.x+pinBox.width<=metaBox.x,
        "Pin fits between the title and the indicators");
      assert.deepEqual(await peerRow.locator(".side-row-status").boundingBox(),statusBox,
        "Revealing Pin keeps the status icon in place");
    }
    await pin.click();
    await page.locator('#sidePinnedList [data-session-id="'+peerSession+'"]').waitFor();
    await peerRow.hover();
    await rowControls.getByRole("button",{name:"Unpin A second workspace conversation",exact:true}).click();
    await page.locator('#sideSessionList [data-session-id="'+peerSession+'"]').waitFor();
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),savedSize);
    await page.waitForFunction(w=>innerWidth===w,savedSize[0]);
    assert.equal(await page.locator("#sessions").inputValue(),saved);

    await peerRow.click({button:"right"});
    await page.getByRole("menu",{name:"Conversation actions"}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),"sidePinAction");
    assert.equal(await page.locator("#sessions").inputValue(),saved);
    await page.getByRole("menuitem",{name:"Copy",exact:true}).press("ArrowRight");
    const copiedId = await captureCopy(app,async()=>{
      await page.getByRole("menuitem",{name:"Conversation ID",exact:true}).click();
      await page.getByText("Copied conversation ID.",{exact:true}).waitFor();
    });
    assert.equal(copiedId,peerSession);
    assert.equal(await actions.evaluate(node=>node===document.activeElement),true);

    await peerRow.press("Shift+F10");
    const sideMenu=await page.locator("#sideRowMenu").boundingBox();
    const sidebar=await page.locator("#workspaceSidebar").boundingBox();
    if (sidebar.width+sideMenu.width+10<=await page.evaluate(()=>innerWidth))
      assert.ok(sideMenu.x>=sidebar.width,"The chat menu should leave its source visible");
    await page.getByRole("menuitem",{name:"Share and export…",exact:true}).click();
    const share = page.getByRole("dialog",{name:"Share conversation",exact:true});
    await share.getByText("A second workspace conversation",{exact:true}).waitFor();
    const copiedTranscript = await captureCopy(app,async()=>{
      await share.getByRole("button",{name:"Copy Markdown transcript"}).click();
      await page.getByText("Copied conversation as Markdown.",{exact:true}).waitFor();
    });
    assert.match(copiedTranscript,/## User\n\nA second workspace conversation/);
    const exportPath = path.join(workspace,"sidebar-export.md");
    await app.evaluate(({dialog},filePath)=>{
      const original=dialog.showSaveDialog;
      dialog.showSaveDialog=async()=>{
        dialog.showSaveDialog=original;
        return {filePath,canceled:false};
      };
    },exportPath);
    await actions.press("Enter");
    await page.getByRole("menuitem",{name:"Share and export…",exact:true}).press("Enter");
    await share.getByRole("button",{name:"Export as Markdown…",disabled:false}).waitFor();
    await share.getByRole("button",{name:"Export as Markdown…"}).press("Enter");
    await page.locator("#sideOrganizeStatus").getByText("Saved conversation as sidebar-export.md.").waitFor();
    assert.match(await fs.readFile(exportPath,"utf8"),/## User\n\nA second workspace conversation/);
    await fs.rm(exportPath);
    await actions.press("Enter");
    await page.getByRole("menuitem",{name:"Report a bug…"}).press("Enter");
    await peer.locator("#reportDialog").waitFor();
    await peer.locator("#dismissReport").click();
    await focusTab(app,page);
    for (const [command,heading,otherChoice] of [
      ["Archive…","Archive this conversation?","Delete permanently"],["Delete…","Delete this conversation?","Archive"],
    ]) {
      await peerRow.click({button:"right"});
      await page.getByRole("menuitem",{name:command,exact:true}).click();
      const dialog=peer.getByRole("dialog",{name:heading,exact:true});
      await dialog.waitFor();
      assert.equal(await dialog.getByRole("button",{name:otherChoice,exact:true}).count(),0);
      await peer.keyboard.press("Escape");
      await focusTab(app,page);
    }
    assert.equal(await page.locator("#sessions").inputValue(),saved);
    await actions.press("Enter");
    await page.getByRole("menuitem",{name:"Rename"}).press("Enter");
    const invoiceTitle = "Invoice audit for partial refunds, tax rounding, receipts, and archived adjustments";
    await page.locator("#sideNameInput").fill(invoiceTitle);
    // Reopen the row menu as soon as the rename dialog stops being modal.
    // Chromium dispatches its native close event after this interaction.
    const nextMenu = await page.locator("#sideNameDialog").evaluateHandle((dialog,id)=>{
      const observer=new MutationObserver(()=>{
        if (dialog.open) return;
        observer.disconnect();
        document.querySelector('[data-actions-for="'+CSS.escape(id)+'"]').click();
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}));
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}));
      });
      observer.observe(dialog,{attributes:true,attributeFilter:["open"]});
      return {closed:new Promise(resolve=>dialog.addEventListener("close",()=>queueMicrotask(resolve),{once:true}))};
    },peerSession);
    await page.locator("#sideNameInput").press("Enter");
    await peer.getByRole("heading",{name:invoiceTitle,exact:true}).waitFor();
    await nextMenu.evaluate(menu=>menu.closed);
    await nextMenu.dispose();
    assert.equal(await page.evaluate(()=>document.activeElement.id),"sidePinAction");
    await page.keyboard.press("Enter");
    const pinned = peer.locator("#sidePinnedList").getByRole("button",{name:invoiceTitle,exact:true});
    await pinned.waitFor();
    assert.equal(await pinned.getAttribute("aria-current"),"true");
    const pinnedTime=pinned.locator(".side-chat-meta time");
    await pinnedTime.waitFor({state:"attached"});
    assert.ok((await pinned.getAttribute("aria-description")).includes(await pinnedTime.getAttribute("title")));
    const layout = await pinned.evaluate(button=>{
      const title=button.querySelector(".side-title"), bounds=title.getBoundingClientRect();
      const meta=button.querySelector(".side-chat-meta").getBoundingClientRect();
      return {lines:bounds.height/parseFloat(getComputedStyle(title).lineHeight),
        statusPlaced:meta.left >= bounds.right-1 && meta.top < bounds.bottom && meta.bottom > bounds.top};
    });
    assert.ok(Math.abs(layout.lines-1)<0.1,"The selected conversation title fits on one line");
    assert.ok(layout.statusPlaced,"Indicators stay beside the selected title without overlapping");
    const inactiveTitle = page.locator("#sidePinnedList").getByRole("button",{name:invoiceTitle,exact:true}).locator(".side-title");
    assert.ok(await inactiveTitle.evaluate(el=>{
      const style=getComputedStyle(el);
      return el.getBoundingClientRect().height <= parseFloat(style.lineHeight)+1 && style.whiteSpace==="nowrap";
    }),"Inactive titles fit on one line and leave the full name available in contextual help");
    await focusTab(app,page);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].focus());
    await inactiveTitle.hover();
    await page.getByRole("tooltip").filter({hasText:invoiceTitle}).waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#sideFilterToggle").click();
    await page.locator("#sideSessionFilter").fill("invoice");
    await page.locator(".side-match-heading mark").filter({hasText:"Invoice"}).waitFor();
    assert.equal(await currentMatch.count(),0,"A different open tab is not the selected chat");
    await page.locator(".side-match-heading").click({button:"right"});
    assert.equal(await page.locator("#sideMenuTarget").textContent(),invoiceTitle);
    await page.getByRole("menuitem",{name:"Unpin"}).click();
    await peer.locator("#sidePinnedList").waitFor({state:"hidden"});
    await page.locator("#sideSessionFilter").press("Escape");
    assert.equal(await page.locator("#chat article").first().locator(".turn-body").textContent(),"hello");
    await peerRow.click({button:"right"});
    await page.getByRole("menuitem",{name:"Fork",exact:true}).click();
    await page.getByRole("menuitem",{name:"From an earlier message…"}).click();
    await peer.locator("#restartDialog[open]").waitFor();
    await peer.keyboard.press("Escape");
    await focusTab(app,page);
    await peerRow.click({button:"right"});
    await page.getByRole("menuitem",{name:"Fork",exact:true}).click();
    await page.getByRole("menuitem",{name:"From latest message",exact:true}).click();
    await peer.waitForFunction(source=>document.querySelector("#sessions").value && document.querySelector("#sessions").value!==source,peerSession);
    assert.equal(await peer.locator("#chat .turn-body").first().textContent(),"A second workspace conversation");
    const child = peer.locator('[data-session-id="'+await peer.locator("#sessions").inputValue()+'"]');
    await child.click({button:"right"});
    await peer.getByRole("menuitem",{name:"Delete…",exact:true}).click();
    await peer.getByRole("dialog",{name:"Delete this conversation?"}).getByRole("button",{name:"Delete permanently",exact:true}).click();
    await child.waitFor({state:"detached"});
    await peerRow.waitFor();
    assert.equal(await page.locator("#sessions").inputValue(),saved);
  } finally {await focusTab(app,peer); await closeTab(peer);}

  // A match in a sealed segment can sit many pages away from recent history.
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const home = await app.evaluate(() => process.env.CODEFACTORY_HOME);
  await withSession(home,workspace,undefined,async(session,_root,save) => {
    session.title = "Archived design discussion";
    session.messages = Array.from({length:160},(_,i) => ({
      role:i%2 ? "assistant" : "user",content:i === 17 ? "The archived compass is brass." : "Observation "+i
    }));
    await save();
  });
  await page.locator("#sideFilterToggle").click();
  await page.locator("#sideSessionFilter").fill("archived compass");
  await page.locator(".side-match").press("Enter");
  const target = page.locator("#chat article.search-hit:focus");
  assert.equal(await target.getAttribute("data-message-index"),"17");
  assert.equal(await target.locator(".turn-body").textContent(),"The archived compass is brass.");
  assert.equal(await page.locator("#chat article").last().getAttribute("data-message-index"),"159");
  const gap = page.getByRole("button",{name:"Load messages between these turns"});
  await gap.click();
  await page.locator('#chat [data-message-index="60"]').waitFor({state:"attached"});
  await gap.click();
  await gap.waitFor({state:"detached"});
  await page.locator("#earlier").click();
  await page.locator('#chat [data-message-index="0"]').waitFor({state:"attached"});
  assert.deepEqual(await page.locator("#chat article").evaluateAll(rows=>rows.map(row=>Number(row.dataset.messageIndex))),
    Array.from({length:160},(_,i)=>i));
  await page.locator('#browserPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideBrowser").click();
  assert.equal(await page.locator("#chat article.search-hit").count(),0);
  await page.locator("#sideConversations").click();
  await page.locator("#sideSessionFilter").press("Escape");
  await require("./transcript-find.cjs")(app,page,workspace);
  await require("./usage-model-history.cjs")(app,page,workspace);
  await history.filter({hasText:"hello"}).click();
  await page.locator('#chat article[data-message-index="1"]').getByText("sample answer",{exact:true}).waitFor();

  await fs.mkdir(path.join(workspace,"src"));
  const code="export const sidebarFixture = 42;";
  await fs.writeFile(path.join(workspace,"src","example.js"),code);
  await require("../../../tests/composer-mentions-fixture.cjs")(page,{query:"sidebarFixt",
    option:"sidebarFixture · src/example.js:1",reference:"@src/example.js#L1",expected:code,desktop:true});
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator('#sideTree [data-path="src"]').click();
  await page.locator('#sideTree [data-path="src/example.js"]').click();
  await page.waitForFunction(expected=>document.querySelector("#sideFilePreview").textContent===expected,code);
  await require("./files-refresh.cjs")(page,workspace);
  await require("./pinned-files.cjs")(page,workspace);
  await require("./quick-open.cjs")(page,workspace,app);
  await require("./file-text-search.cjs")(page,workspace);
  await require("./search-navigation-palette.cjs")(page,workspace);
  await require("./conversation-search-keys.cjs")(app,page,workspace);

  const visits=[];
  const server=http.createServer((req,res)=>{
    visits.push(req.url);
    res.writeHead(200,{"content-type":"text/html","cache-control":"no-store"}).end(
      "<title>"+(req.url==="/first"?"First":"Second")+"</title><p>Documentation</p><p>Item one. Item two.</p><p>Harbor. harbor. Harborview.</p>");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const attached=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.length);
  async function webPage(url) {
    return app.evaluate(({webContents},target)=>{
      const guest=webContents.getAllWebContents().find(w=>w.getURL()===target);
      if (!guest || guest.isLoadingMainFrame()) return null;
      return guest.executeJavaScript("({title:document.title,bridge:typeof window.codefactory,node:typeof require})");
    },url);
  }
  try {
    await page.locator("#sideBrowser").click();
    await page.locator("#sideBrowserHint").waitFor();
    assert.ok(await page.locator(".side-browser-tools").isHidden());
    assert.ok(await page.locator("#sideAddressHint").isVisible());
    await page.locator("#chat").evaluate((chat,url)=>{
      const article=document.createElement("article");
      article.className="chat-turn";
      article.id="sampleLink";
      article.append(conversationWebLink(url),conversationWebLink(url));
      chat.append(article);
    },base+"/first");
    await page.locator("#sideBrowserLinks button").filter({hasText:"/first"}).waitFor();
    assert.deepEqual(visits,[]);
    await page.locator("#sampleLink").evaluate(article=>article.remove());
    await page.locator("#sideBrowserLinks button").filter({hasText:"/first"}).waitFor({state:"detached"});
    await page.locator("#sideAddress").fill(base+"/first");
    await page.locator("#sideGo").click();
    await eventually(async()=> (await webPage(base+"/first"))?.title==="First");
    await page.locator("#sideReload").waitFor();
    assert.ok(await page.locator("#annotatePreview").isVisible());
    assert.ok(await page.locator("#sideAddressHint").isHidden());
    assert.deepEqual(await webPage(base+"/first"),{title:"First",bridge:"undefined",node:"undefined"});
    await eventually(async()=>await attached()===1);
    await app.evaluate(({webContents},target)=>{
      const guest=webContents.getAllWebContents().find(contents=>contents.getURL()===target);
      guest.focus();
      guest.sendInputEvent({type:"keyDown",keyCode:"P",modifiers:["control"]});
      guest.sendInputEvent({type:"keyUp",keyCode:"P",modifiers:["control"]});
    },base+"/first");
    await page.locator("#quickOpenDialog[open]").waitFor();
    await eventually(async()=>await attached()===0);
    await page.keyboard.press("Escape");
    await eventually(async()=>await attached()===1);
    const divider=page.getByRole("separator",{name:"Browser pane width"});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].focus());
    await divider.focus();
    await page.waitForFunction(()=>document.hasFocus() && document.activeElement.id==="sideDivider");
    const sideWidth=()=>page.locator("#workspaceSidebar").evaluate(node=>Math.round(node.getBoundingClientRect().width));
    const originalWidth=await sideWidth();
    const handle=await divider.boundingBox();
    const x=handle.x+handle.width/2, y=handle.y+handle.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await eventually(async()=>await attached()===0);
    await page.mouse.move(x-64,y,{steps:5});
    await page.mouse.up();
    const newWidth=Math.max(280,originalWidth-64);
    assert.equal(await sideWidth(),newWidth);
    assert.equal(await divider.getAttribute("aria-valuenow"),String(newWidth));
    await eventually(async()=>await attached()===1);
    await page.locator("#sideFiles").click();
    const filesDivider=page.getByRole("separator",{name:"Files pane width"});
    await filesDivider.press("End");
    assert.equal(await sideWidth(),await page.evaluate(()=>innerWidth-400-document.getElementById("projectToolRail").offsetWidth));
    await filesDivider.press("Home");
    await filesDivider.press("ArrowRight");
    assert.equal(await sideWidth(),256);
    await page.locator("#sideConversations").click();
    const conversationDivider=page.getByRole("separator",{name:"Workspace pane width"});
    assert.equal(await conversationDivider.getAttribute("aria-controls"),"sideConversationPane");
    const datedRow=page.locator('#sideSessionList button[data-session-id]').filter({has:page.locator("time")}).first();
    const timestamp=datedRow.locator("time");
    await conversationDivider.press("End");
    await timestamp.waitFor();
    assert.ok(await timestamp.evaluate(stamp=>{
      const time=stamp.getBoundingClientRect(), meta=stamp.parentElement.getBoundingClientRect();
      const row=stamp.closest("button");
      if (row.querySelector(".side-title").getBoundingClientRect().right > time.left+1 ||
        !row.getAttribute("aria-description").includes(stamp.title)) return false;
      return time.left >= meta.left-1 && time.right <= meta.right+1 && time.bottom <= meta.bottom+1;
    }),"The timestamp fits beside the title when there is room");
    await conversationDivider.press("Home");
    assert.ok(await timestamp.isHidden(),"Minimum sidebar width gives preference to title and status");
    assert.ok((await datedRow.getAttribute("aria-description")).includes(await timestamp.getAttribute("title")));
    const dateHelp=page.getByRole("tooltip").filter({hasText:"Updated "+await timestamp.getAttribute("title")});
    await datedRow.focus();
    await dateHelp.waitFor();
    await page.keyboard.press("Escape");
    await datedRow.hover();
    await dateHelp.waitFor();
    await page.keyboard.press("Escape");
    const conversationWidth=await sideWidth();
    await conversationDivider.press("ArrowRight");
    assert.equal(await sideWidth(),conversationWidth+16);
    await page.getByRole("button",{name:"New project",exact:true}).click();
    await page.locator("#newProjectCancel").click();
    assert.equal(await sideWidth(),conversationWidth+16);
    await page.locator("#sideBrowser").click();
    assert.equal(await sideWidth(),newWidth);
    await eventually(async()=>await attached()===1);
    await page.locator("#sidePageFindOpen").click();
    await page.locator("#sidePageQuery").fill("nowhere");
    await page.locator("#sidePageMatches").filter({hasText:"No matches"}).waitFor();
    assert.ok(await page.locator("#sidePageNext").isDisabled());
    await page.locator("#sidePageQuery").fill("Harbor");
    await page.locator("#sidePageMatches").filter({hasText:"1 of 3"}).waitFor();
    await page.locator("#sidePageWord").check();
    await page.locator("#sidePageMatches").filter({hasText:"1 of 2"}).waitFor();
    await page.locator("#sidePageCase").check();
    await page.locator("#sidePageMatches").filter({hasText:"1 of 1"}).waitFor();
    await page.locator("#sidePageQuery").fill("HarBor");
    await page.locator("#sideRelaxCase").filter({hasText:"2 matches"}).waitFor();
    await page.locator("#sideRelaxCase").click();
    assert.ok(await page.locator("#sidePageWord").isChecked());
    await page.locator("#sidePageMatches").filter({hasText:"1 of 2"}).waitFor();
    await page.locator("#sidePageQuery").fill("Harbor");
    await page.locator("#sidePageCase").check();
    await page.locator("#sidePageMatches").filter({hasText:"1 of 1"}).waitFor();
    await page.locator("#sidePageWord").uncheck();
    await page.locator("#sidePageMatches").filter({hasText:"1 of 2"}).waitFor();
    await page.locator("#sidePageCase").uncheck();
    await page.locator("#sidePageQuery").fill("Item");
    const matches=page.locator("#sidePageMatches");
    await matches.filter({hasText:"1 of 2"}).waitFor();
    await page.locator("#sidePageNext").click();
    await matches.filter({hasText:"2 of 2"}).waitFor();
    const beforeReload=visits.length;
    await page.locator("#sideReload").click();
    await eventually(()=>visits.length>beforeReload);
    await matches.filter({hasText:"2 of 2"}).waitFor();
    await page.locator("#sidePageQuery").fill("Documentation");
    await page.locator("#sidePageMatches").filter({hasText:"1 of 1"}).waitFor();
    await page.locator("#sideAddress").fill(base+"/abandoned");
    assert.ok((await page.locator("#sideAddressNote").innerText()).includes(base+"/first"));
    await page.locator("#sideAddress").press("Escape");
    assert.equal(await page.locator("#sideAddress").inputValue(),base+"/first");
    await page.locator("#sideAddress").fill(base+"/second");
    await page.locator("#sideAddress").press("Enter");
    await eventually(async()=> (await webPage(base+"/second"))?.title==="Second");
    await page.locator("#sidePageMatches").filter({hasText:"1 of 1"}).waitFor();
    await page.locator("#sidePageQuery").fill("nowhere");
    await matches.filter({hasText:"No matches"}).waitFor();
    await page.locator("#sideBack").click();
    await matches.filter({hasText:"1 of 1"}).waitFor();
    assert.equal(await page.locator("#sidePageQuery").inputValue(),"Documentation");
    await page.locator("#sideForward").click();
    await matches.filter({hasText:"No matches"}).waitFor();
    assert.equal(await page.locator("#sidePageQuery").inputValue(),"nowhere");
    await page.locator("#sidePageClose").click();
    await page.locator("#sideBack").click();
    await eventually(async()=> (await webPage(base+"/first"))?.title==="First");
    await page.locator("#sideForward").click();
    await eventually(async()=> (await webPage(base+"/second"))?.title==="Second");
    const count=visits.filter(url=>url==="/second").length;
    await page.locator("#sideReload").click();
    await eventually(()=>visits.filter(url=>url==="/second").length>count);
    await page.locator("#sideAddress").fill("file:///unavailable");
    await page.locator("#sideGo").click();
    await page.waitForFunction(()=>/https?/i.test(document.querySelector("#sideBrowserStatus").textContent));
    await page.locator("#sideAddress").press("Escape");
    assert.equal(await page.locator("#sideAddress").inputValue(),base+"/second");
    assert.ok(await page.locator("#sideBrowserPane").isVisible());
    await page.locator("#conversationActionsToggle").click();
    await page.locator("#troubleshoot").click();
    await page.locator("#reportDialog[open]").waitFor();
    await eventually(async()=>await attached()===0);
    await page.locator("#dismissReport").click();
    try { await eventually(async()=>await attached()===1); }
    catch (error) {
      const state=await page.evaluate(()=>({
        view:document.body.dataset.sideView,classes:document.body.className,hidden:document.hidden,
        dialogs:[...document.querySelectorAll("dialog[open]")].map(d=>d.id),
        bounds:document.querySelector("#sideViewport").getBoundingClientRect().toJSON(),
        dimensions:[innerWidth,innerHeight],status:document.querySelector("#sideBrowserStatus").textContent,
      }));
      throw Error("The browser did not reappear after dismissing the report: "+JSON.stringify(state),{cause:error});
    }
    await page.locator("#sideConversations").click();
    await eventually(async()=>await attached()===0);
    const railBrowser = page.locator("#railBrowser");
    const browserViewport = page.locator("#projectToolDrawer #sideViewport");
    await railBrowser.click();
    await eventually(async()=>await attached()===1);
    assert.ok(await page.locator("#sideAddress").evaluate(input => input === document.activeElement));
    const nativeViewport = await app.evaluate(({BrowserWindow}) => {
      const win = BrowserWindow.getAllWindows()[0];
      return {bounds:win.contentView.children[0].getBounds(),zoom:win.webContents.getZoomFactor()};
    });
    const viewport = await browserViewport.boundingBox();
    assert.ok(Math.abs(nativeViewport.bounds.x - (viewport.x + 1) * nativeViewport.zoom) <= 2,
      "The native browser surface should align with the drawer viewport");
    await railBrowser.click();
    await eventually(async()=>await attached()===0);
    const url = base+"/from-conversation";
    await app.evaluate(({dialog,shell},url) => {
      const open = shell.openExternal;
      shell.openExternal = async destination => {
        shell.openExternal = open;
        globalThis.testConversationWebLink = destination;
      };
      const original=dialog.showMessageBox;
      dialog.showMessageBox=async (_win,options)=>{
        dialog.showMessageBox=original;
        if (options.detail !== url) throw Error("The link chooser showed a different URL");
        return {response:options.buttons.indexOf("Default browser")};
      };
    },url);
    await page.locator("#chat").evaluate((chat,url)=>{
      createDesktopTranscript(chat,()=>{}).row("You","Open "+url);
    },url);
    const conversationLink = page.locator("#chat").getByRole("link",{name:url,exact:true});
    await conversationLink.click();
    await browserViewport.waitFor({state:"visible"});
    await eventually(async()=>await attached()===1 && (await webPage(url))?.title==="Second");
    assert.equal(await page.locator("main").evaluate(main=>main.inert),false);
    await conversationLink.click({modifiers:["Shift"]});
    await eventually(async()=>await app.evaluate(()=>globalThis.testConversationWebLink)===url);
    assert.ok(await page.locator("#sideConversationPane").isVisible() ||
      await page.locator("body.side-rail-only").count());
    await railBrowser.click();
    assert.ok(await page.locator("#sideConversationPane").isVisible());
    await eventually(async()=>await attached()===0);
    const size=await app.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0], previous=win.getContentSize();
      win.setContentSize(540,600);
      return previous;
    });
    await page.waitForFunction(()=>document.querySelector("#sideToggle").getAttribute("aria-expanded")==="false");
    await railBrowser.click();
    await page.locator("#projectToolDrawer").getByRole("button",{name:"Back to chat",exact:true}).click();
    await page.locator("#prompt:focus").waitFor();
    await eventually(async()=>await attached()===0);
    await page.locator("#sideToggle").press("Enter");
    const picker=page.getByRole("combobox",{name:"Workspace view"});
    assert.equal(await picker.evaluate(select=>select===document.activeElement),true);
    await picker.selectOption("browser");
    await picker.press("Home");
    await page.locator("#sideConversationPane").waitFor();
    assert.equal(await picker.locator('option[value="projects"]').count(),0);
    await picker.selectOption("files");
    assert.equal(await page.locator("#sideDivider").isVisible(),false);
    await page.locator("#sideFindFile").click();
    await page.locator("#quickOpenInput").fill("src/example.js:1");
    await page.locator("#quickOpenInput").press("Enter");
    await page.locator("#sidePreviewStatus").getByText("Line 1",{exact:true}).waitFor();
    assert.ok(await page.locator("#fileReader").isVisible());
    assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"false");
    await page.locator("#backToChat").click();
    await page.locator("#sideToggle").click();
    await picker.selectOption("conversations");
    const settings = page.getByRole("button", {name:"Settings",exact:true});
    await settings.press("Space");
    await page.getByRole("dialog",{name:"Settings"}).waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#settingsDialog").waitFor({state:"hidden"});
    assert.equal(await settings.evaluate(button=>button===document.activeElement),true);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"false");
    assert.equal(await page.locator("#sideToggle").evaluate(button=>button===document.activeElement),true);
    await page.keyboard.press("Enter");
    await page.locator("[data-session-id]").filter({hasText:"hello"}).click();
    await page.waitForFunction(()=>document.querySelector("#sideToggle").getAttribute("aria-expanded")==="false");
    await app.evaluate(({BrowserWindow},previous)=>BrowserWindow.getAllWindows()[0].setContentSize(...previous),size);
    await page.waitForFunction(()=>document.querySelector("#sideToggle").getAttribute("aria-expanded")==="true");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
  console.log("Desktop sidebar lists and switches workspace conversations, opens source files, and browses pages with isolated history and reload.");
};
