const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const launchCandidate=require("./launch-candidate.cjs");
const captureCopy=require("./capture-copy.cjs");
const {openTab,clickAndWaitForTabClose}=require("./conversation-tab.cjs");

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
    const sendFill=()=>page.locator("#send").evaluate(button=>getComputedStyle(button).backgroundColor);
    const insertFill=()=>page.locator("#insertRecalledPrompt").evaluate(button=>getComputedStyle(button).backgroundColor);
    assert.notEqual(await sendFill(),await insertFill(),"Insert and Send must have different emphasis during recall");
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
    const primary=await insertFill();
    await page.getByRole("button",{name:"Return to draft"}).click();
    assert.equal(await sendFill(),primary,"Returning to the draft restores Send as the primary action");
    assert.equal(await prompt.inputValue(),parked);
    await folded.waitFor();
    await chip.waitFor();
    const insert=page.locator("#promptRecall").getByRole("button",{name:"Insert into draft",exact:true});
    const edited=history+" Include only the estimates.";
    await recall(page,history);
    await prompt.fill(edited);
    await page.locator(".recall-heading #promptRecallEdited").waitFor();
    await page.locator("#openPromptHistory").click();
    const historyQuery=page.locator("#historyQuery");
    assert.ok(await page.locator("#resetHistorySearch").isHidden());
    await page.locator("#historyMatch").click();
    await page.locator("#historyWhole").check();
    assert.match(await page.locator("#historyMatch").textContent(),/\(1\)/);
    await page.locator("#historyWhole").uncheck();
    await page.locator("#historyMatch").click();
    await historyQuery.fill("only the estimates");
    await page.locator("#historyMatches [role=option]").filter({hasText:"Edited"}).waitFor();
    const historyDialog=page.locator("#promptHistoryDialog");
    await historyDialog.getByRole("button",{name:"Resume unsent edit",exact:true}).hover();
    await historyDialog.locator("#historyEditNote").filter({hasText:"Resumes your unsent edit. Return to draft"}).waitFor();
    await historyDialog.getByRole("button",{name:"Insert at cursor",exact:true}).hover();
    await historyDialog.locator("#historyInsertNote").filter({hasText:"without sending or replacing files"}).waitFor();
    assert.ok(await page.locator("#historyMatches").evaluate(list=>{
      const selected=list.querySelector("[aria-selected=true]");
      const box=selected.getBoundingClientRect(), viewport=list.getBoundingClientRect();
      return box.top>=viewport.top-1 && box.bottom<=viewport.bottom+1 &&
        selected.scrollWidth<=selected.clientWidth && getComputedStyle(selected.querySelector("span")).whiteSpace!=="nowrap";
    }),"The focused prompt is fully visible and can wrap");
    assert.equal(await page.locator("#historyPreview").textContent(),edited);
    await page.locator("#showExchange").click();
    await page.locator("#exchangeReply").getByText("Report reviewed.",{exact:true}).waitFor();
    assert.ok(await historyDialog.getByRole("button",{name:"Copy prompt",exact:true}).isVisible());
    assert.ok(await historyDialog.getByRole("button",{name:"Copy Markdown",exact:true}).isVisible());
    const back=page.getByRole("button",{name:"Back to history",exact:true});
    assert.ok(await back.evaluate(button=>button===document.activeElement && button.parentElement.contains(document.getElementById("historyHeading"))));
    assert.equal(await page.locator("#historyHeading").textContent(),"Original exchange");
    assert.match(await page.locator("#exchangeTurn").textContent(),/^Turn \d+$/);
    assert.ok(await page.locator("#promptHistoryDialog .checkout-heading #exchangeInChat").isVisible());
    assert.equal(await page.locator("#exchangePrompt").textContent(),history);
    assert.ok(await page.getByRole("button",{name:"Quote prompt",exact:true}).isVisible());
    assert.ok(await page.locator("#exchangeCopyPrompt, #exchangeCopy").evaluateAll(buttons=>{
      const [question,reply]=buttons.map(button=>button.getBoundingClientRect());
      return buttons.length===2 && buttons.every(button=>button.querySelector('use[href="#cf-icon-copy"]')) &&
        question.height===reply.height && question.right===reply.right;
    }),"The two copy controls align and use the same icon");
    assert.equal(await captureCopy(app,async()=>{
      await page.locator("#exchangeCopyPrompt").click();
      await page.locator("#exchangeCopyPrompt").filter({hasText:"Copied"}).waitFor();
    }),history);
    assert.ok(await page.locator("#exchangeQuote").evaluate(button=>{
      const bounds=id=>document.getElementById(id).getBoundingClientRect();
      const rect=button.getBoundingClientRect();
      return rect.top>=bounds("exchangeContent").bottom && rect.bottom<=bounds("promptHistoryDialog").bottom &&
        bounds("exchangeCopy").bottom<=bounds("exchangeReply").top;
    }));
    await page.keyboard.press("Escape");
    await historyQuery.waitFor();
    assert.equal(await historyQuery.inputValue(),"only the estimates");
    assert.equal(await page.locator("#historyPreview").textContent(),edited);
    const scope=page.locator("#historyScope");
    const turnLabel=await page.locator("#historyMatches small").first().innerText();
    await scope.selectOption("both");
    await historyQuery.fill("report");
    await page.locator("#historyMatches [role=option]").filter({has:page.locator("mark").nth(1)}).first().waitFor();
    assert.equal(await page.locator("#historyMatches small").first().innerText(),turnLabel);
    await scope.selectOption("replies");
    await historyQuery.fill("Report reviewed.");
    await page.locator("#historyMatches mark").filter({hasText:"Report reviewed."}).first().waitFor();
    await page.locator("#historyMatches .history-origin").filter({hasText:history}).first().waitFor();
    await historyQuery.press("Enter");
    await page.locator("#exchangeReply mark").filter({hasText:"Report reviewed."}).waitFor();
    assert.ok(await page.locator("#exchangeHits").isHidden());
    assert.equal(await captureCopy(app,async()=>{
      await page.locator("#exchangeCopy").click();
      await page.locator("#exchangeCopy").filter({hasText:"Copied"}).waitFor();
    }),"Report reviewed.");
    await page.locator("#exchangeInChat").click();
    await page.locator("#chat article.history-target").waitFor();
    await page.locator("#returnToHistory").click();
    await page.locator("#exchangeReply mark").filter({hasText:"Report reviewed."}).waitFor();
    assert.equal(await prompt.inputValue(),edited);
    await page.keyboard.press("Escape");
    await historyQuery.waitFor();
    await page.locator("#historyMatches [role=option]").first().dblclick();
    await page.locator("#exchangeReply mark").filter({hasText:"Report reviewed."}).waitFor();
    await page.keyboard.press("Escape");
    await historyQuery.waitFor();
    assert.match(await page.locator("#historyPreview").textContent(),/Report reviewed\./);
    assert.equal(await page.locator("#historyInsert").innerText(),"Insert reply");
    const expand=page.locator("#historyExpand");
    assert.match(await page.locator("#quoteBoth").textContent(),/Quote both/);
    assert.equal(await expand.getAttribute("aria-label"),"Expand preview");
    assert.ok(await expand.evaluate(el=>el.previousElementSibling.id==="historyPreview"));
    await expand.click();
    assert.match(await expand.getAttribute("aria-label"),/Collapse preview/);
    assert.ok(await page.locator("#historyMatches").isHidden());
    assert.match(await page.locator("#historyPreview").textContent(),/Report reviewed\./);
    await expand.click();
    assert.equal(await page.locator("#historyMatches small").first().innerText(),turnLabel);
    await page.locator("#historySource").selectOption("sent");
    assert.ok(await page.locator("#editSentWording").isVisible());
    assert.equal(await page.locator("#historyPreview").textContent(),history);
    await page.locator("#historySource").selectOption("edit");
    assert.equal(await page.locator("#historyPreview").textContent(),edited);
    await scope.selectOption("prompts");
    await historyQuery.fill("not in these prompts");
    assert.ok(await page.locator("#historyInsert").isDisabled());
    assert.ok(await page.locator("#showExchange").isDisabled());
    await historyQuery.press("Escape");
    await page.locator("#promptHistoryDialog").waitFor({state:"hidden"});
    assert.equal(await prompt.inputValue(),edited);
    await insert.focus();
    await insert.press("Enter");
    assert.equal(await prompt.inputValue(),edited+"\n"+parked);
    const confirmation=page.locator(".recall-confirmation");
    await confirmation.getByText("Inserted into draft.",{exact:true}).waitFor();
    assert.ok(await confirmation.getByRole("button",{name:"Undo insertion"}).isVisible());
    assert.ok(await page.locator("#mentionAttachmentChoice").isHidden());
    await folded.waitFor();
    await chip.waitFor();
    await prompt.press("Control+z");
    assert.ok(await confirmation.isHidden());
    assert.equal(await prompt.inputValue(),parked);
    assert.equal(await prompt.evaluate(el=>el.selectionStart),0);
    // Keep an @mention intact even when the saved cursor fell inside it.
    const at=parked.indexOf("@south")+2;
    await prompt.evaluate((el,at)=>el.setSelectionRange(at,at),at);
    await prompt.press("ArrowUp");
    await insert.waitFor();
    await insert.click();
    assert.ok((await prompt.inputValue()).includes("@"+file+"\n"+history));
    assert.ok(await page.locator("#mentionAttachmentChoice").isHidden());
    await page.locator("#undoRecallInsert").click();
    assert.equal(await prompt.inputValue(),parked);
    assert.equal(await prompt.evaluate(el=>el.selectionStart),at);
    await folded.waitFor();
    await chip.waitFor();
    assert.equal(calls.length,1,"Inserting and undoing recalled text sent no requests");
    await page.locator("#writingTools").click();
    await page.locator("#browsePrompts").click();
    await historyQuery.fill("NORTH");
    await page.locator("#historyMatches [role=option]").filter({hasText:history}).waitFor();
    const original=await page.evaluate(()=>[innerWidth,innerHeight]);
    const resize=async size=>{
      await app.evaluate(({BrowserWindow},s)=>BrowserWindow.getAllWindows()[0].setContentSize(...s),size);
      await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,size);
    };
    try {
      await resize([520,590]);
      assert.ok(await page.locator("#historyPreview").isHidden());
      assert.ok(await page.locator("#historyQuote").isHidden());
      assert.ok(await page.locator(".history-actions button:visible").evaluateAll(buttons=>{
        const boxes=buttons.map(button=>button.getBoundingClientRect());
        return boxes.length===3 && boxes.every(box=>Math.abs(box.y-boxes[0].y)<1) &&
          Math.abs(boxes[0].left-buttons[0].parentElement.getBoundingClientRect().left)<1 &&
          Math.abs(boxes.at(-1).right-buttons[0].parentElement.getBoundingClientRect().right)<1;
      }));
    } finally { await resize(original); }
    await historyQuery.press("Control+Enter");
    assert.ok((await prompt.inputValue()).includes(history));
    await page.locator("#undoRecallInsert").click();
    assert.equal(await prompt.inputValue(),parked);
    await folded.waitFor();
    await chip.waitFor();
    assert.equal(calls.length,1);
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
    const save=peer.getByRole("button",{name:"Save drafts and close",exact:true});
    await save.waitFor({timeout:4000});
    assert.match(await peer.locator("#closeConversationTabHeading").textContent(),/1 unsent prompt edit and 1 private draft/);
    await clickAndWaitForTabClose(peer,save);
    await page.locator('#sideSessionList button[data-session-id="'+sessionId+'"]').click();
    await page.waitForFunction(()=>document.getElementById("prompt").value==="My tab draft.");
    await page.locator("#resumeRecall").click();
    assert.equal(await prompt.inputValue(),"","The cleared history edit remains separate from the parked draft");
    await page.locator("#restoreRecalledDraft").click();
    assert.equal(await prompt.inputValue(),"My tab draft.");
    await page.locator("#resumeRecall").click();
    await prompt.fill("Review the supervisor note.");
    await page.locator("#restoreRecalledDraft").click();
    await page.locator("#new").click();
    await page.waitForFunction(()=>!document.getElementById("sessions").value && !document.getElementById("prompt").readOnly);
    await page.locator("#draftsToggle").click();
    await page.locator("#draftsQuery").fill("supervisor note");
    await page.locator("#draftsList .draft-preview").click();
    // Deliver the host's switch result before its ready message, even on a fast machine.
    const releaseReady=await app.evaluateHandle(({BrowserWindow},id)=>{
      const contents=BrowserWindow.getAllWindows()[0].webContents, send=contents.send;
      const queued=[];
      contents.send=function(channel,message,...args) {
        if (channel==="codefactory:response" && message.type==="ready" && message.sessionId===id) {
          queued.push([channel,message,...args]);
          return;
        }
        return send.call(this,channel,message,...args);
      };
      return ()=>{
        contents.send=send;
        for (const args of queued) send.apply(contents,args);
      };
    },sessionId);
    try {
      await page.locator("#draftPreview").getByRole("button",{name:"Resume edit",exact:true}).click();
      await page.locator("#draftPreviewStatus").filter({hasText:"Opening conversation…"}).waitFor();
      await page.waitForFunction(()=>document.getElementById("prompt").value==="My tab draft.");
    } finally {
      await releaseReady.evaluate(release=>release());
      await releaseReady.dispose();
    }
    await page.locator("#draftsDialog").waitFor({state:"hidden",timeout:12000});
    assert.equal(await page.locator("#sessions").inputValue(),sessionId);
    assert.equal(await prompt.inputValue(),"Review the supervisor note.");
    await page.locator("#restoreRecalledDraft").click();
    assert.equal(await prompt.inputValue(),"My tab draft.");
    console.log("Opening a selected prompt edit from a new chat restored the edited turn and kept the original draft separate.");
    console.log("Recalled text sent without the parked file. Return, failed send and retry preserved the draft, folded paste and mention. A secondary tab restored its draft after an edited recall.");
  } finally {
    if (app) await app.close();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});
