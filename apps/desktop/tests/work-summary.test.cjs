const assert = require("node:assert/strict");
const test = require("node:test");
const {jobFailureTarget} = require("../../editor/media/turn-timeline.js");
const {workFailureExcerpt,tableGroupStarts} = require("../media/transcript.js");
const {promptDifference}=require("../media/prompt-history.js");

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
