const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");

test("recorded command outcomes are distinct from literal output",async t=>{
  const {withSession,searchSessions}=await import("../../../packages/engine/sessions.js");
  const {saveTurnWork}=await import("../../../packages/engine/history.js");
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"cf-command-status-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const workspace=path.join(home,"workspace");
  await fs.mkdir(workspace);
  await withSession(home,workspace,undefined,async(session,dir,save)=>{
    session.title="Inspect";
    session.outcome="complete";
    session.messages=[{role:"user",content:"Run checks."},{role:"assistant",content:"Finished."}];
    session.restartTurns=[{start:0,endIndex:1}];
    await saveTurnWork(home,dir,session,{files:[],commands:[
      {command:"report",args:[],exitCode:0,stdout:"failed · exit 2 · Exit code 2"},
      {command:"long",args:[],exitCode:20},
      {command:"cancel",args:[],cancelled:true,exitCode:8},
      {command:"short",args:[],exitCode:2},
      {command:"timeout",args:[],timedOut:true}
    ]});
    await save();
  });
  const find=async query=>(await searchSessions(home,workspace,query,undefined,{matchIn:"work"})).groups[0].matches[0].snippet;
  for (const query of ["exit 2","Exit code 2","exit status 2"]) {
    const hit=await find(query);
    assert.equal(hit.command,"Command 4 · short · status");
    assert.equal(hit.match,"Exit 2");
    assert.equal(hit.occurrences,undefined);
  }
  assert.equal((await find("output:exit code 2")).command,"Command 1 · report · stdout · line 1");
  assert.equal((await find("failed")).command,"Command 1 · report · stdout · line 1");
  const failures=await find("status:failed");
  assert.equal(failures.occurrences,3);
  assert.deepEqual(failures.streams.map(s=>s.command),["long","short","timeout"]);
});
