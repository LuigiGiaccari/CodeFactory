module.exports = async function verifyRequestInsights(frame) {
  const dialog=frame.locator("#insightsDialog");
  await frame.locator("#openInsights").click();
  await dialog.locator("#saveBudget:enabled").waitFor();
  await dialog.getByLabel("Search request previews").fill("hello");
  await dialog.locator("#requestPreviews details[open] pre").filter({hasText:/hello/}).first().waitFor();
  await dialog.locator("#budgetCurrency").fill("USD");
  await dialog.locator("#budgetAmount").fill("5.25");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"USD 5.25"}).waitFor();
  await dialog.locator("#closeInsights").click();
  await frame.locator("#openInsights").click();
  await dialog.locator("#saveBudget:enabled").waitFor();
  if (await dialog.locator("#budgetAmount").inputValue()!=="5.25") throw Error("Saved spending threshold was not restored.");
  await dialog.locator("#budgetAmount").fill("");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"Unlimited"}).waitFor();
  await dialog.locator("#closeInsights").click();
};
