module.exports = async function openProjectSettings(page) {
  const panel = page.locator("#sideProjectsPane");
  if (await panel.isVisible()) return;
  await page.getByRole("button",{name:"Manage projects",exact:true}).click();
  await panel.waitFor();
};
