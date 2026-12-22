const assert = require("node:assert/strict");

module.exports = async function verifyConversationFiling(page,{title,sessionId,owner,destination,relaunch}) {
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
    await action(row,"Move to project");
    await menu().getByRole("menuitemradio",{name:project.name,exact:true}).click();
    await projectRow(project).waitFor();
  }
  await page.locator("#sideConversations").click();
  await move(projectRow(owner),destination);
  assert.equal(await projectRow(owner).count(),0);
  await action(projectRow(destination),"Move to section");
  await menu().getByRole("menuitem",{name:"New section…",exact:true}).click();
  await page.getByLabel("Section name",{exact:true}).fill(sectionName);
  await page.locator("#sideNameSave").click();
  await sectionRow().waitFor();
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  if (relaunch) {
    page = await relaunch();
    await page.locator("#sideConversations").click();
    await sectionRow().and(page.locator("[data-unread]")).waitFor();
  }
  await action(sectionRow(),"Mark as read");
  await sectionRow().and(page.locator(":not([data-unread])")).waitFor();
  await action(sectionRow(),"Mark as unread");
  await sectionRow().and(page.locator("[data-unread]")).waitFor();
  await page.locator("#sideProjects").click();
  await page.locator("#projectList").getByRole("button",{name:destination.name,exact:true}).click();
  await inProject(page).waitFor();
  await page.locator("#projectChatSearch").fill(title);
  const hit = inProject(page).filter({has:page.locator("mark")}).first();
  await hit.click();
  await page.waitForFunction(({id,name})=>document.querySelector("#sessions").value === id &&
    document.querySelector("#activeProjectName").textContent === name,{id:sessionId,name:owner.name});
  await page.locator("#sideConversations").click();
  await sectionRow().and(page.locator(":not([data-unread])")).waitFor();
  await action(sectionRow(),"Move to section");
  await menu().getByRole("menuitemradio",{name:"No section",exact:true}).click();
  await projectRow(destination).waitFor();
  await move(projectRow(destination),owner);
  await page.locator("#sideProjects").click();
  await page.locator("#projectList").getByRole("button",{name:destination.name,exact:true}).click();
  await inProject(page).waitFor({state:"detached"});
  await page.locator("#sideConversations").click();
  console.log("Right-click filing, read state, destination project search and original workspace navigation passed.");
};
