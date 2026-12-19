import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./package-fixture.js";

test("packaged CLI owns background jobs across processes and cancels their descendants",async t=>{
  const {workspace,home,json,fail}=await setup(t);
  const root=await workspace("build fixtures");
  const options=["--workspace",root];
  const run=args=>json([...args,...options]);
  const {sessionId}=await run(["run","--prompt","build fixture"]);
  const other=await run(["run","--prompt","another conversation"]);
  const job=(action,...args)=>run(["job",action,"--session",sessionId,...args]);
  const approve=path.join(home,"command approvals.json");
  const start=["job","start","--session",sessionId,"--command","node","--arg","build.cjs"];
  await fs.writeFile(approve,JSON.stringify([{command:"node",args:["build.cjs"]}]));
  await fs.writeFile(path.join(root,"build.cjs"),[
    "process.stdout.write('a'.repeat(70000));",
    "console.error('compiler diagnostic');",
    "process.exitCode=7;",
  ].join("\n"));
  await fail([...start,...options],/approve/);
  assert.deepEqual(await job("list"),[]);
  await run(["mode","--mode","plan","--session",sessionId]);
  await fail([...start,"--command-approvals",approve,...options],/Act mode/);
  await run(["mode","--mode","act","--session",sessionId]);
  async function observe(id,predicate) {
    for (let i=0;i<60;i++) {
      const current=await job("output","--id",id);
      if (predicate(current)) return current;
      await delay(50);
    }
    assert.fail("Job did not reach expected state");
  }
  const {id}=await run([...start,"--command-approvals",approve]);
  const failed=await observe(id,s=>s.state==="failed");
  assert.equal(failed.exitCode,7);
  assert.equal(failed.truncated,true);
  assert.ok(Buffer.byteLength(failed.output)<=32768);
  assert.match(failed.output,/compiler diagnostic/);
  assert.equal((await job("list"))[0].id,id);
  assert.equal((await job("cancel","--id",id)).state,"failed");

  const building=path.join(root,"build.cjs");
  await fs.writeFile(building,[
    "const child=require('node:child_process').spawn(process.execPath,['watch.cjs'],{stdio:'ignore'});",
    "console.log('starting background tests');",
    "setInterval(()=>{},1000);",
  ].join("\n"));
  await fs.writeFile(path.join(root,"watch.cjs"),"require('node:fs').writeFileSync('worker.pid',String(process.pid));setInterval(()=>{},1000);");
  const running=await run([...start,"--command-approvals",approve]);
  try {
    await observe(running.id,s=>s.state==="running" && s.output.includes("starting background tests"));
    let pid;
    for (let i=0;i<80 && !pid;i++) {
      pid=Number(await fs.readFile(path.join(root,"worker.pid"),"utf8").catch(()=>""));
      if (!pid) await delay(50);
    }
    assert.ok(pid>0);
    const wrong=["job","cancel","--session",other.sessionId,"--id",running.id,...options];
    await fail(wrong,/not found in this conversation/);
    assert.equal((await job("status","--id",running.id)).state,"running");
    const stopped=await job("cancel","--id",running.id);
    assert.equal(stopped.state,"cancelled");
    let dead=false;
    for (let i=0;i<40 && !dead;i++) {
      try { process.kill(pid,0); }
      catch(error) { if (error.code!=="ESRCH") throw error; dead=true; }
      if (process.platform==="linux" && !dead) dead=/\) Z /.test(await fs.readFile("/proc/"+pid+"/stat","utf8").catch(()=>""));
      if (!dead) await delay(50);
    }
    assert.equal(dead,true,"Cancelling the parent should stop the child build worker");
    assert.equal((await job("output","--id",running.id)).state,"cancelled");
  } finally { await job("cancel","--id",running.id); }
});
