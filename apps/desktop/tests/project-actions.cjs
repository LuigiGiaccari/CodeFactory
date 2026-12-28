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
  await page.getByRole("button",{name:"Actions for project "+title,exact:true}).click();
  await page.locator('#projectRowMenu [data-command="'+command+'"]').click();
}

module.exports={showChats,projectAction};
