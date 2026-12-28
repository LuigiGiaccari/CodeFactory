const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");

test("Drafts reads filenames and saved first messages without exposing primary snapshots to another tab",async t=>{
  const {draftAttachmentStore}=await import("../../../packages/engine/draft-attachments.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-index-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(root,"workspace");
  await fs.mkdir(workspace);
  const store=draftAttachmentStore(path.join(root,"settings"));
  const files=new Map([[randomUUID(),{name:"notes.md",kind:"text",text:"private body"}]]);
  await store.save("project.new",workspace,files,new Map());
  const composer={id:randomUUID(),text:"Publish the release notes"};
  await store.updateTab("other.first",workspace,undefined,new Map(),composer);
  const known=new Map([["project.new",{workspace}],["other.first",{workspace}],["empty",{workspace}]]);
  const main=await store.summaries(known,false);
  assert.equal(main.size,2);
  assert.deepEqual(main.get("project.new").files,[{id:files.keys().next().value,name:"notes.md",sourcePath:undefined}]);
  assert.ok(main.get("project.new").edited>0);
  assert.ok(!JSON.stringify([...main]).includes("private body"));
  const secondary=await store.summaries(known,true);
  assert.deepEqual([...secondary.keys()],["other.first"]);
  assert.equal(secondary.get("other.first").text,composer.text);
  assert.equal(secondary.get("other.first").revision,composer.id);
  assert.equal((await store.summaries(new Map(),false)).size,0);
  const {attachmentNames}=await import("../../editor/context-panel.mjs");
  const duplicates=new Map(["harbor/west/notes.md","harbor/east/notes.md","../outside/notes.md"].map(
    sourcePath=>[randomUUID(),{name:"notes.md",sourcePath,kind:"text",text:"private body"}]));
  await store.save("empty",workspace,duplicates,new Map());
  const summary=(await store.summaries(known,false)).get("empty");
  assert.deepEqual(attachmentNames(summary.files),["west/notes.md","east/notes.md","notes.md (attachment 3)"]);
  assert.equal(summary.files[0].sourcePath,"harbor/west/notes.md");
  assert.doesNotMatch(JSON.stringify(summary),/outside|private body/);
  let restored;
  await store.load("other.first",workspace,value=>{restored=value;});
  assert.deepEqual(restored,composer);
  await store.save("project.new",workspace,new Map(),files);
  assert.ok(!(await store.summaries(known,false)).has("project.new"));
});

test("draft summaries distinguish saved excerpts from whole files without sharing the contents",async t=>{
  const {draftAttachmentStore}=await import("../../../packages/engine/draft-attachments.js");
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-ranges-")), workspace=path.join(tmp,"workspace");
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  await fs.mkdir(workspace);
  const store=draftAttachmentStore(path.join(tmp,"settings"));
  const items=new Map([[randomUUID(),{kind:"text",name:"entire.txt",text:"entire file"}],
    [randomUUID(),{kind:"selection",name:"forecast.js",startLine:4,endLine:6,text:"four\nfive\nsix"}]]);
  await store.save("ws.test",workspace,items,new Map());
  const rows=await store.summaries(new Map([["ws.test",{workspace}]]),false);
  const {files}=rows.get("ws.test");
  assert.deepEqual(files.map(item=>item.range),[undefined,"lines 4–6"]);
  assert.doesNotMatch(JSON.stringify(files),/entire file|four/);
});

test("combining draft changes keeps empty lines and excludes only gaps",()=>{
  const {alignDraftLines,mixDraftLines}=require("../media/drafts.js");
  const a="Keep\n\nSHIP\nnotes\n", b="Keep\nextra\n\nHOLD\nnotes\nend";
  const aligned=alignDraftLines(a,b);
  assert.equal(mixDraftLines(aligned,new Map()),a);
  assert.equal(mixDraftLines(aligned,new Map(aligned.map((_,i)=>[i,1]))),b);
  assert.equal(mixDraftLines(aligned,new Map([[aligned.findIndex(([left])=>left==="SHIP"),1]])),"Keep\n\nHOLD\nnotes\n");
});
