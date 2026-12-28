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

test("CSV table pages keep quoted records intact across the former 2,000 row cutoff",()=>{
  const text=Array.from({length:2300},(_,i)=>i===1999?'1999,"east\nwest"':i+",ok").join("\n");
  const rows=csvRecords(text);
  assert.equal(rows.length,2300);
  assert.deepEqual(rows[1999],{start:2000,end:2001,cells:["1999","east\nwest"]});
  assert.equal(rows[2000].start,2002);
  assert.equal(rows.at(-1).end,2301);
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

test("CSV reports every inconsistent record but retains source rows after blank separators",()=>{
  const issues=[];
  csvRecords("name,number\n\nwest\n\neast,7,8",(_n,_reason,rows)=>issues.push(...rows.map(row=>row.start)),",",true);
  assert.deepEqual(issues,[3,5]);
  assert.deepEqual(csvRecords("name,number\n\neast,8",undefined,",",true)[1],{start:3,end:3,cells:["east","8"]});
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

test("Quick Open checks both columns before previewing a bounded selection",()=>{
  const {quickColumns}=require("../media/quick-open.js");
  assert.equal(quickLocation('"east/report log.js":27:3–31:8'),"east/report log.js:27:3-31:8");
  assert.equal(quickColumns("east/log.js:31:8-27:3").swap,"east/log.js:27:3-31:8");
  assert.deepEqual(quickColumns("src/info.js:27:3-31:8"),
    {path:"src/info.js",line:27,column:3,endLine:31,endColumn:8});
  for (const suffix of ["1:0-2:1","1:3-1:2","3:1-1:2","1:1-257:1"])
    assert.ok(quickColumns("src/info.js:"+suffix).error);
  assert.equal(quickColumns("src/info.js:12-16"),undefined);
});

test("CSV delimiter detection respects quoted and multiline records in exports",()=>{
  const {csvDelimiter}=require("../media/quick-open.js");
  for (const separator of [";","\t"]) {
    const source='Name'+separator+'Note\n18'+separator+'"North, west\nsouth"\n';
    assert.equal(csvDelimiter(source),separator);
    const rows=csvRecords(source,()=>{},separator);
    assert.deepEqual(rows[1],{start:2,end:3,cells:["18","North, west\nsouth"]});
  }
});

test("comparison Find searches raw formatting on both sides and applies word and case filters",()=>{
  const {comparisonHits,fileComparisonRows,compactReplacement}=require("../media/file-compare.js");
  const before=Array(8).fill("a.b\n"), after=before.with(4,"a.b   \n");
  for (const [left,right,source] of [[before,after,"After"],[after,before,"Before"]]) {
    const view=fileComparisonRows({before:left,after:right,changes:[]},new Set(),"   ");
    assert.equal(view.matches.length,1);
    assert.equal(view.rows[view.matches[0]].source,source);
    assert.equal(view.rows[view.matches[0]].text,"a.b   \n");
  }
  assert.deepEqual(comparisonHits("A.b a.b axb a.bc","a.b",{word:true,sensitive:true}),[4]);
  assert.deepEqual(comparisonHits("A.b a.b axb a.bc","a.b",{word:true}),[0,4]);
  const text="X".repeat(220)+"gauge"+"X".repeat(200)+"123";
  assert.ok(compactReplacement(text,text.replace("123","456"),220,5).includes("gauge"));
});

test("manual queue repairs keep the original position and leave the prior map unchanged",()=>{
  const {repairedPicks}=require("../media/file-text-search.js");
  const source=new Map([["a",1],["b",2],["c",3]]);
  assert.deepEqual([...repairedPicks(source,"b",4,n=>"d"+n)],[["a",1],["d4",4],["c",3]]);
  assert.deepEqual([...repairedPicks(source,"b").keys()],["a","c"]);
  assert.deepEqual([...source.keys()],["a","b","c"]);
});
