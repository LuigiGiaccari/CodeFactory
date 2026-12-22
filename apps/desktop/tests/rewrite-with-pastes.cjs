const assert=require("node:assert/strict");
const {openWritingTools}=require("../../editor/tests/conversation-tools.cjs");

module.exports=async function verifyPasteRewrite(page,calls) {
  const prompt=page.locator("#prompt"), list=page.locator("#pastedText");
  const review=page.locator("#rewriteDialog[open]"), undo=page.getByRole("button",{name:"Undo prompt rewrite"});
  const instruction="Explain this build failure.";
  async function prepare(log) {
    await prompt.fill(instruction+"\n");
    await prompt.evaluate((node,raw)=>{
      node.setSelectionRange(node.value.length,node.value.length);
      const data=new DataTransfer();
      data.setData("text/plain",raw);
      node.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
    },log);
  }
  async function improve(button) {
    if (button === "Improve instruction only") {
      await prompt.press("Control+Shift+p");
      await page.locator("#commandInput").fill("improve prompt");
      await page.getByRole("option",{name:button,exact:true}).click();
    } else {
      await openWritingTools(page);
      await page.getByRole("button",{name:button,exact:true}).click();
    }
    await review.waitFor();
    return JSON.parse(calls.findLast(body=>body.messages[0].content.startsWith("Rewrite the draft")).messages.at(-1).content).draft;
  }
  const raw="isolated fixture evidence\r\n".repeat(1100);
  await prepare(raw);
  const before=await prompt.inputValue();
  assert.equal(await improve("Improve instruction only"),instruction);
  const diff=review.locator("#rewriteDiff");
  assert.equal(await diff.evaluate(el=>[...el.childNodes].filter(n=>n.nodeName!=="DEL").map(n=>n.textContent).join("")),
    await review.locator("#rewrittenPrompt").textContent());
  await review.locator("#rewriteVersions summary").click();
  assert.equal(await review.locator("#originalPrompt").innerText(),before);
  assert.ok(!(await review.locator("#rewrittenPrompt").innerText()).includes("fixture evidence"));
  await review.locator("#useRewrite").click();
  const label=await list.locator(".paste-number").innerText();
  assert.match(label,/^\[\d+\]$/);
  assert.equal(await prompt.inputValue(),"Reply delivered\n"+label);
  assert.equal(await list.locator(".paste-name").innerText(),"isolated fixture evidence");
  assert.equal(await list.locator("pre").textContent(),raw);
  await prompt.press("Control+z");
  assert.equal(await prompt.inputValue(),before);
  assert.equal(await list.locator("pre").textContent(),raw);

  const short="short fixture\r\n".repeat(9);
  await prepare(short);
  assert.equal(await improve("Improve including pasted text"),instruction+"\n"+short);
  await review.locator("#useRewrite").click();
  assert.equal(await prompt.inputValue(),"Reply delivered");
  assert.equal(await list.locator("summary").count(),0);
  await undo.click();
  assert.equal(await list.locator("pre").textContent(),short);
  assert.equal(await prompt.inputValue(),instruction+"\n"+await list.locator(".paste-number").innerText());
  await prompt.fill("");
};
