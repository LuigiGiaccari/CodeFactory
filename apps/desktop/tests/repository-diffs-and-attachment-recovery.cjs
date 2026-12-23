const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyRepositoryReview(executablePath) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const {selectedProjectRoots} = await import("../../../packages/engine/project-context.js");
  const {git} = await import("../../../packages/engine/worktrees.js");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-repo-review-")));
  const primary = path.join(root,"Harbor"), secondary = path.join(root,"Shore"), home = path.join(root,"data");
  let app;
  try {
    for (const repo of [primary,secondary]) {
      await fs.mkdir(repo);
      await git(repo,["init","-q"]);
      await fs.writeFile(path.join(repo,"count.txt"),path.basename(repo)+" count\n");
    }
    const id = await withSession(home,primary,null,async(session,_dir,save)=>{
      session.title="Tide counts";
      session.messages=[{role:"user",content:"Review the counts."},{role:"assistant",content:"Ready."}];
      session.projectRoots=await selectedProjectRoots({home,preferencesHome:home,workspace:primary,folders:[secondary]});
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
    app=await launchCandidate({executablePath,env});
    const page=await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,id);
    await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
    const tree=page.locator("#sideTreeRepository"), picker=page.locator("#projectDiffPane").getByRole("combobox",{name:"Repository",exact:true});
    const collapsedFiles=page.locator('#projectDiffFileToggle[aria-expanded="false"]');
    await tree.selectOption(secondary);
    await page.locator("#railDiffs").click();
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
    await page.locator("#closeProjectTool").click();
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
    await page.getByRole("button",{name:"Add change to message"}).press("Enter");
    const added=page.getByRole("button",{name:"Added to draft",exact:true});
    await added.waitFor();
    assert.ok(await added.isDisabled());
    await page.locator("#closeProjectTool").click();
    const diffAttachment=page.getByRole("button",{name:/^Preview Diff .*Shore\/old-count\.txt.*staged/});
    await diffAttachment.click();
    assert.match(await page.locator("#attachmentText").textContent(),/Shore\/old-count\.txt \(staged\)\n@@ -1 \+0,0 @@\n-retired reading$/);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#prompt").inputValue(),"Review the retired count.");
    console.log("A staged deletion in the second repository attached the exact reviewed hunk and preserved the unsent prompt.");

    const prompt=page.locator("#prompt"), add=page.getByRole("button",{name:"Add change to message"});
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
    await add.first().click();
    await added.waitFor();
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
      assert.ok((await page.locator("#attachmentText").textContent()).includes(content));
      await page.keyboard.press("Escape");
    }
    console.log("Attaching the deep hunk retained its scroll and keyboard focus. Repeated activation added one copy. Removing a hunk and editing a staged hunk made each available again.");

    const long=path.join(secondary,"observations.txt"), outside=path.join(root,"outside.txt"), binary=path.join(primary,"binary.dat");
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
    await fs.writeFile(long,"Revised reading\n"+text);
    await reopen();
    await page.locator("#compareAttachment").click();
    assert.equal(await disk.textContent(),"Revised reading\n");
    await page.locator("#keepAttachment").click();
    await review.filter({hasText:"Original kept"}).waitFor();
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
    assert.equal(await page.locator("#prompt").inputValue(),"Compare the counts.");
    console.log("Compared a second-repository excerpt, kept the original, caught a second edit and updated only the selected attachment.");
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
