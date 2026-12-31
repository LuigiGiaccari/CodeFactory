const assert=require("node:assert/strict");
const {clickTool}=require("./conversation-tools.cjs");

exports.reply=body=>{
  const system=body.messages[0]?.content;
  let answer;
  if (typeof system!=="string") return;
  if (system.startsWith("Review the supplied Git diff excerpts")) {
    const changes=JSON.parse(body.messages[1].content);
    if (changes.length===1 && changes[0].scope==="untracked" && changes[0].path==="review-alpha.txt")
      return {choices:[{message:{role:"assistant",content:'{"findings":[]}'},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}};
    assert.ok(changes.every(item=>item.path==="workflow.txt" && item.scope==="commit"));
    const hunk=changes[0];
    if (!hunk) throw Error("The native Git review omitted workflow.txt.");
    answer={findings:[{hunk:hunk.id,line:hunk.first,message:"The reviewed fixture changes the task baseline."}]};
  } else if (system.startsWith("Verify each proposed defect independently")) answer={confirmed:[0]};
  else return;
  return {choices:[{message:{role:"assistant",content:JSON.stringify(answer)},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}};
};

exports.verify=async (frame,expected)=>{
  await clickTool(frame,"#gitReview");
  await frame.locator("#gitReviewScope").selectOption("commit");
  await frame.locator("#gitReviewRevisions option").nth(1).waitFor({state:"attached"});
  await frame.locator("#gitReviewRef").fill("HEAD");
  const file=frame.locator("#gitReviewFiles .git-change").filter({hasText:"workflow.txt"}).locator("input");
  await file.waitFor();
  assert.ok(await file.isChecked());
  assert.match(await frame.locator("#gitReviewLimits").textContent(),/Commit [0-9a-f]{12}/);
  await frame.locator("#gitReviewClear").click();
  const estimate=frame.locator("#gitReviewCoverage").filter({hasText:"input tokens"});
  const desktop=await frame.locator("#workspaceSidebar").count();
  await estimate.filter({hasText:desktop ? "0 ready" : "0 selected"}).waitFor();
  assert.equal(await frame.locator("#runGitReview").isEnabled(),false);
  await frame.locator("#gitReviewRefresh").click();
  await frame.locator("#gitReviewUpdates").filter({hasText:"Selection kept"}).waitFor();
  assert.equal(await file.isChecked(),false);
  await file.check();
  await estimate.filter({hasText:desktop ? "1 ready" : "1 selected"}).waitFor();
  await frame.locator("#gitReviewRefresh").click();
  await frame.locator("#gitReviewUpdates").filter({hasText:"Selection kept"}).waitFor();
  assert.equal(await frame.locator("#gitReviewFiles input:checked").count(),1);
  await frame.locator("#runGitReview").click();
  const result=frame.locator("#gitReviewResults");
  const disclosure=result.getByRole("button",{name:"Show diff"});
  await disclosure.click();
  const cited=result.locator(".cited-line");
  assert.equal(await cited.locator("code").innerText(),expected);
  assert.equal(await cited.locator("span").innerText(),"+");
  assert.match(await frame.locator("#gitReviewStatus").textContent(),/file changes reviewed/);
  assert.ok(await result.getByRole("button",{name:"Copy finding"}).isVisible());
  assert.ok(await result.getByRole("button",{name:"Add to draft"}).isVisible());
  await result.getByRole("button",{name:"Hide diff"}).click();
  assert.equal(await cited.isVisible(),false);
  await result.getByRole("link",{name:"workflow.txt:1"}).click();
  await frame.locator("#gitReviewDialog").waitFor({state:"hidden"});
};
