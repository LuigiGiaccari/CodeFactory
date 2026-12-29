const assert = require("node:assert/strict");

async function showChats(page) {
  if (await page.locator("#sideToggle").getAttribute("aria-expanded")==="false") await page.locator("#sideToggle").click();
  if (await page.locator("#sideConversationPane").isHidden()) {
    const picker=page.locator("#sideViewPicker");
    if (await picker.isVisible()) await picker.selectOption("conversations");
    else await page.locator("#sideConversations").click();
  }
  if (await page.locator("#sideSessionFilter").isVisible()) await page.locator("#sideFilterToggle").click();
}

async function projectAction(page,command,name) {
  await showChats(page);
  const title=name ?? await page.locator("#activeProjectName").textContent();
  const trigger=page.getByRole("button",{name:"Actions for project "+title,exact:true});
  await trigger.click();
  const menu=await page.locator("#projectRowMenu").boundingBox(), row=await trigger.boundingBox();
  assert.ok(menu && row && menu.x>0 && menu.y>0 && menu.y<=row.y+row.height+12 && menu.y+menu.height>=row.y-12,
    "Project actions stay next to the invoking row");
  await page.locator('#projectRowMenu [data-command="'+command+'"]').click();
}

module.exports={showChats,projectAction};
