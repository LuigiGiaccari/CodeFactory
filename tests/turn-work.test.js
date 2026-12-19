import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../packages/engine/index.js";
import { withSession } from "../packages/engine/sessions.js";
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
    return Response.json({choices:[{message,finish_reason:message.tool_calls ? "tool_calls" : "stop"}]});
  });
  const options={profilePath,home};
  const engine=await createEngine(options);
  const result=await engine.run({workspace,prompt:"Review",approveEdit:change=>change.path==="fixture.txt",
    approveCommand:proposal=>proposal.command===process.execPath});
  const session={workspace,sessionId:result.sessionId};
  assert.equal(await fs.readFile(target,"utf8"),"new line\nPrivate fixture instruction.\n");
  await assert.rejects(fs.stat(path.join(workspace,"declined.txt")),{code:"ENOENT"});
  const {files,commands}=result.work;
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
    for (let i=0;i<130;i++) record.messages.push({role:i%2 ? "assistant" : "user",content:"Later "+i});
    await save();
  });
  const reopened=await createEngine(options);
  const {entries}=await reopened.conversationPage({...session,before:result.replyIndex+1,limit:1});
  assert.deepEqual(entries,[{role:"assistant",text:"Finished.",index:result.replyIndex,work:result.work}]);
  const prior=await reopened.conversationPage({...session,before:result.replyIndex,limit:1});
  assert.equal(prior.entries[0].work,undefined);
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
  assert.deepEqual(stopped.entries[0].work.files.map(file=>file.path),["kept.txt"]);
});
