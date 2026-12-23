const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const {clickTool} = require("../../editor/tests/conversation-tools.cjs");

module.exports = async ({app,page,home,calls,model,selectPath,waitIdle,pass}) => {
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
    // Location restores the composer before the new workspace is ready to send.
    await waitIdle(page);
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
  const failedReply=page.getByRole("button",{name:"Last reply failed",exact:true});
  await failedReply.press("Enter");
  assert.ok(await retry.evaluate(button=>button === document.activeElement));
  await clickTool(page,"#jobs");
  await page.locator("#jobCommand").fill("node");
  await page.locator("#addJobArg").click();
  await page.locator("#jobArgs input").first().fill("--version");
  const [approval]=await Promise.all([app.waitForEvent("window"),page.locator("#jobStart").click()]);
  await approval.getByRole("button",{name:"Run once"}).click();
  await page.locator("#jobReuse").waitFor();
  await page.locator("#closeJobs").click();
  const passedJob=page.getByRole("button",{name:"Background job passed · exit 0",exact:true});
  await passedJob.press("Enter");
  await page.locator("#jobMonitorOutput").filter({hasText:/v\d+\.\d+/}).waitFor();
  await page.locator("#jobMonitorClose").click();
  await page.locator("#new").click();
  await waitDraft("");
  await page.locator('[data-session-id="'+first+'"]').click();
  await waitDraft(newer);
  await failedReply.press("Enter");
  assert.ok(await retry.evaluate(button=>button === document.activeElement));
  assert.equal(await prompt.inputValue(),newer);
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
  assert.equal(await failedReply.count(),0);
  pass("A passed background job opens its output and a failed reply focuses its retry action without changing the new draft");
  await sendAndContinue("draft recovery fixture",newer);
  const resumeTask=page.getByRole("button",{name:"Continue from saved progress",exact:true});
  await resumeTask.waitFor();
  await page.getByRole("button",{name:"Open provider failure report",exact:true}).waitFor();
  await selectPath(app,page,"#attach",file);
  const contextChip=page.getByRole("button",{name:"Preview context.txt",exact:true});
  await contextChip.waitFor();
  await resumeTask.click();
  await waitIdle(page);
  await resumeTask.waitFor({state:"hidden"});
  assert.equal(await prompt.inputValue(),newer);
  assert.equal(await page.locator("#sessions").inputValue(),first);
  assert.match(calls.at(-1).messages.at(-1).content,/Continue the interrupted task/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages),/Selected context for the first thread/);
  assert.ok(await contextChip.isVisible());
  pass("Continued from a failed turn with its saved history while preserving the unsent draft and attachment");
  await page.locator("#new").click();
  await waitDraft("");
  assert.equal(await page.locator("#attachment").textContent(),"");

  const original="New conversation draft", unsent="Reply delivered";
  await require("./rewrite-with-pastes.cjs")(page,calls);
  pass("Improve a short instruction beside a folded log over 24,000 characters, opt in to rewrite a paste, and undo both with exact content");
  await prompt.fill(original);
  await page.locator("#writingTools").click();
  await page.locator("#improve").click();
  const rewrite=page.locator("#rewriteDialog[open]");
  await rewrite.locator("#rewriteDiff del").first().waitFor();
  await rewrite.locator("#rewriteVersions summary").click();
  assert.equal(await rewrite.locator("#originalPrompt").innerText(),original);
  assert.equal(await rewrite.locator("#rewrittenPrompt").innerText(),unsent);
  assert.equal(await prompt.inputValue(),original);
  await rewrite.getByRole("button",{name:"Use rewrite",exact:true}).click();
  await waitDraft(unsent);
  assert.equal(await page.locator("#sideDrafts").count(),0);
  assert.equal(await page.locator('[data-session-id="new"]').count(),0,"Unsent text never creates a chat row");
  const savedDraft=page.locator('[data-session-id="'+first+'"]');
  const callsBefore=calls.length;
  await savedDraft.click();
  await waitDraft(newer);
  await contextChip.click();
  await page.locator("#attachmentsDialog").getByText("Selected context for the first thread.",{exact:true}).waitFor();
  await page.locator("#closeAttachments").click();
  await prompt.fill("");
  const row = await savedDraft.evaluate(button => ({
    description:button.getAttribute("aria-description"),
    unread:!!button.querySelector('[data-status="unread"]'),
    updated:button.querySelector("time").title
  }));
  assert.equal(row.description,["Open here",...(row.unread ? ["Unread reply"] : []),
    "Unsent attachments. Open to review them.",model,"Updated "+row.updated].join(" · "));
  await page.getByRole("button",{name:"Remove context.txt",exact:true}).click();
  await savedDraft.locator(".side-draft-marker").waitFor({state:"detached"});
  await prompt.fill(newer);
  await page.locator("#new").press("Enter");
  await waitDraft(unsent);
  assert.equal(await page.locator("#attachment").textContent(),"");
  assert.equal(calls.length,callsBefore,"Reopening an unsent message makes no provider request");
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
  pass("Conversation drafts and pending attachments stay separate, first sends adopt the draft, and retry preserves newer typing");
};
