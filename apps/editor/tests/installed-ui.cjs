const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
const repair = require("../../../tests/repair-fixture.cjs");
const flow = require("../../../tests/conversation-fixture.cjs");
const catalog = require("../../../tests/scoped-edit-fixture.cjs");

async function chatFrame(browser,exclude) {
  const end=Date.now()+15000;
  while (Date.now()<end) {
    const matches=[];
    for (const page of browser.contexts().flatMap(c=>c.pages())) {
      if (!(await page.title()).includes(process.env.CODEFACTORY_QA_TITLE)) continue;
      for (const frame of page.frames()) {
        if (frame===exclude) continue;
        const ready=await frame.locator("#modelList [data-model=sample]").count().catch(()=>0);
        if (ready && await frame.locator("#send").isVisible().catch(()=>false)) matches.push(frame);
      }
    }
    if (matches.length===1) {
      matches[0].page().setDefaultTimeout(15000);
      return matches[0];
    }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error("No unique visible CodeFactory chat in the isolated editor window.");
}

const click = (frame,name) => frame.getByRole("button",{name,exact:true}).click();
async function send(frame,prompt) {
  const composer=frame.getByRole("textbox",{name:"Message",exact:true});
  let entered;
  for (let attempt=0;attempt<3;attempt++) {
    await composer.fill(prompt);
    // Release keyboard focus before verifying the fixture on the shared desktop.
    entered=await composer.evaluate(field=>{field.blur();return field.value;});
    if (entered===prompt) break;
  }
  assert.equal(entered,prompt,"The editor composer did not retain the fixture prompt.");
  await click(frame,"Send");
  const sent=frame.locator('#chat article:has(> b:text-is("You")) > span').last();
  assert.equal(await sent.textContent(),prompt,"The editor submitted a different fixture prompt.");
  assert.equal(await composer.inputValue(),"","The editor composer should be empty after Send.");
}
async function reply(frame,text) {
  let phase="reply";
  try {
    // Streaming can finish before the host saves the turn and refreshes the
    // session. Only a matching reply in a running turn starts a completion wait.
    const check=({expected,phase})=>{
      const row=document.querySelector("#chat > article:last-child");
      if (row?.querySelector("b")?.textContent!=="CodeFactory" ||
          row.querySelector(".reply-markdown")?.textContent!==expected) return false;
      if (!document.querySelector("#send").disabled) return "ready";
      if (phase==="reply" && document.querySelector("#turnActivity")?.dataset.running==="true") return "running";
      return false;
    };
    const result=await frame.waitForFunction(check,{expected:text,phase},{timeout:20000});
    if (await result.jsonValue()==="running") {
      phase="completion";
      await frame.waitForFunction(check,{expected:text,phase},{timeout:20000});
    }
  } catch (error) {
    const observed=await frame.evaluate(expected=>{
      const chat=document.querySelector("#chat"), last=chat?.lastElementChild;
      const replies=[...document.querySelectorAll("#chat > article")]
        .filter(row=>row.querySelector("b")?.textContent==="CodeFactory");
      const body=row=>row?.querySelector(".reply-markdown")?.textContent;
      return {visibility:document.visibilityState,sendDisabled:document.querySelector("#send")?.disabled,
        running:document.querySelector("#turnActivity")?.dataset.running==="true",
        lastElement:last?.tagName,lastAuthor:last?.querySelector("b")?.textContent,
        lastAssistant:body(replies.at(-1))?.slice(0,500),
        matchedEarlier:replies.some(row=>row!==last && body(row)===expected)};
    },text).catch(readError=>({readError:readError.message}));
    throw Error("Expected idle editor reply "+JSON.stringify(text)+" during "+phase+", observed "+JSON.stringify(observed)+". "+error.message);
  }
}
exports.reply=reply;
async function fresh(frame) {
  // An empty chat can already be on screen before the host processes New.
  // Wait for this navigation's clear and ready messages before entering text.
  await frame.evaluate(()=>{
    const sessions=document.getElementById("sessions");
    delete sessions.dataset.newChatReady;
    let cleared=false;
    const receive=({data})=>{
      if (data?.type==="clear") cleared=true;
      if (cleared && data?.type==="ready" && !data.sessionId) {
        sessions.dataset.newChatReady="true";
        window.removeEventListener("message",receive);
      }
    };
    window.addEventListener("message",receive);
  });
  await click(frame,"New conversation");
  await frame.waitForFunction(()=>document.querySelector("#sessions").dataset.newChatReady==="true" &&
    document.querySelector("#chat").childElementCount===0 &&
    !document.querySelector("#sessions").value && document.querySelector("#report").hidden);
}
async function select(frame,name,label) {
  const control=frame.getByRole("combobox",{name,exact:true});
  await control.selectOption({label});
  assert.equal(await control.locator("option:checked").textContent(),label);
}

async function skillControls(frame,workspace,vscode) {
  const folder=path.join(workspace,".codefactory","skills","fixture-review");
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,"SKILL.md"),"---\nname: Fixture review\n---\nRead the review checklist.");
  await fresh(frame);
  const dialog=frame.locator("#customizationsDialog");
  const availability=dialog.getByRole("switch",{name:"Enable Fixture review in this workspace",exact:true});
  const use=dialog.getByRole("checkbox",{name:"Use Fixture review in this chat",exact:true});
  await frame.locator("#customizations").click();
  await dialog.getByRole("heading",{name:"Built-in skills"}).waitFor();
  await dialog.locator(".resource-row").filter({hasText:"Open conversations"}).getByText("On demand",{exact:true}).waitFor();
  await availability.uncheck();
  await frame.waitForFunction(()=>!document.querySelector("#resourceFields").disabled &&
    document.querySelector('[aria-label="Use Fixture review in this chat"]').disabled);
  await dialog.locator("#cancelCustomizations").click();
  await frame.locator("#customizations").click();
  await availability.waitFor();
  await frame.waitForFunction(()=>!document.querySelector("#resourceFields").disabled);
  assert.equal(await availability.isChecked(),false);
  await availability.check();
  await use.check();
  await dialog.locator("#saveCustomizations").click();
  await dialog.waitFor({state:"hidden"});
  await send(frame,"Apply the fixture review checklist.");
  await reply(frame,"editor result");
  await frame.locator("#loadedSkillsSummary").filter({hasText:"Loaded skill · Fixture review"}).waitFor();
  await frame.locator("#loadedSkills summary").click();
  assert.match(await frame.locator("#loadedSkillsList").innerText(),/Fixture review · ~[\d,]+ tokens/);
  const title=vscode.window.tabGroups.activeTabGroup.activeTab.label.replace(/^CodeFactory · /,"");
  await select(frame,"Conversation mode","Ask");
  await send(frame,flow.prompts.openChats);
  await reply(frame,"CodeFactory in this VS Code window — 1 open chat: "+title+".");
}

async function native(phase,action,file) {
  const args=["-NoProfile","-NonInteractive","-File",path.join(__dirname,"windows-ui.ps1"),
    "-Phase",phase,"-EditorPid",process.env.CODEFACTORY_QA_EDITOR_PID,"-Action",action];
  if (file) args.push("-FilePath",file);
  await execFile("powershell.exe",args,{timeout:70000,windowsHide:true});
}

async function report(frame) {
  await click(frame,"Report a bug");
  const form=frame.locator("#reportDialog[open]");
  await form.locator("#diagnosticSummary").filter({hasText:/Latest turn/}).waitFor();
  assert.equal(await form.locator("#includeTranscript").isChecked(),false);
  await form.locator("#automaticIssues").check();
  await click(form,"Cancel");
  await click(frame,"Conversation actions");
  await click(frame,"Report conversation");
  await frame.waitForFunction(()=>!document.querySelector("#automaticIssues").disabled);
  assert.equal(await form.locator("#automaticIssues").isChecked(),false);
  await form.getByRole("textbox",{name:"Describe the problem",exact:true}).fill("Review this answer.");
  await click(form,"Save local report");
  await form.locator("#localReportPath").waitFor();
  await form.locator("#dismissReport").click();
  await click(frame,"Preview GitHub issue");
  const preview=frame.locator("#issueDialog[open]");
  assert.ok(await preview.getByRole("textbox",{name:"Issue title",exact:true}).inputValue());
  assert.ok(await preview.getByRole("textbox",{name:"Issue body",exact:true}).inputValue());
  await click(preview,"Cancel");
  await preview.waitFor({state:"hidden"});
}

async function planAndCompact(frame,workspace,checkpoint) {
  await fresh(frame);
  await select(frame,"Conversation mode","Ask");
  await send(frame,flow.prompts.ask);
  await reply(frame,"Tool failed: Ask mode is read-only.");
  await select(frame,"Conversation mode","Plan");
  await send(frame,flow.prompts.plan);
  await native("PlanAndCompact","ApproveEdit");
  await reply(frame,"Wrote PLAN.md");
  await click(frame,"View plan");
  assert.equal(await frame.locator("#planDialog[open] #planText").textContent(),flow.plan);
  await checkpoint("Verified saved plan contents");
  await click(frame,"Close saved plan");
  await select(frame,"Conversation mode","Act");
  await assert.rejects(fs.stat(path.join(workspace,"workflow.txt")),{code:"ENOENT"});
  await click(frame,"Execute plan");
  await native("PlanAndCompact","ApproveEdit");
  await reply(frame,"Wrote workflow.txt");
  const before=Number(/Compactions: (\d+)/.exec(await frame.locator("#workflowState").innerText())?.[1] || 0);
  await click(frame,"Conversation actions");
  await click(frame,"Compact context");
  await frame.waitForFunction(count=>document.querySelector("#workflowState").textContent.includes("Compactions: "+count)
    && document.querySelector("#status").textContent==="Context compacted.",before+1);
}

async function memory(frame) {
  await fresh(frame);
  await send(frame,flow.prompts.decision);
  await reply(frame,"Understood.");
  const receipt=frame.locator("#memoryNotices > div").filter({hasText:flow.prompts.decision});
  await frame.locator("#chat .memory-outcome").filter({hasText:"1 project note"}).waitFor();
  await click(receipt,"View");
  await frame.waitForFunction(expected=>document.querySelector("#memoryText").value===expected,flow.prompts.decision);
  assert.equal(await frame.locator("#memoryOrigin").isEnabled(),true);
  await click(frame,"Close memory");
  await click(receipt,"Undo");
  await receipt.waitFor({state:"detached"});
  await click(frame.locator("#chat .memory-outcome").filter({hasText:"1 project note"}),"View project note");
  await frame.getByText("This note has been removed.",{exact:true}).waitFor();
  await click(frame,"Close memory");
  await click(frame,"Conversation actions");
  await click(frame,"Memory");
  const dialog=frame.locator("#memoryDialog[open]");
  assert.equal(await dialog.locator("option").filter({hasText:flow.prompts.decision}).count(),0);
  await require("./memory-levels.cjs")(frame);
  for (const [label,text] of [["User",flow.userNote],["Project · current folder",flow.workspaceNote]]) {
    await select(dialog,"Memory scope",label);
    await select(dialog,"Apply note","Always apply");
    await dialog.getByRole("textbox",{name:"Note",exact:true}).fill(text);
    await click(dialog,"Save note");
    await dialog.getByRole("option",{name:label+" · "+text,exact:true}).waitFor({state:"attached"});
  }
  await click(dialog,"Close memory");
}

async function worktree(frame,workspace,vscode,checkpoint) {
  const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith("GIT_")));
  const git=(...args)=>execFile("git",["-C",workspace,"-c","user.name=Tester","-c","user.email=tester@example.invalid",...args],
    {env:gitEnv,windowsHide:true});
  const target=path.join(workspace,"workflow.txt");
  await fs.writeFile(target,"task baseline");
  await git("config","core.autocrlf","false");
  await git("add","--","workflow.txt");
  await git("commit","-qm","Fixture baseline");
  await require("./git-review-ui.cjs").verify(frame,"task baseline");
  const opened=vscode.window.visibleTextEditors.find(editor=>editor.document.uri.fsPath===target);
  assert.ok(opened,"The review finding opens the source file in VS Code.");
  assert.equal(opened.selection.start.line,0);
  assert.equal(opened.document.getText(opened.selection),"task baseline");
  await require("./conversation-tools.cjs").openTools(frame);
  // The split editor can scroll the trigger out of its toolbar while the menu is open.
  await frame.locator(".chat-toolbar").evaluate(toolbar=>{toolbar.scrollTop=0;});
  await click(frame,"Worktrees");
  const dialog=frame.locator("#treesDialog[open]");
  // Opening the form before the checkout loads invalidates its preview when
  // the list arrives. Let the initial Git scan finish before changing the title.
  await dialog.locator("#treeCurrentBranch").filter({hasText:/\S/}).waitFor({state:"attached",timeout:60_000});
  async function waitForBase() {
    await dialog.locator('#treeCreate:enabled, #treeBase[aria-invalid="true"], #treeInitial:not([hidden])')
      .first().waitFor({state:"attached",timeout:60_000});
    assert.ok(await dialog.locator("#treeCreate").isEnabled(),await dialog.locator("#treeSource").textContent());
  }
  await dialog.locator("#treeCreateForm summary").click();
  await waitForBase();
  await dialog.getByRole("textbox",{name:"Worktree title",exact:true}).fill("Workflow isolation");
  await waitForBase();
  const destination=await dialog.locator("#treeCreateDestination").textContent();
  assert.match(destination,/\/workflow-isolation-/);
  await checkpoint("Verified worktree base and destination");
  await click(dialog,"Create worktree");
  await frame.waitForFunction(base=>document.querySelector("#treesDialog[open] #treeList option:checked") &&
    !document.querySelector("#treeApply").disabled && document.querySelector("#location").textContent!==base,
    path.basename(workspace),{timeout:60_000});
  const id=await dialog.locator("#treeList").inputValue();
  const registry=path.join(process.env.CODEFACTORY_HOME,"task-worktrees");
  const tree=JSON.parse(await fs.readFile(path.join(registry,id+".json"),"utf8"));
  assert.equal(path.dirname(await fs.realpath(tree.workspace)),await fs.realpath(workspace+".worktrees"));
  assert.ok(destination.includes(tree.branch));
  // The open form refreshes the consumed destination after creation. Its Git
  // work shares the host queue with the next turn and its native approval.
  await waitForBase();
  assert.notEqual(await dialog.locator("#treeCreateDestination").textContent(),destination);
  await click(dialog,"Close worktrees");
  await send(frame,flow.prompts.write);
  await native("TaskWorktree","ApproveEdit");
  await reply(frame,"Wrote workflow.txt");
  assert.equal(await fs.readFile(target,"utf8"),"task baseline");
  assert.equal(await fs.readFile(path.join(tree.workspace,"workflow.txt"),"utf8"),flow.contents);
  await checkpoint("Verified isolated worktree edit");
  await fs.writeFile(path.join(tree.workspace,"task-only.txt"),"task work");
  await click(frame,"Conversation actions");
  await click(frame,"Worktrees");
  await click(dialog,"Apply changes");
  await native("TaskWorktree","Confirm");
  await dialog.getByText("Worktree changes applied.",{exact:true}).waitFor({timeout:60_000});
  assert.equal(await fs.readFile(path.join(workspace,"task-only.txt"),"utf8"),"task work");
  await checkpoint("Verified applied worktree file");
  await click(dialog,"Use primary workspace");
  await frame.waitForFunction(base=>document.querySelector("#location").textContent===base &&
    document.querySelector("#workflowState").textContent==="",
    path.basename(workspace));
  await dialog.locator("#treeList").selectOption(id);
  await click(dialog,"Remove worktree");
  await native("TaskWorktree","Confirm");
  await checkpoint("Confirmed removal of the applied worktree");
  await dialog.getByText("Worktree removed.",{exact:true}).waitFor({timeout:60_000});
  await assert.rejects(fs.stat(tree.workspace),{code:"ENOENT"});
  await assert.rejects(fs.stat(path.join(registry,id+".json")),{code:"ENOENT"});
  await click(dialog,"Close worktrees");
  await dialog.waitFor({state:"hidden"});
}

async function exercise(phase,frame,workspace,vscode,checkpoint) {
  if (phase==="Report") {
    await report(frame);
  } else if (phase==="Deny" || phase==="Approve") {
    await send(frame,phase==="Deny" ? "Propose an edit to decline." : "Propose an edit to approve.");
    await native(phase,phase==="Deny"?"DeclineEdit":"ApproveEdit");
    await reply(frame,"editor result");
  } else if (phase==="DenyCommand" || phase==="Repair") {
    if (phase==="DenyCommand") {
      await require("./conversation-tools.cjs").clickTool(frame,"#toggleSuggestions");
      await frame.waitForFunction(()=>document.querySelector("#toggleSuggestions").getAttribute("aria-pressed")==="false");
    }
    await send(frame,repair.prompt);
    await native(phase,phase==="Repair"?"Repair":"DeclineCommand");
    await reply(frame,phase==="Repair"?repair.success:repair.denied);
  } else if (phase==="ResumeRepair") {
    const sessions=frame.getByRole("combobox",{name:"Saved conversations",exact:true});
    await sessions.selectOption({label:repair.prompt});
    await reply(frame,repair.success);
    assert.equal(await sessions.locator("option:checked").textContent(),repair.prompt);
    await report(frame);
  } else if (phase==="PlanAndCompact") {
    await planAndCompact(frame,workspace,checkpoint);
  } else if (phase==="Memory") {
    await memory(frame);
  } else if (phase==="RecallAndImport") {
    await fresh(frame);
    await send(frame,flow.prompts.remember);
    await reply(frame,flow.userNote+" "+flow.workspaceNote);
    const file=path.join(path.dirname(process.env.CODEFACTORY_QA_RECEIPT),"selected.json");
    await click(frame,"Import conversation");
    await native(phase,"SelectFile",file);
    await reply(frame,"Previously chose amber.");
    await send(frame,flow.prompts.continue);
    await reply(frame,"Amber confirmed.");
  } else if (phase==="TaskWorktree") {
    await worktree(frame,workspace,vscode,checkpoint);
  } else if (phase==="DeclineEdit" || phase==="AcceptEdit") {
    await fresh(frame);
    if (phase==="DeclineEdit") {
      await click(frame,"Conversation actions");
      await click(frame,"Instructions");
      const dialog=frame.locator("#rulesDialog[open]");
      await dialog.getByRole("textbox",{name:"Workspace path",exact:true}).fill(catalog.target);
      await click(dialog,"Show sources");
      await dialog.locator("#ruleSources li").filter({hasText:"catalog/AGENTS.md"}).waitFor();
      assert.equal(await dialog.locator("#ruleSources li").filter({hasText:"unrelated"}).count(),0);
      await click(dialog,"Close instructions");
    }
    await send(frame,catalog.prompt);
    await native(phase,phase==="DeclineEdit"?"RejectPatch":"AcceptPatch");
    await reply(frame,phase==="DeclineEdit"?catalog.declined:catalog.accepted);
  } else throw Error("Unknown installed editor phase "+phase);
}

exports.chatFrame = chatFrame;
exports.dismissStartupWarning = async function(page) {
  // VS Code can leave this sticky warning open after a slow extension host starts.
  const warning=page.locator(".notifications-toasts .notification-toast")
    .filter({has:page.getByText("Extension host did not start in 10 seconds, that might be a problem.",{exact:true})})
    .filter({has:page.getByRole("button",{name:"Reload Window",exact:true})});
  if (!await warning.isVisible()) return;
  await warning.hover();
  await warning.getByRole("toolbar",{name:"Notification Actions",exact:true})
    .getByRole("button",{name:/^Clear Notification(?: \([^)]+\))?$/}).click();
  await warning.waitFor({state:"hidden"});
};
exports.language=async function(browser,vscode) {
  await vscode.commands.executeCommand("codefactory.open");
  const frame=await chatFrame(browser);
  await exports.dismissStartupWarning(frame.page());
  await require("./language-flow.cjs").verify(frame,vscode,{fresh,send,reply,native});
};
exports.advanced = async function(browser,vscode,probe,checkpoint) {
  const workspace=vscode.workspace.workspaceFolders[0].uri.fsPath;
  await vscode.commands.executeCommand("codefactory.open");
  const frame=await chatFrame(browser);
  let phase="conversation Markdown";
  try {
    await require("./markdown-ui.cjs")(frame,false);
    const linkedFile = path.join(workspace,"conversation link.txt");
    await fs.writeFile(linkedFile,"first line\nsecond line\n");
    const linkText = "[Open the second line](<"+require("node:url").pathToFileURL(linkedFile).href+"#L2>)";
    await frame.evaluate(text=>window.dispatchEvent(new MessageEvent("message",{data:{
      type:"resumed",history:[{role:"assistant",text}]
    }})),linkText);
    await frame.getByRole("button",{name:"Open the second line",exact:true}).click();
    const atRequestedLine = () => {
      const editor = vscode.window.activeTextEditor;
      return editor && path.relative(linkedFile,editor.document.uri.fsPath)==="" && editor.selection.start.line===1;
    };
    for (let i=0; i<100 && !atRequestedLine(); i++)
      await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(path.relative(linkedFile,vscode.window.activeTextEditor?.document.uri.fsPath || ""),"");
    assert.equal(vscode.window.activeTextEditor.selection.start.line,1);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await vscode.commands.executeCommand("codefactory.open");
    await checkpoint(phase);
    phase="restart";
    await require("./restart-ui.cjs").verify(frame,{
      workspace,send:text=>send(frame,text),reply:text=>reply(frame,text),fresh:()=>fresh(frame),
      approveEdit:async action=>{await action();await native(phase,"ApproveEdit");},
    });
    await checkpoint(phase);
    phase="background jobs";
    await require("./jobs-ui.cjs").verify(frame,{workspace,checkpoint,approveJob:async action=>{
      await action();await native(phase,"ApproveCommand");
    }});
    await checkpoint(phase);
    phase="concurrent conversations";
    await require("./parallel-ui.cjs").verify(frame,{probe,openSecond:async()=>{
      const group = vscode.window.tabGroups.activeTabGroup;
      const first = group.activeTab;
      await frame.getByRole("button",{name:"New conversation tab",exact:true}).click();
      const recipient=await chatFrame(browser,frame);
      const second = group.activeTab;
      assert.equal(group,vscode.window.tabGroups.activeTabGroup);
      assert.ok(first !== second && group.tabs.includes(first) && group.tabs.includes(second));
      const focus = async tab => {
        const index = group.tabs.indexOf(tab);
        assert.ok(index >= 0);
        await frame.page().locator(".editor-group-container.active .tabs-container .tab").nth(index).click();
      };
      return {recipient,focusSender:()=>focus(first),focusRecipient:()=>focus(second),close:async()=>{
        assert.ok(await vscode.window.tabGroups.close(second));
        await focus(first);
      }};
    }});
    await checkpoint(phase);
    phase="long conversations and suggestions";
    await require("./quality-ui.cjs").verify(frame,{workspace,checkpoint});
    await checkpoint(phase);
    phase="skills and agents";
    await skillControls(frame,workspace,vscode);
    await checkpoint(phase);
    phase="conversation links";
    await fresh(frame);
    const url="https://example.test/guide";
    await send(frame,"Review [the guide]("+url+").");
    await reply(frame,"editor result");
    await frame.locator('#chat a[href="'+url+'"]').click({modifiers:["Shift"]});
    const chooser=frame.page().getByRole("dialog").filter({hasText:"Where would you like to open this link?"});
    await chooser.getByText(url,{exact:true}).waitFor();
    assert.ok(await chooser.getByRole("button",{name:"Built-in browser"}).isVisible());
    assert.ok(await chooser.getByRole("button",{name:"Default browser"}).isVisible());
    await chooser.getByRole("button",{name:"Cancel"}).click();
    await checkpoint(phase);
  } catch (error) {
    const status=await frame.locator("#status").textContent({timeout:1000}).catch(()=>"");
    throw Error("Installed editor "+phase+" failed. Status: "+JSON.stringify(status)+". "+error.message);
  }
};
exports.interact = async function(phase,browser,vscode,requests,checkpoint) {
  let frame;
  try {
    await vscode.commands.executeCommand("codefactory.open");
    frame=await chatFrame(browser);
    const workspace=vscode.workspace.workspaceFolders[0].uri.fsPath;
    await frame.waitForFunction(base=>document.querySelector("#location").textContent===base,path.basename(workspace));
    await exercise(phase,frame,workspace,vscode,checkpoint);
  } catch (error) {
    const status=await frame?.locator("#status").textContent({timeout:1500}).catch(()=>"");
    const dialog=await frame?.locator("dialog[open]").getAttribute("id",{timeout:500}).catch(()=>"");
    throw Error("Installed editor phase "+phase+" failed. Status: "+JSON.stringify(status)+", dialog: "+
      JSON.stringify(dialog)+", recent fixture requests: "+requests.slice(-4).join(", ")+". "+(error.stderr?.trim() || error.message));
  }
};
