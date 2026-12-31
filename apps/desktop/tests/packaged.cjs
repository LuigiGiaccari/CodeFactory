const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { once } = require("node:events");
const launchCandidate = require("./launch-candidate.cjs");
const transcript = require("./transcript-usability.cjs");
const quality = require("../../../tests/quality-fixture.cjs");
const modelPicker = require("../../../tests/model-picker-fixture.cjs");
const insights = require("../../../tests/request-insights-fixture.cjs");
const routerSettings = require("../../../tests/router-settings-fixture.cjs");
const actPermissions = require("../../../tests/act-permissions-fixture.cjs");

async function checkComposerLayout(app, page) {
  const original = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
  const actions = page.locator("#conversationActionsToggle");
  const menu = page.locator("#conversationActionsMenu:popover-open");
  async function pressActionKey(key) {
    // Resizing while another window takes focus can lose a key. Only
    // redispatch an undelivered key, never toggle an already open menu or
    // conceal a handler that received the key and failed to act.
    const receipt = await actions.evaluateHandle((button,key)=>{
      let received=false;
      const record=event=>{ if (event.key===key) received=true; };
      button.addEventListener("keydown",record,true);
      return ()=>{button.removeEventListener("keydown",record,true);return received;};
    },key);
    let received;
    try { await page.keyboard.press(key); }
    finally {
      received=await receipt.evaluate(finish=>finish());
      await receipt.dispose();
    }
    if (!received && (await menu.count()>0)!==(key==="Enter")) {
      await page.bringToFront();
      await actions.press(key);
    }
  }
  const resize = async size => {
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), size);
    // At the drawer breakpoint the sidebar's media-query listener updates
    // focus and hit testing after the native window reports its new size.
    await page.waitForFunction(([width, height]) =>
      innerWidth === width && innerHeight === height &&
      document.querySelector("#sideToggle").getAttribute("aria-expanded") === String(!matchMedia("(max-width:760px)").matches),
    size);
  };
  try {
    for (const size of [[1180,720], [1024,768], [900,650], [720,640], [460,440]]) {
      await resize(size);
      if (size[0] === 1180) {
        for (const id of ["filesPlacement","browserPlacement"]) {
          await page.locator("#"+id+' input[value="right"]').evaluate(radio => radio.click());
        }
        assert.ok(await page.locator("#railFiles").isVisible());
        assert.ok(await page.locator("#railBrowser").isVisible());
        assert.ok(await page.locator("#projectToolRail button").evaluateAll(buttons=>buttons.every(button=>
          button.offsetWidth===34 && button.offsetHeight===34 && button.querySelector("svg").getBoundingClientRect().width===18)));
        const header = await page.locator(".side-brand").boundingBox();
        for (const id of ["sideConversations","settingsToggle"]) {
          const box = await page.locator("#"+id).boundingBox();
          assert.ok(box && box.y >= header.y && box.y+box.height <= header.y+header.height, id+" fits in the header");
        }
        const pane = await page.locator("#sideConversationPane").boundingBox();
        const sidebar = await page.locator("#workspaceSidebar").boundingBox();
        assert.ok(pane.width >= sidebar.width-2,"Chats uses the full sidebar width");
        await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
        assert.ok((await page.locator(".side-nav").boundingBox()).height > header.height,"The rail returns for multiple destinations");
        await page.locator('#filesPlacement input[value="right"]').evaluate(radio => radio.click());
      } else if (size[0] === 1024) {
        assert.ok(await page.locator("#sideViewPicker").isVisible());
        assert.ok(await page.locator(".side-nav").isHidden());
      }
      if (size[0]>=900) {
        await page.waitForFunction(()=>Math.abs(
          document.querySelector(".side-brand").getBoundingClientRect().bottom-
          document.querySelector("body > header").getBoundingClientRect().bottom
        )<1);
        assert.ok(await page.locator(".side-brand-name").evaluate(name=>name.scrollWidth<=name.clientWidth+1),
          "The sidebar brand fits at "+size[0]);
        assert.equal(await page.locator("#sideHistoryHeading").textContent(),"All chats");
        assert.ok(await page.locator(".side-history-heading").evaluate(row=>row.scrollWidth<=row.clientWidth+1),
          "The chat heading and actions fit at "+size[0]);
      }
      const checkHeaderControl = async id => {
        const control = page.locator("#"+id);
        const hit = await control.evaluate(element => {
          const box = element.getBoundingClientRect();
          const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return {id:element.id, bounds:box.toJSON(), target:target?.id || target?.tagName,
            visible:box.width > 0 && box.height > 0 && box.x >= 0 && box.right <= innerWidth &&
              box.y >= 0 && box.bottom <= innerHeight && element.contains(target)};
        });
        assert.ok(hit.visible, "Header control unavailable at " + size.join("×") + ": " + JSON.stringify(hit));
      };
      for (const id of ["conversationTitle","conversationActionsToggle","toolsToggle"]) await checkHeaderControl(id);
      const compactHeader=await page.locator("body > header").evaluate(header=>{
        const style=getComputedStyle(header);
        return header.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)<=620;
      });
      for (const id of ["conversationActionsToggle","toolsToggle"]) {
        const button=page.locator("#"+id);
        assert.equal(await button.locator("svg").isVisible(),compactHeader);
        assert.ok(await button.getAttribute("aria-label"));
        if (compactHeader) assert.equal((await button.boundingBox()).width,32);
      }
      // Resizing can put an unread badge under the stationary pointer. Its
      // hover help consumes Escape before the keyboard-operated menu does.
      await page.mouse.move(0,0);
      await page.locator(".context-help:popover-open").waitFor({state:"hidden"});
      await actions.focus();
      await pressActionKey("Enter");
      // Wait for the native popover to enter the top layer before hit testing its items.
      await menu.locator("#copyPrompt").waitFor();
      for (const id of ["copyPrompt","renameChat","exportChat","deleteChat","troubleshoot"]) await checkHeaderControl(id);
      const labelStarts = await page.locator("#conversationActionsMenu button:visible:not(#copyConversationId)").evaluateAll(buttons=>buttons.map(button=>{
        const label=document.createRange();
        label.selectNodeContents(button.querySelector(".ui-icon").nextSibling);
        return label.getBoundingClientRect().left;
      }));
      assert.ok(Math.max(...labelStarts)-Math.min(...labelStarts)<1,"Conversation action labels must align");
      assert.match(await page.locator("#conversationRef").innerText(),/^#[0-9a-f]{8}$/);
      if (size[0]===1180) {
        const id=await page.locator("#conversationRef").getAttribute("title");
        await menu.getByRole("button",{name:"Copy full conversation ID"}).press("Enter");
        await menu.locator("#copyIdStatus").filter({hasText:/^Copied$/}).waitFor();
        assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),id);
        assert.equal(await page.locator("#conversationRef").innerText(),"#"+id.slice(0,8));
        await actions.focus();
      }
      await pressActionKey("Escape");
      // The trigger can own focus even while its popover is still open.
      await menu.waitFor({state:"hidden"});
      assert.ok(await actions.evaluate(node => node === document.activeElement));
      const toolbar = page.locator(".composer-actions");
      const skills = page.locator("#customizations");
      assert.equal(await toolbar.locator("#writingMenu > #customizations").count(),1);
      assert.ok(await skills.isHidden());
      const centers = await toolbar.locator("#attachToggle,#mode,#actPermissions:visible,#models,#improve,#writingTools,#send")
        .evaluateAll(controls=>controls.map(control=>{
          const rect=control.getBoundingClientRect();
          return rect.y+rect.height/2;
        }));
      assert.ok(Math.max(...centers)-Math.min(...centers)<1, "Primary composer row wrapped at "+size.join("×"));
      const rows=await toolbar.locator("#openInsights,#editConversationBudget").evaluateAll((buttons,compact)=>{
        const measure=()=>buttons.map(button=>({
          ...button.getBoundingClientRect().toJSON(), text:button.innerText,
          clipped:button.scrollWidth>button.clientWidth+1 || button.scrollHeight>button.clientHeight+1
        }));
        const live=measure();
        if (!compact || buttons.length!==2) return [live];
        // Exercise the long summary synchronously, without racing a new estimate.
        const budget=buttons[1], saved=budget.textContent;
        try {
          budget.textContent="Cost ~USD 0.0123 / USD 5 · EUR 0.2 · partial cost";
          return [live,measure()];
        } finally { budget.textContent=saved; }
      },size[0]===460);
      for (const usage of rows) {
        const detail=" at "+size.join("×")+" "+JSON.stringify(usage);
        assert.equal(usage.length,2,"Missing composer usage controls"+detail);
        assert.ok(Math.abs(usage[0].y-usage[1].y)<1,"Context and editable budget share one line"+detail);
        assert.ok(usage.every(button=>button.width>0 && !button.clipped) && usage[0].right<=usage[1].left &&
          usage[1].right<=size[0],"Context and budget fit beside each other"+detail);
      }
      if (size[0]===460 || size[0]===1180) {
        const options=page.locator("#writingTools");
        await options.focus();
        await options.press("Enter");
        await options.press("Tab");
        assert.ok(await skills.evaluate(node=>node===document.activeElement));
        await skills.press("Enter");
        await page.locator("#customizationsDialog[open]").waitFor();
        await page.keyboard.press("Escape");
        assert.ok(await options.evaluate(node=>node===document.activeElement));
      }
      assert.ok(await page.evaluate(()=>{
        const chat=document.getElementById("chat"), status=document.getElementById("status");
        const saved=[...status.childNodes];
        status.replaceChildren();
        const height=chat.clientHeight;
        showDesktopConfirmation(status,"Conversation selected.","resume");
        const stable=chat.clientHeight===height && status.textContent==="Conversation selected.";
        status.replaceChildren(...saved);
        return stable;
      }),"A chat selection notice must not resize the transcript");
      const clipped = await page.locator(".composer-options button:visible").evaluateAll(buttons =>
        buttons.filter(button => button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight)
          .map(button => button.textContent));
      assert.deepEqual(clipped, [], "Clipped composer labels at " + size.join("×"));
      const bounds = await page.evaluate(() => {
        const chat = document.querySelector("#chat");
        const send = document.querySelector("#send");
        chat.scrollTop = chat.scrollHeight;
        const before = send.getBoundingClientRect().bottom;
        chat.scrollTop = 0;
        const after = send.getBoundingClientRect().bottom;
        const promptTop = document.querySelector("#prompt").getBoundingClientRect().top;
        const rect = send.getBoundingClientRect();
        const clickable = send.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        return { before, after, promptTop, clickable, transcriptBottom:chat.getBoundingClientRect().bottom,
          scrollable:chat.scrollHeight > chat.clientHeight, height:innerHeight };
      });
      assert.ok(bounds.scrollable && bounds.transcriptBottom <= bounds.promptTop);
      assert.ok(bounds.clickable && bounds.before === bounds.after && bounds.after <= bounds.height, JSON.stringify(bounds));
    }
    await page.locator("#toolsToggle").focus();
    await page.keyboard.press("Enter");
    await page.locator("#compact").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#toolsMenu").waitFor({state:"hidden"});
  } finally { await resize(original); }
  console.log("The transcript scrolls independently and the header, composer and Send fit at five window sizes.");
}

async function main() {
  const executablePath = path.resolve(process.argv[2]);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codefactory-qa-"));
  const workspace = path.join(home, "workspace"),
    profile = path.join(home, "profile.json");
  const requests = [];
  let finishSecondConversation;
  const secondConversation = new Promise(resolve => { finishSecondConversation = resolve; });
  const priorityRequests = [];
  const budget = require("../../../tests/provider-budget-fixture.cjs")();
  const server = http.createServer(async (req, res) => {
    if (budget.respond(req,res)) return;
    let input = "";
    for await (const chunk of req) input += chunk;
    const message = JSON.parse(input);
    if (quality.isFollowup(message)) {
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify(quality.reply(message)));
      return;
    }
    requests.push(message);
    const rewrite = insights.reply(message);
    if (rewrite) {
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify(rewrite));
      return;
    }
    if (message.messages.at(-1)?.content === routerSettings.prompt) priorityRequests.push(message.model);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (text) =>
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n");
    if (transcript.respond(message, send, res)) return;
    if (message.messages.at(-1)?.content === "Compare the drawing specification") {
      const read = message.tools.find(item => item.function.name === "project_read");
      const repository = read?.function.parameters.properties.repository.enum[0];
      res.write("data: "+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:"drawing1",type:"function",
        function:{name:"project_read",arguments:JSON.stringify({repository,path:"spec.txt"})}}]}}]})+"\n\n");
      return res.end("data: [DONE]\n\n");
    }
    if (message.messages.at(-1)?.tool_call_id === "drawing1") {
      send(message.messages.at(-1).content);
      return res.end("data: [DONE]\n\n");
    }
    if (message.messages.at(-1).content === "wait") {
      send("pending");
      return;
    }
    if (message.messages.at(-1).content === "Run the second project conversation") {
      send("Second project request is streaming");
      return;
    }
    send("sample ");
    if (message.messages.at(-1).content === "A second workspace conversation") await secondConversation;
    send("answer");
    res.end("data: [DONE]\n\n");
  });
  let app;
  try {
    await Promise.all([fs.mkdir(workspace), fs.mkdir(path.join(home, "desktop"))]);
    await fs.writeFile(path.join(home, "desktop/settings.json"), JSON.stringify({ workspace }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await fs.writeFile(
      profile,
      JSON.stringify({
        version: 1,
        connection: { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", stream: true, budgetProvider:"pliny" },
        models: modelPicker.models.map(model=>{
          if (model.id==="unpriced") return {...model,contextWindow:8192};
          if (model.id==="quick-edit") return {...model,contextWindow:32768,maxOutputTokens:4096};
          return model;
        }),
        profiles: [{ id: "default", pool: ["sample"], rules: [] }, routerSettings.preset],
        defaultProfile: "default",
      }),
    );
    const env = { ...process.env, CODEFACTORY_HOME: home, CODEFACTORY_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchCandidate({ executablePath, env, timeout: 30000 });
    const page = await app.firstWindow();
    await page.locator("#modelList [data-model=sample]").waitFor({ state: "attached", timeout: 12000 });
    await require("./settings-model-navigation.cjs")(page);
    await page.locator("#openInsights").click();
    const usage = page.locator("#insightsDialog[open]");
    await budget.verify(usage);
    await usage.locator("#usageTokenDetails > summary").click();
    assert.ok(await usage.locator("#usageMixModel").isHidden());
    await usage.locator("#usageTokenDetails > summary").click();
    await page.locator("#closeInsights").click();
    await require("./application-menu.cjs")(app, page);
    await require("./composer-editor.cjs")(app,page,workspace,requests);
    await modelPicker.verify(page, "sample answer", {favoritesLabel:"Starred only"});
    assert.equal(requests.at(-1).model, "quick-edit");
    await insights.verify(page,async (dialog,calls) => {
      await dialog.getByLabel("Token mix model").selectOption({label:"sample"});
      assert.match(await dialog.locator("#usageMixBar").getAttribute("aria-label"),/^sample/);
      await require("./usage-export.cjs")(app,dialog,home,calls);
    });
    await actPermissions.verify(page, id => page.locator('[data-session-id="'+id+'"]').click());
    await require("./context-help.cjs")(app,page,workspace,requests);
    await page.waitForFunction(() => document.querySelector("#sessions").options.length === 2);
    await page.waitForFunction(() =>
      document.querySelector("#cost").textContent.startsWith("Conversation cost: "),
    );
    await page.getByRole("button",{name:"Conversation actions",exact:true}).click();
    await page.getByRole("button",{name:"Report a bug…",exact:true}).click();
    await page.locator("#diagnosticSummary").filter({hasText:/Latest turn completed/}).waitFor();
    assert.equal(await page.locator("#includeTranscript").isChecked(), false);
    const filing=page.locator("#reportFiling");
    assert.ok(await filing.locator("#automaticIssues").isHidden());
    await filing.locator("summary").click();
    assert.ok(await filing.locator("#automaticIssues").isVisible());
    await page.locator("#description").fill("Review the displayed answer.");
    await page.getByRole("button", { name: "Save local report" }).click();
    const form = page.locator("#reportDialog[open]");
    await form.locator("#localReportPath").waitFor();
    assert.ok(await form.locator("#reportSavedLink").isVisible());
    assert.ok(await form.locator("#openLocalReport").isHidden());
    assert.match(await form.locator("#reportNextSave").innerText(),/Next save/);
    const reportFile = await form.locator("#localReportPath").textContent();
    assert.equal(path.dirname(reportFile),path.join(home,"reports"));
    assert.equal(path.extname(reportFile),".json");
    assert.ok((await fs.stat(reportFile)).isFile());
    const report = JSON.parse(await fs.readFile(reportFile,"utf8"));
    assert.ok(report.sessionId && report.cost && !Object.hasOwn(report, "transcript"));
    assert.ok(await form.locator("#reviewReportIssue").isHidden());
    assert.equal(await page.locator("#previewIssue").count(),0);
    await app.evaluate(({shell})=>{
      globalThis.originalOpenPath = shell.openPath;
      globalThis.openedReportFile = new Promise(resolve=>{
        shell.openPath = async file => {resolve(file);return "";};
      });
    });
    try {
      await form.getByRole("button",{name:/Open saved JSON/}).click();
      assert.equal(await app.evaluate(()=>globalThis.openedReportFile),reportFile);
      await app.evaluate(({shell})=>{shell.openPath=async () => "No JSON viewer.";});
      await form.getByRole("button",{name:/Open saved JSON/}).click();
      await form.locator("#localReportStatus").filter({hasText:"No JSON viewer."}).waitFor();
      assert.equal(await form.locator("#localReportPath").textContent(),reportFile);
    } finally {
      await app.evaluate(({shell})=>{
        shell.openPath=globalThis.originalOpenPath;
        delete globalThis.originalOpenPath;
        delete globalThis.openedReportFile;
      });
    }
    await form.getByRole("button",{name:"Close troubleshooting"}).click();
    assert.ok(await form.isHidden());
    await page.locator("#prompt").fill("Keep this draft.");
    await page.locator("#conversationActionsToggle").click();
    await page.locator("#troubleshoot").click();
    await page.locator("#description").fill("The reply stopped midway.");
    await page.locator("#draftFix").click();
    assert.match(await page.locator("#prompt").inputValue(),/^Keep this draft\.\n\nInvestigate this conversation problem: The reply stopped midway\./);
    await page.locator("#prompt").fill("");
    const id = await page.locator("#sessions").inputValue();
    assert.ok(id);
    await require("./sidebar-flow.cjs")(app,page,workspace,finishSecondConversation);
    await require("./selection-flow.cjs")(app,page,workspace,requests);
    await transcript.verify({app,page,workspace,sourceSession:id});
    await checkComposerLayout(app,page);
    await page.locator("#new").click();
    await page.locator('[data-session-id="'+id+'"]').click();
    await page.waitForFunction(id => document.querySelector("#sessions").value === id &&
      !document.querySelector("#prompt").readOnly && !document.querySelector("#send").disabled, id);
    await page.locator("#prompt").fill("wait");
    await page.locator("#send").click();
    await page.locator("#chat").getByText("pending", { exact: true }).waitFor({state:"attached"});
    assert.equal(await page.locator("#prompt").inputValue(), "");
    assert.equal(await page.locator("#send").isVisible(), false);
    assert.equal(await page.locator("#cancel").isVisible(), true);
    const callsBeforeFollowup = requests.length;
    const prompt = page.locator("#prompt");
    await prompt.fill("First line");
    await prompt.press("End");
    await prompt.press("Enter");
    await page.keyboard.insertText("Second line");
    await prompt.press("Control+Enter");
    assert.equal(await prompt.inputValue(), "First line\nSecond line");
    assert.equal(requests.length, callsBeforeFollowup);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert.equal(await page.locator("#cancel").isVisible(), false);
    assert.equal(await page.locator("#send").isVisible(), true);
    assert.equal(await page.locator("#send").getAttribute("aria-keyshortcuts"), "Control+Enter");
    await prompt.press("Control+Enter");
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert.equal(await prompt.inputValue(), "");
    assert.equal(requests.length, callsBeforeFollowup + 1);
    assert.equal(requests.at(-1).messages.at(-1).content, "First line\nSecond line");
    await routerSettings.verify(page, {desktop:true,profile,observedModels:priorityRequests,reply:"sample answer"});
    await require("./transcript-flow.cjs")(app,page,workspace);
    await require("./workbench-flow.cjs")(app,page);
    await require("./projects-flow.cjs")(app,page,home);
    console.log(
      "Packaged desktop shows profile models and cost, streams, saves a local report without transcript, resumes and cancels.",
    );
    if (process.env.CODEFACTORY_QA_PRIVATE_PROFILE) {
      await app.close();
      app = await launchCandidate({ executablePath, timeout:30000,
        env: { ...env, CODEFACTORY_PROFILE:process.env.CODEFACTORY_QA_PRIVATE_PROFILE } });
      const privatePage=await app.firstWindow();
      await privatePage.locator("#modelList .model-row").first().waitFor({state:"attached"});
      console.log("The external private profile populated the packaged model selector. No live request was made.");
    }
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 4 });
  }
}
async function runDrafts() {
  await require("./conversation-filing.cjs")(path.resolve(process.argv[2]));
  await require("./first-message-draft.cjs")(path.resolve(process.argv[2]));
  await require("./retry-attachments.cjs")(path.resolve(process.argv[2]));
  await require("./recall-parked-draft.cjs")(path.resolve(process.argv[2]));
  await require("./workflow-picker.cjs")(path.resolve(process.argv[2]));
}

async function runWorkspace() {
  await require("./document-previews.cjs")(path.resolve(process.argv[2]));
  await require("./archived-work-search.cjs")(path.resolve(process.argv[2]));
  await require("./background-tabs.cjs")(path.resolve(process.argv[2]));
  await require("./open-conversations.cjs")(path.resolve(process.argv[2]));
  await require("./workspace-schedules.cjs")(path.resolve(process.argv[2]));
  await require("./memory-source.cjs")(path.resolve(process.argv[2]));
  await require("./close-during-turn.cjs")(path.resolve(process.argv[2]));
  await require("./diff-lines-and-workspace-jobs.cjs")(path.resolve(process.argv[2]));
  await require("./repository-diffs-and-attachment-recovery.cjs")(path.resolve(process.argv[2]));
  await require("./usage-edits-and-project-scope.cjs")(path.resolve(process.argv[2]));
  await require("./search-result-navigation.cjs")(path.resolve(process.argv[2]));
  await require("./reading-position.cjs")(path.resolve(process.argv[2]));
}

async function runGroups(args) {
  const group = args[1];
  const windowsGroups = ["workflows","setup","conversations","queue"];
  const groups = ["ui","workbench","navigation","drafts","workspace",...windowsGroups];
  if (args.length && (args.length !== 2 || args[0] !== "--group" || !groups.includes(group)))
    throw Error("Use --group with one of "+groups.join(", ")+".");
  if (windowsGroups.includes(group) && process.platform !== "win32") throw Error("Desktop workflows require Windows.");
  // Keep --group ui as the combined entry point for local runs.
  const allUi = !group || group === "ui";
  const workbench=allUi || group === "workbench";
  if (workbench || group === "navigation") await main();
  if (workbench || group === "drafts") await runDrafts();
  if (allUi || group === "workspace") await runWorkspace();
  if ((!group || windowsGroups.includes(group)) && process.platform === "win32") {
    if (group !== "queue") await require("./packaged-workflows.cjs")(group);
    if (!group || group === "workflows" || group === "queue")
      await require("./queued-attachments.cjs")(path.resolve(process.argv[2]));
  }
}

runGroups(process.argv.slice(3)).catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
