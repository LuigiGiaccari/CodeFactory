import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {applySemanticRename} from "../packages/engine/semantic-rename.js";
import {captureEdits} from "../packages/engine/restart.js";

async function setup(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-rename-"));
  t.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const root=path.join(temp,"project"),home=path.join(temp,"private");
  await fs.mkdir(root);await fs.mkdir(home);
  const names=["source.ts","usage.ts"];
  const originals=["let old=1;\r\n","old++;\n"];
  for (const [i,name] of names.entries()) await fs.writeFile(path.join(root,name),(i===0?"\uFEFF":"")+originals[i]);
  const files=names.map((name,i)=>{
    const start=originals[i].indexOf("old");
    return {path:name,original:originals[i],spans:[{start,end:start+3,line:1,column:start+1,newText:"renamed"}]};
  });
  const session={}, previews=[], declarations=[];
  const opts={root,plan:{newName:"renamed",files,verifyEditor(){}},
    verifyRules:async paths=>assert.deepEqual(paths,names),
    approve:async change=>{previews.push(change);return true;},
    checkpoint:files=>captureEdits({root,home,session,start:2,recordChange:(...args)=>declarations.push(args),save:async()=>{}},files)};
  return {root,session,previews,opts,declarations,read:name=>fs.readFile(path.join(root,name),"utf8")};
}

test("semantic rename previews every occurrence once and checkpoints both originals for the same turn",async t=>{
  const {opts,session,previews,declarations,read}=await setup(t);
  assert.match(await applySemanticRename(opts),/2 file/);
  assert.deepEqual(previews[0].paths,["source.ts","usage.ts"]);
  assert.match(previews[0].content,/source.ts[^]*1:5[^]*usage.ts[^]*1:1/);
  assert.equal(previews.length,1);
  assert.deepEqual(session.checkpointEdits.map(e=>[e.start,e.path,e.pending]),[[2,"source.ts",undefined],[2,"usage.ts",undefined]]);
  assert.ok(session.checkpointEdits.every(e=>e.before.hash!==e.after.hash));
  assert.equal(declarations.length,2);
  assert.equal(await read("source.ts"),"\uFEFFlet renamed=1;\r\n");
  assert.equal(await read("usage.ts"),"renamed++;\n");
});

test("decline or a stale secondary file leaves the reviewed sources alone",async t=>{
  const {opts,session,root,read}=await setup(t);
  assert.match(await applySemanticRename({...opts,approve:()=>false}),/did not approve/);
  await assert.rejects(applySemanticRename({...opts,approve:async()=>{
    await fs.writeFile(path.join(root,"usage.ts"),"concurrent edit"); return true;
  }}),/changed/);
  assert.equal(await read("source.ts"),"\uFEFFlet old=1;\r\n");
  assert.equal(await read("usage.ts"),"concurrent edit");
  assert.equal(session.checkpointEdits,undefined);
});

test("partial filesystem writes roll back and remove unused checkpoints and locks",async t=>{
  const {opts,session,root,read}=await setup(t);
  opts.plan.verifyEditor=applied=>{if(applied?.length) throw Error("buffer changed");};
  await assert.rejects(applySemanticRename(opts),/buffer changed/);
  assert.equal(await read("source.ts"),"\uFEFFlet old=1;\r\n");
  assert.equal(await read("usage.ts"),"old++;\n");
  assert.deepEqual(session.checkpointEdits,[]);
  assert.deepEqual((await fs.readdir(root)).sort(),["source.ts","usage.ts"]);
});
