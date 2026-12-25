const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async function verify({app,page,home,calls,selectPath,waitIdle,pass}) {
  const project=path.join(home,"mention-project"), away=path.join(home,"other-mention-project");
  await Promise.all([project,away].map(folder=>fs.mkdir(folder)));
  const name="mention-example.txt",file=path.join(project,name),token="@"+name;
  const manual="Manual snapshot contents.", picked="Picked snapshot contents.";
  const prompt=page.locator("#prompt"),send=page.locator("#send"),choice=page.locator("#mentionAttachmentChoice");
  const chips=page.locator("#attachment .attachment-chip");
  async function open(folder,readyToSend=true) {
    await selectPath(app,page,"#chooseWorkspace",folder);
    await page.waitForFunction(label=>document.querySelector("#location").textContent===label,path.basename(folder));
    if (readyToSend) await page.locator("#send:enabled").waitFor();
  }
  async function pick(prefix) {
    await prompt.fill(prefix+"@mention-exam");
    const option=page.locator("#mentionOptions [role=option]").filter({hasText:name}).first();
    await option.waitFor();
    assert.equal(await option.locator("[data-file-icon]").count(),1);
    assert.equal(await option.locator("strong mark").textContent(),"mention-exam");
    assert.equal(await option.getAttribute("aria-label"),"File · "+name);
    await option.click();
    await page.waitForFunction(text=>document.querySelector("#prompt").value===text,prefix+token+" ");
  }
  async function deliver(expectedPrompt,filename,snapshot) {
    const count=calls.length;
    await send.click();
    await waitIdle(page);
    // Automatic compaction may send older user turns to the summarizer before
    // the provider receives this turn. Verify the complete new message.
    const turns=calls.slice(count).filter(body=>!body.messages[0]?.content.startsWith("Summarize earlier"));
    assert.equal(turns.length,1,"expected one chat request to the local fixture provider");
    const message=turns[0].messages.at(-1);
    assert.equal(message.role,"user");
    assert.equal(message.content,expectedPrompt+"\n\nAttachment: "+filename+"\n"+snapshot);
  }
  await open(project);
  await fs.writeFile(file,picked);
  await Promise.all(Array.from({length:6},(_,index)=>
    fs.writeFile(path.join(project,"ledger-history-over-several-accounting-years-"+index+".ts"),"")));
  const size=await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0], previous=window.getContentSize();
    window.setContentSize(540,570);
    return previous;
  });
  try {
    await page.waitForFunction(()=>window.innerWidth===540);
    await prompt.fill("Compare @ledger");
    await page.locator("#mentionOptions li").nth(4).waitFor();
    assert.ok(await page.locator("#mentionPicker").evaluate(menu=>{
      const list=menu.querySelector("ul"), label=list.querySelector("strong");
      const box=menu.getBoundingClientRect(), composer=document.querySelector("#composer").getBoundingClientRect();
      return box.top>=0 && box.bottom<=composer.top && Math.abs(box.left-composer.left)<1 &&
        Math.abs(box.right-composer.right)<1 && list.clientHeight>=4*list.firstElementChild.offsetHeight &&
        label.lastElementChild.textContent===".ts" && label.lastElementChild.getBoundingClientRect().right<=label.getBoundingClientRect().right+1;
    }),"The flyout fits above the draft with four or more files and visible extensions");
    await prompt.press("ArrowDown");
    await prompt.press("Escape");
    assert.ok(await page.locator("#mentionPicker").isHidden());
    assert.equal(await prompt.inputValue(),"Compare @ledger");
    assert.equal(await prompt.evaluate(node=>node.selectionStart),"Compare @ledger".length);
    await prompt.fill("");
  } finally {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),size);
  }
  const prefix="Keep literal "+token+" and inspect ";
  await pick(prefix);
  await open(away);
  await open(project);
  await chips.locator(".attachment-remove").click();
  await page.waitForFunction(text=>document.querySelector("#prompt").value===text,prefix);
  assert.equal(await chips.count(),0);
  await page.locator("#undoAttachmentRemoval").click();
  await page.waitForFunction(text=>document.querySelector("#prompt").value===text,prefix+token+" ");
  await deliver(prefix+token,name,picked);
  pass("Removing a picked chip edits only its own mention after switching projects; Undo restores the sent snapshot");

  await fs.writeFile(file,manual);
  await selectPath(app,page,"#attach",file);
  await chips.first().waitFor();
  await fs.writeFile(file,picked);
  await pick("Compare ");
  const removePrompt="Send just the independently attached snapshot.";
  await prompt.fill(removePrompt);
  await choice.waitFor();
  assert.equal(await send.isDisabled(),true);
  assert.ok((await choice.innerText()).includes(token));
  await page.locator("#mentionRemove").click();
  await choice.waitFor({state:"hidden"});
  await deliver(removePrompt,name,manual);
  pass("Remove attachment after editing a mention sends only the independently attached file of the same name");

  await pick("Inspect ");
  const keepPrompt="Keep the file for this separate request.";
  await prompt.fill(keepPrompt);
  await choice.waitFor();
  await open(away);
  await open(project,false);
  await choice.waitFor();
  assert.equal(await send.isDisabled(),true);
  await page.locator("#mentionKeep").click();
  await choice.waitFor({state:"hidden"});
  await deliver(keepPrompt,name,picked);
  pass("Keep attachment sends the picked snapshot with the new prompt after the mention is deleted");

  await pick("Restore ");
  const id=await chips.getAttribute("data-id");
  await open(away);
  const store=path.join(home,"desktop","draft-attachments");
  for (const dir of await fs.readdir(store)) {
    const snapshot=path.join(store,dir,id);
    try {await fs.unlink(snapshot);break;} catch (error) {if (error.code!=="ENOENT") throw error;}
  }
  await open(project,false);
  const replacement=path.join(project,"replacement-note.txt");
  await fs.writeFile(replacement,"Recovered snapshot contents.");
  await selectPath(app,page,'[aria-label="Reattach '+name+'"]',replacement);
  await page.waitForFunction(()=>document.querySelector("#prompt").value==="Restore @replacement-note.txt ");
  await deliver("Restore @replacement-note.txt","replacement-note.txt","Recovered snapshot contents.");
  pass("Reattaching a missing picked snapshot updates the mention to the replacement file actually sent");
};
