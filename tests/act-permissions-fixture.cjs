const assert = require("node:assert/strict");

async function verify(frame, resume) {
  const dialog = frame.locator("#actPermissionsDialog");
  const scope = dialog.getByLabel("Apply to");
  const read = dialog.locator("#permissionRead");
  const web = dialog.locator("#permissionWeb");
  const trigger = state => frame.getByRole("button", {name:"Permissions · " + state, exact:true});
  const open = async (state,expectedScope="conversation") => {
    await trigger(state).click();
    await dialog.locator("#permissionScope:enabled").waitFor();
    assert.equal(await scope.inputValue(), expectedScope);
  };
  const apply = async () => {
    const selected=await scope.locator("option:checked").textContent();
    if (segmented) assert.match(selected,/ · edited$/);
    const label=await scope.inputValue()==="conversation" ? "Apply to this chat" :
      selected.replace(/ · edited$/,"")==="This and future conversations" ? "Apply and save as default" : "Save defaults";
    await dialog.getByRole("button", {name:label, exact:true}).click();
    await dialog.waitFor({state:"hidden"});
  };

  await frame.waitForFunction(() => !!document.getElementById("sessions").value);
  const saved = await frame.locator("#sessions").inputValue();
  const mode = frame.getByRole("combobox",{name:"Conversation mode"});
  const editor = await frame.locator("#workspaceSidebar").count() === 0;
  const modeColors = new Set();
  for (const value of ["ask","act","plan","act"]) {
    // The VS Code select changes locally before the extension saves the mode.
    // Observe the matching session's acknowledgment before testing the button.
    if (editor) await mode.evaluate((field,{saved,value})=>{
      delete field.dataset.savedMode;
      const receive=({data})=>{
        if (data?.type!=="workflowState" || data.sessionId!==saved || data.state?.mode!==value) return;
        field.dataset.savedMode=value;
        window.removeEventListener("message",receive);
      };
      window.addEventListener("message",receive);
    },{saved,value});
    await mode.selectOption(value);
    if (editor) await frame.locator('#mode[data-saved-mode="'+value+'"]').waitFor({state:"attached",timeout:30000});
    await frame.locator(value === "act" ? "#actPermissions:visible" : "#actPermissions[hidden]").waitFor({state:"attached"});
    modeColors.add(await mode.evaluate(control=>getComputedStyle(control).borderInlineStartColor));
  }
  assert.equal(modeColors.size,3);
  assert.equal(await trigger("Auto-allow reads").getAttribute("data-automatic"),"false");
  assert.equal(await trigger("Auto-allow reads").getAttribute("aria-description"),"Act can read and search files without asking. Open to change approval rules.");
  await open("Auto-allow reads");
  assert.equal(await web.isChecked(), false);
  await web.check();
  const segmented = await read.getAttribute("type") === "radio";
  const full = dialog.getByLabel(segmented ? "Allow every action" : "Full Automatic",{exact:true});
  if (segmented) {
    assert.equal(await dialog.locator("#permissionCount").innerText(),"Custom · 2 automatic · 4 ask");
    assert.equal(await dialog.getByRole("radiogroup").count(),6);
    assert.ok(await dialog.getByRole("radiogroup",{name:"Search the web"}).getByRole("radio",{name:"Auto"}).isChecked());
    assert.equal(await full.evaluate(input=>input.indeterminate),false);
  }
  assert.equal(await dialog.locator("#permissionSummary").textContent(),segmented ? "This chat · Effective now · Automatic for reads\nAfter applying · Act can read and search files and search the web without asking." : "Custom · 2 of 6 allowed");
  await apply();
  assert.match(await trigger("Auto-allow reads, web searches").getAttribute("aria-description"),/read and search files and search the web without asking/);
  await open("Auto-allow reads, web searches");
  assert.equal(await dialog.locator("#permissionMcp").isChecked(), false);
  await full.check();
  assert.equal(await dialog.locator("#permissionConversations").isChecked(),true);
  await dialog.getByRole("button", {name:"Cancel"}).click();
  if (await frame.locator("#permissionLeave").count()) {
    await frame.locator("#permissionLeave[open]").waitFor();
    await frame.locator("#discardPermissions").click();
    await dialog.waitFor({state:"hidden"});
  }
  await open("Auto-allow reads, web searches");
  assert.equal(await full.isChecked(), false);
  await full.check();
  await apply();
  assert.match(await trigger("Full Automatic").getAttribute("aria-description"),/read and search files, edit files, run commands, use MCP tools, search the web, and read other conversations without asking/);
  assert.equal(await trigger("Full Automatic").getAttribute("data-automatic"),"true");
  await open("Full Automatic");
  await scope.selectOption("defaults");
  assert.equal(await full.isChecked(), false);
  assert.equal(await web.isChecked(), false);
  if (segmented) {
    await read.press("ArrowLeft");
    assert.ok(await dialog.locator("#permissionReadAsk").isChecked());
  } else await read.uncheck();
  await apply();

  await trigger("Full Automatic").waitFor();
  const model = frame.locator("#models");
  await model.click();
  await frame.locator('#modelList [data-model="quick-edit"] .model-choice').click();
  await frame.locator("#new").click();
  assert.match(await trigger("Ask every time").getAttribute("aria-description"),/require approval/);
  assert.equal(await model.evaluate(button => button.value), "");
  await open("Ask every time","defaults");
  await read.check();
  await apply();
  await trigger("Auto-allow reads").waitFor();

  await resume(saved);
  await open("Full Automatic");
  assert.equal(await model.evaluate(button => button.value), "quick-edit");
  await full.uncheck();
  await read.check();
  await apply();
  await trigger("Auto-allow reads").waitFor();
  await model.click();
  await frame.locator("#modelAutomatic").click();
}

module.exports = {verify};
