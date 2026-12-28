const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {openTab,clickAndWaitForTabClose} = require("./conversation-tab.cjs");

module.exports = async function verify({app,page,home,selectPath,pass,images,before=false}) {
  // Minimize after the New tab click, before the host attaches and sizes its view.
  await app.evaluate(({app,BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    app.once("web-contents-created",()=>win.minimize());
  });
  const peer=await openTab(app,()=>page.locator("#newConversationTab").click());
  const ownerSize=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
  assert.deepEqual(await peer.evaluate(()=>[innerWidth,innerHeight]),ownerSize,"The restored tab must fill its window");
  const prompt=peer.locator("#prompt"), dialog=peer.locator("#closeConversationTabDialog");
  const dismiss=peer.getByRole("button",{name:"Close conversation tab",exact:true});
  await prompt.fill("Review the release checklist");
  await peer.locator("#send").click();
  await peer.waitForFunction(()=>!!document.querySelector("#sessions").value && document.querySelector("#cancel").disabled);
  const id=await peer.locator("#sessions").inputValue(), row='[data-session-id="'+id+'"]';
  const selectedTab=peer.locator('#openConversationTabs [role="tab"][aria-selected="true"]');
  const savedTitle=await peer.locator("#conversationTitle").textContent();
  await prompt.fill("Compare these release checks.");
  await selectedTab.locator('[data-status="complete"] + [data-status="draft"]').waitFor();
  // The reply stays unread until the restored window has focus. Sample both in one frame.
  const tab=await selectedTab.evaluate(button=>({
    label:button.getAttribute("aria-label"),
    unread:button.parentElement.classList.contains("unread")
  }));
  assert.equal(tab.label,savedTitle+(tab.unread ? " · Completed · Unsent draft · Unread reply" : " · Reply read · Unsent draft"));
  const raw=Array.from({length:18},(_,i)=>"check "+(i+1)+" passed").join("\r\n");
  await prompt.evaluate((element,text)=>{
    element.setSelectionRange(element.value.length,element.value.length);
    const data=new DataTransfer();
    data.setData("text/plain",text);
    element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  },raw);
  await peer.locator("#pastedText summary").waitFor();
  const file=path.join(home,"release-checklist.txt");
  await fs.writeFile(file,"Release candidate reviewed.");
  await selectPath(app,peer,"#attach",file);
  await peer.getByRole("button",{name:"Preview release-checklist.txt"}).waitFor();
  const display=await prompt.inputValue();
  await dismiss.click();
  await dialog.waitFor();
  if (images) {
    await fs.mkdir(images,{recursive:true});
    for (const theme of ["dark","light"]) {
      await peer.evaluate(value=>window.codefactory.setTheme(value),theme);
      await peer.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
      const {x,y,width,height}=await dialog.boundingBox();
      await peer.screenshot({path:path.join(images,"draft-"+(before?"before":"after")+"-"+theme+".png"),
        clip:{x:x-10,y:y-10,width:width+20,height:height+20}});
    }
  }
  if (before) return;
  await dialog.getByRole("button",{name:"Keep editing"}).click();
  assert.equal(await prompt.inputValue(),display);
  // A clean active composer must still protect the message parked in this tab.
  await peer.locator("#new").click();
  await peer.waitForFunction(()=>!document.querySelector("#sessions").value && !document.querySelector("#prompt").value);
  await dismiss.click();
  await peer.locator("#reviewTabDrafts").waitFor();
  await dialog.getByRole("button",{name:"Keep editing"}).click();
  await peer.keyboard.press("Control+Shift+a");
  assert.ok(await peer.locator("#tabStatusFilter").isHidden());
  await peer.locator("#tabFilterToggle").click();
  await peer.locator("#tabStatusFilter").selectOption("draft");
  await peer.locator("#tabFilterToggle").click();
  await peer.getByRole("button",{name:"Remove Drafts"}).click();
  assert.equal(await peer.locator("#tabStatusFilter").inputValue(),"");
  await peer.locator("#tabFilterToggle").click();
  await peer.locator("#tabStatusFilter").selectOption("draft");
  await peer.locator("#tabChoices [aria-current=true]").filter({hasText:"1 parked draft"}).waitFor();
  await peer.locator("#tabParked").click();
  await peer.locator("#draftsList li").filter({hasText:"release-checklist.txt"}).waitFor();
  await peer.getByRole("button",{name:"Close drafts",exact:true}).click();
  await peer.locator(row).first().click();
  await peer.locator("#pastedText summary").waitFor();
  assert.equal(await prompt.inputValue(),display);
  await dismiss.click();
  // Fail one atomic manifest publication in the isolated test profile.
  await app.evaluate(()=>{
    const fs=process.getBuiltinModule("node:fs/promises"), rename=fs.rename;
    fs.rename=async function(source,target) {
      if (String(target).endsWith("items.json") && String(target).includes("draft-attachments")) {
        fs.rename=rename;
        throw Error("Test draft storage unavailable");
      }
      return rename.call(this,source,target);
    };
  });
  await dialog.getByRole("button",{name:"Save draft and close"}).click();
  await dialog.getByText("Test draft storage unavailable").waitFor();
  assert.equal(await prompt.inputValue(),display);
  await clickAndWaitForTabClose(peer,dialog.getByRole("button",{name:"Save draft and close"}));
  await page.locator(row).first().locator('.side-status-icon[data-status="draft"]').waitFor();
  // Reopen in another secondary tab, then in the main tab.
  const reopened=await openTab(app,()=>page.locator("#newConversationTab").click());
  await reopened.locator(row).first().click();
  const check=async target=>{
    await target.locator("#pastedText summary").waitFor();
    assert.equal(await target.locator("#prompt").inputValue(),display);
    await target.locator("#pastedText summary").click();
    assert.equal((await target.locator("#pastedText pre").innerText()).replaceAll("\r\n","\n"),raw.replaceAll("\r\n","\n"));
    await target.getByRole("button",{name:"Preview release-checklist.txt"}).click();
    await target.getByText("Release candidate reviewed.",{exact:true}).waitFor();
    await target.locator("#closeAttachments").click();
  };
  await check(reopened);
  await reopened.getByRole("button",{name:"Close conversation tab",exact:true}).click();
  await clickAndWaitForTabClose(reopened,reopened.getByRole("button",{name:"Save draft and close"}));
  await page.locator(row).first().click();
  await check(page);
  await page.getByRole("button",{name:"Remove release-checklist.txt"}).click();
  await page.locator(".attachment-chip").waitFor({state:"detached"});
  await page.locator("#new").click();
  await page.waitForFunction(()=>!document.querySelector("#sessions").value);
  const alternate=await openTab(app,()=>page.locator("#newConversationTab").click());
  await alternate.locator(row).first().click();
  await alternate.waitForFunction(id=>document.querySelector("#sessions").value===id,id);
  await alternate.locator("#prompt").fill("Independent tab draft.");
  await alternate.getByRole("button",{name:"Close conversation tab",exact:true}).click();
  // Detect collisions before the user attempts to save, then verify both drafts.
  const conflict=alternate.locator("#closeDraftList li").filter({hasText:"Main tab has a draft"});
  await conflict.waitFor();
  assert.ok(await alternate.locator("#saveCloseConversationTab").isHidden());
  await conflict.getByRole("button",{name:"Compare",exact:true}).click();
  const copies=alternate.locator("#draftCopies pre");
  assert.equal(await copies.first().textContent(),"Independent tab draft.");
  assert.match(await copies.last().textContent(),/Compare these release checks/);
  await alternate.keyboard.press("Escape");
  await alternate.locator("#draftCompare").waitFor({state:"hidden"});
  await clickAndWaitForTabClose(alternate,alternate.getByRole("button",{name:"Discard and close"}));
  await page.locator(row).first().click();
  await page.locator("#pastedText summary").waitFor();
  assert.equal(await page.locator("#prompt").inputValue(),display,"Discard preserves the separate main-tab draft");
  pass("Save draft and close keeps a failed save editable and restores the message, folded paste and attachment on reopening in secondary and main tabs");
};
