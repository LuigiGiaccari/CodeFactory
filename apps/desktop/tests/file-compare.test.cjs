const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {compareFiles}=require("../workspace-files.cjs");
const {fileComparisonRows,comparisonAnchor}=require("../media/file-compare.js");

test("refresh and swap retain the line of the active file or identify the nearest remaining hit",()=>{
  const saved={side:"before",line:92,matched:true};
  const view={rows:[{before:8,after:92},{before:86},{before:92,after:184}],matches:[0,1,2]};
  assert.deepEqual(comparisonAnchor(view,saved,false),{index:2,match:2,missing:false});
  assert.deepEqual(comparisonAnchor(view,saved,true),{index:0,match:0,missing:false});
  view.matches.pop();
  assert.deepEqual(comparisonAnchor(view,saved,false),{index:1,match:1,missing:true});
  assert.equal(comparisonAnchor(view,{...saved,matched:false},false).index,2);
  view.matches=[];
  assert.equal(comparisonAnchor(view,saved,false).missing,true);
});

test("line ending and trailing space options are independent and preserve source text",async t=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-compare-normalize-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const before={repository:"",path:"a.txt"}, after={repository:"",path:"b.txt"};
  await fs.writeFile(path.join(root,before.path),"ABC\r\nDEF\r\n\tGHI\r\n");
  await fs.writeFile(path.join(root,after.path),"ABC\nDEF  \nGHI\n");
  const check=async flags=>fileComparisonRows(await compareFiles({before,after,...flags},[{root,repository:""}],null,replacementDiff));
  assert.equal((await check({})).removed,3);
  assert.equal((await check({ignoreEndings:true})).removed,2);
  const review=await check({ignoreEndings:true,ignoreTrailing:true});
  assert.equal(review.removed,1);
  assert.equal(review.rows[0].text,"ABC\r\n");
  assert.equal(review.rows[2].text,"\tGHI\r\n");
  assert.equal(review.rows[review.rows[2].paired].after,3);
});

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

test("comparison search includes hidden context and follows each side's absolute line numbers",async()=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const lines=Array.from({length:500},(_,i)=>"station "+i+"\n");
  const edited=lines.slice();
  edited[0]="start\n";
  edited[499]="finish\n";
  const result={...replacementDiff(lines.join(""),edited.join("")),beforeRange:{startLine:100},afterRange:{startLine:200}};
  const compact=fileComparisonRows(result);
  assert.equal(compact.differences.length,2);
  const gap=compact.rows.find(row=>row.kind==="gap");
  const expanded=fileComparisonRows(result,new Set([gap.start]));
  assert.equal(expanded.rows.filter(row=>row.kind==="context").length,498);
  const found=fileComparisonRows(result,new Set(),"station 309");
  assert.equal(found.matches.length,1);
  const searchGap=found.rows.find(row=>row.kind==="gap");
  assert.equal(searchGap.hitCount,1);
  assert.equal(searchGap.expanded,true);
  assert.deepEqual(found.rows[found.matches[0]],{kind:"context",text:"station 309\n",before:409,after:509,match:0,gap:searchGap});
  assert.ok(found.differences[1]>found.matches[0]);
  assert.equal(found.rows[found.differences[1]].before,599);
});

test("line range comparison reads bounded whole lines on either side of the preview limit",async t=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const {readTextPage}=await import("../../../packages/engine/text-file.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-compare-ranges-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const entry={root,repository:""};
  const before={repository:"",path:"small.txt",range:{startLine:2,endLine:3}};
  const after={repository:"",path:"large.txt",range:{startLine:5001,endLine:5003}};
  const compare=(range=after.range)=>compareFiles({before,after:{...after,range}},[entry],null,replacementDiff,readTextPage);
  await fs.writeFile(path.join(root,before.path),"skip\r\nold\r\ncommon\nrest");
  await fs.writeFile(path.join(root,after.path),"large text row\n".repeat(5000)+"new\r\ncommon\n");
  const result=await compare();
  assert.deepEqual(result.before,["old\r\n","common\n"]);
  assert.deepEqual(result.after,["new\r\n","common\n"]);
  assert.deepEqual(result.afterRange,{startLine:5001,endLine:5002});
  const {rows}=fileComparisonRows(result);
  assert.equal(rows[1].after,5001);
  assert.equal(rows[2].before,3);
  await assert.rejects(compare({startLine:1,endLine:257}),/256 lines/);
  await assert.rejects(compare({startLine:0,endLine:1}),/256 lines/);
  await assert.rejects(compare({startLine:5003,endLine:5010}),/beyond/);
  await fs.writeFile(path.join(root,after.path),"line\n"+"x".repeat(512*1024));
  await assert.rejects(compare({startLine:1,endLine:2}),/512 KiB/);
});

test("identical ranges remain searchable and a finished side can only be skipped at the verified end",async t=>{
  const {replacementDiff}=await import("../../../packages/engine/review-diff.js");
  const {readTextPage}=await import("../../../packages/engine/text-file.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-compare-end-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const long={path:"long.txt",repository:""}, short={path:"short.txt",repository:""};
  await fs.writeFile(path.join(root,long.path),"one\ntwo\nthree\nfour");
  await fs.writeFile(path.join(root,short.path),"one\ntwo\n");
  const compare=(a,b)=>compareFiles({before:{...long,range:a},after:{...short,range:b}},
    [{root,repository:""}],null,replacementDiff,readTextPage);
  const first={startLine:1,endLine:2}, result=await compare(first,first);
  assert.deepEqual(result.more,[true,false]);
  const {rows,matches}=fileComparisonRows(result,new Set(),"two","all");
  assert.equal(rows[matches[0]].after,2);
  assert.equal(fileComparisonRows(result,new Set(),"two","changes").matches.length,0);
  const terminal={startLine:2,endLine:2,terminalRevision:result.revisions[1]}, later={startLine:3,endLine:4};
  const page=await compare(later,terminal);
  assert.deepEqual(page.before,["three\n","four"]);
  assert.deepEqual(page.after,[]);
  assert.equal(page.afterRange.empty,true);
  await assert.rejects(compare(later,later),/After range starts beyond the end of short.txt .*last line 2/);
  await fs.appendFile(path.join(root,short.path),"three");
  await assert.rejects(compare(later,terminal),/changed/);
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

test("comparison follows the matching content across sides and defers ambiguous choices",()=>{
  const saved={text:"Station 80",line:80,side:"before",matched:true};
  const rows=[{before:80,text:"Station 58"},{after:79,text:saved.text}],matches=[0,1];
  assert.deepEqual(comparisonAnchor({rows,matches},saved,false),{index:1,match:1,missing:false});
  assert.deepEqual(comparisonAnchor({rows,matches},saved,true),{index:1,match:1,missing:false});
  rows.push({after:84,text:saved.text});
  matches.push(2);
  assert.deepEqual(comparisonAnchor({rows,matches},saved,false),{ambiguous:[1,2]});
});

test("comparison links one-to-one moves and retains raw counts without pairing ambiguous edits",()=>{
  const before=["a","b","c","d","e"],after=["b","a","c","f","g"];
  const view=fileComparisonRows({before,after,changes:[
    {oldStart:0,oldEnd:1,newStart:0,newEnd:0},
    {oldStart:2,oldEnd:2,newStart:1,newEnd:2},
    {oldStart:3,oldEnd:5,newStart:3,newEnd:5}
  ]});
  assert.equal(view.rows[view.rows[0].partner].text,"a");
  assert.deepEqual([view.added,view.removed],[3,3]);
  assert.deepEqual(view.summary,{moves:1,replacements:0,insertions:2,deletions:2});
});
