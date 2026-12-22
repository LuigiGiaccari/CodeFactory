const assert = require("node:assert/strict");
const test = require("node:test");
const observeWorkflowAction = require("./observe-workflow-action.cjs");

function observe(t,watchWorktree=true) {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:0});
  let receive;
  const elements={"#treeList":{value:"selected"},"#action":{click(){assert.ok(receive);}}};
  const result=observeWorkflowAction({type:"worktrees",action:"#action",watchWorktree},{
    document:{querySelector:selector=>elements[selector]},
    codefactory:{onMessage:listener=>{receive=listener;}},
  });
  const progress=(text,id="selected")=>receive({type:"worktreeProgress",id,text});
  return {result,receive,progress,advance:ms=>t.mock.timers.tick(ms)};
}

test("Apply waits past a list refresh and accepts the first terminal notice after real progress",async t=>{
  const {result,receive,progress,advance}=observe(t);
  advance(20000);
  progress("Reading changes");
  receive({type:"worktrees",items:[]});
  advance(20000);
  receive({type:"worktrees",notice:"No changes to apply."});
  const reply=await result;
  assert.equal(reply.ended,40000);
  assert.equal(reply.message.notice,"No changes to apply.");
});

test("repeated milestones and unrelated worktrees cannot extend the inactivity deadline",async t=>{
  const {result,progress,advance}=observe(t);
  advance(8000);
  progress("Staging changes");
  advance(24000);
  progress("Staging changes");
  progress("Checking the index","other");
  advance(6000);
  const reply=await result;
  assert.equal(reply.ended,38000);
  assert.match(reply.error,/Last phase: Staging changes.*No new phase/);
});

test("Apply retains its total deadline even when phases keep advancing",async t=>{
  const {result,progress,advance}=observe(t);
  for (const phase of ["Preview","Snapshot","Compare","Stage"]) {
    advance(25000);
    progress(phase);
  }
  advance(20000);
  const reply=await result;
  assert.equal(reply.ended,120000);
  assert.match(reply.error,/Last phase: Stage.*total deadline/);
});

test("other workflow actions keep their single 30 second deadline",async t=>{
  const {result,progress,advance}=observe(t,false);
  advance(20000);
  progress("Reading changes");
  advance(10000);
  const reply=await result;
  assert.equal(reply.ended,30000);
  assert.match(reply.error,/Missing worktrees/);
});
