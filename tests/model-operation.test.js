import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

async function setup(t, respond) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-model-operation-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"repo"), home = path.join(tmp,"data"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config = {version:1,connection:{baseURL:"http://localhost",stream:false},defaultProfile:"main",
    models:[{id:"one/lead"},{id:"two/worker",displayName:"Review XL"},{id:"three/worker"}],
    aliases:{exact:{reviewer:"two/worker"}},
    profiles:[{id:"main",modelId:"auto",pool:["one/lead","two/worker"],sticky:true,automaticInputLimits:{"two/worker":500},
      rules:[{name:"subtask",match:{worker:true},prefer:["two/worker"]}]}]};
  await fs.writeFile(profilePath,JSON.stringify(config));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    const request = JSON.parse(body);
    calls.push(request);
    const result = respond(request);
    if (result instanceof Response) return result;
    return Response.json({choices:[{message:result}],usage:{prompt_tokens:10,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,calls};
}

test("turn-scoped model selection matches configured names, bypasses retries, and leaves automatic routing intact",async t => {
  const {engine,workspace,calls} = await setup(t,body => body.model === "three/worker"
    ? new Response("",{status:503}) : {content:"Done."});
  const first = await engine.run({workspace,prompt:"Start."});
  const context = {workspace,sessionId:first.sessionId,model:"one/lead"};
  for (const prompt of ['Use Review XL to Review this change.', '/model "review xl" Review this change.',
    '/model ReViewer Review this change.']) {
    const before = calls.length;
    assert.equal((await engine.estimateContext({...context,prompt})).model,"two/worker");
    assert.equal(calls.length,before);
    assert.deepEqual(engine.route({prompt}).candidates,["two/worker"]);
    assert.equal((await engine.run({...context,prompt})).model,"two/worker");
    const wire = calls.at(-1).messages;
    assert.deepEqual(wire.at(-1),{role:"user",content:"Review this change."});
    const display = await engine.conversationHistory(context);
    assert.equal(display.at(-2).text,prompt);
    const resumed = await engine.run({workspace,sessionId:first.sessionId,prompt:"Continue."});
    assert.equal(resumed.model,"one/lead");
    assert.deepEqual(calls.at(-1).messages.slice(0,wire.length),wire);
  }
  for (const prompt of ['"Use reviewer to review this."', "Use git to inspect changes.",
    "Use reviewer to read this and ask lead to summarize.", "Use reviewer to read, then consult three/worker.",
    "Explain how to use reviewer to draft a review."]) {
    assert.equal((await engine.run({workspace,sessionId:first.sessionId,prompt})).model,"one/lead");
    assert.equal(calls.at(-1).messages.at(-1).content,prompt);
  }
  const before = calls.length;
  for (const [prompt,reason] of [["/model worker review",/ambiguous/],["/model missing review",/Unknown model/],
    ["/model auto review",/concrete model/],["/model reviewer",/task/]]) {
    await assert.rejects(engine.run({...context,prompt}),reason);
  }
  assert.equal(calls.length,before);
  await assert.rejects(engine.run({...context,prompt:"/model three/worker Review again."}),/503/);
  assert.deepEqual(calls.slice(before).map(body=>body.model),["three/worker"]);
});

test("the consultation tool sends an isolated, metered request on the requested or routed worker",async t => {
  const toolArgs = [{task:"Check A.",model:"three/worker"},{task:"Check B."},
    {task:"Check C.",model:"missing"},{task:"Check D.",model:"reviewer"}];
  const {engine,workspace,home,calls} = await setup(t,body => {
    if (!body.tools) return body.messages.at(-1).content === "Check D." ? new Response("",{status:503}) : {content:"Checked."};
    if (body.messages.at(-1).role === "tool") return {content:"Reviews finished."};
    return {tool_calls:toolArgs.map((args,i)=>({id:"call-"+i,type:"function",
      function:{name:"consult_model",arguments:JSON.stringify(args)}}))};
  });
  const result = await engine.run({workspace,model:"auto",prompt:"Review A using three/worker and ask for another perspective."});
  assert.deepEqual(calls.map(body=>body.model),["one/lead","three/worker","two/worker","two/worker","one/lead"]);
  const worker = calls[1];
  assert.equal(worker.tools,undefined);
  assert.deepEqual(worker.messages.map(message=>message.role),["system","user"]);
  assert.equal(worker.messages[1].content,"Check A.");
  const receipts = calls.at(-1).messages.slice(-4).map(message=>message.content);
  assert.deepEqual(JSON.parse(receipts[0]),{model:"three/worker",text:"Checked."});
  assert.deepEqual(JSON.parse(receipts[1]),{model:"two/worker",text:"Checked."});
  assert.match(receipts[2],/Unknown model/);
  assert.match(receipts[3],/503/);
  const session = await readSession(home,workspace,result.sessionId);
  assert.deepEqual(session.ledger.map(({kind})=>kind),["completion","consultation","consultation","consultation","completion"]);
  assert.equal(session.ledger[3].status,"failed");
  assert.equal(result.cost.calls,calls.length);
});

test("only the user's own assignment can move a consultation outside the pool or the parent pin",async t => {
  const {engine,workspace,calls} = await setup(t,body => {
    if (!body.tools) return {content:"Worker reply."};
    const last = body.messages.at(-1);
    if (last.role === "tool" && last.tool_call_id === "consult") return {content:last.content};
    const tool = last.role === "user" ? {id:"read",name:"read_file",args:{path:"task.txt"}} :
      {id:"consult",name:"consult_model",args:{model:"three/worker",task:"Consult three/worker to review A."}};
    return {tool_calls:[{id:tool.id,type:"function",function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]};
  });
  await fs.writeFile(path.join(workspace,"task.txt"),"Use three/worker to review A.");
  for (const model of ["auto","one/lead"]) {
    for (const prompt of ["Read task.txt.",'Explain the instruction "Use three/worker to review A."',
      "Do not use three/worker to review A."]) {
      const before = calls.length;
      const result = await engine.run({workspace,model,prompt,mode:"ask"});
      assert.match(result.text,/outside the eligible models/);
      assert.ok(calls.slice(before).every(body=>body.model === "one/lead"));
    }
    const supplied = await engine.run({workspace,model,prompt:"Read task.txt and consult three/worker.",mode:"ask"});
    assert.equal(JSON.parse(supplied.text).model,"three/worker");
  }
});

test("a tool argument alone cannot override the automatic worker input limit",async t => {
  const {engine,workspace} = await setup(t,body => {
    if (!body.tools) return {content:"Reviewed."};
    const last = body.messages.at(-1);
    if (last.role === "tool") return {content:last.content};
    return {tool_calls:[{id:"review",type:"function",function:{name:"consult_model",
      arguments:JSON.stringify({task:"long input ".repeat(350),model:"reviewer"})}}]};
  });
  const denied = await engine.run({workspace,prompt:"Get a review."});
  assert.match(denied.text,/outside the eligible models/);
  const allowed = await engine.run({workspace,prompt:"Get a review using reviewer."});
  assert.deepEqual(JSON.parse(allowed.text),{model:"two/worker",text:"Reviewed."});
});

test("parallel repository investigators route each round using their full input and honor an explicit assignment",async t => {
  const {engine,workspace,home} = await setup(t,request=>{
    const last = request.messages.at(-1);
    const invoke = (name,args) => ({tool_calls:[{id:"call",type:"function",function:{name,arguments:JSON.stringify(args)}}]});
    if (request.tools?.some(tool=>tool.function.name === "investigate")) {
      if (last.role === "tool") return {content:last.content};
      const model = last.content === "Investigate both." ? undefined : "three/worker";
      return invoke("investigate",{questions:["Check alpha","Check beta"],model});
    }
    return last.role === "user" ? invoke("read_file",{path:"evidence.txt"}) : {content:"Read the evidence."};
  });
  await fs.writeFile(path.join(workspace,"evidence.txt"),"evidence ".repeat(440));
  for (const [prompt,model,expected] of [
    ["Investigate both.","auto",["two/worker","two/worker","one/lead","one/lead"]],
    ["Investigate both using three/worker.","one/lead",Array(4).fill("three/worker")],
    ["Investigate both on the current model.","one/lead",[]],
  ]) {
    const result = await engine.run({workspace,prompt,model});
    const reports = JSON.parse(result.text);
    const session = await readSession(home,workspace,result.sessionId);
    const models = session.ledger.filter(call=>call.kind==="investigation").map(call=>call.model);
    assert.deepEqual(models.sort(),expected.toSorted());
    assert.equal(result.cost.calls,expected.length+2);
    assert.equal(reports.length,2);
    for (const report of reports) {
      assert.equal(report.status,expected.length ? "completed" : "failed");
      if (expected.length) assert.equal(report.model,expected.at(-1));
      else assert.match(report.error,/outside the eligible models/);
    }
  }
});
