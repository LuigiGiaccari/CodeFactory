const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const {png}=require("../../../tests/attachment-fixture.cjs");
const launchCandidate=require("./launch-candidate.cjs");

module.exports=async function verifyRetryAttachments(executablePath) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-attachment-retry-"));
  const workspace=path.join(root,"Workshop"), home=path.join(root,"profile");
  const profile=path.join(home,"fixture.json"), settings=path.join(home,"desktop","settings.json");
  const original=path.join(workspace,"report.txt"), image=path.join(workspace,"photo.png");
  const later=path.join(workspace,"second.txt");
  const firstText="Review the first report.", retryText="Revised report request.";
  const finalText="Try once more.", newer="A separate unsent draft.";
  const calls=[];
  const server=http.createServer(async(req,res)=>{
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    const content=body.messages.filter(message=>message.role==="user").at(-1)?.content;
    calls.push(content);
    const text=JSON.stringify(content);
    if (text.includes(firstText) || text.includes(retryText)) {res.writeHead(503).end();return;}
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Revised request accepted."},finish_reason:"stop"}]}));
  });
  let app,page;
  const launch=async()=>{
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    page=await app.firstWindow();
    await page.locator("#modelList [data-model=fixture]").waitFor({state:"attached"});
    await page.waitForFunction(()=>!document.querySelector("#send").disabled);
  };
  const attach=async(...files)=>{
    await app.evaluate(({dialog},files)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:files};
      };
    },files);
    await page.locator("#attachToggle").click();
    await page.locator("#attach").click();
    for (const file of files) await page.getByRole("button",{name:"Preview "+path.basename(file),exact:true}).waitFor();
  };
  const failed=async()=>{
    await page.locator("#status").filter({hasText:"503"}).waitFor();
    await page.waitForFunction(()=>!document.querySelector("#send").disabled);
  };
  try {
    await fs.mkdir(path.dirname(settings),{recursive:true});
    await fs.mkdir(workspace);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    await fs.writeFile(settings,JSON.stringify({workspace}));
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
      models:[{id:"fixture",images:true,priceTier:"free"}],profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    await fs.writeFile(original,"Original staged bytes.");
    await fs.writeFile(image,png);
    await fs.writeFile(later,"Only for the newer draft.");
    await launch();
    await attach(original,image);
    await page.locator("#prompt").fill(firstText);
    await page.locator("#send").click();
    await failed();
    await fs.writeFile(original,"Changed on disk since submission.");
    await page.locator("#prompt").fill(newer+" @secon");
    await page.locator("#mentionOptions [role=option]").filter({hasText:"second.txt"}).first().click();
    await page.getByRole("button",{name:"3 files",exact:true}).click();
    await page.getByRole("button",{name:"Preview second.txt",exact:true}).waitFor();
    const paste=Array.from({length:10},(_,i)=>"Second draft line "+(i+1)).join("\r\n");
    await page.locator("#prompt").evaluate((field,text)=>{
      field.setSelectionRange(field.value.length,field.value.length);
      const data=new DataTransfer();
      data.setData("text/plain",text);
      field.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    },paste);
    await page.locator("#pastedText summary").waitFor();
    const display=await page.locator("#prompt").inputValue();
    await app.close();
    app=undefined;
    await launch();
    const retry=page.getByRole("button",{name:"Edit and retry",exact:true});
    await retry.click();
    const list=page.locator("#retryAttachments li");
    assert.deepEqual(await list.allTextContents(),["report.txt","photo.png"]);
    await page.locator("#retryText").fill(retryText);
    await page.locator("#sendRetry").click();
    await failed();
    const repeated=calls.findLast(content=>JSON.stringify(content).includes(retryText));
    assert.match(JSON.stringify(repeated),/Original staged bytes/);
    assert.equal(repeated.find(part=>part.type==="image_url").image_url.url,"data:image/png;base64,"+png.toString("base64"));
    assert.doesNotMatch(JSON.stringify(repeated),/Only for the newer draft|Changed on disk/);
    assert.equal(await page.locator("#prompt").inputValue(),display);
    await page.getByRole("button",{name:"3 files · 1 excerpt",exact:true}).click();
    await page.getByRole("button",{name:"Remove photo.png",exact:true}).click();
    await retry.click();
    await page.getByText("photo.png · unavailable",{exact:true}).waitFor();
    assert.ok(await page.locator("#sendRetry").isDisabled());
    await page.getByLabel("Send without unavailable attachments").check();
    await page.locator("#retryText").fill(finalText);
    await page.locator("#sendRetry").click();
    await page.locator("#chat").getByText("Revised request accepted.",{exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector("#send").disabled);
    assert.match(calls.at(-1),/Original staged bytes/);
    assert.doesNotMatch(calls.at(-1),/Only for the newer draft|Changed on disk/);
    assert.equal(await page.locator("#prompt").inputValue(),display);
    await page.locator("#pastedText summary").waitFor();
    await page.getByRole("button",{name:"Preview second.txt",exact:true}).waitFor();
    assert.ok(await page.getByRole("button",{name:"Preview report.txt",exact:true}).isHidden());
    await page.locator("#send").click();
    await page.waitForFunction(()=>!document.querySelector("#send").disabled);
    const next=calls.findLast(content=>JSON.stringify(content).includes(newer));
    assert.ok(next.includes("@second.txt"));
    assert.ok(next.includes(paste));
    assert.match(next,/Only for the newer draft/);
    assert.doesNotMatch(next,/Original staged bytes|Changed on disk|report\.txt|photo\.png/);
    console.log("Retry restored original text and image snapshots after restart, required explicit omission of a missing attachment, and consumed only the retried snapshots. The next send carried only the newer draft and its own file.");
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};
if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
