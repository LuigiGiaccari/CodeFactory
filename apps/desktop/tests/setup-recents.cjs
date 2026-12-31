const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

async function screenshot(page,name) {
  const dir = process.env.CODEFACTORY_QA_SCREENSHOT_DIR;
  if (!dir) return;
  await fs.mkdir(dir,{recursive:true});
  await page.screenshot({path:path.join(dir,name+".png")});
}

module.exports = async function setupRecents({app,page,home,one,profile,settings,selectPath,model,pass}) {
  const prompt = page.locator("#prompt");
  const send = page.locator("#send");
  const welcome = page.locator("#setupActions");
  const menu = page.locator("#workspaceMenuToggle");
  await page.locator("#welcomeProfile").waitFor();
  await page.locator("#welcomeWorkspace").waitFor();
  assert.ok(await page.locator("#chat").isVisible(),"First-run setup retains the transcript layout");
  assert.equal(await send.isDisabled(),true);
  await prompt.fill("Review the test workspace");
  await screenshot(page,"desktop-setup");
  const peer = await openTab(app,()=>page.locator("#newConversationTab").click());
  await peer.locator("#welcomeProfile").waitFor();
  await focusTab(app,page);
  await selectPath(app,page,"#welcomeProfile",profile);
  await page.locator("#modelList [data-model="+model+"]").waitFor({state:"attached"});
  await peer.locator("#modelList [data-model="+model+"]").waitFor({state:"attached"});
  await focusTab(app,peer);
  await closeTab(peer);
  assert.equal(await page.locator("#welcomeProfile").isVisible(),false);
  assert.equal(await send.isDisabled(),true);
  const note = path.join(home,"intro.txt");
  await fs.writeFile(note,"Review this example.");
  await selectPath(app,page,"#attach",note);
  const previewNote = page.getByRole("button",{name:"Preview intro.txt",exact:true});
  await previewNote.waitFor();
  if (process.platform === "win32") {
    await app.evaluate((_,settings) => {
      const files = process.getBuiltinModule("node:fs/promises");
      const rename = files.rename;
      // Model one settings reader that briefly denies Windows delete sharing.
      files.rename = async (from,to) => {
        if (to !== settings) return rename(from,to);
        files.rename = rename;
        throw Object.assign(new Error("Settings file is briefly in use."),{code:"EPERM",syscall:"rename"});
      };
    },settings);
  }
  await selectPath(app,page,"#welcomeWorkspace",one);
  try {
    await welcome.waitFor({state:"hidden"});
  } catch (error) {
    const status = await page.locator("#status").textContent({timeout:1000}).catch(() => "(unavailable)");
    throw new Error(error.message + "\nDesktop status: " + (status || "(empty)"),{cause:error});
  }
  assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).workspace,one);
  // Selecting the folder dismisses setup before the host restores the draft's model.
  await page.locator("#send:enabled").waitFor();
  assert.equal(await prompt.inputValue(),"Review the test workspace");
  await previewNote.click();
  await page.getByText("Review this example.",{exact:true}).waitFor();
  await page.locator("#removeAttachment").click();
  await page.locator("#attachmentsDialog").waitFor({state:"hidden"});
  await prompt.fill("");
  const broken = path.join(home,"invalid.json");
  await fs.writeFile(broken,"{");
  await selectPath(app,page,"#setup",broken);
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("malformed JSON"));
  assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).profile,profile);
  assert.equal(await page.locator("#activeProfile").textContent(),path.basename(profile));
  assert.equal(await send.isEnabled(),true);
  pass("First-run setup preserves the draft and keeps the working provider after an invalid replacement");
  await page.locator("#settingsToggle").click();
  await page.locator('#settingsCategories [value="settingsFiles"]').click();
  assert.equal(await page.locator('[data-settings-file="project"]').isVisible(),false);
  const preview = page.locator("#settingsFileDialog");
  await page.locator('[data-settings-file="profile"]').click();
  await preview.locator("#openSettingsFileExternally").waitFor();
  assert.equal(await preview.locator("#settingsFilePath").textContent(),await fs.realpath(profile));
  assert.equal(await preview.locator("#settingsFileContents").textContent(),await fs.readFile(profile,"utf8"));
  await app.evaluate(({shell})=>{
    const original = shell.openPath;
    shell.openPath = async file => {
      shell.openPath = original;
      globalThis.settingsFileOpened = file;
      return "No JSON file association";
    };
  });
  await preview.getByRole("button",{name:"Open in default app"}).click();
  await preview.getByText(/No JSON file association/).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.settingsFileOpened),await fs.realpath(profile));
  async function switchFile(kind) {
    const loading = await preview.evaluate(async (dialog,kind) => {
      const closed = new Promise(resolve => dialog.addEventListener("close",resolve,{once:true}));
      const done = dialog.querySelector('button[type="submit"]');
      done.click();
      document.querySelector('[data-settings-file="'+kind+'"]').click();
      const state = {
        focused:document.activeElement === done,
        path:dialog.querySelector("#settingsFilePath").textContent,
        contents:dialog.querySelector("#settingsFileContents").textContent,
        canOpen:!dialog.querySelector("#openSettingsFileExternally").hidden,
      };
      await closed;
      return state;
    },kind);
    assert.deepEqual(loading,{focused:true,path:"",contents:"",canOpen:false});
  }
  const {privateActions} = await import("../../../packages/engine/private-state.js");
  const memory = privateActions({home,config:{}});
  for (const kind of ["user","workspace"]) {
    await switchFile(kind);
    await preview.getByText(/does not exist yet/).waitFor();
    const file = await preview.locator("#settingsFilePath").textContent();
    assert.equal(path.dirname(file),path.join(await fs.realpath(home),"memory"));
    assert.match(path.basename(file),kind === "user" ? /^personal\.md$/ : /^[0-9a-f]{64}\.md$/);
    await assert.rejects(fs.stat(file),{code:"ENOENT"});
    await preview.locator("#createMemoryFromFile").click();
    await page.waitForFunction(()=>document.activeElement.id==="memoryText");
    assert.equal(await page.locator("#memoryScope").inputValue(),kind);
    assert.equal(await page.locator("#memoryText").inputValue(),"");
    await page.locator("#closeMemory").click();
    await page.locator("#settingsToggle").click();
    await page.locator('#settingsCategories [value="settingsFiles"]').click();
    await page.locator('[data-settings-file="'+kind+'"]').click();
    await preview.getByText(/does not exist yet/).waitFor();
    const note = await memory.addMemory({workspace:one,scope:kind,text:"Example "+kind+" note"});
    await switchFile(kind);
    await preview.locator("#openSettingsFileExternally").waitFor();
    assert.equal(await preview.locator("#settingsFilePath").textContent(),file);
    const raw=preview.locator("#settingsFileContents");
    assert.ok(await raw.isHidden());
    await preview.locator("#settingsMemoryNotes").getByText(note.text,{exact:true}).waitFor();
    await preview.getByRole("button",{name:"Raw Markdown"}).click();
    await raw.waitFor();
    assert.equal(await raw.textContent(),await fs.readFile(file,"utf8"));
    await memory.removeMemory({workspace:one,scope:kind,id:note.id});
  }
  await preview.getByRole("button",{name:"Done"}).click();
  await page.locator("#closeSettings").click();
  pass("Settings displays the active JSON profile, handles a missing app association, and identifies new memory files by scope");

  const copies = ["client-a","client-b"].map(parent=>path.join(home,parent,"storefront"));
  for (const dir of copies) {
    await fs.mkdir(dir,{recursive:true});
    await selectPath(app,page,"#chooseWorkspace",dir);
    await page.waitForFunction(path=>document.querySelector("#workspaceMenuToggle").title===path,dir);
  }
  await menu.click();
  const list = page.locator("#recentWorkspaces");
  assert.equal(await list.getByText("storefront",{exact:true}).count(),2);
  assert.deepEqual((await list.locator("small").allTextContents()).slice(0,2),copies.map(dir=>path.dirname(dir)).reverse());
  assert.equal(await list.locator('[aria-current="true"]').getAttribute("title"),copies[1]);
  await screenshot(page,"desktop-workspace-picker");
  await list.getByTitle(copies[0],{exact:true}).click();
  await page.waitForFunction(path=>document.querySelector("#workspaceMenuToggle").title===path,copies[0]);
  await fs.writeFile(path.join(copies[0],"README.md"),"## Test\nRun npm test.\n");
  await page.locator("#welcomeCheck").click();
  await page.locator("#guideSend:enabled").waitFor();
  assert.match(await page.locator("#guideList").innerText(),/Run npm test/);
  await page.locator("#guideSend").click();
  await page.getByRole("button",{name:"README.md:2",exact:true}).click();
  await page.waitForFunction(()=>{
    const preview=document.querySelector("#sideFilePreview");
    return preview.value.slice(preview.selectionStart,preview.selectionEnd).trim()==="Run npm test.";
  });
  await page.locator("#send:enabled").waitFor();
  await menu.click();
  assert.equal(await list.locator('[aria-current="true"]').getAttribute("title"),copies[0]);
  await list.getByTitle(one,{exact:true}).click();
  await page.waitForFunction(path=>document.querySelector("#workspaceMenuToggle").title===path,one);
  const saved = JSON.parse(await fs.readFile(settings,"utf8"));
  assert.deepEqual(saved.recentWorkspaces,[one,copies[0],copies[1]]);
  pass("Recent workspace paths disambiguate same-name folders and restore the active selection");
};
