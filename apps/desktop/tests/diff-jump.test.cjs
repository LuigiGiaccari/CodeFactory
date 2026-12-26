const test=require("node:test");
const assert=require("node:assert/strict");
const {diffJumpPair,diffPattern}=require("../media/project-diffs.js");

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

test("jump results never invent a replacement from a separate block",()=>{
  const hunk=["@@ -1,2 +1,2 @@","-first"," same","+last"];
  assert.deepEqual(diffJumpPair(hunk,"first"),[{side:"-",number:1,text:"first"}]);
  assert.deepEqual(diffJumpPair(hunk,"last"),[{side:"+",number:2,text:"last"}]);
});
