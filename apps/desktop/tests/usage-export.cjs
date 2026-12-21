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
    await panel.getByRole("button",{name:"Copy summary"}).click();
    await panel.locator("#summaryStatus").filter({hasText:"Summary copied"}).waitFor();
    const copied=await app.evaluate(()=>globalThis.usageTestActions.text);
    assert.ok(copied.includes("Provider calls: "+calls));
    assert.ok(copied.includes("Spending threshold: USD 5"));
    assert.match(copied,/\| \d+ \| sample \| suggestion \| success \| 30 \| 20 \| 50 \| 10 \| 0 \| USD 0\.02 \(measured\) \|/);
    assert.doesNotMatch(copied,/Check cache accounting in the usage fixture|hello/);
    await panel.getByRole("button",{name:"Export Markdown"}).click();
    await panel.locator("#summaryStatus").filter({hasText:path.basename(file)}).waitFor();
    assert.equal(await fs.readFile(file,"utf8"),copied);
  } finally {
    await app.evaluate(({clipboard,dialog})=>{
      clipboard.writeText=globalThis.usageTestActions.copy;
      dialog.showSaveDialog=globalThis.usageTestActions.save;
      delete globalThis.usageTestActions;
    });
  }
};
