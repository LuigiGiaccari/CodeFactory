import assert from "node:assert/strict";
import test from "node:test";
import { replacementDiff, promptDiff } from "./review-diff.js";

test("prompt comparisons preserve spacing and separate disjoint word edits",()=>{
  const original="Use old labels.\r\nCheck\tUSD costs.\n";
  const revised="Use new labels.\r\nCheck\tEUR costs.\n";
  const parts=promptDiff(original,revised);
  assert.deepEqual(parts.filter(p=>p.kind==="added").map(p=>p.text),["new","EUR"]);
  assert.equal(parts.filter(p=>p.kind!=="added").map(p=>p.text).join(""),original);
  assert.equal(parts.filter(p=>p.kind!=="removed").map(p=>p.text).join(""),revised);
});

test("instruction-only comparisons keep leading, interleaved and trailing paste labels",() => {
  const marker="[[[paste:5]]", frame={prefix:"[1]\n",suffix:"\n[8]",markers:[[marker,"[5]"]]};
  const parts=promptDiff("Compare "+marker+" to last month","Compare "+marker+" to December",frame);
  assert.equal(parts.filter(p=>p.kind!=="added").map(p=>p.text).join(""),"[1]\nCompare [5] to last month\n[8]");
  assert.equal(parts.filter(p=>p.kind!=="removed").map(p=>p.text).join(""),"[1]\nCompare [5] to December\n[8]");
});

test("full replacement comparisons retain line endings, insertions, deletions and separate changes",() => {
  const {before,after,changes} = replacementDiff("a\r\nb\r\nc\nd\n","a\r\nc\nD\nx");
  assert.deepEqual(before,["a\r\n","b\r\n","c\n","d\n"]);
  assert.deepEqual(after,["a\r\n","c\n","D\n","x"]);
  assert.deepEqual(changes,[
    {oldStart:1,oldEnd:2,newStart:1,newEnd:1},
    {oldStart:3,oldEnd:4,newStart:2,newEnd:4}
  ]);
  assert.deepEqual(replacementDiff("a\n","a").changes,[{oldStart:0,oldEnd:1,newStart:0,newEnd:1}]);
  assert.deepEqual(replacementDiff("a\r\n","a\n").changes,[{oldStart:0,oldEnd:1,newStart:0,newEnd:1}]);
  assert.deepEqual(replacementDiff("","a\n").changes,[{oldStart:0,oldEnd:0,newStart:0,newEnd:1}]);
  assert.deepEqual(replacementDiff("a\n","").changes,[{oldStart:0,oldEnd:1,newStart:0,newEnd:0}]);
  assert.deepEqual(replacementDiff("a\n","a\n").changes,[]);
});

test("large replacements group complex changes and bound line counts",() => {
  const first = "a\n".repeat(900), second = "b\n".repeat(900);
  const result = replacementDiff(first,second);
  assert.equal(result.grouped,true);
  assert.deepEqual(result.changes,[{oldStart:0,oldEnd:900,newStart:0,newEnd:900}]);
  assert.match(replacementDiff("x\n".repeat(41000),"new").notice,/40,000/);
});
