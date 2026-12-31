const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {launch,restoreWindow} = require("./restore-window.cjs");

module.exports = async function verifyRepositoryReview(executablePath) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const {selectedProjectRoots} = await import("../../../packages/engine/project-context.js");
  const {git} = await import("../../../packages/engine/worktrees.js");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-repo-review-")));
  const primary = path.join(root,"Harbor"), secondary = path.join(root,"Shore"), home = path.join(root,"data");
  const fleet=path.join(root,"Fleet"), west=path.join(fleet,"team","West");
  let app;
  try {
    for (const repo of [primary,secondary,path.join(fleet,"East"),west]) {
      await fs.mkdir(repo,{recursive:true});
      await git(repo,["init","-q"]);
      await fs.writeFile(path.join(repo,"count.txt"),path.basename(repo)+" count\n");
    }
    const id = await withSession(home,primary,null,async(session,_dir,save)=>{
      session.title="Tide counts";
      session.messages=[{role:"user",content:"Review the counts."},{role:"assistant",content:"Ready."}];
      session.projectRoots=await selectedProjectRoots({home,preferencesHome:home,workspace:primary,folders:[secondary,fleet]});
      await save();
      return session.sessionId;
    });
    const desktop=path.join(home,"desktop"), profile=path.join(root,"profile.json");
    await fs.mkdir(desktop,{recursive:true});
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace:primary,selectedSessions:{[primary]:id}}));
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1",stream:false},
      models:[{id:"sample"}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launch({executablePath,env});
    const page=await app.firstWindow();
    const native=await app.browserWindow(page);
    const menuErrors=[];
    page.on("pageerror",error=>menuErrors.push(error.message));
    page.setDefaultTimeout(10000);
    // Session restoration can finish before a background window gets a frame.
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,id,{polling:100});
    await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
    const files=page.locator("#sideFiles");
    const viewPicker=page.locator("#sideViewPicker");
    const item=page.locator('#sideTree [data-path="count.txt"]');
    const openFiles=async()=>{
      const toggle=page.locator("#sideToggle");
      // Showing the window can deliver a deferred resize. Wait for the
      // always-present toggle to settle before choosing a responsive control.
      await toggle.click({trial:true});
      if (await toggle.getAttribute("aria-expanded")==="false") await toggle.click();
      if (await viewPicker.isVisible()) await viewPicker.selectOption("files");
      else await files.click();
      await item.waitFor();
    };
    // Exercise the actual startup layout. Hidden windows can defer resize events.
    await native.evaluate(win=>win.hide());
    await restoreWindow(native);
    await openFiles();
    assert.ok(await native.evaluate(win=>win.isVisible()),"Files restored the native window");
    // Resizing can lose the native window again before switching back to Workspace.
    await native.evaluate(win=>win.setContentSize(1180,720));
    await native.evaluate(win=>win.hide());
    await restoreWindow(native);
    await page.waitForFunction(()=>matchMedia("(min-width:1100px)").matches,null,{polling:100});
    await page.locator("#sideConversations").click();
    assert.ok(await native.evaluate(win=>win.isVisible()),"Workspace restored the resized window");
    // At drawer widths both Files controls are hidden until the sidebar opens.
    await native.evaluate(win=>win.setContentSize(720,650));
    await restoreWindow(native);
    await page.waitForFunction(()=>matchMedia("(max-width:760px)").matches &&
      document.querySelector('#sideToggle[aria-expanded="false"]'),null,{polling:100});
    await openFiles();
    await viewPicker.selectOption("conversations");
    // Return to the wide layout for side-by-side repository and diff checks.
    await native.evaluate(win=>win.setContentSize(1180,720));
    await restoreWindow(native);
    await files.waitFor();
    await openFiles();
    console.log("Files opened after window restoration, from the collapsed drawer and from the wide sidebar.");
    const edit=page.locator("#treeEdit");
    const menu=page.locator("#treeActions");
    const action=name=>menu.getByRole("menuitem",{name,exact:true});
    const command=async name=>{
      await item.click({button:"right"});
      await action(name).click();
    };
    await page.locator('#sideTree [data-path="count.txt"][data-change="New"]').waitFor();
    // Reopen Files and request the menu in one renderer task, before Git can reply.
    const locationTop=await item.evaluate(row=>{
      document.getElementById("sideConversations").click();
      document.getElementById("sideFiles").click();
      row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
      const commands=document.getElementById("treeCommands");
      if (!commands.querySelector(".tree-git-loading")) throw new Error("Missing Git placeholder");
      return commands.querySelector('[data-command="location"]').getBoundingClientRect().top;
    });
    await action("View untracked file diff").waitFor();
    assert.ok(await action("Add file to draft").evaluate(row=>row===document.activeElement));
    assert.equal((await action("Location").boundingBox()).y,locationTop);
    await page.keyboard.press("Escape");
    await item.press("Shift+F10");
    await menu.waitFor();
    assert.equal(await menu.locator("#treeTarget").textContent(),"count.txt");
    assert.equal(await menu.getByRole("menuitem").count(),10);
    assert.ok(await menu.evaluate(el=>{
      const file=document.querySelector("#sideTree .tree-target").getBoundingClientRect();
      const pane=document.getElementById("sideFilesPane").getBoundingClientRect(), box=el.getBoundingClientRect();
      return (box.top>=file.bottom+4 || box.bottom<=file.top-4) && box.left>=pane.left && box.right<=pane.right;
    }),"The compact file menu stays inside the pane and clear of the filename");
    assert.equal(await menu.getByRole("menuitem").nth(1).textContent(),"View untracked file diff");
    assert.ok(await item.evaluate(row=>row.classList.contains("tree-target")));
    assert.ok(await action("Add file to draft").evaluate(row=>row===document.activeElement));
    assert.ok(await action("Paste…").isDisabled());
    assert.equal(await action("Paste…").locator("kbd").count(),0);
    assert.ok(await action("Copy").locator("kbd").evaluate(key=>{
      const style=getComputedStyle(key);
      return key.textContent==="Ctrl+C" && style.borderStyle==="solid" && style.borderWidth==="1px";
    }),"Available file shortcuts use the same keycaps as the action menu");
    await page.keyboard.press("End");
    assert.ok(await action("Move to Trash…").evaluate(row=>row===document.activeElement));
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("rena");
    assert.ok(await action("Rename…").evaluate(row=>row===document.activeElement));
    await page.keyboard.press("ArrowUp");
    assert.ok(await action("Copy").evaluate(row=>row===document.activeElement));
    const paths=action("Copy path"), create=action("New in "+path.basename(primary));
    await paths.press("ArrowRight");
    assert.equal(await paths.getAttribute("aria-expanded"),"true");
    assert.ok(await paths.evaluate(row=>{
      const arrow=new DOMMatrix(getComputedStyle(row.lastElementChild).transform);
      const child=row.nextElementSibling.getBoundingClientRect();
      const rect=row.getBoundingClientRect();
      return child.right<=rect.left+1 ? arrow.b>0 : child.left>=rect.right-1 && arrow.b<0;
    }),"The arrow points toward the active submenu");
    assert.ok(await action("Copy relative path").evaluate(row=>row===document.activeElement));
    await page.keyboard.press("ArrowUp");
    assert.ok(await action("Copy full path").evaluate(row=>row===document.activeElement));
    assert.equal(await action("Copy full path").locator("small").textContent(),path.join(primary,"count.txt"));
    await page.keyboard.press("ArrowLeft");
    assert.equal(await paths.getAttribute("aria-expanded"),"false");
    assert.ok(await paths.evaluate(row=>row===document.activeElement));
    await create.press("Enter");
    assert.ok(await action("New file in "+path.basename(primary)+"…").evaluate(row=>row===document.activeElement));
    await page.keyboard.press("Escape");
    assert.ok(await create.evaluate(row=>row===document.activeElement));
    await page.keyboard.press("Escape");
    assert.ok(await item.evaluate(row=>row===document.activeElement && !row.classList.contains("tree-target")));
    for (const right of [false,true]) {
      await item.evaluate((row,right)=>row.dispatchEvent(new MouseEvent("contextmenu",{
        clientX:right ? innerWidth-1 : 1,clientY:innerHeight-1,bubbles:true,cancelable:true
      })),right);
      assert.ok(await menu.evaluate(el=>{
        const box=el.getBoundingClientRect();
        const file=document.querySelector("#sideTree .tree-target").getBoundingClientRect();
        return (box.top>=file.bottom+4 || box.bottom<=file.top-4) &&
          box.left>=13 && box.top>=13 && box.right<=innerWidth-13 && box.bottom<=innerHeight-13;
      }),"A lower-corner click leaves room around the entire file menu");
      await page.keyboard.press("Escape");
    }
    const normalWidth=await page.evaluate(()=>innerWidth);
    await native.evaluate(win=>win.webContents.setZoomFactor(1.3));
    await page.waitForFunction(width=>innerWidth<width*.8,normalWidth);
    await item.evaluate(row=>row.dispatchEvent(new MouseEvent("contextmenu",{
      clientX:36,clientY:innerHeight/2,bubbles:true,cancelable:true
    })));
    const location=action("Location");
    await location.press("ArrowRight");
    assert.ok(await action("Reveal in File Explorer").evaluate(row=>row===document.activeElement));
    await page.keyboard.press("ArrowLeft");
    assert.ok(await location.evaluate(row=>row===document.activeElement));
    await page.keyboard.press("Escape");
    await native.evaluate(win=>win.webContents.setZoomFactor(1));
    await page.waitForFunction(width=>innerWidth===width,normalWidth);
    await item.press("Shift+F10");
    await action("Rename…").waitFor();
    await page.keyboard.press("F2");
    await edit.waitFor();
    await page.keyboard.press("Escape");
    await edit.waitFor({state:"hidden"});
    await item.press("F2");
    await edit.waitFor();
    // Reopen before the previous close event arrives, as can happen with
    // Escape followed by F2 in a background or busy window. The handler
    // validating the new name must survive cleanup of the previous dialog.
    await item.evaluate(row=>new Promise(resolve=>{
      const dialog=document.getElementById("treeEdit");
      dialog.addEventListener("close",()=>resolve(),{once:true});
      dialog.close();
      row.dispatchEvent(new KeyboardEvent("keydown",{key:"F2",code:"F2",bubbles:true,cancelable:true}));
    }));
    await edit.waitFor();
    assert.deepEqual(await edit.locator("#treeName").evaluate(input=>[input.selectionStart,input.selectionEnd]),[0,5]);
    assert.ok(await edit.locator("#treeConfirm").isDisabled());
    assert.ok(await edit.locator("#treeDestination").isHidden());
    await edit.locator("#treeName").fill("subtotal.txt");
    await page.waitForFunction(()=>!document.getElementById("treeConfirm").disabled);
    assert.equal(await edit.locator("#treeDestination bdi").innerText(),"subtotal.txt");
    await edit.locator("#treeName").fill("count.txt");
    assert.ok(await edit.locator("#treeConfirm").isDisabled());
    assert.equal(await edit.locator("#treeEditNotice").textContent(),"");
    await edit.press("Escape");
    const rootActions=page.locator("#treeRootActions");
    await rootActions.click();
    await action("New folder…").waitFor();
    assert.equal(await menu.getByRole("menuitem").count(),11);
    assert.ok(await action("Back in Files").isDisabled());
    assert.ok(await action("Forward in Files").isDisabled());
    assert.ok(await page.locator("#sideFileBack").isHidden());
    assert.ok(await page.locator("#sideFileForward").isHidden());
    assert.ok(await action("Add folder path to chat").isVisible());
    await rootActions.click();
    await menu.waitFor({state:"hidden"});
    await command("Move to Trash…");
    await edit.getByRole("button",{name:"Move to Trash"}).waitFor();
    assert.equal(await edit.locator("#treeOrigin bdi").innerText(),"count.txt");
    assert.ok((await edit.locator("#treeEditScope").innerText()).includes(primary));
    assert.ok(await edit.locator("#treeCancel").evaluate(button=>button===document.activeElement));
    await edit.press("Escape");
    await command("Copy");
    await command("Paste…");
    await page.waitForFunction(()=>!document.getElementById("treeConfirm").disabled);
    assert.deepEqual(await edit.locator("#treeName").evaluate(input=>[input.value,input.selectionStart,input.selectionEnd]),
      ["count-copy.txt",0,10]);
    await edit.locator("#treeName").fill("count.txt");
    await edit.locator("#treeEditNotice").filter({hasText:"already exists"}).waitFor();
    assert.ok(await edit.locator("#treeConfirm").isDisabled());
    await edit.locator("#treeName").fill("count-copy.txt");
    await page.waitForFunction(()=>!document.getElementById("treeConfirm").disabled);
    assert.equal(await edit.locator("#treeDestination bdi").innerText(),"count-copy.txt");
    await edit.locator("#treeCancel").click();
    await assert.rejects(fs.stat(path.join(primary,"count-copy.txt")),{code:"ENOENT"});
    const tree=page.locator("#sideTreeRepository"), picker=page.locator("#projectDiffPane").getByRole("combobox",{name:"Repository",exact:true});
    const collapsedFiles=page.locator('#projectDiffFileToggle[aria-expanded="false"]');
    await tree.selectOption(secondary);
    await page.locator('#sideTree [data-path="count.txt"][data-change="New"]').waitFor();
    await item.click({button:"right"});
    await action("Add file to draft").waitFor();
    assert.equal(await menu.getByRole("menuitem").count(),4);
    await paths.click();
    assert.ok(await action("Copy full path").isVisible());
    await page.keyboard.press("Escape");
    await action("View untracked file diff").press("Enter");
    assert.deepEqual(menuErrors,[]);
    await page.locator("#projectDiffReview").getByText("Shore count",{exact:true}).waitFor();
    if (await collapsedFiles.isVisible()) await collapsedFiles.click();
    assert.equal(await picker.inputValue(),secondary);
    await picker.selectOption("");
    await page.locator("#projectDiffReview").getByText("Harbor count",{exact:true}).waitFor();
    if (await collapsedFiles.isVisible()) await collapsedFiles.click();
    await picker.selectOption(secondary);
    await page.locator("#projectDiffReview").getByText("Shore count",{exact:true}).waitFor();
    const jump=page.getByRole("button",{name:"Open count.txt at working line 1",exact:true});
    await jump.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="Shore count\n");
    await page.locator("#backToDiff").click();
    assert.ok(await jump.evaluate(node=>node===document.activeElement));
    if (await collapsedFiles.isVisible()) await collapsedFiles.click();
    assert.equal(await picker.inputValue(),secondary);
    await picker.selectOption(fleet);
    const child=page.locator("#projectDiffSubfolder");
    await child.selectOption("East");
    // Loading a nested repository populates the file list before reading the patch.
    const nestedFile=page.locator('#projectDiffList button[aria-current="true"]').filter({hasText:"count.txt"});
    await nestedFile.waitFor({state:"attached"});
    const patchText=page.locator("#projectDiffReview code");
    await patchText.filter({hasText:"East count"}).waitFor();
    if (await collapsedFiles.isVisible()) await collapsedFiles.click();
    await child.selectOption("team/West");
    await nestedFile.waitFor({state:"attached"});
    await patchText.filter({hasText:"West count"}).waitFor();
    await fs.writeFile(path.join(west,"count.txt"),"Updated west count\n");
    await page.locator("#projectDiffRefresh").click();
    await patchText.filter({hasText:"Updated west count"}).waitFor();
    assert.equal(await child.inputValue(),"team/West");
    await page.getByRole("button",{name:"Open team/West/count.txt at working line 1",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="Updated west count\n");
    await page.locator("#backToDiff").click();
    const attachChange=page.locator("#projectDiffReview").getByRole("button",{name:"Add to draft",exact:true});
    assert.match(await attachChange.getAttribute("aria-description"),/^Lines? \d/);
    const firstLine=page.locator("#projectDiffReview code").first();
    const beforeAttachment=await firstLine.boundingBox();
    await attachChange.click();
    await page.getByRole("button",{name:"Added to draft",exact:true}).waitFor();
    await page.locator("#projectDiffAnnouncement").filter({hasText:"Change attached"}).waitFor({state:"attached"});
    assert.equal((await firstLine.boundingBox()).y,beforeAttachment.y);
    if (await collapsedFiles.isVisible()) await collapsedFiles.click();
    await picker.selectOption(secondary);
    await patchText.filter({hasText:"Shore count"}).waitFor();
    await page.locator("#closeProjectTool").click();
    const nestedName=/^Preview Diff · Fleet\/team\/West\/count\.txt · untracked/;
    await page.getByRole("button",{name:nestedName}).click();
    assert.equal(await page.locator("#attachmentText").textContent(),"Fleet/team/West/count.txt (untracked)\n@@ -0,0 +1,1 @@\n+Updated west count");
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:/^Remove Diff · Fleet\/team\/West/}).click();
    await page.getByRole("button",{name:nestedName}).waitFor({state:"detached"});
    assert.equal(await page.locator("#sessions").inputValue(),id);
    console.log("The repository picker refreshed the selected checkout, opened its source and attached its exact hunk within the same conversation.");
    console.log("File diffs follows the Files repository, switches identical paths, opens the correct source line and returns to the same patch.");

    const retired=path.join(secondary,"old-count.txt"), log=path.join(secondary,"tide-log.txt");
    const readings=Array.from({length:105},(_,i)=>"Reading "+(i+1));
    await fs.writeFile(retired,"retired reading\n");
    await fs.writeFile(log,readings.join("\n")+"\n");
    await git(secondary,["add","old-count.txt","tide-log.txt"]);
    await git(secondary,["-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qm","Record old count"]);
    await fs.unlink(retired);
    readings[1]="High tide at the quay";
    for (let i=2;i<60;i++) readings[i]+=" at the quay";
    readings[3]="A🌠 Star";
    readings[98]="Low tide at the pier";
    await fs.writeFile(log,readings.join("\n")+"\n");
    await git(secondary,["add","-u"]);
    await page.locator("#prompt").fill("Review the retired count.");
    const selectStaged=async filename=>{
      const entry=page.locator('#projectDiffList [data-kind="staged"]').filter({hasText:filename});
      await entry.waitFor({state:"attached"});
      if (!await entry.isVisible()) await collapsedFiles.click();
      await entry.click();
    };
    await page.locator("#railDiffs").click();
    await selectStaged("old-count.txt");
    await page.locator("#projectDiffReview code").filter({hasText:"retired reading"}).waitFor();
    assert.equal(await attachChange.getAttribute("aria-description"),"Removed line 1");
    await attachChange.press("Enter");
    const added=page.getByRole("button",{name:"Added to draft",exact:true});
    await added.waitFor();
    assert.ok(await added.isDisabled());
    await page.locator("#closeProjectTool").click();
    const diffAttachment=page.getByRole("button",{name:/^Preview Diff .*Shore\/old-count\.txt.*staged/});
    assert.equal(await diffAttachment.locator(".attachment-name").textContent(),"old-count.txt · Removed line 1 · Staged");
    assert.equal(await diffAttachment.locator(".attachment-patch").textContent()," · Removed line 1 · Staged");
    await diffAttachment.click();
    await page.locator("#attachmentText").filter({hasText:"-retired reading"}).waitFor();
    assert.match(await page.locator("#attachmentText").textContent(),/Shore\/old-count\.txt \(staged\)\n@@ -1 \+0,0 @@\n-retired reading$/);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#prompt").inputValue(),"Review the retired count.");
    console.log("A staged deletion in the second repository attached the exact reviewed hunk and preserved the unsent prompt.");

    const prompt=page.locator("#prompt"), add=attachChange;
    const openTides=async()=>{
      await page.locator("#railDiffs").click();
      await selectStaged("tide-log.txt");
      await page.locator("#projectDiffReview code").filter({hasText:"Low tide at the pier"}).waitFor();
    };
    await prompt.focus();
    await prompt.evaluate(input=>input.setSelectionRange(0,0));
    await prompt.press("ArrowUp");
    await page.locator("#promptRecall").waitFor();
    await openTides();
    await page.getByText("Return to your draft to attach a change.").waitFor();
    assert.equal(await add.count(),2);
    assert.ok(await add.first().isDisabled());
    assert.ok(await add.last().isDisabled());
    await page.locator("#closeProjectTool").click();
    await page.locator("#restoreRecalledDraft").click();
    assert.equal(await prompt.inputValue(),"Review the retired count.");
    await openTides();
    const raw=await page.locator("#projectDiffRaw").textContent();
    const ranges=Array.from(raw.matchAll(/^@@ (-\d+(?:,\d+)? \+\d+(?:,\d+)?) @@/gm),match=>match[1]);
    assert.equal(ranges.length,2);
    assert.notEqual(ranges[0],ranges[1]);
    const filterTides=async value=>{
      if (await collapsedFiles.isVisible()) await collapsedFiles.click();
      await page.locator("#projectDiffFilter").fill(value);
      await selectStaged("tide-log.txt");
    };
    await filterTides("tide-log.txt:3");
    await page.locator("#projectDiffReview").getByRole("button",{name:/^Preview · /}).first().click();
    await page.locator("#diffAttachScope").selectOption("requested");
    assert.equal(await page.locator("#diffAttachPreview pre").textContent(),"Old 3  -Reading 3\nNew 3  +Reading 3 at the quay");
    await page.locator("#cancelDiffAttach").click();
    await filterTides("");
    const position=page.locator("#diffHunkPosition");
    assert.equal(await page.locator("#projectDiffReview .diff-legend").count(),1);
    assert.equal(await page.locator("#projectDiffReview .diff-columns > span").count(),0);
    const jumpQuery=page.locator("#diffJumpQuery"), choices=page.locator("#diffJumpResults button");
    await position.click();
    assert.equal(await choices.count(),2);
    assert.match(await choices.first().innerText(),/Lines? \d+.*\n− 2\s+Reading 2\n\+ 2\s+High tide at the quay/);
    assert.ok(await choices.first().locator(".jump-code").first().evaluate(code=>
      getComputedStyle(code).fontFamily===getComputedStyle(document.querySelector("#projectDiffReview code")).fontFamily),
      "Jump previews inherit the diff editor's code font");
    await jumpQuery.fill("./tide-log.txt:2,99");
    assert.deepEqual(await choices.locator(".jump-code").allTextContents(),["High tide at the quay","Low tide at the pier"]);
    for (const column of [2,3]) {
      await jumpQuery.fill("tide-log.txt:4:"+column);
      assert.equal(await choices.locator(".jump-code mark").textContent(),"🌠");
      assert.equal(await choices.locator(".jump-code").textContent(),readings[3]);
    }
    await jumpQuery.fill("Reading 2");
    assert.equal(await choices.first().locator("mark").first().innerText(),"Reading 2");
    await jumpQuery.fill("no such tide");
    assert.equal(await choices.count(),0);
    await jumpQuery.fill("low tide");
    assert.equal(await choices.count(),1);
    await jumpQuery.press("ArrowDown");
    await page.keyboard.press("Enter");
    await position.getByText("Change 2 of 2",{exact:true}).waitFor();
    await page.locator("#diffHunkPrevious").click();
    await page.locator("#projectDiffPatch").press("Alt+ArrowDown");
    await position.getByText("Change 2 of 2",{exact:true}).waitFor();
    await page.locator("#projectDiffRawToggle").click();
    await page.locator("#projectDiffRaw").waitFor();
    assert.ok(await page.locator("#projectDiffPatch").evaluate(el=>el.scrollTop>0));
    await page.locator("#projectDiffPatch").press("Control+f");
    // Consecutive removed lines point to their own replacements in the raw patch.
    await page.locator("#projectDiffQuery").fill("-Reading ");
    assert.equal(await page.locator("#projectDiffDestination").textContent()," · next L3");
    await page.locator("#projectDiffQuery").fill("tide at the");
    await page.locator("#projectDiffMatchCount").filter({hasText:"1 of 2"}).waitFor();
    await page.locator("#projectDiffPatch").press("Alt+j");
    assert.equal(await page.locator("#diffJumpReuse").innerText(),"Use “tide at the”");
    await page.locator("#diffJumpReuse").click();
    assert.equal(await jumpQuery.inputValue(),"tide at the");
    await choices.last().click();
    await page.locator("#projectDiffMatchCount").filter({hasText:"2 of 2"}).waitFor();
    await page.locator("#projectDiffQuery").fill("Low tide at the pier");
    await page.locator("#projectDiffPatch").press("Alt+j");
    await jumpQuery.fill("High tide at the quay");
    await jumpQuery.press("Enter");
    await position.getByText("Change 1 of 2",{exact:true}).waitFor();
    assert.equal(await page.locator("#projectDiffQuery").inputValue(),"Low tide at the pier");
    assert.ok(await page.locator("#projectDiffRaw").isVisible());
    await page.locator("#projectDiffFindClose").click();
    await page.locator("#diffHunkNext").click();
    await selectStaged("old-count.txt");
    await page.locator("#projectDiffReview code").filter({hasText:"retired reading"}).waitFor();
    await selectStaged("tide-log.txt");
    await page.locator("#projectDiffRaw").waitFor();
    await position.getByText("Change 2 of 2",{exact:true}).waitFor();
    assert.ok(await page.locator("#projectDiffPatch").evaluate(el=>el.scrollTop>0));
    await page.locator("#projectDiffRefresh").click();
    await page.locator("#projectDiffRaw").waitFor();
    await position.getByText("Change 2 of 2",{exact:true}).waitFor();
    assert.equal(await page.locator("#diffGroup-staged").textContent(),"Staged (2)");
    assert.equal(await page.locator('#projectDiffList [aria-current="true"]').getAttribute("data-path"),"tide-log.txt");
    assert.equal(await page.locator("#projectDiffRaw").textContent(),raw);
    await page.locator("#projectDiffRawToggle").click();
    assert.equal(await page.locator("#projectDiffReview .diff-section[data-current] .diff-hunk").textContent(),
      await page.locator("#projectDiffReview .diff-hunk").last().textContent());
    await page.locator("#diffHunkPrevious").click();
    await position.getByText("Change 1 of 2",{exact:true}).waitFor();
    await add.first().click();
    await added.waitFor();
    await position.click();
    await page.locator("#diffJumpResults [data-attached]").filter({hasText:"High tide at the quay"}).waitFor();
    assert.equal(await jumpQuery.inputValue(),"High tide at the quay");
    assert.equal(await choices.count(),1);
    await jumpQuery.fill("");
    assert.equal(await choices.count(),2);
    await jumpQuery.press("Escape");
    await page.locator("#diffJumpDialog").waitFor({state:"hidden"});
    await position.getByText("Change 1 of 2",{exact:true}).waitFor();
    const patch=page.locator("#projectDiffPatch");
    const lastAction=page.locator("#projectDiffReview .diff-hunk-actions button").last();
    await lastAction.scrollIntoViewIfNeeded();
    const scroll=await patch.evaluate(el=>el.scrollTop);
    assert.ok(scroll>500);
    await lastAction.click();
    await added.nth(1).waitFor();
    assert.equal(await patch.evaluate(el=>el.scrollTop),scroll);
    assert.ok(await lastAction.evaluate(el=>el===document.activeElement));
    await lastAction.press("Enter");
    await page.locator("#closeProjectTool").click();
    assert.equal(await page.locator("#attachment .attachment-chip").count(),3);
    await page.getByRole("button",{name:"3 files",exact:true}).click();
    for (const [index,content] of ["High tide at the quay","Low tide at the pier"].entries()) {
      await page.getByRole("button",{name:"Preview Diff · Shore/tide-log.txt · staged · "+ranges[index],exact:true}).click();
      await page.locator("#attachmentText").filter({hasText:"@@ "+ranges[index]+" @@"}).waitFor();
      const body=await page.locator("#attachmentText").textContent();
      assert.ok(body.includes("@@ "+ranges[index]+" @@"));
      assert.ok(body.includes("+"+content));
      assert.ok(!body.includes("@@ "+ranges[1-index]+" @@"));
      await page.keyboard.press("Escape");
    }
    console.log("Recall protects the parked draft. Two staged changes from one file have distinct names and carry only their own hunk.");

    await page.getByRole("button",{name:"Remove Diff · Shore/tide-log.txt · staged · "+ranges[0],exact:true}).click();
    await openTides();
    assert.equal(await add.count(),1);
    assert.ok(await add.isEnabled());
    assert.equal(await added.count(),1);
    assert.ok(await lastAction.isDisabled());
    readings[98]="Evening low tide at the pier";
    await fs.writeFile(log,readings.join("\n")+"\n");
    await git(secondary,["add","tide-log.txt"]);
    await page.locator("#projectDiffRefresh").click();
    await page.locator("#projectDiffReview code").filter({hasText:readings[98]}).waitFor();
    assert.equal(await added.count(),0);
    assert.ok(await lastAction.isEnabled());
    await lastAction.click();
    await added.waitFor();
    await page.locator("#closeProjectTool").click();
    const versions=page.getByRole("button",{name:/^Preview Diff .*Shore\/tide-log\.txt.*staged/});
    assert.equal(await versions.count(),2);
    for (const [index,content] of ["+Low tide at the pier","+Evening low tide at the pier"].entries()) {
      await versions.nth(index).click();
      await page.locator("#attachmentText").filter({hasText:content}).waitFor();
      assert.ok((await page.locator("#attachmentText").textContent()).includes(content));
      if (index===0) {
        await page.locator("#attachmentSourceStatus").filter({hasText:"Git diff changed"}).waitFor();
        await page.locator("#compareAttachment").click();
        await page.locator("#attachmentCurrentText").filter({hasText:"+Evening low tide at the pier"}).waitFor();
        // Closing the comparison replaces the highlighted spans with plain
        // text. The saved text must stay visible through that transition.
        const preview=await page.locator("#attachmentText").evaluateHandle(el=>{
          let cleared=false;
          const observer=new MutationObserver(()=>{ if (!el.textContent) cleared=true; });
          observer.observe(el,{childList:true});
          return ()=>{ observer.disconnect(); return cleared; };
        });
        await page.locator("#keepAttachment").click();
        await page.locator("#attachmentSourceStatus").filter({hasText:"Original kept"}).waitFor();
        assert.equal(await preview.evaluate(wasCleared=>wasCleared()),false,"Keep should preserve the reviewed snapshot without clearing and reloading it");
        await preview.dispose();
      } else await page.locator("#attachmentSourceStatus").filter({hasText:"Matches current Git change"}).waitFor();
      await page.keyboard.press("Escape");
    }
    console.log("Attaching the deep hunk retained its scroll and keyboard focus. Repeated activation added one copy. Removing a hunk and editing a staged hunk made each available again.");

    const long=path.join(secondary,"observations.txt"), outside=path.join(root,"outside.txt"), binary=path.join(primary,"binary.dat");
    const small=path.join(primary,"count.txt");
    const counts=Array.from({length:80},(_,i)=>"Sensor "+(i+1)+" nominal");
    await fs.writeFile(small,counts.join("\n"));
    const text=Array.from({length:4000},(_,line)=>"Shore observation number "+(line+1)).join("\n");
    await Promise.all([fs.writeFile(long,text),fs.writeFile(outside,text),fs.writeFile(binary,Buffer.alloc(66000))]);
    await app.evaluate(({dialog},files)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:files};
      };
    },[path.join(primary,"count.txt"),long,outside,binary]);
    await page.locator("#prompt").fill("Compare the counts.");
    await page.locator("#attachToggle").click();
    await page.locator("#attach").click();
    const status=page.locator("#status"), recovery=status.getByRole("button",{name:"Choose lines from this file"});
    await recovery.waitFor();
    assert.match(await status.innerText(),/1 file attached/);
    assert.match(await recovery.getAttribute("title"),/Shore.*observations\.txt/);
    assert.equal(await status.getByRole("button").count(),1);
    await recovery.click();
    await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value.startsWith("Shore observation number 1\n"));
    await page.getByText("Select by line number",{exact:true}).click();
    await page.getByRole("spinbutton",{name:"First line"}).fill("1");
    await page.getByRole("spinbutton",{name:"Last line"}).fill("1");
    await page.locator("#sideRangeForm button").click();
    await page.getByRole("button",{name:"Add selected lines to message"}).click();
    assert.equal(await page.locator("#prompt").inputValue(),"Compare the counts.");
    await page.getByRole("button",{name:"Preview count.txt",exact:true}).waitFor();
    await page.getByRole("button",{name:/^Preview .*observations\.txt/}).click();
    const attached=page.locator("#attachmentText");
    await attached.waitFor();
    assert.equal(await attached.textContent(),"Shore observation number 1\n");
    console.log("Mixed attachments kept the original draft and small file, offered a line picker only for the eligible oversized text file and attached its selected line.");

    const reopen=async()=>{
      await page.locator("#closeAttachments").click();
      await page.getByRole("button",{name:/^Preview .*observations\.txt/}).click();
    };
    const review=page.locator("#attachmentSourceStatus"), disk=page.locator("#attachmentCurrentText");
    const update=page.locator("#updateAttachment");
    await review.filter({hasText:"Matches file on disk"}).waitFor();
    await page.locator("#closeAttachments").click();
    const warnings=page.locator("#attachmentWarnings"), check=()=>page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    const changed=warnings.getByText("1 attachment changed",{exact:true});
    await fs.writeFile(long,"Revised reading\n"+text);
    await check();
    await changed.waitFor();
    await warnings.getByRole("button",{name:"Review"}).click();
    await review.filter({hasText:"File changed on disk"}).waitFor();
    await page.locator("#compareAttachment").click();
    assert.equal(await disk.textContent(),"Revised reading\n");
    await page.locator("#keepAttachment").click();
    await review.filter({hasText:"Original kept"}).waitFor();
    await warnings.waitFor({state:"hidden"});
    await reopen();
    await review.filter({hasText:"Original kept"}).waitFor();
    await fs.writeFile(long,"Final reading\n"+text);
    await update.click();
    await review.filter({hasText:"changed again"}).waitFor();
    assert.equal(await attached.textContent(),"Shore observation number 1\n");
    await page.locator("#compareAttachment").click();
    assert.equal(await disk.textContent(),"Final reading\n");
    await update.click();
    await review.filter({hasText:"Matches file on disk"}).waitFor();
    assert.equal(await attached.textContent(),"Final reading\n");
    await page.locator("#closeAttachments").click();
    const updated=[...counts];
    updated[32]="Sensor 33 offline";
    updated.splice(65,0,"New sensor");
    await fs.writeFile(small,updated.join("\n"));
    await page.getByRole("button",{name:"Preview count.txt",exact:true}).click();
    await page.locator("#compareAttachment").click();
    const changePosition=page.locator("#attachmentChangePosition");
    assert.equal(await changePosition.textContent(),"Change 1 of 2 · −1 +2 · Replaced nominal with offline");
    assert.equal(await attached.locator("del mark").textContent(),"nominal");
    assert.equal(await disk.locator("ins mark").textContent(),"offline");
    for (const mark of [attached.locator("del[aria-current]"),disk.locator("ins[aria-current]")]) {
      assert.ok(await mark.evaluate(node=>{
        const row=node.getBoundingClientRect(), box=node.closest(".attachment-preview-content").getBoundingClientRect();
        return row.top>=box.top && row.top<box.bottom;
      }),"Both previews jump directly to the first changed line");
    }
    assert.equal(await attached.textContent(),counts.join("\n"));
    assert.equal(await disk.textContent(),updated.join("\n"));
    await page.keyboard.press("Control+f");
    const attachmentQuery=page.locator("#attachmentQuery"), searchScope=page.locator("#attachmentFindScope");
    const match=page.locator("#attachmentMatchCount");
    await attachmentQuery.fill("offline");
    assert.equal(await match.textContent(),"No matches");
    await searchScope.selectOption("current");
    assert.equal(await match.textContent(),"1 of 1 · Line 33");
    assert.equal(await disk.evaluate(pre=>{
      const [hit]=CSS.highlights.get("attachment-current");
      return pre.contains(hit.startContainer) && hit.toString();
    }),"offline");
    await attachmentQuery.fill("Sensor");
    await attachmentQuery.press("Enter");
    assert.match(await match.textContent(),/^2 of \d+ · Line 2$/);
    await attachmentQuery.press("Shift+Enter");
    assert.match(await match.textContent(),/^1 of \d+ · Line 1$/);
    await attachmentQuery.press("Escape");
    assert.ok(await page.locator("#attachmentsDialog").isVisible());
    assert.equal(await page.evaluate(()=>CSS.highlights.has("attachment-current")),false);
    assert.equal(await attached.textContent(),counts.join("\n"));
    assert.equal(await disk.textContent(),updated.join("\n"));
    assert.ok(await disk.locator("ins[aria-current]").isVisible());
    await page.locator("#attachmentChangeNext").press("Enter");
    assert.equal(await disk.locator("ins[aria-current]").textContent(),"New sensor\n");
    assert.equal(await attached.locator("del[aria-current]").textContent(),"");
    await page.locator("#attachmentChangePrevious").click();
    assert.equal(await disk.locator("ins[aria-current]").textContent(),"Sensor 33 offline\n");
    updated[32]="Sensor 33 fixed";
    await fs.writeFile(small,updated.join("\n"));
    await update.click();
    await review.filter({hasText:"changed again"}).waitFor();
    assert.equal(await disk.locator("ins[aria-current]").textContent(),"Sensor 33 fixed\n");
    assert.equal(await attached.textContent(),counts.join("\n"));
    await update.click();
    await review.filter({hasText:"Matches file on disk"}).waitFor();
    assert.ok(await changePosition.isHidden());
    assert.equal(await attached.textContent(),updated.join("\n"));
    await page.locator("#closeAttachments").click();
    console.log("Attachment comparison jumped to line 33, stepped through changes and refreshed both panes before accepting a newer revision.");
    await fs.writeFile(long,"Later reading\n"+text);
    await fs.writeFile(small,"Another count\n");
    await page.reload();
    await warnings.getByText("2 attachments changed",{exact:true}).waitFor();
    // The three earlier diff snapshots and both files are still in this draft.
    await page.getByRole("button",{name:"4 files · 1 excerpt",exact:true}).waitFor();
    assert.ok(await page.locator("#draftItems").isHidden());
    await fs.unlink(small);
    await check();
    await warnings.getByText("1 attachment changed · 1 source unavailable",{exact:true}).waitFor();
    await warnings.getByRole("button",{name:"Review"}).click();
    await review.filter({hasText:"File changed on disk"}).waitFor();
    assert.equal(await attached.textContent(),"Final reading\n");
    assert.equal(await prompt.inputValue(),"Compare the counts.");
    console.log("The restored draft flagged both changed sources, detected a missing file on focus and opened the changed excerpt directly.");
    console.log("Compared a second-repository excerpt, kept the original, caught a second edit and updated only the selected attachment.");

    const remaining=page.locator("#attachmentRemaining"), nextFile=page.locator("#nextAffectedAttachment");
    // Refocusing the window can trigger another source check during review.
    const expectRemaining=count=>remaining.filter({hasText:new RegExp(`^${count} remaining$`)}).waitFor();
    const badges=page.locator("#attachmentChoices .attachment-badge");
    const unresolved=badges.filter({hasText:/^(Unavailable|Changed)$/});
    assert.deepEqual(await unresolved.allTextContents(),["Unavailable","Changed"]);
    await expectRemaining(2);
    assert.match(await page.locator("#pendingAttachments option:checked").getAttribute("label"),/ · Changed$/);
    await nextFile.press("Enter");
    await review.filter({hasText:"Source unavailable"}).waitFor();
    assert.equal(await attached.textContent(),updated.join("\n"));
    await nextFile.click();
    await review.filter({hasText:"File changed on disk"}).waitFor();
    await page.locator("#keepAttachment").click();
    await review.filter({hasText:"Source unavailable"}).waitFor();
    await expectRemaining(1);
    assert.ok(await nextFile.isHidden());
    assert.equal(await attached.textContent(),updated.join("\n"));
    await page.locator("#closeAttachments").click();
    await fs.writeFile(small,"Restored count\n");
    await fs.writeFile(long,"Newest reading\n"+text);
    await check();
    await warnings.getByText("2 attachments changed",{exact:true}).waitFor();
    await warnings.getByRole("button",{name:"Review"}).click();
    await review.filter({hasText:"File changed on disk"}).waitFor();
    assert.equal(await attached.textContent(),updated.join("\n"));
    await fs.writeFile(small,"Restored count, corrected\n");
    await update.click();
    await review.filter({hasText:"changed again"}).waitFor();
    await expectRemaining(2);
    await update.click();
    await attached.filter({hasText:"Final reading"}).waitFor();
    await expectRemaining(1);
    await page.locator("#keepAttachment").click();
    await review.filter({hasText:"Original kept"}).waitFor();
    await remaining.waitFor({state:"hidden"});
    // The staged tide-log snapshot was also kept earlier in this draft.
    const rows=page.locator("#attachmentChoices label");
    const countRow=rows.filter({hasText:/^count\.txt/});
    await countRow.locator(".attachment-badge").filter({hasText:"Updated"}).waitFor();
    await rows.filter({hasText:"observations.txt"}).getByText("Kept snapshot",{exact:true}).waitFor();
    await rows.filter({hasText:"tide-log.txt"}).getByText("Kept snapshot",{exact:true}).waitFor();
    assert.equal(await unresolved.count(),0);
    assert.deepEqual(await badges.allTextContents(),["Kept snapshot","Updated","Kept snapshot"]);
    await countRow.click();
    await attached.filter({hasText:"Restored count, corrected"}).waitFor();
    assert.equal(await prompt.inputValue(),"Compare the counts.");
    console.log("Attachment review skipped unaffected files, advanced only after saving, and preserved the original excerpt.");
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
