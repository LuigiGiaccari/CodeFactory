const assert = require("node:assert/strict");
const draft = "Check cache accounting in the usage fixture.";
const improved = "Compare cache reads and writes for each request.";

function reply(body) {
  if (!body.messages[0]?.content?.startsWith?.("Rewrite the draft") ||
      JSON.parse(body.messages.at(-1).content).draft !== draft) return;
  return {choices:[{message:{role:"assistant",content:improved},finish_reason:"stop"}],
    usage:{prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:30,cache_write_tokens:20},cost_usd:.02}};
}

async function verify(frame,verifyFiles) {
  const dialog=frame.locator("#insightsDialog");
  async function openUsage(trigger=frame.locator("#openInsights")) {
    await trigger.click();
    await dialog.locator("#saveBudget:enabled").waitFor({state:"attached"});
  }
  async function expand(id) {
    const section=dialog.locator("#"+id);
    if (await section.getAttribute("open")===null) await section.locator(":scope > summary").click();
  }
  // The greeting uses quick-edit. A metered rewrite adds a second model without
  // changing the saved transcript used by the remaining installed-client tests.
  await frame.locator("#prompt").fill(draft);
  await frame.locator("#models").click();
  await frame.locator('[data-model="sample"] .model-choice').click();
  await frame.locator("#improve").click();
  await frame.locator("#rewriteDialog[open] #rewriteDiff").waitFor();
  assert.equal(await frame.locator("#rewrittenPrompt").textContent(),improved);
  await frame.locator("#keepOriginal").click();
  await frame.locator("#models").click();
  await frame.locator('[data-model="quick-edit"] .model-choice').click();
  const cache=frame.locator("#usageHits");
  const cacheInDialog=await dialog.locator("#usageHits").count()>0;
  async function checkCacheHelp() {
    await cache.focus();
    assert.ok(await cache.evaluate(node=>node.tabIndex===0 && node===node.ownerDocument.activeElement));
    const help=await cache.getAttribute("aria-description");
    assert.match(help,/1 of \d+ calls reported cache reads\. 1 reused cached input/);
    assert.match(help,/30 of 100 input tokens were cached \(30%\)/);
  }
  if (!cacheInDialog) await checkCacheHelp();
  await openUsage();
  await dialog.getByRole("heading",{name:"This conversation",exact:true}).waitFor();
  await expand("usageInferenceDetails");
  const bars=dialog.locator("#inferenceChart button");
  const calls=Number.parseInt(await dialog.locator("#insightCalls").innerText(),10);
  assert.ok(calls>=2);
  assert.equal(await bars.count(),calls);
  if (await dialog.locator("#inferenceHistoryStats").count()) await expand("inferenceHistoryStats");
  assert.match(await dialog.locator("#insightStart").innerText(),/\d/);
  assert.equal(await dialog.locator("#insightBudget").innerText(),"USD 5");
  await expand("usageTokenDetails");
  if (cacheInDialog) await checkCacheHelp();
  assert.equal(await dialog.locator("#insightHitsHelp").innerText(),await cache.getAttribute("aria-description"));
  await dialog.getByRole("heading",{name:"Next request",exact:true}).waitFor();
  await dialog.locator("#insightWindow").filter({hasText:/32\D?768 tokens/}).waitFor();
  assert.match(await dialog.locator("#insightThreshold").innerText(),/\d.*tokens/);
  const filter=dialog.getByLabel("Filter inferences by model");
  await filter.selectOption({label:"sample"});
  await dialog.locator('#inferenceChart [aria-pressed="true"][aria-label*=" · sample · "]').waitFor();
  assert.ok(await bars.count()<calls);
  const desktop=await frame.locator("#workspaceSidebar").count();
  const rewrite=dialog.getByRole("button",{name:desktop ?
    / · sample · suggestion · success · .*Cache read 30 \+ Cache write 20 \+ Uncached input 50 \+ Output 10/ :
    / · sample · suggestion · success · .*Cache write 20 · /});
  await rewrite.click();
  if (desktop) {
    assert.equal(await dialog.locator("#inferenceChart").getAttribute("data-layout"),"rows");
    assert.equal(await rewrite.locator('[data-label="Tokens"]').innerText(),"110");
    assert.equal(await rewrite.locator('[data-label="Cost"]').innerText(),"USD 0.02 measured");
  } else {
    assert.equal(await rewrite.locator("i").count(),4);
    assert.equal(await rewrite.locator("i.mix-write").count(),1);
  }
  await dialog.locator("#inferenceDebug summary").click();
  const debug=JSON.parse(await dialog.locator("#inferenceJson").innerText());
  assert.equal(debug.model,"sample");
  assert.equal(debug.kind,"suggestion");
  assert.deepEqual([debug.tokenMix.read,debug.tokenMix.write,debug.tokenMix.input,debug.tokenMix.output],[30,20,50,10]);
  assert.deepEqual(debug.cost,{source:"measured",amount:.02,currency:"USD"});
  assert.ok(!JSON.stringify(debug).includes(draft));
  assert.match(await dialog.locator("#inferenceTotals").innerText(),/30% cache hit rate/);
  await filter.selectOption({label:"quick-edit"});
  await dialog.locator('#inferenceChart [aria-pressed="true"][aria-label*=" · quick-edit · "]').waitFor();
  assert.ok(await bars.count()>0 && await bars.count()<calls);
  assert.equal(JSON.parse(await dialog.locator("#inferenceJson").innerText()).model,"quick-edit");
  await filter.selectOption({label:"All models"});
  await bars.nth(calls-1).waitFor();
  assert.equal(await bars.count(),calls);
  if (verifyFiles) await verifyFiles(dialog,calls);
  await expand("usageRequestDetails");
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
  const editThreshold=dialog.locator("#usageEditThreshold");
  if (await editThreshold.isVisible()) {
    if (await dialog.locator("#usageBudgetDetails").getAttribute("open")===null) await editThreshold.click();
  } else await expand("usageBudgetDetails");
  await dialog.locator("#budgetCurrency").fill("USD");
  await dialog.locator("#budgetAmount").fill("5.25");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"USD 5.25"}).waitFor();
  await dialog.locator("#closeInsights").click();
  const costLimit=frame.locator("#composer #editConversationBudget");
  await openUsage(costLimit.filter({hasText:/(?:USD .+ \/ USD |\$.+ \/ \$)5\.25/}));
  assert.ok(await dialog.locator("#budgetAmount").isVisible());
  if (await dialog.locator("#budgetAmount").inputValue()!=="5.25") throw Error("Saved spending threshold was not restored.");
  await dialog.locator("#budgetAmount").fill("");
  await dialog.getByRole("button",{name:"Save threshold"}).click();
  await dialog.locator("#budgetStatus").filter({hasText:"Unlimited"}).waitFor();
  await dialog.locator("#closeInsights").click();
  await costLimit.filter({hasText:"/ Unlimited"}).waitFor();
  await frame.locator("#models").click();
  await frame.locator("#modelAutomatic").click();
  await frame.locator("#prompt").fill("");
}

module.exports = {verify,reply};
