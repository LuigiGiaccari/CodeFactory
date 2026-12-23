const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const { once } = require("node:events");
const repair = require("../../../tests/repair-fixture.cjs");
const workflow = require("../../../tests/conversation-fixture.cjs");
const catalog = require("../../../tests/scoped-edit-fixture.cjs");
const modelPicker = require("../../../tests/model-picker-fixture.cjs");
const insights = require("../../../tests/request-insights-fixture.cjs");
const routerSettings = require("../../../tests/router-settings-fixture.cjs");
const actPermissions = require("../../../tests/act-permissions-fixture.cjs");
const installedUI = require("./installed-ui.cjs");
const quality = require("../../../tests/quality-fixture.cjs");
const restart = require("../../../tests/restart-fixture.cjs");
const parallel = require("./parallel-ui.cjs");
const language=require("./language-flow.cjs");
const attachments=require("../../../tests/attachment-fixture.cjs");
exports.run = async function run(vscode = require("vscode")) {
  const receipt=process.env.CODEFACTORY_QA_RECEIPT;
  const checkpoints=[...require("./installed-checkpoints.json")];
  async function checkpoint(name) {
    assert.equal(name,checkpoints.shift(),"Unexpected installed editor checkpoint: "+name);
    await fs.appendFile(receipt+".progress",name+"\n");
  }
  async function publish(file,text) {
    await fs.writeFile(file+".tmp",text);
    await fs.rename(file+".tmp",file);
  }
  const ext = vscode.extensions.getExtension("codefactory-tools.codefactory-editor");
  assert.ok(ext);
  assert.equal(ext.packageJSON.version, require("../package.json").version);
  await ext.activate();
  const path = require("node:path");
  const {pathToFileURL} = require("node:url");
  const [packagedEngine,packagedHost] = await Promise.all(["engine/index.js","host.mjs"].map(
    file=>import(pathToFileURL(path.join(ext.extensionPath,file)).href)));
  await require("./host-flow.cjs").verifyHostFlow({createEngine:packagedEngine.createEngine,createChatHost:packagedHost.createChatHost,
    dir:path.join(path.dirname(process.env.CODEFACTORY_QA_RECEIPT),"host-workflows")});
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes("codefactory.open") && commands.includes("codefactory.newConversationTab") && commands.includes("codefactory.chooseProfile") && commands.includes("codefactory.checkForUpdates"));
  await checkpoint("Extension activation, host workflows and command registration");
  let server;
  const budget = require("../../../tests/provider-budget-fixture.cjs")();
  let fixtureError, phase="activation";
  const requests=[];
  const priorityRequests=[];
  let greetingModel;
  const probe=parallel.provider();
  const port = process.env.CODEFACTORY_QA_PORT;
  try {
    if (port || process.env.CODEFACTORY_QA_NATIVE_UI) {
      server = http.createServer(async (req, res) => {
        if (budget.respond(req,res)) return;
        let payload="";
        for await (const part of req) payload+=part;
        const body=JSON.parse(payload);
        const messages=body.messages;
        if (messages.at(-1)?.content === "hello") greetingModel = body.model;
        if (messages.at(-1)?.content === routerSettings.prompt) priorityRequests.push(body.model);
        requests.push(messages.at(-1)?.role+"/"+messages.length);
        let completion;
        try {
          completion=require("./git-review-ui.cjs").reply(body) || insights.reply(body) || attachments.reply(body) ||
            language.reply(body) || await probe.reply(body) || quality.reply(body) || restart.reply(body) ||
            catalog.reply(body) || workflow.reply(body) || repair.reply(body);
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
        if (last.role === "user" && ["Propose an edit to decline.","Propose an edit to approve."].includes(last.content)) {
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
          connection: { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", stream: true, budgetProvider:"pliny" },
          models: modelPicker.models.map(model => model.id === "quick-edit" ? {...model,contextWindow:32768} : model),
          profiles: [{ id: "standard", pool: ["sample"], rules: [] }, routerSettings.preset],
          defaultProfile: "standard",
          rules:{userFiles:[guide]},
          compaction:{strategy:"summary",inputTokens:2048,threshold:0.9},
        }),
      );
    }
    // Attach before the panel is created. VS Code hosts its chat out of
    // process and an already-open webview may be missing from the frame tree.
    const browser=port ? await require(process.env.CODEFACTORY_PLAYWRIGHT).chromium.connectOverCDP(
      "http://127.0.0.1:"+port,{timeout:10000}) : undefined;
    if (browser && process.env.CODEFACTORY_QA_NATIVE_UI) {
      // The debugger is attached to the editor launched with this run's private profile.
      const session = await browser.newBrowserCDPSession();
      try {
        const {processInfo} = await session.send("SystemInfo.getProcessInfo");
        const pid = processInfo.find(process=>process.type==="browser")?.id;
        assert.ok(Number.isSafeInteger(pid) && pid>0,"Missing isolated editor process ID");
        process.env.CODEFACTORY_QA_EDITOR_PID = String(pid);
      } finally { await session.detach(); }
    }
    await vscode.commands.executeCommand("codefactory.open");
    await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT + ".commands", "activated");
    phase="model and tool settings";
    if (browser && !process.env.CODEFACTORY_QA_LANGUAGE_ONLY) {
      const frame=await installedUI.chatFrame(browser);
      await installedUI.dismissStartupWarning(frame.page());
      await budget.verify(frame);
      await modelPicker.verify(frame, "editor result");
      await checkpoint("Provider budget and model selection");
      await insights.verify(frame);
      await actPermissions.verify(frame, id => frame.locator("#sessions").selectOption(id));
      await checkpoint("Request insights and conversation permissions");
      await require("../../../tests/mcp-settings-fixture.cjs").verify(frame, process.env.CODEFACTORY_PROFILE);
      await require("../../../tests/ado-settings-fixture.cjs").verify(frame);
      assert.equal(greetingModel, "quick-edit");
      await routerSettings.verify(frame, {profile:process.env.CODEFACTORY_PROFILE,observedModels:priorityRequests,reply:"editor result"});
      await checkpoint("Tool settings and routing profiles");
    }
    if (process.env.CODEFACTORY_QA_LANGUAGE_ONLY) {
      phase="editor language service";
      await installedUI.language(browser,vscode);
    } else if (process.env.CODEFACTORY_QA_NATIVE_UI) {
      const run=require('node:util').promisify(require('node:child_process').execFile);
      const path=require('node:path');
      const interact=name=>{
        phase=name;
        return installedUI.interact(name,browser,vscode,requests,checkpoint);
      };
      async function reopenPanel() {
        const panel=vscode.window.tabGroups.all.flatMap(group=>group.tabs).find(tab=>tab.input instanceof vscode.TabInputWebview && tab.label.startsWith("CodeFactory"));
        assert.ok(panel && await vscode.window.tabGroups.close(panel));
        await vscode.commands.executeCommand("codefactory.open");
      }
      await interact("Report");
      const sessionRoot=path.join(process.env.CODEFACTORY_HOME,"sessions");
      const [scope]=await fs.readdir(sessionRoot);
      const sessionDir=path.join(sessionRoot,scope);
      async function readRecords(directory) {
        const files = (await fs.readdir(directory)).filter(name=>name.endsWith(".json"));
        return Promise.all(files.map(async name=>JSON.parse(await fs.readFile(path.join(directory,name),"utf8"))));
      }
      const reports=path.join(process.env.CODEFACTORY_HOME,"reports");
      const report=(await readRecords(reports)).find(r=>r.description==="Review this answer.");
      assert.ok(report?.cost && !Object.hasOwn(report,"transcript"));
      const session=JSON.parse(await fs.readFile(path.join(sessionDir,report.sessionId+".json"),"utf8"));
      assert.equal(session.messages.at(-1).content,"editor result");
      await checkpoint("Saved report and conversation");
      await reopenPanel();
      const target=path.join(vscode.workspace.workspaceFolders[0].uri.fsPath,"native.txt");
      await fs.writeFile(target,"original fixture");
      await interact("Deny");
      assert.equal(await fs.readFile(target,"utf8"),"original fixture");
      await checkpoint("Declined native edit");
      await interact("Approve");
      assert.equal(await fs.readFile(target,"utf8"),"approved fixture");
      await checkpoint("Approved native edit");
      const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
      await repair.seed(workspace);
      await reopenPanel();
      await interact("DenyCommand");
      const declined = (await readRecords(sessionDir)).find(s=>s.messages.at(-1)?.content === repair.denied);
      assert.ok(declined, "Declining the native command dialog should return a denial to the provider.");
      await assert.rejects(fs.stat(path.join(workspace,".test-runs")), {code:"ENOENT"});
      await checkpoint("Declined native command");
      await interact("Repair");
      const fixed = (await readRecords(sessionDir)).find(s=>s.sessionId === declined.sessionId);
      assert.equal(fixed.messages.at(-1).content, repair.success);
      repair.assertHistory(fixed.messages);
      await repair.verify(workspace);
      assert.ok(fixed.ledger.length > declined.ledger.length);
      await checkpoint("Repaired failing test");
      await reopenPanel();
      await interact("ResumeRepair");
      const recoveredReport = (await readRecords(reports)).find(r=>r.sessionId === fixed.sessionId);
      assert.ok(recoveredReport, "The reopened panel must report the same repaired conversation.");
      assert.equal(recoveredReport.cost.calls, fixed.ledger.length);
      assert.equal(recoveredReport.cost.estimatedCalls, fixed.ledger.length);
      assert.ok(!Object.hasOwn(recoveredReport,"transcript"));
      await checkpoint("Resumed repair and verified cost report");
      const stateDir=path.dirname(process.env.CODEFACTORY_QA_RECEIPT);
      const transcript=path.join(stateDir,"selected.json"), content=JSON.stringify(workflow.importFile());
      await fs.writeFile(transcript,content);
      await interact("PlanAndCompact");
      await checkpoint("Reviewed plan, execution and compaction");
      await interact("Memory");
      await checkpoint("Saved scoped memory");
      await interact("RecallAndImport");
      await checkpoint("Recalled memory and resumed imported conversation");
      await interact("TaskWorktree");
      assert.equal(await fs.readFile(transcript,"utf8"),content);
      const result=(await readRecords(sessionDir)).find(s=>s.title===workflow.prompts.ask);
      assert.equal(result.mode,"act");
      assert.equal(result.compaction.reason,"manual");
      assert.ok(result.compaction.count>=1 && result.ledger.length>=5);
      assert.ok(result.messages.some(m=>m.role==="user" && m.content===workflow.prompts.ask));
      const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith("GIT_")));
      const staged=await run("git",["-C",workspace,"diff","--cached","--name-only"],{windowsHide:true,env:gitEnv});
      assert.deepEqual(staged.stdout.trim().split(/\r?\n/),["task-only.txt","workflow.txt"]);
      await checkpoint("Applied task worktree and verified staged changes");
      await catalog.seed(workspace,path.join(stateDir,"instructions.md"));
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
        await checkpoint(phase==="DeclineEdit" ? "Declined scoped edit" : "Accepted scoped edit");
      }
      phase="advanced workflows";
      await installedUI.advanced(browser,vscode,probe,checkpoint);
      assert.deepEqual(checkpoints,[],"The installed workflow did not complete every checkpoint.");
    } else if (port) {
      const frame=await installedUI.chatFrame(browser);
      await frame.locator("#sessions option").nth(1).waitFor({ state: "attached" });
      await frame.waitForFunction(() =>
        document.querySelector("#cost").textContent.startsWith("Conversation cost: "),
      );
      await frame.locator("#moreActions").click();
      await frame.locator("#report").click();
      assert.equal(await frame.locator("#includeTranscript").isChecked(), false);
      await frame.locator("#description").fill("Review this answer.");
      await frame.getByRole("button", { name: "Save local report" }).click();
      await frame.locator("#reportDialog[open] #localReportPath").waitFor();
      await frame.locator("#dismissReport").click();
      await frame.locator("#previewIssue").click();
      await frame.locator("#issueDialog[open]").waitFor();
      assert.ok(await frame.locator("#issueTitle").inputValue());
      assert.ok(await frame.locator("#issueBody").inputValue());
      await frame.locator("#cancelIssue").click();
    }
    await publish(receipt,port || process.env.CODEFACTORY_QA_NATIVE_UI ? "streamed" : "activated");
  } catch(error) {
    const failure=String(error.stderr || error.stack || error.message).slice(0,2000);
    const provider=fixtureError ? "\nProvider fixture: "+String(fixtureError.stack || fixtureError.message).slice(0,2000) : "";
    await publish(receipt+".error",phase+"\n"+failure+provider);
    throw error;
  } finally {
    if (server) {
      server.closeAllConnections();
      server.close();
    }
  }
  console.log("CodeFactory activation, command registration and chat panel passed.");
};
