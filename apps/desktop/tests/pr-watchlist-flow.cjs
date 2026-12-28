const {showChats} = require("./project-actions.cjs");
const assert = require("node:assert/strict");

module.exports = async function verifyPrWatches(app,page) {
  await showChats(page);
  await page.getByRole("button",{name:"Watched pull requests",exact:true}).click();
  const watchForm = page.locator("#prWatchForm"), watchList = page.locator("#prWatchList");
  const reveal = page.getByRole("button",{name:"Pin a PR",exact:true});
  assert.ok(await watchForm.isHidden());
  await reveal.press("Enter");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"prWatchUrl");
  const originalPath = await app.evaluate(()=>{const original=process.env.PATH;process.env.PATH="";return original;});
  try {
    await watchForm.getByLabel("GitHub or Azure DevOps pull request URL").fill("https://example.test/not-a-pr");
    await watchForm.getByRole("button",{name:"Pin PR"}).click();
    await page.locator("#prWatchStatus").filter({hasText:"Enter a GitHub or Azure DevOps pull request URL"}).waitFor();
    for (const repo of ["fixtures/ui","fixtures/engine"]) {
      if (await watchForm.isHidden()) await reveal.click();
      await watchForm.getByLabel("GitHub or Azure DevOps pull request URL").fill("https://github.com/"+repo+"/pull/12");
      await watchForm.getByRole("button",{name:"Pin PR"}).click();
      const entry = watchList.locator("li").filter({hasText:repo+"#12"});
      await page.locator("#prWatchOffline").filter({hasText:"GitHub lookup unavailable"}).waitFor();
      await entry.getByText("No saved results").waitFor();
      await watchForm.waitFor({state:"hidden"});
    }
    await page.locator("#prWatchRefresh").click();
    assert.equal(await watchList.locator("li").count(),2);
    const previousSize=await app.evaluate(({BrowserWindow})=>{
      const window=BrowserWindow.getAllWindows()[0], size=window.getContentSize();
      window.setContentSize(900,600);
      return size;
    });
    try {
      const picker=page.getByRole("combobox",{name:"Workspace view"});
      await picker.waitFor();
      assert.equal(await picker.inputValue(),"conversations");
      await page.locator("#prWatchRefresh").click();
    } finally {
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),previousSize);
      await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,previousSize);
    }
    for (const repo of ["fixtures/ui","fixtures/engine"]) {
      const row = watchList.locator("li").filter({hasText:repo+"#12"});
      await row.getByRole("button",{name:"Unpin"}).click();
      await row.waitFor({state:"detached"});
    }
  } finally { await app.evaluate((_electron,value)=>{process.env.PATH=value;},originalPath); }
  console.log("Projects validated, pinned, refreshed and unpinned PRs across repositories with GitHub unavailable.");
};
