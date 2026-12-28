import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { jobDirectory, terminal } from "../packages/engine/job-store.js";
import { createEngine } from "../packages/engine/index.js";
import { jobActions, listWorkspaceJobs } from "../packages/engine/jobs.js";
import { listSessions, withSession } from "../packages/engine/sessions.js";

async function waitForSuccessfulJob(jobs, request) {
  const deadline = Date.now() + 30_000;
  let result = await jobs.jobOutput(request);
  while (!terminal(result.state) && Date.now() < deadline) {
    await delay(50);
    result = await jobs.jobOutput(request);
  }
  const {state, exitCode, signal, error, output} = result;
  assert.equal(state, "succeeded", `Job ${request.id}: ${JSON.stringify({state, exitCode, signal, error, output})}`);
  return result;
}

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
  const output=await waitForSuccessfulJob(jobs,{...scope,id});
  assert.equal(output.output.trim(),cwd);
  assert.equal((await jobActions(home).jobs(scope))[0].folder,folder);
  await assert.rejects(jobs.startJob({...command,folder,approveCommand:async()=>{
    await fs.rename(cwd,cwd+".old");
    await fs.symlink(tmp,cwd,process.platform==="win32" ? "junction" : "dir");
    return true;
  }}),/redirected/);
  assert.equal((await jobs.jobs(scope)).length,1);
});

test("workspace job history includes a project action started before the first chat message",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-action-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const home=path.join(tmp,"state"), workspace=path.join(tmp,"repo"), other=path.join(tmp,"other");
  await Promise.all([fs.mkdir(path.join(workspace,".codefactory"),{recursive:true}),fs.mkdir(other)]);
  const profilePath=path.join(tmp,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},
    defaultProfile:"default",profiles:[{id:"default",pool:["sample"],rules:[]}],models:[{id:"sample"}]}));
  const command="const fs=require('node:fs'); const deadline=Date.now()+15000; const timer=setInterval(()=>{" +
    "if(fs.existsSync('finish') || Date.now()>deadline){ clearInterval(timer);console.log('action finished'); }},50)";
  await fs.writeFile(path.join(workspace,".codefactory","actions.json"),JSON.stringify({setup:{command:process.execPath,args:["-e",command]}}));
  const engine=await createEngine({home,profilePath});
  const {job,sessionId}=await engine.startProjectAction({workspace,name:"Setup",approveCommand:()=>true});
  let running;
  try { running=await listWorkspaceJobs(home,workspace); }
  finally { await fs.writeFile(path.join(workspace,"finish"),""); }
  const output=await waitForSuccessfulJob(engine,{workspace,sessionId,id:job.id});
  assert.equal(output.output.trim(),"action finished");
  assert.deepEqual(running.map(row=>[row.id,row.sessionId]),[[job.id,sessionId]]);
  assert.ok(["starting","running"].includes(running[0].state));
  assert.deepEqual((await listWorkspaceJobs(home,workspace)).map(row=>[row.id,row.sessionId,row.state]),[[job.id,sessionId,"succeeded"]]);
  assert.deepEqual(await listWorkspaceJobs(home,other),[]);
  assert.deepEqual(await listSessions(home,workspace),[]);
  const draftTitle="Check the setup output";
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{
    delete session.promptDraft;
    session.firstDraftTitle=draftTitle;
    await save();
  });
  assert.equal((await listSessions(home,workspace))[0].title,draftTitle);
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{
    session.firstDraftEmpty=true;
    await save();
  });
  assert.deepEqual(await listSessions(home,workspace),[]);
  const [selected]=await listSessions(home,workspace,undefined,false,sessionId);
  assert.equal(selected.title,draftTitle);
  assert.equal(selected.firstDraftEmpty,true);
  assert.deepEqual((await listWorkspaceJobs(home,workspace)).map(row=>[row.id,row.title]),[[job.id,draftTitle]]);
});

test("folder suggestions prefer verified full paths and keep parent alternatives separate",async t=>{
  const workspace=await fs.mkdtemp(path.join(os.tmpdir(),"cf-nearby-"));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  await fs.mkdir(path.join(workspace,"east"));
  await fs.writeFile(path.join(workspace,"test"),"file");
  const jobs=jobActions(workspace);
  const hint=await jobs.checkJobFolder({workspace,folder:"est/staging"});
  assert.equal(hint.parent,".");
  assert.deepEqual(hint.nearby,["east"]);
  await fs.mkdir(path.join(workspace,"east","staging","run"),{recursive:true});
  const full=await jobs.checkJobFolder({workspace,folder:"est/staging/run"});
  assert.deepEqual(full.nearby,["east/staging/run"]);
  assert.deepEqual(full.parents,["east"]);
  assert.deepEqual(await jobs.checkJobFolder({workspace,folder:full.nearby[0]}),{});
  assert.deepEqual(await jobs.checkJobFolder({workspace,folder:"east"}),{});
});
