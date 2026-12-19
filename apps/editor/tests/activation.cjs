const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const { once } = require("node:events");
const repair = require("../../../tests/repair-fixture.cjs");
const workflow = require("../../../tests/conversation-fixture.cjs");
const catalog = require("../../../tests/scoped-edit-fixture.cjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
exports.run = async function run(vscode = require("vscode")) {
  const ext = vscode.extensions.getExtension("codefactory-tools.codefactory-editor");
  assert.ok(ext);
  assert.equal(ext.packageJSON.version, "0.1.0");
  await ext.activate();
  const path = require("node:path");
  const {pathToFileURL} = require("node:url");
  const [packagedEngine,packagedHost] = await Promise.all(["engine/index.js","host.mjs"].map(
    file=>import(pathToFileURL(path.join(ext.extensionPath,file)).href)));
  await require("./host-flow.cjs").verifyHostFlow({createEngine:packagedEngine.createEngine,createChatHost:packagedHost.createChatHost,
    dir:path.join(path.dirname(process.env.CODEFACTORY_QA_RECEIPT),"host-workflows")});
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes("codefactory.open") && commands.includes("codefactory.chooseProfile"));
  let server;
  let fixtureError;
  const port = process.env.CODEFACTORY_QA_PORT;
  try {
    if (port || process.env.CODEFACTORY_QA_NATIVE_UI) {
      server = http.createServer(async (req, res) => {
        let payload="";
        for await (const part of req) payload+=part;
        const body=JSON.parse(payload);
        const messages=body.messages;
        let completion;
        try {
          completion=catalog.reply(body) || workflow.reply(body) || repair.reply(body);
        } catch (error) {
          fixtureError=error;
          res.writeHead(500).end();
          return;
        }
        if (completion) {
          res.writeHead(200,{"content-type":"application/json"});
          res.end(JSON.stringify(completion));
          return;
        }
        const last=messages.at(-1);
        if (last.role === "user" && last.content === "propose an edit") {
          res.writeHead(200,{"content-type":"application/json"});
          res.end(JSON.stringify({choices:[{message:{role:"assistant",tool_calls:[{id:"native-"+messages.length,type:"function",
            function:{name:"write_file",arguments:JSON.stringify({path:"native.txt",content:"approved fixture"})}}]}}]}));
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const text of ["editor ", "result"])
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n");
        res.end("data: [DONE]\n\n");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const guide = path.join(path.dirname(process.env.CODEFACTORY_QA_RECEIPT),"instructions.md");
      await fs.writeFile(guide,catalog.userNote);
      await fs.writeFile(
        process.env.CODEFACTORY_PROFILE,
        JSON.stringify({
          version: 1,
          connection: { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", stream: true },
          models: [{ id: "sample", pricing: {currency:"USD",inputPerMillion:1,outputPerMillion:2} }],
          profiles: [{ id: "standard", pool: ["sample"], rules: [] }],
          defaultProfile: "standard",
          rules:{userFiles:[guide]},
          compaction:{strategy:"basic",inputTokens:2048,threshold:0.9},
        }),
      );
    }
    await vscode.commands.executeCommand("codefactory.open");
    await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT + ".commands", "activated");
    if (process.env.CODEFACTORY_QA_NATIVE_UI) {
      const run=require('node:util').promisify(require('node:child_process').execFile);
      const path=require('node:path');
      async function interact(phase) {
        const timeout = 90000;
        try {
          await run("powershell.exe",["-NoProfile","-NonInteractive","-File",path.join(__dirname,"windows-ui.ps1"),
            "-WindowTitle",process.env.CODEFACTORY_QA_TITLE,"-ExtensionPid",String(process.pid),"-Phase",phase,
            "-RepairPrompt",repair.prompt],{timeout,windowsHide:true});
        } catch (error) {
          const reason=error.killed ? "timed out after "+timeout/1000+" seconds." : "failed.";
          throw new Error("Native editor phase "+phase+" "+reason+" "+(error.stderr?.trim() || error.message));
        }
      }
      async function reopenPanel() {
        const panel=vscode.window.tabGroups.all.flatMap(group=>group.tabs).find(tab=>tab.label==="CodeFactory");
        assert.ok(panel && await vscode.window.tabGroups.close(panel));
        await vscode.commands.executeCommand("codefactory.open");
      }
      await interact("Report");
      const sessionRoot=path.join(process.env.CODEFACTORY_HOME,"sessions");
      const [scope]=await fs.readdir(sessionRoot);
      const [record]=await fs.readdir(path.join(sessionRoot,scope));
      const session=JSON.parse(await fs.readFile(path.join(sessionRoot,scope,record),"utf8"));
      assert.equal(session.messages.at(-1).content,"editor result");
      const reports=path.join(process.env.CODEFACTORY_HOME,"reports");
      const [reportFile]=await fs.readdir(reports);
      const report=JSON.parse(await fs.readFile(path.join(reports,reportFile),"utf8"));
      assert.ok(report.cost && !Object.hasOwn(report,"transcript"));
      await reopenPanel();
      const target=path.join(vscode.workspace.workspaceFolders[0].uri.fsPath,"native.txt");
      await fs.writeFile(target,"original fixture");
      await interact("Deny");
      assert.equal(await fs.readFile(target,"utf8"),"original fixture");
      await interact("Approve");
      assert.equal(await fs.readFile(target,"utf8"),"approved fixture");
      const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
      await repair.seed(workspace);
      await reopenPanel();
      const sessionDir = path.join(sessionRoot,scope);
      async function readRecords(directory) {
        const files = (await fs.readdir(directory)).filter(name=>name.endsWith(".json"));
        return Promise.all(files.map(async name=>JSON.parse(await fs.readFile(path.join(directory,name),"utf8"))));
      }
      await interact("DenyCommand");
      const declined = (await readRecords(sessionDir)).find(s=>s.messages.at(-1)?.content === repair.denied);
      assert.ok(declined, "Declining the native command dialog should return a denial to the provider.");
      await assert.rejects(fs.stat(path.join(workspace,".test-runs")), {code:"ENOENT"});
      await interact("Repair");
      const fixed = (await readRecords(sessionDir)).find(s=>s.sessionId === declined.sessionId);
      assert.equal(fixed.messages.at(-1).content, repair.success);
      repair.assertHistory(fixed.messages);
      await repair.verify(workspace);
      assert.ok(fixed.ledger.length > declined.ledger.length);
      await reopenPanel();
      await interact("ResumeRepair");
      const recoveredReport = (await readRecords(reports)).find(r=>r.sessionId === fixed.sessionId);
      assert.ok(recoveredReport, "The reopened panel must report the same repaired conversation.");
      assert.equal(recoveredReport.cost.calls, fixed.ledger.length);
      assert.equal(recoveredReport.cost.estimatedCalls, fixed.ledger.length);
      assert.ok(!Object.hasOwn(recoveredReport,"transcript"));
      const stateDir=path.dirname(process.env.CODEFACTORY_QA_RECEIPT);
      const transcript=path.join(stateDir,"selected.json"), content=JSON.stringify(workflow.importFile());
      await fs.writeFile(transcript,content);
      await fs.writeFile(path.join(stateDir,"workflow-input.json"),JSON.stringify({
        workspace,transcript,prompts:workflow.prompts,userNote:workflow.userNote,workspaceNote:workflow.workspaceNote,contents:workflow.contents}));
      for (const phase of ["PlanAndCompact","MemoryAndImport","TaskWorktree"]) await interact(phase);
      assert.equal(await fs.readFile(transcript,"utf8"),content);
      const result=(await readRecords(sessionDir)).find(s=>s.title===workflow.prompts.ask);
      assert.equal(result.mode,"act");
      assert.ok(result.compaction.count>=1 && result.ledger.length>=5);
      assert.ok(result.messages.some(m=>m.role==="user" && m.content===workflow.prompts.ask));
      const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith("GIT_")));
      const staged=await run("git",["-C",workspace,"diff","--cached","--name-only"],{windowsHide:true,env:gitEnv});
      assert.deepEqual(staged.stdout.trim().split(/\r?\n/),["task-only.txt","workflow.txt"]);
      await catalog.seed(workspace,path.join(stateDir,"instructions.md"));
      await fs.writeFile(path.join(stateDir,"catalog-input.json"),JSON.stringify({prompt:catalog.prompt,path:catalog.target}));
      for (const [phase,expected,outcome] of [["DeclineEdit",catalog.before,catalog.declined],["AcceptEdit",catalog.after,catalog.accepted]]) {
        let visibleDiff;
        const observer=vscode.window.onDidChangeVisibleTextEditors(editors=>{
          const preview=editors.find(e=>e.document.uri.scheme==="codefactory-proposal" && e.document.uri.path.endsWith("/labels.txt.diff"));
          if (preview) visibleDiff=preview.document.getText();
        });
        try { await interact(phase); }
        finally { observer.dispose(); }
        assert.match(visibleDiff,/^-widget=teh blue\r?\n\+widget=the blue$/m,"The native editor must display the reviewed hunk.");
        await catalog.verifyFile(workspace,expected);
        assert.ok((await readRecords(sessionDir)).some(record=>record.messages.at(-1)?.content===outcome));
      }
    } else if (port) {
      const { chromium } = require(process.env.CODEFACTORY_PLAYWRIGHT);
      const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 10000 });
      let frame;
      for (const page of browser.contexts().flatMap(c=>c.pages())) await page.bringToFront();
      for (let attempt = 0; attempt < 140 && !frame; attempt++) {
        for (const page of browser.contexts().flatMap((c) => c.pages())) {
          for (const candidate of page.frames()) {
            if (
              await candidate
                .locator("#models option[value=sample]")
                .count()
                .catch(() => 0)
            ) {
              frame = candidate;
              break;
            }
          }
        }
        if (!frame) await sleep(250);
      }
      if (!frame) {
        const frames = [];
        for (const page of browser.contexts().flatMap((c) => c.pages())) {
          for (const candidate of page.frames())
            frames.push({
              url: candidate.url().split("?")[0],
              status: await candidate
                .locator("#status")
                .allTextContents()
                .catch(() => []),
              iframes: await candidate
                .locator("iframe")
                .evaluateAll((nodes) => nodes.map((n) => [n.title, n.src.split("?")[0]])),
              landmarks: await candidate
                .locator("[role=dialog],.editor-group-container .tab-label")
                .allTextContents()
                .catch(() => []),
            });
        }
        await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT + ".diagnostic", JSON.stringify(frames));
      }
      assert.ok(frame, "Packaged chat renderer did not show the configured model.");
      await frame.locator("#prompt").fill("hello");
      await frame.locator("#send").click();
      await frame.getByText("editor result", { exact: true }).waitFor({ timeout: 15000 });
      await frame.locator("#sessions option").nth(1).waitFor({ state: "attached" });
      await frame.waitForFunction(() =>
        document.querySelector("#cost").textContent.startsWith("Conversation cost: "),
      );
      await frame.locator("#report").click();
      assert.equal(await frame.locator("#includeTranscript").isChecked(), false);
      await frame.locator("#description").fill("Review this answer.");
      await frame.getByRole("button", { name: "Save local report" }).click();
      await frame.locator("#showReport").waitFor();
      await frame.locator("#previewIssue").click();
      await frame.locator("#issueDialog[open]").waitFor();
      assert.ok(await frame.locator("#issueTitle").inputValue());
      assert.ok(await frame.locator("#issueBody").inputValue());
      await frame.locator("#cancelIssue").click();
    }
    if (process.env.CODEFACTORY_QA_RECEIPT)
      await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT, port || process.env.CODEFACTORY_QA_NATIVE_UI ? "streamed" : "activated");
  } catch(error) {
    await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT+'.error',String(fixtureError?.message || error.stderr || error.message).slice(0,2000));
    throw error;
  } finally {
    if (server) {
      server.closeAllConnections();
      server.close();
    }
  }
  console.log("CodeFactory activation, command registration and chat panel passed.");
};
