const assert = require("node:assert/strict");

module.exports = async function verifyRequestInsights(frame) {
  const dialog=frame.locator("#insightsDialog");
  async function openUsage() {
    await frame.locator("#openInsights").click();
    await dialog.locator("#saveBudget:enabled").waitFor();
  }
  await openUsage();
  await dialog.getByRole("heading",{name:"Next request",exact:true}).waitFor();
  await dialog.getByRole("heading",{name:"This conversation",exact:true}).waitFor();
  const search=dialog.getByRole("searchbox",{name:"Search request previews"});
  const matches=dialog.locator("#requestPreviews mark:visible"), current=dialog.locator("#requestPreviews mark[aria-current=true]");
  const counter=dialog.locator("#requestMatchCount");
  await search.fill("hello");
  await dialog.locator("#requestPreviews details[open] pre").filter({hasText:/hello/}).first().waitFor();
  assert.equal((await current.innerText()).toLowerCase(),"hello");
  await search.fill("e");
  const total=await matches.count();
  assert.ok(total>1);
  assert.equal(await counter.innerText(),"1 of "+total);
  await search.press("Shift+Enter");
  assert.equal(await counter.innerText(),total+" of "+total);
  assert.equal(await matches.last().getAttribute("aria-current"),"true");
  await search.press("Enter");
  assert.equal(await matches.first().getAttribute("aria-current"),"true");
  assert.ok(await search.evaluate(node=>node===node.ownerDocument.activeElement));
  await dialog.getByRole("button",{name:"Next request match"}).click();
  assert.equal(await matches.nth(1).getAttribute("aria-current"),"true");
  await dialog.getByRole("button",{name:"Previous request match"}).click();
  assert.equal(await counter.innerText(),"1 of "+total);
  await search.fill("absent literal [.*]");
  assert.equal(await counter.innerText(),"0 matches");
  assert.ok(await dialog.getByRole("button",{name:"Next request match"}).isDisabled());
  await search.fill("");
  assert.equal(await matches.count(),0);
  await dialog.locator("#budgetCurrency").fill("USD");
  await dialog.locator("#budgetAmount").fill("5.25");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"USD 5.25"}).waitFor();
  await dialog.locator("#closeInsights").click();
  await openUsage();
  if (await dialog.locator("#budgetAmount").inputValue()!=="5.25") throw Error("Saved spending threshold was not restored.");
  await dialog.locator("#budgetAmount").fill("");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"Unlimited"}).waitFor();
  await dialog.locator("#closeInsights").click();
};
