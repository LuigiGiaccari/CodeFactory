const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyTranscript(app, page, workspace) {
  const folder = path.join(workspace,"transcript-fixture");
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,"guide.md"),"Guide");
  await fs.writeFile(path.join(folder,"retry.js"),"// Retry\n".repeat(42));
  await require("../../editor/tests/markdown-ui.cjs")(page,true);
  const promptLinks = await page.evaluate(()=>{
    const area = document.createElement("section");
    const transcript = createDesktopTranscript(area,()=>{});
    const text = ["Read [docs](https://example.test/guide) or http://[::1]:8000/demo.",
      "`https://example.test/code` [credentials](https://user@example.test/)",
      "~~~", "https://example.test/literal", "~~~"].join("\n");
    transcript.row("You",text);
    const links = [...area.querySelectorAll("a")];
    let opened;
    area.addEventListener("open-chat-link",event => { opened = event.detail; });
    links[0].click();
    return {preserved:area.querySelector(".turn-body").textContent === text,
      urls:links.map(link=>link.href), opened};
  });
  assert.deepEqual(promptLinks,{preserved:true,
    urls:["https://example.test/guide","http://[::1]:8000/demo"],opened:{url:"https://example.test/guide",choose:false}});
  const contentsId = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/index.html")).webContents.id);
  const emit = (...messages) => app.evaluate(({ webContents }, { contentsId, messages }) => {
    const target = webContents.fromId(contentsId);
    for (const message of messages) target.send("codefactory:response", message);
  }, {contentsId, messages});
  const code = 'const sample = "<button>literal text</button>";\r\n\r\n  log(sample);\r\n';
  const first = "### Example\n\nUse **bold** and `inline` text. See [the retry guide](transcript-fixture/guide.md) and transcript-fixture/retry.js:42. Compare [missing guide](transcript-fixture/missing.md).\n\n- One\n- Two\n\n````js\r\n";
  const last = "````\r\n\nDone.";
  await emit({type:"clear"}, {type:"running"}, {type:"delta", text:first + code.slice(0, -1)});
  const body = page.locator('#chat [data-role="assistant"] .turn-body');
  const copyReply = page.getByRole("button", {name:"Copy reply as Markdown", exact:true});
  const footerTime = page.locator("#chat .reply-actions time");
  const block = body.locator("pre code");
  await page.waitForFunction(text => document.querySelector("#chat pre code")?.textContent === text, code.slice(0, -1));
  assert.equal(await copyReply.count(), 0, "A streaming reply is still incomplete");
  assert.equal(await footerTime.count(), 0);
  // Split CRLF and the closing fence across token boundaries.
  const endedAt = new Date().toISOString();
  await emit({type:"delta", text:"\n``"}, {type:"delta", text:last.slice(2)}, {type:"finished", outcome:"complete", endedAt});
  await body.getByText("Done.", {exact:true}).waitFor();
  const formatTime = (iso, dateStyle, timeStyle) => page.evaluate(({iso, dateStyle, timeStyle}) =>
    new Intl.DateTimeFormat(undefined,{dateStyle,timeStyle}).format(new Date(iso)), {iso, dateStyle, timeStyle});
  const exact = "Finished · " + await formatTime(endedAt, "medium", "medium");
  assert.equal(await footerTime.getAttribute("datetime"), endedAt);
  assert.equal(await footerTime.getAttribute("title"), exact);
  assert.equal(await footerTime.getAttribute("aria-label"), exact);
  assert.equal(await footerTime.innerText(), "Finished " + await formatTime(endedAt, undefined, "short"));
  assert.equal(await copyReply.locator('use[href="#cf-icon-copy"]').count(), 1);
  assert.equal(await body.locator(".code-language").innerText(),"JavaScript");
  assert.equal(await body.getByRole("button",{name:"Copy code"}).locator('use[href="#cf-icon-copy"]').count(),1);
  assert.ok(await block.evaluate(code=>{
    const root=parseFloat(getComputedStyle(document.documentElement).fontSize);
    const copy=code.closest(".code-block").querySelector(".transcript-copy");
    return parseFloat(getComputedStyle(code).fontSize)===root*.875 &&
      getComputedStyle(copy).borderTopColor!=="rgba(0, 0, 0, 0)";
  }),"Code scales from a 14px baseline and its Copy action has a visible border");
  const [copyBox, stampBox] = await Promise.all([copyReply.boundingBox(), footerTime.boundingBox()]);
  assert.ok(copyBox.y < stampBox.y + stampBox.height && stampBox.y < copyBox.y + copyBox.height);
  await copyReply.focus();
  await page.keyboard.press("Tab");
  assert.equal(await footerTime.evaluate(el => el === document.activeElement), true);
  assert.equal(await footerTime.innerText(), exact);
  assert.equal(await block.textContent(), code);
  assert.equal(await block.locator(".syntax-keyword").textContent(),"const");
  assert.equal(await block.locator(".syntax-string").textContent(),'"<button>literal text</button>"');
  assert.equal(await block.locator("button").count(), 0);
  assert.equal(await body.getByRole("heading", {name:"Example"}).count(), 1);
  assert.deepEqual(await body.locator("li").allTextContents(), ["One", "Two"]);
  assert.equal(await body.locator("p > strong").textContent(), "bold");
  assert.equal(await body.locator("p > code").textContent(), "inline");
  await body.getByRole("button",{name:"transcript-fixture/retry.js:42"}).waitFor();
  assert.deepEqual(await body.locator(".reply-file").allTextContents(), ["the retry guide","transcript-fixture/retry.js:42"]);
  assert.equal(await body.getByText("missing guide",{exact:true}).evaluate(el => el.tabIndex),-1);
  const rendered = await body.innerHTML();
  const source = first + code + last;

  // Observe the production IPC call in the main process without changing the
  // interactive user's system clipboard during a packaged test run.
  await app.evaluate(({clipboard}) => {
    const saved = {original:clipboard.writeText};
    const observe = text => { saved.text = text; };
    clipboard.writeText = observe;
    if (clipboard.writeText !== observe) throw Error("Could not isolate clipboard for the transcript test.");
    globalThis.transcriptTestClipboard = saved;
  });
  try {
    await body.getByRole("button", {name:"Copy code"}).click();
    await body.getByText("Copied", {exact:true}).waitFor();
    assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text), code);
    await copyReply.focus();
    await page.keyboard.press("Enter");
    await page.locator(".reply-actions").getByText("Copied", {exact:true}).waitFor();
    assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text), source);

    await require("./copy-user-prompt.cjs")(page,emit,()=>app.evaluate(()=>globalThis.transcriptTestClipboard.text));
    const brief = "Done. **Both checks passed.**";
    await emit({type:"clear"},{type:"resumed",history:[{role:"user",text:"Check the build.",promptStamp:{sentAt:endedAt}},
      {role:"assistant",text:brief,turnEnd:{outcome:"complete",endedAt}}]});
    const inlineTime = page.locator("#chat .reply-heading time");
    await inlineTime.waitFor();
    assert.ok(await page.locator("#chat article").evaluateAll(turns=>turns.length===2 && turns.every(turn=>{
      const body=turn.querySelector(".turn-body").getBoundingClientRect();
      const copy=turn.querySelector(".transcript-copy").getBoundingClientRect();
      const clear=turn.matches(".short-prompt") ? copy.left>=0 && copy.right<=turn.getBoundingClientRect().left :
        body.right<=copy.left;
      return turn.offsetHeight<=48 && clear && Math.abs(body.top-copy.top)<6;
    })),"Short prompts and replies keep speaker, message and actions on one line");
    assert.equal(await inlineTime.getAttribute("aria-label"),exact);
    assert.equal(await inlineTime.innerText(),await formatTime(endedAt,undefined,"short"));
    assert.equal(await page.locator("#chat footer").count(),0);
    await page.mouse.move(0,0);
    const opacity = () => copyReply.evaluate(el=>getComputedStyle(el).opacity);
    if (await page.evaluate(()=>matchMedia("(hover:hover) and (pointer:fine)").matches)) {
      assert.equal(await opacity(),"0");
      await body.hover();
      assert.equal(await opacity(),"1");
      await page.mouse.move(0,0);
    }
    await inlineTime.focus();
    await page.keyboard.press("Tab");
    assert.ok(await copyReply.evaluate(el=>el===document.activeElement));
    assert.equal(await opacity(),"1");
    await page.keyboard.press("Enter");
    await page.locator(".reply-heading").getByText("Copied",{exact:true}).waitFor();
    assert.equal(await app.evaluate(()=>globalThis.transcriptTestClipboard.text),brief);
    const shortCommand = "npm test", longCommand = "node build.js" + " --include=invoice".repeat(30);
    const commands = ["~~~sh",shortCommand,"~~~","","~~~sh",longCommand,"~~~"].join("\r\n");
    await emit({type:"clear"}, {type:"resumed",history:[{role:"assistant",text:commands}]});
    const commandBlocks = body.locator(".single-line-code");
    await commandBlocks.nth(1).waitFor();
    const layouts = await commandBlocks.evaluateAll(nodes => nodes.map(node => {
      const pre = node.querySelector("pre"), code = pre.getBoundingClientRect();
      const copy = node.querySelector(".transcript-copy").getBoundingClientRect();
      return {inline:code.top < copy.bottom && copy.top < code.bottom, scrolls:pre.scrollWidth > pre.clientWidth};
    }));
    assert.deepEqual(layouts,[{inline:true,scrolls:false},{inline:false,scrolls:true}]);
    await commandBlocks.first().getByRole("button",{name:"Copy code"}).press("Enter");
    await commandBlocks.first().getByText("Copied",{exact:true}).waitFor();
    assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text),shortCommand+"\r\n");
    const prompt = "Keep **this** prompt literal.";
    await emit({type:"clear"}, {type:"resumed", history:[{role:"user", text:prompt}, {role:"assistant", text:source}]});
    await page.locator('#chat [data-role="user"]').getByText(prompt, {exact:true}).waitFor();
    await body.getByRole("button",{name:"transcript-fixture/retry.js:42"}).waitFor();
    assert.equal(await body.innerHTML(), rendered);
    assert.equal(await page.locator("#chat .turn-work").count(),0,"A reply without recorded work has no evidence panel");
    assert.equal(await copyReply.count(), 1);
    assert.equal(await footerTime.count(), 0, "History without a recorded end retains just the copy action");
    const earlier = "# Earlier reply\n\n" + source;
    const earlierEnd = {outcome:"cancelled", endedAt:"2024-01-02T03:04:05.000Z"};
    await emit({type:"historyPage", prepend:true, entries:[{role:"assistant", text:earlier, turnEnd:earlierEnd}]});
    await copyReply.nth(1).waitFor();
    assert.equal(await footerTime.innerText(), "Cancelled " + await formatTime(earlierEnd.endedAt, "short", "short"));
    assert.equal(await body.first().locator("pre code").textContent(), code);
    for (const [index, expected] of [earlier, source].entries()) {
      await copyReply.nth(index).click();
      await page.locator(".reply-actions").nth(index).getByText("Copied", {exact:true}).waitFor();
      assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text), expected);
    }

    const diff = ["--- a/ledger.js","+++ b/ledger.js","@@ -1 +1 @@","-"+"a".repeat(240),"+"+"b".repeat(240)].join("\r\n")+"\r\n";
    await emit({type:"clear"},{type:"resumed",history:[{role:"assistant",text:"## Update\n\n~~~diff\r\n"+diff+"~~~\n\n### Verify"}]});
    const patch=body.locator(".reply-diff"), wrap=patch.getByRole("button",{name:"Wrap diff lines"});
    await wrap.waitFor();
    assert.equal(await patch.locator(".diff-add").count(),1);
    assert.equal(await patch.locator(".diff-remove").count(),1);
    await wrap.press("Enter");
    assert.equal(await wrap.getAttribute("aria-pressed"),"true");
    assert.ok(await patch.locator("pre").evaluate(pre=>pre.scrollWidth<=pre.clientWidth+1));
    await patch.getByRole("button",{name:"Copy code"}).click();
    await patch.getByText("Copied",{exact:true}).waitFor();
    assert.equal(await app.evaluate(()=>globalThis.transcriptTestClipboard.text),diff);
    const headingSizes=await body.locator("h4,h5").evaluateAll(nodes=>nodes.map(node=>parseFloat(getComputedStyle(node).fontSize)));
    assert.ok(headingSizes[0]>headingSizes[1]);
    assert.ok(headingSizes[1]>await body.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)));
    assert.ok(await patch.locator(".code-toolbar").evaluate(bar=>bar.clientHeight<=30));

    const lines = Array.from({length:35}, (_, i) => "const line" + (i+1) + " = " + i + ";\r\n");
    const fence = "```js\r\n";
    await emit({type:"clear"}, {type:"running"}, {type:"delta",text:fence + lines.slice(0,17).join("")});
    await body.getByText("const line17", {exact:false}).first().waitFor();
    assert.equal(await body.locator(".code-disclosure").count(),0);
    await emit({type:"delta",text:lines[17]});
    const fold = body.getByRole("button",{name:/^Show (all \d+ lines|fewer lines)$/});
    await body.getByRole("button",{name:"Show all 18 lines"}).waitFor();
    const visibleCode = body.locator("pre:visible code");
    assert.equal(await visibleCode.textContent(),lines.slice(0,12).join(""));
    await fold.press("Enter");
    await emit({type:"delta",text:lines.slice(18).join("") + "```\r\nNext step."}, {type:"finished"});
    await body.getByText("Next step.",{exact:true}).waitFor();
    assert.equal(await fold.getAttribute("aria-expanded"),"true");
    assert.equal(await visibleCode.textContent(),lines.join(""));
    await fold.press("Space");
    await body.getByRole("button",{name:"Show all 35 lines"}).waitFor();
    assert.equal(await visibleCode.locator(".syntax-keyword").count(),12);
    await body.getByRole("button",{name:"Copy code"}).click();
    await body.getByText("Copied",{exact:true}).waitFor();
    assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text),lines.join(""));
    await require("./table-copy.cjs")(page,emit,()=>app.evaluate(()=>globalThis.transcriptTestClipboard.text));
  } finally {
    await app.evaluate(({clipboard}) => {
      clipboard.writeText = globalThis.transcriptTestClipboard.original;
      delete globalThis.transcriptTestClipboard;
    });
  }
  const firstStep = {role:"assistant",index:3,text:"Read the fixture.",thinking:true};
  const command = {command:"node",args:["--test","retry.test.js"],exitCode:1,
    stdout:"Running tests\nExpected 2000 ms, received 2 ms",stderr:""};
  const timelineEvents = [{kind:"read",target:"retry.js"},{kind:"read",target:"retry.test.js"},
    {kind:"search",target:"setTimeout"},{kind:"command",command:0}];
  await emit({type:"clear"},{type:"running",conversationKey:"timeline"},
    ...timelineEvents.map(event=>({type:"workStep",conversationKey:"timeline",event,evidence:event.kind==="command" ? command : undefined})));
  const timeline = page.locator("#chat .activity-timeline");
  await timeline.getByText("2 file reads · 1 search",{exact:true}).waitFor();
  await timeline.getByText("Expected 2000 ms, received 2 ms",{exact:true}).waitFor();
  const work = {files:[],commands:[command,{...command,args:["--version"],exitCode:0}],elapsedMs:18000,
    timeline:[...timelineEvents,{kind:"command",command:1}]};
  await emit({type:"workStep",conversationKey:"timeline",event:work.timeline.at(-1),evidence:work.commands[1]},
    {type:"delta",text:"The retry test still fails."},{type:"finished",outcome:"complete",work,metrics:{elapsedMs:18000,toolCalls:5}});
  await timeline.getByText("Worked for 18s · Unresolved failure",{exact:true}).waitFor();
  assert.equal(await timeline.getAttribute("open"),"","An unrelated success cannot resolve a failed test");
  work.commands[1]={...command,exitCode:0,stdout:"Passed"};
  await emit({type:"clear"},{type:"resumed",history:[{role:"assistant",text:"The retry test passes.",work,turnEnd:{outcome:"complete"}}]});
  await timeline.getByText("Worked for 18s",{exact:true}).waitFor();
  assert.equal(await timeline.getAttribute("open"),null);
  await timeline.locator(":scope > summary").press("Enter");
  await timeline.getByText("Expected 2000 ms, received 2 ms",{exact:true}).waitFor();
  assert.equal(await timeline.locator(".turn-work .work-diagnostic").count(),0,
    "The nested summary leaves the existing command diagnostic visible once");
  await page.locator(".reply-markdown").getByText("The retry test passes.",{exact:true}).waitFor();
  const middleStep = {role:"assistant",index:5,text:"Checked the fixture.",thinking:true};
  const lastStep = {role:"assistant",index:7,text:"Verified the fixture.",thinking:true};
  const answer = {role:"assistant",index:9,text:"Ready."};
  await emit({type:"clear"},{type:"running",conversationKey:"live"},
    {type:"delta",text:firstStep.text,pendingToolDecision:true});
  const liveGroup = page.locator("#chat details.turn-thinking");
  await liveGroup.waitFor();
  assert.equal(await liveGroup.getByText(firstStep.text,{exact:true}).isVisible(),false);
  await emit({type:"toolCommentary",conversationKey:"live",index:3},
    {type:"delta",text:answer.text,pendingToolDecision:true});
  await liveGroup.locator("summary").press("Enter");
  await liveGroup.getByText(answer.text,{exact:true}).waitFor();
  await emit({type:"answerConfirmed",conversationKey:"live"});
  await page.locator("#chat > article").getByText(answer.text,{exact:true}).waitFor();
  await emit({type:"finished",outcome:"complete"});
  assert.equal(await liveGroup.getByText(firstStep.text,{exact:true}).isVisible(),true);
  assert.equal(await liveGroup.getByText(answer.text,{exact:true}).count(),0);
  await emit({type:"clear"},{type:"resumed",sessionId:"fixture",focusIndex:3,gapBefore:7,
    history:[firstStep,lastStep,answer]});
  const groups = page.locator("#chat details.turn-thinking");
  await groups.nth(1).waitFor();
  assert.ok(await groups.first().getByText(firstStep.text,{exact:true}).isVisible());
  assert.equal(await groups.last().getByText(lastStep.text,{exact:true}).isVisible(),false);
  await emit({type:"historyPage",gapAfter:3,before:null,entries:[middleStep]});
  await groups.first().getByText(middleStep.text,{exact:true}).waitFor();
  assert.equal(await groups.count(),1,"Filling the gap joins contiguous progress under the open disclosure");
  assert.deepEqual(await groups.locator("article").evaluateAll(rows=>rows.map(row=>row.dataset.messageIndex)),["3","5","7"]);
  await groups.locator("summary").press("Space");
  assert.equal(await groups.getByText(middleStep.text,{exact:true}).isVisible(),false);
  assert.equal(await page.locator("#chat").getByText(answer.text,{exact:true}).isVisible(),true);
  const outside = await fs.mkdtemp(path.join(require("node:os").tmpdir(),"cf-link-"));
  const file = path.join(outside,"conversation note.txt");
  await fs.writeFile(file,"first line\nsecond line\n");
  try {
    await app.evaluate(({dialog},file) => {
      globalThis.originalConversationDialog = dialog.showMessageBox;
      dialog.showMessageBox = async (window,options) => options.detail === file && options.message === "Open this local file?"
        ? {response:0} : globalThis.originalConversationDialog.call(dialog,window,options);
    },file);
    const uri = require("node:url").pathToFileURL(file).href;
    await emit({type:"resumed",history:[{role:"user",text:"Read <"+uri+"#L2>."}]});
    await page.getByRole("button",{name:"<"+uri+"#L2>",exact:true}).click();
    const dialog = page.locator("#settingsFileDialog[open]");
    await dialog.locator("mark").waitFor();
    assert.equal(await dialog.locator("mark").textContent(),"second line");
    assert.equal(await dialog.locator("#settingsFilePath").textContent(),file);
    await dialog.getByRole("button",{name:"Done"}).click();
  } finally {
    await app.evaluate(({dialog}) => {dialog.showMessageBox = globalThis.originalConversationDialog; delete globalThis.originalConversationDialog;});
    await fs.rm(outside,{recursive:true,force:true});
  }
  await emit({type:"clear"});
  console.log("Copy reply preserves the original Markdown for streamed, restored and earlier messages.");
};
