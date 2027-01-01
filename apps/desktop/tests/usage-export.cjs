const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyUsageExport(app,panel,home,calls) {
  const file=path.join(home,"usage-summary.md");
  await app.evaluate(({clipboard,dialog},file)=>{
    const state={copy:clipboard.writeText,save:dialog.showSaveDialog};
    globalThis.usageTestActions=state;
    const capture=text=>{state.text=text;};
    clipboard.writeText=capture;
    if (clipboard.writeText!==capture) throw Error("Could not isolate the clipboard for the usage summary test.");
    dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
  },file);
  try {
    await panel.getByRole("button",{name:"Copy whole conversation summary"}).click();
    await panel.locator("#summaryStatus").filter({hasText:"Summary copied"}).waitFor();
    const copied=await app.evaluate(()=>globalThis.usageTestActions.text);
    assert.ok(copied.includes("Provider calls: "+calls));
    assert.ok(copied.includes("Spending threshold: USD 5"));
    assert.match(copied,/\| \d+ \| sample \| suggestion \| success \| 30 \| 20 \| 50 \| 10 \| 0 \| USD 0\.02 \(measured\) \|/);
    assert.doesNotMatch(copied,/Check cache accounting in the usage fixture|hello/);
    await panel.getByRole("button",{name:"Export summary (Markdown)"}).click();
    await panel.locator("#summaryStatus").filter({hasText:path.basename(file)}).waitFor();
    assert.equal(await fs.readFile(file,"utf8"),copied);
  } finally {
    await app.evaluate(({clipboard,dialog})=>{
      clipboard.writeText=globalThis.usageTestActions.copy;
      dialog.showSaveDialog=globalThis.usageTestActions.save;
      delete globalThis.usageTestActions;
    });
  }
  const page=panel.page(), trigger=page.locator("#openInsights");
  const close=panel.getByRole("button",{name:"Close conversation usage"});
  await panel.locator(".insights-body").evaluate(body=>{body.scrollTop=body.scrollHeight;});
  assert.ok(await close.evaluate(button=>{
    const rect=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
  }),"Usage close button remains reachable after scrolling");
  const history=await panel.locator("#usageInferenceDetails").evaluate(section=>Number(section.open));
  const reopened=await panel.evaluate(async dialog=>{
    const trigger=document.getElementById("openInsights");
    const previousClose=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    // Reopen in the same task so Chromium still owes the preceding close event.
    dialog.querySelector("#closeInsights").click();
    const focusRestored=document.activeElement===trigger;
    trigger.click();
    const expandedAtOpen=dialog.querySelectorAll(".usage-section[open]").length;
    const topAtOpen=dialog.querySelector(".insights-body").scrollTop;
    const requests=dialog.querySelector("#usageRequestDetails");
    if (!requests.open) requests.querySelector("summary").click();
    const requestsOpened=requests.open;
    await previousClose;
    return {focusRestored,expandedAtOpen,topAtOpen,dialogOpen:dialog.open,requestsOpened,requestsOpen:requests.open};
  });
  assert.deepEqual(reopened,{focusRestored:true,expandedAtOpen:history,topAtOpen:0,dialogOpen:true,requestsOpened:true,requestsOpen:true});
  await close.click();
  assert.ok(await trigger.evaluate(button=>button===document.activeElement));
  await trigger.press("Enter");
  await panel.waitFor();
  assert.equal(await panel.locator(".usage-section[open]").count(),history);
  await close.press("Escape");
  assert.ok(await trigger.evaluate(button=>button===document.activeElement));
  await trigger.press("Enter");
};
