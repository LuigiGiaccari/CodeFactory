const {test} = require("node:test");
const assert = require("node:assert/strict");
const {closeOptions,backgroundTargets} = require("../conversation-tabs.cjs");

const reviewed = {closeToken:"first",sessionId:"saved",outcome:"complete",reviewed:true};

test("background closes keep work and pending decisions in their original tabs",()=>{
  for (const [tab,state] of [
    [{},{current:true}], [{},{updating:true}], [{},{queued:true}], [{},{editing:true}],
    [{draft:true},{}], [{running:true},{}], [{status:"Approval needed"},{}], [{status:"Answer needed"},{}],
    [{closeToken:undefined},{}]
  ]) {
    const options = closeOptions({...reviewed,...tab},state);
    assert.ok(options.closeBlock);
    assert.equal(options.finishedBlock,options.closeBlock);
  }
});

test("only reviewed, read and successful results are eligible for bulk close",()=>{
  assert.equal(closeOptions(reviewed,{}).finishedBlock,undefined);
  for (const tab of [{markedUnread:true},{unreadIndex:0},{reviewed:false},{sessionId:undefined},
    {outcome:undefined},{outcome:"failed"},{outcome:"cancelled"},{outcome:"in_progress"}]) {
    const options = closeOptions({...reviewed,...tab},{});
    assert.ok(options.finishedBlock);
    assert.equal(options.closeBlock,undefined);
  }
});

test("a stale, repeated, foreign or blocked target cancels the entire confirmation",()=>{
  const contents = {isDestroyed:()=>false};
  const first = {...reviewed,contents}, second = {...reviewed,closeToken:"second",contents};
  const close = (tokens,finished=true)=>backgroundTargets([first,second],{tokens,finished},tab=>closeOptions(tab,{}));
  assert.deepEqual(close(["second","first"]),[first,second]);
  assert.deepEqual(close(["first","other-window"]),[]);
  assert.deepEqual(close(["first","first"]),[]);
  assert.deepEqual(close(["first","second"],false),[]);
  second.markedUnread = true;
  assert.deepEqual(close(["first","second"]),[]);
  assert.deepEqual(close(["second"],false),[second]);
  second.closeToken = "changed";
  assert.deepEqual(close(["second"],false),[]);
  second.contents = {isDestroyed:()=>true};
  assert.deepEqual(close(["changed"],false),[]);
});
