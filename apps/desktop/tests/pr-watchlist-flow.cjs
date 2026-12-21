const assert = require("node:assert/strict");

module.exports = async function verifyPrWatches(app,page) {
  const watchForm = page.locator("#prWatchForm"), watchList = page.locator("#prWatchList");
  const originalPath = await app.evaluate(()=>{const original=process.env.PATH;process.env.PATH="";return original;});
  try {
    await watchForm.getByLabel("GitHub pull request URL").fill("https://example.test/not-a-pr");
    await watchForm.getByRole("button",{name:"Pin PR"}).click();
    await page.locator("#prWatchStatus").filter({hasText:"Enter a GitHub pull request URL"}).waitFor();
    for (const repo of ["fixtures/ui","fixtures/engine"]) {
      await watchForm.getByLabel("GitHub pull request URL").fill("https://github.com/"+repo+"/pull/12");
      await watchForm.getByRole("button",{name:"Pin PR"}).click();
      const entry = watchList.locator("li").filter({hasText:repo+"#12"});
      await entry.getByText(/GitHub lookup unavailable/).waitFor();
    }
    await page.locator("#attentionRefresh").click();
    assert.equal(await watchList.locator("li").count(),2);
    for (const repo of ["fixtures/ui","fixtures/engine"]) {
      const row = watchList.locator("li").filter({hasText:repo+"#12"});
      await row.getByRole("button",{name:"Unpin"}).click();
      await row.waitFor({state:"detached"});
    }
  } finally { await app.evaluate((_electron,value)=>{process.env.PATH=value;},originalPath); }
  console.log("The Attention inbox validated, pinned, refreshed and unpinned PRs across repositories with GitHub unavailable.");
};
