const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function searchNavigationPalette(page,workspace) {
  const prompt = page.locator("#prompt"), commands = page.locator("#commandInput");
  async function findAction(query) {
    await page.keyboard.press("Control+Shift+p");
    await commands.fill(query);
  }
  for (const [query,id] of [["open project","workspaceJump"],["open drafts","draftsToggle"],["open settings","settingsToggle"]]) {
    await findAction(query);
    assert.equal(await commands.getAttribute("aria-activedescendant"),"command-"+id,query);
    await commands.press("Escape");
  }
  for (const [query,target] of [["theme","#theme input:checked"],["placement","#filesPlacement input:checked"],
    ["browser placement","#browserPlacement input:checked"],["memory file",'[data-settings-file="user"]']]) {
    await findAction(query);
    await commands.press("Enter");
    const control=page.locator(target);
    await control.waitFor({state:"attached"});
    assert.ok(await control.evaluate(element=>element===document.activeElement && !element.closest(".settings-group").hidden),query);
    if (query.includes("placement")) {
      const tool=query.startsWith("browser") ? "browser" : "files";
      const icon=page.locator("#"+tool+"PlacementLabel use");
      const previews=page.locator("#placementPreview .preview-"+tool+":visible");
      const symbol=await icon.getAttribute("href");
      assert.equal(await previews.count(),await control.inputValue()==="both" ? 2 : 1);
      assert.ok(await previews.evaluateAll((items,href)=>items.every(item=>
        item.querySelector("use").getAttribute("href")===href && getComputedStyle(item).outlineStyle==="solid"),symbol));
    }
    await page.keyboard.press("Escape");
  }
  await findAction("Ctrl+F table");
  await page.getByRole("option",{name:/Find in table .*View shortcut/}).waitFor();
  await commands.fill("Shift + Ctrl + P");
  await page.getByRole("option",{name:/Find an action/}).waitFor();
  await commands.fill("Shift+P");
  assert.equal(await page.getByRole("option",{name:/Find an action/}).count(),0);
  await commands.fill("archive F3");
  await page.getByRole("option",{name:/Next archive match/}).waitFor();
  await commands.fill("Alt+ArrowUp");
  await page.getByRole("option",{name:/Previous or next change .*View shortcut/}).waitFor();
  await commands.press("Escape");
  await findAction("find and replace");
  await page.getByRole("option",{name:/Find and replace .*View shortcut/}).waitFor();
  await commands.press("Escape");
  await findAction("Control H");
  await page.getByRole("option",{name:/Find and replace · Prompt editor/}).waitFor();
  await commands.press("Enter");
  await page.locator("#shortcutList").getByText("Find and replace",{exact:true}).waitFor();
  await page.locator("#shortcutDialog").getByRole("button",{name:"Close keyboard shortcuts"}).click();
  await findAction("shortcuts");
  await commands.press("Enter");
  await page.locator("#shortcutSearch").fill("tabs");
  await page.locator("#shortcutList span").filter({hasText:"Search open tabs"}).waitFor();
  assert.equal(await page.locator("#shortcutList li:first-child span mark").innerText(),"tabs");
  assert.equal(await page.locator("#shortcutList li:first-child span").innerText(),"Search open tabs");
  for (const [query,match] of [["Ctrl+Shift",/Find an action/],["Escape",/Return to reading position/],
    ["Return",/Send prompt/],["Del",/Close selected tab/],["Control + H",/Prompt editor/],["table",/Ctrl\+F/],
    ["Transcript",/Shift\+Enter/],["archive",/Return to reading position/],["Shift+Control+P",/Find an action/],["Review preview",/Previous or next result/],
    ["ArrowDown",/Alt\+Down/],["Left",/Previous or next result/],["↑",/Alt\+Up/]]) {
    await page.locator("#shortcutSearch").fill(query);
    assert.match(await page.locator("#shortcutList").innerText(),match);
  }
  await page.locator("#shortcutDialog").getByRole("button",{name:"Close keyboard shortcuts"}).click();
  await findAction("");
  const list = page.getByRole("listbox",{name:"Matching actions"});
  const groups = list.getByRole("group");
  assert.deepEqual(await groups.getByRole("heading").allTextContents(),[
    "Workspace","Files and tools","Repository","Conversation","Composer","Tabs and import","Writing tools",
    "Activity and context","Manage conversation","Settings","Preferences","Navigation","Unavailable"
  ]);
  const searchFieldStyle = field => {
    const style = getComputedStyle(field);
    return [style.minHeight,style.paddingInlineStart,style.borderRadius,style.outlineWidth,style.outlineOffset];
  };
  const paletteFieldStyle = await commands.evaluate(searchFieldStyle);
  assert.ok(await list.getByRole("option").evaluateAll(rows => rows.every(row => {
    const icon = row.querySelector("svg[aria-hidden=true]");
    return icon?.clientWidth === 16 && icon.clientHeight === 16 &&
      document.querySelector(icon.querySelector("use").getAttribute("href"))?.localName === "symbol";
  })),"All actions have a 16px icon with a matching symbol");
  const weights=await list.getByRole("option").evaluateAll(rows=>rows.map(row=>[
    row.getAttribute("aria-selected"),getComputedStyle(row).fontWeight,row.querySelector("svg").getBoundingClientRect().x
  ]));
  assert.ok(weights.every(([selected,weight,x])=>weight===(selected==="true" ? "600" : "400") && x===weights[0][2]));
  const findKeys = list.locator("#command-sideFindFile kbd");
  const expandKeys = list.locator("#command-expandPrompt kbd");
  assert.deepEqual(await expandKeys.locator("span").allTextContents(),["Ctrl","Shift","Enter"]);
  const rightEdge = keys => keys.getBoundingClientRect().right;
  assert.ok(Math.abs(await findKeys.evaluate(rightEdge) - await expandKeys.evaluate(rightEdge)) < 1);
  const workspaceCommands = groups.filter({has:page.getByRole("heading",{name:/^(Workspace|Files and tools|Repository)$/})}).getByRole("option");
  for (let i=0; i<await workspaceCommands.count(); i++) await commands.press("ArrowDown");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-new");
  await commands.press("ArrowUp");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-memoryLessons");
  await commands.press("ArrowUp");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-rules");
  await commands.fill("projects");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-browseProjects");
  await commands.fill("/");
  assert.equal(await list.getByRole("option").count(),0);
  const fallback=page.locator("#jumpFromActions");
  assert.match(await fallback.textContent(),/Find “\/” in chats and projects/);
  await fallback.click();
  const transferred=page.locator("#workspaceJumpInput");
  assert.equal(await transferred.inputValue(),"/");
  await page.getByRole("button",{name:"Close Jump",exact:true}).click();
  await transferred.waitFor({state:"hidden"});
  await findAction("search mesages");
  await page.locator("#commandStatus").getByRole("button",{name:"Search messages",exact:true}).click();
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-sideFilterToggle");
  await commands.fill("file");
  assert.match(await list.locator("#command-filesPlacement").evaluate(node=>node.closest('[role="group"]').querySelector('h3').textContent),/Settings/);
  assert.match(await list.locator("#command-attach").evaluate(node=>node.closest('[role="group"]').querySelector('h3').textContent),/Composer/);
  assert.match(await list.locator("h3").first().innerText(),/^Panel · \d+$/);
  assert.equal(await list.getByRole("option").first().getAttribute("data-best"),"Best match");
  assert.equal(await list.locator("h3").filter({hasText:/^Panel/}).count(),1);
  assert.match(await page.locator("#commandHeading + #actionCount").innerText(),/^\d+ actions$/);
  await commands.fill("read only");
  assert.equal(await commands.getAttribute("aria-activedescendant"),null);
  for (const [query,target] of [["act","startAct"],["filter","filters"],["files","railFiles"],["move files panel","filesPlacement"],
    ["search conversation","findInConversation"],["search all conversations","sideFilterToggle"]]) {
    await commands.fill(query);
    assert.equal(await commands.getAttribute("aria-activedescendant"),"command-"+target,query);
  }
  await commands.fill("search");
  const first = list.getByRole("option").first();
  assert.equal(await first.getAttribute("id"),"command-sideFilterToggle","Search messages remains the default before Search text");
  assert.equal(await commands.getAttribute("aria-activedescendant"),await first.getAttribute("id"));
  assert.ok(await list.getByRole("option",{name:"Search messages",exact:true}).isVisible());
  assert.equal(await first.evaluate(el=>[...CSS.highlights.get("action-match")].find(r=>el.contains(r.startContainer)).toString()),"Search");
  await commands.press("ArrowDown");
  assert.equal(await commands.getAttribute("aria-activedescendant"),await list.getByRole("option").nth(1).getAttribute("id"));
  await commands.fill("Control + P");
  assert.equal(await groups.count(),1);
  assert.equal(await page.locator("#command-sideFindFile kbd").textContent(),"Ctrl+P");
  await commands.press("Enter");
  await page.locator("#quickOpenInput").press("Escape");
  await findAction("Review Git changes");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-gitReview");
  await commands.press("Enter");
  await page.locator("#gitReviewDialog[open]").waitFor();
  await page.locator("#closeGitReview").click();
  await findAction("saved passages");
  assert.equal(await page.locator("#command-showBookmarks").count(),1);
  for (const [label,id] of [["Check PR status","checkBranchPR"],["Rename…","renameChat"],["Copy original prompt","copyPrompt"],
      ["Export as Markdown…","exportChat"],["Report a bug…","troubleshoot"],["Delete conversation…","deleteChat"],
      ["Side question","sideLabel"],["Queue follow-up with files…","queueWithFiles"]]) {
    await commands.fill(label);
    assert.equal(await list.locator("#command-"+id).count(),1,label);
  }
  assert.equal(await page.locator("#toolsMenu #report, #reportToolsHeading").count(),0);
  for (const phrase of ["Report a bug…","Report conversation"]) {
    await commands.fill(phrase);
    assert.deepEqual(await list.getByRole("option").evaluateAll(rows=>rows.map(row=>row.id)),["command-troubleshoot"]);
  }
  await commands.press("Enter");
  await page.locator("#reportDialog[open] #dismissReport").click();
  for (const [name,id] of [["File diffs","railDiffs"],["File browser","railFiles"],["Web browser","railBrowser"]]) {
    await findAction(name);
    await list.getByRole("option",{name,exact:true}).waitFor();
    await commands.press("Enter");
    await page.locator("#"+id+'[aria-expanded="true"]').waitFor();
    await findAction(name);
    await commands.press("Enter");
    assert.ok(await page.locator("#closeProjectTool").isVisible());
    await page.locator("#closeProjectTool").click();
  }
  await findAction("Open terminal in project root");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-railTerminal");
  await commands.press("Escape");
  await findAction("skills and agents");
  await commands.press("Enter");
  await page.locator("#customizationsDialog[open]").press("Escape");
  await findAction("writing tools");
  for (const id of ["writingTools","customizations","improve","responseDetail","openInsights"])
    await list.locator("#command-"+id).waitFor();
  await commands.press("Enter");
  assert.ok(await page.locator("#writingMenu").evaluate(node=>node.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await findAction("response detail");
  await commands.press("Enter");
  assert.ok(await page.locator("#responseDetail").evaluate(node=>node===document.activeElement));
  await page.keyboard.press("Escape");
  await findAction("expand");
  assert.match(await page.locator("#command-expandPrompt").textContent(),/Expand editor.*Ctrl\+Shift\+Enter/);
  await commands.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#expandPrompt").getAttribute("aria-expanded")==="true");
  await findAction("collapse");
  assert.match(await page.locator("#command-expandPrompt").textContent(),/Collapse editor/);
  await commands.press("Enter");
  await findAction("scheduled");
  await commands.press("Enter");
  await page.locator("#scheduleDialog[open]").waitFor();
  await page.locator("#closeSchedule").click();
  await page.locator("#sideConversations").click();
  await findAction("search conversations");
  assert.equal(await commands.getAttribute("aria-activedescendant"),"command-sideFilterToggle");
  assert.equal(await page.locator("#command-sideFilterToggle kbd").textContent(),"Ctrl+Shift+F");
  await commands.press("Enter");
  const search = page.getByRole("searchbox",{name:"Search titles and messages"});
  await search.fill("palette search");
  await findAction("ctrl+shift+f");
  await commands.press("Enter");
  assert.equal(await search.inputValue(),"palette search");
  assert.ok(await search.evaluate(field=>field === document.activeElement));
  await search.press("Escape");
  console.log("The palette found shortcuts, expanded and collapsed the editor, opened scheduling and focused conversation search.");
  await prompt.press("Control+Shift+p");
  await commands.fill("saved plan");
  const plan = page.locator("#command-showPlan");
  assert.equal(await plan.getAttribute("aria-disabled"),"true");
  const reason = list.getByText("Save a plan in this conversation.",{exact:true});
  assert.equal(await reason.count(),1);
  for (const id of ["showPlan","executePlan"]) {
    assert.equal(await page.locator("#command-"+id).getAttribute("aria-describedby"),await reason.getAttribute("id"));
  }
  assert.equal(await commands.getAttribute("aria-describedby"),await reason.getAttribute("id"));
  await commands.press("ArrowDown");
  assert.equal(await commands.getAttribute("aria-activedescendant"),null);
  assert.equal(await list.locator('[aria-selected="true"]').count(),0);
  await commands.press("Enter");
  assert.ok(await commands.isVisible());
  await commands.fill("attach");
  const runnable = list.locator('[role="option"]:not([aria-disabled="true"])');
  for (const id of await runnable.evaluateAll(options => options.map(option=>option.id))) {
    assert.equal(await commands.getAttribute("aria-activedescendant"),id);
    await commands.press("ArrowDown");
  }
  await commands.fill("model priority");
  await commands.press("Enter");
  await page.locator("#routerDialog[open]").waitFor();
  await page.locator("#routerClose").click();
  await page.locator("#toolsToggle").click();
  const menu = page.locator("#toolsMenu");
  const commandIcons=await menu.evaluate(node=>["memory","compact","trees","restart","toggleSuggestions","mail"].map(id=>{
    const ref=node.querySelector("#"+id+" use").getAttribute("href");
    return document.querySelector(ref)?.id;
  }));
  assert.ok(commandIcons.every(Boolean));
  assert.equal(new Set(commandIcons).size,6,"Each Tools command has a distinctive symbol");
  assert.ok(await menu.getByRole("group",{name:"Workspace",exact:true}).isVisible());
  assert.ok(await menu.getByRole("group",{name:"Conversation",exact:true}).isVisible());
  assert.equal(await menu.locator("#openCommandPalette kbd").innerText(),"Ctrl+Shift+P");
  assert.ok(await menu.getByRole("button",{name:"Inline suggestions",exact:true}).isVisible());
  const section=menu.locator("details").filter({has:page.locator("#conversationToolsHeading")});
  assert.equal(Number(await section.locator(".tool-count").textContent()),await section.locator("button:not([hidden])").count());
  await section.locator("summary").press("Enter");
  assert.ok(await menu.locator("#toggleSuggestions").isHidden());
  await section.locator("summary").press("Enter");
  assert.ok(await menu.locator("#toggleSuggestions").isVisible());
  await page.locator("#openCommandPalette").click();
  await commands.fill("search workspace contents");
  await commands.press("Enter");
  const query = "searchNavigationFixture";
  await fs.writeFile(path.join(workspace,"navigation-a.txt"),Array.from({length:42},(_,i) => query+" "+i).join("\n"));
  await fs.writeFile(path.join(workspace,"navigation-b.txt"),query);
  const input = page.locator("#fileTextInput"), rows = page.locator("#fileTextResults button");
  await input.fill(query);
  assert.deepEqual(paletteFieldStyle,await input.evaluate(searchFieldStyle),"Action and file search share field and focus styling");
  await rows.nth(42).waitFor();
  assert.ok(await page.locator("#fileTextDialog").evaluate(dialog=>
    Math.abs(dialog.offsetWidth-Math.min(900,innerWidth-32))<=1));
  assert.equal(await page.locator("#fileTextResults summary").first().evaluate(header=>getComputedStyle(header).position),"sticky");
  assert.equal(await page.locator('#fileTextResults summary[title$="navigation-a.txt"] small').innerText(),"42 hits");
  const filters = page.getByRole("button",{name:"Filters",exact:true});
  assert.equal(await filters.getAttribute("aria-expanded"),"false");
  assert.equal(await page.locator("#fileTextFolder").isVisible(),false);
  const summary = page.getByRole("status").filter({hasText:"43 matching lines in 2 files."});
  const summaryBox = await summary.boundingBox(), firstBox = await rows.first().boundingBox();
  assert.ok(summaryBox.y + summaryBox.height <= firstBox.y,"The count appears above the first match");
  // Follow the last match and wrap across files in both directions.
  const last = rows.last(), lastPath = await last.getAttribute("data-path");
  await last.click();
  const title = page.locator("#sideFileTitle");
  const atMatch = position => page.waitForFunction(value=>document.getElementById("matchPosition").textContent === value,position+" of 43");
  await atMatch(43);
  await page.locator("#nextMatch").click();
  await atMatch(1);
  assert.notEqual(await title.getAttribute("data-path"),lastPath);
  await page.keyboard.press("Shift+F3");
  await atMatch(43);
  assert.equal(await title.getAttribute("data-path"),lastPath);
  // A new hit on disk must not alter the original result set on Back.
  await fs.writeFile(path.join(workspace,"navigation-c.txt"),query);
  await page.locator("#backToMatches").click();
  assert.equal(await rows.count(),43);
  assert.equal(await last.evaluate(row=>row===document.activeElement && row.getAttribute("aria-current")==="true"),true);
  assert.ok(await page.locator("#fileTextResults").evaluate(node=>node.scrollTop>0));
  await last.press("Enter");
  await page.locator("#sideFilePreview").press("F3");
  await atMatch(1);
  await page.locator("#previousMatch").click();
  await atMatch(43);
  await fs.mkdir(path.join(workspace,"scope-fixture"));
  for (const name of ["one.ts","two.ts","other.txt"])
    await fs.writeFile(path.join(workspace,"scope-fixture",name),query);
  await fs.writeFile(path.join(workspace,"outside.ts"),query);
  await page.locator("#backToMatches").click();
  const searchDialog = page.locator("#fileTextDialog");
  const folder = searchDialog.getByLabel("Folder",{exact:true}), pattern = searchDialog.getByLabel("Filename pattern",{exact:true});
  await filters.press("Enter");
  assert.equal(await filters.getAttribute("aria-expanded"),"true");
  await folder.fill("scope-fixture");
  await pattern.fill("*.ts");
  await page.getByText("2 matching lines in 2 files.",{exact:true}).waitFor();
  await filters.press("Space");
  assert.equal(await folder.isVisible(),false);
  assert.equal(await filters.innerText(),"Filters (2)");
  const removeFolder = searchDialog.getByRole("button",{name:"Remove folder filter: scope-fixture",exact:true});
  const removePattern = searchDialog.getByRole("button",{name:"Remove filename pattern filter: *.ts",exact:true});
  assert.ok(await removeFolder.isVisible() && await removePattern.isVisible());
  assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(n => n.dataset.path).sort()),["scope-fixture/one.ts","scope-fixture/two.ts"]);
  const second = await rows.nth(1).getAttribute("data-path");
  await rows.first().click();
  await page.locator("#sideFilePreview").press("F3");
  await page.waitForFunction(path => document.getElementById("sideFileTitle")?.dataset.path === path,second);
  await page.locator("#backToMatches").click();
  assert.equal(await folder.inputValue(),"scope-fixture");
  assert.equal(await pattern.inputValue(),"*.ts");
  assert.equal(await rows.nth(1).getAttribute("aria-current"),"true");
  await removeFolder.press("Enter");
  assert.equal(await filters.innerText(),"Filters (1)");
  await page.getByText("3 matching lines in 3 files.",{exact:true}).waitFor();
  assert.ok(await input.evaluate(field=>field === document.activeElement));
  await removePattern.click();
  await rows.nth(47).waitFor();
  assert.equal(await searchDialog.getByRole("group",{name:"Applied filters"}).isVisible(),false);
  await input.press("Escape");
  console.log("Folder and filename filters narrowed 48 matches to two; F3 and Back kept both filters, and clearing them restored all 48.");
  console.log("File search navigated 43 cached matches across files, wrapped by keyboard and restored result focus and scroll. Action search found router settings and explained a missing saved plan.");
};
