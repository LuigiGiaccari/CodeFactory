const assert = require("node:assert/strict");
const {clickTool} = require("../../editor/tests/conversation-tools.cjs");

module.exports = async function verifyScheduledDraft(page) {
  const prompt = page.locator("#prompt"), message = page.locator("#schedulePrompt");
  const raw = "log ".repeat(2248)+"ENDMARK!";
  // A long paste uses a compact label in the composer but the scheduler needs the full text.
  await prompt.fill("");
  await prompt.evaluate((element,text)=>{
    const data=new DataTransfer();
    data.setData("text/plain",text);
    element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
  },raw);
  await page.locator("#pastedText summary").waitFor();
  const compact = await prompt.inputValue();
  await clickTool(page,"#manageSchedule");
  assert.equal(await message.inputValue(),raw);
  assert.match(await page.locator("#scheduleLength").textContent(),/1,000 characters/);
  assert.equal(await page.locator("#saveSchedule").isDisabled(),true);
  await message.fill(raw.slice(-8001));
  assert.match(await page.locator("#scheduleLength").textContent(),/1 character to schedule/);
  const shortened=raw.slice(-8000);
  await message.fill(shortened);
  await page.locator("#saveSchedule").click();
  await page.locator("#cancelSchedule").waitFor();
  assert.ok((await page.locator("#scheduledDetails").textContent()).startsWith(shortened+" — "));
  await page.locator("#closeSchedule").click();
  assert.equal(await prompt.inputValue(),compact);
  await clickTool(page,"#manageSchedule");
  await page.locator("#cancelSchedule").click();
  await page.locator("#schedulePrompt").waitFor();
  assert.equal(await message.inputValue(),raw);
  await page.locator("#closeSchedule").click();
  await prompt.fill("");
};
