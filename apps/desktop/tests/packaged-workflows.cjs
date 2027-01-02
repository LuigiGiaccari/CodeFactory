const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { once } = require("node:events");
const { promisify } = require("node:util");
const {openTab,focusTab,closeTab} = require("./conversation-tab.cjs");
const launchCandidate = require("./launch-candidate.cjs");
const repair = require("../../../tests/repair-fixture.cjs");
const conversation = require("../../../tests/conversation-fixture.cjs");
const catalog = require("../../../tests/scoped-edit-fixture.cjs");
const quality = require("../../../tests/quality-fixture.cjs");
const restart = require("../../../tests/restart-fixture.cjs");
const attachments = require("../../../tests/attachment-fixture.cjs");
const parallel = require("../../editor/tests/parallel-ui.cjs");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");
const exec = promisify(execFile);

const sampleText = "Forecast < target & within tolerance.\n";
const priorText = "Report\nQuarter 1\nCurrency: EUR\nDraft\n";
const updatedText = "Report\nQuarter 2\nCurrency: EUR\nApproved\n";
const model = "example-test-model";

function provider() {
  const calls = [];
  let followupCalls=0;
  const probe = parallel.provider();
  const subagents = require("./subagent-tree.cjs")();
  let failed = false;
  const server = http.createServer(async (req, res) => {
    try {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      // Attachment tests count the requests that can carry the draft's attachments.
      if (quality.isFollowup(body)) followupCalls++;
      else calls.push(body);
      const completion = await subagents.reply(body) || require("../../editor/tests/git-review-ui.cjs").reply(body) || require("./agent-job-links.cjs").reply(body) || require("./attachment-origins.cjs").reply(body) ||
        require("./attachment-batch-and-revision.cjs").reply(body) || attachments.reply(body) || await probe.reply(body) || quality.reply(body) || restart.reply(body) ||
        catalog.reply(body) || conversation.reply(body) || repair.reply(body);
      if (completion) {
        res.writeHead(200, {"content-type": "application/json"});
        res.end(JSON.stringify(completion));
        return;
      }
      const last = body.messages.at(-1);
      const prompt = body.messages.filter(message => message.role === "user").at(-1).content;
      if (prompt === "draft recovery fixture" || (prompt === "temporary error" && !failed)) {
        failed = true;
        res.writeHead(503).end();
        return;
      }
      let message;
      if (last.role === "tool") {
        message = {role:"assistant",content:last.content};
      } else if (/^(read|send) peer fixture (?:codefactory:\/\/chat\/)?[a-f0-9-]+(?:\/\d+)?$/.test(prompt)) {
        const [action,,,conversation] = prompt.split(" ");
        const reading = action === "read";
        const name = reading ? "read_conversation" : "send_conversation_prompt";
        assert.ok(body.tools.some(tool=>tool.function.name===name));
        message = {role:"assistant",content:null,tool_calls:[{id:"peer-call",type:"function",function:{
          name,arguments:JSON.stringify({conversation,...(!reading && {prompt:"Verify the installer fixture."})})}}]};
      } else if (typeof prompt==="string" && prompt.includes("Which test command is documented for this workspace?")) {
        assert.ok(!body.tools?.length);
        assert.ok(prompt.includes("npm test") && prompt.includes("README.md"));
        message={role:"assistant",content:"Run npm test. [README.md:2](README.md#L2)"};
      } else if (prompt === "invoke fixture MCP echo") {
        message = {role:"assistant",content:null,tool_calls:[{id:"fixture-echo",type:"function",function:{
          name:"use_mcp_tool",arguments:JSON.stringify({server:"local",tool:"echo",arguments:{message:"Desktop MCP response"}})}}]};
      } else if (prompt === "list panel configured tools") {
        message = {role:"assistant",content:null,tool_calls:[{id:"panel-list",type:"function",function:{
          name:"list_mcp_tools",arguments:JSON.stringify({server:"panel-verified"})}}]};
      } else if (prompt === "request a web search") {
        message = {role:"assistant",content:null,tool_calls:[{id:"fixture-web-search",type:"function",function:{
          name:"web_search",arguments:JSON.stringify({query:"desktop fixture query"})}}]};
      } else if (prompt.startsWith("propose ")) {
        const name = prompt.slice(8);
        const arg = {path:name,content:name === "existing.txt" ? updatedText : sampleText};
        message = {role:"assistant",content:null,tool_calls:[{id:"file-1",type:"function",function:{name:"write_file",arguments:JSON.stringify(arg)}}]};
      } else {
        message = {role:"assistant",content: "Reply delivered"};
      }
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage:{prompt_tokens:4,completion_tokens:2}}));
    } catch (error) {
      res.destroy(error);
    }
  });
  return {server,calls,probe,subagents,followupCount:()=>followupCalls};
}

async function queueApproval(app, choices, {capture=false}={}) {
  const install=({dialog},{labels,capture})=>{
    const original=dialog.showMessageBox, confirmations=[];
    dialog.showMessageBox=async (_owner,options)=>{
      const expected=labels.shift();
      const index=options.buttons.indexOf(expected);
      if (index<0 || options.type!=="question" || options.defaultId!==0 || options.cancelId!==0) throw Error("Unexpected approval choices");
      if (capture) confirmations.push({at:Date.now(),message:options.message,detail:options.detail});
      if (!labels.length) dialog.showMessageBox=original;
      return {response:index,checkboxChecked:false};
    };
    return confirmations;
  };
  const args={labels:choices,capture};
  return capture ? app.evaluateHandle(install,args) : app.evaluate(install,args);
}

async function send(page,text) {
  await page.locator("#prompt").fill(text);
  await page.locator("#send").click();
}
async function waitIdle(page) {
  await page.waitForFunction(()=>!document.querySelector("#send").disabled);
}

async function openReview(app, action) {
  const [window] = await Promise.all([app.waitForEvent("window", {timeout: 30000}), action()]);
  return window;
}

async function checkCommandReview(review, root) {
  await review.getByRole("button", {name: "Run once"}).waitFor();
  assert.equal(await review.locator("#directory").textContent(), await fs.realpath(root));
  assert.equal(JSON.parse(await review.locator("#executable").textContent()), repair.testCommand.command);
  assert.deepEqual(JSON.parse(await review.locator("#arguments").textContent()), repair.testCommand.args);
  assert.equal(await review.evaluate(() => document.activeElement.id), "decline");
}

// The OS dialogs receive explicit fixture choices. Rendering the actual review
// window, executing tools and reading/writing the workspace still run end to end.
async function selectPath(app,page,button,candidate) {
  if (button === "#setup") await page.locator("#settingsToggle").click();
  if (button === "#chooseWorkspace") await page.locator("#workspaceMenuToggle").click();
  if (["#attach", "#attachSelection", "#attachImage"].includes(button))
    await page.locator("#attachToggle").click();
  await app.evaluate(({dialog},value)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{
      dialog.showOpenDialog=original;
      return {canceled:!value,filePaths:value?[value]:[]};
    };
  },candidate);
  await page.locator(button).click();
}
async function selectSetting(page,selector,value) {
  await page.locator("#settingsToggle").click();
  if (selector === "#theme") {
    await page.locator('#settingsCategories [value="settingsAppearance"]').click();
    const option = page.locator('#theme input[value="'+value+'"]');
    await option.focus();
    await option.press("Space");
    await page.waitForFunction(theme=>document.documentElement.dataset.theme === theme,value);
  } else await page.locator(selector).selectOption(value);
  await page.locator("#closeSettings").click();
}
async function main(group="workflows") {
  const exe=path.resolve(process.argv[2]);
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-ui-"));
  const one=path.join(home,"alpha"), two=path.join(home,"beta");
  const {server,calls,probe,subagents,followupCount}=provider();
  const settings=path.join(home,"desktop","settings.json");
  const profile=path.join(home,"profile.json");
  const mcpLog=path.join(home,"mcp-events");
  const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:path.join(home,"missing.json")};
  delete env.ELECTRON_RUN_AS_NODE;
  let app,page;
  const passed=[];
  const pass=name=>{passed.push(name);console.log("PASS "+name);};
  try {
    await Promise.all([one,two,path.join(home,"desktop")].map(dir=>fs.mkdir(dir)));
    // The conversation fixtures select their own workspace and model. Start
    // past onboarding when running them independently of setup and repair.
    await fs.writeFile(settings,JSON.stringify(group==="conversations" ? {workspace:one,profile} : {}));
    server.listen(0,"127.0.0.1"); await once(server,"listening");
    const mcpServers={local:{command:process.execPath,args:[require.resolve("../../../tests/mcp-fixture.cjs")],env:{MCP_FIXTURE_LOG:mcpLog}}};
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},models:[{id:model}],profiles:[{id:"default",pool:[model],rules:[]}],defaultProfile:"default",mcpServers}));
    app=await launchCandidate({executablePath:exe,env,timeout:30000});
    page=await app.firstWindow();
    page.on("pageerror",error=>console.error("Renderer failure:",error.message));
    if (group==="conversations") {
      await page.locator("#modelList [data-model="+model+"]").waitFor({state:"attached"});
      for (const id of ["filesPlacement","browserPlacement"])
        await page.locator("#"+id+' input[value="both"]').evaluate(radio=>radio.click());
    } else await setupAndRepair();
    if (group!=="setup") await conversations();
    if(process.env.CODEFACTORY_QA_RECEIPT) await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT,JSON.stringify({passed},null,2));
  } finally {
    if(app) await app.close();
    server.closeAllConnections();server.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }

  async function setupAndRepair() {
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Choose a provider profile"));
    await page.locator("#theme").waitFor({state:"attached"});
    assert.equal(await page.locator("#theme input:checked").inputValue(),"dark");
    assert.equal(await app.evaluate(({nativeTheme})=>nativeTheme.themeSource),"dark");
    assert.equal(await page.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(24, 29, 33)");
    assert.equal(await page.locator("#prompt").evaluate(node=>getComputedStyle(node).color),"rgb(223, 231, 234)");
    await require("./setup-recents.cjs")({app,page,home,one,profile,settings,selectPath,model,pass});
    if(process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"desktop-dark-preview.png")});
    }
    await require("./theme-windows.cjs")(app,page,selectSetting);
    await page.waitForFunction(()=>document.documentElement.dataset.theme==="light");
    assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).theme,"light");
    await page.locator("#sideConversations").click();
    const conversationDivider=page.getByRole("separator",{name:"Workspace pane width"});
    await conversationDivider.press("Home");
    await conversationDivider.press("ArrowRight");
    const conversationWidth=Number(await conversationDivider.getAttribute("aria-valuenow"));
    await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
    await page.getByRole("separator",{name:"Files pane width"}).press("Home");
    await page.locator('#browserPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideBrowser").click();
    await page.getByRole("separator",{name:"Browser pane width"}).press("Home");
    await page.getByRole("separator",{name:"Browser pane width"}).press("ArrowRight");
    await require("./draft-attachments.cjs").prepare({app,page,home,model,selectPath});
    await app.close();
    app=await launchCandidate({executablePath:exe,env,timeout:30000});
    page=await app.firstWindow();
    await page.waitForFunction(()=>document.querySelector("#theme input:checked")?.value==="light");
    await page.locator("#modelList [data-model="+model+"]").waitFor({state:"attached"});
    assert.equal(await page.locator("#activeProfile").textContent(),path.basename(profile));
    assert.equal(await page.locator("#recentWorkspaces button").count(),3);
    assert.equal(await app.evaluate(({nativeTheme})=>nativeTheme.themeSource),"light");
    assert.equal(await page.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(251, 252, 252)");
    for (const [tab,width] of [["#sideFiles",240],["#sideBrowser",296],["#sideConversations",conversationWidth]]) {
      await page.locator(tab).click();
      assert.equal(await page.locator("#workspaceSidebar").evaluate(node=>node.getBoundingClientRect().width),width);
    }
    pass("Conversation, Files and Browser widths survive a desktop restart independently");
    if(process.env.CODEFACTORY_QA_SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"desktop-light.png")});
    await selectSetting(page,"#theme","dark");
    await page.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
    assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).theme,"dark");
    pass("Fresh native and rendered windows are dark, light choice survives restart, and dark can be restored");
    await require("./draft-attachments.cjs").verify({app,page,home,model,selectPath,pass});

    const attached=path.join(one,"input.txt");
    await fs.writeFile(attached,"Attachment sample");
    await selectPath(app,page,"#attach",attached);
    await page.getByText("input.txt",{exact:true}).waitFor();
    assert.equal(await page.locator("#swapTarget option").count(),0);
    await send(page,"Review the attachment");
    await page.getByText("Reply delivered",{exact:true}).waitFor();
    await waitIdle(page);
    assert.ok(calls.at(-1).messages.at(-1).content.includes("Attachment sample"));
    assert.equal(await page.locator("#attachment").textContent(),"");
    const long=path.join(one,"long.txt"); await fs.writeFile(long,"x".repeat(64001));
    await selectPath(app,page,"#attach",long);
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("64 KB"));
    assert.equal(await page.locator("#attachment").textContent(),"");
    pass("Text attachment delivery, cleanup and size limit");
    await require("./attachment-batch-and-revision.cjs").verify({app,page,root:one,calls,openReview,send,waitIdle,pass});
    await require("./scheduled-draft.cjs")(page,()=>selectPath(app,page,"#attach",attached));
    pass("Scheduling keeps the folded draft, checks its length and shows which attachments stay in the composer");
    await require("./customization-rescan.cjs")(app,page,one);
    pass("Rescanning preserves pending skills and agent, identifies removed files and keeps cancelled choices private");

    const denied=path.join(one,"existing.txt"); await fs.writeFile(denied,priorText);
    for (const dismiss of ["Decline", "Escape", "Close", "Stop"]) {
      const review = await openReview(app, () => send(page, "propose existing.txt"));
      await review.getByText("Replace entire file", {exact:true}).waitFor();
      assert.equal(await review.locator("#filename").textContent(), "existing.txt");
      assert.equal(await review.evaluate(() => document.activeElement.id), "decline");
      if (dismiss === "Decline") await review.getByRole("button", {name:"Decline"}).click();
      if (dismiss === "Escape") await review.keyboard.down("Escape");
      if (dismiss === "Close") await review.close();
      if (dismiss === "Stop") {
        await Promise.all([
          review.waitForEvent("close"),
          page.evaluate(() => window.codefactory.postMessage({type:"cancel"})),
        ]);
      }
      await waitIdle(page);
      assert.equal(await fs.readFile(denied,"utf8"),priorText, dismiss);
    }
    pass("Decline, Escape, closing the review, and cancellation preserve the existing file");

    const preview = await openReview(app, () => send(page,"propose new.txt"));
    await preview.getByText("Create file", {exact:true}).waitFor();
    await preview.waitForFunction(expected=>document.querySelector("pre")?.textContent===expected,sampleText);
    assert.equal(await preview.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(24, 29, 33)");
    assert.equal(await fs.access(path.join(one,"new.txt")).then(()=>true,()=>false),false);
    await preview.getByRole("button", {name:"Apply change"}).click();
    await waitIdle(page);
    assert.equal(await fs.readFile(path.join(one,"new.txt"),"utf8"),sampleText);
    pass("Preview preserves proposed contents and writes only after Apply");

    const replace = await openReview(app, () => send(page,"propose existing.txt"));
    await replace.locator("#change-position").filter({hasText:"Change 1 of 2"}).waitFor();
    assert.equal(await replace.locator(".diff-line.removed code").textContent(),"Quarter 1");
    assert.equal(await replace.locator(".diff-line.added .lineno").last().textContent(),"2");
    await replace.getByRole("button",{name:"Next change"}).click();
    assert.equal(await replace.locator(".diff-line.removed code").textContent(),"Draft");
    assert.equal(await replace.locator(".diff-line.added code").textContent(),"Approved");
    await replace.getByRole("button",{name:"Previous change"}).click();
    await replace.getByRole("button",{name:"Full proposed file"}).click();
    await replace.locator("#complete-proposal").waitFor();
    assert.equal(await replace.locator("#complete-proposal").textContent(),updatedText);
    await replace.getByRole("button",{name:"Full proposed file"}).click();
    await replace.locator("#replacement-diff").waitFor();
    await fs.writeFile(denied,"Changed while reviewing");
    await replace.getByRole("button", {name:"Apply change"}).click(); await waitIdle(page);
    assert.equal(await fs.readFile(denied,"utf8"),"Changed while reviewing");
    assert.ok(calls.at(-1).messages.at(-1).content.includes("changed during approval"));
    pass("A concurrent workspace edit survives confirmation of a stale preview");

    await send(page,"temporary error");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("503"));
    await waitIdle(page);
    const failedId=await page.locator("#sessions").inputValue();
    assert.ok(failedId);
    assert.equal(await page.locator("#prompt").inputValue(),"");
    await page.getByRole("button",{name:"Edit and retry",exact:true}).click();
    assert.equal(await page.locator("#retryText").inputValue(),"temporary error");
    await page.locator("#retryText").fill("continue after error");
    await page.getByRole("button",{name:"Send edited message",exact:true}).click();
    await waitIdle(page);
    assert.equal(await page.locator("#sessions").inputValue(),failedId);
    assert.equal(calls.at(-1).messages.at(-1).content,"continue after error");
    pass("Provider failure preserves the session for retry");
    await page.locator("#openInsights").click();
    const inferenceSection=page.locator("#usageInferenceDetails");
    if (await inferenceSection.getAttribute("open")===null) await inferenceSection.locator(":scope > summary").click();
    const failureFilter=inferenceSection.getByRole("combobox",{name:"Call status"});
    await failureFilter.selectOption("failed");
    const debug=page.locator("#inferenceDebug[open] #inferenceJson");
    await debug.filter({hasText:/"status": "failed"/}).waitFor();
    const failedBars=inferenceSection.locator("#inferenceChart button");
    assert.ok((await failedBars.allTextContents()).length>0);
    for (const bar of await failedBars.all()) assert.match(await bar.getAttribute("aria-label"),/ · failed · /);
    await failureFilter.selectOption("all");
    await inferenceSection.locator('#inferenceChart button[aria-label*=" · success · "]').first().waitFor();
    await page.locator("#closeInsights").click();
    pass("Failed calls filters real history, selects a failure for debugging, and restores successful calls");

    await page.locator("#prompt").fill("Draft from first workspace");
    await selectPath(app,page,"#chooseWorkspace",two);
    await page.waitForFunction(()=>document.querySelector("#location").textContent==="beta");
    await page.waitForFunction(()=>document.querySelector("#sessions").options.length===1);
    assert.equal(await page.locator("#prompt").inputValue(),"");
    await page.locator("#prompt").fill("Second workspace draft");
    await selectPath(app,page,"#chooseWorkspace",one);
    await page.waitForFunction(()=>document.querySelector("#location").textContent==="alpha");
    await page.waitForFunction(()=>document.querySelector("#sessions").options.length===2);
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="Draft from first workspace");
    assert.equal(await page.locator("#sessions").inputValue(),failedId);
    await page.locator("#new").click();
    await page.waitForFunction(()=>!document.querySelector("#sessions").value);
    await page.locator("#prompt").fill("A separate new chat");
    await selectPath(app,page,"#chooseWorkspace",two);
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="Second workspace draft");
    await selectPath(app,page,"#chooseWorkspace",one);
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="A separate new chat");
    assert.equal(await page.locator("#sessions").inputValue(),"");
    await page.locator('[data-session-id="'+failedId+'"]').click();
    await page.waitForFunction(()=>document.querySelector("#prompt").value==="Draft from first workspace");
    pass("Returning to each workspace restores its selected chat or explicit New conversation and the matching draft");

    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].minimize());
    await exec(exe,[],{env,timeout:20000,windowsHide:true});
    const deadline=Date.now()+5000;
    while(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,80));
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()),false);
    assert.equal(await page.locator("#prompt").inputValue(),"Draft from first workspace");
    pass("Launching a second instance restores the minimized chat with its draft intact");
    await require("./draft-usability.cjs")({app,page,home,calls,model,selectPath,waitIdle,pass});
    await require("./paste-and-export.cjs")({app,page,home,calls,waitIdle,pass,queueApproval});
    await require("./save-and-close.cjs")({app,page,home,selectPath,pass});

    const root = path.join(home, "repair");
    await fs.mkdir(root);
    await repair.seed(root);
    await fs.appendFile(path.join(root,"total.test.cjs"),'if (total(5,2) !== 7) console.error("src/total.cjs:1:9: unexpected total");\n');
    await selectPath(app, page, "#chooseWorkspace", root);
    await page.waitForFunction(()=>document.querySelector("#location").textContent==="repair");
    if (await page.locator("#sideToggle").getAttribute("aria-expanded") === "false") await page.locator("#sideToggle").click();
    await page.locator("#sideConversations").click();
    const refused = await openReview(app, () => send(page, repair.prompt));
    await checkCommandReview(refused, root);
    const waiting = page.locator('#sideHierarchy [aria-current="true"] [data-status="waiting"]');
    await waiting.waitFor({state:"attached"});
    const nativeReview = await app.browserWindow(refused);
    await refused.getByRole("button",{name:"Review later"}).click();
    const peer = await openTab(app,() => page.locator("#newConversationTab").click());
    await peer.getByRole("tab",{name:/Approval needed/}).waitFor();
    if (await peer.locator("#sideToggle").getAttribute("aria-expanded")==="false") await peer.locator("#sideToggle").click();
    await peer.locator("#sideConversations").click();
    const attention = peer.locator("#sideAttentionReview");
    const library=peer.locator("#sideLibrary");
    if (!await library.evaluate(node=>node.open)) await library.locator(":scope > summary").click();
    const savedFilters = peer.locator("#workspaceFilters");
    if (!await savedFilters.evaluate(node=>node.open)) await savedFilters.locator("summary").click();
    await savedFilters.getByRole("button",{name:"Waiting for my approval",exact:true}).click();
    await peer.locator("#workspaceFilterChats li").waitFor();
    assert.equal(await peer.locator("#workspaceFilterChats li").count(),1);
    await peer.locator("#workspaceFilterBack").click();
    await peer.locator("#workspaceJump").click();
    const waitingOption=peer.locator('#workspaceJumpList [role=option]:has([data-status="waiting"])');
    const approvalBadge=waitingOption.locator(".jump-open");
    await approvalBadge.waitFor();
    assert.match(await approvalBadge.innerText(),/^(?:Current|Tab \d+) · Approval needed$/);
    assert.equal(await waitingOption.count(),1);
    await peer.locator("#workspaceJumpInput").press("Escape");
    await clickTool(peer,"#reviewActivity");
    await attention.locator("#sideAttentionLabel").getByText("Waiting for you",{exact:true}).waitFor();
    assert.equal(await attention.locator("#sideAttentionCount").textContent(),"1");
    await attention.locator("select").selectOption("approval");
    const approvalIcon = attention.locator('.attention-title > .side-title + [data-status="waiting"]');
    await approvalIcon.waitFor();
    assert.ok(await approvalIcon.evaluate(icon =>
      icon.previousElementSibling.getBoundingClientRect().right <= icon.getBoundingClientRect().left),
    "The approval indicator appears to the right of the conversation title");
    await attention.getByText("Approval needed",{exact:false}).first().waitFor();
    assert.equal(await attention.locator("li[data-key]").count(),1);
    await attention.locator("select").selectOption("running");
    assert.equal(await attention.locator("li[data-key]").count(),0);
    await attention.locator("#sideNextDecision").click();
    await refused.getByRole("button",{name:"Run once"}).waitFor();
    assert.ok(await nativeReview.evaluate(win => win.isVisible()));
    await refused.getByRole("button",{name:"Review later"}).click();
    await page.locator("#openConversationTabs [role=tab]:not([aria-selected=true])").click();
    await peer.locator("#sideAllChatsFilter").click();
    assert.equal(await nativeReview.evaluate(win => win.isVisible()),false);
    const peerReview = await openReview(app,() => send(peer,"propose concurrent-review.txt"));
    await peerReview.getByText("Create file",{exact:true}).waitFor();
    await peerReview.getByRole("button",{name:"Apply change"}).click();
    await waitIdle(peer);
    assert.equal(await fs.readFile(path.join(root,"concurrent-review.txt"),"utf8"),sampleText);
    await assert.rejects(fs.stat(path.join(root,".test-runs")),{code:"ENOENT"});
    assert.equal(await nativeReview.evaluate(win => win.isVisible()),false);
    await closeTab(peer);
    await refused.getByRole("button",{name:"Run once"}).waitFor();
    assert.ok(await nativeReview.evaluate(win => win.isVisible()));
    await nativeReview.dispose();
    await refused.getByRole("button", {name: "Decline"}).click();
    await waiting.waitFor({state:"detached"});
    await page.getByText(repair.denied, {exact: true}).waitFor();
    await waitIdle(page);
    await assert.rejects(fs.stat(path.join(root, ".test-runs")), {code: "ENOENT"});
    pass("A parked command review stayed pending while a second tab approved its own edit, then returned to the original tab for a refusal");

    await page.locator("#new").click();
    // Keep repair accounting deterministic across a restart and exercise the per-chat opt-out.
    await page.waitForFunction(()=>document.querySelector("#sessions").value==="" && !!document.querySelector("#suggestionText").textContent);
    await page.getByText("Suggested first message",{exact:true}).waitFor();
    assert.ok(await page.getByRole("button",{name:"Use suggested first message in draft"}).isVisible());
    assert.ok(await page.locator("#suggestionRow .suggestion-symbol").isVisible());
    assert.ok(await page.locator("main").evaluate(main=>{
      const previous=main.style.width;
      try {
        main.style.width="450px";
        const bounds=selector=>main.querySelector(selector).getBoundingClientRect();
        const title=bounds("#suggestionCaption"),key=bounds(".suggestion-key"),text=bounds("#suggestionText");
        return key.top<title.bottom && key.bottom>title.top && text.top>=key.bottom && text.right>=key.right;
      } finally { main.style.width=previous; }
    }),"The compact suggestion keeps the Tab hint in the heading and gives the text the entire row");
    const emptyGaps=await page.locator(".composer-dock").evaluate(dock=>{
      const bounds=dock.getBoundingClientRect(), main=dock.closest("main").getBoundingClientRect();
      return [bounds.top-main.top,main.bottom-bounds.bottom];
    });
    assert.ok(emptyGaps[0]>0 && Math.abs(emptyGaps[0]-emptyGaps[1])<2,"Empty composer is centered");
    await clickTool(page,"#toggleSuggestions");
    await page.waitForFunction(()=>document.querySelector("#toggleSuggestions").getAttribute("aria-pressed")==="false");
    const before = await openReview(app, () => send(page, repair.prompt));
    assert.ok(await page.locator("#chat").isVisible());
    assert.ok(await page.locator(".composer-dock").evaluate(dock=>
      Math.abs(dock.getBoundingClientRect().bottom-dock.closest("main").getBoundingClientRect().bottom)<2),"First send docks the composer");
    await checkCommandReview(before, root);
    const edit = await openReview(app, () => before.getByRole("button", {name: "Run once"}).click());
    await edit.locator("#replacement-diff").waitFor();
    const after = await openReview(app, () => edit.getByRole("button", {name:"Apply change"}).click());
    await checkCommandReview(after, root);
    await after.getByRole("button", {name: "Run once"}).click();
    await page.getByText(repair.success, {exact: true}).waitFor();
    await waitIdle(page);
    await repair.verify(root);
    const repairId = await page.locator("#sessions").inputValue();
    const repairCost = await page.locator("#cost").textContent();
    assert.ok(repairId && repairCost.startsWith("Conversation cost: "));
    await page.locator('[data-session-id="'+repairId+'"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Pin",exact:true}).click();
    await page.locator('#sidePinnedList [data-session-id="'+repairId+'"]').waitFor();

    const jobs=require("./job-reuse.cjs");
    const job=await jobs.start(page,action=>openReview(app,action),root,cwd=>selectPath(app,page,"#jobBrowseFolder",cwd));
    await app.close();
    app = await launchCandidate({executablePath: exe, env, timeout: 30000});
    page = await app.firstWindow();
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,repairId);
    await page.getByText(repair.success, {exact: true}).waitFor();
    await jobs.restore(page,action=>openReview(app,action),root,job);
    pass("The job ran in its selected working folder and restored that folder, spaced and empty arguments, and fresh review after restart");
    const {readSession} = await import("../../../packages/engine/sessions.js");
    const work=page.locator("#chat article").last().locator(".turn-work");
    await page.locator("#chat article").last().locator(".activity-timeline > summary").click();
    const timeline = page.locator("#chat article").last().locator(".activity-timeline");
    const failed = timeline.locator(".activity-command").first();
    assert.match(await failed.locator(".activity-error").innerText(),/Command failed/);
    assert.ok((await failed.locator(".activity-diagnostic").innerText()).trim());
    await failed.locator("summary").click();
    await failed.getByText("node --test total.test.cjs",{exact:true}).waitFor();
    assert.equal(await timeline.locator(".activity-command .activity-error").count(),1);
    await work.locator("summary").getByText("1 file changed · 2 commands",{exact:true}).waitFor();
    const jumpFailure=work.getByRole("button",{name:"1 failed command",exact:true});
    await work.evaluate(node=>node.style.width="min(100%, 400px)");
    assert.ok(await work.locator(".work-heading").evaluate(row=>{
      const children=Array.from(row.children,node=>node.getBoundingClientRect());
      return row.scrollWidth<=row.clientWidth+1 &&
        Math.max(...children.map(box=>box.top)) < Math.min(...children.map(box=>box.bottom));
    }),"Work counts and failure jump share a row in compact panes");
    await jumpFailure.press("Enter");
    await work.evaluate(node=>node.style.removeProperty("width"));
    assert.equal(await work.evaluate(details=>details.open),true);
    assert.equal(await work.locator(".work-command[data-failed]:focus .work-exit").textContent(),"Exit 1");
    assert.equal(await work.locator(".work-command[data-failed]").count(),1);
    await work.getByText(repair.source,{exact:true}).waitFor();
    assert.deepEqual(await work.locator(".work-command code").allTextContents(),["node --test total.test.cjs","node --test total.test.cjs"]);
    assert.equal(await work.locator(".delivery-tests").textContent(),"Test command results in order: exit 1, exit 0");
    assert.ok(await work.locator(".work-checks .ui-icon").isVisible());
    assert.ok(await work.locator(".work-file [data-file-icon]").first().isVisible());
    assert.ok(await work.evaluate(panel=>{
      // Recorded commands put the summary inside the padded activity timeline.
      const parent=panel.parentElement, style=getComputedStyle(parent);
      const available=parent.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      return Math.abs(panel.getBoundingClientRect().width-available)<=1;
    }),"The summary fills the timeline's content width");
    assert.ok(await work.evaluate(panel=>{
      const file=panel.querySelector(".work-links .work-file").getBoundingClientRect();
      const status=panel.querySelector(".work-repository .work-checks").getBoundingClientRect();
      return file.right<=status.left && file.top<status.bottom && file.bottom>status.top &&
        status.right<=panel.getBoundingClientRect().right;
    }),"The secondary PR action sits beside the changed file when both fit");
    await work.getByRole("button",{name:"Check PR status"}).click();
    await work.getByRole("button",{name:"Refresh PR status"}).waitFor();
    assert.match(await work.locator(".delivery-remote").textContent(),/checkout unavailable|no GitHub HTTPS origin|Select a branch/);
    await page.locator("#conversationActionsToggle").click();
    await page.locator("#checkBranchPR").press("Enter");
    const branchChecks = page.getByRole("dialog",{name:"Branch PR and checks"});
    await branchChecks.getByRole("status").filter({hasText:/checkout unavailable|no GitHub HTTPS origin|Select a branch/}).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#conversationActionsToggle").evaluate(button=>document.activeElement===button));
    assert.match((await work.locator(".work-exit").allTextContents()).join(", "),/^Exit [1-9]\d*, Exit 0$/);
    assert.match(await work.innerText(),/adds the two totals/);
    const sourceLocation = work.getByRole("button",{name:"src/total.cjs:1:9",exact:true});
    await sourceLocation.click();
    await page.waitForFunction(() => {
      const preview = document.getElementById("sideFilePreview");
      return document.activeElement === preview && preview.selectionStart === 8;
    });
    const changedFile = work.getByRole("button",{name:repair.source,exact:true});
    const currentSource = await fs.readFile(path.join(root,repair.source),"utf8");
    await page.locator("#backToChat").click();
    await changedFile.click();
    const recorded = page.locator("#sideTurnReview");
    await recorded.getByText("At this turn",{exact:true}).waitFor();
    const turnText = await recorded.locator(".work-diff").textContent();
    assert.ok(turnText.includes("+"+currentSource.trimEnd()));
    await recorded.getByRole("button",{name:"Open current file"}).click();
    const currentFile = page.locator("#sideFilePreview");
    await page.waitForFunction(()=>!document.querySelector("#sideAskSelection").disabled);
    assert.equal(await currentFile.evaluate(file=>file.value.slice(file.selectionStart,file.selectionEnd)),currentSource.trimEnd());
    await fs.writeFile(path.join(root,repair.source),"// changed after this turn\n");
    try {
      await page.locator("#backToChat").click();
      await changedFile.click();
      assert.equal(await recorded.locator(".work-diff").textContent(),turnText);
      await recorded.getByRole("button",{name:"Open current file"}).click();
      await page.locator("#sidePreviewStatus").filter({hasText:"could not be located"}).waitFor();
      assert.equal(await currentFile.inputValue(),"// changed after this turn\n");
      assert.equal(await page.locator("#sideAskSelection").isDisabled(),true);
    } finally { await fs.writeFile(path.join(root,repair.source),currentSource); }
    await page.locator("#sideChangedFilter").click();
    const changeTurn = page.locator("#sideChangedList").getByRole("button",{name:"Turn 1 · "+repair.source,exact:true});
    await changeTurn.click();
    await recorded.getByText("At turn 1",{exact:true}).waitFor();
    assert.equal(await recorded.locator(".work-diff").textContent(),turnText);
    await fs.unlink(path.join(root,repair.source));
    try {
      await page.locator("#sideOpenCurrent").click();
      await recorded.getByRole("button",{name:"Retry original path"}).waitFor();
      assert.equal(await recorded.locator(".work-diff").textContent(),turnText);
      assert.ok(await recorded.getByRole("button",{name:"Find by filename"}).isVisible());
      assert.ok(await recorded.getByRole("button",{name:"Copy patch"}).isVisible());
    } finally { await fs.writeFile(path.join(root,repair.source),currentSource); }
    await page.locator("#sideOpenCurrent").click();
    await page.waitForFunction(()=>!document.querySelector("#sideAskSelection").disabled);
    assert.equal(await currentFile.inputValue(),currentSource);
    await page.locator("#sideFileBack").click();
    await recorded.getByText("At turn 1",{exact:true}).waitFor();
    assert.equal(await recorded.locator(".work-diff").textContent(),turnText);
    assert.equal(await changeTurn.getAttribute("aria-current"),"true");
    await page.locator("#sideFileForward").click();
    await page.waitForFunction(()=>!document.querySelector("#sideAskSelection").disabled);
    assert.equal(await currentFile.inputValue(),currentSource);
    await page.locator("#sideConversations").click();
    await work.locator("summary").click();
    await page.locator("#new").click();
    await page.locator("#sideFiles").click();
    await page.locator("#sideChangedStatus").filter({hasText:"No recorded file changes in this chat."}).waitFor();
    assert.equal(await page.locator("#sideChangedList li").count(),0);
    assert.equal(await currentFile.isVisible(),false);
    await page.locator("#sideAllFilter").click();
    await page.locator("#sideConversations").click();
    await page.locator('#sidePinnedList [data-session-id="'+repairId+'"]').click();
    await page.getByText(repair.success,{exact:true}).waitFor();
    const saved = await readSession(home, root, repairId);
    repair.assertHistory(saved.messages);
    assert.equal(saved.ledger.length, 6);
    await page.waitForFunction(expected => document.querySelector("#cost").textContent === expected, repairCost);
    await page.locator("#conversationActionsToggle").click();
    await page.locator("#troubleshoot").click();
    await page.locator("#description").fill("Review the test repair.");
    await page.getByRole("button", {name: "Save local report"}).click();
    const reportPath = page.locator("#reportDialog[open] #localReportPath");
    await reportPath.waitFor();
    const report = JSON.parse(await fs.readFile(await reportPath.textContent(),"utf8"));
    await page.locator("#dismissReport").click();
    assert.equal(report.sessionId, repairId);
    assert.equal(report.cost.calls, 6);
    assert.equal(report.lastOutcome, "complete");
    assert.equal(Object.hasOwn(report, "transcript"), false);
    pass("Repair search, failed command, approved edit and passing command; history, costs and private report survive restart");
  }

  async function conversations() {
    await require("./conversation-workflows.cjs")({app,page,home,port:server.address().port,calls,probe,
      queueApproval,openReview,selectPath,selectSetting,send,waitIdle,pass,followupCount,
      restartDesktop:async()=>{
        await app.close();
        app=await launchCandidate({executablePath:exe,env,timeout:30000});
        page=await app.firstWindow();
        return page;
      }});
    await require("./mention-attachments.cjs")({app,page,home,calls,selectPath,waitIdle,pass});
    await require("./attachments.cjs")({app,page,home,port:server.address().port,calls,selectPath,send,waitIdle});
    pass("Vision routing retained incompatible drafts and delivered captioned and image-only turns by explicit Send");
    await selectPath(app,page,"#setup",profile);
    await page.locator("#modelList [data-model="+model+"]").waitFor({state:"attached"});
    await page.locator("#new").click();
    const requestMcp = () => send(page,"invoke fixture MCP echo");
    const launch = await openReview(app,requestMcp);
    const accept = window => window.getByRole("button",{name:"Allow once"});
    await accept(launch).waitFor();
    const proposed = JSON.parse(await launch.locator("#tool-details").textContent());
    assert.equal(proposed.kind,"connect");
    assert.equal(proposed.server,"local");
    assert.equal(await launch.evaluate(()=>document.activeElement.id),"decline");
    const invoke = await openReview(app,()=>accept(launch).click());
    await accept(invoke).waitFor();
    assert.deepEqual(JSON.parse(await invoke.locator("#tool-details").textContent()).arguments,{message:"Desktop MCP response"});
    await invoke.getByRole("button",{name:"Decline"}).click();
    await waitIdle(page);
    assert.doesNotMatch(await fs.readFile(mcpLog,"utf8"),/tools\/call/);
    await page.locator("#actPermissions").click();
    await page.locator("#permissionScope:enabled").waitFor();
    assert.ok(await page.locator("#permissionSummary").evaluate(summary =>
      summary.getBoundingClientRect().bottom <= document.querySelector("#permissionScope").getBoundingClientRect().top));
    const comparison=page.locator("#actPermissionsDialog .decision-body #permissionCompare");
    await comparison.locator("summary").click();
    assert.ok(await comparison.evaluate(node=>node.clientHeight===node.scrollHeight && node.open));
    assert.ok(await page.locator("#permissionFields").isHidden());
    assert.ok(await comparison.evaluate(node=>{
      const changes=node.querySelectorAll("tr[data-difference]").length;
      const caption=node.querySelector("caption").textContent;
      return changes ? caption.startsWith(changes+" action") : caption==="All 6 actions match defaults";
    }));
    await comparison.locator("summary").click();
    assert.ok(await page.locator("#permissionFields").isVisible());
    assert.match(await page.locator("#permissionBulkScope").textContent(),/All 6 actions · This chat/);
    const presetCheck=async expected=>{
      const selected=await page.locator("#permissionReset, #permissionCount, .permission-master").evaluateAll(nodes=>
        nodes.filter(el=>getComputedStyle(el,"::before").borderRightWidth==="2px").map(el=>el.id || el.className));
      assert.deepEqual(selected,expected ? [expected] : []);
    };
    await page.locator("#permissionFull").check();
    await presetCheck("permission-master");
    await page.locator("#permissionReset").click();
    await presetCheck("permissionReset");
    const autos=page.locator("#permissionFields .permission-row").getByRole("radio",{name:"Auto"});
    for (let i=0;i<4;i++) {
      await autos.nth(i).check();
      await presetCheck(null);
      assert.match(await page.locator("#permissionCount").innerText(),new RegExp((i+1)+" automatic"));
      assert.equal(await page.locator("#permissionFields .permission-row").evaluateAll(rows=>
        rows.filter(row=>getComputedStyle(row).boxShadow!=="none").length),i+1);
    }
    await page.locator("#dismissPermissions").click();
    if (await page.locator("#discardPermissions").isVisible()) await page.locator("#discardPermissions").click();
    await page.locator("#actPermissionsDialog").waitFor({state:"hidden"});
    await page.locator("#actPermissions").click();
    await page.locator("#permissionScope:enabled").waitFor();
    await page.getByRole("radiogroup",{name:"Use MCP tools"}).getByRole("radio",{name:"Auto"}).check();
    await require("./compact-decision-dialog.cjs")(page,"#actPermissionsDialog");
    await page.locator("#savePermissions").click();
    await page.locator("#actPermissionsDialog").waitFor({state:"hidden"});
    await requestMcp();
    await waitIdle(page);
    assert.match(await fs.readFile(mcpLog,"utf8"),/tools\/call/);
    assert.equal(JSON.parse(calls.at(-1).messages.at(-1).content).text,"Desktop MCP response");
    pass("MCP launch and tool reviews show the proposal; enabling MCP sends the real tool result to the model");
    const searchReview = await openReview(app,()=>send(page,"request a web search"));
    await accept(searchReview).waitFor();
    const search = JSON.parse(await searchReview.locator("#tool-details").textContent());
    assert.equal(search.query,"desktop fixture query");
    assert.ok(search.provider);
    assert.ok((await searchReview.title()).includes(search.provider));
    await searchReview.getByRole("button",{name:"Decline"}).click();
    await waitIdle(page);
    assert.match(calls.at(-1).messages.at(-1).content,/did not approve.*web search/i);
    pass("The web search review shows the outgoing query and provider and honors Decline with automatic MCP enabled");
    await require("../../../tests/mcp-settings-fixture.cjs").verify(page, profile, {desktop:true, async checkCatalog(name, enabled) {
      const start = calls.length;
      await send(page, enabled ? "list panel configured tools" : "inspect catalog after disabling panel server");
      await waitIdle(page);
      const list = calls[start].tools.find(tool => tool.function.name === "list_mcp_tools");
      assert.equal(list.function.parameters.properties.server.enum.includes(name), enabled);
      if (enabled) assert.equal(JSON.parse(calls.at(-1).messages.at(-1).content).tools[0].name, "echo");
    }});
    pass("MCP panel tests a disabled server, shows both tool pages, and Act honors the saved enabled state");
    await require("../../../tests/ado-settings-fixture.cjs").verify(page,true);
    await subagents.verify(page,{send,waitIdle,model});
    pass("Parallel sub-agents show their running count and model, and each transcript reopens under its caller");
    const recipient = page;
    const recipientId = await recipient.locator("#sessions").inputValue();
    await recipient.locator("#prompt").fill("Keep this recipient draft.");
    const sender = await openTab(app,()=>recipient.locator("#newConversationTab").click());
    await sender.locator("#modelList [data-model]").first().waitFor({state:"attached"});
    await sender.locator("#mode").selectOption("act");
    const peerRead = await openReview(app,()=>send(sender,"read peer fixture "+recipientId));
    await peerRead.getByRole("button",{name:"Allow once"}).waitFor();
    assert.equal(JSON.parse(await peerRead.locator("#tool-details").textContent()).sessionId,recipientId);
    await peerRead.getByRole("button",{name:"Allow once"}).click();
    await waitIdle(sender);
    const dialogue = JSON.parse(calls.findLast(packet=>packet.messages.at(-1).role==="tool").messages.at(-1).content);
    assert.ok(dialogue.messages.some(row=>row.role==="assistant"));
    assert.ok(!JSON.stringify(dialogue).includes("Keep this recipient draft."));
    await sender.locator("#actPermissions").click();
    await sender.getByRole("radiogroup",{name:"Read other conversations"}).getByRole("radio",{name:"Auto"}).check();
    await sender.locator("#savePermissions").click();
    await sender.locator("#actPermissionsDialog").waitFor({state:"hidden"});
    const anchor=dialogue.messages[0].index;
    await send(sender,"read peer fixture codefactory://chat/"+recipientId+"/"+anchor);
    await waitIdle(sender);
    const anchored=JSON.parse(calls.findLast(packet=>packet.messages.at(-1).role==="tool").messages.at(-1).content);
    assert.equal(anchored.messages.at(-1).index,anchor);
    const decline = await openReview(app,()=>send(sender,"send peer fixture "+recipientId));
    await decline.getByRole("button",{name:"Decline"}).click();
    await waitIdle(sender);
    assert.equal(await recipient.locator("#chat").getByText("Verify the installer fixture.",{exact:true}).count(),0);
    const forward = await openReview(app,()=>send(sender,"send peer fixture "+recipientId));
    await forward.getByRole("button",{name:"Allow once"}).waitFor();
    assert.equal(JSON.parse(await forward.locator("#tool-details").textContent()).prompt,"Verify the installer fixture.");
    await forward.getByRole("button",{name:"Allow once"}).click();
    await recipient.locator('#chat article[data-role="user"]').getByText("Verify the installer fixture.",{exact:true}).waitFor();
    await waitIdle(recipient);
    assert.equal(await recipient.locator("#prompt").inputValue(),"Keep this recipient draft.");
    await focusTab(app,sender);
    await waitIdle(sender);
    await closeTab(sender);
    pass("Read a saved conversation, declined and approved a prompt delivery, and preserved the recipient draft");
  }
}
module.exports = main;
if (require.main === module) main().catch(error=>{console.error(error.stack || error.message);process.exitCode=1;});
