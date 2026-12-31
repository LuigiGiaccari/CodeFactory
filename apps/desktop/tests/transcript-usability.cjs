const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const prompt = "Show the transcript formatting fixture";
const code = 'const tag = "<img src=x>";\nconsole.log(tag);\n';
const list = Array.from({length: 90}, (_, index) => "- Result " + (index + 1)).join("\n");
let sendList, sendMore, finish, sourceId, outsideReference;

exports.respond = function respond(request, send, response) {
  if (request.messages.at(-1)?.content !== prompt) return false;
  send("## Test results\n\n``");
  sendList = () => send("`js\n" + code + "```\n\n" + list + "\n");
  sendMore = () => send("1. Check the output\n2. Compare results\n");
  finish = () => {
    send("### Finished\n\nSee [the retry guide](<docs/Retry guide (current).md>) and `src/retry.js:42`. Compare src/retry.js:2.\n\n");
    send("[Earlier decision](codefactory://chat/"+sourceId+"/0)\n\n");
    send("See [archived notes](docs/retry(archived).md#L2).\n\n");
    send("[External](https://example.test/) [Parent](../file.txt) [Outside note](<"+outsideReference+"#L2>) [Git](.git/config) [Encoded parent](%2e%2e/file.txt)\n\n");
    send("```\nsrc/retry.js:8\n```");
    response.end("data: [DONE]\n\n");
  };
  return true;
};

exports.verify = async function verify({ app, page, workspace, sourceSession }) {
  sourceId = sourceSession;
  const outside = path.join(path.dirname(workspace),"external note.md");
  outsideReference = "/" + path.relative(path.parse(workspace).root,outside).split(path.sep).join("/");
  await fs.writeFile(outside,"First line\nOutside the workspace\n");
  await fs.mkdir(path.join(workspace,"docs"),{recursive:true});
  await fs.writeFile(path.join(workspace,"docs","Retry guide (current).md"),"Retry guide\n");
  await fs.writeFile(path.join(workspace,"docs","retry(archived).md"),"Archived notes\nOlder behavior\n");
  await fs.writeFile(path.join(workspace,"src","retry.js"),Array.from({length:45},(_,i) => "Retry rule " + (i+1)).join("\n"));
  await page.locator("#new").click();
  await page.locator("#prompt").fill(prompt);
  await page.locator("#send").click();
  const chat = page.locator("#chat");
  const last = chat.locator("article").last();
  const jump = page.locator("#jumpLatest");
  try {
    const thinking = chat.locator(".turn-thinking");
    const summary = thinking.locator("summary");
    await summary.waitFor();
    assert.equal(await thinking.getAttribute("open"), null);
    await summary.click();
    await thinking.getByRole("heading", {name: "Test results"}).waitFor();
    sendList();
    await last.getByText("Result 90", {exact: true}).waitFor();
    assert.equal(await last.getByRole("heading", {name: "Test results"}).count(), 1);
    assert.equal(await last.locator("ul > li").count(), 90);
    assert.equal(await last.locator("pre code").textContent(), code);
    assert.equal(await last.locator("img").count(), 0);
    assert.ok(await chat.evaluate(element => element.scrollTop > 0 && element.scrollHeight - element.scrollTop - element.clientHeight <= 2));
    const shrinkTranscript = () => chat.evaluate(async element=>{
      element.style.maxHeight=(element.clientHeight-85)+"px";
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const {scrollHeight,scrollTop,clientHeight}=element;
      element.style.maxHeight="";
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {scrollTop,gap:scrollHeight-scrollTop-clientHeight};
    });
    assert.ok((await shrinkTranscript()).gap<=2,"Keep the last reply visible as the composer grows");
    const height = await chat.evaluate(element => { element.scrollTop = 0; return element.clientHeight; });
    await jump.waitFor();
    const jumpBox = await jump.boundingBox(), chatBox = await chat.boundingBox();
    const stripHeight = height - await chat.evaluate(element => element.clientHeight);
    assert.ok(stripHeight > 0 && stripHeight <= 40, "Jump reserves one compact row");
    assert.ok(jumpBox.y >= chatBox.y + chatBox.height - 1, "Jump must not cover transcript actions");
    assert.equal(await jump.getAttribute("aria-label"),"Jump to latest");
    assert.equal((await shrinkTranscript()).scrollTop,0,"Keep a reader's place above the latest reply");
    assert.notEqual(await chat.evaluate(element=>getComputedStyle(element).boxShadow),"none");
    sendMore();
    await last.locator("ol > li").last().waitFor({state: "attached"});
    assert.equal(await chat.evaluate(element => element.scrollTop), 0);
    await jump.press("Enter");
    assert.ok(await chat.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight <= 2));
    assert.ok(await chat.evaluate(element => element === document.activeElement));
  } finally { finish?.(); }
  const answer = chat.locator(":scope > article").last();
  await answer.getByRole("heading", {name: "Finished"}).waitFor();
  assert.equal(await chat.locator(".turn-thinking").count(), 0);
  await page.waitForFunction(() => !document.querySelector("#send").disabled && document.querySelector("#sessions").value);
  const id = await page.locator("#sessions").inputValue();
  await page.locator("#new").click();
  await page.locator('[data-session-id="' + id + '"]').click();
  await last.getByRole("heading", {name: "Finished"}).waitFor();
  assert.equal(await chat.locator(".turn-thinking").count(), 0);
  assert.equal(await last.locator("ul > li").count(), 90);
  assert.equal(await last.locator("pre code").first().textContent(), code);
  assert.equal(await last.getByRole("button", {name: "Copy code"}).count(), 2);
  await last.getByRole("button",{name:"the retry guide"}).waitFor();
  assert.deepEqual(await last.locator(".reply-file").allTextContents(),["the retry guide","src/retry.js:42","src/retry.js:2","archived notes","Outside note"]);
  assert.equal(await last.getByRole("link",{name:"External"}).getAttribute("href"),"https://example.test/");
  for (const invalid of ["[Parent](../file.txt)","[Git](.git/config)","[Encoded parent](%2e%2e/file.txt)"])
    assert.ok((await last.textContent()).includes(invalid));
  assert.equal(await last.locator("pre .reply-file").count(),0);
  await app.evaluate(({dialog},file)=>{
    const original = dialog.showMessageBox;
    dialog.showMessageBox = async (_win,options)=>{
      dialog.showMessageBox = original;
      if (options.detail !== file || options.message !== "Open this local file?") throw Error("Unexpected file confirmation");
      return {response:0};
    };
  },outside);
  const centerFiles = page.locator("#sideFileTabs [role=tab]");
  const originalTabs = await centerFiles.allTextContents();
  await last.getByRole("button",{name:"Outside note",exact:true}).click();
  const preview = page.locator("#projectToolDrawer #linkedFilePane");
  await preview.locator("mark").waitFor();
  assert.equal(await preview.locator("mark").textContent(),"Outside the workspace");
  await page.locator("#prompt").fill("Keep this draft open.");
  await last.getByRole("button",{name:"the retry guide"}).press("Enter");
  await page.locator("#projectToolDrawer #fileReader[data-docked]").waitFor();
  const guideLoaded = () => page.waitForFunction(() => document.getElementById("sideFilePreview").value === "Retry guide\n");
  await guideLoaded();
  assert.equal(await page.locator("main").evaluate(main=>main.inert),false);
  assert.deepEqual(await centerFiles.allTextContents(),originalTabs);
  assert.equal(await page.locator('#openConversationTabs [aria-selected="true"]').count(),1);
  const [chatBox, fileBox] = await Promise.all([chat.boundingBox(),page.locator("#fileReader").boundingBox()]);
  assert.ok(chatBox.width > 0 && fileBox.x >= chatBox.x + chatBox.width - 1);
  assert.equal(await page.locator("#sessions").inputValue(),id);
  assert.equal(await page.locator("#prompt").inputValue(),"Keep this draft open.");
  await last.getByRole("button",{name:"archived notes",exact:true}).click();
  const notesLoaded = () => page.waitForFunction(() => {
    const field = document.getElementById("sideFilePreview");
    return field.value.slice(field.selectionStart,field.selectionEnd) === "Older behavior";
  });
  await notesLoaded();
  await page.locator("#sideFileBack").click();
  await guideLoaded();
  assert.deepEqual(await centerFiles.allTextContents(),originalTabs);
  await page.locator("#sideFileForward").click();
  await notesLoaded();
  assert.deepEqual(await centerFiles.allTextContents(),originalTabs);
  await last.getByRole("button",{name:"src/retry.js:2",exact:true}).click();
  await page.getByText("Line 2",{exact:true}).waitFor();
  await last.getByRole("button",{name:"src/retry.js:42",exact:true}).press("Enter");
  await page.waitForFunction(() => {
    const field = document.getElementById("sideFilePreview");
    return document.activeElement === field && field.value.slice(field.selectionStart,field.selectionEnd) === "Retry rule 42";
  });
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"reply-file-reference.png")});
  await page.locator("#closeProjectTool").click();
  const size = await app.evaluate(({BrowserWindow})=>{
    const win = BrowserWindow.getAllWindows()[0], previous = win.getContentSize();
    win.setContentSize(540,600);
    return previous;
  });
  try {
    await page.waitForFunction(()=>innerWidth === 540 && !document.querySelector("main").inert);
    await last.getByRole("button",{name:"the retry guide"}).click();
    await page.locator("#projectToolDrawer #sideDocumentDisplay:focus").waitFor();
    await page.locator("#backToChat").click();
    await page.locator("#prompt:focus").waitFor();
    assert.equal(await page.locator("#prompt").inputValue(),"Keep this draft open.");
    assert.deepEqual(await centerFiles.allTextContents(),originalTabs);
  } finally {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),size);
  }
  await page.locator("#prompt").fill("");
  await last.getByRole("button",{name:"Earlier decision",exact:true}).click();
  await page.waitForFunction(source => document.getElementById("sessions").value === source &&
    document.activeElement?.dataset.messageIndex === "0",sourceId);
  await page.locator('[data-session-id="'+id+'"]').click();
  await last.getByRole("heading",{name:"Finished"}).waitFor();
  // The host posts the saved conversation controls after rendering its transcript.
  await page.waitForFunction(id => document.getElementById("sessions").value === id &&
    !document.getElementById("copyPrompt").hidden, id);
  console.log("Workspace Markdown references and inline path:line controls opened the current file at the requested line.");
  console.log("Desktop formats streaming and restored replies and respects the reader's scroll position.");
};
