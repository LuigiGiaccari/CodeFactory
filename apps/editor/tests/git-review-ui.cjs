const assert=require("node:assert/strict");
const {clickTool}=require("./conversation-tools.cjs");

exports.reply=body=>{
  const system=body.messages[0]?.content;
  let answer;
  if (typeof system!=="string") return;
  if (system.startsWith("Review the supplied Git diff excerpts")) {
    const hunk=JSON.parse(body.messages[1].content).find(item=>item.path==="workflow.txt");
    if (!hunk) throw Error("The native Git review omitted workflow.txt.");
    answer={findings:[{hunk:hunk.id,line:hunk.first,message:"The reviewed fixture changes the task baseline."}]};
  } else if (system.startsWith("Verify each proposed defect independently")) answer={confirmed:[0]};
  else return;
  return {choices:[{message:{role:"assistant",content:JSON.stringify(answer)},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}};
};

exports.verify=async (frame,expected)=>{
  await clickTool(frame,"#gitReview");
  await frame.locator("#gitReviewScope").selectOption("commit");
  await frame.locator("#gitReviewRef").fill("HEAD");
  await frame.locator("#runGitReview").click();
  const result=frame.locator("#gitReviewResults");
  const disclosure=result.getByRole("button",{name:"Show diff"});
  await disclosure.click();
  const cited=result.locator(".cited-line");
  assert.equal(await cited.locator("code").innerText(),expected);
  assert.equal(await cited.locator("span").innerText(),"+");
  assert.match(await frame.locator("#gitReviewStatus").textContent(),/file changes reviewed/);
  await result.getByRole("button",{name:"Hide diff"}).click();
  assert.equal(await cited.isVisible(),false);
  await result.getByRole("link",{name:"workflow.txt:1"}).click();
  await frame.locator("#gitReviewDialog").waitFor({state:"hidden"});
};
