const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyFileTextSearch(page,workspace) {
  const query = "invoiceMismatch", file = "src/reconcile.js";
  const line = "const invoiceMismatchCount = report(\"" + query + "\");";
  const content = "// invoice record\r\n".repeat(6300) + line + "\r\n";
  await fs.writeFile(path.join(workspace,file),content);
  await fs.writeFile(path.join(workspace,"examples","diagnostics.txt"),query);
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator("#sideFindText").click();
  const input = page.locator("#fileTextInput"), results = page.locator("#fileTextResults");
  await input.fill(query);
  const hit = results.locator('[data-path="src/reconcile.js"]');
  await hit.waitFor();
  assert.equal(await hit.locator("code .syntax-keyword").first().textContent(),"const");
  assert.equal(await hit.locator("mark").count(),2);
  assert.equal(await results.locator('button[data-path$=".txt"] [class^="syntax-"]').count(),0);
  await page.locator("#fileTextNextFile").click();
  assert.equal(await page.locator("#fileTextFileIndex").evaluate(e=>e.selectedIndex),1);
  await page.locator("#fileTextPreviousFile").click();
  assert.equal(await page.locator("#fileTextFileIndex").evaluate(e=>e.selectedIndex),0);
  assert.deepEqual((await results.locator("summary").evaluateAll(items=>items.map(item=>item.title))).sort(),["examples/diagnostics.txt",file]);
  const disclosure = results.locator('summary[title="src/reconcile.js"]');
  assert.equal(await disclosure.locator("small").textContent(),"2 hits · 1 line");
  assert.equal(await results.locator('summary[title="examples/diagnostics.txt"] small').textContent(),"1 hit");
  const single=results.locator('button[data-path="examples/diagnostics.txt"]');
  assert.equal(await single.locator(".file-text-path").innerText(),"examples/diagnostics.txt");
  assert.ok(await single.evaluate(button=>{
    const row=button.closest("details").getBoundingClientRect();
    const path=button.querySelector(".file-text-path").getBoundingClientRect();
    const mark=button.querySelector("mark").getBoundingClientRect();
    return row.height<=34 && path.width>0 && path.left>mark.left && path.top<mark.bottom;
  }),"A single hit fits the path and highlighted snippet in one compact row");
  assert.ok(await disclosure.evaluate(header=>{
    const name=header.querySelector("strong").getBoundingClientRect();
    const directory=header.querySelector("span").getBoundingClientRect();
    const count=header.querySelector("small").getBoundingClientRect();
    return getComputedStyle(header).position==="sticky" && directory.left>=name.right &&
      directory.right<=count.left && header.getBoundingClientRect().right-count.right<10;
  }),"Sticky file headings keep the directory by the filename and counts at the right edge");
  assert.ok(await page.locator("#fileTextStatus").evaluate(status=>{
    const word=document.getElementById("fileTextWholeWord").getBoundingClientRect();
    const box=status.getBoundingClientRect();
    return box.top<word.bottom && box.bottom>word.top;
  }),"Short totals share the options row");
  await disclosure.press("Enter");
  assert.equal(await hit.isVisible(),false);
  await disclosure.press("Space");
  await hit.waitFor();
  assert.equal(await hit.getAttribute("data-line"),"6301");
  assert.deepEqual(await hit.locator("mark").allTextContents(),[query,query]);
  await input.press("ArrowDown");
  const targets=results.locator("mark[data-target]");
  assert.equal(await targets.count(),1);
  assert.ok(await targets.evaluate(mark=>mark.closest("button")===document.activeElement));
  await page.keyboard.press("F3");
  assert.ok(await targets.evaluate(mark=>mark===document.querySelectorAll("#fileTextResults details[open] mark")[1]));
  await page.keyboard.press("Shift+F3");
  assert.ok(await results.locator("button").first().evaluate(row =>
    row === document.activeElement && getComputedStyle(row).outlineStyle === "solid" &&
    getComputedStyle(row).backgroundColor !== getComputedStyle(row.querySelector("mark")).backgroundColor));
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator("#fileTextFileIndex").evaluate(e=>e.selectedIndex),1);
  assert.ok(await page.locator("#fileTextNextFile").isDisabled());
  await page.locator("#fileTextPreviousFile").click();
  assert.ok(await results.locator("button").first().evaluate(row=>row===document.activeElement));
  await page.locator("#fileTextStatus").filter({hasText:"3 occurrences."}).waitFor();
  await hit.locator("mark").nth(1).click();
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line) + line.lastIndexOf(query);
    return document.activeElement === field && field.selectionStart === start &&
      field.value.slice(start,field.selectionEnd) === query;
  },{line,query});
  const fieldAtMatch = page.locator("#sideFilePreview");
  await fieldAtMatch.press("Shift+F3");
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line)+line.indexOf(query);
    return document.activeElement===field && field.selectionStart===start && field.selectionEnd===start+query.length;
  },{line,query});
  await page.locator("#backToMatches").click();
  assert.ok(await hit.evaluate(row=>row===document.activeElement));
  assert.equal(await page.locator("#fileTextFileIndex").evaluate(e=>e.selectedIndex),
    await hit.evaluate(row=>[...document.querySelectorAll("#fileTextResults details")].indexOf(row.closest("details"))));
  assert.equal(await hit.locator("mark").first().getAttribute("aria-current"),"true");
  await hit.press("Enter");
  await fieldAtMatch.press("F3");
  await page.waitForFunction(({line,query})=>{
    const field = document.getElementById("sideFilePreview");
    const start = field.value.indexOf(line)+line.lastIndexOf(query);
    return field.selectionStart===start && field.selectionEnd===start+query.length;
  },{line,query});
  await page.locator("#sideAddSelection").click();
  const offset=line.lastIndexOf(query);
  const columns=" · cols "+(offset+1)+"–"+(offset+query.length);
  await page.getByRole("button",{name:"Preview "+file+" · lines 6301–6301"+columns+" · "+query,exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),query);
  await page.locator("#attachmentFindToggle").click();
  await page.locator("#attachmentQuery").fill(query);
  assert.equal(await page.locator("#attachmentMatchCount").textContent(),"1 of 1 · Line 6301");
  assert.equal(await page.locator(".attachment-line-numbers").textContent(),"6301");
  await page.locator("#attachmentSourceStatus").filter({hasText:"Matches file on disk"}).waitFor();
  assert.equal(await page.locator("#attachmentCopyReference").getAttribute("title"),
    "Copy "+file+":6301:"+(offset+1)+"-6301:"+(offset+query.length)+" for Quick Open (Ctrl+P)");
  await page.locator("#attachmentFindClose").click();
  await page.locator("#removeAttachment").click();
  await page.locator("#sideFindText").click();
  assert.equal(await input.inputValue(),query);
  await hit.waitFor();
  await fs.writeFile(path.join(workspace,file),content.replaceAll(query,"updatedText"));
  await hit.press("Enter");
  await page.locator("#sidePreviewStatus").filter({hasText:"search match changed"}).waitFor();
  assert.equal(await page.locator("#sideAskSelection").isDisabled(),true);
  await page.locator("#sideFindText").click();
  await input.fill(query);
  const surviving=results.locator('[data-path="examples/diagnostics.txt"]');
  await surviving.waitFor();
  await page.locator("#fileTextFilters").click();
  const queryTop=(await input.boundingBox()).y;
  await page.locator("#fileTextPattern").fill("*.absent");
  await page.getByText("No matching lines.",{exact:true}).waitFor();
  assert.equal((await input.boundingBox()).y,queryTop);
  await page.locator("#fileTextClearPaths").press("Enter");
  await surviving.waitFor();
  assert.equal(await input.inputValue(),query);
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  assert.equal((await input.boundingBox()).y,queryTop);
  await input.press("Escape");
  console.log("Find in files grouped matches by path, selected a late match for attachment and detected stale results.");

  const batchQuery="validateExtract", sample="heading\r\nvalidateExtract 1\r\nbody\r\nvalidateExtract 2\r\nend";
  await fs.writeFile(path.join(workspace,"batch-a.txt"),sample);
  const second=path.join(workspace,"batch-b.txt");
  await fs.writeFile(second,batchQuery);
  const prompt=page.locator("#prompt"), initial=await prompt.inputValue();
  await page.locator("#sideFindText").click();
  await input.fill(batchQuery);
  const selectRows=async()=>{
    await results.locator("button").first().press("Space");
    await results.locator("input").nth(1).check();
    await results.locator("input").nth(2).check();
    const collapsed=page.locator('#fileTextDetails[aria-expanded=false]');
    if (await collapsed.isVisible()) await collapsed.click();
    await page.locator("#fileTextContext").selectOption("1");
    await page.locator("#fileTextSelection").filter({hasText:"3 selected · 2 excerpts"}).waitFor();
  };
  await selectRows();
  assert.equal(await page.locator("#fileTextAdd").innerText(),"Add 2 excerpts");
  assert.equal(await page.locator("#fileTextSelectedLines .excerpt-chip:has(.excerpt-source + .excerpt-remove)").count(),3);
  assert.equal(await page.locator("#fileTextAdd").getAttribute("aria-keyshortcuts"),"Control+Enter");
  assert.equal(await page.locator("#fileTextHint").textContent(),"Ctrl+Enter to add");
  await results.locator(".file-text-match button").first().focus();
  await page.locator("#fileTextPreview").click();
  const excerpts=page.locator("#fileTextExcerpts");
  await excerpts.waitFor();
  assert.deepEqual((await excerpts.locator("pre").allTextContents()).sort(),[sample,batchQuery].sort());
  assert.equal(await page.locator("#fileTextHeading").innerText(),"Preview excerpts");
  const nav=excerpts.locator(".excerpt-file .excerpt-find");
  await nav.getByRole("button",{name:"Next match",exact:true}).click();
  assert.match(await nav.innerText(),/2 of 3/);
  assert.equal(await excerpts.locator(".excerpt-file strong + .excerpt-current-line + .excerpt-find").count(),1);
  await page.keyboard.press("Shift+F3");
  assert.match(await nav.innerText(),/1 of 3/);
  assert.ok(await input.isHidden());
  assert.equal(await excerpts.locator("pre [data-line='4']").textContent(),"validateExtract 2\r\n");
  await page.getByRole("button",{name:"Back to results",exact:true}).click();
  assert.ok(await input.isVisible());
  assert.equal(await input.inputValue(),batchQuery);
  assert.equal(await results.locator("input:checked").count(),3);
  await page.locator("#fileTextPreview").click();
  await excerpts.waitFor();
  await fs.writeFile(second,batchQuery+" updated");
  await page.locator("#fileTextAdd").click();
  await page.locator("#fileTextBatchNotice").filter({hasText:"changed since the search"}).waitFor();
  assert.equal(await page.locator("#attachment li").count(),0);
  await page.locator("#fileTextRetry").click();
  await page.locator("#fileTextBatchNotice").filter({hasText:"Review and reselect"}).waitFor();
  await results.locator("input").nth(2).waitFor();
  assert.equal(await results.locator("input:checked").count(),2);
  assert.match(await page.locator("#fileTextBatchNotice").innerText(),/batch-b.txt/);
  await results.locator("input:not(:checked)").check();
  await page.locator("#fileTextPreview").click();
  await excerpts.locator("mark").first().waitFor();
  const firstLine=excerpts.locator("pre input").first();
  await firstLine.click();
  const previewHeading=page.locator("#fileTextHeading");
  await previewHeading.filter({hasText:"1 excluded"}).waitFor();
  const mixed=excerpts.locator(".excerpt-header input:indeterminate");
  await mixed.waitFor();
  await mixed.click();
  await excerpts.locator("pre input:checked").nth(1).waitFor();
  await page.locator("#fileTextUndo").click();
  await mixed.waitFor();
  assert.ok(!(await firstLine.isChecked()),"Undo restores the mixed selection");
  await excerpts.locator("pre input:not(:checked)").first().click();
  await previewHeading.filter({hasText:/^Preview excerpts$/}).waitFor();
  await page.locator("#fileTextSelection").filter({hasText:"3 selected · 2 excerpts"}).waitFor({state:"attached"});
  await page.locator("#fileTextPreview").click();
  await input.press("Control+Enter");
  await page.locator("#fileTextDialog").waitFor({state:"hidden"});
  const chips=page.locator("#attachment li");
  await chips.nth(1).waitFor();
  assert.equal(await prompt.inputValue(),initial);
  assert.ok(await prompt.evaluate(node=>document.activeElement===node));
  assert.equal(await chips.count(),2);
  await page.locator("#draftItemsCount").filter({hasText:"2 excerpts from 2 files"}).waitFor({state:"attached"});
  for (const [fileName,range,source] of [["batch-a.txt","1–5",sample],["batch-b.txt","1–1",batchQuery+" updated"]]) {
    await page.getByRole("button",{name:"Preview "+fileName+" · lines "+range,exact:true}).click();
    assert.equal(await page.locator("#attachmentText").textContent(),source);
    await page.keyboard.press("Escape");
  }
  for (const remaining of [1,0]) {
    await chips.first().locator(".attachment-remove").click();
    await page.waitForFunction(count=>document.querySelector("#attachment").childElementCount===count,remaining);
  }
  console.log("Find in files merged overlapping context, rejected a stale batch and added two reviewed excerpts to the original draft.");

  // Context must never reinsert an explicitly excluded middle line.
  const alert="excerptAlert";
  await fs.writeFile(path.join(workspace,"alerts.txt"),
    ["start",alert+" 1",alert+" 2",alert+" omit",alert+" 4",alert+" 5","end"].join("\n"));
  await page.locator("#sideFindText").click();
  await input.fill(alert);
  const alarms=results.locator('.file-text-match:has(button[data-path="alerts.txt"]) input');
  for (let i=0;i<5;i++) await alarms.nth(i).check();
  await alarms.first().focus();
  await page.locator("#fileTextContext").selectOption("1");
  await page.locator("#fileTextPreview").click();
  await excerpts.locator("pre input").nth(2).uncheck();
  await excerpts.locator(".excerpt-kept").filter({hasText:"1–3, 5–7"}).waitFor();
  await excerpts.locator(".excerpt-find button").last().click();
  assert.match(await excerpts.locator(".excerpt-find").innerText(),/2 of 5/);
  await excerpts.locator("pre input").nth(2).check();
  await previewHeading.filter({hasText:/^Preview excerpts$/}).waitFor();
  assert.match(await excerpts.locator(".excerpt-find").innerText(),/2 of 5/);
  assert.equal(await page.locator("#fileTextContext").inputValue(),"1");
  await excerpts.locator("pre input").nth(2).uncheck();
  await excerpts.locator(".excerpt-kept").filter({hasText:"1–3, 5–7"}).waitFor();
  assert.match(await excerpts.locator(".excerpt-find").innerText(),/2 of 5/);
  await excerpts.locator(".excerpt-find button").first().click();
  assert.match(await excerpts.locator(".excerpt-find").innerText(),/1 of 5/);
  await page.locator("#fileTextAdd").click();
  await chips.nth(1).waitFor();
  for (const [i,range] of ["1–3","5–7"].entries()) {
    assert.ok((await chips.nth(i).textContent()).includes(range));
    await chips.nth(i).locator("button").first().click();
    assert.doesNotMatch(await page.locator("#attachmentText").textContent(),/omit/);
    await page.keyboard.press("Escape");
  }
  await page.locator("#excerptBatches").getByText("Undo batch").click();
  await chips.first().waitFor({state:"detached"});
  await fs.unlink(path.join(workspace,"alerts.txt"));

  // Collect three non-adjacent lines from separate searches. Changing scope
  // or match options must not discard a check outside the current results.
  await page.locator("#sideFindText").click();
  await page.locator("#fileTextSelection").filter({hasText:"4 selected"}).waitFor();
  await page.locator("#fileTextClearSelection").click();
  await page.locator("#fileTextFilters").click();
  await page.locator("#fileTextPattern").fill("batch-a.txt");
  const pick=async (term,line)=>{
    await input.fill(term);
    await results.locator('.file-text-match:has(button[data-path="batch-a.txt"][data-line="'+line+'"]) input').check();
  };
  await pick("end",5);
  await page.locator("#fileTextContext").selectOption("0");
  await page.locator("#fileTextWholeWord").check();
  await pick("heading",1);
  await page.locator("#fileTextPattern").fill("");
  await pick("body",3);
  const choices=page.locator("#fileTextSelectedLines .excerpt-source");
  assert.deepEqual(await choices.allTextContents(),["L1","L3","L5"]);
  await choices.first().click();
  await page.locator("#fileTextExcerpts mark").filter({hasText:/heading/i}).waitFor();
  await page.locator("#fileTextPreview").click();
  assert.equal(await input.inputValue(),"body");
  assert.equal(await choices.count(),3);
  await input.press("Control+Enter");
  const actions=page.locator("#excerptBatches");
  await actions.getByText("Edit selection").waitFor();
  await page.locator("#draftItemsCount").filter({hasText:"batch-a.txt · 3 excerpts"}).waitFor();
  const draftToggle=page.locator("#draftItemsToggle");
  assert.equal(await draftToggle.getAttribute("aria-expanded"),"false");
  assert.ok(await actions.locator("span").isHidden(),"A folded single batch shows only its summary and actions");
  assert.ok(await page.locator("#status .attachment-confirmation").isHidden());
  await draftToggle.press("Enter");
  await actions.locator("span").filter({hasText:"batch-a.txt · lines 1, 3, 5"}).waitFor();
  assert.equal(await chips.locator(".attachment-range:visible").count(),3);
  await draftToggle.press("Space");
  assert.ok(await page.locator("#draftItems").isHidden());
  const ids=()=>chips.evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
  const original=await ids();
  await actions.getByText("Edit selection").click();
  assert.equal(await input.inputValue(),"body");
  await results.locator('button[data-path="batch-a.txt"]').waitFor();
  assert.equal(await results.locator("input:checked").count(),1);
  await page.getByRole("button",{name:"Unselect batch-a.txt:1",exact:true}).click();
  await page.locator("#fileTextWholeWord").uncheck();
  await page.getByRole("button",{name:"Update 2 excerpts",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#attachment").childElementCount===2);
  assert.ok((await ids()).every(id=>!original.includes(id)));
  const revised=await ids();
  await actions.getByText("Edit selection").click();
  await fs.appendFile(path.join(workspace,"batch-a.txt")," changed");
  await page.locator("#fileTextAdd").click();
  await page.locator("#fileTextBatchNotice").filter({hasText:"changed since the search"}).waitFor();
  await input.press("Escape");
  assert.deepEqual(await ids(),revised);
  await actions.getByText("Undo batch").click();
  await page.waitForFunction(()=>document.querySelector("#attachment").childElementCount===0);
  assert.equal(await prompt.inputValue(),initial);
  console.log("Three searches on one file stayed grouped. Editing, stale rejection and batch undo preserved the draft.");

  // Preview may page beyond the eight-attachment limit. The draft must not
  // receive the first eight excerpts as an accidental partial submission.
  await fs.writeFile(path.join(workspace,"overflow.txt"),"overflowTest\n\n".repeat(17));
  await page.locator("#sideFindText").click();
  await page.locator("#fileTextSelection").filter({hasText:"2 selected"}).waitFor();
  await page.locator("#fileTextClearSelection").click();
  await input.fill("overflowTest");
  const checks=results.locator('.file-text-match:has(button[data-path="overflow.txt"]) input');
  await page.locator("#fileTextPosition").filter({hasText:"Match 1 / 17"}).waitFor();
  assert.equal(await page.locator("#fileTextOpen").innerText(),"Open line 1 ↵");
  await input.press("ArrowDown");
  assert.equal(await page.locator("#fileTextHint").textContent(),"Space to select");
  assert.ok(await results.evaluate(list=>{
    const [attach,line,match]=document.querySelectorAll("#fileTextColumns span");
    const box=node=>node.getBoundingClientRect(),center=node=>box(node).x+box(node).width/2;
    return [...list.querySelectorAll(".file-text-match")].every(row=>
      Math.abs(center(attach)-center(row.querySelector("input")))<1 &&
      Math.abs(box(line).right-box(row.querySelector("small")).right)<1 &&
      Math.abs(box(match).x-box(row.querySelector("code")).x)<1);
  }),"Select, Line and Match share their tracks with every result");
  assert.equal(await page.locator("#fileTextColumns span").first().innerText(),"Select");
  assert.equal(await results.locator("input:checked").count(),0,"Arrow navigation does not select an excerpt");
  assert.ok(await page.locator("#fileTextNavigation").isHidden());
  for (let i=0;i<17;i++) await checks.nth(i).check();
  assert.match(await page.locator("#fileTextSelection").textContent(),/^17 selected/);
  assert.equal(await results.locator("input:checked").count(),17);
  assert.ok(await results.locator("summary small").first().isHidden(),"Single-file totals are already in the position and selection rows");
  assert.ok(await page.locator("#fileTextColumns").isVisible());
  await page.locator("#fileTextContext").selectOption("0");
  await checks.nth(16).focus();
  await page.locator("#fileTextPreview").click();
  await excerpts.locator(".excerpt-current-line").filter({hasText:"Line 33"}).waitFor();
  assert.ok(await excerpts.getByRole("button",{name:"Next excerpts",exact:true}).isDisabled());
  await page.locator("#fileTextPreview").click();
  assert.equal(await results.locator("button:has(mark[data-target])").getAttribute("data-line"),"33");
  await checks.first().focus();
  await page.locator("#fileTextPreview").click();
  await excerpts.locator("section").nth(15).waitFor();
  assert.equal(await excerpts.locator("strong").count(),1);
  assert.equal(await excerpts.locator(".excerpt-gap").count(),15);
  const firstGap=excerpts.locator(".excerpt-gap").first();
  await firstGap.locator("summary").click();
  await firstGap.locator('[data-line="2"]').waitFor();
  assert.equal(await firstGap.locator("summary").textContent(),"Hide line 2");
  assert.equal(await firstGap.locator("input").count(),0);
  await firstGap.locator("summary").click();
  assert.equal(await excerpts.locator(".excerpt-current-line").innerText(),"Line 1");
  assert.equal(await excerpts.locator(".excerpt-find [role=status]").innerText(),"Excerpt 1 of 16 on page");
  await excerpts.getByRole("button",{name:"Next match",exact:true}).click();
  assert.equal(await excerpts.locator(".excerpt-current-line").innerText(),"Line 3");
  assert.equal(await excerpts.locator("input:checked").count(),16);
  assert.ok(await page.locator("#fileTextSelectedLines").isHidden());
  assert.equal(await page.locator("#fileTextAdd").innerText(),"Add 17 excerpts");
  assert.equal(await page.locator("#fileTextAdd").isDisabled(),true);
  await excerpts.getByRole("button",{name:"Next excerpts",exact:true}).click();
  // Paging rereads files asynchronously. Wait for the final page itself
  // before exercising the keyboard guard on its only checkbox.
  await excerpts.getByRole("button",{name:"Next excerpts",exact:true,disabled:true}).waitFor({timeout:60_000});
  assert.ok(await excerpts.getByRole("button",{name:"Previous excerpts",exact:true}).isEnabled());
  const last=excerpts.getByRole("checkbox",{name:"Include overflow.txt · line 33"});
  assert.ok(await last.isChecked());
  await last.press("Control+Enter");
  assert.equal(await chips.count(),0);
  await last.click();
  await last.waitFor();
  assert.ok(!(await last.isChecked()));
  assert.equal(await page.locator("#fileTextAdd").innerText(),"Add 16 excerpts");
  assert.equal(await excerpts.locator("section").count(),1);
  assert.match(await page.locator("#fileTextBatchNotice").innerText(),/8 over the limit/);
  await page.locator("#fileTextUndo").click();
  await page.locator("#fileTextBatchNotice").filter({hasText:"9 over the limit"}).waitFor();
  await last.waitFor();
  assert.ok(await last.isChecked(),"Undo restores the last excerpt on the same preview page");
  await last.click();
  await previewHeading.filter({hasText:"1 excluded"}).waitFor();
  await last.waitFor();
  assert.ok(!(await last.isChecked()));
  assert.equal(await excerpts.locator("section").count(),1);
  await page.locator("#fileTextContext").selectOption("1");
  await page.locator("#fileTextAdd:enabled").waitFor();
  assert.equal(await excerpts.locator("section").count(),1);
  assert.equal(await chips.count(),0);
  await page.keyboard.press("Escape");
  await input.press("Escape");
  await page.locator("#fileTextDialog").waitFor({state:"hidden"});
  console.log("Find in files paged through 17 excerpts, then removed and merged ranges without editing the draft.");

  const pagedFile = "examples/many-matches.txt", needle = "calcheck";
  const upper = needle.toUpperCase();
  await fs.writeFile(path.join(workspace,pagedFile),(upper+" ").repeat(105)+"\r\nlast "+needle+" "+needle+"Pool");
  await page.locator("#sideFindText").click();
  await page.getByRole("button",{name:"Filters",exact:true}).click();
  await page.locator("#fileTextFolder").fill("examples");
  await input.fill(needle);
  const caseOption = page.locator("#fileTextMatchCase"), wordOption = page.locator("#fileTextWholeWord");
  await page.locator("#fileTextStatus").filter({hasText:"2 occurrences."}).waitFor();
  await wordOption.check();
  await page.waitForFunction(()=>document.querySelectorAll("#fileTextResults mark").length===1);
  await caseOption.uncheck();
  const more = page.getByRole("button",{name:"Load more matches",exact:true});
  await more.waitFor();
  assert.ok(await results.evaluate(list=>{
    const header=document.getElementById("fileTextColumns");
    return header.contains(document.getElementById("fileTextMore")) &&
      header.getBoundingClientRect().bottom<=list.getBoundingClientRect().top;
  }),"Pagination stays with the match count above the scrolling results");
  assert.equal(await results.locator("mark").count(),50);
  assert.equal(await results.locator("mark").first().innerText(),upper);
  assert.equal(await page.locator("#fileTextPosition").innerText(),"Match 1 / 50+");
  assert.match(await page.locator("#fileTextPosition").getAttribute("aria-description"),/More matches/);
  await page.locator("#fileTextNextHit").click();
  assert.equal(await page.locator("#fileTextPosition").innerText(),"Match 2 / 50+");
  const manyLine=results.locator("input").first();
  await manyLine.check();
  assert.ok(await page.locator("#fileTextOpen").isHidden());
  const compact=await page.evaluate(()=>matchMedia("(max-width:680px)").matches);
  assert.equal(await page.locator("#fileTextPreview").innerText(),compact ? "Preview" : "Preview excerpts");
  await more.press("Enter");
  await page.locator("#fileTextStatus").filter({hasText:"Showing the first 100 occurrences."}).waitFor();
  assert.equal(await results.locator("button").count(),1);
  assert.equal(await results.locator("mark").count(),100);
  assert.equal(await page.locator("#fileTextPosition").innerText(),"Match 2 / 100+");
  assert.equal(await results.locator("summary small").textContent(),"100 hits · 1 line · 1 selected");
  await page.locator("#fileTextPreview").click();
  await excerpts.waitFor();
  assert.equal(await excerpts.locator("mark").count(),100,"Preview includes hits loaded after selecting the line");
  await page.locator("#fileTextPreview").click();
  await manyLine.uncheck();
  assert.equal(await results.locator("summary small").textContent(),"100 hits · 1 line");
  const firstHit=results.locator(".file-match-options input").first();
  await firstHit.check();
  assert.ok(await manyLine.evaluate(line=>line.indeterminate));
  const details=page.locator("#fileTextDetails");
  if (await details.getAttribute("aria-expanded")==="false") await details.click();
  await page.locator("#fileTextSelectedLines .excerpt-remove").click();
  assert.equal(await results.locator("input:checked, input:indeterminate").count(),0,
    "Removing a partially selected line clears both the hit and the mixed line checkbox");
  await results.locator("mark").last().click();
  // The counter updates immediately, but the preview loads asynchronously.
  // Ctrl+F needs a loaded file and F3 needs the intended occurrence.
  const atPosition = (index,total) => page.waitForFunction(({index,total,needle,upper})=>{
    const field=document.getElementById("sideFilePreview");
    const offset=index===106 ? field.value.indexOf(needle) : (index-1)*(upper.length+1);
    return document.getElementById("matchPosition").textContent===index+" of "+total &&
      field.selectionStart===offset && field.value.slice(offset,field.selectionEnd)===(index===106 ? needle : upper);
  },{index,total,needle,upper});
  await atPosition(100,"100+");
  await fieldAtMatch.press("Control+f");
  await input.fill("a different query");
  await caseOption.check();
  await page.locator("#fileTextWorkspace").click();
  assert.equal(await input.inputValue(),needle);
  assert.ok(!await caseOption.isChecked());
  assert.equal(await page.locator("#fileTextFolder").inputValue(),"examples");
  assert.equal(await results.locator("mark").count(),100);
  assert.equal(await results.locator("mark").last().getAttribute("aria-current"),"true");
  assert.ok(await results.locator("mark").last().evaluate(mark=>{
    const first=mark.closest("button").querySelector("mark");
    const current=getComputedStyle(mark), other=getComputedStyle(first);
    return mark.hasAttribute("data-target") && !first.hasAttribute("data-target") &&
      (matchMedia("(forced-colors:active)").matches
        ? current.outlineStyle==="solid" && parseFloat(current.outlineWidth)>=2
        : current.backgroundColor!==other.backgroundColor && current.outlineStyle==="none") &&
      other.outlineStyle==="none";
  }),"The current occurrence stands out among matches on the same line");
  assert.ok(await results.locator("button").last().evaluate(row=>row===document.activeElement));
  await page.keyboard.press("Enter");
  await atPosition(100,"100+");
  await fieldAtMatch.press("Control+f");
  await input.fill("another query");
  // Let the file search complete before Escape. Otherwise the debounce can
  // hide a lost workspace continuation when F3 crosses the page boundary.
  await page.locator("#fileTextStatus").filter({hasText:"No matching lines."}).waitFor();
  await input.press("Escape");
  await page.locator('#matchNavigation').waitFor();
  await fieldAtMatch.press("F3");
  await atPosition(101,106);
  await fieldAtMatch.press("Shift+F3");
  await atPosition(100,106);
  await page.locator("#backToMatches").click();
  assert.deepEqual(await results.locator("button").evaluateAll(rows=>rows.map(row=>row.querySelectorAll("mark").length)),[105,1]);
  assert.equal(await more.isVisible(),false);
  await results.locator("button").last().press("Enter");
  await atPosition(106,106);
  await fieldAtMatch.press("F3");
  await atPosition(1,106);
  await fieldAtMatch.press("Control+f");
  await more.waitFor();
  assert.ok((await page.locator("#fileTextHeading").innerText()).includes(pagedFile));
  assert.equal(await page.locator("#fileTextFilters").isVisible(),false);
  assert.equal(await page.locator("#fileTextChips").isVisible(),false);
  await fs.appendFile(path.join(workspace,pagedFile)," changed");
  await more.click();
  await page.locator("#fileTextStatus").filter({hasText:"The search results changed."}).waitFor();
  await page.getByRole("button",{name:"Search again",exact:true}).click();
  await more.waitFor();
  await input.fill("last "+needle);
  await page.locator("#fileTextStatus").filter({hasText:"1 matching line in 1 file."}).waitFor();
  assert.equal(await more.isVisible(),false);
  assert.equal(await results.locator("mark").count(),1);
  await input.press("Escape");
  console.log("Find in files loaded 106 occurrences across a mid-line batch boundary with Enter and F3, restored previous matches and rejected a changed file.");

  const catalog = "src/catalog.txt", marker = "reviewReleaseHandoff";
  const rows = Array.from({length:4200},(_,i) => i === 899 ? marker : String(i+1) + " audit " + "x".repeat(145));
  await fs.writeFile(path.join(workspace,catalog),rows.join("\r\n"));
  await page.locator("#sideFindText").click();
  await page.getByRole("button",{name:"Remove folder filter: examples",exact:true}).click();
  await caseOption.check();
  await wordOption.uncheck();
  await input.fill(marker);
  const status = page.locator("#fileTextStatus");
  await status.filter({hasText:"Skipped 1 file over 512 KiB."}).waitFor();
  assert.equal(await results.locator("button").count(),0);
  await page.getByLabel("Skipped large file").selectOption(catalog);
  await page.locator("#fileTextDialog").getByRole("button",{name:"Search this file",exact:true}).click();
  await status.filter({hasText:"through line 4200"}).waitFor();
  await results.getByRole("button",{name:catalog+", line 900, "+marker,exact:true}).click();
  const range = page.locator("#sidePreviewStatus"), field = page.locator("#sideFilePreview");
  await range.filter({hasText:"Lines 880–1007"}).waitFor();
  const selected = () => field.evaluate(n => n.value.slice(n.selectionStart,n.selectionEnd));
  assert.equal(await selected(),marker);
  const originalTop = await field.evaluate(n => n.scrollTop);
  await page.getByRole("button",{name:"Next lines",exact:true}).click();
  await range.filter({hasText:"Lines 1008–1135"}).waitFor();
  assert.ok((await field.inputValue()).includes(rows[1019]));
  await page.locator("#sideFindFile").click();
  await page.locator("#quickOpenInput").fill("examples/diagnostics.txt");
  await page.locator("#quickOpenInput").press("Enter");
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="invoiceMismatch");
  await page.getByRole("button",{name:"Back in Files"}).click();
  await range.filter({hasText:"Lines 1008–1135"}).waitFor();
  assert.ok((await field.inputValue()).includes(rows[1019]));
  await page.getByRole("button",{name:"Previous lines",exact:true}).click();
  await range.filter({hasText:"Lines 880–1007"}).waitFor();
  assert.equal(await selected(),marker);
  assert.equal(await field.evaluate(n => n.scrollTop),originalTop);
  await page.locator("#sideAddSelection").click();
  await page.getByRole("button",{name:"Preview "+catalog+" · lines 900–900",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),marker);
  await page.locator("#removeAttachment").click();
  await page.locator("#sideFileTitle").click();
  await page.locator("#sideRange summary").click();
  await page.locator("#sideRangeStart").fill("3800");
  await page.locator("#sideRangeEnd").fill("4055");
  await page.getByRole("button",{name:"Highlight lines"}).click();
  await page.locator("#sideSelectionCount").filter({hasText:"Lines 3800–4055 · 256 of 256 lines"}).waitFor();
  await fs.appendFile(path.join(workspace,catalog)," changed");
  await page.locator("#sideAddSelection").click();
  const savedSelection=page.getByRole("button",{name:"Attach saved snapshot",exact:true});
  await savedSelection.waitFor();
  assert.equal(await chips.count(),0);
  assert.ok(await field.isVisible());
  await savedSelection.click();
  await page.getByRole("button",{name:"Preview "+catalog+" · lines 3800–4055",exact:true}).click();
  assert.equal(await page.locator("#attachmentText").textContent(),rows.slice(3799,4055).join("\r\n")+"\r\n");
  await page.locator("#removeAttachment").click();
  for (const [name,text,notice] of [
    ["too-many-lines.txt",Array(257).fill("a").join("\r\n"),"257 of 256 lines"],
    ["wide-unicode.txt","界".repeat(22000),"64 KiB"],
  ]) {
    await fs.writeFile(path.join(workspace,name),text);
    await page.locator("#sideFindFile").click();
    await page.locator("#quickOpenInput").fill(name);
    await page.locator("#quickOpenInput").press("Enter");
    await page.waitForFunction(name=>document.getElementById("sideFileTitle")?.dataset.path===name &&
      document.activeElement===document.getElementById("sideFilePreview"),name);
    await field.press("Control+a");
    await page.locator("#sideSelectionCount").filter({hasText:notice}).waitFor();
    assert.equal(await page.locator("#sideAddSelection").isEnabled(),false);
  }
  console.log("Find in files identified a skipped catalog, searched it through line 4200 and restored the line 900 selection after paging.");
};
