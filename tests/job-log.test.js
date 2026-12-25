import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {tailBytes} from "../packages/engine/job-store.js";
import {jobFailureTarget} from "../apps/editor/media/turn-timeline.js";
import monitor from "../apps/desktop/media/job-monitor.js";
import { retainedJobLog,readJobLog } from "../packages/engine/job-log.js";

test("jump to error prefers an explicit diagnostic to progress and failure summaries across retained chunks",()=>{
  assert.deepEqual(jobFailureTarget(["5 passed, 1 failed\nCheck failed\n","FAIL partial refund\nat invoice.ts:5\n"]),
    {text:"FAIL partial refund",diagnostic:true,partIndex:1,offset:0});
  assert.equal(jobFailureTarget(["compile started\nsrc/f.ts:7: error TS2304: Unknown name\n2 errors"]).text,
    "src/f.ts:7: error TS2304: Unknown name");
  assert.deepEqual(jobFailureTarget(["Background check failed\ncleanup done\n"]),
    {text:"Background check failed",diagnostic:true,partIndex:0,offset:0});
  assert.deepEqual(jobFailureTarget(["no diagnostic\n","5 passed, 1 failed\n"]),
    {text:"5 passed, 1 failed",diagnostic:false,partIndex:1,offset:0});
  assert.deepEqual(jobFailureTarget([" \r\n"]),{text:"",diagnostic:false});
});

test("live and retained job output target the diagnostic rather than an earlier mention",()=>{
  const prefix="checking expected result\r\n🚀 step 1\r\n  ";
  const line="expected result";
  const tail=prefix+line+"  \r\n";
  assert.deepEqual(jobFailureTarget([tail]),{text:line,diagnostic:true,partIndex:0,offset:prefix.length});
  const parts=["Checking EXPECTED RESULT\n",tail];
  const target=jobFailureTarget(parts);
  const {count,selected}=monitor.jobLogMatches({parts},target.text,0,target);
  assert.equal(count,3);
  assert.deepEqual(selected,{part:tail,partIndex:1,offset:prefix.length,index:2});
});

test("the background worker keeps complete Unicode characters at the start of its output tail",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"cf-worker-tail-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(dir,"workspace"), home=path.join(dir,"home");
  await fs.mkdir(workspace);
  const marker="🚀build.ts:5:9";
  const suffix=marker+".".repeat(tailBytes-Buffer.byteLength(marker)-1);
  const contents="é"+suffix;
  await fs.writeFile(path.join(workspace,"diagnostic.txt"),contents);
  const args=["-e","process.stdout.write(require('node:fs').readFileSync('diagnostic.txt'))"];
  await fs.writeFile(path.join(dir,"request.json"),JSON.stringify({id:randomUUID(),workspace,executable:process.execPath,args}));
  const worker=fileURLToPath(new URL("../packages/engine/job-worker.js",import.meta.url));
  await promisify(execFile)(process.execPath,[worker,dir,home]);
  const state=JSON.parse(await fs.readFile(path.join(dir,"state.json"),"utf8"));
  assert.equal(state.state,"succeeded",state.error);
  assert.equal(state.truncated,true);
  assert.equal(state.output.slice(0,marker.length),marker);
  assert.equal(state.output,suffix);
  assert.deepEqual((await readJobLog(dir,state)).parts,[contents]);
});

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

test("job search keeps the same repeated occurrence across UTF-8 tail rotations",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"cf-job-search-rotate-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const log=retainedJobLog(), half=512*1024;
  const row=id=>Buffer.from("record "+id+" "+"é".repeat(70)+"hit"+"b".repeat(70)+"\n");
  const prefix=Buffer.concat([row(1),Buffer.from("🚀"),row(2),row(3)]);
  log.append(Buffer.alloc(half,65));
  log.append(prefix);
  log.append(Buffer.alloc(half-prefix.length,66));
  await log.save(dir);
  const old=monitor.jobLogMatches(await readJobLog(dir,{}),"hit",1);
  assert.equal(old.count,3);
  assert.equal(old.selected.index,1);
  const anchor=old.anchor;
  const rowBytes=row(1).length;
  log.append(Buffer.concat([row(4),Buffer.from("x")]));
  await log.save(dir);
  const rotated=await readJobLog(dir,{});
  assert.equal(rotated.byteStarts[1],half+rowBytes+1); // The tail starts inside the emoji.
  const current=monitor.jobLogMatches(rotated,"hit",1,anchor);
  assert.equal(current.count,3);
  assert.equal(current.selected.index,0);
  assert.deepEqual(current.anchor,anchor);
  assert.match(current.selected.part.slice(0,current.selected.offset),/record 2 /);
  log.append(Buffer.from("abcd"));
  await log.save(dir);
  const later=monitor.jobLogMatches(await readJobLog(dir,{}),"hit",current.selected.index,current.anchor);
  assert.deepEqual(later.anchor,anchor);
  assert.equal(later.selected.index,0);
});
