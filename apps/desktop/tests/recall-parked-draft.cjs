const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const launchCandidate=require("./launch-candidate.cjs");
const {openTab}=require("./conversation-tab.cjs");

module.exports=async function verifyParkedDraft(executablePath) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-parked-draft-"));
  const workspace=path.join(root,"Reports"),home=path.join(root,"profile");
  const profile=path.join(home,"provider.json"),desktop=path.join(home,"desktop");
  const history="Summarize the north report.",draft="Review the south budget tomorrow.";
  const file="south-budget.txt",bytes="South budget: 240 fixture credits.";
  const paste=Array.from({length:12},(_,i)=>"Budget detail "+(i+1)).join("\r\n");
  const pasteDetails=field=>field.evaluate((input,text)=>{
    const data=new DataTransfer();
    data.setData("text/plain",text);
    input.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  },paste);
  let app,fail=false;
  const calls=[];
  const server=http.createServer(async(req,res)=>{
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const request=JSON.parse(raw);
    const content=request.messages.filter(item=>item.role==="user").at(-1)?.content;
    calls.push(content);
    if (fail && content===history) {res.writeHead(503).end();return;}
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Report reviewed."},finish_reason:"stop"}]}));
  });
  const idle=page=>page.waitForFunction(()=>!document.getElementById("send").disabled);
  const recall=async(page,expected)=>{
    const field=page.locator("#prompt");
    await field.focus();
    await field.evaluate(input=>input.setSelectionRange(0,0));
    await field.press("ArrowUp");
    await page.waitForFunction(value=>document.getElementById("prompt").value===value,expected);
  };
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(desktop,{recursive:true})]);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({workspace}));
    await fs.writeFile(path.join(workspace,file),bytes);
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"standard",pool:["fixture"],rules:[]}],defaultProfile:"standard"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow(),prompt=page.locator("#prompt");
    await page.locator("#modelList [data-model=fixture]").waitFor({state:"attached"});
    await prompt.fill(history);
    await page.locator("#send").click();
    await page.locator("#chat").getByText("Report reviewed.",{exact:true}).waitFor();
    await idle(page);
    await prompt.fill(draft+" @south");
    await page.locator("#mentionOptions [role=option]").filter({hasText:file}).first().click();
    const chip=page.getByRole("button",{name:"Preview "+file,exact:true});
    await chip.waitFor();
    await pasteDetails(prompt);
    const folded=page.locator("#pastedText summary");
    await folded.waitFor();
    const parked=await prompt.inputValue();
    await recall(page,history);
    const evidence=process.env.CODEFACTORY_QA_SCREENSHOT_DIR;
    if (evidence) {
      await fs.mkdir(evidence,{recursive:true});
      for (const theme of ["dark","light"]) {
        await page.evaluate(theme=>window.codefactory.setTheme(theme),theme);
        await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
        await page.locator("#composer").screenshot({path:path.join(evidence,"recall-"+theme+".png")});
      }
    }
    assert.ok(await chip.isHidden());
    await page.getByText("Your draft keeps "+file+".",{exact:true}).waitFor();
    await page.keyboard.press("Control+Shift+p");
    await page.locator("#commandInput").fill("attach files");
    assert.equal(await page.locator("#command-attach").getAttribute("aria-disabled"),"true");
    await page.locator("#commandPalette").getByText("Return to your draft to attach files.",{exact:true}).waitFor();
    await page.locator("#commandInput").press("Escape");
    await prompt.evaluate(field=>{
      const data=new DataTransfer();
      data.items.add(new File(["fixture"],"clipboard.png",{type:"image/png"}));
      field.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    });
    await page.locator("#status").filter({hasText:"Return to your draft to attach images."}).waitFor();
    await page.getByRole("button",{name:"Return to draft"}).click();
    assert.equal(await prompt.inputValue(),parked);
    await folded.waitFor();
    await chip.waitFor();
    await recall(page,history);
    fail=true;
    await page.locator("#send").click();
    await page.locator("#status").filter({hasText:"503"}).waitFor();
    assert.equal(calls.findLast(content=>typeof content==="string" && content.startsWith(history)),history);
    assert.equal(await prompt.inputValue(),parked);
    await chip.waitFor();
    await page.getByRole("button",{name:"Edit and retry",exact:true}).click();
    await page.getByText("The failed message had no attachments.",{exact:true}).waitFor();
    fail=false;
    const revised=history+" Include totals.";
    await page.locator("#retryText").fill(revised);
    await page.locator("#sendRetry").click();
    await idle(page);
    assert.equal(calls.findLast(content=>typeof content==="string" && content.startsWith(revised)),revised);
    assert.equal(await prompt.inputValue(),parked);
    await folded.waitFor();
    await page.locator("#send").click();
    await idle(page);
    const sent=calls.findLast(content=>typeof content==="string" && content.startsWith(draft));
    for (const part of [draft,"@"+file,bytes,paste]) assert.ok(sent?.includes(part),"Parked draft includes "+part);
    await chip.waitFor({state:"hidden"});
    const peer=await openTab(app,()=>page.locator("#newConversationTab").click());
    const peerPrompt=peer.locator("#prompt");
    await peerPrompt.fill("Earlier tab question.");
    await peer.locator("#send").click();
    await peer.locator("#chat").getByText("Report reviewed.",{exact:true}).waitFor();
    await idle(peer);
    await peerPrompt.fill("My tab draft.");
    await recall(peer,"Earlier tab question.");
    await peerPrompt.fill("Revised tab question.");
    await peer.locator("#send").click();
    await idle(peer);
    assert.equal(await peerPrompt.inputValue(),"My tab draft.");
    assert.ok(calls.includes("Revised tab question."));
    const sessionId=await peer.locator("#sessions").inputValue();
    await recall(peer,"Revised tab question.");
    await peerPrompt.press("End");
    await peer.keyboard.type(" Include details.");
    await pasteDetails(peerPrompt);
    const temporary=await peerPrompt.inputValue();
    const peerFold=peer.locator("#pastedText summary"),revert=peer.locator("#revertRecalledPrompt");
    await peerFold.waitFor({timeout:5000});
    await revert.waitFor({timeout:5000});
    await peerPrompt.press("Control+Home");
    await peerPrompt.press("ArrowUp");
    assert.equal(await peerPrompt.inputValue(),"Earlier tab question.");
    assert.ok(await peerFold.isHidden());
    assert.ok(await revert.isHidden());
    await peerPrompt.press("ArrowDown");
    assert.equal(await peerPrompt.inputValue(),temporary);
    assert.equal(await peerPrompt.evaluate(el=>el.selectionStart),0);
    await peerFold.waitFor({timeout:5000});
    await revert.click();
    assert.equal(await peerPrompt.inputValue(),"Revised tab question.");
    assert.ok(await peerFold.isHidden());
    assert.ok(await peerPrompt.evaluate(el=>el===document.activeElement));
    await peerPrompt.fill("");
    await peer.getByRole("button",{name:"Close conversation tab",exact:true}).click();
    const save=peer.getByRole("button",{name:"Save draft and close"});
    await save.waitFor({timeout:4000});
    await Promise.all([peer.waitForEvent("close"),save.click()]);
    await page.locator('#sideSessionList button[data-session-id="'+sessionId+'"]').click();
    await page.waitForFunction(()=>document.getElementById("prompt").value==="My tab draft.");
    console.log("Recalled text sent without the parked file. Return, failed send and retry preserved the draft, folded paste and mention. A secondary tab restored its draft after an edited recall.");
  } finally {
    if (app) await app.close();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
