const assert=require("node:assert/strict");
const test=require("node:test");
const {quickSpelling,quickRelocation,csvRecords,combineAdjacent,quickRanges,quickLocation}=require("../media/quick-open.js");
const {rangeOffset}=require("../media/file-compare.js");
const {trashChanges}=require("../media/tree-menu.js");
const {cancelledPatterns,filenamePatterns,excerptPlan}=require("../media/file-text-search.js");

test("Quick Open corrections stay in the directory and expose ambiguous source moves",()=>{
  const files=["one/source.js","two/source.js","one/other.js"].map(path=>({path}));
  assert.deepEqual(quickSpelling("one/soruce.js",files),[files[0]]);
  assert.deepEqual(quickSpelling("one/s",files),[]);
  assert.deepEqual(quickRelocation(["B","C"],["A","B","C"],140),[141]);
  assert.deepEqual(quickRelocation(["A"],["A","B","A"],21),[21,23]);
});

test("quoted paths retain locations and combining adjacent spans respects gaps and size limits",()=>{
  assert.equal(quickLocation('"east/log 03.txt":7-11'),"east/log 03.txt:7-11");
  const parts=quickRanges("readings.csv:3-5,1-2,6-7,9,10-265")[4];
  assert.deepEqual(combineAdjacent(parts),[{first:1,last:7},{first:9,last:9},{first:10,last:265}]);
  assert.equal(parts[0].last,2);
  assert.deepEqual(quickRelocation(["X"],["X","B","X","X"],1),[1,3,4]);
});

test("CSV projection retains physical row locations and treats embedded quotes and formulas as text",()=>{
  const records=csvRecords('Name,Reading\n"Five, ""west""\nstations",=A1\nSix,88\n');
  assert.deepEqual(records[1],{start:2,end:3,cells:['Five, "west"\nstations',"=A1"]});
  assert.deepEqual(records[2],{start:4,end:4,cells:["Six","88"]});
  assert.equal(csvRecords('A,B\n1,"unfinished\n'),undefined);
  assert.equal(csvRecords('A,B\n1,2,3\n'),undefined);
});

test("comparison movement requires unique anchors and a clear majority",()=>{
  const page=(firstLine,...lines)=>({firstLine,text:lines.join("\n")});
  const base=page(110,"P","Q","R","S");
  assert.equal(rangeOffset(base,page(118,"P","Q","R","S"),110,113),8);
  assert.equal(rangeOffset(base,page(118,"P","Q","X","R","S"),110,113),undefined);
  assert.equal(rangeOffset(base,page(118,"P","Q","P","Q"),110,113),undefined);
});

test("Trash rechecks surface added, removed and reclassified paths, ignoring stage order",()=>{
  const old={paths:["old","edit","both"],changes:[
    {path:"both",kind:"staged"},{path:"both",kind:"unstaged"}]};
  const now={paths:["both","new","edit"],changes:[
    ...old.changes.toReversed(),{path:"new",kind:"untracked"},{path:"edit",kind:"staged"}]};
  assert.deepEqual(trashChanges(old,now),[
    {path:"new",reason:"Added · untracked"},{path:"edit",reason:"Clean → staged"},{path:"old",reason:"Removed"}]);
});

test("conflicting expanded patterns exclude only identical inclusions",()=>{
  assert.deepEqual([...cancelledPatterns(filenamePatterns("*.{js,ts}, !*.js, !docs/index.ts").split(","))],["*.js"]);
  assert.equal(cancelledPatterns(["*.js","!index.js"]).size,0);
});

test("queued and current excerpt plans agree on line order and exclusions across padding",()=>{
  const picks=[{path:"b",line:7},{path:"a",line:1},{path:"b",line:4},{path:"b",line:5,excluded:true}];
  const result=excerptPlan(picks,2,item=>item.path);
  assert.deepEqual(result.ranges.map(r=>[r.path,r.startLine,r.endLine]),[["b",2,4],["b",6,9],["a",1,3]]);
  assert.deepEqual(result.previewRanges[0].lines,[4,5,7]);
  assert.deepEqual(result.ranges[0].excluded,[5]);
  assert.equal(picks[0].line,7);
});

test("Quick Open preserves names and does not combine through an unchecked line",()=>{
  assert.equal(quickLocation("west–pier/one.txt: 2 – 4, 5 – 6"),"west–pier/one.txt:2-4,5-6");
  const parts=quickRanges("one.txt:2-4,5-6,7,8")[4];
  assert.deepEqual(combineAdjacent(parts,new Set([2,7,8])),[{first:2,last:4},{first:5,last:6},{first:7,last:8}]);
});

test("CSV reports the physical start of incompatible records",()=>{
  const issues=[];
  csvRecords('name,number\n"west\npier",5\nmissing',(line,reason)=>issues.push([line,reason]));
  assert.deepEqual(issues,[[4,"Expected 2 columns, found 1"]]);
});

test("Changed selections retain literal, case and whole-word constraints",()=>{
  const {revisionMatches}=require("../media/file-text-search.js");
  const lines=["alert.value","ALERTxvalue","ALERT.value2","éALERT.value","ALERT.value!"];
  assert.deepEqual(revisionMatches(lines,{term:"ALERT.value",matchCase:true,wholeWord:true}),[4]);
  assert.deepEqual(revisionMatches(lines,{term:"ALERT.value",wholeWord:true}),[0,4]);
  assert.deepEqual(revisionMatches(lines,{term:"ALERT.value",matchCase:true}),[2,3,4]);
});

test("Diff coordinates target new lines on replacements and distinct edits across hunks",()=>{
  const {diffCoordinates}=require("../media/project-diffs.js");
  const hunks=[{source:["@@ -12,2 +12,2 @@"," hello","-world","+moon"]},{source:["@@ -25,1 +25,2 @@"," earth","+mars"]}];
  assert.deepEqual(diffCoordinates(hunks,{first:13,last:13}),[{index:0,number:13,position:3,text:"moon"}]);
  assert.deepEqual(diffCoordinates(hunks,{first:12,last:27}).map(x=>x.number),[13,26]);
});

test("Formatting counts follow aligned lines and compact replacements keep the edit",()=>{
  const {hiddenFormatting,compactReplacement}=require("../media/file-compare.js");
  const result=hiddenFormatting({before:["x\r\n","a \n","b\n","c \r\n"],after:["a\n","b\r\n","c\n"],
    changes:[{oldStart:0,oldEnd:1,newStart:0,newEnd:0}]});
  assert.deepEqual([result.spaces,result.endings,result.both],[1,1,1]);
  const padding="z".repeat(90);
  assert.match(compactReplacement(padding+"123"+padding,padding+"456"+padding),/^… .*123.* …$/);
  assert.equal(compactReplacement("old","new"),undefined);
});
