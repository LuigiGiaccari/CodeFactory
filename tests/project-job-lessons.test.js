import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createEngine } from "../packages/engine/index.js";
import { terminal } from "../packages/engine/job-store.js";
import { setWorkspaceStorageAliases } from "../packages/engine/workspace-storage.js";

test("a detached check records its terminal failure in its named project without a job-output read",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-job-lessons-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const home=path.join(tmp,"project"), preferencesHome=path.join(tmp,"user");
  await fs.mkdir(path.join(tmp,"workspace",".codefactory"),{recursive:true});
  const workspace=await fs.realpath(path.join(tmp,"workspace"));
  setWorkspaceStorageAliases(home,{[workspace]:"folder-a"});
  t.after(()=>setWorkspaceStorageAliases(home,{}));
  const profilePath=path.join(tmp,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},
    defaultProfile:"default",profiles:[{id:"default",pool:["sample"],rules:[]}],models:[{id:"sample"}]}));
  const script="test-settings.cjs";
  const folder="packages/core", cwd=path.join(workspace,folder);
  await fs.mkdir(cwd,{recursive:true});
  await fs.writeFile(path.join(cwd,script),[
    "const fs=require('node:fs');",
    "const deadline=Date.now()+15000;",
    "const timer=setInterval(()=>{if(fs.existsSync('finish') || Date.now()>deadline){",
    "clearInterval(timer);console.error('AssertionError in settings.json. token=nightfall.json');process.exitCode=1;",
    "}},50);",
  ].join("\n"));
  await fs.writeFile(path.join(cwd,"settings.json"),"{}");
  await fs.writeFile(path.join(workspace,".codefactory","actions.json"),JSON.stringify({actions:{Test:{command:process.execPath,args:[script],folder}}}));
  const engine=await createEngine({home,preferencesHome,projectMemory:true,profilePath});
  const launch = () => engine.startProjectAction({workspace,name:"Test",approveCommand:()=>true});
  async function finish({sessionId,job}) {
    const request={workspace,sessionId,id:job.id};
    await fs.writeFile(path.join(cwd,"finish"),"");
    const deadline=Date.now()+20_000;
    let status;
    do { await delay(50); status=await engine.jobStatus(request); }
    while (!terminal(status.state) && Date.now()<deadline);
    assert.equal(status.state,"failed");
    assert.equal(status.exitCode,1);
    return request;
  }
  const run=await launch();
  const request=await finish(run);
  const [lesson]=await engine.listProjectLessons({workspace});
  assert.equal(lesson.status,"open");
  assert.equal(lesson.sessionId,run.sessionId);
  assert.match(lesson.eventId,new RegExp(run.job.id));
  assert.match(lesson.symptom,/Assertion/);
  assert.ok(lesson.paths.includes("packages/core/settings.json"));
  assert.ok(!lesson.paths.includes("settings.json"));
  assert.doesNotMatch(JSON.stringify(lesson),/nightfall/);
  await engine.jobOutput(request);
  assert.equal((await engine.listProjectLessons({workspace}))[0].occurrences,1);

  await fs.unlink(path.join(cwd,"finish"));
  const second=await launch();
  await engine.memorySettings({workspace,learnFromProjectErrors:false});
  await finish(second);
  assert.equal((await engine.listProjectLessons({workspace}))[0].occurrences,1);

  // Capture storage can become unreadable at launch, or after an already
  // approved process starts. In either case the actual process result survives.
  await engine.memorySettings({workspace,learnFromProjectErrors:true});
  await fs.unlink(path.join(cwd,"finish"));
  const third=await launch();
  const settings=path.join(preferencesHome,"memory","settings.json");
  const validSettings=await fs.readFile(settings);
  await fs.writeFile(settings,"{");
  const deferred=await finish(third);
  const output=await engine.jobOutput(deferred);
  assert.equal(output.exitCode,1);
  assert.match(output.output,/AssertionError/);
  assert.match(output.lessonWarning,/learning/);
  const withoutCapture=await launch();
  assert.match(withoutCapture.job.lessonWarning,/learning/);
  assert.equal((await engine.jobOutput(await finish(withoutCapture))).exitCode,1);
  await fs.writeFile(settings,validSettings);
  assert.equal((await engine.jobOutput(deferred)).lessonWarning,undefined);
  assert.equal((await engine.listProjectLessons({workspace}))[0].occurrences,2);
});
