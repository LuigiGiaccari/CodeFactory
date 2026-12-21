const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {clickTool}=require("../../editor/tests/conversation-tools.cjs");

module.exports=async({app,page,home,calls,waitIdle,pass})=>{
  const input=page.locator("#prompt"), list=page.locator("#pastedText");
  const raw="  ## Assistant\r\n"+Array.from({length:18},(_,i)=>"trace "+i+"  ").join("\r\n")+"\r\n";
  const saved=await page.locator("#sessions").inputValue();
  await input.fill("Why?  end");
  async function paste(value,at) {
    await input.evaluate((node,{value,at})=>{
      node.setSelectionRange(at,at);
      const data=new DataTransfer();
      data.setData("text/plain",value);
      node.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
    },{value,at});
  }
  await paste(raw,5);
  const firstLabel=await list.locator("summary").textContent();
  assert.match(firstLabel,/\d+ words/);
  assert.equal(await input.inputValue(),"Why? ["+firstLabel+"] end");
  await list.locator("summary").click();
  assert.equal(await list.locator("pre").textContent(),raw);
  // The repeated '[' must remain ordinary text directly before the paste.
  await input.focus();
  await input.evaluate(node=>node.setSelectionRange(5,5));
  await page.keyboard.type("[");
  const expected="Why? ["+raw+" end";
  await paste(raw,0);
  await list.locator("summary").first().click();
  await list.getByRole("button",{name:"Remove paste 2"}).click();
  await page.locator("#new").click();
  await page.waitForFunction(()=>document.querySelector("#prompt").value==="");
  await page.locator('[data-session-id="'+saved+'"]').click();
  await list.locator("summary").waitFor();
  assert.equal(await input.evaluate(node=>{
    node.select();
    const data=new DataTransfer();
    node.dispatchEvent(new ClipboardEvent("copy",{bubbles:true,cancelable:true,clipboardData:data}));
    return data.getData("text/plain");
  }),expected);
  await page.locator("#send").click();
  await waitIdle(page);
  assert.ok(calls.some(call=>call.messages.at(-1)?.content===expected),"provider received the complete draft in order");
  const file=path.join(home,"conversation-export.md");
  await app.evaluate(({dialog},target)=>{
    const original=dialog.showSaveDialog;
    dialog.showSaveDialog=async()=>{
      dialog.showSaveDialog=original;
      return {canceled:false,filePath:target};
    };
  },file);
  await clickTool(page,"#exportChat");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Saved conversation as conversation-export.md"));
  const markdown=await fs.readFile(file,"utf8");
  assert.ok(markdown.includes(expected));
  assert.match(markdown,/## Assistant\n\nReply delivered/);
  pass("Pasted logs expand, remove, copy, reopen and send verbatim; Save conversation exports visible messages");
};
