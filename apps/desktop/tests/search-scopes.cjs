const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

exports.draftSearch = async function draftSearch(page,{newer,unsent}) {
  const prompt = page.locator("#prompt"), filter = page.getByRole("searchbox",{name:"Search unsent draft text"});
  const result = page.locator("#sideSessionList button.side-match");
  const repeated = unsent + "\nSecond occurrence of " + unsent + ".";
  await prompt.fill(repeated);
  await filter.fill(newer.toUpperCase());
  assert.equal(await result.locator("mark").innerText(),newer);
  await filter.press("Enter");
  const selection = () => prompt.evaluate(node => ({text:node.value.slice(node.selectionStart,node.selectionEnd),
    index:node.selectionStart,focused:document.activeElement === node}));
  await page.waitForFunction(text=>{
    const node = document.querySelector("#prompt");
    return document.activeElement === node && node.value.slice(node.selectionStart,node.selectionEnd) === text;
  },newer);
  await filter.fill(unsent);
  await result.nth(1).waitFor();
  await filter.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(index=>{
    const node = document.querySelector("#prompt");
    return document.activeElement === node && node.selectionStart === index;
  },repeated.lastIndexOf(unsent));
  assert.deepEqual(await selection(),{text:unsent,index:repeated.lastIndexOf(unsent),focused:true});
  assert.equal(await filter.inputValue(),unsent);
  assert.equal(await filter.isVisible(),true);
  await prompt.fill(unsent);
  await filter.fill("");
  console.log("Draft search reopened an existing draft and selected the second occurrence in an unsent New conversation.");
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
  for (const [dir,title,count] of [[first,"Batch observations",70],[second,"Intake",1],[root,"Maintenance record",1]]) {
    await withSession(home,dir,undefined,async(session,_root,save) => {
      session.title = title;
      session.outcome = "complete";
      session.messages = Array.from({length:count},(_,i) => ({role:"user",content:term+" "+i}));
      await save();
    });
  }
  const input = page.locator("#projectChatSearch"), scope = page.getByLabel("Search location",{exact:true});
  const hits = page.locator("#projectChats button");
  await input.fill(term);
  await page.getByText("Showing the first 60 matches. Refine your search to see others.").waitFor();
  assert.equal(await hits.count(),60);
  await input.fill("");
  await scope.selectOption({label:path.basename(second)});
  await input.fill(term);
  await page.getByText("2 matches",{exact:true}).waitFor();
  const worktreeLabel = path.basename(second) + " · " + branch;
  assert.deepEqual(new Set(await hits.locator("small").allInnerTexts()),new Set([path.basename(second),worktreeLabel]));
  await scope.selectOption({label:worktreeLabel});
  await page.getByText("1 match",{exact:true}).waitFor();
  assert.equal(await hits.locator("small").innerText(),worktreeLabel);
  await input.press("Enter");
  await page.locator("#chat article.search-hit:focus").waitFor();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("conversation-match")][0].toString()),term);
  await scope.selectOption("");
  await input.fill("");
  console.log("A folder and task worktree each exposed their own project-search results beyond the first folder's 60 matches.");
};
