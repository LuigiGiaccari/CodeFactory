const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {compareFiles}=require("../workspace-files.cjs");
const {fileComparisonRows}=require("../media/file-compare.js");

test("comparison links retain each side's line numbers across insertions and gaps",async()=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const original=Array.from({length:20},(_,i)=>"row "+(i+1)+"\n");
  const edit=["new\n",...original];
  edit[10]="replacement\r\n";
  edit.pop();
  const result=replacementDiff(original.join(""),edit.join(""));
  const {rows,added,removed}=fileComparisonRows(result);
  assert.equal(added,2);
  assert.equal(removed,2);
  assert.deepEqual(rows.filter(row=>row.kind==="gap").map(row=>row.text),["5 unchanged lines","5 unchanged lines"]);
  for (const row of rows) {
    if (row.before) assert.equal(original[row.before-1],row.text);
    if (row.after) assert.equal(edit[row.after-1],row.text);
  }
  assert.deepEqual(rows.filter(row=>row.kind==="remove").map(row=>row.before),[10,20]);
  assert.deepEqual(rows.filter(row=>row.kind==="add").map(row=>row.after),[1,11]);
  assert.deepEqual(fileComparisonRows(replacementDiff("","")).rows,[]);
  assert.deepEqual(fileComparisonRows(replacementDiff("","<img>")).rows,[{kind:"add",text:"<img>",after:1}]);
  assert.deepEqual(fileComparisonRows(replacementDiff("a\r\n","a\n")).rows.map(row=>row.text),["a\r\n","a\n"]);
});

test("comparison reads only permitted repository files, rejecting incomplete or binary input",async t=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-compare-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const east=path.join(root,"east"), west=path.join(root,"west");
  await fs.mkdir(east);
  await fs.mkdir(west);
  const folders=[{root:east,repository:""},{root:west,repository:west}];
  const before={repository:west,path:"config.json"}, after={repository:"",path:"config.json"};
  const checked=[];
  const compare=(source=before)=>compareFiles({before:source,after},folders,root=>checked.push(root),replacementDiff);
  await fs.writeFile(path.join(east,after.path),"after\n");
  const file=path.join(west,before.path);
  await fs.writeFile(file,"before\n");
  const result=await compare();
  assert.deepEqual(result.before,["before\n"]);
  assert.deepEqual(result.after,["after\n"]);
  assert.deepEqual(checked,[west]);
  await assert.rejects(compare({...before,repository:root}),/conversation/);
  await assert.rejects(compare({...before,path:"../east/config.json"}),/inside the current workspace/);
  await fs.writeFile(file,"x".repeat(65537));
  await assert.rejects(compare(),/64 KiB/);
  await fs.writeFile(file,"\u0000binary");
  await assert.rejects(compare(),/UTF-8/);
  await fs.unlink(file);
  await assert.rejects(compare(),/no longer exists/);
});
