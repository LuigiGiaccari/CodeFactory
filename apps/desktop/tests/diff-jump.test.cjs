const test=require("node:test");
const assert=require("node:assert/strict");
const {diffJumpPair}=require("../media/project-diffs.js");

test("jump results preserve old and new numbers and pair matching replacements",()=>{
  const hunk=["@@ -24,5 +30,6 @@"," before","-first","-x = 1.26","+replaced","+x = 3.14","+extra"," after"];
  const expected=[{side:"-",number:26,text:"x = 1.26"},{side:"+",number:32,text:"x = 3.14"}];
  assert.deepEqual(diffJumpPair(hunk,"1.26"),expected);
  assert.deepEqual(diffJumpPair(hunk,"3.14"),expected);
  assert.deepEqual(diffJumpPair(hunk,"extra"),[{side:"+",number:33,text:"extra"}]);
  assert.deepEqual(diffJumpPair(hunk,"after"),[{side:" ",number:34,text:"after"}]);
});

test("jump results never invent a replacement from a separate block",()=>{
  const hunk=["@@ -1,2 +1,2 @@","-first"," same","+last"];
  assert.deepEqual(diffJumpPair(hunk,"first"),[{side:"-",number:1,text:"first"}]);
  assert.deepEqual(diffJumpPair(hunk,"last"),[{side:"+",number:2,text:"last"}]);
});
