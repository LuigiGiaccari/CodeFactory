const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const prompt="Try strict rounding for the December export.";
const externalNote="Strict rounding enabled\nFinance approved the December sample.\n";

exports.seed=async function seed({workspace,engineHome}) {
  const {withSession}=await import("../../../packages/engine/sessions.js");
  const {captureEdit}=await import("../../../packages/engine/restart.js");
  const {workspaceCall}=await import("../../../packages/engine/workspace.js");
  const changes=[
    ["rounding.json",'{\n  "rounding": "line"\n}\n','{\n  "rounding": "invoice"\n}\n'],
    ["december-audit.csv",null,"invoice,difference_cents\nINV-314,1\n"],
    ["export-notes.md","December preview\n","Strict rounding enabled\n"]
  ];
  const id=await withSession(engineHome,workspace,undefined,async(session,root,save)=>{
    session.title="December export rounding";
    session.messages=[{role:"user",content:"Review the December export settings."},
      {role:"assistant",content:"The export currently rounds each line independently."},
      {role:"user",content:prompt},{role:"assistant",content:"Updated rounding, generated an audit sample, and recorded the trial."}];
    session.restartTurns=[{start:0,mode:"act"},{start:2,mode:"act"}];
    for (const [file,before,after] of changes) {
      if (before) await fs.writeFile(path.join(root,file),before,{flag:"wx"});
      await workspaceCall({name:"write_file",arguments:JSON.stringify({path:file,content:after})},root,()=>true,undefined,undefined,
        edit=>captureEdit({home:engineHome,root,session,start:2,save},edit));
    }
    return session.sessionId;
  });
  await fs.writeFile(path.join(workspace,"export-notes.md"),externalNote);
  return id;
};

exports.verify=async function verify(app,page,workspace,engineHome) {
  const id=await exports.seed({workspace,engineHome});
  await page.locator("#new").click();
  await page.waitForFunction(()=>!document.getElementById("sessions").value);
  await page.locator('[data-session-id="'+id+'"]').click();
  await page.waitForFunction(id=>document.getElementById("sessions").value===id,id);
  const turn=page.locator('#chat article[data-message-index="2"]').filter({has:page.getByText(prompt,{exact:true})});
  await turn.getByRole("button",{name:"More prompt actions",disabled:false}).press("Enter");
  await turn.getByRole("button",{name:"Restart from here",disabled:false}).press("Enter");
  await page.locator("#forkKeep:enabled").waitFor();
  assert.equal(await page.locator("#forkKeep").textContent(),"Open draft in new chat");
  const captureCopy=require("./capture-copy.cjs");
  const internal=await captureCopy(app,async()=>{
    await page.locator("#copyRestartLink").click();
    await page.getByText("Copied CodeFactory message link.",{exact:true}).waitFor();
  });
  assert.equal(internal,"codefactory://chat/"+id+"/2");
  const exported=path.join(workspace,"Restart sample #2.md");
  await app.evaluate(({dialog},filePath)=>{
    const original=dialog.showSaveDialog;
    dialog.showSaveDialog=async()=>{dialog.showSaveDialog=original;return {filePath,canceled:false};};
  },exported);
  const external=await captureCopy(app,async()=>{
    await page.locator("#exportRestartLink").click();
    await page.getByText("Copied transcript file link.",{exact:true}).waitFor();
  });
  assert.equal(require("node:url").fileURLToPath(external),exported);
  const transcript=await fs.readFile(exported,"utf8");
  assert.ok(transcript.includes("The export currently rounds each line independently."));
  assert.ok(transcript.includes("[CodeFactory source]("+internal+")"));
  assert.ok(transcript.trimEnd().endsWith(prompt));
  assert.ok(!transcript.includes("Updated rounding"));
  await fs.unlink(exported);
  await page.locator("#restartSummary").check();
  await page.locator("#restartQuery").fill("export settings");
  assert.equal(await page.locator("#restartTurn").inputValue(),"1");
  assert.equal(await page.locator("#summarizeThrough").textContent(),"Summarize all 2 turns");
  assert.equal(await page.locator("#restartUse").textContent(),"Use turn 1");
  await page.locator("#restartClear").click();
  assert.equal(await page.locator("#restartTurn").inputValue(),"2");
  await page.locator("#restartNew").check();
  await page.locator("#forkKeep:enabled").waitFor();
  assert.match(await page.locator("#restartBoundary").textContent(),/unsent draft/);
  assert.match(await page.locator("#restartBoundary").innerText(),/Includes turn 1/);
  assert.match(await page.locator("#restartQuestion").innerText(),/^Copied to draft · /);
  assert.ok(await page.locator("#restartNext").isHidden());
  const restore=page.getByRole("checkbox",{name:"Restore rounding.json",exact:true});
  const remove=page.getByRole("checkbox",{name:"Remove december-audit.csv",exact:true});
  const changed=page.getByRole("checkbox",{name:"Restore export-notes.md",exact:true});
  assert.ok(await changed.isDisabled());
  assert.ok(await page.locator("#forkRestore").isDisabled());
  await page.getByRole("button",{name:"Select all available"}).click();
  assert.ok(await restore.isChecked() && await remove.isChecked() && !await changed.isChecked());
  assert.equal(await page.locator("#forkRestore").textContent(),"Open new chat · restore 1 file and remove 1 file");
  await page.getByRole("button",{name:"Clear selection"}).click();
  await restore.check();
  assert.equal(await page.locator("#forkRestore").textContent(),"Open new chat and restore 1 file");
  assert.ok(await page.locator("#forkKeep").isHidden());
  await page.locator("#restartNew").press("ArrowRight");
  assert.ok(await page.locator("#restartSummary").isChecked());
  assert.equal(await page.locator("#restartBoundary").innerText(),"2 summarized · 0 kept");
  assert.equal(await page.locator("#restartNext").innerText(),"No later turns to keep");
  assert.ok(await page.locator("#summarizeThrough").isVisible());
  assert.equal(await page.locator("#summarizeThrough").textContent(),"Summarize all 2 turns");
  assert.ok(await page.locator("#restoreDiff").isHidden());
  assert.ok(await page.locator("#forkRestore").isHidden());
  await page.locator("#restartSummary").press("ArrowLeft");
  assert.ok(await page.locator("#forkRestore").isVisible());
  assert.ok(await restore.isChecked());
  await require("./compact-decision-dialog.cjs")(page,"#restartDialog");
  assert.match(await page.locator("#restoreDiff .restore-addition").first().innerText(),/^\+/);
  const updated='{"rounding":"manual"}\n';
  await fs.writeFile(path.join(workspace,"rounding.json"),updated);
  await page.locator("#forkRestore").click();
  await page.locator("#restoreFiles input[aria-label='Restore rounding.json']:disabled").waitFor();
  assert.ok(await page.locator("#forkRestore").isDisabled());
  assert.equal(await remove.isChecked(),false);
  await remove.check();
  assert.equal(await page.locator("#forkRestore").textContent(),"Open new chat and remove 1 file");
  assert.equal(await page.locator("#restoreDiff .restore-removal").last().innerText(),"-INV-314,1");
  assert.match(await page.locator("#restoreDiff").innerText(),/^-INV-314,1/m);
  await page.locator("#forkRestore").click();
  await page.waitForFunction(text=>!document.querySelector("#restartDialog").open && document.querySelector("#prompt").value===text,prompt);
  assert.notEqual(await page.locator("#sessions").inputValue(),id);
  await assert.rejects(fs.stat(path.join(workspace,"december-audit.csv")),{code:"ENOENT"});
  assert.equal(await fs.readFile(path.join(workspace,"rounding.json"),"utf8"),updated);
  assert.equal(await fs.readFile(path.join(workspace,"export-notes.md"),"utf8"),externalNote);
};
