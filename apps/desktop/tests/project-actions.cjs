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
  // Search results can resize or replace the row just after the menu opens.
  await page.waitForFunction(id => {
    const row=document.querySelector('[data-project-menu="'+CSS.escape(id)+'"]')?.getBoundingClientRect();
    const menu=document.querySelector("#projectRowMenu:popover-open")?.getBoundingClientRect();
    return row && menu && menu.x>0 && menu.y>0 && menu.y<=row.bottom+12 && menu.bottom>=row.y-12;
  },await trigger.getAttribute("data-project-menu"));
  await page.locator('#projectRowMenu [data-command="'+command+'"]').click();
}

module.exports={showChats,projectAction};
