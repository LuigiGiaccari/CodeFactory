import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

const question = "Which setting is in sample.txt?";
const evidence = "fixture setting = enabled";
const invoke = (name,args,id=name) => ({id,type:"function",function:{name,arguments:JSON.stringify(args)}});
const marked = (text) => [{type:"text",text,cache_control:{type:"ephemeral"}}];

test("investigations reuse the growing worker prefix, with isolated one-shots and eligible retries",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-investigation-cache-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"data"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace,"sample.txt"),evidence);
  const nested=path.join(workspace,"nested");
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested,"AGENTS.md"),"Include the table name in a review of this directory.");
  await fs.writeFile(path.join(nested,"extra.txt"),"table = tasks");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"lead"},{id:"worker",promptCache:"content-blocks"},{id:"alternate"}],
    profiles:[{id:"default",pool:["lead","worker","alternate"],rules:[
      {name:"delegated",match:{worker:true},prefer:["worker","alternate"]}]}]}));
  const engine=await createEngine({profilePath,home});
  const calls=[];
  let pinned;
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const request=JSON.parse(body), last=request.messages.at(-1);
    calls.push(request);
    let message;
    if(request.model==="lead") {
      message=last.role==="tool" ? {content:"Finished."} : {tool_calls:[
        invoke("investigate",{questions:[question],...(pinned && {model:"worker"})}),
        invoke("consult_model",{task:"Name a setting.",model:"worker"}),
      ]};
    } else if(!request.tools) {
      message={content:"Enabled."};
    } else if(last.role==="user") {
      message={tool_calls:[invoke("read_file",{path:"sample.txt"},"functions.read_file:0")]};
    } else if(request.messages.length===4) {
      message={tool_calls:[invoke("read_file",{path:"nested/extra.txt"},"functions.read_file:1")]};
    } else if(request.model==="worker") {
      return new Response("",{status:503});
    } else {
      message={content:"sample.txt:1 enables the setting."};
    }
    return Response.json({choices:[{message}],usage:{prompt_tokens:120,completion_tokens:5}});
  });
  for(pinned of [false,true]) {
    calls.length=0;
    const result=await engine.run({workspace,prompt:pinned ? "Inspect the setting using worker." : "Inspect the setting."});
    const rounds=calls.filter(r=>r.model==="worker" && r.tools);
    assert.equal(rounds.length,3);
    const [opening,next,afterScopedRead]=rounds;
    assert.deepEqual(opening.messages.map(m=>m.role),["system","user"]);
    assert.deepEqual(opening.messages.at(-1).content,marked(question));
    assert.deepEqual(next.messages.slice(0,opening.messages.length),opening.messages);
    assert.deepEqual(next.tools,opening.tools);
    assert.deepEqual(next.messages.slice(2).map(m=>m.role),["assistant","tool"]);
    assert.match(next.messages.at(-1).content[0].text,/fixture setting = enabled/);
    assert.deepEqual(next.messages.at(-1).content,marked(next.messages.at(-1).content[0].text));
    assert.equal(next.messages.at(-2).tool_calls[0].id,"functions.read_file:0");
    assert.equal(next.messages.at(-1).tool_call_id,"functions.read_file:0");
    // Deeper project rules must be delivered when they first become applicable.
    // Tool schemas, the previous marked result and the new read remain intact.
    assert.doesNotMatch(next.messages[0].content[0].text,/Include the table name/);
    assert.match(afterScopedRead.messages[0].content[0].text,/Include the table name/);
    assert.deepEqual(afterScopedRead.tools,opening.tools);
    assert.deepEqual(afterScopedRead.messages.slice(2,4),next.messages.slice(2));
    assert.match(afterScopedRead.messages.at(-1).content[0].text,/table = tasks/);
    assert.deepEqual(afterScopedRead.messages.at(-1).content,marked(afterScopedRead.messages.at(-1).content[0].text));
    const oneShot=calls.find(r=>r.model==="worker" && !r.tools);
    assert.deepEqual(oneShot.messages[0].content,marked(oneShot.messages[0].content[0].text));
    assert.deepEqual(oneShot.messages[1],{role:"user",content:"Name a setting."});
    const fallback=calls.filter(r=>r.model==="alternate");
    assert.equal(fallback.length,pinned ? 0 : 1);
    if(!pinned) {
      assert.equal(JSON.stringify(fallback[0]).includes("cache_control"),false);
      assert.equal(fallback[0].messages.at(-1).content,afterScopedRead.messages.at(-1).content[0].text);
      const foreignId=fallback[0].messages.at(-2).tool_calls[0].id;
      assert.notEqual(foreignId,"functions.read_file:1");
      assert.equal(fallback[0].messages.at(-1).tool_call_id,foreignId);
    }
    const session=await readSession(home,workspace,result.sessionId);
    assert.deepEqual(session.ledger.filter(r=>r.kind==="investigation").map(r=>[r.model,r.status]),
      [["worker","success"],["worker","success"],["worker","failed"],...(!pinned ? [["alternate","success"]] : [])]);
    assert.doesNotMatch(JSON.stringify(session),/cache_control|fixture setting = enabled|table = tasks/);
  }
});
