const path=require("node:path");
const {createInterface}=require("node:readline");
const run=require("node:util").promisify(require("node:child_process").execFile);
const assert = require("node:assert/strict");

async function enterScopedNotes(frame, {userNote,workspaceNote}) {
  await frame.getByRole("button",{name:"Memory",exact:true}).click();
  const dialog=frame.locator("#memoryDialog[open]");
  const scope=dialog.getByRole("combobox",{name:"Memory scope",exact:true});
  for (const [label,value,text] of [["Personal","user",userNote],["Workspace","workspace",workspaceNote]]) {
    await scope.selectOption({label});
    assert.equal(await scope.inputValue(),value);
    await dialog.getByRole("textbox",{name:"Note",exact:true}).fill(text);
    await dialog.getByRole("button",{name:"Save note",exact:true}).click();
    // Saving repopulates the visible list and resets the new-note form.
    await dialog.getByRole("option",{name:value+" · "+text,exact:true}).waitFor({state:"attached"});
  }
  await dialog.getByRole("button",{name:"Close memory",exact:true}).click();
}

async function chatFrame(browser) {
  const end=Date.now()+15000;
  while (Date.now()<end) {
    for (const page of browser.contexts().flatMap(c=>c.pages())) {
      for (const frame of page.frames()) {
        if (await frame.locator("#models option[value=sample]").count().catch(()=>0)) return frame;
      }
    }
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  throw Error("The isolated editor's chat control did not appear in its debugger connection.");
}

exports.chatFrame = chatFrame;
exports.verify = async function verify(notes,browser) {
  const frame=await chatFrame(browser);
  frame.page().setDefaultTimeout(10000);
  await enterScopedNotes(frame,notes);
};

exports.interact = async function interact(phase,browser,repairPrompt,requests) {
  const timeout = 90000;
  try {
    const execution=run("powershell.exe",["-NoProfile","-NonInteractive","-File",path.join(__dirname,"windows-ui.ps1"),
      "-WindowTitle",process.env.CODEFACTORY_QA_TITLE,"-ExtensionPid",String(process.pid),"-Phase",phase,
      "-RepairPrompt",repairPrompt],{timeout,windowsHide:true});
    const child=execution.child;
    async function selectOptions() {
      for await (const line of createInterface({input:child.stdout})) {
        if (!line.startsWith("CF-SELECT ")) continue;
        try {
          const {name,value}=JSON.parse(line.slice("CF-SELECT ".length));
          assert.ok(["Conversation mode","Saved conversations"].includes(name));
          const frame=await chatFrame(browser);
          const select=frame.getByRole("combobox",{name,exact:true});
          await select.selectOption({label:value},{timeout:10000});
          assert.equal(await select.locator("option:checked").textContent(),value);
          child.stdin.write("selected\n");
        } catch (error) {
          child.stdin.end("failed\n");
          throw error;
        }
      }
    }
    await Promise.all([execution,selectOptions()]);
  } catch (error) {
    const reason=error.killed ? "timed out after "+timeout/1000+" seconds." : "failed.";
    const frame=await chatFrame(browser).catch(()=>null);
    const status=await frame?.locator("#status").textContent({timeout:2000}).catch(()=>"");
    throw new Error("Native editor phase "+phase+" "+reason+" Status: "+JSON.stringify(status)+
      ". Recent fixture requests: "+requests.slice(-4).join(", ")+". "+(error.stderr?.trim() || error.message));
  }
};
