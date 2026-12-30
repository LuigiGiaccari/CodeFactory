const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {openTab,clickAndWaitForTabClose} = require("./conversation-tab.cjs");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyFirstMessageDraft(executablePath) {
  const {listSessions,withSession}=await import("../../../packages/engine/sessions.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-first-draft-"));
  const workspace=path.join(root,"Harbor"), home=path.join(root,"home");
  const desktop=path.join(home,"desktop"), profile=path.join(home,"provider.json");
  const title="Review these release checks.", other="Review these separate changes.";
  const raw=Array.from({length:18},(_,i)=>"release check "+(i+1)).join("\r\n");
  const file=path.join(workspace,"release.txt"), attachmentText="Candidate build verified.";
  const reply="I reviewed the release checks.", requests=[];
  const provider=http.createServer(async(req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    const request=JSON.parse(body);
    requests.push(request);
    if (request.stream) {
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.end("data: "+JSON.stringify({choices:[{delta:{content:reply}}]})+"\n\ndata: [DONE]\n\n");
    } else {
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({choices:[{message:{role:"assistant",content:reply},finish_reason:"stop"}]}));
    }
  });
  let app;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace}));
    await fs.writeFile(file,attachmentText);
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+provider.address().port+"/v1"},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    const launch=()=>launchCandidate({executablePath,env,timeout:30000});
    app=await launch();
    let page=await app.firstWindow();
    await page.locator("#modelList [data-model=fixture]").waitFor({state:"attached",timeout:12000});
    await page.locator("#prompt").fill(other);
    const peer=await openTab(app,()=>page.locator("#newConversationTab").click()).catch(async error=>{
      throw Error("Could not open the secondary tab: "+(await page.locator("body").innerText()).slice(0,2400),{cause:error});
    });
    const prompt=peer.locator("#prompt"),dialog=peer.locator("#closeConversationTabDialog");
    const tab=label=>peer.getByRole("tab",{name:label+" · Unsent draft",exact:true});
    await tab(other).waitFor();
    await prompt.fill("Compare berth plans.\nUse the second worksheet.");
    await tab("Compare berth plans.").waitFor();
    await prompt.fill("");
    await peer.getByRole("tab",{name:"New conversation",exact:true}).waitFor();
    await prompt.fill(title+"\n");
    await tab(title).waitFor();
    const active=target=>target.waitForFunction(()=>{
      const {active,current}=document.getElementById("openConversationTabs").dataset;
      return active===current;
    });
    // A focused draft tab can have a passive tooltip open.
    await tab(title).press("Control+Tab");
    await active(page);
    await page.locator("#prompt").press("Control+Shift+Tab");
    await active(peer);
    await prompt.press("Control+Shift+a");
    const choices=peer.locator("#tabChoices");
    assert.equal(await choices.locator(".tab-location").count(),1);
    assert.deepEqual(await choices.locator(".tab-group-title").allTextContents(),["Review these"]);
    assert.deepEqual(await choices.locator(".tab-choice-row strong").allTextContents(),["separate changes.","release checks."]);
    assert.equal(await choices.locator(".side-status-icon[data-status=draft]").count(),2);
    assert.ok((await choices.locator(".tab-choice-row small").allTextContents()).every(text=>
      (text.match(/draft/gi) || []).length===1),"Show each unsent draft once");
    assert.equal(await peer.locator("#tabChoicePath").textContent(),workspace);
    await peer.locator("#tabQuery").fill("these separate draft");
    assert.equal(await peer.locator("#tabChoices li").count(),1);
    assert.equal(await choices.locator(".tab-choice-row strong").textContent(),other);
    assert.equal(await choices.locator(".tab-location").count(),1);
    await peer.locator("#tabQuery").press("Enter");
    await active(page);
    assert.equal(await page.locator("#prompt").inputValue(),other);
    await page.locator("#switchConversationTab").click();
    await page.locator("#tabChoices").getByRole("option",{name:title+" · Unsent draft"}).click();
    await active(peer);
    assert.equal(await prompt.inputValue(),title+"\n");
    await prompt.evaluate((element,text)=>{
      element.setSelectionRange(element.value.length,element.value.length);
      const data=new DataTransfer();
      data.setData("text/plain",text);
      element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    },raw);
    await peer.locator("#pastedText summary").waitFor();
    await prompt.press("Control+End");
    await peer.keyboard.insertText(" Review the results.");
    if (!await peer.locator("#attach").isVisible()) await peer.locator("#attachToggle").click();
    await app.evaluate(({dialog},file)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:[file]};
      };
    },file);
    await peer.locator("#attach").click();
    await peer.getByRole("button",{name:"Preview release.txt"}).waitFor();
    const display=await prompt.inputValue();
    // Both composers have the same workspace + ".new" key but different stores.
    const browse=async (target,includeTabs=false)=>{
      await target.locator("#draftsToggle").click();
      const rows=target.locator("#draftsList > li");
      await rows.first().waitFor();
      assert.equal(await target.locator("#draftsTabs").inputValue(),includeTabs ? "all" : "current");
      if (!includeTabs) {
        assert.equal(await rows.count(),1,"Other tabs are private until explicitly included");
        await target.locator("#draftsQuery").fill("no matching draft");
        await target.locator("#draftsSearchTabs").click();
        await target.locator("#draftsQuery").fill("");
      }
      await rows.nth(1).waitFor();
      assert.equal(await rows.count(),2);
      return rows;
    };
    const privateRows=await browse(peer);
    await privateRows.filter({hasText:other}).locator("button").first().click();
    await active(page);
    assert.equal(await page.locator("#prompt").inputValue(),other);
    assert.equal(await page.locator("#attachment").textContent(),"");
    const mainRows=await browse(page,true);
    await page.locator("#draftsQuery").fill("release.txt");
    assert.equal(await mainRows.count(),1);
    await mainRows.locator(".draft-preview").click();
    assert.ok((await page.locator("#draftPreviewText").innerText()).includes(title));
    assert.match(await page.locator("#draftPreviewFiles").innerText(),/release\.txt/);
    await page.locator("#draftPreviewNeedle").fill("Review");
    await page.locator("#draftPreviewNext").click();
    await page.locator("#draftResume").click();
    await active(peer);
    assert.equal(await prompt.inputValue(),display);
    await peer.waitForFunction(()=>{
      const field=document.getElementById("prompt");
      return field.selectionEnd>field.selectionStart;
    });
    const at=display.lastIndexOf("Review");
    assert.deepEqual(await prompt.evaluate(node=>[node.selectionStart,node.selectionEnd]),[at,at+"Review".length],
      "Resuming the second match after a folded log must skip the identical first match");
    await peer.locator("#pastedText summary").waitFor();
    await peer.getByRole("button",{name:"Preview release.txt"}).waitFor();
    assert.equal(requests.length,0);
    console.log("All open tabs kept same-key drafts separate and resumed the right composer with its paste and file.");
    const dismiss=peer.getByRole("button",{name:"Close conversation tab",exact:true});
    await dismiss.click();
    await dialog.getByRole("button",{name:"Keep editing"}).click();
    assert.equal(await prompt.inputValue(),display);
    await dismiss.click();
    await app.evaluate(()=>{
      const fs=process.getBuiltinModule("node:fs/promises"),rename=fs.rename;
      fs.rename=async function(source,target) {
        if (String(target).endsWith("items.json") && String(target).includes("draft-attachments")) {
          fs.rename=rename;
          throw Error("First draft storage unavailable");
        }
        return rename.call(this,source,target);
      };
    });
    const save=dialog.getByRole("button",{name:"Save draft and close"});
    await save.click();
    await dialog.getByText("First draft storage unavailable").waitFor();
    assert.equal(await prompt.inputValue(),display);
    assert.deepEqual(await listSessions(home,workspace),[]);
    await clickAndWaitForTabClose(peer,save);
    const [session]=await listSessions(home,workspace);
    assert.equal(session.title,title);
    assert.equal(session.firstDraft,true);
    const row='#sideSessionList button[data-session-id="'+session.sessionId+'"]';
    await page.locator(row).locator('[data-status="draft"]').waitFor();
    assert.equal(await page.locator("#prompt").inputValue(),other);
    await page.locator("#switchConversationTab").click();
    const restored=await openTab(app,()=>page.getByRole("button",{name:"Reopen closed chat",exact:true}).click());
    await restored.getByRole("button",{name:"Preview release.txt"}).waitFor();
    await restored.locator("#pastedText summary").waitFor();
    assert.equal(await restored.locator("#prompt").inputValue(),display);
    assert.equal(await restored.locator("#sessions").inputValue(),session.sessionId);
    await restored.getByRole("button",{name:"Close conversation tab",exact:true}).click();
    await clickAndWaitForTabClose(restored,restored.getByRole("button",{name:"Save draft and close"}));
    assert.equal(requests.length,0);
    await app.close();
    app=await launch();
    page=await app.firstWindow();
    await page.locator(row).locator('[data-status="draft"]').waitFor();
    await page.locator(row).click();
    await page.locator("#pastedText summary").waitFor();
    assert.equal(await page.locator("#prompt").inputValue(),display);
    await page.locator("#pastedText summary").click();
    assert.equal((await page.locator("#pastedText pre").innerText()).replaceAll("\r\n","\n"),raw.replaceAll("\r\n","\n"));
    await page.getByRole("button",{name:"Preview release.txt"}).click();
    await page.getByText(attachmentText,{exact:true}).waitFor();
    await page.locator("#closeAttachments").click();
    assert.equal(requests.length,0,"Saving and reopening the first draft must not submit a provider request");
    await page.locator("#send").click();
    await page.locator("#chat").getByText(reply,{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#cancel").disabled);
    const sessions=await listSessions(home,workspace);
    assert.equal(sessions.length,1);
    assert.equal(sessions[0].sessionId,session.sessionId);
    assert.equal(sessions[0].firstDraft,undefined);
    await withSession(home,workspace,session.sessionId,async record=>{
      assert.equal(record.messages.filter(message=>message.role==="user").length,1);
    });
    async function saveAnother(text,attach=false) {
      const tab=await openTab(app,()=>page.locator("#newConversationTab").click());
      await tab.locator("#prompt").fill(text);
      if (attach) {
        if (!await tab.locator("#attach").isVisible()) await tab.locator("#attachToggle").click();
        await app.evaluate(({dialog},file)=>{
          const original=dialog.showOpenDialog;
          dialog.showOpenDialog=async()=>{
            dialog.showOpenDialog=original;
            return {canceled:false,filePaths:[file]};
          };
        },file);
        await tab.locator("#attach").click();
        await tab.getByRole("button",{name:"Preview release.txt"}).waitFor();
      }
      await tab.getByRole("button",{name:"Close conversation tab",exact:true}).click();
      await clickAndWaitForTabClose(tab,tab.getByRole("button",{name:"Save draft and close"}));
      const button=page.locator("#sideSessionList button[data-session-id]").filter({hasText:text});
      await button.locator('[data-status="draft"]').waitFor();
      return '#sideSessionList button[data-session-id="'+(await button.getAttribute("data-session-id"))+'"]';
    }
    const discardRow=await saveAnother("Discard this first draft.");
    const reopened=await openTab(app,()=>page.locator("#newConversationTab").click());
    await reopened.locator(discardRow).click();
    await reopened.waitForFunction(()=>document.querySelector("#prompt").value==="Discard this first draft.");
    await reopened.getByRole("button",{name:"Close conversation tab",exact:true}).click();
    await clickAndWaitForTabClose(reopened,reopened.getByRole("button",{name:"Discard and close"}));
    await page.locator(discardRow).waitFor({state:"detached"});
    await page.waitForFunction(()=>document.querySelector("#reopenConversationTab").hidden);
    const clearRow=await saveAnother("Clear this first draft.",true);
    await page.locator(clearRow).click();
    await page.getByRole("button",{name:"Preview release.txt"}).waitFor();
    // Opening via Chats consumed the saved composer. Reopen should focus
    // the same tab, not create a second copy of this draft.
    await page.keyboard.press("Control+Shift+t");
    await page.waitForFunction(()=>document.querySelector("#reopenConversationTab").hidden);
    assert.equal(await page.locator('#openConversationTabs [role="tab"]').count(),1);
    assert.equal(await page.locator("#prompt").inputValue(),"Clear this first draft.");
    await page.locator("#prompt").fill("");
    await page.locator(clearRow).locator('[data-status="draft"]').waitFor();
    const activeTab=page.locator('#openConversationTabs [role="tab"][aria-selected="true"]');
    assert.match(await activeTab.getAttribute("aria-label"),/Unsent draft/);
    await page.getByRole("button",{name:"Remove release.txt"}).click();
    await page.waitForFunction(()=>!document.querySelector('#openConversationTabs [aria-selected="true"]').title.includes("Unsent draft"));
    await page.locator(clearRow).waitFor({state:"detached"});
    await page.locator("#prompt").fill("I am still writing.");
    await page.locator(clearRow).locator('[data-status="draft"]').waitFor();
    await page.locator("#prompt").fill("");
    await page.locator(clearRow).waitFor({state:"detached"});
    await page.locator(row).click();
    assert.deepEqual((await listSessions(home,workspace)).map(record=>record.sessionId),[session.sessionId]);
    console.log("The first secondary-tab draft survived a failed save and restart, restored its folded paste and attachment, and sent once. Discarding a reopened draft removed its row. Clearing the main composer retained the row until the last attachment was removed and refilling restored it.");
  } finally {
    if (app) await app.close();
    if (provider.listening) await new Promise(resolve=>provider.close(resolve));
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
