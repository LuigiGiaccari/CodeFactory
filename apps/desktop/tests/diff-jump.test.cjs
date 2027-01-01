const test=require("node:test");
const assert=require("node:assert/strict");
const {changedLineLabel,hunkLabels,diffJumpPair,diffJumpLine,diffPattern,diffLineSpan,diffGap,readerChangeMarks,
  diffChipNames,changedFolders,requestedEdits,jumpLocation,jumpReference}=require("../media/project-diffs.js");

test("requested diff attachments pair consecutive replacements by their own new line",()=>{
  const hunk=["@@ -24,5 +30,5 @@"," context","-old A","-old B","-old C","+new A","+new B","+new C"," context"];
  assert.equal(requestedEdits(hunk,{first:31,last:31}),"Old 25  -old A\nNew 31  +new A");
  assert.equal(requestedEdits(hunk,{first:32,last:32}),"Old 26  -old B\nNew 32  +new B");
  assert.equal(requestedEdits(hunk,{lines:[31,33]}),"Old 25  -old A\nOld 27  -old C\nNew 31  +new A\nNew 33  +new C");
  assert.equal(requestedEdits(hunk,{first:34,last:34}),"");
});

test("requested lines omit unmatched removals and keep deletion anchors and no-newline markers straight",()=>{
  const hunk=["@@ -1,5 +1,3 @@","-first","-extra","+changed"," body","-last","-omitted","\\ No newline at end of file","+end"];
  assert.equal(requestedEdits(hunk,{lines:[1,3]}),"Old 1  -first\nNew 1  +changed\nOld 4  -last\nNew 3  +end");
  assert.equal(requestedEdits(["@@ -4,2 +4 @@","-removed"," body"],{lines:[4]}),"Old 4  -removed");
});

test("diff jumps keep sparse line lists sparse after normalizing relative paths",()=>{
  const target=jumpLocation("./lib/test.js:32,30,32");
  assert.deepEqual(target,{first:30,last:32,lines:[30,32],path:"lib/test.js",explicit:true});
  const hunk=["@@ -30,3 +30,3 @@"," context","-skip","-old","+skip","+requested"];
  assert.deepEqual(diffLineSpan(hunk,target.first,target.last,false,target.lines).map(row=>row.text),["context","requested"]);
  assert.deepEqual(diffLineSpan(hunk,target.first,target.last,true,target.lines).map(row=>row.text),["context","old"]);
});

test("changing patches preserves coordinates even when the displayed path has a different length",()=>{
  for (const reference of ["./test.js:4:8","./test.js(9,3): error","test.js#L4-L8","test.js:30,32","./test.js:1:3-2:4"]) {
    const target=jumpLocation(reference), path="lib/test.js";
    assert.deepEqual(jumpLocation(jumpReference(path,target)),{...target,path});
  }
});

test("jump headings distinguish edits from context and use the correct side for deletions",()=>{
  assert.equal(changedLineLabel(["@@ -24,4 +24,4 @@"," a"," b"," c","-old","+new"]),"Line 27");
  assert.equal(changedLineLabel(["@@ -3,0 +4,2 @@","+one","+two"]),"Lines 4–5");
  assert.equal(changedLineLabel(["@@ -12,2 +8,1 @@"," same","-gone"]),"Removed · Line 13");
  assert.equal(changedLineLabel(["Binary files differ"]),"");
});

test("diff headings separate changed lines from the range added to a draft",()=>{
  assert.deepEqual(hunkLabels({first:8,count:7,source:["@@ -8,7 +8,7 @@"," a"," b"," c","-old","+new"," d"," e"," f"]}),
    {title:"Changed L11",context:"Includes L8–14"});
  assert.deepEqual(hunkLabels({first:8,count:1,source:["@@ -12,2 +8,1 @@"," same","-gone"]}),
    {title:"Removed L13",context:"Includes L8"});
  assert.deepEqual(hunkLabels({first:1,count:2,source:["@@ -1,2 +0,0 @@","-first","-last"]}),
    {title:"Removed L1–2",context:""});
});

test("diff chips name the affected lines, preserve duplicate paths and leave raw labels untouched",()=>{
  const items=[
    "Diff · east/readme · staged · -1,2 +0,0",
    "Diff · west/readme · untracked · -0,0 +1",
    "Diff · src/code.js · unstaged · -8,7 +8,7",
    "Diff · a/README.md"
  ].map((name,id)=>({name,id,kind:"text"}));
  const names=diffChipNames(items);
  assert.equal(names.get(0).label,"east/readme · Removed lines 1–2 · Staged");
  assert.equal(names.get(1).label,"west/readme · Line 1 · Untracked");
  assert.equal(names.get(2).label,"code.js · Lines 8–14 · Unstaged");
  assert.equal(names.has(3),false);
  assert.equal(items[2].name,"Diff · src/code.js · unstaged · -8,7 +8,7");
});

test("Git folder counts use distinct status and path pairs at every depth",()=>{
  const counts=changedFolders(new Map([
    ["east/src/a.js",["staged","unstaged","staged"]],["east/b",["untracked"]],["east2/c",["unstaged"]],["root",["staged"]]
  ]));
  assert.deepEqual(counts.get("east"),{staged:1,unstaged:1,untracked:1});
  assert.deepEqual(counts.get("east/src"),{staged:1,unstaged:1,untracked:0});
  assert.deepEqual(counts.get("east2"),{staged:0,unstaged:1,untracked:0});
  assert.equal(counts.size,3);
});

test("reader marks only mapped edits on this page and anchors deletions at their boundary",()=>{
  const hunks=["@@ -1,3 +1,3 @@\n-old\n+new\n stable\n-old tail\n+updated"];
  const patch={kind:"staged",hunks,workingChanges:[{first:0,count:0,replacement:2},{first:3,count:1,replacement:1}]};
  assert.deepEqual(readerChangeMarks([patch],["new","stable","updated"],3,5),
    [{kind:"staged",line:3,end:3,hunk:hunks[0]}]);
  assert.deepEqual(readerChangeMarks([patch],["changed","stable","updated"],3,5),[]);
  assert.deepEqual(readerChangeMarks([{...patch,workingChanges:null}],["new","stable","updated"],1,3),[]);
  const edit="@@ -1,4 +1,4 @@\n-a\n b\n+c\n+d\n e\n-f";
  assert.deepEqual(readerChangeMarks([{kind:"unstaged",hunks:[edit]}],["b","c","d","e"],1,4),[
    {kind:"unstaged",hunk:edit,line:1,deletion:true},
    {kind:"unstaged",hunk:edit,line:2,end:3},
    {kind:"unstaged",hunk:edit,line:5,deletion:true}
  ]);
  const page=[{kind:"unstaged",hunks:[edit]}];
  assert.equal(readerChangeMarks(page,["b","c","d","e",""],1,4,true).at(-1).line,5);
  assert.equal(readerChangeMarks(page,["b","c","d","e"],1,4,false).length,2);
});

test("reader keeps both markers when a verified working replacement covers a staged edit",()=>{
  const staged={kind:"staged",hunks:["@@ -1 +1 @@\n-old\n+index"],workingChanges:[{first:1,count:1,replacement:1}]};
  const unstaged={kind:"unstaged",hunks:["@@ -1 +1 @@\n-index\n+working"]};
  const kinds=(text,patch=staged)=>readerChangeMarks([patch,unstaged],[text],1,1).map(mark=>mark.kind);
  assert.deepEqual(kinds("working"),["staged","unstaged"]);
  assert.deepEqual(kinds("stale"),[]);
  assert.deepEqual(kinds("working",{...staged,hunks:["@@ -1 +1 @@\n-old\n+other"]}),["unstaged"]);
  assert.deepEqual(kinds("working",{...staged,workingChanges:null}),["unstaged"]);
});

test("diff and jump searches match literal whole words on either side",()=>{
  const text=" -gauge GauGE gaugeA gauge01 αgauge gauge_01 gauge";
  assert.deepEqual(text.match(diffPattern("gauge",false,true,true)),["gauge","GauGE","gauge"]);
  assert.deepEqual(text.match(diffPattern("gauge",true,true,true)),["gauge","gauge"]);
  assert.deepEqual("1.2 1x2 11.2".match(diffPattern("1.2",false,true,true)),["1.2"]);
  const hunk=["@@ -24,2 +30,2 @@","-gaugeOld","-GAUGE","+GAUGE","+gauge"];
  assert.equal(diffJumpPair(hunk,"gauge",diffPattern("gauge",true,true))[1].number,31);
  assert.equal(diffJumpPair(hunk,"GAUGE",diffPattern("GAUGE",true,true))[1].number,30);
});

test("jump results preserve old and new numbers and pair matching replacements",()=>{
  const hunk=["@@ -24,5 +30,6 @@"," before","-first","-x = 1.26","+replaced","+x = 3.14","+extra"," after"];
  const expected=[{side:"-",number:26,text:"x = 1.26"},{side:"+",number:32,text:"x = 3.14"}];
  assert.deepEqual(diffJumpPair(hunk,"1.26"),expected);
  assert.deepEqual(diffJumpPair(hunk,"3.14"),expected);
  assert.deepEqual(diffJumpPair(hunk,"extra"),[{side:"+",number:33,text:"extra"}]);
  assert.deepEqual(diffJumpPair(hunk,"after"),[{side:" ",number:34,text:"after"}]);
});

test("jump to an exact line distinguishes both sides, context and numeric source text",()=>{
  const hunk=["@@ -24,3 +30,4 @@"," before 31","-old 24","+new 25","+insert"," after"];
  assert.deepEqual(diffJumpLine(hunk,31,false),{side:"+",number:31,text:"new 25"});
  assert.deepEqual(diffJumpLine(hunk,25,true),{side:"-",number:25,text:"old 24"});
  assert.deepEqual(diffJumpLine(hunk,26,true),{side:" ",number:26,text:"after"});
  assert.deepEqual(diffJumpLine(hunk,33,false),{side:" ",number:33,text:"after"});
  assert.equal(diffJumpLine(hunk,30,true),undefined);
  assert.equal(diffJumpPair(hunk,"31")[0].text,"before 31");
});

test("jump results never invent a replacement from a separate block",()=>{
  const hunk=["@@ -1,2 +1,2 @@","-first"," same","+last"];
  assert.deepEqual(diffJumpPair(hunk,"first"),[{side:"-",number:1,text:"first"}]);
  assert.deepEqual(diffJumpPair(hunk,"last"),[{side:"+",number:2,text:"last"}]);
});

test("Jump keeps the chosen side and locates inclusive spans and gaps",()=>{
  const source=["@@ -24,4 +24,5 @@"," before","-old","-gauge","+gauge","+new","+extra"," after"];
  assert.equal(diffJumpPair(source,"gauge",diffPattern("gauge"),"removed")[0].number,26);
  assert.equal(diffJumpPair(source,"gauge",diffPattern("gauge"),"added")[1].number,25);
  assert.deepEqual(diffLineSpan(source,25,27,false).map(row=>row.text),["gauge","new","extra"]);
  assert.deepEqual(diffLineSpan(source,25,27,true).map(row=>row.text),["old","gauge","after"]);
  assert.deepEqual(diffLineSpan(source,27,25,true),[]);
  const hunks=[{source},{source:["@@ -55,1 +56,1 @@","-a","+b"]}];
  assert.deepEqual(diffGap(hunks,42,true,[]),{previous:0,next:1,working:43});
  assert.equal(diffGap(hunks,42,false,[{first:40,count:3,replacement:0}]).working,undefined);
  assert.equal(diffGap(hunks,26,true,[]),undefined);
});
