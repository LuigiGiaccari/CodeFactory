const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const {launch,restoreWindow}=require("./restore-window.cjs");
const {png}=require("../../../tests/attachment-fixture.cjs");

async function verify(executablePath) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-queue-files-"));
  const workspace=path.join(root,"workspace"), receipt=path.join(workspace,"receipt.txt"), image=path.join(workspace,"swatch.png");
  const deliveries=[];
  let release,app;
  const server=http.createServer(async(req,res)=>{
    let raw=""; for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw), last=body.messages.at(-1).content;
    if (last==="Hold this request.") await new Promise(resolve=>{release=resolve;});
    if (JSON.stringify(last).includes("Inspect the receipt.")) {
      deliveries.push(last);
      if (deliveries.length===1) {res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({error:{message:"Fixture rejects this delivery once."}}));return;}
    }
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Sample complete."},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}}));
  });
  try {
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const desktop=path.join(root,"desktop"),profile=path.join(root,"provider.json");
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop)]);
    const receiptLines=["first outside","retained snapshot","last outside",
      ...Array.from({length:39},(_,i)=>"Receipt entry "+(i+4)+": reviewed")];
    await fs.writeFile(receipt,receiptLines.join("\r\n")+"\r\n");
    await fs.writeFile(image,png);
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
      models:[{id:"sample-vision",images:true},{id:"sample-text"}],profiles:[{id:"standard",pool:["sample-vision"],rules:[]}],defaultProfile:"standard"}));
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace}));
    const env={...process.env,CODEFACTORY_HOME:root,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    async function open() {
      app=await launch({executablePath,env});
      const page=await app.firstWindow();
      page.setDefaultTimeout(10000);
      await page.locator('#modelList [data-model="sample-vision"]').waitFor({state:"attached"});
      return page;
    }
    let page=await open();
    async function clickAfterRestore(button) {
      const native=await app.browserWindow(page);
      await restoreWindow(native);
      assert.ok(await native.evaluate(win=>win.isVisible()),"The queue window must be visible before clicking");
      await button.click();
    }
    async function choose(button,file) {
      await app.evaluate(({dialog},file)=>{
        const saved=dialog.showOpenDialog;
        dialog.showOpenDialog=async()=>{dialog.showOpenDialog=saved;return {canceled:!file,filePaths:file?[file]:[]};};
      },file);
      await button.click();
    }
    const prompt=()=>page.locator("#prompt"), row=()=>page.locator("#pendingTurns li").filter({hasText:"Inspect the receipt."});
    await prompt().fill("Hold this request.");
    await clickAfterRestore(page.locator("#send"));
    await page.locator("#queueTurn").waitFor();
    await prompt().fill("Inspect the receipt.");
    await page.locator("#attachToggle").click();
    await choose(page.locator("#queueWithFiles"),null);
    assert.equal(await row().count(),0);
    assert.equal(await prompt().inputValue(),"Inspect the receipt.");
    await page.locator("#attachToggle").click();
    await choose(page.locator("#queueWithFiles"),receipt);
    await row().getByText("1 file",{exact:true}).waitFor();
    const queued=page.locator("#pendingTurns li"), undo=page.locator("#undoFollowupRemoval");
    const later=queued.filter({hasText:"Review afterward."});
    await prompt().fill("Review afterward.");
    await page.locator("#queueTurn").click();
    await prompt().fill("Keep this draft separate.");
    await row().locator(".queue-summary").click();
    await row().getByRole("button",{name:"Remove follow-up"}).click();
    await undo.waitFor();
    assert.equal(await queued.count(),1);
    assert.doesNotMatch(await page.locator("#status").innerText(),/1 file attached/);
    await fs.writeFile(receipt,"different on disk");
    await undo.click();
    assert.equal(await page.locator("#followupQueueState").innerText(),"Paused");
    assert.equal(await prompt().inputValue(),"Keep this draft separate.");
    assert.deepEqual(await queued.locator(".queue-preview").allTextContents(),["Inspect the receipt.","Review afterward."]);
    await row().getByRole("button",{name:"1 file",exact:true}).click();
    await row().getByRole("button",{name:"Preview receipt.txt"}).click();
    await page.locator("#queuePreviewText").filter({hasText:"retained snapshot"}).waitFor();
    await page.locator("#queuePreviewDialog").getByRole("button",{name:"Close"}).click();
    await fs.writeFile(receipt,receiptLines.join("\r\n")+"\r\n");
    await later.locator(".queue-summary").click();
    await later.getByRole("button",{name:"Remove follow-up"}).click();
    await undo.press("Enter");
    assert.equal(await queued.last().locator(".queue-preview").innerText(),"Review afterward.");
    await later.getByRole("button",{name:"Remove follow-up"}).click();
    assert.equal(deliveries.length,0);
    console.log("Undo restored queue order and the original attachment, kept separate typing and paused automatic sending.");
    await row().locator(".queue-summary").click();
    assert.ok(await row().getByRole("button",{name:"Preview receipt.txt"}).isHidden());
    const attachToRow=()=>row().locator('[data-queue-action="attach-menu"]:enabled').press("Enter");
    await attachToRow();
    await choose(row().getByRole("button",{name:"Add image…"}),image);
    await row().getByText("2 files",{exact:true}).waitFor();
    const large=path.join(workspace,"release-notes.txt");
    const entries=Array.from({length:350},(_,i)=>i===320 ? "Approval received" : "Release entry "+(i+1)+" "+ "x".repeat(220));
    await fs.writeFile(large,entries.join("\n"));
    await attachToRow();
    await choose(row().getByRole("button",{name:"Add lines…"}),large);
    const paged=page.locator("#queueLineDialog");
    await paged.getByText("release-notes.txt · Showing lines 1–128",{exact:true}).waitFor();
    await paged.getByRole("button",{name:"Next lines"}).click();
    await paged.getByText("release-notes.txt · Showing lines 129–256",{exact:true}).waitFor();
    await paged.getByRole("button",{name:"Previous lines"}).click();
    await paged.getByText("release-notes.txt · Showing lines 1–128",{exact:true}).waitFor();
    const findNext=paged.getByRole("button",{name:"Find next"});
    await paged.getByRole("searchbox").fill("Release entry");
    for (let i=1;i<=51;i++) {
      await findNext.click();
      await paged.getByText(i+" of "+(i<=50 ? "50+" : "100+"),{exact:true}).waitFor();
    }
    assert.equal(await paged.getByLabel("First line").inputValue(),"51");
    await paged.getByRole("searchbox").fill("approval");
    await findNext.click();
    await paged.getByText("Selected line 321",{exact:true}).waitFor();
    assert.equal(await paged.getByLabel("Last line").inputValue(),"321");
    await paged.getByRole("button",{name:"Cancel"}).click();
    await row().getByText("2 files",{exact:true}).waitFor();
    await attachToRow();
    await choose(row().getByRole("button",{name:"Add lines…"}),receipt);
    const picker=page.locator("#queueLineDialog"), first=picker.getByLabel("First line"), last=picker.getByLabel("Last line");
    const source=picker.getByRole("textbox",{name:"Source lines"}), add=picker.getByRole("button",{name:"Add lines"});
    await picker.getByText("receipt.txt · 42 lines",{exact:true}).waitFor();
    assert.equal((await picker.locator("#queueLineNumbers").innerText()).split("\n").at(-1),"42");
    await last.fill("400");
    await picker.getByText("This file ends at line 42.").waitFor();
    assert.equal(await add.isDisabled(),true);
    assert.equal(await last.inputValue(),"400");
    const query=picker.getByRole("searchbox");
    await query.fill("SNAPSHOT");await query.press("Enter");
    await picker.getByText("1 of 1",{exact:true}).waitFor();
    assert.equal(await first.inputValue(),"2");assert.equal(await last.inputValue(),"2");
    // Extend the match through a newline using the native source control.
    await source.press("Shift+ArrowDown");
    await page.waitForFunction(()=>document.querySelector("#queueLineEnd").value==="3");
    await query.fill("retained snapshot");await query.press("Enter");
    await picker.getByText("Selected line 2",{exact:true}).waitFor();
    if (process.env.CODEFACTORY_QUEUE_LINES_EVIDENCE) {
      await fs.mkdir(process.env.CODEFACTORY_QUEUE_LINES_EVIDENCE,{recursive:true});
      for (const theme of ["dark","light"]) {
        await page.evaluate(theme=>window.codefactory.setTheme(theme),theme);
        await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
        await picker.screenshot({path:path.join(process.env.CODEFACTORY_QUEUE_LINES_EVIDENCE,"queue-lines-after-"+theme+".png")});
      }
    }
    // A real read failure must leave the same file and range ready for retry.
    await fs.rename(receipt,receipt+".parked");
    await add.click();
    await picker.locator("#queueLineStatus").filter({hasText:/regular workspace file|does not exist|not found|ENOENT/i}).waitFor();
    assert.equal(await first.inputValue(),"2");assert.equal(await last.inputValue(),"2");
    assert.doesNotMatch(await picker.locator("#queueLineStatus").innerText(),/Error invoking remote method/);
    await fs.rename(receipt+".parked",receipt);
    await add.click();
    await row().getByText("3 files",{exact:true}).waitFor();
    await row().getByRole("button",{name:"3 files",exact:true}).press("Space");
    await row().getByRole("button",{name:/^Remove (?!.*lines).*receipt\.txt/}).click();
    await row().getByText("2 files",{exact:true}).waitFor();
    await fs.writeFile(receipt,"replaced after queuing");
    await prompt().fill("Keep this draft separate.");
    assert.ok(release);release();release=undefined;
    const chat=await page.waitForFunction(()=>document.querySelector("#cancel").disabled && document.querySelector("#sessions").value);
    const savedId=await chat.jsonValue();
    await app.close();app=undefined;
    page=await open();
    // Model options load before the suspended queue and its separate draft.
    await page.waitForFunction(id=>document.querySelector("#sessions").value===id &&
      document.querySelector("#followupQueueState").textContent==="Paused" &&
      document.querySelector("#prompt").value==="Keep this draft separate.",savedId);
    await clickAfterRestore(row().locator(".queue-summary"));
    await row().getByRole("button",{name:"2 files",exact:true}).press("Enter");
    // Exercise a background transition after keyboard expansion, before the next click.
    const restored=await app.browserWindow(page);
    await restored.evaluate(win=>win.hide());
    await clickAfterRestore(row().getByRole("button",{name:/^Preview .*lines 2/}));
    await page.locator("#queuePreviewText").getByText("retained snapshot",{exact:true}).waitFor();
    await page.locator("#queuePreviewDialog").getByRole("button",{name:"Close"}).click();
    const markdown=path.join(workspace,"handoff.md"), rawMarkdown="# Handoff\n\n[A sample link](https://example.com)";
    await fs.writeFile(markdown,rawMarkdown);
    await attachToRow();
    await choose(row().getByRole("button",{name:"Add files…"}),markdown);
    await row().getByRole("button",{name:"Preview handoff.md"}).click();
    const preview=page.locator("#queuePreviewDialog");
    await preview.getByRole("heading",{name:"Handoff",exact:true}).waitFor();
    assert.equal(await preview.getByRole("link").count(),0);
    await preview.getByRole("button",{name:"Show Markdown source"}).click();
    assert.equal(await preview.locator("#queuePreviewText").innerText(),rawMarkdown);
    await preview.getByRole("button",{name:"Close"}).click();
    await row().getByRole("button",{name:"Remove handoff.md"}).click();
    await row().getByRole("button",{name:"Preview swatch.png"}).click();
    await page.waitForFunction(()=>document.querySelector("#queuePreviewImage").naturalWidth===2);
    await page.locator("#queuePreviewDialog").getByRole("button",{name:"Close"}).click();
    if (process.env.CODEFACTORY_QUEUE_EVIDENCE) {
      await fs.mkdir(process.env.CODEFACTORY_QUEUE_EVIDENCE,{recursive:true});
      for (const theme of ["dark","light"]) {
        await page.evaluate(theme=>window.codefactory.setTheme(theme),theme);
        await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
        await page.locator("#composer").screenshot({path:path.join(process.env.CODEFACTORY_QUEUE_EVIDENCE,"queue-"+theme+".png")});
      }
    }
    async function edit(text) {
      await row().getByRole("button",{name:"Edit",exact:true}).click();
      await row().getByRole("textbox").fill(text);await row().getByRole("button",{name:"Save",exact:true}).click();
    }
    await edit("/model sample-text Inspect the receipt.");
    await row().getByRole("button",{name:"Send next"}).click();
    await row().locator(".queue-problem").filter({hasText:/image/i}).waitFor();
    assert.equal(deliveries.length,0);
    await edit("Inspect the receipt.");
    const snapshotId=await page.evaluate(()=>{
      const saved=Object.keys(localStorage).filter(key=>key.endsWith(".pending")).map(key=>JSON.parse(localStorage[key])).flat();
      return saved.find(item=>item.text==="Inspect the receipt.").attachments.find(ref=>ref.kind==="image").id;
    });
    const payload=path.join(root,(await fs.readdir(root,{recursive:true})).find(file=>path.basename(file)===snapshotId));
    const bytes=await fs.readFile(payload);
    await fs.writeFile(payload,"damaged snapshot");
    await row().getByRole("button",{name:"Send next"}).click();
    await row().locator(".queue-problem").filter({hasText:"A queued attachment is unavailable"}).waitFor();
    assert.equal(deliveries.length,0);
    await fs.writeFile(payload,bytes);
    await row().getByRole("button",{name:"Send next"}).click();
    await row().locator(".queue-problem").filter({hasText:/Fixture rejects|400/i}).waitFor();
    await row().getByRole("button",{name:"Send next"}).click();
    await page.waitForFunction(()=>!document.querySelector("#pendingTurns li") && document.querySelector("#cancel").disabled);
    assert.equal(deliveries.length,2);
    assert.deepEqual(deliveries[0],deliveries[1]);
    const delivered=deliveries[1];
    assert.match(delivered[0].text,/retained snapshot/);
    assert.doesNotMatch(delivered[0].text,/outside|replaced after queuing|Keep this draft/);
    assert.equal(delivered[1].image_url.url,"data:image/png;base64,"+png.toString("base64"));
    assert.equal(await prompt().inputValue(),"Keep this draft separate.");
    await require("./queued-tab-lifecycle.cjs")({app,page,root,receipt,choose,finishTurn:()=>{
      assert.ok(release);release();release=undefined;
    }});
    console.log("PASS queued text, image and selected-line attachments, cancel, removal, restart, preview and isolated dispatch");
  } finally {
    release?.();
    if (app) await app.close();
    server.closeAllConnections();server.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
}
module.exports=verify;
if (require.main===module) verify(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
