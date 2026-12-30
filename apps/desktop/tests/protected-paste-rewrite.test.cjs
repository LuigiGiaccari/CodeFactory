const {test}=require("node:test");
const assert=require("node:assert/strict");
const {protectedPasteRewrite}=require("../media/compact-paste.js");

test("rewrites omit folded evidence on either side and preserve separators, IDs and pasted CRLF",()=>{
  const first="left\r\n", last="\r\nright", instruction="\n  Explain the errors.  \n";
  const full=first+instruction+last;
  const plan=protectedPasteRewrite(full,[[0,first.length,7],[first.length+instruction.length,last.length,9]]);
  assert.equal(plan.draft,"Explain the errors.");
  assert.equal(plan.interleaved,false);
  const result=plan.apply("Diagnose both errors.");
  const expected=first+"\n  Diagnose both errors.  \n"+last;
  assert.equal(result.text,expected);
  assert.deepEqual(JSON.parse(result.metadata),[[0,first.length,7],[expected.length-last.length,last.length,9]]);
  assert.equal(protectedPasteRewrite(first+" ",[[0,first.length,3]]),undefined);
});

test("instruction rewrites keep a folded quote's local source and reference controls",()=>{
  const quote="> A table cell.\n", reference="Report · Row 3";
  const plan=protectedPasteRewrite("Check "+quote+" again.",[[6,quote.length,2,0,reference]]);
  assert.equal(plan.draft,"Check [[paste:2]] again.");
  assert.ok(!JSON.stringify(plan.comparisonFrame).includes(reference));
  const result=plan.apply("Please check [[paste:2]] again.");
  assert.equal(result.text,"Please check "+quote+" again.");
  assert.deepEqual(JSON.parse(result.metadata),[[13,quote.length,2,0,reference]]);
});

test("interleaved pastes cannot be dropped, duplicated or reordered by a rewrite",()=>{
  const full="A [lead] B [tail] C [[paste:1]]";
  const plan=protectedPasteRewrite(full,[[2,6,1],[11,6,3]]);
  const mark1="[[[paste:1]]", mark3="[[[paste:3]]";
  assert.equal(plan.draft,"A "+mark1+" B "+mark3+" C [[paste:1]]");
  assert.equal(plan.interleaved,true);
  assert.throws(()=>plan.apply(mark1+" gone"),/paste position/);
  assert.throws(()=>plan.apply(mark1+mark1+mark3),/paste position/);
  assert.throws(()=>plan.apply(mark3+mark1),/paste position/);
  const result=plan.apply("Revised "+mark1+" then "+mark3+" done [[paste:1]]");
  assert.equal(result.text,"Revised [lead] then [tail] done [[paste:1]]");
  assert.deepEqual(JSON.parse(result.metadata),[[8,6,1],[20,6,3]]);
});

test("rewriting an instruction keeps local table and command quote identities",()=>{
  const text="Inspect.> Dock\n> Failed\n";
  const source=[[8,7,1,13,null,"0:9:2"],[15,9,2,17,"check · stderr · line 8","1:stderr:8"]];
  const plan=protectedPasteRewrite(text,source);
  assert.equal(plan.draft,"Inspect.");
  const result=plan.apply("Inspect again.");
  assert.equal(result.text,"Inspect again.> Dock\n> Failed\n");
  assert.deepEqual(JSON.parse(result.metadata),source.map(([offset,...rest])=>[offset+6,...rest]));
});
