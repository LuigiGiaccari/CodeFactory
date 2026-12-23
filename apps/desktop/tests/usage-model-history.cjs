const assert = require("node:assert/strict");

module.exports = async function verifyUsageModelHistory(app,page,workspace) {
  const {withSession}=await import("../../../packages/engine/sessions.js");
  const home=await app.evaluate(()=>process.env.CODEFACTORY_HOME);
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.title="Archived model history";
    session.messages=[{role:"user",content:"Compare the recorded calls."}];
    session.ledger=Array.from({length:370},(_,i)=>({
      model:i<210 && i%2===0 ? "early" : "recent",
      status:i===200 || i===369 ? "failed" : "success",
      ...(i===369 ? {durationMs:12850} : i===200 ? {durationMs:425} : i===8 ? {durationMs:48000} : {}),
      kind:"completion",usage:{inputTokens:i===5 ? 500 : 16,outputTokens:4},
      cost:{amount:i===3 ? 5 : 0.02,currency:"USD",source:"measured"},
    }));
    await save();
    return session.sessionId;
  });
  await page.locator("#new").click();
  await page.locator('[data-session-id="'+id+'"]').click();
  await page.locator("#chat").getByText("Compare the recorded calls.",{exact:true}).waitFor();
  await page.locator("#openInsights").click();
  const section=page.locator("#usageInferenceDetails");
  if (await section.getAttribute("open")===null) await section.locator(":scope > summary").click();
  const bars=section.locator("#inferenceChart button");
  await section.locator('#inferenceChart [data-index="370"][aria-pressed="true"]').waitFor();
  assert.equal(await bars.count(),100);
  const latest=section.locator('#inferenceChart [data-index="370"]');
  const seconds=(12.85).toLocaleString(undefined,{maximumFractionDigits:2})+" s";
  assert.ok((await latest.getAttribute("title")).includes("Duration: "+seconds));
  assert.equal(await latest.getAttribute("aria-label"),await latest.getAttribute("title"));
  assert.equal(await section.locator("#selectedInferenceModel").innerText(),"recent");
  assert.equal(await section.locator("#selectedInferenceDuration").innerText(),seconds);
  const chart=section.locator("#inferenceChart");
  const range=section.locator("#visibleInferences");
  await range.filter({hasText:/–370 in view/}).waitFor();
  assert.equal(await latest.getAttribute("data-failed"),"true");
  await latest.press("Home");
  await range.filter({hasText:/Calls 271–/}).waitFor();
  await bars.first().press("End");
  await range.filter({hasText:/–370 in view/}).waitFor();
  await chart.evaluate(node=>{node.scrollLeft=0;});
  await range.filter({hasText:/Calls 271–/}).waitFor();
  await section.getByRole("button",{name:"Selected · #370"}).click();
  await range.filter({hasText:/–370 in view/}).waitFor();
  assert.ok(await latest.evaluate(node=>document.activeElement===node));
  const chartTop=(await chart.boundingBox()).y;
  assert.ok(chartTop-(await section.locator("#inferenceModel").boundingBox()).y<75);
  assert.ok(await section.locator("#insightStart").isHidden());
  assert.equal(await section.locator('#inferenceChart [aria-label*=" · early · "]').count(),0);
  const model=section.locator("#inferenceModel"), earlier=section.locator("#olderInferences"), newer=section.locator("#newerInferences");
  const order=section.locator("#inferenceOrder");
  const waitSelected=index=>section.locator('#inferenceChart [data-index="'+index+'"][aria-pressed="true"]').waitFor();
  await order.selectOption({label:"Slowest"});
  await waitSelected(9);
  assert.ok(await section.locator("#inferenceViewport").isHidden());
  assert.equal(await bars.count(),3);
  await bars.nth(1).click();
  assert.equal(JSON.parse(await section.locator("#inferenceJson").textContent()).index,370);
  await order.selectOption({label:"Most expensive"});
  await waitSelected(4);
  await order.selectOption({label:"Most tokens"});
  await waitSelected(6);
  assert.ok(await chart.evaluate(node=>node.scrollHeight>node.clientHeight && getComputedStyle(node).overflowY==="auto"),
    "Ranked rows scroll within the chart, keeping details below them visible");
  await earlier.click();
  await waitSelected(361);
  await newer.click();
  await waitSelected(6);
  await order.selectOption({label:"Chronological"});
  await waitSelected(370);
  const budget=page.locator("#usageBudgetDetails");
  if (await budget.getAttribute("open")===null) await budget.locator(":scope > summary").click();
  await budget.locator("#budgetCurrency").fill("EUR");
  await budget.locator("#budgetAmount").fill("123.45");
  await model.selectOption({label:"early"});
  await waitSelected(209);
  assert.equal(await section.locator("#selectedInferenceDuration").textContent(),"Not recorded");
  assert.equal(await bars.count(),100);
  assert.equal(await budget.locator("#budgetCurrency").inputValue(),"EUR");
  assert.equal(await budget.locator("#budgetAmount").inputValue(),"123.45");
  assert.ok(await section.locator('#inferenceChart [aria-pressed="true"]').evaluate(bar=>{
    const bounds=bar.parentElement.getBoundingClientRect(),selected=bar.getBoundingClientRect();
    return selected.left>=bounds.left-1 && selected.right<=bounds.right+1;
  }));
  assert.equal(await section.locator('#inferenceChart [aria-label*=" · recent · "]').count(),0);
  assert.match(await section.locator("#inferencePage").textContent(),/100 of 105 matching calls/);
  await section.locator("#inferenceHistoryStats summary").click();
  assert.match(await section.locator("#inferenceTotals").textContent(),/105 recorded calls/);
  await earlier.click();
  await waitSelected(9);
  assert.deepEqual(await bars.evaluateAll(nodes=>nodes.map(node=>Number(node.dataset.index))),[1,3,5,7,9]);
  assert.ok(await earlier.isHidden());
  await newer.click();
  await waitSelected(209);
  assert.ok(await newer.isHidden());
  const failed=section.getByRole("button",{name:"Failed calls (1)",exact:true});
  await failed.click();
  await waitSelected(201);
  assert.equal(await section.locator("#inferenceChart").getAttribute("data-layout"),"rows");
  assert.equal(await bars.locator('[data-label="Duration"]').textContent(),"425 ms");
  const debug=JSON.parse(await section.locator("#inferenceDebug[open] #inferenceJson").innerText());
  assert.deepEqual([debug.index,debug.model,debug.status],[201,"early","failed"]);
  assert.equal(await bars.count(),1);
  assert.ok(await earlier.isHidden());
  await model.selectOption({label:"All models"});
  await waitSelected(370);
  assert.equal(await bars.count(),2);
  await bars.last().focus();
  await bars.last().press("ArrowUp");
  await waitSelected(201);
  assert.equal(JSON.parse(await section.locator("#inferenceJson").textContent()).index,201);
  await section.getByRole("button",{name:"Failed calls (2)",exact:true}).click();
  await section.locator('#inferenceChart [data-index="369"]').waitFor();
  assert.equal(await bars.count(),100);
  await page.locator("#closeInsights").click();
  await page.locator("#new").click();
  console.log("Usage history finds all 105 earlier model calls, pages through them, and opens Debug on the selected model's failed call.");
};
