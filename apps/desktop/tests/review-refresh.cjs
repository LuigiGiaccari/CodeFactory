const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

module.exports=async function reviewRefresh(page,workspace,clickTool,calls) {
  const names=["review-alpha.txt","review-beta.txt","review-gamma.txt"];
  const file=index=>path.join(workspace,names[index]);
  const box=index=>page.getByRole("checkbox",{name:"untracked "+names[index],exact:true});
  try {
    await fs.writeFile(file(0),"First choice\n",{flag:"wx"});
    await fs.writeFile(file(1),"Second choice\n",{flag:"wx"});
    await clickTool(page,"#gitReview");
    await page.locator("#gitReviewClear").click();
    await page.waitForFunction(()=>document.querySelector("#gitReviewSummary").textContent.includes("0 ready"));
    await box(0).check();
    await page.waitForFunction(()=>document.querySelector("#gitReviewSummary").textContent.includes("1 ready"));
    await box(1).check();
    await page.waitForFunction(()=>document.querySelector("#gitReviewSummary").textContent.includes("2 ready"));
    await fs.appendFile(file(1),"Changed since selection\n");
    await fs.writeFile(file(2),"Discovered on refresh\n",{flag:"wx"});
    await page.locator("#gitReviewFiltersToggle").click();
    await page.locator("#gitReviewPath").fill("alpha");
    await page.locator("#gitReviewRefresh").click();
    await page.waitForFunction(()=>document.querySelector("#gitReviewSummary").textContent.includes("1 ready"));
    await page.locator("#gitReviewPath").fill("");
    assert.ok(await box(0).isChecked());
    assert.equal(await box(1).isChecked(),false);
    assert.equal(await box(2).isChecked(),false);
    assert.equal(await page.locator("#gitReviewFiles input:checked").count(),1);
    const start=calls.length;
    await page.locator("#runGitReview").click();
    await page.locator("#gitReviewStatus").filter({hasText:"No verified findings"}).waitFor();
    const request=calls.slice(start).find(body=>body.messages[0]?.content?.startsWith("Review the supplied Git diff excerpts"));
    assert.deepEqual(JSON.parse(request.messages[1].content).map(({path})=>path),[names[0]]);
    await page.locator("#closeGitReview").click();
  } finally {
    await Promise.all(names.map(name=>fs.rm(path.join(workspace,name),{force:true})));
  }
};
