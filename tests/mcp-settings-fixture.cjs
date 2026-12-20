const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

async function verify(frame, profile, {desktop = false, checkCatalog} = {}) {
  const readProfile = async () => JSON.parse(await fs.readFile(profile, "utf8"));
  const original = await readProfile();
  const sessionId = await frame.locator("#sessions").inputValue();
  const script = path.join(path.dirname(profile), "stdio fixture with spaces.cjs");
  const log = path.join(path.dirname(profile), "panel-server-events");
  await fs.copyFile(require.resolve("./mcp-fixture.cjs"), script);
  const dialog = frame.locator("#mcpDialog");
  const button = name => dialog.getByRole("button", {name, exact:true});
  const open = async () => {
    if (desktop) await frame.locator("#settingsToggle").click();
    await frame.locator("#mcpSettings").click();
    await dialog.locator("#mcpAdd:enabled").waitFor();
  };
  const close = async () => {
    await dialog.locator("#mcpClose").click();
    await dialog.waitFor({state:"hidden"});
    if (desktop && await frame.locator("#closeSettings").isVisible()) await frame.locator("#closeSettings").click();
  };

  await open();
  await dialog.locator("#mcpAdd").click();
  await dialog.locator("#mcpName").fill("panel-test");
  await dialog.locator("#mcpCommand").fill("node");
  await dialog.locator("#mcpEnabled").uncheck();
  await dialog.locator("#mcpAddArg").click();
  await dialog.locator("#mcpArgs input").last().fill(script);
  await dialog.locator("#mcpAddEnv").click();
  const variable = dialog.locator("#mcpEnv .mcp-env-row").last();
  await variable.getByLabel("Variable name", {exact:true}).fill("MCP_FIXTURE_LOG");
  await variable.getByLabel("Value source").selectOption("env");
  await variable.getByLabel("Value", {exact:true}).fill(log);
  await dialog.locator("#mcpSave").click();
  await button("Enable panel-test").waitFor();
  assert.equal((await readProfile()).mcpServers["panel-test"].disabled, true);

  await button("Edit panel-test").click();
  assert.equal(await dialog.locator("#mcpArgs input").first().inputValue(), script);
  assert.equal(await variable.getByLabel("Value", {exact:true}).inputValue(), "");
  const name = "panel-verified";
  await dialog.locator("#mcpName").fill(name);
  await dialog.locator("#mcpTimeout").fill("17");
  await dialog.locator("#mcpSave").click();
  await button("Enable " + name).waitFor();
  const afterEdit = await readProfile();
  assert.equal(afterEdit.mcpServers["panel-test"], undefined);
  assert.deepEqual(afterEdit.mcpServers[name].args, [script]);
  assert.equal(afterEdit.mcpServers[name].timeoutMs, 17000);
  assert.equal(afterEdit.mcpServers[name].env.MCP_FIXTURE_LOG, log);
  await close();

  await open();
  await button("Enable " + name).click();
  await button("Disable " + name).waitFor();
  assert.equal(Boolean((await readProfile()).mcpServers[name].disabled), false);
  await close();
  // Configuration changes alone must never start the supplied executable.
  await assert.rejects(fs.access(log), {code:"ENOENT"});
  if (checkCatalog) {
    await checkCatalog(name, true);
    assert.match(await fs.readFile(log, "utf8"), /tools\/list/);
  }

  await open();
  await button("Disable " + name).click();
  await button("Enable " + name).waitFor();
  await close();
  if (checkCatalog) await checkCatalog(name, false);
  const {mcpServers, ...rest} = await readProfile();
  assert.equal(mcpServers[name].disabled, true);
  delete mcpServers[name];
  const {mcpServers:previousServers = {}, ...previousRest} = original;
  assert.deepEqual(mcpServers, previousServers);
  assert.deepEqual(rest, previousRest);
  assert.equal(await frame.locator("#sessions").inputValue(), sessionId);
}

module.exports = {verify};
