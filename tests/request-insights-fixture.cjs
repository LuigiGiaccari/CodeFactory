const {openWritingTools}=require("../apps/editor/tests/conversation-tools.cjs");

module.exports = async function verifyRequestInsights(frame) {
  const dialog=frame.locator("#insightsDialog");
  async function openUsage() {
    await openWritingTools(frame);
    await frame.getByRole("button",{name:"Usage",exact:true}).click();
    await dialog.locator("#saveBudget:enabled").waitFor();
  }
  await openUsage();
  await dialog.getByLabel("Search request previews").fill("hello");
  await dialog.locator("#requestPreviews details[open] pre").filter({hasText:/hello/}).first().waitFor();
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
