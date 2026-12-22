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
  await page.locator("#models").filter({hasText:"Model estimate unavailable"}).click();
  await page.getByRole("button",{name:"Edit model in prompt"}).click();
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
  const extra="  Second excerpt\r\n"+raw;
  await paste(extra,(await input.inputValue()).indexOf(" end here"));
  const labels=await list.locator("summary").allTextContents();
  const undo=page.getByRole("button",{name:/^Undo removal of Paste /});
  async function removeSecond() {
    const second=list.locator("details").nth(1);
    await second.locator("summary").click();
    await second.getByRole("button",{name:/^Remove paste /}).click();
    await undo.waitFor();
  }
  await removeSecond();
  await input.press("Control+z");
  assert.equal(await copyDraft(),"Why? ["+raw+extra+" end here");
  await removeSecond();
  await input.press("Control+Home");
  await page.keyboard.type("Updated: ");
  await page.locator("#actPermissions").click();
  await page.locator("#permissionScope").selectOption("conversation");
  const read=page.locator("#permissionRead");
  await read.setChecked(!await read.isChecked());
  await page.locator("#savePermissions").click();
  await page.locator("#actPermissionsDialog").waitFor({state:"hidden"});
  await page.locator('[data-session-id="'+saved+'"]').click();
  await page.waitForFunction(id=>document.querySelector("#sessions").value===id,saved);
  assert.ok(await undo.isHidden(),"another draft cannot restore this paste");
  await page.locator("#new").click();
  await list.locator("summary").waitFor();
  assert.equal(await preset.inputValue(),"default");
  assert.equal(await copyDraft(),"Updated: Why? ["+raw+" end here");
  await undo.click();
  const expected="Updated: Why? ["+raw+extra+" end here";
  assert.deepEqual(await list.locator("summary").allTextContents(),labels);
  assert.equal(await copyDraft(),expected);
  await page.locator("#send").click();
  await waitIdle(page);
  assert.ok(calls.some(call=>call.messages.at(-1)?.content===expected),"provider received the complete draft in order");
  assert.ok(await undo.isHidden());
  pass("Undo restores the removed folded paste in its original draft, preserving later typing, order and exact CRLF content");
  const activeId=await page.locator("#sessions").inputValue();
  const actions=page.getByRole("button",{name:"Conversation actions",exact:true});
  const menu=page.getByRole("group",{name:"Conversation actions",exact:true});
  const chooseAction=async name=>{
    await actions.click();
    await menu.getByRole("button",{name,exact:true}).click();
  };
  await chooseAction("Copy original prompt");
  const titleButton=page.locator("#conversationTitle");
  await titleButton.focus();
  await titleButton.press("Enter");
  await page.locator("#cancelChatRename").click();
  assert.ok(await titleButton.evaluate(node=>document.activeElement===node));
  await titleButton.press("Space");
  await page.locator("#renameChatTitle").fill("Export fixture");
  await page.locator("#saveChatTitle").click();
  await page.getByRole("heading",{name:"Export fixture",exact:true}).waitFor();
  assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),expected);
  await chooseAction("Report a bug");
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
  await chooseAction("Export conversation as Markdown");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Saved conversation as conversation-export.md"));
  const markdown=await fs.readFile(file,"utf8");
  assert.ok(markdown.includes(expected));
  assert.match(markdown,/## Assistant\n\nReply delivered/);
  await setPreset(originalPreset);
  await queueApproval(app,["Cancel","Confirm"]);
  await chooseAction("Delete conversation");
  await chooseAction("Rename conversation");
  await page.locator("#renameChatTitle").fill("Kept after cancel");
  await page.locator("#saveChatTitle").click();
  await page.getByRole("heading",{name:"Kept after cancel",exact:true}).waitFor();
  assert.equal(await page.locator("#sessions").inputValue(),activeId);
  await chooseAction("Delete conversation");
  await page.waitForFunction(()=>!document.querySelector("#sessions").value);
  await page.locator('[data-session-id="'+activeId+'"]').waitFor({state:"detached"});
  await actions.click();
  assert.equal(await menu.getByRole("button",{name:"Delete conversation"}).isVisible(),false);
  assert.ok(await menu.getByRole("button",{name:"Report a bug"}).isVisible());
  assert.ok(await titleButton.isDisabled());
  await page.keyboard.press("Escape");
  pass("The conversation actions menu copied the full folded prompt, renamed and exported the chat, opened diagnostics, and required confirmation to delete");
};
