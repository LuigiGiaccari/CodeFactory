const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyProjects(app,page,home) {
  const first = path.join(home,"calibration"), second = path.join(home,"measurements"), extra = path.join(home,"drawings");
  await Promise.all([first,second,extra].map(folder => fs.mkdir(folder)));
  await fs.writeFile(path.join(second,"results.txt"),"Test fixture measurements");
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1180,720));
  await page.waitForFunction(() => innerWidth === 1180 && !document.body.classList.contains("side-collapsed"));
  const pane = page.locator("#sideProjectsPane");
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
  const design = "Cold bench", other = "Field review";
  await page.locator("#sideProjects").click();
  await createProject(design,[first,second]);
  assert.equal(await folders.locator("button").count(),2);
  await folders.getByTitle(second,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  await page.locator("#sideFiles").click();
  await page.locator('#sideTree [data-path="results.txt"]').click();
  await page.waitForFunction(() => document.querySelector("#sideFilePreview").value === "Test fixture measurements");
  await page.locator("#sideProjects").click();
  await pickFolders([extra],() => page.locator("#projectAddFolder").click());
  await folders.getByTitle(extra,{exact:true}).waitFor();
  await page.locator("#projectNewChat").click();
  await send("Review the measurements");
  await folders.getByTitle(first,{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"calibration"}).waitFor();
  await page.waitForFunction(() => !document.querySelector("#chat article"));
  await send("Review the calibration");
  assert.equal(await chats.locator("button").count(),2);
  await createProject(other,[first]);
  await page.getByText("No conversations in this project yet.",{exact:true}).waitFor();
  assert.equal(await chats.locator("button").count(),0);
  await projects.getByRole("button",{name:design,exact:true}).click();
  await chats.getByText("Review the measurements",{exact:true}).click();
  await folders.locator('[aria-current="true"]').filter({hasText:"measurements"}).waitFor();
  await page.locator('#chat article[data-role="user"]').getByText("Review the measurements",{exact:true}).waitFor();
  await page.locator("#sideConversations").click();
  await page.locator("#sideSessionList").getByRole("button",{name:"Review the measurements",exact:true}).waitFor();
  await fs.writeFile(path.join(extra,"spec.txt"),"Drawing fixture uses 14 mm bolts.");
  await page.locator("#sideProjects").click();
  await page.getByRole("button",{name:"New multi-folder chat…"}).click();
  await page.getByLabel(extra,{exact:true}).check();
  await page.getByRole("button",{name:"Create conversation",exact:true}).click();
  await page.locator("#projectChatScope").getByText(extra,{exact:false}).waitFor();
  assert(!(await page.locator("#projectChatScope").innerText()).includes(first));
  await page.locator("#mode").selectOption("ask");
  await send("Compare the drawing specification");
  await page.locator('#chat article[data-role="assistant"]').getByText("Drawing fixture uses 14 mm bolts.",{exact:false}).waitFor();
  await page.locator("#sideAttention").click();
  const inbox = page.locator("#attentionList");
  const reviewed = inbox.locator("li").filter({hasText:"Compare the drawing specification"});
  await reviewed.getByRole("button",{name:"Mark reviewed"}).click();
  await reviewed.waitFor({state:"detached"});
  const openSaved = app.waitForEvent("window");
  await inbox.getByRole("button",{name:"Review the calibration",exact:true}).click();
  const peer = await openSaved;
  await peer.locator('#chat article[data-role="user"]').getByText("Review the calibration",{exact:true}).waitFor();
  await page.locator("#prompt").fill("wait");
  await page.locator("#send").click();
  await page.getByText("pending",{exact:true}).waitFor();
  await peer.locator("#sideAttention").click();
  const active = peer.locator("#attentionList li").filter({hasText:"Running"});
  await active.getByRole("button",{name:"Compare the drawing specification",exact:true}).click();
  await page.locator("#sideConversationPane").waitFor();
  await page.locator("#cancel").click();
  await page.waitForFunction(() => document.querySelector("#cancel").disabled);
  const stopped = peer.locator("#attentionList li").filter({hasText:"Stopped"});
  await stopped.getByRole("button",{name:"Compare the drawing specification",exact:true}).waitFor();
  await peer.close();
  console.log("Multi-folder chat read a selected secondary repository. Attention inbox opened saved and live conversations and resurfaced a changed result.");
  console.log("Projects group multiple folders, isolate conversations in shared folders, and reopen chats across folders.");
};
