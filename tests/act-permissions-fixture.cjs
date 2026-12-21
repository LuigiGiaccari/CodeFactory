const assert = require("node:assert/strict");

async function verify(frame, resume) {
  const dialog = frame.locator("#actPermissionsDialog");
  const scope = dialog.getByLabel("Apply to");
  const full = dialog.getByLabel("Full Automatic");
  const read = dialog.getByLabel("Read files and search");
  const web = dialog.getByLabel("Search the web");
  const trigger = state => frame.getByRole("button", {name:"Permissions · " + state, exact:true});
  const open = async (state,expectedScope="conversation") => {
    await trigger(state).click();
    await dialog.locator("#permissionScope:enabled").waitFor();
    assert.equal(await scope.inputValue(), expectedScope);
  };
  const apply = async () => {
    await dialog.getByRole("button", {name:"Apply", exact:true}).click();
    await dialog.waitFor({state:"hidden"});
  };

  await frame.waitForFunction(() => !!document.getElementById("sessions").value);
  const saved = await frame.locator("#sessions").inputValue();
  await open("Auto-allow reads");
  assert.equal(await web.isChecked(), false);
  await web.check();
  await apply();
  await open("Auto-allow reads, web searches");
  assert.equal(await dialog.getByLabel("Use MCP tools").isChecked(), false);
  await full.check();
  await dialog.getByRole("button", {name:"Cancel"}).click();
  await open("Auto-allow reads, web searches");
  assert.equal(await full.isChecked(), false);
  await full.check();
  await apply();
  await open("Full Automatic");
  await scope.selectOption("defaults");
  assert.equal(await full.isChecked(), false);
  assert.equal(await web.isChecked(), false);
  await read.uncheck();
  await apply();

  await trigger("Full Automatic").waitFor();
  await frame.getByRole("button", {name:"New conversation", exact:true}).click();
  await open("Ask every time","defaults");
  await read.check();
  await apply();
  await trigger("Auto-allow reads").waitFor();

  await resume(saved);
  await open("Full Automatic");
  await full.uncheck();
  await read.check();
  await apply();
  await trigger("Auto-allow reads").waitFor();
}

module.exports = {verify};
