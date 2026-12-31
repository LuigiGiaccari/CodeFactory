const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {partitionSearchPick}=require("../media/file-text-search.js");
const {exactPositionList,csvRecordRanges}=require("../media/quick-open.js");
const {repairDiffFilter}=require("../media/project-diffs.js");
const {adjacentDifference,fileComparisonRows}=require("../media/file-compare.js");
const {compareFiles}=require("../workspace-files.cjs");

test("visible search excerpts split one line at exact column boundaries and reject stale hits",()=>{
  const earlier={column:12,length:4},selected={column:28,length:4};
  const item={revision:"v1",hits:[earlier,selected],wholeLine:true};
  const row={match:{revision:"v1"},hits:[selected]};
  const {visible,hidden}=partitionSearchPick(item,row,true);
  assert.deepEqual(visible.only,[selected]);
  assert.deepEqual(hidden.only,[earlier]);
  assert.equal(visible.wholeLine,false);
  assert.equal(item.wholeLine,true);
  assert.equal(partitionSearchPick(item,row,false).visible,item);
  assert.deepEqual(partitionSearchPick(item,{...row,match:{revision:"v2"}},true),{hidden:item});
  assert.equal(partitionSearchPick({...item,only:[earlier]},row,true).visible,undefined);
  assert.equal(partitionSearchPick(item,{...row,hits:[{...selected,length:3}]},true).visible,undefined);
});

test("CSV range packing keeps intervening records out and never splits a multiline field",()=>{
  assert.deepEqual(csvRecordRanges([[2,2],[3,4],[5,5],[8,9],[10,10]]),[[2,5],[8,10]]);
  const selections=Array.from({length:255},(_,i)=>[i+1,i+1]);
  assert.deepEqual(csvRecordRanges([...selections,[256,257],[258,258]]),[[1,255],[256,258]]);
  assert.deepEqual(csvRecordRanges([...selections,[256,256]]),[[1,256]]);
});

test("requested positions retain first occurrence order and reject a malformed trailing endpoint",()=>{
  assert.deepEqual(exactPositionList("C:\\src\\file.js:31:5,12:7 – 13:15,31:5"),{
    path:"C:\\src\\file.js",entries:["31:5","12:7-13:15"]});
  assert.match(exactPositionList("file.js:3:8,5:0").error,/Position 2/);
  assert.match(exactPositionList("file.js:3:8,5:9-").error,/Position 2/);
  assert.equal(exactPositionList("file.js:3-8,5"),undefined);
  assert.equal(repairDiffFilter("file.js:77-27").replacement,"file.js:27-77");
  assert.equal(repairDiffFilter("file.js:27,45,77, ").replacement,"file.js:27,45,77");
  assert.equal(repairDiffFilter("file,other.js"),undefined);
});

test("change navigation starts at the active hit and never wraps silently",()=>{
  const changes=[3,52,79];
  assert.equal(adjacentDifference(changes,0,1),0);
  assert.equal(adjacentDifference(changes,52,1),2);
  assert.equal(adjacentDifference(changes,61,-1),1);
  assert.equal(adjacentDifference(changes,3,-1),-1);
  assert.equal(adjacentDifference(changes,97,1),-1);
});

test("ignoring the final newline preserves blank rows, other endings and raw search text",async t=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-final-newline-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const before={repository:"",path:"a.txt"},after={repository:"",path:"b.txt"};
  await fs.writeFile(path.join(root,before.path),"field\nname");
  const compare=async text=>{
    await fs.writeFile(path.join(root,after.path),text);
    return compareFiles({before,after,ignoreFinal:true},[{root,repository:""}],null,replacementDiff);
  };
  const equivalent=await compare("field\nname\r\n");
  assert.deepEqual(equivalent.changes,[]);
  assert.equal(equivalent.before.at(-1),"name");
  assert.equal(equivalent.after.at(-1),"name\r\n");
  assert.equal(fileComparisonRows(await compare("field\nname\n\n")).added,1);
  assert.equal(fileComparisonRows(await compare("field\r\nname\n")).added,1);
});

test("converting comments is an atomic, ordered, draft-scoped change and undo restores both images",async()=>{
  const {contextPanel}=await import("../../editor/context-panel.mjs");
  const {turnAttachments}=await import("../../../packages/engine/attachments.js");
  const draftKey="ws.test",posts=[];
  const panel=contextPanel({imageDrafts:true},async()=>({turnAttachments}),(type,data)=>posts.push({type,...data}));
  await panel.selectDraft(draftKey,undefined,false,"");
  const add=comment=>panel.addAnnotation({kind:"image",name:comment+".png",bytes:Buffer.of(1,2,3),
    caption:"Viewport 320 × 200\nRegion (10, 10)\n"+comment});
  const first=await add("East");
  await panel.add({kind:"text",name:"Notes",text:"Keep me"});
  const last=await add("West");
  const original=panel.values();
  assert.equal(posts.at(-1).items[0].annotationComment,"East");
  assert.equal(panel.references()[0].annotationComment,undefined);
  const convert={type:"keepAnnotationText",draftKey,ids:[last,first]};
  await assert.rejects(panel.handle({...convert,draftKey:"ws.other"}),/changed/);
  await assert.rejects(panel.handle({...convert,ids:[first,"expired"]}),/changed/);
  assert.deepEqual(panel.values(),original);
  await panel.handle(convert);
  assert.deepEqual(panel.values().map(item=>item.text),["East","Keep me","West"]);
  assert.equal(posts.at(-1).swaps.length,2);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id:first});
  assert.deepEqual(panel.values(),original);
  assert.equal(panel.references().at(-1).id,last);
});
