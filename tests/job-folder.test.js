import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { jobDirectory } from "../packages/engine/job-store.js";
import { jobActions } from "../packages/engine/jobs.js";
import { withSession } from "../packages/engine/sessions.js";

test("background jobs review, execute and retain a workspace-relative working folder",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-job-folder-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const home=path.join(tmp,"state"), workspace=path.join(tmp,"repo"), folder="packages/example app";
  await fs.mkdir(path.join(workspace,folder),{recursive:true});
  const cwd=await fs.realpath(path.join(workspace,folder));
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    await save();
    return session.sessionId;
  });
  const scope={workspace,sessionId}, jobs=jobActions(home);
  const command={...scope,command:process.execPath,args:["-e","console.log(process.cwd())"]};
  assert.equal((await jobDirectory(await fs.realpath(workspace))).folder,"");
  for (const invalid of ["../outside","packages\\..\\outside",workspace,"C:relative",".git","missing","\u202Efoo"]) {
    let reviewed=false;
    await assert.rejects(jobs.startJob({...command,folder:invalid,approveCommand:()=>{reviewed=true;return true;}}),/folder/);
    assert.equal(reviewed,false);
  }
  const {id}=await jobs.startJob({...command,folder:"./packages\\example app",approveCommand:proposal=>{
    assert.equal(proposal.workspace,cwd);
    return true;
  }});
  let output;
  for (let i=0;i<100;i++) {
    output=await jobs.jobOutput({...scope,id});
    if (output.state==="succeeded" || output.state==="failed") break;
    await delay(50);
  }
  assert.equal(output.state,"succeeded",output.error);
  assert.equal(output.output.trim(),cwd);
  assert.equal((await jobActions(home).jobs(scope))[0].folder,folder);
  await assert.rejects(jobs.startJob({...command,folder,approveCommand:async()=>{
    await fs.rename(cwd,cwd+".old");
    await fs.symlink(tmp,cwd,process.platform==="win32" ? "junction" : "dir");
    return true;
  }}),/redirected/);
  assert.equal((await jobs.jobs(scope)).length,1);
});
