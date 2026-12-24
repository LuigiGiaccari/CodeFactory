const assert=require("node:assert/strict");

// Runs against both the packaged Electron composer and the installed VS Code
// webview. Review and remove the staged snapshot without submitting a turn.
module.exports=async function verifyMention(page,{query,option,reference,expected,desktop}) {
  const prompt=page.locator("#prompt"), initial=await prompt.inputValue();
  const rows=page.locator("#mentionOptions [role=option]");
  const result=desktop ? page.getByRole("option",{name:option,exact:true}).first() : rows.filter({hasText:option}).first();
  const draft="Inspect @"+query;
  if (!desktop) await prompt.click();
  await prompt.fill(draft);
  try { await result.waitFor(); }
  catch (error) {
    const state=await page.evaluate(()=>({
      prompt:document.querySelector("#prompt").value,
      pickerHidden:document.querySelector("#mentionPicker").hidden,
      status:document.querySelector("#mentionStatus").textContent,
      options:document.querySelector("#mentionOptions").innerText,
    }));
    throw Error(error.message+"\nComposer state: "+JSON.stringify(state));
  }
  await prompt.press("Escape");
  await page.locator("#mentionPicker").waitFor({state:"hidden"});
  assert.equal(await prompt.inputValue(),draft);
  await prompt.fill("");
  await prompt.fill(draft);
  if (desktop) {
    await result.waitFor();
    assert.ok(await result.locator("strong mark").count());
    assert.equal(await result.locator(".mention-symbol").count(),Number(reference.includes("#L")));
  }
  await result.click();
  await page.waitForFunction(text=>document.getElementById("prompt").value===text,"Inspect "+reference+" ");
  await page.locator(desktop ? "#attachment .attachment-open" : "#reviewAttachments").last().click();
  await page.waitForFunction(text=>document.getElementById("attachmentText").textContent.includes(text),expected);
  await page.locator("#removeAttachment").click();
  await page.locator("#attachmentsDialog").waitFor({state:"hidden"});
  assert.equal(await prompt.inputValue(),"Inspect ");
  await prompt.fill(initial);
};
