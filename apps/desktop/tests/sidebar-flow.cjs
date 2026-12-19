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

module.exports = async function verifySidebar(app,page,workspace) {
  const history=page.locator("[data-session-id]");
  assert.equal(await history.count(),1);
  const recent = page.getByRole("heading", { name:"Recent", exact:true });
  const create = page.getByRole("button", { name:"New conversation", exact:true });
  const recentBox = await recent.boundingBox(), createBox = await create.boundingBox();
  assert(recentBox && createBox && recentBox.x < createBox.x &&
    recentBox.y + recentBox.height >= createBox.y && createBox.y + createBox.height >= recentBox.y);
  assert.equal(await page.locator("#sideSessionFilter").isVisible(),false);
  await page.getByRole("button", { name:"Filter conversations" }).click();
  assert.equal(await page.locator("#sideSessionFilter").evaluate(input=>input===document.activeElement),true);
  await page.locator("#sideSessionFilter").fill("no matching conversation");
  assert.equal(await history.filter({visible:true}).count(),0);
  await page.locator("#sideSessionFilter").fill("hello");
  await history.getByText("hello",{exact:true}).waitFor();
  await page.locator("#sideSessionFilter").press("Escape");
  assert.equal(await page.locator("#sideFilterToggle").getAttribute("aria-expanded"),"false");
  assert.equal(await page.locator("#sideFilterToggle").evaluate(button=>button===document.activeElement),true);
  const peerOpened=app.waitForEvent("window");
  await page.locator("#parallel").click();
  const peer=await peerOpened;
  try {
    await peer.locator("#modelList [data-model=sample]").waitFor({state:"attached"});
    await peer.locator("#prompt").fill("A second workspace conversation");
    await peer.locator("#send").click();
    await page.locator("[data-session-id]").filter({hasText:"A second workspace conversation"}).waitFor();
    assert.equal(await page.locator("#chat article").first().locator(".turn-body").textContent(),"hello");
  } finally {await peer.close();}

  await fs.mkdir(path.join(workspace,"src"));
  const code="export const sidebarFixture = 42;";
  await fs.writeFile(path.join(workspace,"src","example.js"),code);
  await page.locator("#sideFiles").click();
  await page.locator('#sideTree [data-path="src"]').click();
  await page.locator('#sideTree [data-path="src/example.js"]').click();
  await page.waitForFunction(expected=>document.querySelector("#sideFilePreview").textContent===expected,code);

  const visits=[];
  const server=http.createServer((req,res)=>{
    visits.push(req.url);
    res.writeHead(200,{"content-type":"text/html","cache-control":"no-store"}).end(
      "<title>"+(req.url==="/first"?"First":"Second")+"</title><p>Documentation</p>");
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
    await page.locator("#sideAddress").fill(base+"/first");
    await page.locator("#sideGo").click();
    await eventually(async()=> (await webPage(base+"/first"))?.title==="First");
    assert.deepEqual(await webPage(base+"/first"),{title:"First",bridge:"undefined",node:"undefined"});
    assert.equal(await attached(),1);
    await page.locator("#sideAddress").fill(base+"/second");
    await page.locator("#sideAddress").press("Enter");
    await eventually(async()=> (await webPage(base+"/second"))?.title==="Second");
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
    await page.locator("#toolsToggle").click();
    await page.locator("#report").click();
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
    const size=await app.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0], previous=win.getContentSize();
      win.setContentSize(540,600);
      return previous;
    });
    await page.waitForFunction(()=>document.querySelector("#sideToggle").getAttribute("aria-expanded")==="false");
    await page.locator("#sideToggle").press("Enter");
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
