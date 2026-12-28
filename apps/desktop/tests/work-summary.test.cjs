const assert = require("node:assert/strict");
const test = require("node:test");
const {jobFailureTarget} = require("../../editor/media/turn-timeline.js");
const {workFailureExcerpt,tableGroupStarts} = require("../media/transcript.js");
const {promptDifference,promptRuns}=require("../media/prompt-history.js");

test("prompt captions group only runs that can be reconstructed exactly",()=>{
  const texts=["18","9","007","2"].map(n=>"Please check sensor "+n+" at the western pier.");
  const group={start:0,end:4,before:"Please check sensor ",after:" at the western pier."};
  assert.deepEqual(promptRuns(texts),[group]);
  assert.deepEqual(promptRuns([...texts,null,...texts]),[group,{...group,start:5,end:9}]);
  assert.deepEqual(promptRuns([texts[0],texts[1],null,texts[3]]),[]);
  assert.deepEqual(promptRuns([texts[0],texts[1],texts[2].replace(" at","  at")]),[]);
  assert.deepEqual(promptRuns(["Update meter 1","Update meter 2","Update meter 3"]),
    [{start:0,end:3,before:"Update meter ",after:""}]);
});

test("adjacent matching prompts emphasize just the differing token",()=>{
  const first="Please check sensor 18 at the western pier.";
  const diff=promptDifference(first,first.replace("18","9"));
  assert.equal(first.slice(diff.start,diff.start+diff.length),"18");
  assert.equal(promptDifference(first,first),undefined);
  assert.equal(promptDifference(first,first.replace("sensor 18","gauge 17")),undefined);
});

test("table separators mark only adjacent groups with the same repeated qualifiers",()=>{
  assert.deepEqual(tableGroupStarts(["Id","A (old)","A (new)","B (old)","B (new)"]),[3]);
  assert.deepEqual(tableGroupStarts(["A (old)","A (new)","Notes","B (old)","B (new)"]),[]);
  assert.deepEqual(tableGroupStarts(["A (old)","A (new)","B (old)","B (price)"]),[]);
  assert.deepEqual(tableGroupStarts(["Date","Month (day)","Time (day)"]),[]);
});

test("the collapsed failure explains a missing input or a diagnostic in another stream",()=>{
  const missing=jobFailureTarget(["Build incomplete: missing tidal calibration sheet"]);
  assert.equal(workFailureExcerpt(missing,"Exit 1"),"missing tidal calibration sheet");
  const diagnostic=jobFailureTarget(["Checking input\n","Error: unknown price column\nDone"]);
  assert.equal(workFailureExcerpt(diagnostic,"Exit 1"),"Error: unknown price column");
});

test("unsafe, unclassified and absent output fall back to the recorded outcome",()=>{
  for (const text of ["","Progress 3 of 5","Error: <img src=x>","Error: \u202econtrol",
    "Error: password is example","Error: Bearer abc","Error: API key exposed",
    "Error: https://example.test/a","Error: powershell -Command "+"echo ".repeat(120)]) {
    assert.equal(workFailureExcerpt(jobFailureTarget([text]),"Exit 7"),"Exit 7");
  }
  assert.equal(workFailureExcerpt(jobFailureTarget([]),"Timed out"),"Timed out");
});
