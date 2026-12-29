const assert=require("node:assert/strict");
const test=require("node:test");
const {fileComparisonRows,comparisonStep,comparisonProblem}=require("../media/file-compare.js");
const {uncoveredLines,quickLocation,quickRanges,quickVariantStart}=require("../media/quick-open.js");
const {filenamePatterns,shiftedBlock,excerptLineRanges}=require("../media/file-text-search.js");
const {jumpLocation,diffLineSpan,diffGap,jumpPaths}=require("../media/project-diffs.js");

test("Quick Open distinguishes neighboring filenames without splitting shared digits or Unicode characters",()=>{
  assert.equal(quickVariantStart("gauge-01.txt",{path:"east/gauge-02.txt"}),6);
  assert.equal(quickVariantStart("gauge-01.txt",{path:"west/gauge-01.txt"}),0);
  assert.equal(quickVariantStart("gauge-01.txt",{path:"gauge-02.js"}),0);
  assert.equal(quickVariantStart("sensor-🔵.js",{path:"sensor-🔴.js"}),7);
});

test("disjoint selections merge overlapping spans and preserve skipped lines",()=>{
  assert.deepEqual(quickRanges("inspect.js:90-100,10-45, 28-50,60")[4],
    [{first:10,last:50},{first:60,last:60},{first:90,last:100}]);
  for (const bad of ["file:10-5,20","file:1,0","file:1-30","file:1,2000000000000000000"])
    assert.equal(quickRanges(bad),undefined);
  assert.equal(excerptLineRanges([7,3,2,4,4,5,8,11,15],3),"2–5, 7–8, 11 +1 more");
});

test("path filters resolve compiler warnings and visit only requested lines in a patch",()=>{
  const {diffCoordinates}=require("../media/project-diffs.js");
  assert.deepEqual(jumpLocation("east/test.js:27:8: warning: missing gauge"),jumpLocation("east/test.js:27:8"));
  const request=jumpLocation("east/test.js:28,26,28");
  assert.deepEqual(request.lines,[26,28]);
  const hunks=[{source:["@@ -26,3 +26,3 @@","+first","+middle","+last"]}];
  assert.deepEqual(diffCoordinates(hunks,request).map(point=>point.text),["first","last"]);
});

test("jump references accept compiler locations, respect literal paths first and retain ambiguous matches",()=>{
  assert.deepEqual(jumpLocation("east/test.js(27,8): error"),{path:"east/test.js",first:27,last:27,column:"8",explicit:true});
  assert.deepEqual(jumpLocation("27:8-27:14"),{first:27,last:27,column:"8",endColumn:"14",explicit:true});
  const paths=["abc.js","a/abc.js","b/abc.js","east/log","west/log"];
  assert.deepEqual(jumpPaths(paths,"a/abc.js",true),["a/abc.js"]);
  assert.deepEqual(jumpPaths(["abc.js"],"a/abc.js",true),["abc.js"]);
  assert.deepEqual(jumpPaths(paths,"ABC.JS",false),[]);
  assert.deepEqual(jumpPaths(paths,"ABC.JS",true),["abc.js"]);
  assert.deepEqual(jumpPaths(paths,"log",true),["east/log","west/log"]);
});

test("Quick Open distinguishes real path text from copied locations and counts only uncovered lines",()=>{
  assert.equal(quickLocation("at alarm (west/inspection.js:34:5)"),"west/inspection.js:34:5");
  assert.equal(quickLocation('"west/inspection.js:34:5"'),"west/inspection.js:34:5");
  assert.equal(quickLocation("file with spaces.js(34,5): error"),"file with spaces.js:34:5");
  assert.equal(quickLocation("folder (copy)/ok.js"),"folder (copy)/ok.js");
  const covered=new Set([1,2,3,7,9,10,11]);
  assert.deepEqual(uncoveredLines({first:1,last:10},covered),[{first:4,last:6},{first:8,last:8}]);
  assert.deepEqual(uncoveredLines({first:2,last:3},covered),[]);
});

test("comparison search omits unchanged matches and respects the chosen side",()=>{
  const before=Array(40).fill("alarm");
  const result={before,after:before,changes:[{oldStart:1,oldEnd:2,newStart:1,newEnd:2}]};
  const scan=scope=>fileComparisonRows(result,new Set(),"alarm",scope);
  assert.equal(scan("all").matches.length,41);
  assert.equal(scan("changes").matches.length,2);
  for (const scope of ["add","remove"]) {
    const {rows,matches}=scan(scope);
    assert.deepEqual(matches.map(i=>rows[i].kind),[scope]);
    assert.ok(rows.some(row=>row.kind==="gap" && !row.expanded));
  }
  assert.deepEqual(comparisonStep([{startLine:2,endLine:31},{startLine:62,endLine:91}],-1),
    [{startLine:1,endLine:30},{startLine:32,endLine:61}]);
  assert.deepEqual(comparisonProblem(50,45).values,[45,50]);
  assert.deepEqual(comparisonProblem(50,310).values,[50,305]);
  assert.equal(comparisonProblem(50,305),undefined);
});

test("diff location parsing recognizes anchors and includes every matching hunk",()=>{
  for (const term of ["27-55","27–55","#L27-L55"]) {
    const {first,last,explicit}=jumpLocation(term);
    assert.ok(explicit);
    const hunks=[["@@ -27 +27 @@","-a","+A"],["@@ -55 +55 @@","-b","+B"]];
    assert.deepEqual(hunks.flatMap(h=>diffLineSpan(h,first,last,false)).map(row=>row.number),[27,55]);
  }
  assert.equal(jumpLocation("27:8").column,"8");
  assert.equal(jumpLocation("27").explicit,false);
  assert.equal(jumpLocation("27.8"),undefined);
});

test("pasted diff paths identify the file before interpreting the location or a gap",()=>{
  assert.deepEqual(jumpLocation("./lib/forecast.js:27:8"),
    {path:"lib/forecast.js",first:27,last:27,column:"8",explicit:true});
  assert.deepEqual(jumpLocation("lib\\forecast.js#L27-L55"),
    {path:"lib/forecast.js",first:27,last:55,column:undefined,explicit:true});
  const hunks=[{source:["@@ -27 +27,2 @@"]},{source:["@@ -55 +56 @@"]}];
  const target=jumpLocation("39");
  assert.deepEqual(diffGap(hunks,target.first,true,[]),{previous:0,next:1,working:40});
  assert.equal(diffGap(hunks,27,false,[]),undefined);
});

test("filename brace lists retain their prefixes and reject unsupported patterns",()=>{
  assert.equal(filenamePatterns("*.{js,json}"),"*.js, *.json");
  assert.equal(filenamePatterns("*.txt, test.{js,ts}"),"*.txt, test.js, test.ts");
  assert.throws(()=>filenamePatterns("*.{js,,ts}"),/extensions/);
});

test("a whole moved block needs a single verified destination and retains exclusion boundaries",()=>{
  const items=[
    {line:1,anchor:{before:"",text:"A",after:"B"}},
    {line:2,excluded:true,anchor:{before:"A",text:"B",after:"C"}},
    {line:3,anchor:{before:"B",text:"C",after:""}}
  ];
  assert.equal(shiftedBlock(items,{text:"heading\nA\nB\nC"}),1);
  assert.equal(shiftedBlock(items,{text:"heading\nA\nB\nC\nA\nB\nC"}),undefined);
  assert.equal(shiftedBlock(items,{text:"heading\nA\nchanged\nC"}),undefined);
  assert.equal(shiftedBlock(items,{text:"A\nB\nC"}),0);
});
