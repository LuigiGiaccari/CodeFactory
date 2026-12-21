const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFileHistory} = require("../media/file-history.js");

test("Files history separates workspaces and only restores a recorded diff to its original conversation",()=>{
  const back = {getAttribute:()=>"Back"}, forward = {getAttribute:()=>"Forward"};
  const opened = [];
  const history = createFileHistory(back,forward,entry=>opened.push(entry));
  const source = {path:"src/total.js",atLine:5,start:12,end:23};
  const recorded = {path:source.path,file:{diffs:["+new"]},session:"original",turn:2};
  history.scope("alpha","original");
  history.visit(source);
  history.visit(recorded);
  history.visit({path:"test.js"});
  history.scope("alpha","another");
  back.onclick();
  assert.equal(opened.at(-1),source);
  history.scope("alpha","original");
  forward.onclick();
  assert.equal(opened.at(-1),recorded);
  history.scope("beta","original");
  assert.ok(back.disabled && forward.disabled);
  history.visit({path:"src/beta.js"});
  history.scope("alpha","original");
  back.onclick();
  assert.equal(opened.at(-1),recorded);
  back.onclick();
  history.visit({path:"README.md"});
  assert.ok(forward.disabled);
  back.onclick();
  assert.equal(opened.at(-1),source);
  assert.ok(back.disabled);
});

test("Files history distinguishes identical paths and skips repositories outside the current chat",()=>{
  const back={getAttribute:()=>"Back"},forward={getAttribute:()=>"Forward"}, opened=[];
  const history=createFileHistory(back,forward,location=>opened.push(location));
  const local={path:"README.md"},secondary={path:"README.md",repository:"second"};
  history.scope("workspace","multi");
  history.repositories(["second"]);
  history.visit(local); history.visit(secondary); history.visit({path:"index.js"});
  history.scope("workspace","single"); history.repositories([]);
  back.onclick();
  assert.equal(opened.at(-1),local);
  history.scope("workspace","multi"); history.repositories(["second"]);
  forward.onclick();
  assert.equal(opened.at(-1),secondary);
});
