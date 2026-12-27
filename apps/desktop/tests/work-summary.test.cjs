const assert = require("node:assert/strict");
const test = require("node:test");
const {jobFailureTarget} = require("../../editor/media/turn-timeline.js");
const {workFailureExcerpt} = require("../media/transcript.js");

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
