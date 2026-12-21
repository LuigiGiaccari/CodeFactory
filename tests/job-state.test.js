import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { snapshot } from "../packages/engine/job-store.js";

test("job status observes a worker's final publication during the liveness check",async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-job-state-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,"state.json"), next = path.join(dir,"next.json");
  const running = {state:"running",pid:12345,updatedAt:new Date().toISOString()};
  const cancelled = {...running,state:"cancelled",output:"Done"};
  await fs.writeFile(file,JSON.stringify(running));
  await fs.writeFile(next,JSON.stringify(cancelled));
  let published = false;
  t.mock.method(process,"kill",(pid,signal)=>{
    assert.equal(pid,running.pid);
    assert.equal(signal,0);
    if (!published) { renameSync(next,file); published = true; }
    throw Object.assign(new Error("Worker exited"),{code:"ESRCH"});
  });
  assert.deepEqual(await snapshot(dir,{}),cancelled);
  // A vanished worker that really left only its running record is interrupted.
  await fs.writeFile(file,JSON.stringify(running));
  assert.deepEqual(await snapshot(dir,{}),{...running,state:"interrupted"});
});
