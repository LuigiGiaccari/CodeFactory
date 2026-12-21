import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { git } from "../packages/engine/worktrees.js";
import { deliveryEvidence } from "../packages/engine/delivery.js";

test("delivery evidence binds reported checks to the PR head and the selected checkout",async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-delivery-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  await git(root,["init","-b","topic"]);
  await git(root,["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-m","fixture"]);
  const localHead = (await git(root,["rev-parse","HEAD"])).trim();
  const noOrigin = await deliveryEvidence(root,() => assert.fail("local checkout has no origin"));
  assert.equal(noOrigin.localHead,localHead);
  assert.match(noOrigin.notice,/no GitHub HTTPS origin/);
  await git(root,["remote","add","origin","https://github.com/example/project.git"]);
  const head = "b".repeat(40);
  const contexts = {totalCount:2,nodes:[{name:"build",status:"COMPLETED",conclusion:"FAILURE"},{context:"smoke",state:"PENDING"}]};
  const pr = {number:8,state:"OPEN",isDraft:true,headRefOid:head,headRepository:{nameWithOwner:"Example/Project"},
    commits:{nodes:[{commit:{oid:head,statusCheckRollup:{contexts}}}]}};
  const result = await deliveryEvidence(root,async (workspace,owner,name,branch) => {
    assert.deepEqual([workspace,owner,name,branch],[root,"example","project","topic"]);
    return {nodes:[{headRepository:{nameWithOwner:"other/project"}},pr]};
  });
  assert.equal(result.localHead,localHead);
  assert.equal(result.head,head);
  assert.equal(result.state,"DRAFT");
  assert.deepEqual(result.checks,[{name:"build",state:"FAILURE"},{name:"smoke",state:"PENDING"}]);
  // An old PR can be updated after a branch is reused, for example by a late comment.
  const merged={...pr,number:4,state:"MERGED",isDraft:false,headRefOid:localHead,
    commits:{nodes:[{commit:{oid:localHead,statusCheckRollup:{contexts:{totalCount:1,nodes:[{context:"build",state:"SUCCESS"}]}}}}]}};
  const reused=await deliveryEvidence(root,async()=>({nodes:[merged,pr]}));
  assert.equal(reused.number,pr.number);
  assert.deepEqual(reused.checks,result.checks);
  const fork={...pr,number:9,headRepository:{nameWithOwner:"other/project"}};
  const requests=[];
  const older=await deliveryEvidence(root,async (_workspace,_owner,_name,_branch,options)=>{
    requests.push(options);
    if (!options?.open) return {nodes:[merged],pageInfo:{hasNextPage:true}};
    if (!options.after) return {nodes:[fork],pageInfo:{hasNextPage:true,endCursor:"next"}};
    return {nodes:[pr],pageInfo:{hasNextPage:false}};
  });
  assert.equal(older.number,pr.number);
  assert.equal(older.state,"DRAFT");
  assert.equal(requests.length,3);
  const completed=await deliveryEvidence(root,async()=>({nodes:[merged]}));
  assert.equal(completed.number,merged.number);
  assert.equal(completed.state,"MERGED");
  const stale = await deliveryEvidence(root,async () => ({nodes:[{...pr,headRefOid:localHead}]}));
  assert.deepEqual(stale.checks,[]);
  assert.match(stale.notice,/matched/);
  const missing = await deliveryEvidence(root,async () => ({nodes:[]}));
  assert.match(missing.notice,/No pull request/);
  const offline = await deliveryEvidence(root,async () => { throw Error("offline"); });
  assert.match(offline.notice,/unavailable/);
  const switched = await deliveryEvidence(root,async () => {
    await git(root,["switch","-c","next"]);
    return {nodes:[pr]};
  });
  assert.equal(switched.number,undefined);
  assert.match(switched.notice,/changed during lookup/);
});
