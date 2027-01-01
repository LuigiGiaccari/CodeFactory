const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function verifyQuickOpen(page,workspace,app) {
  const name = "invoice-total.cjs";
  await fs.mkdir(path.join(workspace,"examples"));
  const files = ["examples/"+name,"src/"+name];
  for (const file of files) {
    const lines = Array.from({length:8100},(_,i) => "Line "+(i+1)+" in "+file+(i===8014 ? " tail".repeat(50) : ""));
    lines.splice(600,3,"A🌠 Star","x🌘"+"p".repeat(44)+"R","a".repeat(1023)+"🌍");
    await fs.writeFile(path.join(workspace,file),lines.join("\r\n"));
  }
  await page.locator("#sideFindFile").click();
  const input = page.locator("#quickOpenInput");
  await input.fill('"'+path.join(workspace,"examples",name)+'":8000:6');
  await input.press("Enter");
  await page.waitForFunction(()=>{
    const field = document.getElementById("sideFilePreview");
    const offset = field.value.indexOf("Line 8000 in ");
    return offset >= 0 && document.activeElement === field && field.selectionStart === offset+5 &&
      field.selectionEnd === field.selectionStart && document.getElementById("sidePreviewStatus").textContent.includes("Column 6");
  });
  await page.keyboard.press("Control+p");
  // Enter can arrive before the first search result or its column validation.
  await input.fill("examples/"+name+":12:2-13:4");
  await input.press("Enter");
  await page.waitForFunction(text=>{
    const field=document.getElementById("sideFilePreview");
    return document.activeElement===field && field.value.slice(field.selectionStart,field.selectionEnd)===text;
  },"ine 12 in examples/"+name+"\nLine");
  await page.keyboard.press("Control+p");
  await input.fill("examples/"+name+":12:2-13:900");
  await input.press("Enter");
  await page.locator("#quickOpenPreviewStatus").filter({hasText:"Check line 13"}).waitFor();
  assert.ok(await input.isVisible(),"An invalid column must stay in Quick Open for repair");
  await input.press("Escape");
  await input.fill(name+":8000");
  const options = page.locator("#quickOpenResults [role=option]");
  await options.nth(1).waitFor();
  assert.deepEqual((await options.evaluateAll(nodes => nodes.map(n => n.dataset.path))).sort(),files);
  assert.equal(await options.locator('svg[data-file-icon="code"][aria-hidden="true"] use[href="#cf-icon-file-code"]').count(),2);
  assert.equal(await page.locator('#sideFileTitle svg[data-file-icon="code"]').count(),1);
  assert.deepEqual((await options.locator("span").allTextContents()).sort(),["examples/","src/"]);
  assert.deepEqual(await options.locator("strong mark").allTextContents(),[name,name]);
  assert.equal(await options.first().locator("strong small").innerText(),"L8000");
  const foldersAligned=()=>options.locator("span").evaluateAll(nodes=>new Set(nodes.map(node=>node.getBoundingClientRect().x)).size===1);
  assert.ok(await foldersAligned());
  await input.press("ArrowDown");
  assert.equal(await options.nth(1).locator("strong small").innerText(),"L8000");
  assert.equal(await options.first().locator("strong small").textContent(),"");
  assert.ok(await foldersAligned(),"Switching the active line keeps both folders in the same column");
  assert.equal(await options.nth(1).locator(".quick-open-action kbd").innerText(),"Enter");
  assert.equal(await options.first().locator(".quick-open-action").count(),0);
  await input.press("ArrowUp");
  const target=page.locator("#quickOpenPreviewText .quick-line-target");
  const queryTop=(await input.boundingBox()).y;
  await input.press("Alt+p");
  await target.filter({hasText:"Line 8000 in "+await options.first().getAttribute("data-path")}).waitFor();
  assert.match(await page.locator("#quickOpenPreviewStatus").textContent(),/^Line 8000 of 8100 · Loaded lines .* · Read only$/);
  await input.fill("examples/"+name+":9:4");
  await target.locator("mark").waitFor();
  assert.equal(await page.locator("#quickOpenCopy").getAttribute("title"),"Copy examples/"+name+":9:4");
  assert.ok(await page.locator("#quickOpenCopy").evaluate(button=>
    button.closest(".quick-preview-heading")?.contains(document.getElementById("quickOpenWrap")) &&
    button.getAttribute("aria-label")==="Copy reference"));
  await input.fill("examples/"+name+":9:900");
  await page.locator("#quickOpenLast").filter({hasText:"last column"}).click();
  await target.locator("mark").waitFor();
  assert.equal(await input.inputValue(),"examples/"+name+":9:"+(("Line 9 in examples/"+name).length+1));
  // Both UTF-16 columns of a supplementary character belong to one visible
  // character. Neither the mark nor the edges of a clipped line may split it.
  for (const column of [2,3]) {
    await input.fill("examples/"+name+":601:"+column);
    await target.locator("mark").waitFor();
    assert.equal(await target.locator("mark").textContent(),"🌠");
  }
  await input.fill("examples/"+name+":602:48");
  await target.locator("mark").waitFor();
  assert.equal(await target.textContent(),"…🌘"+"p".repeat(44)+"R");
  assert.equal(await page.locator('#quickOpenPreviewText [data-line="603"]').textContent(),"a".repeat(1023)+"🌍");
  await input.fill("examples/"+name+":603:1-603:1025");
  await target.locator("mark").waitFor();
  assert.equal(await target.locator("mark").textContent(),"a".repeat(1023)+"🌍");
  assert.equal(await target.textContent(),"a".repeat(1023)+"🌍");
  await input.fill("examples/"+name+"#L42-L46");
  await target.filter({hasText:"Line 46 in examples/"+name}).waitFor();
  assert.equal(await target.count(),5);
  assert.ok(Math.abs((await input.boundingBox()).y-queryTop)<2,"Preview keeps the search input in place");
  assert.ok(await page.locator("#quickOpenPreviewPath").isHidden());
  assert.equal(await page.locator("#quickOpenAttach").innerText(),"Add range");
  assert.match(await page.locator("#quickOpenCopy").getAttribute("aria-label"),/^Copy range reference for lines 42–46$/);
  assert.equal(await options.first().locator("strong small").innerText(),"L42–46");
  await input.fill("examples/"+name+":50-61");
  await target.nth(11).waitFor();
  assert.ok(await target.evaluateAll(rows=>{
    const box=rows[0].parentElement, top=box.getBoundingClientRect().top+box.clientTop;
    const first=rows[0].getBoundingClientRect().top, end=rows.at(-1).getBoundingClientRect().bottom;
    if (end-first>box.clientHeight) return !document.getElementById("quickOpenEndpoints").hidden;
    return first>=top-1 && end<=top+box.clientHeight+1;
  }),"A range that fits must show both endpoints without scrolling");
  await input.fill("examples/"+name+":1-94");
  const endpoints=page.locator("#quickOpenEndpoints button");
  for (const n of [94,1]) {
    await endpoints.filter({hasText:new RegExp("^L"+n+"$")}).click();
    assert.equal(await target.count(),94);
    assert.equal(await page.locator("#quickOpenPreviewText .quick-endpoint").getAttribute("data-line"),String(n));
    assert.equal(await page.locator("#quickOpenExtent").getAttribute("data-edge"),n===94 ? "end" : "start");
    assert.equal(await page.locator("#quickOpenEndpoints button[aria-current]").innerText(),"L"+n);
    assert.ok(await page.locator("#quickOpenPreviewText .quick-endpoint").evaluate(line=>{
      const bounds=line.parentElement.getBoundingClientRect(), rect=line.getBoundingClientRect();
      return rect.top>=bounds.top && rect.bottom<=bounds.bottom;
    }));
    assert.equal(await input.inputValue(),"examples/"+name+":1-94");
  }
  await input.fill("examples/"+name+":8097-8123");
  await page.locator("#quickClamp").click();
  await target.filter({hasText:"Line 8100 in examples/"+name}).waitFor();
  assert.equal(await input.inputValue(),"examples/"+name+":8097-8100");
  assert.equal(await target.count(),4);
  const staleFile=path.join(workspace,"examples",name), staleContents=await fs.readFile(staleFile);
  await fs.appendFile(staleFile," changed");
  try {
    await page.locator("#quickOpenAttach").click();
    await page.locator("#quickRefresh").waitFor();
    assert.ok(await page.locator("#quickOpenAttach").isDisabled());
    await page.locator("#quickRefresh").click();
    await target.filter({hasText:"Line 8100 in examples/"+name+" changed"}).waitFor();
    assert.equal(await input.inputValue(),"examples/"+name+":8097-8100");
    assert.ok(await page.locator("#quickOpenAttach").isEnabled());
  } finally { await fs.writeFile(staleFile,staleContents); }
  await input.fill("examples/"+name+":9-290");
  await page.locator(".quick-repair button").last().click();
  await page.locator('#quickOpenPreviewText [data-line="290"].quick-line-target').waitFor();
  assert.equal(await input.inputValue(),"examples/"+name+":265-290");
  const parts=page.locator("#quickParts button");
  assert.equal(await parts.last().innerText(),"Add both");
  await parts.first().click();
  await target.filter({hasText:"Line 264 in examples/"+name}).waitFor();
  assert.equal(await input.inputValue(),"examples/"+name+":9-264");
  await input.fill("examples/"+name+":9000");
  await page.locator("#quickOpenPreviewStatus").filter({hasText:"Line 9000 is outside lines 1–8100"}).waitFor();
  await options.first().locator("strong small[data-unavailable]").waitFor({state:"attached"});
  assert.ok(await options.first().locator("strong small").isHidden());
  assert.ok(await page.locator("#quickOpenFile").isVisible());
  assert.equal(await page.locator("#quickOpenLast").innerText(),"Go to last line (8100)");
  assert.ok(await page.locator(".quick-open-action").isHidden());
  assert.match(await page.locator("#quickOpenFile").innerText(),/Open without jump.*Enter/);
  assert.equal(await input.inputValue(),"examples/"+name+":9000");
  await page.locator("#quickOpenLast").click();
  await target.filter({hasText:"Line 8100 in examples/"+name}).waitFor();
  assert.ok(await page.locator("#quickOpenAttach").isVisible());
  assert.equal(await page.locator("#quickOpenAttach").innerText(),"Add to draft");
  assert.equal(await page.locator("#quickOpenAttach").getAttribute("aria-label"),"Add line 8100 to draft");
  assert.equal(await target.locator(".syntax-number").first().innerText(),"8100");
  assert.equal(await page.locator("#quickOpenCopy").getAttribute("title"),"Copy examples/"+name+":8100");
  await input.fill(name+":8000");
  await options.nth(1).waitFor();
  await target.filter({hasText:"Line 8000 in "+await options.first().getAttribute("data-path")}).waitFor();
  assert.match(await target.evaluate(el=>getComputedStyle(el).fontFamily),/monospace/i);
  const originalWindowSize=await page.evaluate(()=>[innerWidth,innerHeight]);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(620,560));
  await page.waitForFunction(()=>{
    const row=document.querySelector("#quickOpenPreviewText .quick-line-target");
    const box=row.getBoundingClientRect(), preview=row.parentElement.getBoundingClientRect();
    return innerWidth===620 && innerHeight===560 && Math.abs((box.top+box.bottom-preview.top-preview.bottom)/2)<=box.height/2+1;
  });
  const wrap=page.locator("#quickOpenWrap"), excerpt=page.locator("#quickOpenPreviewText");
  assert.equal(await wrap.getAttribute("aria-pressed"),"true");
  assert.ok(await excerpt.evaluate(pre=>{
    const top=pre.getBoundingClientRect().top+pre.clientTop;
    const first=[...pre.children].find(line=>line.getBoundingClientRect().bottom>top+1);
    return pre.scrollWidth===pre.clientWidth && Math.abs(first.getBoundingClientRect().top-top)<=1 &&
      pre.querySelector('[data-line="8015"]').offsetHeight>first.offsetHeight;
  }),"The wrapped preview starts at a complete visual line");
  const previewText=await excerpt.textContent();
  await wrap.click();
  assert.equal(await wrap.getAttribute("aria-pressed"),"false");
  assert.ok(await excerpt.evaluate(pre=>pre.scrollWidth>pre.clientWidth));
  assert.equal(await excerpt.textContent(),previewText);
  await wrap.click();
  await input.focus();
  assert.ok(await target.evaluate(el=>{
    const pre=el.parentElement, top=pre.getBoundingClientRect().top+pre.clientTop;
    return [...pre.children].filter(line=>{
      const bounds=line.getBoundingClientRect();
      return bounds.top>=top && bounds.bottom<=top+pre.clientHeight;
    }).length>=7;
  }),"A compact preview has room for seven complete lines around the requested line");
  await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),originalWindowSize);
  await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,originalWindowSize);
  await input.press("ArrowDown");
  await target.filter({hasText:"Line 8000 in "+await options.last().getAttribute("data-path")}).waitFor();
  assert.equal(await page.locator("#sideFileTitle").getAttribute("data-path"),files[0]);
  await input.press("Escape");
  assert.ok(await page.locator("#quickOpenPreview").isHidden());
  assert.equal(await input.inputValue(),name+":8000");
  assert.equal(await options.last().getAttribute("aria-selected"),"true");
  await input.fill("examples/"+name+":9000");
  await options.first().locator("strong small[data-unavailable]").waitFor();
  assert.equal(await options.first().locator("strong small").innerText(),"L9000 unavailable");
  await input.fill("EXAMPLES/"+name+":8000");
  await options.locator("span mark").waitFor();
  assert.equal(await options.locator("span mark").textContent(),"examples/");
  assert.equal(await options.locator("strong mark").textContent(),name);
  await input.fill(name+":8000");
  await options.nth(1).waitFor();
  await input.press("ArrowDown");
  const chosen = await options.nth(1).getAttribute("data-path");
  await input.press("Enter");
  const selected = "Line 8000 in "+chosen;
  await page.waitForFunction(text=>{
    const field = document.getElementById("sideFilePreview");
    return field.value.slice(field.selectionStart,field.selectionEnd) === text && document.activeElement === field;
  },selected);
  // Peeking at the other file must not invalidate the editor's attachment target.
  await page.keyboard.press("Control+p");
  const other=files.find(file=>file!==chosen);
  await input.fill(other+":2-3");
  await page.locator("#quickOpenPreviewToggle").click();
  await target.nth(1).waitFor();
  assert.deepEqual(await target.allTextContents(),["Line 2 in "+other,"Line 3 in "+other]);
  await input.press("Escape");
  await input.press("Escape");
  await input.waitFor({state:"hidden"});
  await page.locator("#sideAddSelection").click();
  const chip = page.getByRole("button",{name:"Preview "+chosen+" · lines 8000–8000",exact:true});
  await chip.click();
  assert.ok(await page.locator("#sideFilesPane").isVisible());
  await page.waitForFunction(text=>document.getElementById("attachmentText").textContent===text,selected);
  await page.locator("#removeAttachment").click();
  await page.locator("#sideConversations").click();
  await page.locator("#prompt").focus();
  await page.keyboard.press("Control+p");
  await input.fill("src/"+name+":2");
  await input.press("Enter");
  await page.locator("#sideAskSelection:enabled").waitFor();
  await page.locator("#sideAskSelection").click();
  await page.getByRole("button",{name:"Remove src/"+name+" · lines 2–2",exact:true}).click();
  await page.locator("#prompt").fill("");
  console.log("Quick Open distinguished duplicate names and attached the selected source at the requested line.");
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.getByRole("button",{name:"Search text",exact:true}).click();
  const search = page.locator("#fileTextInput"), matches = page.locator("#fileTextResults button");
  const query = "Line 8000 in";
  await search.fill(query);
  await page.getByText("2 matching lines in 2 files.",{exact:true}).waitFor();
  assert.deepEqual((await matches.evaluateAll(rows => rows.map(row => row.dataset.path+":"+row.dataset.line))).sort(),files.map(file => file + ":8000"));
  assert.deepEqual((await matches.locator("code").allTextContents()).sort(),files.map(file => query + " " + file));
  if (process.env.CODEFACTORY_QA_SCREENSHOT_DIR) {
    await fs.mkdir(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.CODEFACTORY_QA_SCREENSHOT_DIR,"find-in-files.png")});
  }
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const contentFile = await matches.nth(1).getAttribute("data-path");
  await page.keyboard.press("Enter");
  await page.waitForFunction(({query,contentFile}) => {
    const field = document.getElementById("sideFilePreview");
    return document.getElementById("sideFileTitle")?.dataset.path === contentFile &&
      document.getElementById("sidePreviewStatus").textContent.startsWith("Line 8000 ·") &&
      document.activeElement === field && field.value.slice(field.selectionStart,field.selectionEnd) === query;
  },{query,contentFile});
  console.log("Find in files returned both matching snippets and opened line 8000 of the selected file.");
  function previewPosition(expected) {
    const field = document.getElementById("sideFilePreview");
    const actual = {path:document.getElementById("sideFileTitle").dataset.path,focus:document.activeElement.id,
      start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,top:field.scrollTop,left:field.scrollLeft};
    return expected ? Object.keys(expected).every(key=>actual[key]===expected[key]) : actual;
  }
  await page.locator("#sideFilePreview").evaluate(field=>{ field.scrollTop += 38; });
  const saved = await page.evaluate(previewPosition);
  assert.equal(saved.path,contentFile);
  assert.equal(saved.focus,"sideFilePreview");
  assert.equal(saved.end-saved.start,query.length);
  async function expectRestored(action) {
    try {
      await page.waitForFunction(previewPosition,saved);
    } catch (error) {
      assert.deepEqual(await page.evaluate(previewPosition),saved,action);
      throw error;
    }
  }
  for (const open of [()=>page.keyboard.press("Control+f"),()=>page.locator("#sideSearchCurrentFile").click()]) {
    await open();
    await search.waitFor();
    assert.equal(await search.inputValue(),query);
    await search.fill("new search");
    await search.press("Escape");
    await expectRestored("File Find restored the preview selection and viewport on cancellation");
  }
  async function chooseFile(ref) {
    await input.fill(ref);
    await input.press("Enter");
    await page.waitForFunction(([file,line])=>document.getElementById("sideFileTitle").dataset.path===file &&
      document.getElementById("sidePreviewStatus").textContent.split(" · ")[0]==="Line "+line &&
      document.activeElement===document.getElementById("sideFilePreview"),ref.split(":"));
  }
  async function visit(ref) {
    await page.locator("#sideFindFile").click();
    await chooseFile(ref);
  }
  const back = page.getByRole("button",{name:"Back in Files"});
  const forward = page.getByRole("button",{name:"Forward in Files"});
  await visit("src/example.js:1");
  await page.keyboard.press("Control+p");
  await page.getByText("Recently opened files",{exact:true}).waitFor();
  const recent = await options.evaluateAll(nodes => nodes.map(n => n.dataset.path));
  assert.equal(recent[0],"src/example.js");
  assert.equal(recent[1],contentFile);
  assert.equal(new Set(recent).size,recent.length);
  await page.locator("#quickOpenDialog").evaluate(async dialog => {
    // Reopen before Chromium delivers the preceding dialog's close event.
    const closed = new Promise(resolve => dialog.addEventListener("close",resolve,{once:true}));
    dialog.querySelector('[aria-label="Close Quick Open"]').click();
    document.getElementById("sideFindFile").click();
    await closed;
  });
  assert.equal(await input.getAttribute("aria-expanded"),"true");
  assert.deepEqual(await options.evaluateAll(nodes => nodes.map(n => n.dataset.path)),recent);
  await input.press("ArrowDown");
  await input.press("Enter");
  await expectRestored("Recent file after closing and reopening Quick Open");
  await page.keyboard.press("Control+p");
  await input.press("Escape");
  await expectRestored("Cancelling Quick Open from a focused preview");
  await page.keyboard.press("Control+p");
  await chooseFile("src/example.js:1");
  await back.press("Enter");
  await expectRestored("Back after leaving the preview with Ctrl+P");
  await page.keyboard.press("Control+Shift+p");
  await page.locator("#commandInput").fill("find file");
  await page.locator("#command-sideFindFile").click();
  await chooseFile("src/example.js:1");
  await page.keyboard.press("Control+p");
  await options.nth(1).waitFor();
  assert.equal(await options.nth(1).getAttribute("data-path"),contentFile);
  await input.press("ArrowDown");
  await input.press("Enter");
  await expectRestored("Recent file after leaving via the command palette");
  await visit("src/example.js:1");
  await back.click();
  await expectRestored("Back after leaving via the toolbar");
  await forward.click();
  await page.locator('#sideFileTitle[data-path="src/example.js"]').waitFor();
  await page.waitForFunction(()=>document.activeElement===document.getElementById("sideFilePreview"));
  const pathOnDisk = path.join(workspace,contentFile), original = await fs.readFile(pathOnDisk);
  try {
    await fs.writeFile(pathOnDisk,"// worktree changed\n");
    await back.click();
    await page.getByText("File changed since this visit.",{exact:true}).waitFor();
    assert.equal(await page.locator("#sideFilePreview").inputValue(),"// worktree changed\n");
    assert.equal(await page.locator("#sideAskSelection").isDisabled(),true);
  } finally { await fs.writeFile(pathOnDisk,original); }
  await visit((contentFile===files[0] ? files[1] : files[0])+":200");
  assert.ok(await forward.isHidden());
  assert.ok(await page.locator("#sideFileForward").isDisabled());
  console.log("Files history restored a partial preview and its selection, reread changed files, and discarded the forward branch on a new visit.");
};
