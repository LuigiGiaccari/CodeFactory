import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../packages/engine/index.js";
import fixture from "./conversation-fixture.cjs";

test("an already-open chat reads another chat's verified remedy before running the failing check",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-learning-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const workspace=path.join(tmp,"repo"), preferencesHome=path.join(tmp,"preferences");
  await fs.mkdir(workspace);
  const profilePath=path.join(tmp,"profile.json");
  const profile=fixture.profile(9999);
  profile.compaction.inputTokens=32000;
  await fs.writeFile(profilePath,JSON.stringify(profile));
  const engineFor=id=>createEngine({profilePath,preferencesHome,home:path.join(tmp,id),projectMemory:true});
  const writer=await engineFor("project-a"), reader=await engineFor("project-a");
  const palette=path.join(workspace,"palette.json");
  const initial='{"theme":"unset"}\n', repaired='{"theme":"amber"}\n';
  await fs.writeFile(palette,initial);
  const checkFile="palette.test.cjs";
  await fs.writeFile(path.join(workspace,checkFile),[
    'const assert = require("node:assert/strict");',
    'assert.equal(require("./palette.json").theme, "amber", "palette.json needs the amber theme");',
  ].join("\n"));
  const check={command:process.execPath,args:["--test",checkFile]};
  let task="observe", packets=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    packets.push(request);
    const system=request.messages.find(m=>m.role==="system").content;
    const last=request.messages.at(-1);
    let message={role:"assistant",content:"Done."};
    function tool(name,args) {
      message={role:"assistant",content:null,tool_calls:[{id:"call-"+packets.length,type:"function",
        function:{name,arguments:JSON.stringify(args)}}]};
    }
    if (task==="learn" || task==="prevent") {
      if (last.role==="user") {
        if (task==="prevent" && /\[verified\]/i.test(system) && /amber/i.test(system))
          tool("write_file",{path:"palette.json",content:repaired});
        else tool("run_command",check);
      } else if (last.role==="tool") {
        if (last.content.includes('"exitCode":1') && task==="learn")
          tool("write_file",{path:"palette.json",content:repaired});
        else if (!last.content.includes('"exitCode"')) tool("run_command",check);
      }
    }
    return Response.json({choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}]});
  });
  const run=(engine,prompt,sessionId)=>engine.run({workspace,prompt,sessionId,
    approveCommand:()=>true,approveEdit:()=>true});
  const alreadyOpen=await run(reader,"Open a second conversation.");
  assert.ok(packets[0].messages[0].content.includes(writer.appMemoryGuide));
  task="learn";
  const first=await run(writer,"Fix the palette check.");
  assert.deepEqual(first.work.commands.map(c=>c.exitCode),[1,0]);
  const [lesson]=await writer.listProjectLessons({workspace});
  assert.equal(lesson.status,"verified");
  assert.match(lesson.remedy,/amber/);

  // Restore the precondition so blindly repeating the first command would fail.
  await fs.writeFile(palette,initial);
  packets=[];
  task="prevent";
  const next=await run(reader,"Prepare the palette and verify it.",alreadyOpen.sessionId);
  assert.notEqual(first.sessionId,next.sessionId);
  const beforeTools=packets[0].messages;
  assert.ok(beforeTools.every(message=>message.role!=="tool"));
  assert.match(beforeTools[0].content,/\[verified\]/i);
  assert.ok(beforeTools[0].content.includes(lesson.remedy));
  assert.ok(beforeTools[0].content.includes(checkFile));
  assert.deepEqual(next.work.commands.map(c=>c.exitCode),[0]);
  assert.deepEqual(next.work.files.map(file=>file.path),["palette.json"]);
  assert.equal(await fs.readFile(palette,"utf8"),repaired);

  task="observe";
  async function recall(engine) {
    packets=[];
    await run(engine,"Which palette check should I use?");
    return packets[0].messages[0].content;
  }
  assert.ok((await recall(reader)).includes(lesson.remedy));
  assert.ok(!(await recall(await engineFor("project-b"))).includes(lesson.remedy));
  await writer.memorySettings({workspace,learnFromProjectErrors:false});
  assert.ok((await recall(reader)).includes(lesson.remedy));
  await writer.memorySettings({workspace,enabled:false});
  const disabled=await recall(reader);
  assert.ok(disabled.includes(reader.appMemoryGuide));
  assert.ok(!disabled.includes(lesson.remedy));
  await writer.memorySettings({workspace,enabled:true});
  await writer.forgetProjectLesson({workspace,id:lesson.id});
  assert.ok(!(await recall(reader)).includes(lesson.remedy));
});

test("a user's explicit correction is learned only on send and unreadable lessons do not block a chat",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-correction-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const workspace=path.join(tmp,"repo"),home=path.join(tmp,"home"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify(fixture.profile(9999)));
  const client=await createEngine({profilePath,home});
  const sent=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    sent.push(JSON.parse(body));
    return Response.json({choices:[{message:{role:"assistant",content:"Received."},finish_reason:"stop"}]});
  });
  const correction={workspace,prompt:"Project correction: Empty glyph atlas\nTarget: glyph packager\nConfirmed fix: Bundle the atlas index."};
  await client.estimateContext(correction);
  assert.deepEqual(await client.listProjectLessons({workspace}),[]);
  await client.memorySettings({workspace,learnFromProjectErrors:false});
  await client.run(correction);
  assert.deepEqual(await client.listProjectLessons({workspace}),[]);
  await client.memorySettings({workspace,learnFromProjectErrors:true});
  const {sessionId}=await client.run(correction);
  const [lesson]=await client.listProjectLessons({workspace});
  assert.equal(lesson.status,"user-confirmed");
  assert.equal(lesson.evidence[0].sessionId,sessionId);
  await client.run({workspace,prompt:"How should I package the glyph atlas?"});
  assert.ok(sent.at(-1).messages[0].content.includes(lesson.remedy));
  const dir=path.join(home,"project-lessons");
  const [record]=await fs.readdir(dir);
  await fs.writeFile(path.join(dir,record),"{");
  await client.estimateContext({workspace,prompt:"Inspect the glyph atlas"});
  const recovery=await client.run({workspace,prompt:"Inspect the glyph atlas"});
  assert.equal(recovery.text,"Received.");
  assert.match(sent.at(-1).messages[0].content,/lessons could not be read/i);
});
