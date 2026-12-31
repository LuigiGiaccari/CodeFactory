import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, withSession } from "../packages/engine/sessions.js";
import { changedFilesInChat, recordedFileAtTurn } from "../packages/engine/history.js";
import { git } from "../packages/engine/worktrees.js";
import fixture from "./conversation-fixture.cjs";

test("turn review retains applied diffs and observed command results at the same archived reply",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-turn-work-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"), home=path.join(tmp,"home"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const profile=fixture.profile(9999);
  const userRules=path.join(tmp,"personal.md");
  profile.rules={userFiles:[userRules]};
  await fs.writeFile(userRules,"Private fixture instruction.");
  await fs.writeFile(profilePath,JSON.stringify(profile));
  const target=path.join(workspace,"fixture.txt");
  await fs.writeFile(target,"old line\npassword=hidden\n");
  const args=["-e","process.stdout.write('observed');process.stderr.write('details');process.exit(2)"];
  const tool=(name,input,id)=>({id,type:"function",function:{name,arguments:JSON.stringify(input)}});
  const write=(name,content,id)=>tool("write_file",{path:name,content},id);
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const {messages}=JSON.parse(body);
    assert.ok(messages.every(message=>!("work" in message) && !("replyIndex" in message)));
    const last=messages.at(-1), prompt=messages.findLast(message=>message.role==="user").content;
    let message={role:"assistant",content:"Finished."};
    if (last.role==="user" && prompt==="Review") message={role:"assistant",content:null,tool_calls:[
      write("fixture.txt","new line\nPrivate fixture instruction.\n","edit"),
      write("fixture.txt","new line\nPrivate fixture instruction.\n","no-change"),
      write("declined.txt","unapplied","declined"),
      tool("run_command",{command:process.execPath,args},"run"),
      tool("run_command",{command:"unapproved",args:[]},"never-run"),
    ]};
    if (prompt==="Interrupted") {
      if (last.role==="tool") return Response.json({error:{message:"Stopped"}},{status:400});
      message={role:"assistant",content:null,tool_calls:[write("kept.txt","kept","partial")]};
    }
    if (last.role === "user" && prompt === "Revise") message={role:"assistant",content:null,tool_calls:[
      write("fixture.txt","revised\n","later"),write("second.txt","second","other"),
    ]};
    if (last.role==="user" && prompt==="Format") message={role:"assistant",content:null,tool_calls:[
      tool("run_command",{command:process.execPath,args:["-e","require('node:fs').writeFileSync('fixture.txt','formatted\\n')"]},"formatter"),
    ]};
    return Response.json({choices:[{message,finish_reason:message.tool_calls ? "tool_calls" : "stop"}]});
  });
  const options={profilePath,home};
  const engine=await createEngine(options);
  const steps=[];
  const result=await engine.run({workspace,prompt:"Review",onWorkStep:step=>steps.push(step),approveEdit:change=>change.path==="fixture.txt",
    approveCommand:proposal=>proposal.command===process.execPath});
  const session={workspace,sessionId:result.sessionId};
  assert.equal(await fs.readFile(target,"utf8"),"new line\nPrivate fixture instruction.\n");
  await assert.rejects(fs.stat(path.join(workspace,"declined.txt")),{code:"ENOENT"});
  const {files,commands}=result.work;
  assert.deepEqual(result.work.timeline,steps.filter(step=>step.event).map(step=>step.event));
  assert.equal(steps.filter(step=>step.pending).length,5);
  assert.deepEqual(result.work.timeline.filter(step=>step.kind==="approval").map(step=>step.outcome),
    ["Approved","Approved","Declined","Approved","Declined"]);
  const receipt = steps.find(step=>step.event?.kind==="command");
  assert.equal(receipt.event.command,0);
  assert.equal(receipt.evidence.exitCode,2);
  assert.equal(receipt.evidence.stderr,"details");
  assert.doesNotMatch(JSON.stringify(steps),/password=hidden|Private fixture instruction/);
  assert.equal(files.length,1);
  assert.equal(files[0].path,"fixture.txt");
  assert.equal(files[0].diffs.length,1);
  assert.match(files[0].diffs[0],/-old line/);
  assert.match(files[0].diffs[0],/\+new line/);
  assert.doesNotMatch(files[0].diffs[0],/hidden|Private fixture instruction/);
  assert.deepEqual(commands,[{command:process.execPath,args,stdout:"observed",stderr:"details",exitCode:2,
    terminationSignal:null,timedOut:false,truncated:false}]);
  // Later workspace edits and tool-free replies cannot rewrite old evidence.
  await fs.writeFile(target,"later content");
  assert.equal((await engine.run({...session,prompt:"Follow up"})).work,undefined);
  await withSession(home,workspace,session.sessionId,async(record,_root,save)=>{
    // Pre-index work descriptors keep paths only inside the archived evidence.
    delete record.restartTurns[0].work.paths;
    for (let i=0;i<130;i++) record.messages.push({role:i%2 ? "assistant" : "user",content:"Later "+i});
    await save();
  });
  const reopened=await createEngine(options);
  const {entries}=await reopened.conversationPage({...session,before:result.replyIndex+1,limit:1});
  assert.ok(Number.isFinite(Date.parse(result.lastTurn.endedAt)));
  assert.deepEqual(entries,[{role:"assistant",text:"Finished.",index:result.replyIndex,work:result.work,
    turnEnd:{outcome:"complete",endedAt:result.lastTurn.endedAt},memoryOutcome:result.memoryOutcome}]);
  const prior=await reopened.conversationPage({...session,before:result.replyIndex,limit:1});
  assert.equal(prior.entries[0].work,undefined);
  const revised = await reopened.run({...session,prompt:"Revise",approveEdit:()=>true});
  const manifest = await readManifest(home,workspace,session.sessionId);
  const later = {start:manifest.restartTurns.at(-1).start,number:68};
  assert.deepEqual(await changedFilesInChat(home,manifest),[
    {path:"fixture.txt",turns:[{start:0,number:1},later]}, {path:"second.txt",turns:[later]},
  ]);
  assert.deepEqual(await recordedFileAtTurn(home,manifest,0,"fixture.txt"),files[0]);
  assert.deepEqual(await recordedFileAtTurn(home,manifest,later.start,"fixture.txt"),revised.work.files[0]);
  await assert.rejects(recordedFileAtTurn(home,manifest,0,"second.txt"),/did not change/);
  let failure;
  await assert.rejects(reopened.run({workspace,prompt:"Interrupted",approveEdit:()=>true}),error=>{
    failure=error;
    return error.status===400;
  });
  assert.equal(await fs.readFile(path.join(workspace,"kept.txt"),"utf8"),"kept");
  const stopped=await reopened.conversationPage({workspace,sessionId:failure.sessionId,limit:1});
  assert.equal(stopped.entries[0].role,"assistant");
  assert.equal(stopped.entries[0].index,failure.replyIndex);
  assert.equal(stopped.entries[0].text,"Turn failed.");
  assert.ok(Number.isFinite(Date.parse(failure.lastTurn.endedAt)));
  assert.deepEqual(stopped.entries[0].turnEnd,{outcome:"failed",endedAt:failure.lastTurn.endedAt});
  assert.deepEqual(stopped.entries[0].work.files.map(file=>file.path),["kept.txt"]);
  await git(workspace,["init","-q"]);
  await git(workspace,["add","fixture.txt"]);
  await git(workspace,["-c","user.name=Tester","-c","user.email=fixture@example.invalid","commit","-qm","fixture"]);
  await fs.writeFile(target,"pending manual edit\n");
  const formatted=await reopened.run({workspace,prompt:"Format",approveCommand:()=>true});
  assert.ok(formatted.work?.files.length,"The formatter should produce a recorded command diff");
  const observed=formatted.work.files.find(file=>file.path==="fixture.txt");
  assert.match(observed.diffs[0],/-pending manual edit[\s\S]*\+formatted/);
  assert.match(observed.observations[0],/previously dirty.*concurrent/);
  assert.equal(formatted.work.commands[0].testedWorkspace.head,(await git(workspace,["rev-parse","HEAD"])).trim());
});
