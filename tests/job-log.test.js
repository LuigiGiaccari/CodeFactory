import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { retainedJobLog,readJobLog } from "../packages/engine/job-log.js";

test("retained job output joins chunks, preserves both ends within its disk limit, and supports old jobs",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"cf-retained-log-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const log = retainedJobLog();
  assert.deepEqual(await readJobLog(dir,{output:"legacy",truncated:true}),{parts:["legacy"],tailOnly:true});
  const header = Buffer.from("échec α\n"), first = Buffer.alloc(512*1024-header.length,65);
  log.append(header.subarray(0,1));
  log.append(header.subarray(1));
  log.append(first);
  log.append(Buffer.from("middle"));
  await log.save(dir);
  assert.deepEqual((await readJobLog(dir,{})).parts,[header.toString()+first.toString()+"middle"]);
  const last = Buffer.alloc(512*1024,66);
  log.append(last);
  log.append(Buffer.from("END"));
  await log.save(dir);
  const saved = await readJobLog(dir,{});
  assert.equal(saved.omittedBytes,9);
  assert.deepEqual(saved.parts,[header.toString()+first.toString(),last.subarray(3).toString()+"END"]);
  assert.equal((await fs.stat(path.join(dir,"retained.log"))).size,1024*1024+8);
});
