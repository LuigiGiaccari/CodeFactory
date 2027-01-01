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
  assert.equal(await first.locator("tbody code").evaluate(code=>getComputedStyle(code).fontWeight),"400");
  const row=first.locator("tbody tr").last();
  await row.hover();
  assert.ok(await row.evaluate(node=>{
    const [label,value]=node.cells;
    return getComputedStyle(label).borderRightWidth==="0px" &&
      getComputedStyle(label).backgroundColor===getComputedStyle(value).backgroundColor &&
      getComputedStyle(value).backgroundColor!==getComputedStyle(node.previousElementSibling.cells[1]).backgroundColor;
  }),"Hover tracks the whole row across the pinned label and values");
  assert.ok(await first.evaluate(el=>el.querySelector(".table-toolbar").getBoundingClientRect().top <
    el.querySelector("table").getBoundingClientRect().bottom),"Copy shares the table row when space permits");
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
  await first.getByRole("button",{name:"Expand table"}).click();
  const expanded=page.locator("dialog.expanded-table");
  await expanded.getByRole("button",{name:"Find in table"}).click();
  const filter=expanded.getByRole("searchbox");
  await filter.fill("Flag");
  await expanded.getByRole("button",{name:"Copy 1 matching row",exact:true}).click();
  await expanded.locator(".copy-columns summary").click();
  await expanded.locator(".copy-columns label").filter({hasText:"Count"}).locator("input").uncheck();
  await expanded.getByRole("button",{name:"Copy 1 matching row as Markdown",exact:true}).click();
  assert.equal(await readClipboard(),"| Item | Notes |\r\n| :--- | --- |\r\n| **Flag** | A\\|B |\r\n");
  await expanded.getByRole("button",{name:"Copy 1 row × 2 columns",exact:true}).click();
  await expanded.getByRole("button",{name:"Copy all 2 rows for spreadsheet",exact:true}).click();
  assert.equal(await readClipboard(),'Item\tNotes\r\nFlag\tA|B\r\nGuide\t"Say ""hi""\there"');
  await expanded.getByRole("button",{name:"Read row",exact:true}).click();
  const details=expanded.getByRole("dialog",{name:"Row details"});
  assert.equal(await details.getByRole("button",{name:"Copy full record (3 fields)"}).innerText(),"Copy all 3 fields");
  assert.equal(await details.getByRole("button",{name:"Copy selected fields (2)"}).innerText(),"Copy selected (2)");
  assert.ok(await details.locator(".source-order-note").isVisible());
  await details.getByRole("button",{name:"Next row"}).click();
  assert.ok(await details.getByRole("button",{name:"Go to source row 2"}).isVisible());
  assert.equal(await details.locator("dd").first().textContent(),"Guide");
  assert.equal(await expanded.locator("tr[data-table-match] td").first().innerText(),"Guide");
  const copyField=details.getByRole("button",{name:"Copy value for Item"});
  const beforeCopy=await copyField.boundingBox();
  await copyField.click();
  await copyField.locator('use[href="#cf-icon-reviewed"]').waitFor();
  assert.deepEqual(await copyField.boundingBox(),beforeCopy);
  assert.equal(await readClipboard(),"Guide");
  await details.getByRole("button",{name:"Selected fields only"}).click();
  assert.equal(await details.locator("dt.chosen-field").count(),2);
  assert.equal(await details.locator("dd").count(),2);
  await details.getByRole("button",{name:"Copy selected fields (2)"}).click();
  assert.doesNotMatch(await readClipboard(),/Count:/);
  await details.getByRole("button",{name:"Copy full record (3 fields)"}).click();
  assert.match(await readClipboard(),/^Item: Guide\nNotes: /);
  await details.getByRole("button",{name:"Close row"}).click();
  await expanded.locator("tbody tr[data-table-match]:focus").filter({hasText:"Guide"}).waitFor();
  await expanded.getByRole("button",{name:"Read row",exact:true}).click();
  assert.equal(await details.locator("dd").first().textContent(),"Guide");
  await details.getByRole("button",{name:"Close row"}).click();
  await details.waitFor({state:"detached"});
  await expanded.getByRole("button",{name:"Close table",exact:true}).click();
  await expanded.waitFor({state:"detached"});
  await first.getByRole("button",{name:"Copy 2 rows × 2 columns",exact:true}).click();
  await first.getByRole("button",{name:"Copy last 1 row as Markdown"}).click();
  assert.equal(await readClipboard(),"| Item | Notes |\r\n| :--- | --- |\r\n| **Flag** | A\\|B |\r\n");
  await first.getByRole("button",{name:"Expand table"}).click();
  assert.equal(await filter.inputValue(),"Flag");
  await expanded.getByRole("button",{name:"Reset table view"}).click();
  await expanded.getByRole("button",{name:"Read first row",exact:true}).click();
  assert.equal(await details.locator("dd").first().textContent(),"Flag");
  await details.getByRole("button",{name:"Close row"}).click();
  // Closing row details restores focus asynchronously before heading shortcuts work.
  await details.waitFor({state:"detached"});
  const heading=expanded.locator("thead th").first();
  await heading.press("Enter");
  assert.equal(await heading.getAttribute("aria-sort"),"ascending");
  await heading.press("Enter");
  assert.equal(await heading.getAttribute("aria-sort"),"descending");
  assert.equal(await expanded.locator("tbody tr:first-child td").first().textContent(),"Guide");
  await expanded.getByRole("button",{name:"Copy table",exact:true}).click();
  await expanded.getByText("Copy as Markdown",{exact:true}).click();
  const copied=(await readClipboard()).trim().split(/\r?\n/);
  assert.deepEqual(copied.slice(2),markdown.split("\r\n").slice(2).reverse());
  await heading.press("Enter");
  assert.equal(await expanded.locator("tbody tr:first-child td").first().textContent(),"Flag");
  await expanded.getByRole("button",{name:"Find in table"}).click();
  await filter.fill("Notes");
  await expanded.getByRole("button",{name:"Read first row",exact:true}).waitFor();
  await expanded.getByText("Column heading matched · 0 data rows").waitFor();
  await expanded.getByLabel("Matching rows only").check();
  await expanded.getByText("Column heading matched · 0 data rows").waitFor();
  assert.equal(await expanded.getByRole("button",{name:"Search the matched column"}).innerText(),"Search Notes");
  await expanded.getByRole("button",{name:"Search the matched column"}).click();
  assert.equal(await expanded.getByLabel("Search column").inputValue(),"1");
  await expanded.getByLabel("Search column").selectOption("");
  await filter.fill("Flag");
  await expanded.getByLabel("Matching rows only").check();
  const filtered=expanded.getByRole("button",{name:"Copy 1 row",exact:true});
  await filtered.click();
  await expanded.getByRole("button",{name:"Copy 1 row as Markdown",exact:true}).click();
  assert.equal(await readClipboard(),markdown.split("\r\n").slice(0,3).join("\r\n")+"\r\n");
  await filter.fill("Guide");
  await expanded.getByLabel("Search column").selectOption({label:"Notes · 0"});
  assert.equal(await expanded.locator("tbody tr:visible").count(),0);
  await expanded.getByLabel("Search column").selectOption({label:"Item · 1"});
  await expanded.getByLabel("Cell matching").selectOption("exact");
  await filter.fill("Guid");
  assert.equal(await expanded.locator("tbody tr:visible").count(),0);
  await filter.fill("Guide");
  await filtered.click();
  await expanded.getByRole("button",{name:"Copy 1 row for spreadsheet",exact:true}).click();
  assert.equal(await readClipboard(),sheet.split("\r\n").filter((_,i)=>i!==1).join("\r\n"));
  await filter.fill("missing");
  assert.equal(await expanded.locator("tbody tr:visible").count(),0);
  assert.ok(await expanded.getByRole("button",{name:"Clear table search"}).isVisible());
  await expanded.getByRole("button",{name:"Copy matching rows (0)",exact:true}).click();
  await expanded.getByText("Include 2 hidden rows",{exact:true}).waitFor();
  assert.ok(await expanded.getByRole("button",{name:"Copy 0 rows as Markdown",exact:true}).isDisabled());
  await expanded.getByRole("button",{name:"Copy all 2 rows as Markdown",exact:true}).click();
  assert.equal(await readClipboard(),markdown+"\n");
  await expanded.getByRole("button",{name:"Close table",exact:true}).click();
  await expanded.waitFor({state:"detached"});
  assert.equal(await first.locator("tbody tr:visible").count(),2);

  const second = tables.nth(1);
  await second.getByRole("button",{name:"Copy table",exact:true}).press("Space");
  await second.getByRole("button",{name:"Copy as Markdown",exact:true}).click();
  await second.getByText("Copied",{exact:true}).waitFor();
  assert.equal(await readClipboard(),"| Second |\n| --- |\n| Other |");
  await emit({type:"clear"},{type:"running"},{type:"delta",text:
    "| Ledger | Net | Tax | Status | Settlement reference |\n| --- | --- | ---: | --- | --- |\n| EU services | 106.80 | 12.40 | Matched | settlement-2026-09-18-EU |"},{type:"finished"});
  const region=tables.first();
  await region.locator("tbody td").last().waitFor();
  const metrics=await region.evaluate(wrapper=>{
    wrapper.style.maxWidth="18rem";
    const [identifier,value]=wrapper.querySelector("tbody tr").cells;
    const left=identifier.getBoundingClientRect().left;
    wrapper.scrollLeft=wrapper.scrollWidth;
    return {scrolled:wrapper.scrollLeft,pinned:Math.abs(identifier.getBoundingClientRect().left-left)<2,
      wrapping:getComputedStyle(value).whiteSpace,alignment:getComputedStyle(value).textAlign};
  });
  assert.ok(metrics.scrolled>0 && metrics.pinned);
  assert.equal(metrics.wrapping,"nowrap");
  assert.equal(metrics.alignment,"end");
  await region.evaluate(wrapper=>{wrapper.scrollLeft=0;});
  const right=region.getByRole("button",{name:"Scroll table right"});
  await right.waitFor();
  const range=region.locator(".table-range");
  // Wait for the scroll event to report the left edge before testing navigation.
  await region.locator(":scope[data-more-right]:not([data-more-left]) .table-range")
    .filter({hasText:/^Cols 1(?:–\d+)? of 5$/}).waitFor();
  assert.notEqual(await region.getAttribute("data-more-right"),null);
  await region.locator(":scope:not([data-panning]) .table-range").waitFor();
  assert.ok(await region.evaluate(el=>{
    const table=el.querySelector("table"), end=el.getBoundingClientRect().left+el.clientWidth;
    const clipped=Array.from(table.tHead.rows[0].cells).findIndex(cell=>cell.getBoundingClientRect().right>end+1);
    return getComputedStyle(el,"::before").content==="none" && el.scrollHeight<=el.clientHeight+1 &&
      (clipped<=1 || table.style.clipPath.startsWith("inset("));
  }),"Settled pages hide partial columns with a single forward control");
  const firstRange=await range.innerText();
  assert.equal(await region.getByRole("button",{name:"Expand table"}).evaluate(el=>getComputedStyle(el).opacity),"1");
  await right.press("Enter");
  assert.ok(await region.evaluate(wrapper=>wrapper.scrollLeft>0));
  assert.ok(await region.evaluate(wrapper=>{
    const [key,...columns]=wrapper.querySelector("thead tr").cells;
    return columns.some(cell=>Math.abs(cell.getBoundingClientRect().left-key.getBoundingClientRect().right)<1.1);
  }),"Paging aligns a complete column beside the pinned key");
  await page.waitForFunction(text=>{
    const scroller=document.querySelector("#chat .reply-table[data-more-left]");
    return scroller && scroller.querySelector(".table-range").textContent!==text;
  },firstRange);
  assert.match(await range.innerText(),/pinned · (?:Cols \d+(?:–\d+)?|Partial column) of 5/);
  assert.ok(await range.locator("svg").isVisible());
  const aligned=await region.evaluate(wrapper=>wrapper.scrollLeft);
  await region.getByRole("button",{name:"Expand table"}).click();
  await expanded.waitFor();
  assert.ok(await expanded.evaluate(dialog=>{
    const [identifier,...cells]=dialog.querySelector("thead tr").cells;
    const edge=identifier.getBoundingClientRect().right;
    const toolbar=dialog.querySelector(".expanded-table-tools");
    const bar=dialog.querySelector(".table-toolbar");
    return cells.some(cell=>Math.abs(cell.getBoundingClientRect().left-edge)<1.1) &&
      toolbar.querySelector("button:last-of-type").getAttribute("aria-label")==="Close table" &&
      !!toolbar.querySelector(".table-title").textContent &&
      ["Reset table view","Find in table","Read row"].every(name=>bar.querySelector('[aria-label="'+name+'"]'));
  }),"Expanding keeps a whole column beside the frozen key, with Reset next to Copy");
  await expanded.getByRole("button",{name:"Close table",exact:true}).click();
  await expanded.waitFor({state:"detached"});
  assert.equal(await region.evaluate(wrapper=>wrapper.scrollLeft),aligned);
  await region.getByRole("button",{name:"Scroll table left"}).click();
  assert.equal(await region.evaluate(wrapper=>wrapper.scrollLeft),0);
  await region.getByRole("button",{name:"Expand table"}).click();
  const scroller=expanded.locator(".reply-table");
  assert.equal(await scroller.evaluate(el=>el.scrollLeft),0,"Reopening follows the new position in chat");
  await scroller.press("ArrowRight");
  assert.ok(await scroller.evaluate(el=>{
    const [identifier,...cells]=el.querySelector("thead tr").cells;
    return el.scrollLeft>0 && cells.some(cell=>Math.abs(cell.getBoundingClientRect().left-identifier.getBoundingClientRect().right)<1.1);
  }),"Keyboard paging also preserves the frozen edge");
  await scroller.evaluate(el=>{el.scrollLeft-=12;});
  await scroller.press("ArrowDown");
  assert.ok(await scroller.evaluate(el=>{
    const [identifier,...cells]=el.querySelector("thead tr").cells;
    return el.scrollLeft>0 && cells.some(cell=>Math.abs(cell.getBoundingClientRect().left-identifier.getBoundingClientRect().right)<1.1);
  }),"Keyboard selection after a free pan restores an intact column");
  await scroller.press("ArrowLeft");
  assert.equal(await scroller.evaluate(el=>el.scrollLeft),0);
  await scroller.evaluate(el=>{el.scrollLeft=el.scrollWidth;});
  await expanded.locator(".reply-table:not([data-more-right])").waitFor();
  assert.equal(await scroller.evaluate(el=>getComputedStyle(el,"::before").content),"none");
  await scroller.evaluate(el=>{el.scrollLeft=0;});
  await expanded.getByRole("button",{name:"Close table",exact:true}).click();
  await expanded.waitFor({state:"detached"});
  await region.press("Control+f");
  await page.locator("#transcriptQuery").fill("settlement-2026-09-18-EU");
  await page.locator("#transcriptMatchCount").getByText("1 of 1",{exact:true}).waitFor();
  assert.ok(await region.evaluate(wrapper=>{
    const [range]=CSS.highlights.get("transcript-current");
    const match=range.getBoundingClientRect();
    return wrapper.scrollLeft>0 && match.left>=wrapper.querySelector("tbody td").getBoundingClientRect().right-1 &&
      match.left<wrapper.getBoundingClientRect().right;
  }));
  await page.locator("#transcriptQuery").press("Escape");
  const many=Array.from({length:50},(_,i)=>"| Account "+i+" | Denver | Seattle | 18.20 | November |");
  await emit({type:"clear"},{type:"running"},{type:"delta",text:
    ["| Ledger | From | To | Amount | Date |","| --- | --- | --- | ---: | --- |",...many].join("\n")},{type:"finished"});
  await region.locator("tbody tr").nth(49).waitFor();
  assert.ok(await region.evaluate(el=>el.scrollHeight<=el.clientHeight+1),
    "The transcript owns vertical scrolling until Expand is used");
  await region.evaluate(el=>{
    const chat=el.closest("#chat");
    el.style.maxWidth="18rem";
    chat.scrollTop+=el.getBoundingClientRect().top-chat.getBoundingClientRect().top+320;
    el.scrollLeft=el.scrollWidth;
  });
  await page.waitForFunction(()=>{
    const chat=document.getElementById("chat"), wrapper=chat.querySelector(".reply-table");
    const [first,,,amount]=wrapper.querySelector("thead tr").cells;
    const value=wrapper.querySelector("tbody tr").cells[3];
    return wrapper.scrollLeft>0 && [first,amount].every(cell=>
      Math.abs(cell.getBoundingClientRect().top-chat.getBoundingClientRect().top)<2) &&
      Math.abs(first.getBoundingClientRect().left-wrapper.getBoundingClientRect().left)<2 &&
      Math.abs(amount.getBoundingClientRect().left-value.getBoundingClientRect().left)<2;
  });
  await region.evaluate(el=>{el.style.maxWidth="";el.scrollLeft=0;});
  const expand=region.getByRole("button",{name:"Expand table"});
  await expand.click();
  const dialog=page.getByRole("dialog",{name:"Expanded table"});
  await dialog.waitFor();
  assert.equal(await dialog.locator(".table-title").textContent(),"Ledger");
  await dialog.locator(".reply-table").press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await dialog.locator("tbody tr:focus td").first().innerText(),"Account 1");
  await dialog.locator(".reply-table").focus();
  assert.ok(await dialog.locator(".reply-table").evaluate(el=>{
    el.scrollTop=180;
    return el.scrollTop>0 && Math.abs(el.querySelector("th").getBoundingClientRect().top-el.getBoundingClientRect().top)<2;
  }));
  await dialog.locator(".reply-table").evaluate(el=>{el.style.maxWidth="18rem";});
  await page.keyboard.press("Control+f");
  const query=dialog.getByRole("searchbox",{name:"Find in table"});
  const status=dialog.locator(".table-search [role=status]");
  await query.fill("november");
  assert.equal(await status.textContent(),"1 of 50");
  await query.press("Shift+Enter");
  assert.equal(await status.textContent(),"50 of 50");
  assert.equal(await dialog.locator("tbody tr[data-table-match]").evaluate(row=>row.sectionRowIndex),49);
  assert.ok(await dialog.locator(".reply-table").evaluate(el=>{
    const [range]=CSS.highlights.get("table-current");
    const match=range.getBoundingClientRect(), box=el.getBoundingClientRect();
    return el.scrollLeft>0 && match.left>=el.querySelector("th").getBoundingClientRect().right-1 &&
      match.right<=box.right+1 && match.top>=el.querySelector("th").getBoundingClientRect().bottom-1 &&
      match.bottom<=box.bottom+1;
  }));
  await query.press("Enter");
  assert.equal(await status.textContent(),"1 of 50");
  await dialog.getByLabel("Cell matching").selectOption("words");
  await query.fill("November Seattle 49");
  assert.equal(await status.textContent(),"1 of 1");
  await dialog.locator(".table-filter input").check();
  await query.fill("November Seattle 77");
  assert.equal(await dialog.locator("tbody tr:visible").count(),0);
  assert.match(await dialog.locator(".table-toolbar .transcript-copy:visible").innerText(),/matching rows \(0\)/);
  await dialog.locator(".table-filter input").uncheck();
  await dialog.getByLabel("Cell matching").selectOption("contains");
  await query.fill("18.20[");
  assert.equal(await status.textContent(),"No matches");
  await query.press("Escape");
  assert.ok(await query.isHidden() && await dialog.isVisible());
  assert.ok(await page.evaluate(()=>!CSS.highlights.has("table-current") && !CSS.highlights.has("table-results")));
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.ok(await expand.evaluate(el=>document.activeElement===el));
  assert.equal(await region.locator("tbody tr").count(),50);
  const results="| Notes | Result | Status |\n| --- | --- | --- |\n| Pass | Pass | Review |\n| Review | Failed | Needs review |\n| Fail | `Pass` | 0.01 |\n| Dec 23 10:30 | 2026-12-24 03:10 | `Dec 23 21:00` |";
  await emit({type:"clear"},{type:"running"},{type:"delta",text:results},{type:"finished"});
  await region.locator("tbody tr").nth(3).waitFor();
  assert.deepEqual(await region.locator(".table-date").allTextContents(),["Dec 23 ","2026-12-24 "],
    "Date styling preserves both sides of midnight and skips inline code");
  assert.equal(await region.locator("tbody tr").last().locator("td > span[data-reply-path]").count(),0,
    "The hours in a clock value must not become a file link");
  assert.deepEqual(await region.locator("td[data-verdict]").evaluateAll(cells=>cells.map(cell=>[cell.dataset.verdict,cell.textContent])),
    [["pass","Pass"],["review","Review"],["fail","Failed"]],"Only explicit verdicts in result columns get an icon");
  await region.getByRole("button",{name:"Copy table",exact:true}).press("Space");
  await region.getByRole("button",{name:"Copy for spreadsheet",exact:true}).click();
  await region.getByText("Copied",{exact:true}).waitFor();
  assert.equal(await readClipboard(),"Notes\tResult\tStatus\r\nPass\tPass\tReview\r\nReview\tFailed\tNeeds review\r\nFail\tPass\t0.01\r\nDec 23 10:30\t2026-12-24 03:10\tDec 23 21:00");
  assert.equal(await region.locator("table").getAttribute("data-shared-date"),null);
  const readings="| Time | Expected | Actual |\n| --- | --- | --- |\n| Dec 23 10:30 | 0.00 | 0.01 |\n| Dec 23 11:30 | 9.40 | 9.40 |";
  await emit({type:"clear"},{type:"running"},{type:"delta",text:readings},{type:"finished"});
  await region.locator("table[data-shared-date]").waitFor();
  assert.equal(await region.locator("th").first().getAttribute("data-shared-date"),"Dec 23");
  assert.deepEqual(await region.locator(".changed-digit").allTextContents(),["1"]);
  await region.getByRole("button",{name:"Copy table",exact:true}).press("Space");
  await region.getByRole("button",{name:"Copy for spreadsheet",exact:true}).click();
  await region.getByText("Copied",{exact:true}).waitFor();
  assert.equal(await readClipboard(),"Time\tExpected\tActual\r\nDec 23 10:30\t0.00\t0.01\r\nDec 23 11:30\t9.40\t9.40");
  console.log("Table copy preserved spreadsheet cells and original Markdown for each table by mouse and keyboard.");
};
