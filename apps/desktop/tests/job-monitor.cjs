const assert = require("node:assert/strict");
const path = require("node:path");
const { clickTool } = require("../../editor/tests/conversation-tools.cjs");
const selection=require("./job-output-selection.cjs");

module.exports = async function inspectMonitor(app,page,{watch,first,failed,workspace,advance,calls}) {
  const toggle = page.locator("#jobMonitorToggle");
  const panel = page.locator("#jobMonitorPanel");
  const output = panel.locator("#jobMonitorOutput");
  if (failed) {
    await toggle.filter({hasText:"Background job failed · exit 3"}).waitFor();
    await toggle.click();
    await output.filter({hasText:"Background check failed"}).waitFor();
    const prompt=page.locator("#prompt");
    await prompt.fill("What failed on this line?");
    await panel.getByRole("button",{name:"Jump to error"}).click();
    const excerpt=panel.locator("#jobLogExcerpt"), mark=excerpt.locator("mark").first();
    await mark.waitFor();
    const expand=panel.getByRole("button",{name:"Expand log"});
    const width=(await panel.boundingBox()).width, height=(await panel.boundingBox()).height;
    await expand.press("Enter");
    assert.equal(await expand.getAttribute("aria-pressed"),"true");
    assert.ok((await panel.boundingBox()).width>width || await page.locator(".transcript-pane").isHidden());
    assert.ok((await panel.boundingBox()).height>height && await prompt.isHidden());
    await page.waitForFunction(()=>{
      const log=document.getElementById("jobLogExcerpt"), mark=log.querySelector("mark");
      const bounds=log.getBoundingClientRect(), selected=mark.getBoundingClientRect();
      return selected.top>=bounds.top && selected.bottom<=bounds.bottom;
    });
    await page.getByRole("button",{name:"Return to composer"}).press("Enter");
    assert.equal(await expand.getAttribute("aria-pressed"),"false");
    assert.ok(await prompt.evaluate(node=>node===document.activeElement));
    assert.equal(await prompt.inputValue(),"What failed on this line?");
    assert.ok(await page.locator(".transcript-pane").isVisible());
    await panel.getByRole("button",{name:"Back to live output"}).press("Enter");
    const ref = output.locator(".source-location");
    await ref.waitFor();
    await ref.press("Enter");
    await page.waitForFunction(() => {
      const field = document.getElementById("sideFilePreview");
      return document.activeElement === field && field.selectionStart === field.value.split("\n").slice(0,4).join("\n").length+3;
    });
    await page.locator("#backToChat").click();
    assert.ok(await panel.isVisible());
    assert.equal(await page.locator("#prompt").inputValue(),"What failed on this line?");
    await page.locator("#sideConversations").click();
    const text=await ref.textContent(), command=await panel.locator("#jobMonitorCommand").textContent();
    await selection.selectText(output,text);
    const count=calls.length;
    await panel.getByRole("button",{name:"Ask about this output"}).click();
    await selection.review(page,command,"exit 3",text);
    assert.equal(calls.length,count);
    await page.locator("#jobMonitorClose").click();
    await page.locator("#send").click();
    await page.locator("#attachment .attachment-chip").waitFor({state:"detached"});
    await page.waitForFunction(()=>!document.querySelector("#send").disabled);
    const sent=calls.slice(count).flatMap(call=>call.messages).findLast(message=>message.role==="user").content;
    assert.ok(sent.includes("What failed on this line?") && sent.includes(command+" · exit 3\n\n"+text));
    return;
  }
  const sessionId = await page.locator("#sessions").inputValue();
  await toggle.filter({hasText:/Background job running · \d/}).waitFor();
  // Returning to a saved conversation discovers its worker from disk.
  await page.locator("#new").click();
  await toggle.waitFor({state:"hidden"});
  await page.locator('[data-session-id="'+sessionId+'"]').click();
  await toggle.filter({hasText:/Background job running · \d/}).waitFor();
  const prompt=page.locator("#prompt"),expand=page.locator("#expandPrompt");
  await prompt.fill("Review the current job output.");
  await expand.click();
  await toggle.press("Enter");
  await output.filter({hasText:"Tests are watching"}).waitFor();
  assert.equal(await expand.getAttribute("aria-expanded"),"false");
  assert.equal(await prompt.inputValue(),"Review the current job output.");
  await expand.click();
  assert.equal(await panel.isVisible(),false);
  await toggle.click();
  await output.filter({hasText:"Tests are watching"}).waitFor();
  await prompt.fill("");
  const select = page.locator("#jobMonitorSelect");
  assert.equal(await select.inputValue(),watch);
  const evidence = page.locator("#jobMonitorEvidence");
  assert.ok(await evidence.isHidden(),"A running job has no completed test evidence");
  await select.selectOption(first);
  await output.filter({hasText:"Build succeeded"}).waitFor();
  await evidence.waitFor();
  await page.locator("#jobMonitorClose").press("Enter");
  assert.ok(await evidence.evaluate(button=>button.hidden),"Closing the panel must clear the previous job’s evidence action");
  await clickTool(page,"#jobs");
  await page.locator("#jobOutput").filter({hasText:"Build succeeded"}).waitFor();
  assert.equal(await page.locator("#jobList").inputValue(),first);
  await page.locator("#closeJobs").click();
  await toggle.click();
  await select.selectOption(first);
  await output.filter({hasText:"Build succeeded"}).waitFor();
  await panel.getByRole("button",{name:"Edit and rerun"}).press("Enter");
  const dialog=page.locator("#jobsDialog[open]");
  await dialog.getByText("Command copied.",{exact:false}).waitFor();
  assert.equal(await dialog.locator("#jobList").inputValue(),first);
  assert.equal(await dialog.locator("#jobCommand").inputValue(),"node");
  assert.equal(path.relative(workspace,await dialog.locator("#jobDirectory").textContent()),"");
  const argv=await dialog.locator("#jobArgs input").evaluateAll(inputs=>inputs.map(input=>input.value));
  assert.ok(argv[0].endsWith("build task.cjs"));
  assert.deepEqual(argv.slice(1),["build","two words",""]);
  const labels=await dialog.locator("#jobList option").allTextContents();
  assert.ok(labels.some(label=>label.includes('build "two words" ""')));
  assert.ok(labels.some(label=>label.includes('watch "two words" ""')));
  const [approval]=await Promise.all([app.waitForEvent("window"),dialog.locator("#jobStart").click()]);
  await approval.getByRole("button",{name:"Run once"}).waitFor();
  assert.deepEqual(JSON.parse(await approval.locator("#arguments").textContent()),argv);
  await approval.getByRole("button",{name:"Decline"}).click();
  await dialog.locator("#jobStart:enabled").waitFor();
  assert.equal(await dialog.locator("#jobList option").count(),labels.length);
  await dialog.locator("#closeJobs").click();
  await select.selectOption(watch);
  await output.filter({hasText:"Tests are watching"}).waitFor();
  await page.locator("#prompt").fill("Follow up on the build");
  const command=await panel.locator("#jobMonitorCommand").textContent();
  const initial="Initial scan complete.";
  await selection.selectText(output,initial);
  const ask=panel.locator("#jobAskOutput:enabled");
  await ask.waitFor();
  await advance();
  await output.filter({hasText:"next batch"}).waitFor();
  assert.ok(!(await output.textContent()).includes(initial));
  await ask.press("Enter");
  const chip=await selection.review(page,command,"running",initial);
  await chip.locator(".attachment-remove").click();
  await chip.waitFor({state:"detached"});
  assert.equal(await page.locator("#prompt").inputValue(),"Follow up on the build");
  await panel.getByRole("button",{name:"Find in output"}).click();
  const search = panel.getByLabel("Find in saved output");
  await search.fill("Tests are watching");
  await panel.getByText("1 of 2",{exact:true}).waitFor();
  await panel.getByRole("button",{name:"Next match"}).click();
  await panel.getByRole("button",{name:"Search latest output"}).click();
  await panel.getByText("2 of 2",{exact:true}).waitFor();
  const original = await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    const size=win.getContentSize();
    win.setContentSize(460,620);
    return size;
  });
  try {
    await page.waitForFunction(()=>innerWidth===460 && innerHeight===620);
    const bounds = await panel.boundingBox();
    const send = await page.locator("#send").boundingBox();
    assert.ok(bounds && send && bounds.x>=0 && bounds.width+bounds.x<=460 && bounds.y+bounds.height<=send.y);
    assert.ok(send.y+send.height<=620,"Send must stay inside the narrow window");
    const obstructed=await page.locator("#conversationActionsToggle,#toolsToggle,#conversationTitle,#send").evaluateAll(buttons=>buttons
      .filter(button=>{
        const box=button.getBoundingClientRect();
        return !button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      }).map(button=>button.id));
    assert.deepEqual(obstructed,[],"Conversation buttons and Send must remain clickable with the monitor open");
    const disclosure=panel.locator("#jobMonitorShowCommand");
    assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
    await disclosure.press("Enter");
    assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
    assert.equal(await panel.locator("#jobMonitorCommand").innerText(),command);
    await disclosure.press("Space");
    assert.ok(await panel.locator("#jobMonitorCommand").isHidden());
    const cancelJob=panel.locator("#jobMonitorCancel");
    await cancelJob.scrollIntoViewIfNeeded();
    const region=await cancelJob.evaluate(button=>{
      const box=button.getBoundingClientRect(), panel=button.closest("aside").getBoundingClientRect();
      return {top:box.top,bottom:box.bottom,panelTop:panel.top,panelBottom:panel.bottom};
    });
    assert.ok(region.top>=region.panelTop && region.bottom<=region.panelBottom,
      "The job panel must show the entire Cancel job button: "+JSON.stringify(region));
    // The click listener disables refresh synchronously, before an asynchronous
    // acknowledgement can arrive and hide it for the terminal job.
    const refreshLocked = cancelJob.evaluate(button=>new Promise(resolve=>{
      button.addEventListener("click",()=>resolve(document.getElementById("jobLogRefresh").disabled),{once:true});
    }));
    await cancelJob.click();
    assert.equal(await refreshLocked,true);
    await toggle.filter({hasText:"Cancelled"}).waitFor();
    await panel.getByText("Complete saved output.",{exact:true}).waitFor();
    assert.equal(await search.inputValue(),"Tests are watching");
    assert.equal(await panel.locator("#jobLogCount").textContent(),"2 of 2");
  } finally {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),original);
  }
  await page.locator("#jobMonitorClose").press("Enter");
  await panel.waitFor({state:"hidden"});
  assert.equal(await page.locator("#prompt").inputValue(),"Follow up on the build");
  await page.locator("#prompt").fill("");
};
