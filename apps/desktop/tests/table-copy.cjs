const assert = require("node:assert/strict");

module.exports = async function verifyTableCopy(page,emit,readClipboard) {
  const markdown = [
    "| Item | Notes | Count |",
    "| :--- | --- | ---: |",
    '| **Flag** | A\\|B | `2` |',
    '| [Guide](https://example.test/) | Say "hi"\there | |',
  ].join("\r\n");
  const sheet = ['Item\tNotes\tCount','Flag\tA|B\t2','Guide\t"Say ""hi""\there"\t'].join("\r\n");
  await emit({type:"clear"},{type:"running"},{type:"delta",text:markdown.slice(0,39)},
    {type:"delta",text:markdown.slice(39)+"\n\n| Second |\n| --- |\n| Other |"},{type:"finished"});
  const tables = page.getByRole("region",{name:"Table",exact:true});
  const first = tables.first(), trigger = first.getByRole("button",{name:"Copy table",exact:true});
  await tables.nth(1).waitFor();
  await first.hover();
  assert.equal(await trigger.evaluate(node=>getComputedStyle(node).opacity),"1");
  await trigger.click();
  await first.getByRole("button",{name:"Copy for spreadsheet",exact:true}).click();
  await first.getByRole("status").getByText("Copied",{exact:true}).waitFor();
  assert.equal(await readClipboard(),sheet);

  await page.mouse.move(0,0);
  await first.focus();
  assert.equal(await trigger.evaluate(node=>getComputedStyle(node).opacity),"1");
  await trigger.press("Enter");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").textContent(),"Copy for spreadsheet");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").textContent(),"Copy as Markdown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(()=>document.activeElement?.textContent==="Copy table");
  const menu = first.getByRole("group",{name:"Copy table format"});
  assert.ok(await menu.isHidden());
  assert.equal(await readClipboard(),markdown+"\n");

  const second = tables.nth(1);
  await second.getByRole("button",{name:"Copy table",exact:true}).press("Space");
  await second.getByRole("button",{name:"Copy as Markdown",exact:true}).click();
  await second.getByText("Copied",{exact:true}).waitFor();
  assert.equal(await readClipboard(),"| Second |\n| --- |\n| Other |");
  console.log("Table copy preserved spreadsheet cells and original Markdown for each table by mouse and keyboard.");
};
