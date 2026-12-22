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
  await assert.rejects(fs.access(log), {code:"ENOENT"});
  const saved = await fs.readFile(profile, "utf8");
  const probe = button("Test connection to " + name);
  const status = dialog.locator("#mcpTestStatus");
  const tools = dialog.locator("#mcpTestTools");
  // Allow the server its configured deadline, plus time to dispatch and display the result.
  const resultTimeout = afterEdit.mcpServers[name].timeoutMs + 15000;
  const waitForResult = async expected => {
    try {
      await status.filter({hasText:expected}).waitFor({timeout:resultTimeout});
    } catch (error) {
      const observed = await status.textContent({timeout:1000}).catch(() => "(unavailable)");
      throw new Error(error.message + "\nLast MCP connection status: " + observed, {cause:error});
    }
  };
  // An unavailable entry point fails without changing its saved configuration.
  await fs.rename(script, script + ".offline");
  try {
    await probe.click();
    await waitForResult(/failed|could not|disconnected|unable to/i);
    assert.ok((await status.textContent()).includes(name));
    assert.equal(await tools.locator("li").count(), 0);
  } finally { await fs.rename(script + ".offline", script); }
  await probe.click();
  await waitForResult(/2 tools/i);
  assert.deepEqual(await tools.locator("li strong").allTextContents(), ["echo", "second"]);
  assert.deepEqual(await tools.locator("li p").allTextContents(), ["Synthetic tool", "Second <em>result</em>"]);
  assert.equal(await tools.locator("em").count(), 0);
  assert.equal(await fs.readFile(profile, "utf8"), saved);
  assert.equal(await button("Enable " + name).isVisible(), true);
  const discovery = await fs.readFile(log, "utf8");
  assert.deepEqual(discovery.trim().split(/\r?\n/), ["start","initialize","notifications/initialized","tools/list","tools/list"]);
  await button("Enable " + name).click();
  await button("Disable " + name).waitFor();
  assert.equal(Boolean((await readProfile()).mcpServers[name].disabled), false);
  await close();
  assert.equal(await fs.readFile(log, "utf8"), discovery);
  if (checkCatalog) {
    await checkCatalog(name, true);
    assert.match((await fs.readFile(log, "utf8")).slice(discovery.length), /tools\/list/);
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
