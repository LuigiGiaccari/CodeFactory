const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async({app,page,home,calls,waitIdle,pass,queueApproval})=>{
  const input=page.locator("#prompt"), list=page.locator("#pastedText");
  const raw="  ## Assistant\r\n"+Array.from({length:18},(_,i)=>"trace "+i+"  ").join("\r\n")+"\r\n";
  const saved=await page.locator("#sessions").inputValue();
  await page.locator("#new").click();
  await page.waitForFunction(()=>!document.querySelector("#sessions").value && !document.querySelector("#prompt").readOnly);
  const preset=page.locator("#presets"), originalPreset=await preset.inputValue();
  async function setPreset(value) {
    await page.locator("#settingsToggle").click();
    await preset.selectOption(value);
    await page.waitForFunction(value=>{const picker=document.querySelector("#presets");return !picker.disabled && picker.value===value;},value);
    await page.locator("#closeSettings").click();
  }
  await setPreset("default");
  async function paste(value,at) {
    await input.evaluate((node,{value,at})=>{
      node.setSelectionRange(at,at);
      const data=new DataTransfer();
      data.setData("text/plain",value);
      node.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
    },{value,at});
  }
  const copyDraft=()=>input.evaluate(node=>{
    node.select();
    const data=new DataTransfer();
    node.dispatchEvent(new ClipboardEvent("copy",{bubbles:true,cancelable:true,clipboardData:data}));
    return data.getData("text/plain");
  });
  await input.fill("");
  await paste("  /model missing-paste-model explain\r\n"+raw,0);
  await page.locator("#expectedModel").filter({hasText:"Model estimate unavailable"}).click();
  assert.equal(await input.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),"missing-paste-model");
  await page.keyboard.insertText("replacement");
  assert.equal(await copyDraft(),"  /model replacement explain\r\n"+raw);
  await input.fill("Why?  end");
  await paste(raw,5);
  const firstLabel=await list.locator("summary").textContent();
  assert.match(firstLabel,/\d+ words/);
  assert.equal(await input.inputValue(),"Why? ["+firstLabel+"] end");
  await input.press("Control+Shift+Enter");
  assert.equal(await page.locator("#expandPrompt").getAttribute("aria-expanded"),"true");
  await list.locator("summary").click();
  assert.equal(await list.locator("pre").textContent(),raw);
  // The repeated '[' must remain ordinary text directly before the paste.
  await input.focus();
  await input.evaluate(node=>node.setSelectionRange(5,5));
  await page.keyboard.type("[");
  await input.press("Control+End");
  await page.keyboard.type(" here");
  await input.press("Escape");
  assert.equal(await page.locator("#expandPrompt").getAttribute("aria-expanded"),"false");
  const expected="Why? ["+raw+" end here";
  await paste(raw,0);
  await list.locator("summary").first().click();
  await list.locator("details").first().getByRole("button",{name:/^Remove paste /}).click();
  await page.locator("#actPermissions").click();
  await page.locator("#permissionScope").selectOption("conversation");
  const read=page.locator("#permissionRead");
  await read.setChecked(!await read.isChecked());
  await page.locator("#savePermissions").click();
  await page.locator("#actPermissionsDialog").waitFor({state:"hidden"});
  await page.locator('[data-session-id="'+saved+'"]').click();
  await page.waitForFunction(id=>document.querySelector("#sessions").value===id,saved);
  await page.locator('[data-session-id="new"]').click();
  await list.locator("summary").waitFor();
  assert.equal(await preset.inputValue(),"default");
  assert.equal(await copyDraft(),expected);
  await page.locator("#sideDrafts").click();
  await page.getByRole("searchbox",{name:"Search unsent draft text"}).fill("trace 15");
  await page.locator("#sideSessionList button.side-match").first().click();
  assert.equal(await input.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),"trace 15");
  assert.equal(await copyDraft(),expected);
  await page.locator("#sideDrafts").click();
  await page.locator("#send").click();
  await waitIdle(page);
  assert.ok(calls.some(call=>call.messages.at(-1)?.content===expected),"provider received the complete draft in order");
  const activeId=await page.locator("#sessions").inputValue();
  const header=page.getByRole("group",{name:"Active conversation actions"});
  await header.getByRole("button",{name:"Copy original prompt"}).click();
  await header.getByRole("button",{name:"Rename conversation"}).click();
  await page.locator("#renameChatTitle").fill("Export fixture");
  await page.locator("#saveChatTitle").click();
  await page.getByRole("heading",{name:"Export fixture",exact:true}).waitFor();
  assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),expected);
  await header.getByRole("button",{name:"Report a bug"}).click();
  await page.locator("#reportDialog").waitFor();
  await page.locator("#dismissReport").click();
  const file=path.join(home,"conversation-export.md");
  await app.evaluate(({dialog},target)=>{
    const original=dialog.showSaveDialog;
    dialog.showSaveDialog=async()=>{
      dialog.showSaveDialog=original;
      return {canceled:false,filePath:target};
    };
  },file);
  await header.getByRole("button",{name:"Export conversation as Markdown"}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Saved conversation as conversation-export.md"));
  const markdown=await fs.readFile(file,"utf8");
  assert.ok(markdown.includes(expected));
  assert.match(markdown,/## Assistant\n\nReply delivered/);
  await setPreset(originalPreset);
  await queueApproval(app,["Cancel","Confirm"]);
  const remove=header.getByRole("button",{name:"Delete conversation"});
  await remove.click();
  await header.getByRole("button",{name:"Rename conversation"}).click();
  await page.locator("#renameChatTitle").fill("Kept after cancel");
  await page.locator("#saveChatTitle").click();
  await page.getByRole("heading",{name:"Kept after cancel",exact:true}).waitFor();
  assert.equal(await page.locator("#sessions").inputValue(),activeId);
  await remove.click();
  await page.waitForFunction(()=>!document.querySelector("#sessions").value);
  await page.locator('[data-session-id="'+activeId+'"]').waitFor({state:"detached"});
  assert.equal(await remove.isVisible(),false);
  pass("The active conversation toolbar copied the full folded prompt, renamed and exported the chat, opened diagnostics, and required confirmation to delete");
};
