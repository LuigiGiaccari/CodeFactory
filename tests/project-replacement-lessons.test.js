import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { lessonCheck, observeCheck, observeEdit } from "../packages/engine/lesson-observations.js";
import { privateActions } from "../packages/engine/private-state.js";
import fixture from "./conversation-fixture.cjs";

test("an ambiguous replacement is verified by an approved unique retry with the same substitution",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-ambiguous-lesson-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"home"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify(fixture.profile(9999)));
  await fs.writeFile(path.join(workspace,"colors.js"),"// A\nconst shade=1;\n// B\nconst shade=1;\n");
  const retry={oldText:"// B\nconst shade=1;",newText:"// B\nconst shade=2;"};
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const last=JSON.parse(body).messages.at(-1);
    const step=last.role==="user" && ({
      "Check color settings":{oldText:"shade=1",newText:"shade=2"},
      "Try a unique span":retry,
      "Apply it":retry,
    })[last.content];
    const message=step ? {role:"assistant",tool_calls:[{id:"replace",type:"function",function:{
      name:"replace_text",arguments:JSON.stringify({path:"colors.js",...step})}}]} : {role:"assistant",content:"Done."};
    return Response.json({choices:[{message,finish_reason:step ? "tool_calls" : "stop"}]});
  });
  const options={home,profilePath};
  const engine=await createEngine(options);
  const {sessionId}=await engine.run({workspace,prompt:"Check color settings",approveEdit:()=>true});
  const context={workspace,sessionId};
  const [failed]=await engine.listProjectLessons({workspace});
  assert.equal(failed.status,"open");
  assert.equal(failed.target,"replace_text colors.js");
  await engine.run({...context,prompt:"Try a unique span",approveEdit:()=>false});
  assert.equal((await engine.listProjectLessons({workspace}))[0].status,"open");
  const reopened=await createEngine(options);
  await reopened.run({...context,prompt:"Apply it",approveEdit:()=>true});
  const [fixed]=await reopened.listProjectLessons({workspace});
  assert.equal(fixed.id,failed.id);
  assert.equal(fixed.status,"verified");
  assert.match(fixed.remedy,/surrounding/);
  assert.doesNotMatch(JSON.stringify(fixed),/shade=1|shade=2/);
});

test("a missing archive input links the packaging manifest edit that actually names it",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-archive-lesson-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const scope={workspace:path.join(tmp,"repo"),home:path.join(tmp,"state"),config:fixture.profile(9999)};
  await fs.mkdir(scope.workspace);
  const check=lessonCheck(scope,{command:"npm",args:["run","test:archive"]});
  const sessionId="package-archive",pass={check,sessionId,turnId:2,result:{exitCode:0}};
  await observeCheck(scope,{check,sessionId,turnId:0,eventId:"missing",result:{exitCode:1,stderr:"ENOENT: assets/layout.md"}});
  const edit={file:"package.json",sessionId,turnId:1};
  await observeEdit(scope,{...edit,preview:'@@ -1,1 +1,2 @@\n+"version": "2",',eventId:"unrelated-edit"},s=>s);
  const api=privateActions(scope);
  await observeCheck(scope,{...pass,eventId:"first-rerun",startedAt:new Date().toISOString()});
  assert.equal((await api.listProjectLessons(scope))[0].status,"open");
  await observeEdit(scope,{...edit,preview:'@@ -1,1 +1,2 @@\n+  "assets/layout.md",',eventId:"manifest-edit"},s=>s);
  await observeCheck(scope,{...pass,eventId:"verified-rerun",startedAt:new Date().toISOString()});
  const [lesson]=await api.listProjectLessons(scope);
  assert.equal(lesson.status,"verified");
  assert.match(lesson.remedy,/package\.json.*assets\/layout\.md/);
});
