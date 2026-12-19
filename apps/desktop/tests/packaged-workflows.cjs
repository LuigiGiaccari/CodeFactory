const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { once } = require("node:events");
const { promisify } = require("node:util");
const { _electron } = require(process.env.CODEFACTORY_PLAYWRIGHT || "playwright");
const exec = promisify(execFile);

const sampleText = "Forecast < target & within tolerance.\n";
const model = "example-test-model";

function provider() {
  const calls = [];
  let failed = false;
  const server = http.createServer(async (req, res) => {
    try {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      calls.push(body);
      const last = body.messages.at(-1);
      const prompt = body.messages.filter(message => message.role === "user").at(-1).content;
      if (prompt === "temporary error" && !failed) {
        failed = true;
        res.writeHead(503).end();
        return;
      }
      let message;
      if (last.role === "tool") {
        message = {role:"assistant",content:last.content};
      } else if (prompt.startsWith("propose ")) {
        const name = prompt.slice(8);
        const arg = {path:name,content:sampleText};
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
  return {server,calls};
}

async function queueApproval(app, choices) {
  await app.evaluate(({dialog},labels)=>{
    const original=dialog.showMessageBox;
    dialog.showMessageBox=async (_owner,options)=>{
      const expected=labels.shift();
      const index=options.buttons.indexOf(expected);
      if (index<0 || options.type!=="question" || options.defaultId!==0 || options.cancelId!==0) throw Error("Unexpected approval choices");
      if (!labels.length) dialog.showMessageBox=original;
      return {response:index,checkboxChecked:false};
    };
  },choices);
}

async function send(page,text) {
  await page.locator("#prompt").fill(text);
  await page.locator("#send").click();
}
async function waitIdle(page) {
  await page.waitForFunction(()=>!document.querySelector("#send").disabled);
}

// The OS dialogs receive explicit fixture choices. Rendering the actual review
// window, executing tools and reading/writing the workspace still run end to end.
async function selectPath(app,page,button,candidate) {
  await app.evaluate(({dialog},value)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{
      dialog.showOpenDialog=original;
      return {canceled:!value,filePaths:value?[value]:[]};
    };
  },candidate);
  await page.locator(button).click();
}
async function main() {
  const exe=path.resolve(process.argv[2]);
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-ui-"));
  const one=path.join(home,"alpha"), two=path.join(home,"beta");
  const {server,calls}=provider();
  let app;
  const passed=[];
  const pass=name=>{passed.push(name);console.log("PASS "+name);};
  try {
    await Promise.all([one,two,path.join(home,"desktop")].map(dir=>fs.mkdir(dir)));
    const settings=path.join(home,"desktop","settings.json");
    await fs.writeFile(settings,JSON.stringify({workspace:one}));
    server.listen(0,"127.0.0.1"); await once(server,"listening");
    const profile=path.join(home,"profile.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},models:[{id:model}],profiles:[{id:"default",pool:[model],rules:[]}],defaultProfile:"default"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:path.join(home,"missing.json")};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await _electron.launch({executablePath:exe,env,timeout:30000});
    let page=await app.firstWindow();
    page.on("pageerror",error=>console.error("Renderer failure:",error.message));
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Choose profile"));
    await page.locator("#theme").waitFor();
    assert.equal(await page.locator("#theme").inputValue(),"dark");
    assert.equal(await app.evaluate(({nativeTheme})=>nativeTheme.themeSource),"dark");
    assert.equal(await page.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(23, 27, 32)");
    assert.equal(await page.locator("#prompt").evaluate(node=>getComputedStyle(node).color),"rgb(230, 237, 242)");
    await selectPath(app,page,"#setup",profile);
    await page.locator("#models option[value="+model+"]").waitFor({state:"attached"});
    assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).profile,profile);
    pass("Missing profile resolved with the profile picker");
    if(process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"desktop-dark-preview.png")});
    }
    await page.locator("#theme").selectOption("light");
    await page.waitForFunction(()=>matchMedia("(prefers-color-scheme: light)").matches && !document.querySelector("#theme").disabled);
    assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).theme,"light");
    await app.close();
    app=await _electron.launch({executablePath:exe,env,timeout:30000});
    page=await app.firstWindow();
    await page.waitForFunction(()=>document.querySelector("#theme")?.value==="light");
    assert.equal(await app.evaluate(({nativeTheme})=>nativeTheme.themeSource),"light");
    assert.equal(await page.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(247, 249, 250)");
    if(process.env.CODEFACTORY_QA_SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"desktop-light.png")});
    await page.locator("#theme").selectOption("dark");
    await page.waitForFunction(()=>matchMedia("(prefers-color-scheme: dark)").matches && !document.querySelector("#theme").disabled);
    assert.equal(JSON.parse(await fs.readFile(settings,"utf8")).theme,"dark");
    pass("Fresh native and rendered windows are dark, light choice survives restart, and dark can be restored");

    const attached=path.join(one,"input.txt");
    await fs.writeFile(attached,"Attachment sample");
    await selectPath(app,page,"#attach",attached);
    await page.getByText("input.txt",{exact:true}).waitFor();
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

    const denied=path.join(one,"existing.txt"); await fs.writeFile(denied,"Original text");
    await queueApproval(app,["Decline"]);
    await send(page,"propose existing.txt");
    await waitIdle(page);
    assert.equal(await fs.readFile(denied,"utf8"),"Original text");
    pass("Declining the approval preserves the existing file");

    await queueApproval(app,["View proposed contents","Apply"]);
    const nextWindow=app.waitForEvent("window",{timeout:30000});
    await send(page,"propose new.txt");
    const preview=await nextWindow;
    await preview.waitForFunction(expected=>document.querySelector("pre")?.textContent===expected,sampleText);
    assert.equal(await preview.locator("body").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(23, 27, 32)");
    assert.equal(await fs.access(path.join(one,"new.txt")).then(()=>true,()=>false),false);
    await preview.close();
    await waitIdle(page);
    assert.equal(await fs.readFile(path.join(one,"new.txt"),"utf8"),sampleText);
    pass("Preview preserves proposed contents and writes only after Apply");

    await queueApproval(app,["View proposed contents","Apply"]);
    const finalReview=app.waitForEvent("window",{timeout:30000});
    await send(page,"propose existing.txt");
    const replace=await finalReview;
    await replace.waitForFunction(expected=>document.querySelector("pre")?.textContent===expected,sampleText);
    await fs.writeFile(denied,"Changed while reviewing");
    await replace.close(); await waitIdle(page);
    assert.equal(await fs.readFile(denied,"utf8"),"Changed while reviewing");
    assert.ok(calls.at(-1).messages.at(-1).content.includes("changed during approval"));
    pass("A concurrent workspace edit survives confirmation of a stale preview");

    await send(page,"temporary error");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("503"));
    await waitIdle(page);
    const failedId=await page.locator("#sessions").inputValue();
    assert.ok(failedId);
    await send(page,"continue after error");
    await waitIdle(page);
    assert.equal(await page.locator("#sessions").inputValue(),failedId);
    assert.equal(calls.at(-1).messages.at(-1).content,"continue after error");
    pass("Provider failure preserves the session for retry");

    await page.locator("#prompt").fill("Draft from first workspace");
    await selectPath(app,page,"#chooseWorkspace",two);
    await page.getByText("beta",{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#sessions").options.length===1);
    assert.equal(await page.locator("#prompt").inputValue(),"");
    await page.locator("#prompt").fill("Second workspace draft");
    await selectPath(app,page,"#chooseWorkspace",one);
    await page.getByText("alpha",{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#sessions").options.length===2);
    assert.equal(await page.locator("#prompt").inputValue(),"Draft from first workspace");
    assert.equal(await page.locator("#sessions option").nth(1).getAttribute("value"),failedId);
    pass("Workspace switching isolates drafts and history");

    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].minimize());
    await exec(exe,[],{env,timeout:20000,windowsHide:true});
    const deadline=Date.now()+5000;
    while(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,80));
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()),false);
    assert.equal(await page.locator("#prompt").inputValue(),"Draft from first workspace");
    pass("Launching a second instance restores the minimized chat with its draft intact");
    if(process.env.CODEFACTORY_QA_RECEIPT) await fs.writeFile(process.env.CODEFACTORY_QA_RECEIPT,JSON.stringify({passed},null,2));
  } finally {
    if(app) await app.close();
    server.closeAllConnections();server.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
}
module.exports = main;
if (require.main === module) main().catch(error=>{console.error(error.stack || error.message);process.exitCode=1;});
