const openProjectSettings = require("./open-project-settings.cjs");
const {clickTool} = require("../../editor/tests/conversation-tools.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const captureCopy = require("./capture-copy.cjs");

module.exports = async function verifyProjects(app,page,home) {
  const first = path.join(home,"calibration"), second = path.join(home,"measurements"), extra = path.join(home,"drawings");
  await Promise.all([first,second,extra].map(folder => fs.mkdir(folder)));
  await fs.writeFile(path.join(second,"results.txt"),"Test fixture measurements");
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1180,720));
  await page.waitForFunction(() => innerWidth === 1180 && !document.body.classList.contains("side-collapsed"));
  const pane = page.locator("#sideProjectsPane");
  assert.equal(await pane.locator("#sideProjectActions").count(),1);
  assert.equal(await page.locator("#projectActions").count(),1,"The worktree action panel has a unique ID");
  assert.equal(await page.locator("#projectActions #projectActionName").count(),1);
  const chats = pane.locator("#projectChats");
  const folders = pane.locator("#projectFolders");
  const projects = pane.locator("#projectList");
  async function pickFolders(paths,action) {
    await app.evaluate(({dialog},paths) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async (_window,options) => {
        dialog.showOpenDialog = original;
        if (!options.properties.includes("openDirectory") || !options.properties.includes("multiSelections"))
          throw Error("Expected the project folder picker");
        return {canceled:paths.length === 0,filePaths:paths};
      };
    },paths);
    await action();
  }
  async function createProject(title,paths) {
    await page.locator("#sideAdd").click();
    await page.locator("#newProject").click();
    assert.equal(await page.locator("#newProjectChoose").isDisabled(),true);
    await page.getByLabel("Project name",{exact:true}).fill(title);
    await pickFolders(paths,() => page.locator("#newProjectChoose").click());
    await projects.locator('[aria-current="true"]').filter({hasText:title}).waitFor();
    await page.waitForFunction(title => document.querySelector("#activeProjectName").textContent === title,title);
  }
  async function send(text) {
    await page.locator("#prompt").fill(text);
    await page.locator("#send").click();
    await chats.getByText(text,{exact:true}).waitFor();
    await page.waitForFunction(() => document.querySelector("#cancel").disabled);
  }
  const design = "Cold bench", other = "Cali-bration";
  await openProjectSettings(page);
  await createProject("Draft bench",[first,second]);
  const projectLabel = page.locator("#activeProjectName");
  assert.ok(await projectLabel.evaluate(label=>[...label.children].every(part=>part.scrollWidth<=part.clientWidth+1)),
    "The breadcrumb uses available header space for the whole project name");
  const selectedProject=projects.locator('[aria-current="true"]');
  assert.equal(await selectedProject.locator("svg use").getAttribute("href"),"#cf-icon-projects");
  assert.equal(await page.locator("#sideAdd").innerText(),"+ Add");
  await page.locator("#sideAdd").press("Enter");
  await page.locator("#newSectionFromProjects").click();
  await page.locator("#sideNameDialog #sideNameCancel").click();
  await page.locator("#sideAdd:focus").waitFor();
  const addChat=pane.getByRole("button",{name:"New chat in calibration",exact:true});
  assert.equal(await addChat.locator("svg use").getAttribute("href"),"#cf-icon-new-chat");
  assert.equal(await projects.locator("[data-new-project-chat]").count(),0);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(800,560));
  await page.waitForFunction(()=>innerWidth===800 && innerHeight===560);
  assert.ok(await pane.evaluate(panel=>{
    const bounds=panel.getBoundingClientRect();
    return [...panel.querySelectorAll(".project-chat-actions button")].every(button=>{
      const box=button.getBoundingClientRect();
      return box.height>0 && box.top>=bounds.top && box.bottom<=bounds.bottom;
    });
  }),"Both project chat routes fit above the fold at 800 × 560");
  await page.locator('#projectJump [aria-controls="projectChatSearch"]').click();
  assert.ok(await page.locator("#projectChatSearch").evaluate(input=>document.activeElement===input &&
    input.getBoundingClientRect().top>=document.querySelector("#projectJump").getBoundingClientRect().bottom));
  await page.locator('#projectJump [aria-controls="projectFolders"]').click();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1180,720));
  await page.waitForFunction(()=>innerWidth===1180);
  assert.notEqual(await selectedProject.evaluate(node=>getComputedStyle(node).boxShadow),"none");
  assert.ok(await page.locator("#projectSearchFilters").isHidden());
  await page.locator("#projectFilterToggle").click();
  await page.getByLabel("Search location",{exact:true}).waitFor();
  await projects.getByRole("button",{name:"Rename project Draft bench",exact:true}).press("Enter");
  const rename = page.locator("#sideNameDialog");
  await rename.getByLabel("Project name").fill(" ");
  assert.ok(await rename.getByRole("button",{name:"Save"}).isDisabled());
  await rename.getByLabel("Project name").fill(design);
  await rename.getByLabel("Project name").press("Enter");
  await page.waitForFunction(title => document.querySelector("#activeProjectName").textContent === title,design);
  await page.waitForFunction(title => document.activeElement?.getAttribute("aria-label") === "Rename project "+title,design);
  // A queued close from New project must not take focus back from a project action.
  await page.locator("#sideAdd").click();
  await page.locator("#newProject").click();
  const focusAfterClose=await page.locator("#newProjectDialog").evaluate(async (dialog,title)=>{
    const closed=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    document.getElementById("newProjectCancel").click();
    const restored=document.activeElement.id;
    const rename=document.querySelector('#projectList button[aria-label="Rename project '+title+'"]');
    rename.focus();
    await closed;
    return [restored,document.activeElement?.getAttribute("aria-label")];
  },design);
  assert.deepEqual(focusAfterClose,["sideAdd","Rename project "+design]);
  assert.equal(JSON.parse(await fs.readFile(path.join(home,"desktop","settings.json"),"utf8")).projects[0].name,design);
  assert.equal(await folders.locator("button[data-key]").count(),2);
  const {projectHome} = require("../projects.cjs");
  const id = await projects.locator('[aria-current="true"]').getAttribute("data-key");
  const {privateActions} = await import("../../../packages/engine/private-state.js");
  const memory = privateActions({home,config:{},projectMemoryHome:projectHome(home,{id})});
  const projectNote = await memory.addMemory({workspace:first,scope:"project",text:"Shared bench procedures"});
  await folders.getByTitle(second,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  await page.locator("#location").filter({hasText:"measurements"}).waitFor();
  await page.locator("#settingsToggle").click();
  await page.locator('#settingsCategories [value="settingsFiles"]').click();
  const memoryPath=page.locator("#memoryWorkspace");
  assert.equal(await memoryPath.textContent(),second);
  assert.equal(await memoryPath.evaluate(node=>node.lastChild.textContent),path.sep+path.basename(second));
  await page.locator('[data-settings-file="workspace"]').focus();
  assert.equal(await memoryPath.innerText(),second);
  assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].getTitle()),
    ["CodeFactory " + require("../package.json").version,design,path.basename(second)].join(" — "));
  assert.equal(await page.locator("#memoryProject").innerText(),design);
  await page.locator('[data-settings-file="project"]').click();
  const projectPreview=page.locator("#settingsFileDialog");
  await projectPreview.locator("#openSettingsFileExternally").waitFor();
  assert.equal(await projectPreview.locator("#settingsFilePath").textContent(),
    await fs.realpath(path.join(projectHome(home,{id}),"memory","project.md")));
  assert.ok((await projectPreview.locator("#settingsFileContents").textContent()).includes(projectNote.text));
  await projectPreview.getByRole("button",{name:"Done"}).click();
  await page.locator("#closeSettings").click();
  await memory.removeMemory({workspace:second,scope:"project",id:projectNote.id});
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator('#sideTree [data-path="results.txt"]').click();
  await page.waitForFunction(() => document.querySelector("#sideFilePreview").value === "Test fixture measurements");
  await openProjectSettings(page);
  await pickFolders([extra],() => page.locator("#projectAddFolder").click());
  await folders.getByTitle(extra,{exact:true}).waitFor();
  await pane.getByRole("button",{name:"New chat in measurements",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector("#prompt").readOnly);
  await page.getByText("This chat can also read " + [first,extra].join(", "),{exact:true}).waitFor();
  await send("Review the measurements");
  await fs.writeFile(path.join(first,"calibration-reference.txt"),"Calibration reference");
  // Exercise an accelerator between clearing the transcript and delivering the new location and roots.
  const resumeScope = await app.evaluateHandle(({BrowserWindow})=>{
    const contents = BrowserWindow.getAllWindows()[0].webContents, send = contents.send;
    const queued = [];
    let hold = false;
    contents.send = function(channel,message,...args) {
      if (channel === "codefactory:response") {
        if (hold) { queued.push([channel,message,...args]); return; }
        if (message.type === "clear") hold = true;
      }
      return send.call(this,channel,message,...args);
    };
    return () => {
      contents.send = send;
      for (const args of queued) send.apply(contents,args);
    };
  });
  const quickInput = page.locator("#quickOpenInput");
  try {
    await folders.getByTitle(first,{exact:true}).click();
    await folders.locator('[aria-current="true"]').filter({hasText:"calibration"}).waitFor();
    await page.waitForFunction(() => !document.querySelector("#chat article"));
    await page.keyboard.press("Control+p");
    await page.locator("#quickOpenDialog[open]").waitFor();
    await page.getByText("Loading workspace…",{exact:true}).waitFor();
    assert.equal(await page.locator("#quickOpenResults [role=option]").count(),0);
    await quickInput.fill("calibration-reference");
  } finally {
    await resumeScope.evaluate(resume=>resume());
    await resumeScope.dispose();
  }
  await page.waitForFunction(()=>document.querySelector("#quickOpenRepository").options.length > 1);
  await page.locator("#quickOpenResults [data-path='calibration-reference.txt']").waitFor();
  assert.equal(await quickInput.inputValue(),"calibration-reference");
  assert.equal(await page.locator("#quickOpenResults [data-path='results.txt']").count(),0);
  await quickInput.press("Escape");
  await send("Review the calibration");
  assert.equal(await chats.locator("button[data-chat]").count(),2);
  const calibrationId = await chats.locator("button[data-chat]").filter({hasText:"Review the calibration"}).getAttribute("data-chat");
  const chooser = page.getByRole("button",{name:"Choose workspace",exact:true});
  const checkedFolder = page.locator('#recentWorkspaces [aria-current="true"]');
  await page.locator("#prompt").fill("Keep this calibration note");
  await chooser.click();
  assert.equal(await checkedFolder.getAttribute("title"),first);
  assert.ok((await checkedFolder.innerText()).includes(design));
  await checkedFolder.press("Enter");
  await page.locator("#workspaceMenu").waitFor({state:"hidden"});
  await chooser.click();
  await page.getByRole("button",{name:"Open calibration without a project",exact:true}).waitFor();
  assert.equal(await page.locator("#sessions").inputValue(),calibrationId);
  assert.equal(await page.locator("#prompt").inputValue(),"Keep this calibration note");
  await page.getByRole("button",{name:"Open calibration without a project",exact:true}).press("Enter");
  await page.locator("#activeProjectName").waitFor({state:"hidden"});
  await page.waitForFunction(()=>!document.getElementById("prompt").value);
  assert.equal(await chooser.getAttribute("title"),first);
  assert.notEqual(await page.locator("#sessions").inputValue(),calibrationId);
  await projects.getByRole("button",{name:design,exact:true}).click();
  await chats.getByText("Review the calibration",{exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("prompt").value==="Keep this calibration note");
  await page.locator("#prompt").fill("");
  console.log("The checked folder preserved its project, chat and draft. Opening the folder without a project was explicit and reversible.");
  const measurements = chats.getByRole("button",{name:"Actions for Review the measurements",exact:true});
  await measurements.press("Enter");
  await page.getByRole("menuitem",{name:"Pin",exact:true}).press("Enter");
  await chats.locator("li:first-child [data-chat]").filter({hasText:"Review the measurements"}).locator(".side-chat-pin").waitFor();
  await measurements.press("Enter");
  await page.getByRole("menuitem",{name:"Unpin",exact:true}).press("Enter");
  await chats.locator("li:first-child [data-chat]").filter({hasText:"Review the calibration"}).waitFor();
  await measurements.press("Enter");
  await page.getByRole("menuitem",{name:"Copy",exact:true}).press("Enter");
  const copied = await captureCopy(app,async()=>{
    await page.getByRole("menuitem",{name:"Conversation as Markdown",exact:true}).press("Enter");
    await page.locator("#projectChatActionStatus").getByText("Copied conversation as Markdown.").waitFor();
  });
  assert.match(copied,/## User\n\nReview the measurements/);
  assert.match(copied,/## Assistant\n\n/);
  assert.ok(!copied.includes("Review the calibration"));
  await measurements.press("Enter");
  await page.getByRole("menuitem",{name:"Rename",exact:true}).press("Enter");
  await rename.getByLabel("Conversation title").fill("Review the measurements log");
  await rename.getByLabel("Conversation title").press("Enter");
  const renamed = chats.getByRole("button",{name:"Actions for Review the measurements log",exact:true});
  await renamed.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Actions for Review the measurements log");
  await folders.locator('[aria-current="true"]').filter({hasText:"calibration"}).waitFor();
  await renamed.press("Enter");
  await page.getByRole("menuitem",{name:"Rename",exact:true}).press("Enter");
  await rename.getByLabel("Conversation title").fill("Review the measurements");
  await rename.getByLabel("Conversation title").press("Enter");
  await measurements.waitFor();
  const {withSession} = await import("../../../packages/engine/sessions.js");
  await withSession(projectHome(home,{id}),second,undefined,async(session,_root,save) => {
    session.title = "Instrument log";
    session.messages = Array.from({length:160},(_,i) => ({
      role:i%2 ? "assistant" : "user",content:i === 17 ? "The reference pressure is 12 kPa." : "Reading "+i
    }));
    await save();
  });
  const search = page.locator("#projectChatSearch");
  await search.fill("Review the");
  await page.waitForFunction(()=>document.querySelector("#projectChatStatus").textContent === "4 matches · 2 titles · 2 message hits");
  assert.deepEqual(new Set(await chats.locator("small").allTextContents()),new Set(["calibration","measurements"]));
  assert.deepEqual(await chats.locator(".project-match-count").allTextContents(),["1 title · 1 message hit","1 title · 1 message hit"]);
  await page.locator("#projectWholeWord").check();
  await page.locator("#projectAllWords").check();
  await search.fill("kPa reference");
  await chats.locator("mark").filter({hasText:"kPa"}).waitFor();
  assert.deepEqual(await chats.locator("mark").allTextContents(),["reference","kPa"]);
  await page.locator("#projectWholeWord").uncheck();
  await page.locator("#projectAllWords").uncheck();
  await search.fill("reference pressure");
  await chats.locator("mark").filter({hasText:"reference pressure"}).waitFor();
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  const hit = page.locator("#chat article.search-hit:focus");
  await hit.waitFor();
  assert.equal(await hit.getAttribute("data-message-index"),"17");
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"reference pressure");
  await page.getByRole("button",{name:"Load messages between these turns"}).waitFor();
  const batchId = await require("./search-scopes.cjs").projectSearch(page,{home:projectHome(home,{id}),first,second});
  await search.fill("");
  await folders.getByTitle(first,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"calibration"}).waitFor();
  // The second-page search result replaced calibration as this folder's last chat.
  await page.waitForFunction(id => document.getElementById("sessions").value === id,batchId);
  await chats.locator('button[data-chat="'+calibrationId+'"]').click();
  await page.locator('#chat article[data-role="user"]').getByText("Review the calibration",{exact:true}).waitFor();
  const draft = "Which calibration table needs review?";
  await page.locator("#projectNewChat").click();
  await page.waitForFunction(() => !document.querySelector("#sessions").value && !document.querySelector("#send").disabled);
  await page.locator("#mode").selectOption("ask");
  await page.locator("#prompt").fill(draft);
  await page.locator("#sideConversations").click();
  await page.getByRole("button",{name:"Review the calibration",exact:true}).click();
  await page.locator('#chat article[data-role="user"]').getByText("Review the calibration",{exact:true}).waitFor();
  await page.locator("#new").click();
  await page.locator("#activeProjectName").waitFor({state:"hidden"});
  await page.waitForFunction(()=>!document.querySelector("#prompt").readOnly && !document.querySelector("#prompt").value);
  assert.equal(await page.locator("#projectChatScope").isHidden(),true);
  const hierarchy = page.locator("#sideGroups");
  const projectGroup = hierarchy.locator('[data-project="'+id+'"]');
  const groupNewChat = projectGroup.getByRole("button",{name:"New conversation in "+design,exact:true});
  await projectGroup.locator(":scope > .side-group-heading").hover();
  await groupNewChat.click();
  await page.waitForFunction(text => document.querySelector("#prompt").value === text && document.querySelector("#mode").value === "ask",draft);
  await openProjectSettings(page);
  await createProject(other,[first]);
  await page.locator("#location").waitFor({state:"hidden"});
  assert.equal(await page.locator("#workspaceMenuToggle").getAttribute("title"),first);
  await page.locator("#projectSearchLocation").waitFor({state:"hidden"});
  await page.getByText("No conversations in this project yet.",{exact:true}).waitFor();
  assert.equal(await chats.locator("button[data-chat]").count(),0);
  const otherId = await projects.locator('[aria-current="true"]').getAttribute("data-key");
  await assert.rejects(page.evaluate(request => window.codefactory.organizeConversation(request),
    {projectId:otherId,folder:first,sessionId:calibrationId,action:"rename",title:"Foreign conversation"}),/Session not found/);
  await page.waitForFunction(() => !document.querySelector("#prompt").value && document.querySelector("#mode").value === "act");
  await page.locator("#sideConversations").click();
  const standalone = hierarchy.locator('[data-project=""]');
  await projectGroup.getByRole("button",{name:"Review the calibration",exact:true}).waitFor();
  const emptyGroup = hierarchy.locator('[data-project="'+otherId+'"]');
  const emptyToggle = emptyGroup.getByRole("button",{name:other,exact:true});
  await emptyGroup.locator('.side-group-toggle[aria-expanded="false"]').waitFor();
  await emptyToggle.press("Enter");
  await emptyGroup.getByText("No saved conversations.",{exact:true}).waitFor();
  await emptyToggle.press("Space");
  assert.equal(await emptyToggle.getAttribute("aria-expanded"),"false");
  const archived = standalone.getByRole("button",{name:"Archived design discussion",exact:true});
  const archivedTarget = await archived.locator("..").evaluate(row=>({
    key:row.dataset.key,sessionId:row.querySelector("[data-action-key]").chatAction.target.sessionId
  }));
  const duplicateCheck = await standalone.evaluateHandle((group,{key,sessionId})=>{
    let duplicate = false;
    const observer = new MutationObserver(()=>{
      if (group.closest("[hidden]")) return;
      const local = group.querySelector('[data-session-id="'+sessionId+'"]');
      if (local && [...group.querySelectorAll(".side-scoped-row")].some(row=>row.dataset.key===key)) duplicate = true;
    });
    observer.observe(group,{childList:true,subtree:true});
    return () => { observer.disconnect(); return duplicate; };
  },archivedTarget);
  await page.keyboard.press("Control+Shift+f");
  const globalInput = page.locator("#sideSessionFilter"), globalScope = page.getByRole("combobox",{name:"Search in chats",exact:true});
  await page.locator("#sideSearchFilters").click();
  assert.equal(await globalScope.inputValue(),"all");
  await globalInput.fill("Maintenance record");
  const matchLocation = page.locator(".side-match-location");
  await matchLocation.filter({hasText:design+" · "+path.basename(second)+" · maintenance"}).waitFor();
  assert.equal(await matchLocation.getAttribute("title"),second);
  await globalInput.fill("reference pressure");
  await matchLocation.filter({hasText:design+" · "+path.basename(second)}).waitFor();
  for (const scope of ["folder","project"]) {
    await globalScope.selectOption(scope);
    await page.getByText("No matching conversations.",{exact:true}).waitFor();
  }
  await globalScope.press("Escape");
  assert.equal(await page.locator("#sideSearchFilters").getAttribute("aria-expanded"),"false");
  await page.getByRole("button",{name:"Remove This project filter"}).press("Enter");
  assert.equal(await globalInput.inputValue(),"reference pressure");
  await matchLocation.filter({hasText:design+" · "+path.basename(second)}).waitFor();
  await globalInput.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator('#chat article.search-hit:focus[data-message-index="17"]').waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"reference pressure");
  await page.keyboard.press("Control+Shift+f");
  await globalInput.fill("archived compass");
  await matchLocation.filter({hasText:"Standalone chats"}).waitFor();
  await globalInput.press("Enter");
  await page.locator('#chat article.search-hit:focus').getByText("The archived compass is brass.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"archived compass");
  console.log("Sidebar search distinguished folder, project and all chats, labeled a worktree and opened exact message matches across project and standalone history.");
  await archived.click();
  assert.equal(await duplicateCheck.evaluate(finish=>finish()),false,"The same saved chat appeared in both local and scoped history");
  await duplicateCheck.dispose();
  await page.locator("#conversationTitle").filter({hasText:"Archived design discussion"}).waitFor();
  await projectGroup.getByRole("button",{name:"Review the measurements",exact:true}).click();
  await page.locator('#chat article[data-role="user"]').getByText("Review the measurements",{exact:true}).waitFor();
  await openProjectSettings(page);
  await folders.getByTitle(first,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"calibration"}).waitFor();
  await projects.getByRole("button",{name:design,exact:true}).click();
  await page.waitForFunction(text => document.querySelector("#prompt").value === text && document.querySelector("#mode").value === "ask",draft);
  await chats.getByText("Review the measurements",{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  await page.locator('#chat article[data-role="user"]').getByText("Review the measurements",{exact:true}).waitFor();
  await page.locator("#sideConversations").click();
  await page.locator("#sideSessionList").getByRole("button",{name:"Review the measurements",exact:true}).waitFor();
  await fs.writeFile(path.join(extra,"spec.txt"),"Drawing fixture uses 14 mm bolts.");
  await openProjectSettings(page);
  await page.getByRole("button",{name:"Choose multiple folders…"}).click();
  await page.getByLabel(extra,{exact:true}).check();
  await page.getByRole("button",{name:"Create conversation",exact:true}).click();
  await page.getByText("This chat can also read " + extra,{exact:true}).waitFor();
  assert(!(await page.locator("#projectChatScope").innerText()).includes(first));
  await page.locator("#mode").selectOption("ask");
  await send("Compare the drawing specification");
  await page.locator('#chat article[data-role="assistant"]').getByText("Drawing fixture uses 14 mm bolts.",{exact:false}).waitFor();
  await require("./search-scopes.cjs").chatFiles(app,page,{primary:second,secondary:extra,excluded:first});
  await require("./pr-watchlist-flow.cjs")(app,page);
  await page.locator("#sideConversations").click();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].focus());
  await page.locator('#chat article[data-role="assistant"]').last().scrollIntoViewIfNeeded();
  const drawing = page.locator("#sideSessionList").getByRole("button",{name:"Compare the drawing specification",exact:true});
  await drawing.locator('[data-label="Reply read"]').waitFor({state:"attached"});
  const attention = page.locator("#sideAttentionReview");
  await clickTool(page,"#reviewActivity");
  await page.locator("#sideAttentionFilter").selectOption("complete");
  assert.equal(await attention.locator("#sideNextDecision").isVisible(),false);
  assert.ok(await attention.locator("#sideWaiting").isHidden());
  await attention.getByRole("list",{name:"Ready for review"}).waitFor();
  assert.ok(await page.locator("#sideGroups").isHidden());
  await page.locator("#sideFilterToggle").click();
  const queueFilter=page.locator("#sideQueueFilter"), queueQuery=page.locator("#sideSessionFilter");
  await queueFilter.filter({hasText:"Ready for review"}).waitFor();
  await queueQuery.fill("Compare the drawing specification");
  await page.locator("#sideSessionList .side-match-group").first().waitFor();
  await queueQuery.press("Escape");
  await page.locator("#sideAttentionFilter").selectOption("failed");
  await page.locator("#sideFilterToggle").click();
  await queueFilter.filter({hasText:"Failed"}).waitFor();
  await queueQuery.fill("Compare the drawing specification");
  await page.locator("#sideSessionEmpty").filter({hasText:"No matches in Review · Failed"}).waitFor();
  await queueFilter.click();
  await page.locator("#sideSessionList .side-match-group").first().waitFor();
  await queueQuery.press("Escape");
  await page.locator("#sideAttentionFilter").selectOption("complete");
  await page.locator("#sideAllChatsFilter").click();
  await drawing.waitFor();
  assert.ok(await attention.isHidden());
  await clickTool(page,"#reviewActivity");
  assert.equal(await page.locator("#sideAttentionFilter").inputValue(),"complete");
  const mark = attention.getByRole("button",{name:"Mark reviewed: Compare the drawing specification",exact:true});
  await mark.locator("svg").waitFor();
  assert.ok((await mark.locator("..").boundingBox()).height<=54,"Completed chats use compact review rows");
  await mark.press("Enter");
  await mark.waitFor({state:"detached"});
  const undoReview=page.locator("#undoReview"), reviewMenu=page.locator("#sideReviewAction");
  const allChats=page.locator("#sideAllChatsFilter");
  await undoReview.click();
  await mark.waitFor();
  await mark.click();
  await mark.waitFor({state:"detached"});
  await allChats.click();
  await drawing.locator('[data-label="Reviewed"]').waitFor({state:"attached"});
  await drawing.click({button:"right"});
  await reviewMenu.filter({hasText:"Return to review"}).click();
  await drawing.locator('[data-label="Reply read"]').waitFor({state:"attached"});
  assert.ok(await undoReview.isHidden());
  await clickTool(page,"#reviewActivity");
  await mark.waitFor();
  await allChats.click();
  await drawing.click({button:"right"});
  assert.match(await page.locator("#sideReadAction").innerText(),/Mark as unread/);
  await reviewMenu.filter({hasText:"Mark reviewed"}).click();
  await drawing.locator('[data-label="Reviewed"]').waitFor({state:"attached"});
  await clickTool(page,"#reviewActivity");
  await page.locator("#sideAttentionFilter").selectOption("all");
  assert.equal(await mark.count(),0);
  await allChats.press("Enter");
  await drawing.locator('[data-label="Reviewed"]').waitFor({state:"attached"});
  await page.locator("#prompt").fill("wait");
  await page.locator("#send").click();
  await page.locator("#chat").getByText("pending",{exact:true}).waitFor({state:"attached"});
  const saved = page.locator("#sideSessionList").getByRole("button",{name:"Review the measurements",exact:true});
  const ownerWindows = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().map(win=>win.id).sort());
  const originalWindows = await ownerWindows();
  const {openTab,closeTab,focusTab} = require("./conversation-tab.cjs");
  await groupNewChat.focus();
  assert.equal(await groupNewChat.evaluate(button=>getComputedStyle(button).pointerEvents),"auto");
  const projectTab = await openTab(app,() => groupNewChat.press("Enter"));
  await projectTab.waitForFunction(title => document.getElementById("activeProjectName").textContent === title &&
    !document.getElementById("prompt").readOnly,design);
  assert.equal(await projectTab.locator("#sessions").inputValue(),"");
  const secondPrompt = "Run the second project conversation";
  await projectTab.locator("#prompt").fill(secondPrompt);
  await projectTab.locator("#send").click();
  await projectTab.locator("#chat").getByText("Second project request is streaming",{exact:true}).waitFor({state:"attached"});
  await focusTab(app,page);
  assert.ok(await page.locator("#cancel").isEnabled());
  assert.equal(await page.locator("#chat").getByText(secondPrompt,{exact:true}).count(),0);
  await focusTab(app,projectTab);
  await projectTab.locator("#cancel").click();
  await projectTab.waitForFunction(() => document.getElementById("cancel").disabled);
  assert.equal(await projectTab.locator("#chat").getByText("pending",{exact:true}).count(),0);
  await closeTab(projectTab);
  assert.ok(await page.locator("#cancel").isEnabled(),"Stopping the second conversation must leave the first running");
  const standaloneTab = await openTab(app,() => page.locator("#new").click());
  try {
    await standaloneTab.waitForFunction(() => !document.getElementById("prompt").readOnly && !document.getElementById("sessions").value);
    assert.ok(await standaloneTab.locator("#activeProjectName").isHidden());
  } finally { await closeTab(standaloneTab); }
  const centralTab = await openTab(app,() => page.locator("#newConversationTab").click());
  try {
    await centralTab.waitForFunction(title => document.getElementById("activeProjectName").textContent === title &&
      !document.getElementById("prompt").readOnly && !document.getElementById("sessions").value,design);
  } finally { await closeTab(centralTab); }
  console.log("The project + opened a second streaming chat. Stopping it and opening a standalone chat left the first request running.");
  const targetId = await saved.getAttribute("data-session-id");
  await saved.click({button:"right"});
  const [detached] = await Promise.all([app.waitForEvent("window"),
    page.getByRole("menuitem",{name:"Open in new window",exact:true}).click()]);
  const detachedWindow = await app.browserWindow(detached);
  try {
    await detached.waitForFunction(id => document.getElementById("sessions")?.value === id,targetId);
    await detached.locator('#chat article[data-role="user"]').getByText("Review the measurements",{exact:true}).waitFor();
    assert.equal((await ownerWindows()).length,originalWindows.length+1);
    await detached.locator("#switchConversationTab").click();
    await detached.locator("#tabQuery").fill(design+" running");
    const remote=detached.locator("#tabChoices li").filter({hasText:"Compare the drawing specification"});
    await remote.locator(".tab-location").filter({hasText:"measurements"}).waitFor();
    assert.match(await remote.innerText(),/Window \d+/);
    await detached.locator("#tabQuery").press("Enter");
    await page.waitForFunction(()=>document.hasFocus());
    assert.ok(await page.locator("#cancel").isEnabled());
    await page.locator("#switchConversationTab").click();
    await page.locator("#tabQuery").fill("window review the measurements");
    await page.locator("#tabChoices li").filter({hasText:"Review the measurements"}).click();
    await detached.waitForFunction(()=>document.hasFocus());
    const newTab = await openTab(app,() => detached.locator("#newConversationTab").click());
    assert.equal(await newTab.locator("#openConversationTabs [role=tab]").count(),2);
    assert.equal(await page.locator("#openConversationTabs [role=tab]").count(),1);
    await closeTab(newTab);
  } finally {
    await detachedWindow.evaluate(win => new Promise(resolve => {
      win.once("closed",() => resolve());
      win.close();
    }));
    await detachedWindow.dispose();
  }
  assert.deepEqual(await ownerWindows(),originalWindows);
  assert.ok(await page.locator("#cancel").isEnabled(),"Closing another window must preserve this running turn");
  const target = await openTab(app,() => saved.click());
  try {
    await target.waitForFunction(id => document.getElementById("sessions")?.value === id &&
      document.getElementById("prompt")?.readOnly === false,targetId);
    const prompt = "Check this saved conversation during the other reply";
    await target.locator("#prompt").fill(prompt);
    await target.locator("#send").click();
    await target.waitForFunction(prompt => document.getElementById("cancel").disabled &&
      [...document.querySelectorAll('#chat article[data-role="user"] .turn-body')].at(-1)?.textContent === prompt &&
      [...document.querySelectorAll('#chat article[data-role="assistant"] .turn-body')].at(-1)?.textContent === "sample answer",prompt);
    assert.equal(await target.locator("#chat").getByText("pending",{exact:true}).count(),0);
    assert.equal(await page.locator("#chat").getByText(prompt,{exact:true}).count(),0);
    const live = target.locator("#sideGroups").getByRole("button",{name:"Compare the drawing specification",exact:true});
    await live.locator('[data-status="running"]').waitFor();
    assert.match(await live.getAttribute("aria-description"),/^Running\b/);
    await live.click();
    await page.waitForFunction(()=>document.hasFocus());
    assert.ok(await page.locator("#cancel").isEnabled());
    assert.deepEqual(await ownerWindows(),originalWindows);
  } finally { await focusTab(app,target); await closeTab(target); }
  const treeTab = await openTab(app,() => projectGroup.getByRole("button",{name:"Maintenance record",exact:true}).click());
  try {
    await treeTab.locator("#chat article").getByText("pressure-boundary 0",{exact:true}).waitFor();
    assert.equal(await treeTab.locator("#activeProjectName").textContent(),design);
  } finally { await closeTab(treeTab); }
  await page.locator("#sideFilterToggle").click();
  await globalInput.fill("archived compass");
  const searchTab = await openTab(app,() => page.locator(".side-match").click());
  try {
    await searchTab.locator('#chat article.search-hit:focus[data-message-index="17"]').waitFor();
    assert.equal(await searchTab.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),"archived compass");
  } finally { await closeTab(searchTab); }
  await globalInput.press("Escape");
  await page.locator("#cancel").click();
  await page.waitForFunction(() => document.querySelector("#cancel").disabled);
  await drawing.locator('[data-status="stopped"]').waitFor();
  console.log("Project chats, worktrees and exact search hits opened in tabs while the original conversation streamed and kept its Stop control.");
  console.log("Projects isolate conversations and New draft modes in shared folders, restore a project draft with its + control and reopen chats across folders.");
  const moved = path.join(home,"calibration-renamed");
  await fs.rename(first,moved);
  await openProjectSettings(page);
  const locate = folders.getByRole("button",{name:"Locate folder: "+first,exact:true});
  await locate.waitFor();
  assert.ok((await locate.innerText()).includes(first));
  await app.evaluate(({dialog},moved) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async (_window,options) => {
      dialog.showOpenDialog = original;
      if (options.buttonLabel !== "Reconnect folder") throw Error("Expected the reconnect picker");
      return {canceled:false,filePaths:[moved]};
    };
  },moved);
  await locate.click();
  await folders.getByTitle(moved,{exact:true}).waitFor();
  await page.waitForFunction(text=>document.querySelector("#prompt").value === text && document.querySelector("#mode").value === "ask",draft);
  await chats.getByText("Review the calibration",{exact:true}).click();
  await page.locator('#chat article[data-role="user"]').getByText("Review the calibration",{exact:true}).waitFor();
  await openProjectSettings(page);
  const retained = "Keep editing this calibration draft";
  await page.locator("#prompt").fill(retained);
  await page.locator("#sideConversations").click();
  await hierarchy.getByRole("button",{name:"New conversation in "+other,exact:true}).press("Enter");
  await page.waitForFunction(() => document.getElementById("status").textContent.includes("Reconnect this project folder") &&
    !document.getElementById("prompt").readOnly && !document.getElementById("send").disabled);
  assert.equal(await page.locator("#sessions").inputValue(),calibrationId);
  assert.equal(await page.locator("#prompt").inputValue(),retained);
  await openProjectSettings(page);
  await projects.getByRole("button",{name:other,exact:true}).click();
  await locate.waitFor();
  assert.equal(await chats.locator("button[data-chat]").count(),0);
  console.log("Locate folder restored the draft, mode and saved chat at the moved path, and kept the other project's missing folder separate.");
  const undoFolder = page.getByRole("button",{name:"Undo removal",exact:true});
  const calibrationMenu = folders.getByRole("button",{name:"Folder actions for calibration",exact:true});
  await calibrationMenu.press("Enter");
  await folders.getByRole("button",{name:"Remove calibration from project",exact:true}).press("Escape");
  assert.ok(await calibrationMenu.evaluate(button=>button === document.activeElement));
  await calibrationMenu.press("Enter");
  await folders.getByRole("button",{name:"Remove calibration from project",exact:true}).press("Enter");
  await page.getByText(/Add a folder to start a conversation/).waitFor();
  assert.ok(await page.locator("#projectNewChat").isDisabled());
  await undoFolder.press("Enter");
  await locate.waitFor();
  await projects.getByRole("button",{name:design,exact:true}).click();
  await folders.getByTitle(second,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  const savedSelection = await page.locator("#sessions").inputValue();
  await folders.getByRole("button",{name:"Folder actions for measurements",exact:true}).press("Enter");
  await folders.getByRole("button",{name:"Remove measurements from project",exact:true}).press("Enter");
  await folders.locator('[aria-current="true"]').filter({hasText:"calibration-renamed"}).waitFor();
  await chats.getByText("Review the measurements",{exact:true}).waitFor({state:"detached"});
  assert.equal(await fs.readFile(path.join(second,"results.txt"),"utf8"),"Test fixture measurements");
  await undoFolder.press("Enter");
  await chats.getByText("Review the measurements",{exact:true}).waitFor();
  await folders.getByTitle(second,{exact:true}).click();
  await page.waitForFunction(id=>document.querySelector("#sessions").value===id,savedSelection);
  console.log("Removing an active or last project folder kept files and chats, and Undo restored membership and the saved conversation.");
};
