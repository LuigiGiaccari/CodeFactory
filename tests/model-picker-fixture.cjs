const assert = require("node:assert/strict");

const longModel = "provider/organization-long-project-large-context-instruction-model-version-2026-12-01-production";
const models = [
  {id:"sample", images:true, pricing:{currency:"USD", inputPerMillion:1, outputPerMillion:2}},
  {id:"quick-edit", displayName:"Quick edit", priceTier:"free", description:"For short changes to text and code, including unpriced samples."},
  {id:"unpriced"},
  {id:longModel},
];

async function verify(frame, reply, {favoritesLabel = "Favorites"} = {}) {
  const trigger = frame.locator("#models");
  const list = frame.locator("#modelList");
  const free = list.locator('[data-model="quick-edit"]');
  const filter = name => frame.locator("#modelFilters").getByRole("button", {name, exact:true}).click();
  const ids = () => list.locator("li").evaluateAll(rows => rows.map(row => row.dataset.model));

  assert.equal(await trigger.getAttribute("aria-description"),"Your routing profile chooses a model for each request. Open to choose one yourself.");
  await trigger.click();
  await free.waitFor();
  assert.deepEqual(await ids(), models.map(model=>model.id));
  assert.equal(await list.locator('[data-model="unpriced"] .model-price').textContent(), "Price unknown");
  assert.equal(await free.locator(".model-description").textContent(), models[1].description);
  const search = frame.getByRole("searchbox", {name:"Find a model"});
  assert.equal(await search.evaluate(node => node === document.activeElement), true);
  await search.fill("IMAGE");
  assert.deepEqual(await ids(), ["sample"]);
  await search.fill("short code");
  assert.deepEqual(await ids(), ["quick-edit"]);
  await search.fill("ICK-ED");
  assert.deepEqual(await ids(), ["quick-edit"]);
  await search.fill("QUICK EDIT");
  assert.deepEqual(await ids(), ["quick-edit"]);
  await search.press("Tab");
  assert.equal(await free.locator(".model-choice").evaluate(node => node === document.activeElement), true);
  await filter("Paid");
  await frame.getByText("No matching models in this view.", {exact:true}).waitFor();
  await search.fill("");
  assert.deepEqual(await ids(), ["sample"]);
  await filter("Free");
  assert.deepEqual(await ids(), ["quick-edit"]);
  await free.getByRole("button", {name:"Favorite Quick edit", pressed:false}).click();
  await free.getByRole("button", {name:"Favorite Quick edit", pressed:true}).waitFor();
  await filter("All");
  await search.fill("unpriced");
  assert.deepEqual(await ids(), ["unpriced","quick-edit"]);
  await search.fill("");
  assert.equal(await frame.locator("#modelAutomatic").getAttribute("aria-pressed"), "true");
  await filter(favoritesLabel);
  assert.deepEqual(await ids(), ["quick-edit"]);
  await free.locator(".model-choice").click();
  assert.equal((await trigger.textContent()).trim(), "Quick edit");
  assert.equal(await trigger.getAttribute("aria-description"),"You selected quick-edit. Open to change models or return to automatic routing.");

  await frame.locator("#prompt").fill("hello");
  await frame.locator("#send").click();
  await frame.getByText(reply, {exact:true}).waitFor();

  await trigger.click();
  await free.getByRole("button", {name:"Favorite Quick edit", pressed:true}).click();
  await frame.locator("#modelEmpty").waitFor();
  assert.deepEqual(await ids(), []);
  assert.equal((await trigger.textContent()).trim(), "Quick edit");
  await frame.getByRole("button",{name:"Clear filters",exact:true}).click();
  await frame.locator("#modelAutomatic").click();
  assert.equal((await trigger.textContent()).trim(), "Automatic model");
}

module.exports = {models, longModel, verify};
