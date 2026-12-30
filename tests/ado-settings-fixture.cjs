const assert=require("node:assert/strict");

exports.verify=async function verify(page,desktop=false) {
  await page.locator(desktop ? "#settingsToggle" : "#moreActions").click();
  await page.locator("#adoSettings").click();
  const dialog=page.locator("#adoDialog");
  await dialog.locator("#adoFields:enabled").waitFor();
  const name=dialog.getByRole("textbox",{name:"Name",exact:true});
  if (desktop) {
    const missing=dialog.locator("#adoRequired");
    const collection=missing.getByRole("button",{name:"Collection URL"});
    await collection.click();
    assert.ok(await dialog.locator("#adoCollection").evaluate(field=>field===document.activeElement));
    await dialog.locator("#adoCollection").fill("https://ado.example.invalid");
    assert.ok(await collection.isHidden());
    await missing.getByRole("button",{name:"Name",exact:true}).click();
    assert.ok(await name.evaluate(field=>field===document.activeElement));
    await dialog.locator("#adoCollection").fill("invalid");
    await name.focus();
    await dialog.locator("#adoCollectionProblem").waitFor();
    assert.equal(await dialog.locator("#adoCollection").getAttribute("aria-invalid"),"true");
  }
  await name.fill("sample");
  await dialog.getByLabel("Collection URL").fill("https://ado.example.invalid/tfs/Collection");
  if (desktop) {
    await dialog.locator("#adoCollectionProblem").waitFor({state:"hidden"});
    assert.equal(await dialog.locator("#adoCollection").getAttribute("aria-invalid"),null);
    await dialog.locator("#adoCollection").fill("https://ado.example.invalid/tfs/Collection/Sample/_git/example");
    await dialog.getByRole("button",{name:"Save connection"}).click();
    assert.match(await dialog.locator("#adoStatus").innerText(),/before saving/);
    await dialog.locator("#adoCollectionHint button").click();
    assert.equal(await dialog.locator("#adoRepository").inputValue(),"example");
    assert.equal(await dialog.locator("#adoCollection").inputValue(),"https://ado.example.invalid/tfs/Collection");
    await dialog.locator("#adoPatEnv").fill("$env:AZURE_DEVOPS_PAT");
    await dialog.locator("#adoTokenHint button").click();
    await dialog.locator("#adoUndoDefaults").click();
    assert.equal(await dialog.locator("#adoProject").inputValue(),"");
    await dialog.locator("#adoCollectionHint button").click();
    await dialog.locator("#adoDefaults summary").click();
    await dialog.press("Escape");
    await page.locator("#settingsKeepEditing").click();
    assert.equal(await dialog.locator("#adoProject").inputValue(),"Sample");
    assert.ok(await dialog.locator("#adoProject").isHidden());
    assert.ok(await dialog.locator("#adoTest").isHidden());
    await dialog.locator("#adoDefaults summary").click();
  }
  await dialog.getByLabel("Default project").fill("Sample");
  const variable=dialog.getByLabel(desktop ? "Environment variable name" : "PAT environment variable");
  assert.equal(await variable.inputValue(),"AZURE_DEVOPS_PAT");
  await dialog.getByRole("button",{name:"Save connection"}).click();
  await dialog.locator("#adoStatus").filter({hasText:"Saved."}).waitFor();
  assert.equal(await dialog.getByLabel("Connection",{exact:true}).inputValue(),"sample");
  if (desktop) {
    await dialog.locator("#adoSaved").selectOption("");
    await dialog.locator("#adoName").fill("sample");
    await dialog.locator("#adoCollection").fill("https://dev.azure.com/West");
    await dialog.getByRole("button",{name:"Save connection"}).click();
    assert.match(await dialog.locator("#adoStatus").innerText(),/already points/);
    await dialog.locator("#adoSaved").selectOption("sample");
    await page.locator("#settingsDiscard").click();
    assert.equal(await dialog.locator("#adoCollection").inputValue(),"https://ado.example.invalid/tfs/Collection");
    await dialog.locator("#adoCollection").fill("https://ado.example.invalid/tfs/NewCollection");
    await dialog.locator("#adoSaved").selectOption("");
    await page.locator("#settingsKeepEditing").click();
    assert.equal(await dialog.locator("#adoSaved").inputValue(),"sample");
    assert.equal(await dialog.locator("#adoCollection").inputValue(),"https://ado.example.invalid/tfs/NewCollection");
  }
  await dialog.getByLabel("Sign-in").selectOption("windows");
  assert.ok(await variable.isDisabled());
  await dialog.getByRole("button",{name:"Remove connection"}).click();
  await page.locator("#settingsDiscardHeading").filter({hasText:"sample"}).waitFor();
  await page.locator("#settingsKeepEditing").click();
  assert.equal(await dialog.locator("#adoAuth").inputValue(),"windows");
  await dialog.locator("#adoStatus").filter({hasText:"Unsaved changes"}).waitFor();
  await dialog.getByRole("button",{name:"Remove connection"}).click();
  await page.locator("#settingsDiscard").click();
  await dialog.locator("#adoSaved option:only-child").waitFor({state:"attached"});
  await dialog.locator("#adoStatus").filter({hasText:"Removed connection"}).waitFor();
  await dialog.getByRole("button",{name:"Close",exact:true}).click();
  if (desktop && await page.locator("#closeSettings").isVisible()) await page.locator("#closeSettings").click();
};
