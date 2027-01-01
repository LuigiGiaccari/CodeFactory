const {test}=require("node:test");
const assert=require("node:assert/strict");
const {csvRecords,csvHeadings,csvLikelyData,exactPositionList,excerptEstimateBytes,quickCharacterBounds}=require("../media/quick-open.js");
const {documentReference}=require("../media/document-preview.js");
const {partitionSearchPick}=require("../media/file-text-search.js");
const {fileComparisonRows}=require("../media/file-compare.js");

test("Excerpt estimates include escaped characters and stay independent of preceding messages",async()=>{
  const {draftTokenBreakdown,estimateTokens}=await import("../../../packages/engine/context.js");
  const {turnAttachments}=await import("../../../packages/engine/attachments.js");
  const attachments=["speed = \"10 km/h\";\r\n","海\n"].map((text,index)=>({
    kind:"selection",name:"test.js",text,startLine:index+2,endLine:index+2
  }));
  const {sections,images}=turnAttachments(attachments);
  const bytes=attachments.reduce((n,item)=>n+excerptEstimateBytes(item.name,item.startLine,item.endLine,item.text),0);
  const draft={role:"user",content:["Analyze",...sections].join("\n\n")};
  for (let i=0;i<4;i++) {
    const messages=[{role:"assistant",content:"x".repeat(i)},draft];
    const rows=draftTokenBreakdown(messages,{draft,sections,attachments,images,toolTokens:5});
    assert.equal(rows.reduce((n,row)=>n+row.tokens,0),estimateTokens(messages)+5);
    assert.equal(rows.reduce((n,row)=>n+(row.attachmentIndex===undefined?0:row.tokens),0),Math.ceil(bytes/4));
  }
});

test("Markdown links stay inside the project even after decoding",()=>{
  assert.deepEqual(documentReference("notes/day.md","../summary%20of%20day.txt"),{path:"summary of day.txt",fragment:undefined});
  assert.deepEqual(documentReference("notes/day.md","#shift-40"),{fragment:"shift-40"});
  for (const bad of ["/report","file:///tmp/x","%2fother","..%5csecret","../%2e%2e/file","%zz","//example.org/file","C:\\temp\\file"])
    assert.equal(documentReference("notes/day.md",bad),undefined,bad);
});

test("Multiple adjacent replacements require ordered unique keys and keep the raw lines",()=>{
  const compare=(before,after)=>fileComparisonRows({before,after,changes:[{oldStart:0,newStart:0,oldEnd:before.length,newEnd:after.length}]});
  const old=["A,7","B,18","C,34"],fresh=["A,8","B,19","C,35"];
  const view=compare(old,fresh);
  assert.equal(view.summary.replacements,3);
  assert.deepEqual(view.rows.map(row=>row.text),old.concat(fresh));
  assert.deepEqual(view.rows.map(row=>row.paired),[3,4,5,0,1,2]);
  assert.equal(compare(old,[fresh[1],fresh[0],fresh[2]]).summary.replacements,0);
  assert.equal(compare(["A,1","A,2"],["A,3","A,4"]).summary.replacements,0);
});

test("Quick Open distinguishes exact spans, repeated file prefixes and ordinary ranges",()=>{
  assert.deepEqual(exactPositionList("file.js:3:7-22\nfile.js:3:7-3:22\nfile.js:5:4"),{
    path:"file.js",entries:["3:7-3:22","5:4"]
  });
  assert.match(exactPositionList("file.js:3:7,else.js:5:4").error,/different file/);
  assert.equal(exactPositionList("file.js:3-5,12-14"),undefined);
  assert.deepEqual(quickCharacterBounds("a🚢b",2,2),[1,3]);
});

test("Separate search terms on the same line retain exact columns and widths",()=>{
  const previous={column:8,length:5,term:"drift"},current={column:8,length:3,term:"dri"};
  const item={revision:"abc",only:[previous,current]};
  const {visible,hidden}=partitionSearchPick(item,{match:{revision:"abc"},hits:[current]},false);
  assert.deepEqual(visible.only,[current]);
  assert.deepEqual(hidden.only,[previous]);
});

test("CSV labels, multiline source positions and uneven rows remain distinguishable",()=>{
  assert.deepEqual(csvHeadings(["Total","Total","Total (2)","","Column 4"]),
    ["Total","Total (3)","Total (2)","Column 4 (2)","Column 4"]);
  const text='Name,Notes\n"Day\n1","A,B"\nMissing\n';
  const issues=[];
  const data=csvRecords(text,(...issue)=>{issues.push(issue);},",",false,true,true);
  assert.equal(issues[0][0],4);
  const {first,last,line}=data[1].fields[1];
  assert.equal(line,3);
  assert.equal(text.slice(first,last),'"A,B"');
  assert.equal(csvRecords(text),undefined);
  assert.equal(csvLikelyData(csvRecords("East,1\nWest,2")),true);
  assert.equal(csvLikelyData(csvRecords("Region,Count\nWest,2")),false);
});
