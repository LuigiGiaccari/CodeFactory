const assert = require("node:assert/strict");
const test = require("node:test");
const {reviewHunk,hunkFeedback} = require("../media/review-anchors.js");

test("review anchors use changed lines from both sides of each whole-file block", async () => {
  const {replacementDiff} = await import("../../../packages/engine/review-diff.js");
  const comparison = replacementDiff("header\nold\nspacer\nlast\n","header\ninsert\nmore\nspacer\n");
  assert.deepEqual(reviewHunk({comparison},0),{oldLines:"2",newLines:"2–3",excerpt:"- old\n+ insert"});
  assert.deepEqual(reviewHunk({comparison},1),{oldLines:"4",newLines:"none (at 5)",excerpt:"- last"});
  assert.equal(reviewHunk({comparison},2),undefined);
  assert.equal(reviewHunk({comparison:{notice:"Comparison unavailable"}},0),undefined);
  const added = replacementDiff("tail\n","first\ntail\n");
  assert.deepEqual(reviewHunk({comparison:added},0),{oldLines:"none (at 1)",newLines:"1",excerpt:"+ first"});
});

test("targeted review anchors exclude surrounding context and retain full counts for a truncated block", async () => {
  const {prepareReplacement} = await import("../../../packages/engine/replacement.js");
  const body = Array.from({length:48},(_,i) => "old " + i).join("\r\n");
  const change = prepareReplacement("top\r\n"+body+"\r\nend",{oldText:body,newText:"replacement"});
  assert.match(change.diff,/lines omitted/);
  assert.deepEqual(reviewHunk(change,0),{oldLines:"2–49",newLines:"2",excerpt:"- old 0\n+ replacement"});
  assert.equal(reviewHunk(change,1),undefined);
});

test("feedback validates selected blocks and bounds excerpts, individual comments and their count", () => {
  const proposal = {exists:false,content:"a".repeat(8000)+"\nend\n"};
  const item = {index:0,text:" Please split this. "};
  const notes = hunkFeedback(proposal,[item]);
  assert.match(notes,/Old lines none \(at 1\) · New lines 1–2/);
  assert.match(notes,/…\nComment: Please split this\.$/);
  assert.ok(notes.length < 200);
  assert.equal(hunkFeedback(proposal,[]),"");
  for (const comments of [[null],[{...item,index:-1}],[{...item,index:1}],[{...item,text:" "}],
    [{...item,text:"a".repeat(401)}],Array(9).fill(item)])
    assert.equal(hunkFeedback(proposal,comments),undefined);
});
