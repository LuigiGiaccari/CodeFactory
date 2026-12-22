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
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
