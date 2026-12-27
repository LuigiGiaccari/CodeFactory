const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

const prompt = "Verify my saved router priority.";
const preset = {id:"qa-priority",pool:["sample","quick-edit"],
  rules:[{name:"default",prefer:["sample","quick-edit"]}]};

async function verify(frame, {desktop=false, profile, observedModels, reply}) {
  const providerProfile = await fs.readFile(profile);
  const original = await frame.locator("#presets").inputValue();
  const dialog = frame.locator("#routerDialog");
  const rows = dialog.locator("#routerOrder > li[data-model]");
  const order = () => rows.evaluateAll(items => items.map(item => item.dataset.model));

  if (desktop) await frame.locator("#settingsToggle").click();
  await frame.locator("#presets").selectOption(preset.id);
  await frame.locator("#routerSettings").click();
  await rows.nth(1).waitFor();
  assert.equal(await dialog.locator("#routerPreset").inputValue(), preset.id);
  assert.deepEqual(await order(), ["sample","quick-edit"]);
  if (desktop) await dialog.locator("#routerSuggestions summary").click();
  const suggestion = dialog.getByRole("combobox",{name:"Suggestion model",exact:true});
  const originalSuggestion = await suggestion.inputValue();
  await suggestion.selectOption("sample");
  await dialog.locator("#routerStatus").filter({hasText:"next prompt suggestion"}).waitFor();
  await rows.first().getByRole("radio").focus();
  const positions = () => rows.evaluateAll(items => items.map(item=>item.offsetTop));
  const before = await positions();
  assert.ok(await dialog.locator("#routerUp").isDisabled());
  await rows.first().getByRole("radio").press("ArrowDown");
  assert.ok(await rows.nth(1).getByRole("radio").isChecked());
  assert.equal(await dialog.locator("#routerMoves button").count(),4);
  if (desktop) {
    assert.ok(await dialog.locator("#routerOrder + #routerMoves").isVisible());
    assert.deepEqual(await positions(),before,"Selecting a model leaves all rows in place");
    assert.equal(await dialog.locator("#routerSelectedName").textContent(),"Quick edit");
    assert.ok(await dialog.locator("#routerUp").isEnabled());
  }
  await dialog.getByRole("button",{name:"Move Quick edit up",exact:true}).click();
  assert.deepEqual(await order(), ["quick-edit","sample"]);
  const target = dialog.getByRole("combobox",{name:"Choose models for",exact:true});
  await target.selectOption("subagents");
  assert.deepEqual(await order(), ["sample","quick-edit"]);
  await rows.nth(1).getByRole("radio").check();
  await dialog.getByRole("button",{name:"Remove Quick edit",exact:true}).click();
  assert.deepEqual(await order(), ["sample"]);
  await dialog.locator("#routerSave").click();
  await dialog.locator("#routerStatus").filter({hasText:/saved/i}).waitFor();
  await dialog.locator("#routerClose").click();
  if (desktop && await frame.locator("#closeSettings").isVisible()) await frame.locator("#closeSettings").click();

  const count = await frame.locator("#chat article").count();
  await frame.locator("#prompt").fill(prompt);
  await frame.locator("#send").click();
  await frame.waitForFunction(({count,reply}) => {
    const articles = document.querySelectorAll("#chat article");
    return articles.length > count && articles[articles.length-1]?.textContent.includes(reply) &&
      !document.querySelector("#send").disabled;
  },{count,reply});
  assert.deepEqual(observedModels, ["quick-edit"]);
  assert.deepEqual(await fs.readFile(profile), providerProfile);

  if (desktop) await frame.locator("#settingsToggle").click();
  await frame.locator("#routerSettings").click();
  await dialog.locator("#routerPreset:enabled").waitFor();
  if (desktop) await dialog.locator("#routerSuggestions summary").click();
  assert.equal(await suggestion.inputValue(),"sample");
  assert.deepEqual(await order(), ["quick-edit","sample"]);
  await target.selectOption("subagents");
  assert.deepEqual(await order(), ["sample"]);
  await dialog.locator("#routerOrderMode").selectOption("automatic");
  await dialog.locator("#routerSave").click();
  await dialog.locator("#routerStatus").filter({hasText:/saved/i}).waitFor();
  assert.deepEqual(await order(), ["sample","quick-edit"]);
  await suggestion.selectOption(originalSuggestion);
  await dialog.locator("#routerStatus").filter({hasText:"next prompt suggestion"}).waitFor();
  await dialog.locator("#routerClose").click();
  if (desktop) await frame.locator("#settingsToggle").click();
  await frame.locator("#presets").selectOption(original);
  if (desktop) await frame.locator("#closeSettings").click();
}

module.exports = {preset,prompt,verify};
