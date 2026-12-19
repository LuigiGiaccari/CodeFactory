import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const script = await fs.readFile(new URL("../media/chat.js",import.meta.url),"utf8");

// Drive the packaged chat script through the two real message interfaces.
// Hosting only the DOM operations used here lets a test deliver replies in an
// exact order, including after a user has closed one modal and opened another.
function view(client) {
  const elements = new Map(), sent = [];
  let active, receive;
  const get = id => {
    if (!elements.has(id)) elements.set(id,{
      value:"",open:false,disabled:false,
      showModal() { this.open=true; active=id; },
      close() { this.open=false; if (active===id) active=undefined; },
      replaceChildren(...children) { this.children=children; },
      querySelector:selector=>get(id+selector),
    });
    return elements.get(id);
  };
  const transport = {postMessage:message=>sent.push(message),onMessage:fn=>{receive=fn;}};
  const window = {codefactory:transport,addEventListener:(_event,fn)=>{receive=data=>fn({data});}};
  const document = {getElementById:get,querySelector:get,createElement:()=>({})};
  class Option { constructor(text,value) { this.text=text; this.value=value; } }
  vm.runInNewContext(script,{window,document,Option,...(client==="editor" && {acquireVsCodeApi:()=>transport})});
  return {get,sent,receive,active:()=>active,click:id=>get(id).onclick()};
}

for (const client of ["editor","desktop"]) {
  test(client+" opens workflow dialogs on request and ignores responses after dismissal",()=>{
    const ui=view(client);
    ui.click("trees");
    assert.equal(ui.active(),"treesDialog");
    assert.equal(ui.sent.at(-1).type,"trees");
    assert.equal(ui.get("treeApply").disabled,true);
    ui.receive({type:"worktrees",items:[]});
    ui.get("treeTitle").value="Test change";
    ui.click("treeCreate");
    assert.equal(ui.sent.at(-1).title,"Test change");
    const tree={branch:"task-change",id:"tree-1"};
    ui.receive({type:"worktrees",items:[tree],active:tree.id});
    assert.equal(ui.get("treeList").value,tree.id);
    assert.equal(ui.get("treeApply").disabled,false);
    ui.click("treeApply");
    assert.equal(ui.sent.at(-1).id,tree.id);
    ui.click("closeTrees");

    ui.click("rules");
    assert.equal(ui.active(),"rulesDialog");
    assert.equal(ui.sent.at(-1).type,"rules");
    for (const notice of ["Worktree changes applied.","Worktree removed."])
      ui.receive({type:"worktrees",items:[],notice});
    assert.equal(ui.get("treesDialog").open,false);
    assert.equal(ui.active(),"rulesDialog");
    ui.receive({type:"ruleSources",sources:[{kind:"project",path:"AGENTS.md",scope:"."}]});
    assert.equal(ui.get("ruleSources").children[0].textContent,"AGENTS.md · Workspace root");
    ui.get("rulesPath").value="src";
    ui.click("lookupRules");
    assert.equal(ui.sent.at(-1).path,"src");
    ui.click("closeRules");
    ui.click("trees");
    ui.receive({type:"ruleSources",sources:[],truncated:false});
    assert.equal(ui.get("rulesDialog").open,false);
    assert.equal(ui.active(),"treesDialog");
    ui.click("closeTrees");
    ui.receive({type:"worktrees",items:[tree]});
    assert.equal(ui.active(),undefined);
  });
}
