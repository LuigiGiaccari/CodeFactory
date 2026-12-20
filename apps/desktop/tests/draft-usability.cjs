const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async ({app,page,home,calls,selectPath,waitIdle,pass}) => {
  const project=path.join(home,"draft-scope"), file=path.join(project,"context.txt");
  await fs.mkdir(project);
  await fs.writeFile(file,"Selected context for the first thread.");
  const legacyKey="codefactory.draft."+createHash("sha256").update(project).digest("hex");
  await page.evaluate(key=>localStorage.setItem(key,"Legacy unsent draft"),legacyKey);
  await selectPath(app,page,"#chooseWorkspace",project);
  const prompt=page.locator("#prompt");
  const waitDraft=value=>page.waitForFunction(text=>document.getElementById("prompt").value===text,value);
  await waitDraft("Legacy unsent draft");
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),legacyKey),null);

  // Dispatch both UI operations before the local provider can complete so a fast
  // machine still exercises editing the next draft during this turn.
  async function sendAndContinue(message,nextDraft) {
    await prompt.fill(message);
    await page.evaluate(text=>{
      document.getElementById("send").click();
      const input=document.getElementById("prompt");
      input.value=text;
      input.dispatchEvent(new Event("input",{bubbles:true}));
    },nextDraft);
  }
  const newer="My unfinished next message";
  await sendAndContinue("draft recovery fixture",newer);
  await page.waitForFunction(()=>document.getElementById("status").textContent.includes("503"));
  const first=await page.locator("#sessions").inputValue();
  assert.ok(first);
  assert.equal(await prompt.inputValue(),newer);
  const failedRow=page.locator("#chat article").filter({has:page.getByText("draft recovery fixture",{exact:true})});
  const retry=failedRow.getByRole("button",{name:"Edit and retry"});
  await retry.waitFor();
  await page.locator("#new").click();
  await waitDraft("");
  await page.locator('[data-session-id="'+first+'"]').click();
  await waitDraft(newer);
  await retry.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#retryText").inputValue(),"draft recovery fixture");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"retryText");
  await page.locator("#retryText").fill("Revised first request");
  await page.getByRole("button",{name:"Send edited message"}).click();
  await waitIdle(page);
  assert.equal(await page.evaluate(()=>document.activeElement.id),"prompt");
  assert.equal(calls.at(-1).messages.at(-1).content,"Revised first request");
  assert.equal(await prompt.inputValue(),newer);
  assert.equal(await page.locator("#sessions").inputValue(),first);
  await selectPath(app,page,"#attach",file);
  const contextChip=page.getByRole("button",{name:"Preview context.txt",exact:true});
  await contextChip.waitFor();
  await page.locator("#new").click();
  await waitDraft("");
  assert.equal(await page.locator("#attachment").textContent(),"");

  await prompt.fill("New conversation draft");
  await page.locator("#improve").click();
  const unsent="Reply delivered";
  await waitDraft(unsent);
  const drafts=page.locator("#sideDrafts"),rows=page.locator("#sideSessionList [data-session-id]");
  await drafts.click();
  assert.equal(await drafts.getAttribute("aria-pressed"),"true");
  assert.deepEqual(await rows.locator(".side-draft-marker").allTextContents(),["Draft","Draft"]);
  const callsBefore=calls.length;
  await page.locator('[data-session-id="'+first+'"]').click();
  await waitDraft(newer);
  await contextChip.click();
  await page.locator("#attachmentsDialog").getByText("Selected context for the first thread.",{exact:true}).waitFor();
  await page.locator("#closeAttachments").click();
  await prompt.fill("");
  assert.equal(await rows.count(),2,"An attachment-only draft stays visible");
  await page.getByRole("button",{name:"Remove context.txt",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll("#sideSessionList [data-session-id]").length===1);
  await prompt.fill(newer);
  await page.getByRole("button",{name:"New conversation · Draft",exact:true}).press("Enter");
  await waitDraft(unsent);
  assert.equal(await page.locator("#attachment").textContent(),"");
  assert.equal(calls.length,callsBefore,"Filtering and reopening drafts makes no provider request");
  await sendAndContinue(unsent,"Second thread follow-up");
  await waitIdle(page);
  const second=await page.locator("#sessions").inputValue();
  assert.ok(second && second!==first);
  assert.equal(await page.locator('[data-session-id="new"]').count(),0,"The first send adopts the New draft");
  assert.equal(calls.at(-1).messages.at(-1).content,unsent);
  await page.locator("#new").click();
  await waitDraft("");
  await page.locator('[data-session-id="'+second+'"]').click();
  await waitDraft("Second thread follow-up");
  await page.locator('[data-session-id="'+first+'"]').click();
  await waitDraft(newer);
  await drafts.click();
  pass("The workspace Drafts filter reopens saved and New drafts, counts attachments, and updates markers as drafts clear or send");
  pass("Conversation drafts and pending attachments stay separate, first sends adopt the draft, and retry preserves newer typing");
};
