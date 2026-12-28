const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");
const {openTab,focusTab} = require("./conversation-tab.cjs");

module.exports = async function verifyBackgroundTabs(executablePath) {
  const {withSession,listSessions,acknowledgeAttention} = await import("../../../packages/engine/sessions.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-background-tabs-"));
  const workspace = path.join(root,"Harbor"), home = path.join(root,"home"), desktop = path.join(home,"desktop");
  let app;
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    const ids = {};
    for (const title of ["Schedule","Invoice","Review notes","Equipment","Tide tables","Pier survey"]) {
      ids[title] = await withSession(home,workspace,null,async(session,_dir,save)=>{
        session.title = title;
        session.outcome = "complete";
        session.messages = [{role:"user",content:"Check "+title},{role:"assistant",content:"Ready."}];
        await save();
        return session.sessionId;
      });
    }
    for (const row of await listSessions(home,workspace,undefined,true))
      if (row.title !== "Review notes") await acknowledgeAttention(home,workspace,{...row,action:"reviewed"});
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace,selectedSessions:{[workspace]:ids.Schedule}}));
    const profile = path.join(home,"profile.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1",stream:false},
      models:[{id:"sample",priceTier:"free"}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard"}));
    const env = {...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchCandidate({executablePath,env});
    const page = await app.firstWindow();
    const selected = (tab,id)=>tab.waitForFunction(id=>document.getElementById("sessions").value===id,id);
    await selected(page,ids.Schedule);
    async function add(id) {
      const peer = await openTab(app,()=>page.locator("#newConversationTab").click());
      await peer.locator('#sideSessionList button[data-session-id="'+id+'"]').click();
      await selected(peer,id);
      await focusTab(app,page);
      return peer;
    }
    const invoice = await add(ids.Invoice);
    const prompt = page.locator("#prompt");
    await prompt.fill("Preserve the current draft.");
    await page.getByRole("tab",{name:/^Invoice/}).hover();
    await Promise.all([invoice.waitForEvent("close"),page.getByRole("button",{name:"Close background tab: Invoice"}).click()]);
    assert.ok(await prompt.evaluate(node=>document.activeElement===node),"Close keeps focus in the current composer");
    await page.waitForFunction(()=>!document.getElementById("reopenConversationTab").hidden);
    const reopened = await openTab(app,()=>page.keyboard.press("Control+Shift+t"));
    await selected(reopened,ids.Invoice);
    await focusTab(app,page);
    await page.keyboard.press("Control+Shift+a");
    const query = page.locator("#tabQuery");
    await query.fill("Invoice");
    await query.press("Home");
    await query.press("Control+Delete");
    assert.equal(await query.inputValue(),"");
    assert.ok(!reopened.isClosed());
    await query.fill("Invoice");
    assert.match(await page.locator("#tabMatchSummary").textContent(),/^1 of 2 open/);
    await Promise.all([reopened.waitForEvent("close"),query.press("Control+Shift+Delete")]);
    await page.locator("#tabChoices [data-closed]").waitFor();
    // Escape in a nonempty search field clears the filter before dismissing the dialog.
    await page.getByRole("button",{name:"Close tab search"}).click();
    await page.locator("#tabSwitcher").waitFor({state:"hidden"});

    await add(ids["Review notes"]);
    const equipment = await add(ids.Equipment);
    await focusTab(app,equipment);
    await equipment.locator("#prompt").fill("Spare gauges");
    await focusTab(app,page);
    const tide = await add(ids["Tide tables"]), survey = await add(ids["Pier survey"]);
    for (const title of ["Tide tables","Pier survey"])
      await page.getByRole("tab",{name:title+" · Reviewed",exact:true}).waitFor();
    await page.getByRole("tab",{name:/^Equipment .*Unsent draft/}).waitFor();
    await page.locator("#switchConversationTab").click();
    await query.fill("Review notes");
    assert.ok(await page.locator("#closeFinishedTabs").isDisabled());
    assert.ok(await page.locator("#closeFinishedTabs").isHidden());
    assert.match(await page.locator("#closeFinishedTabs").textContent(),/\(0\)/);
    await page.locator("#reviewMatchedTabs").click();
    await page.locator("#sideAttentionRows .attention-open").filter({hasText:"Review notes"}).waitFor();
    assert.equal(await page.locator("#sideAttentionFilter").inputValue(),"tabs");
    await page.locator("#sideAllChatsFilter").click();
    await page.locator("#switchConversationTab").click();
    await query.fill("Pier survey");
    assert.match(await page.locator("#closeFinishedTabs").textContent(),/\(1\)/);
    await page.locator("#closeFinishedTabs").click();
    const selectable=page.locator("#finishedTabsList input");
    assert.equal(await selectable.count(),1);
    await selectable.uncheck();
    assert.ok(await page.locator("#confirmCloseFinishedTabs").isDisabled());
    await page.keyboard.press("Escape");
    await query.fill("");
    await page.locator("#closeFinishedTabs").click();
    const closing = page.locator("#finishedTabsList [data-closing]");
    await closing.nth(1).waitFor();
    assert.deepEqual(await closing.locator(".finished-title").evaluateAll(rows=>rows.map(row=>row.firstChild.textContent)),["Tide tables","Pier survey"]);
    for (const [title,reason] of [["Schedule","Current tab"],["Review notes","Needs review"],["Equipment","Unsent draft"]])
      assert.equal(await page.locator("#finishedTabsList li").filter({hasText:title}).locator(":scope > small").textContent(),"Keep · "+reason);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#openConversationTabs [role=tab]").count(),5);
    await page.locator("#closeFinishedTabs").click();
    await Promise.all([tide.waitForEvent("close"),survey.waitForEvent("close"),page.locator("#confirmCloseFinishedTabs").click()]);
    await page.locator("#tabChoices [data-closed]").nth(2).waitFor();
    assert.equal(await page.locator("#openConversationTabs [role=tab]").count(),3);
    assert.equal(await prompt.inputValue(),"Preserve the current draft.");
    await query.press("Escape");
    const restored = await openTab(app,()=>page.keyboard.press("Control+Shift+t"));
    await selected(restored,ids["Pier survey"]);
    await focusTab(app,equipment);
    assert.equal(await equipment.locator("#prompt").inputValue(),"Spare gauges");
    console.log("Background and keyboard closes kept focus. Preview protected current, draft and unreviewed tabs, and bulk closes were reversible.");
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
