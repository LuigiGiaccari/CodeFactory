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
    const markdown = "# Field notes\n\n![Sample](sample.png)\n\n**Survey complete.**";
    const html = '<!doctype html><link rel="stylesheet" href="report.css"><h1>Survey report</h1><img src="sample.png" alt="Sample">';
    await Promise.all([
      fs.writeFile(path.join(docs,"notes.MD"),markdown),
      fs.writeFile(path.join(docs,"report.htm"),html),
      fs.writeFile(path.join(docs,"report.css"),"h1 {color:rgb(17, 83, 91)}"),
      fs.writeFile(path.join(docs,"sample.png"),picture),
      fs.writeFile(external,"<h1>External report</h1>"),
    ]);
    const id = await withSession(home,workspace,null,async (session,_dir,save) => {
      session.title = "Field notes";
      session.messages = [{role:"user",content:"Review these files."},{role:"assistant",content:
        "[Notes](docs/notes.MD) ![Picture](docs/sample.png) [Report](docs/report.htm) [Line](docs/notes.MD#L5) [Outside]("+pathToFileURL(external).href+")"}];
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
    await open("Notes");
    await preview.getByRole("heading",{name:"Field notes"}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#sideDocumentDisplay article img")?.naturalWidth === 1);
    assert.equal(await preview.locator("strong").textContent(),"Survey complete.");
    await page.locator("#sideDocumentSource").click();
    assert.equal(await page.locator("#sideFilePreview").inputValue(),markdown);
    assert.ok(await page.locator("#sideFilePreview").isVisible());
    await open("Report");
    const report = preview.frameLocator("iframe");
    const heading = report.getByRole("heading",{name:"Survey report"});
    await heading.waitFor();
    assert.equal(await heading.evaluate(h=>getComputedStyle(h).color),"rgb(17, 83, 91)");
    assert.equal(await report.getByAltText("Sample").evaluate(async img=>{await img.decode();return img.naturalWidth;}),1);
    assert.equal(await preview.locator("iframe").getAttribute("sandbox"),"");
    await open("Picture");
    await page.waitForFunction(()=>document.querySelector("#sideDocumentDisplay > img")?.naturalWidth === 1);
    assert.ok(await page.locator("#sideDocumentSource").isHidden());
    assert.ok(await page.locator("#sideFilePreview").isHidden());
    const tree = page.locator("#projectToolDrawer #sideTree");
    const folder = tree.locator('[data-path="docs"]');
    if (!await tree.locator('[data-path="docs/report.htm"]').isVisible()) await folder.click();
    await tree.locator('[data-path="docs/report.htm"]').click();
    await report.getByRole("heading",{name:"Survey report"}).waitFor();
    await open("Line");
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
    await open("Outside");
    await page.frameLocator("#linkedFileDisplay iframe").getByRole("heading",{name:"External report"}).waitFor();
    await page.locator("#linkedFileSource").click();
    assert.equal(await page.locator("#linkedFileText").innerText(),"<h1>External report</h1>");
    console.log("The right pane displays Markdown, images, styled HTML and confirmed external documents, and preserves source-line navigation.");
  } finally {
    if (app) await app.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
};
