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
