const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
const observeWorkflowAction = require("./observe-workflow-action.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const fixture = require("../../../tests/conversation-fixture.cjs");
const catalog = require("../../../tests/scoped-edit-fixture.cjs");
const { openTools, clickTool } = require("../../editor/tests/conversation-tools.cjs");

module.exports = async ({app,page,home,port,calls,probe,queueApproval,openReview,selectPath,selectSetting,send,waitIdle,pass,followupCount,restartDesktop}) => {
  const project = path.join(home,"workflow-project"), second = path.join(home,"workflow-other");
  await Promise.all([project,second].map(dir => fs.mkdir(dir)));
  const git = (...args) => exec("git",args,{cwd:project,windowsHide:true,timeout:10000});
  await git("init","-q");
  await git("config","core.autocrlf","false");
  const delivery=require("./project-delivery.cjs");
  await delivery.seedActions(project);
  await git("add",".codefactory/actions.json","build tools/check.cjs");
  await git("-c","user.name=Tester","-c","user.email=tester@example.invalid","commit","--allow-empty","-qm","Start fixture");
  const config = path.join(home,"workflow-profile.json");
  const settings = fixture.profile(port);
  settings.compaction.strategy="summary";
  settings.models.push({id:"plan-executor"});
  settings.profiles.push({id:"reviewed-plans",pool:["plan-executor"],rules:[]});
  await fs.writeFile(config, JSON.stringify(settings));
  await selectPath(app,page,"#setup",config);
  await page.locator("#modelList [data-model=sample]").waitFor({state:"attached"});
  async function choose(dir) {
    await selectPath(app,page,"#chooseWorkspace",dir);
    await page.waitForFunction(value => document.querySelector("#location").textContent === value, path.basename(dir));
  }
  async function complete(prompt,text) {
    await send(page,prompt);
    await page.locator("#chat article").last().getByText(text,{exact:true}).waitFor();
    await waitIdle(page);
  }
  async function approve(action,content) {
    const preview = await openReview(app,action);
    await preview.waitForFunction(expected => ["#contents","#complete-proposal"].some(
      id => document.querySelector(id)?.textContent === expected),content);
    await preview.getByRole("button", {name:"Apply change"}).click();
    await waitIdle(page);
  }
  async function awaitAction(action, type, {notice,close,onSettled,watchWorktree=false}={}) {
    const result=await page.evaluate(observeWorkflowAction,{action,close,type,notice,watchWorktree});
    if (onSettled) await onSettled(result);
    if (result.error) throw Error(result.error);
    if (close) assert.equal(await page.locator("dialog[open]").count(), 0, "A late response reopened a dismissed dialog");
    return result.message;
  }
  await choose(project);
  const railFile = path.join(project,"rail notes.ts");
  await fs.writeFile(railFile,'const label = "index version";\n');
  await fs.writeFile(path.join(project,"rail image.bin"),Buffer.from([0,1,2]));
  await git("add","rail notes.ts","rail image.bin");
  await fs.writeFile(railFile,'const label = "working version";\n');
  const longLine = "untracked version " + "x".repeat(240);
  await fs.writeFile(path.join(project,"rail draft.txt"),longLine + "\n");
  await page.locator("#railDiffs").click();
  const diffList = page.locator("#projectDiffList");
  const browseChanges = async () => {
    await diffList.locator("button").first().waitFor({state:"attached"});
    const collapsed = page.locator('#projectDiffFileToggle[aria-expanded="false"]');
    if (await collapsed.isVisible()) await collapsed.click();
  };
  for (const [file,kind,addition] of [
    ["rail notes.ts","staged","index version"], ["rail notes.ts","unstaged","working version"],
    ["rail draft.txt","untracked","untracked version"],
  ]) {
    await browseChanges();
    await diffList.locator(`[data-path="${file}"][data-kind="${kind}"]`).click();
    await page.locator("#projectDiffPatch .diff-add").filter({hasText:addition}).waitFor();
    assert.equal(await page.locator("#projectDiffReview .diff-hunk").textContent(),"Changed L1");
    assert.equal(await page.locator("#projectDiffRawToggle").getAttribute("aria-expanded"),"false");
    const added = page.locator("#projectDiffReview .diff-add");
    assert.equal(await added.locator(".diff-new-line").textContent(),"1");
    assert.equal(await added.locator(".diff-old-line").textContent(),"");
    if (file.endsWith(".ts")) {
      assert.equal(await added.locator("code").textContent(),'const label = "'+addition+'";');
      assert.equal(await added.locator(".syntax-keyword").textContent(),"const");
      assert.ok((await added.locator(".syntax-string").allTextContents()).join("").includes(' version"'));
    }
    if (kind === "unstaged") {
      const removed = page.locator("#projectDiffReview .diff-remove");
      assert.equal(await removed.locator(".diff-old-line").textContent(),"1");
      assert.equal(await removed.locator(".diff-new-line").textContent(),"");
      assert.equal(await removed.locator(".syntax-keyword").textContent(),"const");
      assert.deepEqual(await removed.locator("code mark").allTextContents(),["index"]);
      assert.deepEqual(await added.locator("code mark").allTextContents(),["working"]);
      assert.equal(await added.locator("code mark .syntax-string").textContent(),"working");
      assert.equal(await removed.locator("code mark .syntax-string").textContent(),"index");
      await require("./find-diff-and-customizations.cjs").findDiff(page);
    }
    if (kind === "staged") {
      assert.doesNotMatch(await page.locator("#projectDiffReview").textContent(),/diff --git|index [a-f0-9]+\.\./);
      await page.locator("#projectDiffRawToggle").press("Enter");
      await page.locator("#projectDiffRaw").waitFor();
      const expected = await git("diff","--no-color","--cached","--","rail notes.ts");
      assert.equal(await page.locator("#projectDiffRaw").textContent(),expected.stdout);
      const filter = page.getByRole("searchbox",{name:"Filter changes by path"});
      const type = page.getByRole("combobox",{name:"Filter by change type"});
      await browseChanges();
      await filter.fill("RAIL ");
      const filters = page.getByRole("button",{name:"Diff filters"});
      await filters.click();
      await type.waitFor();
      assert.deepEqual(await type.locator("option").allTextContents(),["All changes (4)","Staged (2)","Unstaged (1)","Untracked (1)"]);
      await type.selectOption("staged");
      assert.equal(await diffList.locator("button").count(),2);
      assert.equal(await diffList.locator('[aria-current=true]').getAttribute("data-path"),file);
      assert.ok(await page.locator("#projectDiffRaw").isVisible());
      await type.selectOption("untracked");
      await page.keyboard.press("Escape");
      await type.waitFor({state:"hidden"});
      assert.ok(await filters.evaluate(button=>document.activeElement===button));
      assert.match(await filters.evaluate(button=>document.getElementById(button.getAttribute("aria-describedby")).textContent),
        /^2 active .*RAIL .*Untracked/);
      assert.equal(await page.locator(".context-help:popover-open").count(),0);
      await page.locator("#projectDiffPatch .diff-add").filter({hasText:"untracked version"}).waitFor();
      await filter.fill("absent-rail-file");
      await page.getByText("No changes match these filters.",{exact:true}).waitFor();
      assert.ok(await page.locator("#projectDiffPatch").isHidden());
      await filter.fill("");
      await filters.click();
      await type.selectOption("all");
      await page.keyboard.press("Escape");
      await type.waitFor({state:"hidden"});
    }
  }
  assert.ok(await page.locator("#projectDiffPatch").evaluate(patch => patch.scrollWidth === patch.clientWidth));
  assert.match(await page.locator("#projectDiffReview .diff-add code").evaluate(code => getComputedStyle(code).fontFamily), /monospace/i);
  assert.ok(await page.locator("#projectDiffReview .diff-add code").evaluate(code =>
    code.clientHeight > parseFloat(getComputedStyle(code).lineHeight) * 2));
  await browseChanges();
  await diffList.locator('[data-path="rail image.bin"]').click();
  await page.locator("#projectDiffReview .diff-note").filter({hasText:"Binary files"}).waitFor();
  await page.locator("#railFiles").click();
  const drawer = page.locator("#projectToolDrawer");
  await drawer.locator('#sideTree [data-path="rail notes.ts"]').click();
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value.includes("working version"));
  assert.ok(await page.locator("#fileReader #sideFilePreview").isVisible());
  assert.equal(await drawer.locator("#sideFilePreview").count(),0);
  const changedRow=page.locator('#sideTree [data-path="rail notes.ts"]');
  assert.equal(await changedRow.locator('svg[data-file-icon="code"][aria-hidden="true"]').count(),1);
  await page.waitForFunction(()=>document.querySelector('#sideTree [data-path="rail notes.ts"]')?.dataset.change==="Both");
  assert.match(await changedRow.getAttribute("aria-description"),/^Staged and unstaged.*Right-click to view the staged changes or the remaining unstaged edits/);
  const newRow=page.locator('#sideTree [data-path="rail draft.txt"]');
  assert.equal(await newRow.getAttribute("data-change"),"New");
  assert.match(await newRow.getAttribute("aria-description"),/^Untracked/);
  assert.ok(await page.locator("#treeGitKey").isVisible());
  const counts=await page.locator("#treeGitKey span").allTextContents();
  assert.equal(counts[0],"Staged 2");
  assert.equal(counts[1],"Unstaged 1","Mixed files contribute to both counts");
  assert.match(counts[2],/^Untracked [1-9]\d*$/);
  assert.ok(await page.locator("#treeGitKey small").isHidden());
  for (const [row,icons] of [[changedRow,["staged","rename"]],[newRow,["untracked"]]]) {
    const marker=row.locator(".tree-change");
    assert.ok(await marker.isVisible());
    assert.equal(await marker.getAttribute("aria-hidden"),"true");
    assert.deepEqual(await marker.locator("svg use").evaluateAll(nodes=>nodes.map(node=>node.getAttribute("href"))),
      icons.map(icon=>"#cf-icon-"+icon));
    assert.ok(await marker.evaluate(el=>{
      const icons=el.querySelectorAll("svg");
      return icons[icons.length-1].getBoundingClientRect().right-icons[0].getBoundingClientRect().left<=36;
    }),"Two Git markers fit without a long status label");
    assert.ok(await marker.evaluate(icon=>icon.parentElement.lastElementChild===icon));
  }
  const mixedEnd=await changedRow.locator(".tree-change svg").last().boundingBox();
  const singleEnd=await newRow.locator(".tree-change svg").boundingBox();
  assert.ok(Math.abs(mixedEnd.x-singleEnd.x)<2,"Each file uses only the status slots it needs");
  const treePreview=page.locator("#sideFilePreview");
  await changedRow.press("Shift+F10");
  const treeLocation=page.locator('#treeCommands [data-command="location"]');
  await treeLocation.press("ArrowLeft");
  assert.ok(await treeLocation.evaluate(row=>{
    const menu=row.nextElementSibling;
    return menu.matches(":popover-open") && menu.contains(document.activeElement) &&
      menu.getBoundingClientRect().right<=row.getBoundingClientRect().left+1 &&
      new DOMMatrix(getComputedStyle(row.lastElementChild).transform).b>0;
  }),"The right Files drawer opens Location to the left and points to its submenu");
  await page.keyboard.press("Escape");
  assert.ok(await treeLocation.evaluate(row=>row===document.activeElement));
  await page.keyboard.press("Escape");
  const marks=page.locator("#readerChanges button");
  await marks.nth(1).waitFor();
  const keys=page.locator(".reader-key:visible");
  assert.deepEqual(await keys.evaluateAll(rows=>rows.map(row=>row.dataset.kind)),["staged","unstaged"]);
  assert.deepEqual(await keys.allTextContents(),["Staged · L1","Unstaged · L1"]);
  assert.equal(await keys.getByRole("button").count(),2);
  assert.ok(await page.locator("#readerOverview").isHidden());
  await keys.last().getByRole("button",{name:/^Jump to Unstaged/}).click();
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.kind),"unstaged");
  assert.ok(await marks.evaluateAll(nodes=>{
    const staged=nodes.find(node=>node.dataset.kind==="staged");
    const unstaged=nodes.find(node=>node.dataset.kind==="unstaged");
    return staged.dataset.line===unstaged.dataset.line && staged.getBoundingClientRect().right<=unstaged.getBoundingClientRect().left;
  }),"A replacement of an indexed line has two non-overlapping change markers");
  await treePreview.evaluate(el=>{el.focus();el.setSelectionRange(6,11);});
  await page.locator("#sideSelectionCount").filter({hasText:"Line 1 selected"}).waitFor();
  for (const [kind,text] of [["staged","index version"],["unstaged","working version"]]) {
    await changedRow.click({button:"right"});
    const action=page.getByRole("menuitem",{name:kind==="staged" ? "View staged diff" : "View unstaged diff",exact:true});
    assert.equal(await action.locator("svg use").getAttribute("href"),kind==="staged" ? "#cf-icon-staged" : "#cf-icon-rename");
    await action.click();
    if (kind==="staged") {
      // Reopening this patch from Files restores the raw view chosen above.
      const raw=page.locator("#projectDiffRaw");
      await raw.waitFor();
      assert.equal(await raw.textContent(),(await git("diff","--no-color","--cached","--","rail notes.ts")).stdout);
      await page.locator("#projectDiffRawToggle").click();
    }
    await page.locator("#projectDiffPatch .diff-add").filter({hasText:text}).waitFor();
    assert.equal(await diffList.locator('[aria-current=true]').getAttribute("data-path"),"rail notes.ts");
    assert.equal(await diffList.locator('[aria-current=true]').getAttribute("data-kind"),kind);
    await page.locator("#closeProjectTool").click();
    await changedRow.waitFor();
    assert.ok(await changedRow.evaluate(row=>row===document.activeElement));
    assert.equal(await treePreview.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"label");
  }
  assert.ok(await page.locator("#sideFilesPane .side-heading #treeRootActions").isVisible());
  const searchWidths=await page.locator(".file-search-tools button").evaluateAll(buttons=>buttons.map(button=>button.offsetWidth));
  assert.equal(searchWidths.length,2);
  assert.ok(Math.abs(searchWidths[0]-searchWidths[1])<=1);
  await page.locator("#backToChat").click();
  const originalSize = await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0], previous=window.getContentSize();
    window.setContentSize(960,720);
    return previous;
  });
  try {
    await page.waitForFunction(()=>matchMedia("(min-width:761px) and (max-width:1199px)").matches &&
      document.body.classList.contains("side-rail-only"));
    const send = await page.locator("#send").boundingBox(), tools = await drawer.boundingBox();
    assert.ok(send && tools && send.x+send.width <= tools.x);
    await page.locator("#closeProjectTool").click();
    assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"true");
    await page.locator("#railBrowser").click();
    for (const width of [800,940,1024,1080,1180,1200,1280,1440,960]) {
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,720),width);
      await page.waitForFunction(width=>innerWidth===width &&
        document.body.classList.contains("side-rail-only")===(width<1400),width);
      assert.ok(await page.locator("#send").evaluate(button=>{
        const bounds=button.getBoundingClientRect();
        return bounds.width>0 && bounds.right<=document.querySelector("#projectToolDrawer").getBoundingClientRect().left &&
          button.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2));
      }),"Send remains visible and reachable beside Browser at "+width);
    }
    const editor=page.locator("#prompt"), initial=await editor.inputValue();
    await editor.fill("Keep the editing column stable while Browser is docked. ".repeat(5));
    await editor.evaluate(input=>input.setSelectionRange(42,42));
    for (const width of [1380,1390,1400,1390,1380]) {
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,720),width);
      await page.waitForFunction(width=>innerWidth===width,width);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok(await editor.evaluate(input=>document.body.classList.contains("side-rail-only") &&
        input.selectionStart===42 && input.selectionEnd===42 && document.querySelector("#send").offsetWidth>0),
        "Home stays compact without moving the caret at "+width);
    }
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,720));
    await page.waitForFunction(()=>innerWidth===1440 && document.body.classList.contains("side-rail-only"));
    await page.locator("#sideToggle").click();
    assert.ok(await drawer.isVisible());
    assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"true");
    assert.equal(await page.locator("body.side-rail-only").count(),0);
    await editor.fill(initial);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(960,720));
    await page.waitForFunction(()=>innerWidth===960);
    await page.locator("#closeProjectTool").click();
    assert.equal(await page.locator("#sideToggle").getAttribute("aria-expanded"),"true");
    await page.locator("#railFiles").click();
    await changedRow.click();
    await page.locator("#sideFilePreview:focus").waitFor();
  } finally {
    await app.evaluate(({BrowserWindow},previous)=>BrowserWindow.getAllWindows()[0].setContentSize(...previous),originalSize);
  }
  const size=await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0], previous=window.getContentSize();
    window.setContentSize(660,500);
    return previous;
  });
  try {
    await page.waitForFunction(()=>innerWidth<=760 && document.body.classList.contains("side-collapsed") &&
      !document.querySelector("#fileReader").hidden && document.activeElement.id==="sideFilePreview");
    assert.ok(await page.locator("#conversationTitle").isHidden());
    assert.equal(await page.locator("#readerFilename").textContent(),"rail notes.ts");
    assert.ok((await page.locator("#sideFilePreview").boundingBox()).y<130,"Compact preview leaves room for source");
    await page.keyboard.press("Escape");
    await drawer.waitFor({state:"hidden"});
    assert.ok(await page.locator("#prompt").evaluate(input=>input===document.activeElement));
  } finally {
    await app.evaluate(({BrowserWindow},previous)=>BrowserWindow.getAllWindows()[0].setContentSize(...previous),size);
  }
  await page.locator("#railFiles").click();
  await drawer.locator("#sideTree").waitFor();
  await page.locator("#railFiles").click();
  await drawer.waitFor({state:"hidden"});
  await git("rm","-q","--cached","-f","--","rail notes.ts","rail image.bin");
  await fs.unlink(railFile);
  await fs.unlink(path.join(project,"rail image.bin"));
  await fs.unlink(path.join(project,"rail draft.txt"));
  pass("Right rail opens staged, unstaged and untracked diffs and previews the current workspace file");

  await page.locator("#mode").selectOption("ask");
  await complete(fixture.prompts.ask,"Tool failed: Ask mode is read-only.");
  await assert.rejects(fs.stat(path.join(project,"workflow.txt")),{code:"ENOENT"});
  await page.locator("#mode").selectOption("plan");
  await approve(() => send(page,fixture.prompts.plan),fixture.plan);
  await page.keyboard.press("Control+Shift+p");
  const command = page.locator("#commandInput");
  await command.fill("save");
  const choices = page.locator('#commandList [role="option"]:not([aria-disabled])');
  assert.deepEqual(await choices.evaluateAll(rows=>rows.map(row=>row.id)),
    ["command-exportChat","command-filters","command-showPlan","command-executePlan","command-showBookmarks"]);
  assert.equal(await command.getAttribute("aria-activedescendant"),"command-exportChat");
  await command.press("ArrowDown");
  assert.equal(await command.getAttribute("aria-activedescendant"),"command-filters");
  await command.press("ArrowDown");
  assert.equal(await command.getAttribute("aria-activedescendant"),"command-showPlan");
  await command.press("Escape");
  const reviewed = fixture.plan + "\nCheck the outcome with a second run.\n";
  await require("./plan-drafts.cjs")(page,home,fixture.plan,reviewed);
  pass("Plan edits survived Escape and reload, discarded and saved on request, and recovered from a concurrent edit");
  const requests = calls.length;
  await page.locator("#mode").selectOption("act");
  await openTools(page);
  await page.locator("#showPlan").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(calls.length,requests);
  await assert.rejects(fs.stat(path.join(project,"workflow.txt")),{code:"ENOENT"});
  await selectSetting(page,"#presets","reviewed-plans");
  await approve(() => clickTool(page,"#executePlan"), fixture.contents);
  assert.equal(calls.at(-1).model,"plan-executor");
  await selectSetting(page,"#presets","");
  assert.ok(calls.at(-1).messages.some(m=>m.role==="user" && m.content.includes(reviewed)));
  assert.equal(await fs.readFile(path.join(project,"workflow.txt"),"utf8"),fixture.contents);
  const baseline = "Task baseline\n";
  await fs.writeFile(path.join(project,"workflow.txt"),baseline);
  await git("add","workflow.txt");
  await git("-c","user.name=Tester","-c","user.email=tester@example.invalid","commit","-qm","Complete plan");
  await require("./review-refresh.cjs")(page,project,clickTool,calls);
  await require("../../editor/tests/git-review-ui.cjs").verify(page,baseline.trimEnd());
  await page.waitForFunction(value=>{
    const preview=document.querySelector("#sideFilePreview");
    return preview.value.slice(preview.selectionStart,preview.selectionEnd).trimEnd()===value;
  },baseline.trimEnd());
  await page.locator("#sideConversations").click();
  pass("Reviewed a Git commit, verified its finding and opened the exact source line in Desktop");
  const id = await page.locator("#sessions").inputValue();
  assert.ok(id);
  const before = Number(/Compactions: (\d+)/.exec(await page.locator("#workflowState").textContent())?.[1] || 0);
  async function waitForCompaction(manual) {
    await page.waitForFunction(({id,expected,manual}) =>
      document.querySelector("#sessions").value === id &&
      Number(/Compactions: (\d+)/.exec(document.querySelector("#workflowState").textContent)?.[1]) === expected &&
      (!manual || document.querySelector("#status").textContent === "Context compacted."),
    {id,expected:before+1,manual});
  }
  await clickTool(page,"#compact");
  await waitForCompaction(true);
  await page.locator("#new").click();
  await page.waitForFunction(()=>document.querySelector("#sessions").value === "" &&
    document.querySelector("#workflowState").textContent === "");
  await page.locator('[data-session-id="'+id+'"]').click();
  await waitForCompaction(false);
  assert.ok((await page.locator("#chat").innerText()).includes(fixture.prompts.ask));
  pass("Ask guarded an edit, Plan saved private Markdown, explicit execution applied it, and compaction preserved history");

  await require("./memory-drafts.cjs")(page,app);
  pass("Closing and switching notes preserve drafts, save all pending notes, and discard only uncommitted changes");
  await clickTool(page,"#memory");
  for (const [scope,text] of [["user",fixture.userNote],["workspace",fixture.workspaceNote]]) {
    await page.locator("#memoryFields:not(:disabled)").waitFor();
    if (scope==="workspace") await page.locator("#memoryNew").click();
    await page.locator("#memoryScope").selectOption(scope);
    await page.locator("#memoryApplyMode").selectOption("always");
    await page.locator("#memoryText").fill(text);
    await page.locator("#memorySave").click();
    await page.waitForFunction(note=>document.querySelector("#memoryList").textContent.includes(note),text);
  }
  await page.locator("#closeMemory").click();
  await page.locator("#new").click();
  await complete(fixture.prompts.remember,[fixture.userNote,fixture.workspaceNote].join(" "));
  await page.locator("#chat .memory-outcome").filter({hasText:"No eligible decision"}).waitFor();
  await complete(fixture.prompts.preference,"Understood.");
  const globalNote=page.locator("#memoryNotices > div").filter({hasText:"Saved to global memory"});
  await page.locator("#chat .memory-outcome").filter({hasText:"1 global note"}).waitFor();
  await globalNote.getByRole("button",{name:"View"}).click();
  await page.waitForFunction(expected=>document.querySelector("#memoryText").value===expected &&
    document.querySelector("#memoryScope").value==="user",fixture.prompts.preference);
  await app.evaluate(({shell})=>{
    const open=shell.openPath;
    shell.openPath=async file=>{ shell.openPath=open; globalThis.openedMemoryFile=file; return ""; };
  });
  await page.getByRole("button",{name:"Open Markdown file"}).click();
  await page.locator("#memoryFields:not(:disabled)").waitFor();
  const markdown=await app.evaluate(()=>globalThis.openedMemoryFile);
  assert.equal(path.basename(markdown),"personal.md");
  assert.ok((await fs.readFile(markdown,"utf8")).includes(fixture.prompts.preference));
  await page.locator("#closeMemory").click();
  await globalNote.getByRole("button",{name:"Undo"}).click();
  await globalNote.waitFor({state:"detached"});
  pass("Desktop automatically saved a global preference, opened the note and undid the save");
  await choose(second);
  await complete(fixture.prompts.remember,fixture.userNote);
  await choose(project);
  pass("Personal notes carried across workspaces while project notes stayed scoped");

  const file = path.join(home,"conversation-input.json");
  const original = JSON.stringify(fixture.importFile());
  await fs.writeFile(file,original);
  await selectPath(app,page,"#importChat",file);
  await page.getByText("Previously chose amber.",{exact:true}).waitFor();
  await complete(fixture.prompts.continue,"Amber confirmed.");
  assert.equal(await fs.readFile(file,"utf8"),original);
  const imported = await page.locator("#sessions").inputValue();
  await selectPath(app,page,"#importChat",file);
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("existing import"));
  assert.equal(await page.locator("#sessions").inputValue(),imported);
  pass("Explicit conversation import preserved its source and resumed the same local session");
  await require("./deleted-drafts.cjs")({app,page,file,openReview,selectPath,queueApproval});
  pass("Deleting and reimporting a conversation cleared its parked text and attachments in both Desktop tabs");

  await clickTool(page,"#trees");
  await page.locator("#treeCurrentBranch:not(:empty)").waitFor();
  assert.ok(await page.locator("#treeList").isHidden());
  assert.ok(await page.locator("#treeRemove").isHidden());
  assert.ok(await page.locator("#treeCreateForm .tree-empty").isVisible());
  await page.locator("#treeCreateForm summary").press("Enter");
  await page.locator("#treeTitle").fill("Workflow isolation");
  await page.locator("#treeBase").fill("absent-branch-for-workflow-test");
  await page.locator("#treeSource").filter({hasText:"no local commit"}).waitFor();
  assert.ok(await page.locator("#treeCreate").isDisabled());
  await page.locator("#treeBase").fill("");
  await page.locator("#treeSource").filter({hasText:"Start from HEAD"}).waitFor();
  assert.match(await page.locator("#treeChanges").textContent(),/Primary checkout/);
  await page.locator("#treeCreate").click();
  await page.waitForFunction(()=>Boolean(document.querySelector("#treeList").value));
  assert.ok(await page.locator("#treeList").isVisible());
  assert.ok(await page.locator("#treeCreateForm .tree-empty").isHidden());
  await delivery.verifyActions({page,app,openReview,clickTool,project});
  pass("Reviewed setup failed and retried in the same task worktree; the named test job used its configured working folder");
  await page.locator("#closeTrees").click();
  await approve(() => send(page,fixture.prompts.write),fixture.contents);
  assert.equal(await fs.readFile(path.join(project,"workflow.txt"),"utf8"),baseline);
  const listings = (await git("worktree","list","--porcelain")).stdout;
  const managed = listings.split(/\r?\n/).filter(line=>line.startsWith("worktree ")).at(-1).slice(9);
  assert.equal(await fs.readFile(path.join(managed,"workflow.txt"),"utf8"),fixture.contents);
  await git("-C",managed,"add","workflow.txt");
  await git("-C",managed,"-c","user.name=Tester","-c","user.email=tester@example.invalid","commit","-qm","Finish task");
  await clickTool(page,"#trees");
  await page.locator("#treeApply:enabled").waitFor();
  const approval=await queueApproval(app,["Confirm"],{capture:true});
  let confirmation;
  const applied=await awaitAction("#treeApply","worktrees",{watchWorktree:true,async onSettled({started,ended,error}) {
    [confirmation]=await approval.jsonValue();
    await approval.dispose();
    const outcome=error ? "failure" : "reply";
    console.log(confirmation && confirmation.at<=ended
      ? "Worktree Apply: click to confirmation "+(confirmation.at-started)+" ms, confirmation to "+outcome+" "+(ended-confirmation.at)+" ms"
      : "Worktree Apply: "+(ended-started)+" ms to "+outcome+" before confirmation");
  }});
  assert.equal(confirmation?.message,"Apply worktree changes to the primary workspace?");
  const [,destination,...files]=confirmation.detail.split(/\r?\n/);
  assert.equal(path.resolve(destination),path.resolve(project));
  assert.deepEqual(files,["workflow.txt"]);
  assert.equal(applied.notice,"Worktree changes applied.");
  assert.equal(await page.locator("#treesDialog [role=status]").innerText(),applied.notice);
  assert.equal(await fs.readFile(path.join(project,"workflow.txt"),"utf8"),fixture.contents);
  assert.equal((await git("show",":workflow.txt")).stdout,fixture.contents);
  const primary=await awaitAction("#treePrimary","worktrees");
  assert.equal(primary.active,undefined);
  assert.ok(primary.items.length);
  assert.equal(await page.locator("#location").textContent(),"workflow-project");
  await queueApproval(app,["Confirm"]);
  await awaitAction("#treeRemove","worktrees",{notice:"Worktree removed.",close:"#closeTrees"});
  await assert.rejects(fs.stat(managed),{code:"ENOENT"});
  pass("Worktree creation isolated task changes, Apply brought them into the primary checkout, and clean removal succeeded");
  const userFile=path.join(home,"guide.md");
  await catalog.seed(second,userFile);
  settings.rules={userFiles:[userFile]};
  await fs.writeFile(config,JSON.stringify(settings));
  await selectPath(app,page,"#setup",config);
  await choose(second);
  await clickTool(page,"#rules");
  await page.locator("#rulesPath").fill(catalog.target);
  assert.ok(await page.locator("#rulesScope").isHidden());
  assert.equal(await page.locator("#ruleSources li").count(),0);
  await page.locator("#lookupRules").click();
  await page.locator("#ruleSources").getByText(/catalog\/AGENTS\.md/).waitFor();
  assert.equal(await page.locator("#rulesScope").textContent(),catalog.target+" · Exists");
  assert.ok(await page.locator("#rulesDialog").evaluate(dialog=>{
    const box=id=>dialog.querySelector(id).getBoundingClientRect();
    return Math.abs(box("#lookupRules").left-box("#rulePin").left)<1 &&
      Math.abs(box("#rulesPath").right-box("#ruleRecent").right)<1;
  }),"Path and recent lookups share an aligned action column");
  const source=page.locator("#ruleSources li").filter({hasText:"catalog/AGENTS.md"}).first();
  assert.ok(await page.locator("#rulesFolder").isVisible());
  assert.equal(await page.locator(".rule-source-heading + #ruleSources").count(),1);
  await page.locator(".rule-search summary").click();
  assert.ok(await page.locator("#ruleFind").isVisible());
  await page.locator(".rule-search summary").click();
  assert.ok(await source.locator("summary svg").isVisible());
  await source.locator("summary").press("Enter");
  assert.ok(await source.locator("pre").isVisible());
  await source.locator("summary").press("Space");
  assert.ok(await source.locator("pre").isHidden());
  assert.ok(await source.locator("span").isVisible());
  assert.ok(await page.locator("#closeRules svg").isVisible());
  await awaitAction("#lookupRules","ruleSources",{close:"#closeRules"});
  for (const [decision,reply,contents] of [["Decline",catalog.declined,catalog.before],["Apply change",catalog.accepted,catalog.after]]) {
    await page.locator("#new").click();
    const review=await openReview(app,()=>send(page,catalog.prompt));
    await review.getByText("Edit file", {exact:true}).waitFor();
    await review.waitForFunction(()=>document.querySelector("#contents").textContent.includes("-widget=teh blue"));
    assert.match(await review.locator("#contents").textContent(),/\+widget=the blue/);
    await review.locator("#full-file summary").click();
    assert.ok((await review.locator("#proposed").textContent())===catalog.after,"Full proposal differs from the intended edit");
    await review.getByRole("button", {name:decision}).click();
    await page.locator("#chat").getByText(reply,{exact:true}).waitFor();
    await waitIdle(page);
    await catalog.verifyFile(second,contents);
    const work=page.locator("#chat article").last().locator(".turn-work");
    if (decision==="Decline") assert.equal(await work.count(),0);
    else {
      await page.locator("#chat article").last().locator(".activity-timeline > summary").click();
      await work.locator("summary").getByText("1 file changed",{exact:true}).waitFor();
      assert.equal(await work.evaluate(details=>details.open),false);
      await work.locator("summary").click();
      await work.getByRole("button",{name:catalog.target,exact:true}).click();
      const diff = await page.locator("#sideTurnDiff .work-diff").textContent();
      assert.match(diff,/-widget=teh blue/);
      assert.match(diff,/\+widget=the blue/);
      await page.locator("#sideConversations").click();
    }
  }
  pass("Scoped instructions, a large-file line range, and declined and approved partial edits passed in the installed app");
  const selectSession=id=>page.locator('[data-session-id="'+id+'"]').click();
  await require("../../editor/tests/restart-ui.cjs").verify(page,{
    workspace:second,send:text=>send(page,text),approveEdit:approve,selectSession,inline:true,
    reply:async text=>{await page.locator("#chat article").last().getByText(text,{exact:true}).waitFor();await waitIdle(page);},
    fresh:async()=>{await page.locator("#new").click();await page.waitForFunction(()=>!document.querySelector("#sessions").value);},
  });
  pass("Restart preview, dismissal, history-only fork and reviewed file restoration");
  await require("./restore-files.cjs").verify(app,page,second,home);
  pass("A changed restore preview cleared the file selection and only the reviewed CSV was removed");
  await require("../../editor/tests/jobs-ui.cjs").verify(page,{workspace:second,
    inspectMonitor:data=>require("./job-monitor.cjs")(app,page,{...data,calls}),approveJob:async action=>{
    const review=await openReview(app,action);
    await review.getByRole("button",{name:"Run once"}).click();
  }});
  await require("./agent-job-links.cjs").verify({app,page,workspace:second,openReview,send,waitIdle});
  pass("Background build and watch command, persisted output, status and cancellation");
  await require("../../editor/tests/parallel-ui.cjs").verify(page,{probe,openSecond:async()=>{
    const recipient=await openTab(app,()=>page.locator("#newConversationTab").click());
    await recipient.locator("#modelList [data-model=sample]").waitFor({state:"attached"});
    return {recipient,focusSender:()=>focusTab(app,page),focusRecipient:()=>focusTab(app,recipient),
      close:async()=>{ await focusTab(app,recipient); await closeTab(recipient); }};
  }});
  pass("Two concurrent Desktop tabs completed overlapping requests and exchanged a message");
  await require("../../editor/tests/quality-ui.cjs").verify(page,{workspace:second,home,selectSession,inlineRestart:true,followupCount,restartDesktop,
    async attachForReview() {
      const file=path.join(second,"rewrite-evidence.txt");
      await fs.writeFile(file,"Evidence for the next turn.");
      await selectPath(app,page,"#attach",file);
      await page.getByRole("button",{name:"Remove rewrite-evidence.txt"}).waitFor();
    }});
  pass("Long conversation paging and evidence-based compaction");
  pass("Reviewed prompt rewrites retain the draft selection and staged attachment");
  pass("Reopening or restarting restores follow-up suggestions and dismissals with zero provider calls until Regenerate");
};
