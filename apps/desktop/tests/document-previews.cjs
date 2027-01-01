const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function verifyDocumentPreviews(executablePath) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-document-previews-"));
  const workspace = path.join(home,"workspace"), docs = path.join(workspace,"docs");
  const external = path.join(home,"outside.html");
  const picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZusAAAAASUVORK5CYII=","base64");
  let app;
  try {
    await fs.mkdir(docs,{recursive:true});
    await fs.mkdir(path.join(home,"desktop"));
    const markdown = "# Field notes\n\n![Sample](sample.png)\n\n**Survey complete.**" +
      "\n\nLong field summary.".repeat(100);
    const html = '<!doctype html><link rel="stylesheet" href="report.css"><h1>Survey report</h1><img src="sample.png" alt="Sample">';
    await Promise.all([
      fs.writeFile(path.join(docs,"notes.MD"),markdown),
      fs.writeFile(path.join(docs,"report.htm"),html),
      fs.writeFile(path.join(docs,"report.css"),"h1 {color:rgb(17, 83, 91)}"),
      fs.writeFile(path.join(docs,"sample.png"),picture),
      fs.writeFile(external,"<h1>External report</h1>"),
    ]);
    const readings = [17,19,18,16,20,19];
    const measurements = JSON.stringify({readings},null,2);
    const reply = [
      "**All six stations passed.** Recorded temperatures ranged from 16 to 20 °C.",
      "## Station readings",
      "| Station | Temperature | Notes |\n| --- | ---: | --- |\n" +
        readings.map((value,i)=>"| "+(i+1)+" | "+value+" °C | "+(i===0 ? "[Field notes](docs/notes.MD)" : "Checked")+" |").join("\n"),
      "## Measurement data", "```json\n"+measurements+"\n```",
      "[Survey notes](docs/notes.MD) · ![Site photo](docs/sample.png) · [HTML report](docs/report.htm) · [Source line](docs/notes.MD#L5) · [Archived report]("+pathToFileURL(external).href+")",
    ].join("\n\n");
    const id = await withSession(home,workspace,null,async (session,_dir,save) => {
      session.title = "Field notes";
      session.messages = [{role:"user",content:"Give me the survey result and link the station readings and field report."},{role:"assistant",content:reply}];
      await save();
      return session.sessionId;
    });
    await fs.writeFile(path.join(home,"desktop","settings.json"),JSON.stringify({workspace,selectedSessions:{[workspace]:id}}));
    const env = {...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:path.join(home,"profile.json")};
    await fs.writeFile(env.CODEFACTORY_PROFILE,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:1/v1",stream:false},
      models:[{id:"sample",priceTier:"free"}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard"}));
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchCandidate({executablePath,env});
    const page = await app.firstWindow();
    const open = name => page.locator("#chat").getByRole("button",{name,exact:true}).click();
    const preview = page.locator("#projectToolDrawer #sideDocumentDisplay");
    const details = page.locator("#replyDetailPane");
    const tableLink = page.locator("#chat").getByRole("button",{name:"Station readings · 6 rows",exact:true});
    await tableLink.press("Enter");
    await details.getByRole("cell",{name:"17 °C"}).waitFor();
    assert.equal(await details.locator("tbody tr").count(),6);
    const resize=([width,height])=>app.evaluate(({BrowserWindow},[w,h])=>{
      const win=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
      const previous=win.getContentSize();
      win.setContentSize(w,h);
      return previous;
    },[width,height]);
    const original=await resize([832,640]);
    await details.getByRole("button",{name:/Back to reply/}).waitFor();
    assert.ok(await page.locator("main").evaluate(main=>main.inert));
    await page.locator("#backToReply").click();
    assert.equal(await tableLink.getAttribute("aria-expanded"),"false");
    assert.ok(await tableLink.evaluate(el=>document.activeElement===el));
    await resize(original);
    await tableLink.press("Enter");
    await details.getByRole("cell",{name:"17 °C"}).waitFor();
    assert.ok(await page.locator("#chat table").isHidden());
    if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR)
      await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"compact-conversation.png")});
    await details.getByRole("button",{name:"Field notes"}).click();
    await preview.getByRole("heading",{name:"Field notes"}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#sideDocumentDisplay article img")?.naturalWidth === 1);
    assert.equal(await preview.locator("strong").textContent(),"Survey complete.");
    const source = page.locator("#sideDocumentSource");
    const readingPosition = () => preview.evaluate(node => node.scrollTop);
    await preview.evaluate(node => { node.scrollTop = 320; });
    await source.click();
    assert.equal(await page.locator("#sideFilePreview").inputValue(),markdown);
    assert.ok(await page.locator("#sideFilePreview").isVisible());
    await source.click();
    assert.equal(await readingPosition(),320,"Returning from source restores the rendered Markdown position");
    await preview.evaluate(node => { node.scrollTop = 640; });
    await open("Site photo");
    const previousImage = await preview.locator(".image-viewport > img").elementHandle();
    await page.locator("#sideFileBack").click();
    await preview.getByRole("heading",{name:"Field notes"}).waitFor();
    assert.equal(await readingPosition(),640,"Back restores this visit's rendered position");
    await previousImage.evaluate(image => image.dispatchEvent(new Event("error")));
    await previousImage.dispose();
    assert.equal(await preview.locator("article").count(),1,"A late image error leaves the current document intact");
    await open("Measurement data");
    assert.equal(await details.locator("pre").textContent(),measurements+"\n");
    await details.getByRole("button",{name:"Copy JSON"}).waitFor();
    assert.equal(await page.locator("#replyDetailTitle").evaluate(el=>document.activeElement===el),true);
    assert.equal(await page.locator("#chat .reply-detail-link[aria-expanded=true]").count(),1);
    await page.locator("#showDetailInChat").click();
    await page.locator("#chat .code-block").getByRole("button",{name:"Copy code"}).waitFor();
    await open("Collapse Measurement data");
    assert.ok(await page.locator("#chat .code-block").isHidden());
    await page.locator("#chat").press("Control+f");
    await page.locator("#transcriptQuery").fill("17 °C");
    await page.locator("#transcriptMatchCount").getByText("1 of 1",{exact:true}).waitFor();
    await page.locator("#chat").getByRole("cell",{name:"17 °C"}).waitFor();
    await page.locator("#transcriptFindClose").click();
    await open("HTML report");
    const report = preview.frameLocator("iframe");
    const heading = report.getByRole("heading",{name:"Survey report"});
    await heading.waitFor();
    assert.equal(await heading.evaluate(h=>getComputedStyle(h).color),"rgb(17, 83, 91)");
    assert.equal(await report.getByAltText("Sample").evaluate(async img=>{await img.decode();return img.naturalWidth;}),1);
    assert.equal(await preview.locator("iframe").getAttribute("sandbox"),"");
    await open("Site photo");
    await page.waitForFunction(()=>document.querySelector("#sideDocumentDisplay .image-viewport > img")?.naturalWidth === 1);
    assert.ok(await page.locator("#sideDocumentSource").isHidden());
    assert.ok(await page.locator("#sideFilePreview").isHidden());
    const tree = page.locator("#projectToolDrawer #sideTree");
    const folder = tree.locator('[data-path="docs"]');
    if (!await tree.locator('[data-path="docs/report.htm"]').isVisible()) await folder.click();
    await tree.locator('[data-path="docs/report.htm"]').click();
    await report.getByRole("heading",{name:"Survey report"}).waitFor();
    await open("Source line");
    await page.waitForFunction(()=>{
      const field = document.querySelector("#sideFilePreview");
      return field.getClientRects().length && field.value.slice(field.selectionStart,field.selectionEnd) === "**Survey complete.**";
    });
    await app.evaluate(({dialog},external)=>{
      const original = dialog.showMessageBox;
      dialog.showMessageBox = async (window,options)=>{
        dialog.showMessageBox = original;
        return options.detail === external ? {response:0} : original.call(dialog,window,options);
      };
    },external);
    await open("Archived report");
    await page.frameLocator("#linkedFileDisplay iframe").getByRole("heading",{name:"External report"}).waitFor();
    await page.locator("#linkedFileSource").click();
    assert.equal(await page.locator("#linkedFileText").innerText(),"<h1>External report</h1>");

    const send = messages => app.evaluate(({BrowserWindow},messages)=>{
      const {webContents} = BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
      for (const message of messages) webContents.send("codefactory:response",message);
    },messages);
    const narrative = ["The survey is complete.","## Observations",
      readings.map((value,i)=>"- "+("Station "+(i+1)+" recorded "+value+" °C. ").repeat(20)).join("\r\n"),
      "## Next survey","The next survey is scheduled for Friday."].join("\r\n\r\n");
    await send([{type:"clear"},{type:"running"},{type:"delta",text:narrative.slice(0,2000)},{type:"delta",text:narrative.slice(2000)}]);
    assert.equal(await page.locator("#chat .reply-detail-link").count(),0);
    await send([{type:"finished",outcome:"complete"}]);
    await open("Read full reply");
    await details.getByText("The next survey is scheduled for Friday.").waitFor();
    assert.equal(await details.locator("li").count(),6);
    await page.locator("#chat").getByRole("heading",{name:"Next survey"}).waitFor();
    assert.equal(await page.locator("#chat .turn-body p:visible").count(),2);
    await page.locator("#closeProjectTool").click();
    assert.ok(await page.locator("#chat .reply-detail-link").evaluate(link=>link===document.activeElement));
    await app.evaluate(({clipboard})=>{clipboard.writeText=text=>{globalThis.surveyClipboard=text;};});
    await page.locator("#chat").getByRole("button",{name:"Copy reply as Markdown"}).click();
    assert.equal(await app.evaluate(()=>globalThis.surveyClipboard),narrative);
    // The first history page arrives before ready refreshes the other settings.
    await send([{type:"clear"},{type:"resumed",sessionId:id,responseDetail:"detailed",
      history:[{role:"assistant",index:1,text:narrative}]}]);
    await page.locator("#chat .turn-body li").first().waitFor();
    assert.equal(await page.locator("#chat .reply-detail-link").count(),0);
    const scope = page.locator("#detailScope"), detail = page.locator("#responseDetail");
    await page.locator("#writingTools").click();
    await scope.selectOption("chat");
    await detail.selectOption("compact");
    await scope.selectOption("all");
    assert.equal(await detail.inputValue(),"detailed");
    await page.keyboard.press("Escape");
    // Viewing the shared default does not clear this chat's Compact override.
    await send([{type:"running"},{type:"delta",text:narrative},{type:"finished",outcome:"complete"}]);
    await page.locator("#chat").getByRole("button",{name:"Read full reply",exact:true}).waitFor();
    assert.equal(await page.locator("#chat .turn-body li:visible").count(),6);
    console.log("Verified compact live and reopened replies, full Markdown copy, searchable measurements and right-pane document previews.");
  } finally {
    if (app) await app.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
};
