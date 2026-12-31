const {projectAction} = require("./project-actions.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {createProject,projectHome} = require("../projects.cjs");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyConversationFiling(executablePath) {
  const {insertImportedSession,organizeSession,preferenceStem} = await import("../../../packages/engine/sessions.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-filing-"));
  const home = path.join(root,"home"), desktop = path.join(home,"desktop");
  const folder = path.join(root,"calibration"), other = path.join(root,"delivery");
  const owner = createProject("Research",[folder]), destination = createProject("Delivery",[other]);
  const profile = path.join(root,"profile.json"), title = "Review the calibration";
  const env = {...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  async function launch() {
    if (app) await app.close();
    app = await launchCandidate({executablePath,env,timeout:30000});
    const page = await app.firstWindow();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1180,720));
    await page.locator("#modelList [data-model=fixture]").waitFor({state:"attached"});
    return page;
  }
  try {
    await Promise.all([fs.mkdir(desktop,{recursive:true}),fs.mkdir(folder),fs.mkdir(other)]);
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({projects:[owner,destination],
      projectId:destination.id,workspace:other}));
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:8080/v1"},
      models:[{id:"fixture"}],profiles:[{id:"default",pool:["fixture"],rules:[]}],defaultProfile:"default"}));
    const {sessionId} = await insertImportedSession(projectHome(home,owner),folder,"calibration",
      {title,messages:[{role:"user",content:title}],ledger:[]});
    const otherTitle = "Prepare delivery notes";
    await insertImportedSession(projectHome(home,destination),other,"delivery",
      {title:otherTitle,messages:[{role:"user",content:otherTitle}],ledger:[]});
    const archived = await insertImportedSession(projectHome(home,destination),other,"handoff",
      {title:"Archived handoff",messages:[{role:"user",content:"The handoff is complete."}],ledger:[]});
    await organizeSession(projectHome(home,destination),other,{sessionId:archived.sessionId,action:"archive"});
    const stem = await preferenceStem(projectHome(home,owner),folder,sessionId);
    const damaged = path.join(path.dirname(stem),"abcdef01-0000-4000-8000-000000000001.json");
    const zeros = Buffer.alloc(171999);
    await fs.writeFile(damaged,zeros);
    await exerciseFiling(await launch(),{title,otherTitle,sessionId,owner,destination,relaunch:launch});
    assert.deepEqual(await fs.readFile(damaged),zeros);
  } finally {
    await app?.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

async function exerciseFiling(page,{title,otherTitle,sessionId,owner,destination,relaunch}) {
  const sectionName = "Follow up this week";
  const projectRow = project => page.locator('#sideGroups [data-project="'+project.id+'"]').getByRole("button",{name:title,exact:true});
  const sectionRow = () => page.locator("#sideSections").getByRole("button",{name:title,exact:true});
  const inProject = page => page.locator('#projectChats button[data-chat="'+sessionId+'"]');
  const menu = () => page.locator("#sideRowMenu");
  async function action(row,name) {
    await row.click({button:"right"});
    await menu().getByRole("menuitem",{name,exact:true}).click();
  }
  async function move(row,project) {
    await action(row,"Move");
    assert.deepEqual(await menu().locator(".side-destination-heading").allTextContents(),["Projects","Custom sections"]);
    await menu().getByRole("menuitemradio",{name:project.name,exact:true}).click();
    await projectRow(project).waitFor();
  }
  await page.locator("#sideConversations").click();
  await page.getByText("One saved conversation could not be read.",{exact:true}).waitFor();
  const sectionLibrary=page.locator("#sideLibrary");
  if (!await sectionLibrary.evaluate(node=>node.open)) await sectionLibrary.locator(":scope > summary").click();
  await page.getByRole("button",{name:"Create custom section"}).click();
  await page.getByLabel("Section name",{exact:true}).fill("Release queue");
  await page.locator("#sideNameSave").click();
  const recent = () => page.locator("#sideRecentChats");
  const library=page.locator("#sideLibrary");
  if (!await library.evaluate(node=>node.open)) await library.locator(":scope > summary").click();
  await page.locator("#sideRecents summary").click();
  const recentChat = name => recent().getByRole("button",{name,exact:true});
  await recentChat(otherTitle).waitFor();
  assert.deepEqual(await recent().locator(".side-title").allTextContents(),[otherTitle,title]);
  assert.match(await recentChat(title).getAttribute("aria-description"),/Research/);
  await action(recentChat(otherTitle),"Pin");
  await page.locator("#sidePins").getByRole("button",{name:otherTitle,exact:true}).waitFor();
  await recentChat(otherTitle).waitFor({state:"detached"});
  await action(recentChat(title),"Move");
  await menu().getByRole("menuitemradio",{name:"Release queue",exact:true}).click();
  await sectionRow().waitFor();
  await action(sectionRow(),"Move");
  await menu().getByRole("menuitemradio",{name:"No section",exact:true}).click();
  await page.locator("#sideRecents summary").click();
  await move(projectRow(owner),destination);
  assert.equal(await projectRow(owner).count(),0);
  await action(projectRow(destination),"Move");
  await menu().getByRole("menuitem",{name:"New section…",exact:true}).click();
  await page.getByLabel("Section name",{exact:true}).fill(sectionName);
  await page.locator("#sideNameSave").click();
  await sectionRow().waitFor();
  await page.locator("#sideToggle[aria-expanded=true]").click();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox",{name:"Find a project or saved chat"}).fill(sectionName);
  await page.locator('#workspaceJumpList [role=option]').filter({hasText:"Custom section"}).click();
  await page.locator("#sideSections button:focus").filter({hasText:sectionName}).waitFor();
  await sectionRow().waitFor();
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  await page.locator("#workspaceFilters summary").click();
  await page.getByRole("button",{name:"Waiting for my approval",exact:true}).click();
  await page.locator("#workspaceFilterEmpty").waitFor();
  await page.locator("#workspaceFilterBack").click();
  await page.locator("#workspaceFilterCreate").click();
  await page.locator("#workspaceFilterProject").selectOption(destination.id);
  assert.equal(await page.locator("#workspaceFilterName").inputValue(),"Unread in Delivery");
  await page.getByRole("button",{name:"Save filter",exact:true}).click();
  const filteredChat = () => page.locator("#workspaceFilterChats").getByRole("button",{name:title,exact:true});
  await filteredChat().waitFor();
  page = await relaunch();
  await page.locator("#sideConversations").click();
  await page.getByRole("button",{name:"Unread in Delivery",exact:true}).click();
  await action(filteredChat(),"Mark as read");
  await page.locator("#workspaceFilterEmpty").waitFor();
  await page.locator("#workspaceFilterBack").click();
  await page.getByLabel("Actions for filter Unread in Delivery").click();
  await page.getByRole("button",{name:"Delete filter Unread in Delivery",exact:true}).click();
  await page.getByRole("button",{name:"Unread in Delivery",exact:true}).waitFor({state:"detached"});
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  await page.getByRole("button",{name:"Remove empty section Release queue",exact:true}).click();
  await page.locator('[data-section="Release queue"]').waitFor({state:"detached"});
  await action(sectionRow(),"Mark as read");
  await sectionRow().and(page.locator(":not([data-unread])")).waitFor();
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  const unread = page.locator("#sideUnreadFilter");
  await unread.filter({hasText:"Unread 1"}).click();
  assert.match(await sectionRow().getAttribute("aria-description"),/Marked unread/);
  await page.locator("#sideNextUnread").click();
  await page.waitForFunction(({id,name})=>document.querySelector("#sessions").value===id &&
    document.querySelector("#activeProjectName").textContent===name,{id:sessionId,name:owner.name});
  await page.locator("#sideUnreadEmpty").waitFor();
  await unread.click();
  await sectionRow().waitFor();
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  await projectAction(page,"search",destination.name);
  await inProject(page).waitFor();
  await page.locator("#projectChatSearch").fill(title);
  const hit = inProject(page).and(page.locator(".project-repeated-title"));
  await hit.waitFor();
  assert.match(await hit.innerText(),/^(Turn|Message) 1 · You$/);
  assert.ok((await hit.getAttribute("aria-label")).endsWith(title));
  assert.ok(await inProject(page).first().locator("mark").first().isVisible());
  assert.equal(await page.locator("#projectChats li").count(),1);
  assert.equal(await inProject(page).count(),2);
  assert.equal(await inProject(page).first().locator(".project-match-count").innerText(),"1 title · 1 message hit");
  assert.equal(await hit.locator(".project-match-count").count(),0);
  await hit.click();
  await page.waitForFunction(({id,name})=>document.querySelector("#sessions").value === id &&
    document.querySelector("#activeProjectName").textContent === name,{id:sessionId,name:owner.name});
  const position=page.locator("#chatSearchPosition");
  await position.getByText("Result 2 of 2",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Previous search match",exact:true}).click();
  await position.getByText("Result 1 of 2",{exact:true}).waitFor();
  await page.locator("#chatSearchWithin").filter({hasText:"Title"}).waitFor();
  assert.ok(await page.locator("#chatQuoteHit").isHidden());
  await page.getByRole("button",{name:"Next search match",exact:true}).click();
  await position.getByText("Result 2 of 2",{exact:true}).waitFor();
  await page.locator("#chatQuoteHit").waitFor();
  await page.locator("#backToChatSearch").click();
  await page.locator("#projectChats button[data-chat].project-repeated-title:focus").waitFor();
  assert.equal(await page.locator("#projectChatSearch").inputValue(),title);
  assert.equal(await page.locator("#projectDetailTitle").innerText(),destination.name);
  assert.equal(await page.locator("#projectSearchTab").getAttribute("aria-selected"),"true");
  await page.locator("#sideConversations").click();
  await sectionRow().and(page.locator(":not([data-unread])")).waitFor();
  await action(sectionRow(),"Move");
  await menu().getByRole("menuitemradio",{name:"No section",exact:true}).click();
  await projectRow(destination).waitFor();
  await move(projectRow(destination),owner);
  await projectAction(page,"search",destination.name);
  await page.locator("#projectChatSearch").fill(title);
  await page.locator("#projectChatStatus").getByText("No matching active conversations in this project.",{exact:true}).waitFor();
  assert.equal(await inProject(page).count(),0);
  await page.locator("#sideConversations").click();
  await page.locator("#sideToggle[aria-expanded=true]").click();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox",{name:"Find a project or saved chat"});
  await page.locator("#workspaceJumpList [aria-selected=true]").waitFor();
  const baseline=(await input.boundingBox()).y;
  await input.fill("no-such-workspace-xx");
  assert.equal(await page.locator("#workspaceJumpList li").count(),0);
  assert.equal((await input.boundingBox()).y,baseline);
  await input.fill("Delivery");
  assert.equal((await input.boundingBox()).y,baseline);
  await page.locator("#workspaceJumpList [aria-selected=true]").filter({hasText:"Project"}).waitFor();
  const firstTitle=page.locator("#workspaceJumpList li:first-child strong");
  const firstTop=(await firstTitle.boundingBox()).y;
  await input.fill("Archived handoff");
  assert.equal((await firstTitle.boundingBox()).y,firstTop);
  const disclosure=page.locator("#workspaceJumpLocation summary");
  const fullPath=page.locator("#workspaceJumpLocation details > div");
  assert.equal(await fullPath.isVisible(),false);
  await disclosure.click();
  assert.equal(await fullPath.isVisible(),true);
  assert.equal(path.basename(await fullPath.innerText()),"delivery");
  await disclosure.click();
  assert.equal((await firstTitle.boundingBox()).y,firstTop);
  await input.fill("Delivery");
  assert.equal(await page.locator("#workspaceJumpList [aria-selected=true] strong mark").innerText(),"Delivery");
  assert.notEqual(await page.locator("#workspaceJumpList [aria-selected=true] strong mark").evaluate(
    mark=>getComputedStyle(mark).backgroundColor),"rgba(0, 0, 0, 0)");
  await input.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#activeProjectName").textContent === "Delivery");
  await page.keyboard.press("Control+k");
  await input.fill("Research");
  await page.getByRole("option",{name:new RegExp(title)}).waitFor();
  await input.press("ArrowDown");
  await page.locator("#workspaceJumpList [aria-selected=true]").filter({hasText:title}).waitFor();
  await input.press("Enter");
  await page.waitForFunction(id=>document.querySelector("#sessions").value === id,sessionId);
  await page.keyboard.press("Control+k");
  await input.fill("Archived handoff");
  await page.getByRole("option",{name:/Archived handoff.*Archived chat/}).waitFor();
  await input.press("Enter");
  await page.locator("#archiveReaderMessages").getByText("The handoff is complete.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Close archived conversation"}).click();
  console.log("Conversation filing, live saved filters, persistence and keyboard project/chat navigation passed.");
}
