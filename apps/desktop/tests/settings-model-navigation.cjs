const assert = require("node:assert/strict");

module.exports = async function verifySettingsAndModels(page, capture) {
  const discard = page.locator("#settingsDiscardDialog"), keep = page.locator("#settingsKeepEditing");
  const active = control => control.evaluate(node => node === document.activeElement);
  const openSettings = async id => {
    if (!await page.locator("#closeSettings").isVisible()) await page.locator("#settingsToggle").click();
    await page.locator("#"+id).click();
  };
  await page.locator("#settingsToggle").click();
  assert.deepEqual(await page.locator("#settingsModels h4, #settingsModels .settings-row").evaluateAll(rows =>
    rows.map(row=>row.matches("h4") ? row.textContent : row.id || row.querySelector("select,button").id)),
    ["Models and routing","setup","presets","routerSettings","Integrations","mcpSettings","adoSettings"]);
  await openSettings("mcpSettings");
  await page.locator("#mcpAdd:enabled").waitFor();
  assert.ok(await page.locator("#settingsDialog").isHidden());
  const profile=await page.locator("#settingsProfile").textContent();
  assert.equal(await page.locator("#mcpProfile").textContent()," · "+profile);
  await page.locator("#mcpDialog").getByRole("button",{name:"Back to settings"}).click();
  await page.locator("#settingsDialog").waitFor();
  assert.ok(await active(page.locator("#mcpSettings")));
  await openSettings("mcpSettings");
  await page.locator("#mcpAdd:enabled").click();
  assert.equal(await page.locator("#mcpProfile").textContent()," · "+profile);
  const name = page.locator("#mcpName"), badge = page.locator("#mcpUnsaved");
  assert.ok(await badge.isHidden());
  assert.ok(await page.locator("#mcpAddArg").evaluate(button=>{
    const heading=button.previousElementSibling;
    const title=heading.getBoundingClientRect(), action=button.getBoundingClientRect();
    return heading.matches("h3") && title.top<action.bottom && action.top<title.bottom;
  }));
  await page.locator("#mcpAddArg").click();
  assert.ok(await badge.isVisible());
  await page.getByRole("button", {name:"Remove argument"}).click();
  assert.ok(await badge.isHidden());
  await page.locator("#mcpAddEnv").click();
  await require("./compact-decision-dialog.cjs")(page,"#mcpDialog");
  const variable=page.locator("#mcpEnv .mcp-env-row");
  const [key,source,value]=await Promise.all(["Variable name","Value source","Host variable name"].map(label=>variable.getByLabel(label,{exact:true}).boundingBox()));
  assert.ok(value.y>=Math.max(key.y+key.height,source.y+source.height)-1 && value.width>=key.width+source.width,
    "The variable value has its own full row beneath the name and source");
  await page.getByRole("button",{name:"Remove variable"}).click();
  const command=page.locator("#mcpCommand");
  await command.fill("node --port 3030 --port 4040 --port 5050");
  await page.locator("#mcpSplit").click();
  await page.locator("#mcpConflicts select").selectOption("1");
  const preview=page.locator("#mcpPreview");
  assert.match(await preview.innerText(),/4040/);
  assert.doesNotMatch(await preview.innerText(),/3030|5050/);
  await command.fill("node --port 3030 -- --port 4040");
  await page.locator("#mcpSplit").click();
  assert.match(await preview.innerText(),/4040 · passed through/);
  assert.equal(await page.locator("#mcpConflicts select").count(),0);
  await command.fill("node --min -5 --limit 40");
  await page.locator("#mcpSplit").click();
  await page.locator("#mcpApplySplit").click();
  await command.fill("node --min -9 --port 3030 --port 4040");
  await page.locator("#mcpSplit").click();
  await page.locator("#mcpConflicts select").selectOption("last");
  await page.locator("#mcpConflicts button").click();
  await page.locator("#mcpSplit").click();
  await page.locator("#mcpApplySplit").click();
  assert.deepEqual(await page.locator("#mcpArgs input").evaluateAll(nodes=>nodes.map(n=>n.value)),
    ["--min","-9","--port","4040","--limit","40"]);
  await name.fill("unsaved-test");
  await name.press("Escape");
  await discard.waitFor();
  assert.ok(await active(keep));
  if (capture) await capture("unsaved-settings", page);
  await keep.press("Escape");
  assert.equal(await name.inputValue(),"unsaved-test");
  await page.locator("#mcpClose").click();
  await keep.click();
  assert.equal(await name.inputValue(),"unsaved-test");
  await page.locator("#mcpCancel").click();
  await page.locator("#settingsDiscard").click();
  assert.ok(await page.locator("#mcpOverview").isVisible());
  assert.equal(await page.locator('#mcpList [data-server-name="unsaved-test"]').count(),0);
  await page.locator("#mcpClose").click();

  await openSettings("routerSettings");
  const suggestion = page.locator("#suggestionModel"), close = page.locator("#routerClose");
  await page.locator("#routerPreset:enabled").waitFor();
  assert.ok(await suggestion.isHidden());
  await page.locator("#routerSuggestions summary").click();
  await require("./compact-decision-dialog.cjs")(page,"#routerDialog");
  const original = await suggestion.inputValue();
  const other = await suggestion.locator("option").evaluateAll((choices, current) =>
    choices.find(choice => choice.value !== current).value, original);
  const saved = page.locator("#routerStatus").filter({hasText:"next prompt suggestion"});
  await suggestion.selectOption(other);
  await saved.waitFor();
  assert.ok(await page.locator("#routerUnsaved").isHidden());
  await close.click();
  assert.ok(await discard.isHidden());
  await openSettings("routerSettings");
  await page.locator("#routerPreset:enabled").waitFor();
  await page.locator("#routerSuggestions summary").click();
  assert.equal(await suggestion.inputValue(),other);
  await suggestion.selectOption(original);
  await saved.waitFor();
  const mode = page.locator("#routerOrderMode");
  assert.ok(await mode.isHidden());
  assert.ok(await page.locator("#routerProfileFile").isVisible());
  assert.equal(await page.locator("#routerOrder [type=radio]").count(),0);
  const preset = page.locator("#routerPreset");
  assert.equal(await page.locator("#routerOrderHeading").innerText(),"Eligible model");
  assert.ok(await page.locator("#routerOrder .router-model").innerText());
  assert.match(await page.locator("#routerOrder .router-capacity").innerText(),/input tokens|Input limit not supplied/);
  await preset.selectOption("qa-priority");
  assert.equal(await page.locator("#routerOrderHeading").innerText(),"Model order");
  const previousMode = await mode.inputValue();
  const choices=page.locator("#routerOrder input");
  assert.equal(await choices.count(),2);
  {
    const labels=()=>page.locator("#routerOrder li").allTextContents();
    const before=await labels();
    await choices.nth(1).check();
    await page.locator("#routerRemove").click();
    await page.locator("#routerUndoRemove").click();
    assert.deepEqual(await labels(),before);
    assert.ok(await choices.nth(1).isChecked());
    assert.equal(await mode.inputValue(),previousMode);
  }
  await mode.selectOption(previousMode === "custom" ? "automatic" : "custom");
  assert.ok(await page.locator("#routerUnsaved").isVisible());
  await close.press("Escape");
  await keep.click();
  assert.notEqual(await mode.inputValue(),previousMode);
  await close.click();
  await page.locator("#settingsDiscard").click();
  await openSettings("routerSettings");
  await page.locator("#routerPreset:enabled").waitFor();
  await preset.selectOption("qa-priority");
  assert.equal(await mode.inputValue(),previousMode);
  await close.click();
  if (await page.locator("#closeSettings").isVisible()) await page.locator("#closeSettings").click();

  const models = page.locator("#models"), search = page.locator("#modelSearch");
  const initialModel = await models.evaluate(button => button.value);
  await models.click();
  await page.locator('#modelFilters [data-filter="all"]').click();
  const rows = page.locator("#modelList .model-row");
  const ids = await rows.evaluateAll(items => items.map(item => item.dataset.model));
  assert.ok(ids.length >= 2, "Fixture requires at least two models");
  const top = (await search.boundingBox()).y;
  const footer = await page.locator("#modelDialog .model-footer").boundingBox();
  const last = await rows.last().boundingBox();
  const capacity=await page.locator("#modelCapacityDetail").boundingBox();
  assert.ok(capacity && capacity.y>=last.y+last.height-1 && capacity.y+capacity.height<=footer.y+1,
    "The capacity line follows the models and stays above the key hints");
  assert.ok(footer.y - last.y - last.height - capacity.height < 30,
    "The model picker keeps unused space around the capacity line compact");
  const header = await page.locator("#modelDialog .model-top").boundingBox();
  const automatic = await page.locator("#modelAutomatic").boundingBox();
  assert.ok(automatic.y >= header.y && automatic.y+automatic.height <= header.y+header.height,
    "Automatic model is separated from filters in the title bar.");
  assert.ok(top >= header.y + header.height && top - header.y - header.height < 16,
    "Model search follows the title bar without intervening controls.");
  await search.fill("no-model-matches-this-fixture");
  await page.locator("#modelEmpty").waitFor();
  assert.ok(Math.abs((await search.boundingBox()).y - top) <= 1, "The search stays in place when all results disappear");
  await search.press("Enter");
  assert.ok(await search.isVisible());
  await search.fill("");
  await search.press("ArrowDown");
  assert.ok(await active(rows.nth(0).locator(".model-choice")));
  await page.keyboard.press("ArrowDown");
  assert.ok(await active(rows.nth(1).locator(".model-choice")));
  if (capture) await capture("model-keyboard-navigation", page);
  await page.keyboard.press("ArrowUp");
  assert.ok(await active(rows.nth(0).locator(".model-choice")));
  await page.keyboard.press("Escape");
  assert.ok(await search.isHidden());
  assert.ok(await active(page.locator("#prompt")));
  assert.equal(await models.evaluate(button => button.value),initialModel);
  await models.click();
  await search.fill(ids[1]);
  await search.press("ArrowDown");
  const match = await page.locator("#modelList .model-choice:focus").evaluate(button => button.closest("li").dataset.model);
  await page.keyboard.press("Enter");
  assert.equal(await models.evaluate(button => button.value),match);
  assert.ok(await active(page.locator("#prompt")));
  await models.click();
  if (initialModel) {
    const originalRow = await rows.evaluateAll((items, id) => items.findIndex(item => item.dataset.model === id),initialModel);
    await rows.nth(originalRow).locator(".model-choice").click();
  } else await page.locator("#modelAutomatic").click();
};
