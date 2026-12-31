const {projectAction} = require("./project-actions.cjs");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

exports.chatFiles = async function chatFiles(app,page,{primary,secondary,excluded}) {
  const file = "common/currency.ts", word = "settlement_currency";
  const declaration="export const "+word+" = 'EUR';", offset=declaration.indexOf(word);
  for (const root of [primary,secondary,excluded]) {
    await fs.mkdir(path.join(root,"common"),{recursive:true});
    await fs.writeFile(path.join(root,file),"// "+path.basename(root)+"\n"+declaration+"\n");
  }
  const primaryName=path.basename(primary), secondaryName=path.basename(secondary);
  const preview=page.locator("#sideFilePreview");
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator("#sideFindFile").click();
  await page.locator("#quickOpenRepository").selectOption({label:"All chat folders"});
  const quick=page.locator("#quickOpenInput");
  await quick.fill(file+":2");
  const options=page.locator("#quickOpenResults [role=option]");
  await options.nth(1).waitFor();
  assert.equal(await options.count(),2);
  assert.deepEqual(await options.locator("span").allTextContents(),[primaryName+" · common/",secondaryName+" · common/"]);
  await quick.press("ArrowDown");
  await quick.press("Enter");
  await page.waitForFunction(name=>document.getElementById("sideFilePreview").value.startsWith("// "+name),secondaryName);
  assert.equal(await preview.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),"export const "+word+" = 'EUR';");
  // Capture the real clipboard IPC without replacing the user's clipboard.
  await app.evaluate(({clipboard})=>{
    globalThis.referenceClipboard={original:clipboard.writeText};
    clipboard.writeText=text=>{globalThis.referenceClipboard.text=text;};
  });
  try {
    const copy=page.locator("#sideCopyReference");
    await copy.click();
    await page.locator("#sideSelectionStatus").filter({hasText:"Copied "+secondaryName+"::"+file+":2"}).waitFor();
    await preview.evaluate(field=>{field.focus();field.select();});
    await page.locator("#sideSelectionCount").filter({hasText:"Lines 1–2"}).waitFor();
    await copy.click();
    await page.locator("#sideSelectionStatus").filter({hasText:"Copied "+secondaryName+"::"+file+":1-2"}).waitFor();
    const reference=await app.evaluate(()=>globalThis.referenceClipboard.text);
    assert.equal(reference,secondaryName+"::"+file+":1-2");
    await page.keyboard.press("Control+p");
    await quick.fill(reference);
    await quick.press("Enter");
    await page.locator("#sidePreviewStatus").filter({hasText:"Lines 1–2"}).waitFor();
    assert.equal(await preview.evaluate(field=>field.value.slice(field.selectionStart,field.selectionEnd)),
      "// "+secondaryName+"\nexport const "+word+" = 'EUR';\n");
  } finally {
    await app.evaluate(({clipboard})=>{clipboard.writeText=globalThis.referenceClipboard.original; delete globalThis.referenceClipboard;});
  }
  await page.locator("#sidePinFile").click();
  const reveal=async()=>{
    const view=page.locator("#sideViewToggle");
    if (await view.isVisible()) await view.click();
    await page.getByRole("button",{name:"Reveal in Files",exact:true}).click();
  };
  await reveal();
  await page.waitForFunction(file=>document.activeElement?.dataset.path === file &&
    document.activeElement.getAttribute("aria-current") === "true",file);
  assert.equal(await page.locator("#sideTreeRepository").inputValue(),secondary);
  const treeWorkspace=page.locator("#sideFileWorkspace");
  assert.equal(await treeWorkspace.textContent(),secondaryName);
  assert.equal(await treeWorkspace.getAttribute("title"),secondary);
  assert.equal(await page.locator("#readerFullPath").textContent(),secondaryName+" / "+file);
  assert.equal(await preview.evaluate(node=>node.value.split("\n")[0]),"// "+secondaryName);
  await page.locator("#sideTreeRepository").selectOption("");
  assert.equal(await treeWorkspace.textContent(),primaryName);
  assert.equal(await treeWorkspace.getAttribute("title"),primary);
  assert.equal(await page.locator("#readerFullPath").textContent(),secondaryName+" / "+file);
  assert.equal(await page.locator('#sideTree [aria-current="true"]').count(),0);
  await reveal();
  await page.waitForFunction(file=>document.activeElement?.dataset.path === file,file);

  await preview.press("Control+f");
  await page.locator("#fileTextHeading").filter({hasText:"Find in "+secondaryName+" · "+file}).waitFor();
  await page.locator("#fileTextInput").fill(word);
  await page.locator("#fileTextStatus").filter({hasText:"1 matching line in 1 file"}).waitFor();
  assert.equal(await page.locator("#fileTextResults summary").getAttribute("title"),secondaryName+" · "+file);
  await page.locator("#fileTextInput").press("Escape");
  await page.locator("#sideFindText").click();
  await page.locator("#fileTextRepository").selectOption({label:"All chat folders"});
  await page.locator("#fileTextInput").fill(word);
  const groups=page.locator("#fileTextResults details");
  await groups.nth(1).waitFor();
  assert.deepEqual(await groups.locator("summary").evaluateAll(rows=>rows.map(row=>row.title)),[primaryName+" · "+file,secondaryName+" · "+file]);
  await page.locator("#fileTextInput").press("Enter");
  const columns=" · cols "+(offset+1)+"–"+(offset+word.length);
  const selectionChip=name=>page.getByRole("button",{name:"Preview "+name+"/"+file+" · lines 2–2"+columns+" · "+word,exact:true});
  const attach=async name=>{
    await page.waitForFunction(({name,word})=>{
      const field=document.querySelector("#sideFilePreview");
      return field.value.startsWith("// "+name) && field.value.slice(field.selectionStart,field.selectionEnd)===word;
    },{name,word});
    await page.locator("#sideAddSelection").click();
    await selectionChip(name).waitFor();
  };
  await attach(primaryName);
  await page.locator("#sideFileTitle").click();
  await page.locator("#nextMatch").click();
  await attach(secondaryName);
  for (const name of [primaryName,secondaryName]) {
    const chip=selectionChip(name);
    await chip.click();
    assert.equal(await page.locator("#attachmentText").innerText(),word);
    await page.locator("#attachmentFindToggle").click();
    await page.locator("#attachmentQuery").fill(word);
    await page.locator("#attachmentMatchCount").filter({hasText:"1 of 1 · Line 2"}).waitFor();
    assert.equal(await page.locator("#attachmentCopyReference").getAttribute("title"),
      "Copy "+name+"::"+file+":2:"+(offset+1)+"-2:"+(offset+word.length)+" for Quick Open (Ctrl+P)");
    await page.locator("#attachmentOpenSource").click();
    await page.waitForFunction(name=>document.getElementById("sideFilePreview").value.startsWith("// "+name),name);
    assert.equal(await preview.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),word);
    if (await page.locator("#backToChat").isVisible()) await page.locator("#backToChat").click();
    await chip.click();
    await page.locator("#removeAttachment").click();
    await chip.waitFor({state:"detached"});
    if (name===primaryName) await page.locator("#closeAttachments").click();
  }
  await page.locator("#sideFindFile").click();
  await page.getByText("Recently opened files",{exact:true}).waitFor();
  const recent = page.locator('#quickOpenResults [data-path="common/currency.ts"]');
  assert.deepEqual(await recent.locator("span").allTextContents(),[secondaryName+" · common/",primaryName+" · common/"]);
  const picker = page.locator("#quickOpenRepository");
  await picker.selectOption("");
  assert.deepEqual(await recent.locator("span").allTextContents(),[primaryName+" · common/"]);
  await recent.click();
  await page.waitForFunction(name=>document.getElementById("sideFilePreview").value.startsWith("// "+name),primaryName);
  await page.locator("#sideFindFile").click();
  await picker.selectOption(secondary);
  assert.deepEqual(await recent.locator("span").allTextContents(),[secondaryName+" · common/"]);
  await quick.press("Enter");
  await page.waitForFunction(name=>document.getElementById("sideFilePreview").value.startsWith("// "+name),secondaryName);
  const picked="picked.txt";
  await fs.writeFile(path.join(secondary,picked),"secondary excerpt");
  await app.evaluate(({dialog},source)=>{
    const show=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{dialog.showOpenDialog=show;return {canceled:false,filePaths:[source]};};
  },path.join(secondary,picked));
  await page.locator("#backToChat").click();
  await page.locator("#attachToggle").click();
  await page.locator("#attachSelection").click();
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value==="secondary excerpt");
  await preview.press("Control+a");
  await page.locator("#sideAddSelection").click();
  await page.getByRole("button",{name:"Remove "+secondaryName+"/"+picked+" · lines 1–1",exact:true}).click();
  await projectAction(page,"search");
  // This saved journal predates folder inheritance and still has primary-only access.
  await page.locator("#projectChats").getByText("Instrument log",{exact:true}).click();
  await page.locator('#chat article[data-role="assistant"]').getByText("Reading 159",{exact:true}).waitFor();
  await page.locator("#sideFiles").click();
  assert.equal(await page.getByRole("tab",{name:"Pinned · "+secondaryName+" / "+file,exact:true}).count(),0);
  assert.equal(await preview.evaluate((node,name)=>node.value.startsWith("// "+name),secondaryName),false);
  await page.locator("#sideFindFile").click();
  assert.equal(await recent.filter({hasText:secondaryName}).count(),0);
  await quick.press("Escape");
  await page.locator("#sideFindText").click();
  assert.equal(await page.locator("#fileTextRepository").isVisible(),false);
  await page.locator("#fileTextInput").fill(word);
  await page.getByText("1 matching line in 1 file.",{exact:true}).waitFor();
  const primaryResult = groups.locator("summary");
  assert.equal(await primaryResult.getAttribute("title"),file);
  assert.equal(await primaryResult.locator("strong").textContent(),"currency.ts");
  assert.equal(await primaryResult.locator("small").textContent(),"1 hit");
  await page.locator("#fileTextInput").press("Escape");
  await projectAction(page,"search");
  await page.locator("#projectChats").getByText("Compare the drawing specification",{exact:true}).click();
  await page.getByText("This chat can also read " + secondary,{exact:true}).waitFor();
  console.log("Both chat-scoped search tools distinguished equal paths; primary and secondary selections retained their repository on the draft. A primary-only chat excluded the secondary results and pin.");
};

exports.projectSearch = async function projectSearch(page,{home,first,second}) {
  const {withSession} = await import("../../../packages/engine/sessions.js");
  const treeId = randomUUID(), root = path.join(home,"scope-test-worktree");
  const branch = "maintenance";
  await fs.mkdir(root);
  const registry = path.join(home,"task-worktrees");
  await fs.mkdir(registry,{recursive:true});
  await fs.writeFile(path.join(registry,treeId+".json"),JSON.stringify({id:treeId,branch,workspace:root,path:root,sourceWorkspace:second}));
  const term = "pressure-boundary";
  for (const [dir,title,count] of [[first,term+" batch observations",70],[second,"Intake",1],[root,"Maintenance record",1]]) {
    await withSession(home,dir,undefined,async(session,_root,save) => {
      session.title = title;
      session.outcome = "complete";
      session.messages = Array.from({length:count},(_,i) => ({role:"user",content:term+" "+i}));
      if (dir===root) session.messages.push({role:"assistant",content:"Gauge A. Review **gauge** B. GAUGE C."});
      else session.messages.push({role:"assistant",content:"Gauge outside the task worktree."});
      await save();
    });
  }
  const input = page.locator("#projectChatSearch"), scope = page.getByLabel("Search location",{exact:true});
  const hits = page.locator("#projectChats button[data-chat]");
  await input.fill(term);
  await page.locator("#projectSearchMore").waitFor();
  assert.equal(await hits.count(),60);
  await page.locator("#projectSearchMore").press("Enter");
  await page.getByText("73 matches · 1 title · 72 message hits",{exact:true}).waitFor();
  assert.equal(await hits.count(),73);
  assert.equal(new Set(await hits.evaluateAll(buttons=>buttons.map(button=>button.dataset.key))).size,73);
  assert.ok(await hits.nth(60).evaluate(button=>button===document.activeElement));
  assert.equal(await input.inputValue(),term);
  assert.equal(await page.locator("#projectSearchMore").isVisible(),false);
  const nav=page.locator("#chatSearchNavigation");
  const batchId=await hits.nth(60).getAttribute("data-chat");
  await hits.nth(60).press("Enter");
  // Title and message hits share the same position in the list and navigation.
  await nav.getByText("Result 61 of 73",{exact:true}).waitFor();
  await nav.getByRole("button",{name:"Next search match"}).click();
  await nav.getByText("Result 62 of 73",{exact:true}).waitFor();
  await nav.getByRole("button",{name:"Focus results",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll("#projectChats button[data-chat]")[61]===document.activeElement);
  assert.equal(await hits.count(),73);
  await page.keyboard.press("Control+Shift+f");
  const globalInput = page.locator("#sideSessionFilter"), globalScope = page.locator("#sideChatScope");
  await page.locator("#sideSearchFilters").click();
  await globalInput.fill("pressure-boundary");
  for (const scope of ["all","project"]) {
    await globalScope.selectOption(scope);
    await page.locator("#sideSearchMore").waitFor();
    await page.locator("#sideSearchMore").press("Enter");
    await page.locator("#sideSessionEmpty").filter({hasText:"73 matches"}).waitFor();
    // The disclosure is keyboard navigable too, but only title and message
    // links represent search hits. The 70-message chat spans both pages.
    const matches = page.locator("#sideSessionList button:is(.side-match-heading,.side-match)");
    const disclosure = page.locator("#sideSessionList button.side-match-total");
    assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
    assert.equal(await disclosure.innerText(),"71 matches");
    assert.equal(await matches.count(),73);
    assert.equal(new Set(await matches.evaluateAll(rows=>rows.map(row=>row.dataset.searchKey))).size,73);
    assert.ok(await matches.nth(60).evaluate(button=>button===document.activeElement));
    assert.equal(await page.locator("#sideSearchMore").isVisible(),false);
    assert.equal(await globalInput.inputValue(),"pressure-boundary");
  }
  await globalScope.selectOption("all");
  await globalInput.press("Escape");
  await projectAction(page,"search");
  await input.fill("");
  if (await page.locator("#projectSearchFilters").isHidden()) await page.locator("#projectFilterToggle").click();
  await scope.selectOption({label:path.basename(second)});
  await input.fill(term);
  await page.getByText("2 matches",{exact:true}).waitFor();
  const source="Turn 1 · You · ";
  const worktreeLabel = path.basename(second) + " · " + branch;
  assert.deepEqual(new Set(await hits.locator("small").allInnerTexts()),new Set([source+path.basename(second),source+worktreeLabel]));
  await page.locator("#projectFilterToggle").click();
  await scope.selectOption({label:worktreeLabel});
  await page.getByText("1 match",{exact:true}).waitFor();
  assert.equal(await hits.locator("small").innerText(),source+worktreeLabel);
  await input.press("Enter");
  await page.locator("#chat article.search-hit:focus").waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),term);
  await input.fill("gauge");
  await page.locator("#projectChatStatus").getByText("3 matches",{exact:true}).waitFor();
  assert.equal(await hits.count(),1);
  assert.equal(await hits.locator("mark").count(),3);
  await input.press("Enter");
  const current=()=>page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString());
  await nav.getByText("Match 1 of 3 · Message 1 of 1",{exact:true}).waitFor();
  await page.waitForFunction(()=>CSS.highlights.get("conversation-results")?.size===3);
  assert.equal(await current(),"Gauge");
  await nav.getByRole("button",{name:"Next search match"}).click();
  assert.equal(await nav.locator("#chatSearchPosition").innerText(),"Match 2 of 3 · Message 1 of 1");
  assert.equal(await current(),"gauge");
  await nav.getByRole("button",{name:"Next search match"}).click();
  assert.equal(await current(),"GAUGE");
  assert.ok(await nav.getByRole("button",{name:"Next search match"}).isDisabled());
  await nav.getByRole("button",{name:"Previous search match"}).click();
  assert.equal(await current(),"gauge");
  await nav.getByRole("button",{name:"Focus results",exact:true}).click();
  await page.locator("#projectChats button[data-chat]:focus").waitFor();
  await page.locator("#projectChats button[data-chat]:focus").press("Enter");
  await nav.getByText("Match 2 of 3 · Message 1 of 1",{exact:true}).waitFor();
  assert.equal(await current(),"gauge");
  await nav.getByRole("button",{name:"Focus results",exact:true}).click();
  await page.locator("#projectChats button[data-chat]:focus").waitFor();
  if (await page.locator("#projectSearchFilters").isHidden()) await page.locator("#projectFilterToggle").click();
  assert.equal(await scope.locator("option:checked").innerText(),worktreeLabel);
  assert.equal(await input.inputValue(),"gauge");
  await scope.selectOption("");
  await input.fill("");
  console.log("Projects returned to the exact second-page result and navigated all three occurrences within a task worktree.");
  return batchId;
};
