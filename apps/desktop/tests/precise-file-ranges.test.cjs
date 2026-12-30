const test=require("node:test");
const assert=require("node:assert/strict");
const {csvRecords,csvLikelyData,csvHeadings,quickCharacterBounds,quickLocation,quickColumns}=require("../media/quick-open.js");
const {excerptPlan}=require("../media/file-text-search.js");
const {hiddenFormatting,whitespaceDescription}=require("../media/file-compare.js");
const {jumpLocation,requestedEdits}=require("../media/project-diffs.js");

test("Column requests preserve spaced paths, quoted diagnostics and complete Unicode characters",()=>{
  const text="pier records.js:27:3 - 31:8";
  const request="pier records.js:27:3-31:8";
  assert.deepEqual(quickColumns(quickLocation(text)),quickColumns(request));
  assert.equal(quickLocation('"'+text+'"'),request);
  assert.deepEqual(jumpLocation(text),jumpLocation(request));
  assert.deepEqual(quickCharacterBounds("🌊 wave",0,1),[0,2]);
  assert.deepEqual(quickCharacterBounds("🌊 wave",1,3),[0,3]);
  assert.deepEqual(quickCharacterBounds("a🌊🌊b",1,5),[1,5]);
});

test("Individually selected matches stay separate from nearby complete lines in both preview and outgoing batch",()=>{
  const source={path:"a.js",revision:"r",line:4};
  const only=[{column:1,length:3},{column:10,length:4}];
  const picks=new Map([[4,{...source,only}],[5,{...source,line:5}]]);
  const {ranges,previewRanges}=excerptPlan(picks,0,item=>item.path);
  assert.deepEqual(previewRanges,ranges);
  assert.deepEqual(ranges.map(({startLine,column,endColumn})=>[startLine,column,endColumn]),
    [[4,1,3],[4,10,13],[5,undefined,undefined]]);
  picks.get(4).wholeLine=true;
  const full=excerptPlan(picks,0,item=>item.path).ranges;
  assert.equal(full.length,1);
  assert.deepEqual(full[0].lines,[4,5]);
});

test("CSV labels reserve all literal headings while field ranges preserve quoted text",()=>{
  const input='Station,Reading,Reading,Reading (2),,Column 5\nEast,4,8,2,"A, ""B""\nC",OK';
  const rows=csvRecords(input,undefined,",",false,true);
  const names=csvHeadings(rows[0].cells);
  assert.equal(new Set(names).size,6);
  assert.equal(names[3],"Reading (2)");
  assert.equal(names[5],"Column 5");
  const {first,last,line}=rows[1].fields[4];
  assert.equal(input.slice(first,last),'"A, ""B""\nC"');
  assert.equal(line,2);
  assert.equal(rows[1].fields[5].line,3);
  assert.equal(csvLikelyData(rows),false);
  assert.equal(csvLikelyData(csvRecords("West,88,PSI\nEast,78,PSI\nNorth,99,PSI")),true);
});

test("Requested edit attachments omit context and unrelated changes",()=>{
  const source=["@@ -26,3 +26,3 @@"," context","-gaugeOld","+gaugeNew","-unrelated","+extra"];
  assert.equal(requestedEdits(source,{lines:[27,55,77]}),"Old 27  -gaugeOld\nNew 27  +gaugeNew");
  assert.equal(requestedEdits(source,{first:26,last:26}),"");
});

test("All hidden formatting changes retain their original file coordinates",()=>{
  const before=Array(4).fill("a\n"),after=Array(4).fill("a\t  \n");
  const {samples}=hiddenFormatting({before,after,changes:[],beforeRange:{startLine:100},afterRange:{startLine:139}});
  assert.equal(samples.length,4);
  assert.equal(samples[3].old,103);
  assert.equal(samples[3].next,142);
  assert.match(samples[3].after,/1 tab and 2 spaces/);
  assert.equal(whitespaceDescription(" "),"1 space");
});
