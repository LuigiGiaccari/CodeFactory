import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";
import { compactContext, projected } from "../packages/engine/context.js";

async function setup(t, respond, configure) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-model-operation-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"repo"), home = path.join(tmp,"data"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config = {version:1,connection:{baseURL:"http://localhost",stream:false},defaultProfile:"main",
    models:[{id:"one/lead"},{id:"two/worker",displayName:"Review XL"},{id:"three/worker"}],
    aliases:{exact:{reviewer:"two/worker"}},
    profiles:[{id:"main",modelId:"auto",pool:["one/lead","two/worker"],sticky:true,automaticInputLimits:{"two/worker":500},
      rules:[{name:"subtask",match:{worker:true},prefer:["two/worker"]}]}]};
  configure?.(config);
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
    "Use reviewer to read, then consult three/worker.",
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

test("inline assignments to different models keep each worker's task separate",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"Done."}));
  const prompt = "Use reviewer to describe TCP and ask three/worker to describe UDP.";
  await engine.run({workspace,model:"auto",prompt});
  assert.deepEqual(calls.map(call=>call.model),["two/worker","three/worker","one/lead"]);
  assert.deepEqual(calls.slice(0,2).map(call=>call.messages.at(-1).content),["describe TCP","describe UDP."]);
  const unknown = await engine.run({workspace,prompt:prompt.replace("three/worker","unknown")});
  assert.match(unknown.text,/Which model.*unknown/);
  assert.equal(calls.length,3);
});

test("a leading Use assignment does not absorb a second model's message",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"Done."}));
  for (const suffix of [" and say hello to three/worker.",", and send hello to three/worker.",
    " and then relay hello to three/worker.","\n- say hello to three/worker.",
    ' and say "hello" to three/worker.']) {
    const prompt = "Use reviewer to describe TCP"+suffix;
    const before = calls.length;
    await engine.run({workspace,model:"auto",prompt});
    assert.deepEqual(calls.slice(before).map(call=>call.model),["two/worker","three/worker","one/lead"],prompt);
    assert.deepEqual(calls.slice(before,before+2).map(call=>call.messages.at(-1).content),["describe TCP","hello"],prompt);
  }
  for (const task of ["write a note and send it to the design chat.",'explain "stay and say hello to three/worker".']) {
    const before = calls.length;
    await engine.run({workspace,model:"auto",prompt:"Use reviewer to "+task});
    assert.deepEqual(calls.slice(before).map(call=>call.model),["two/worker"]);
    assert.equal(calls.at(-1).messages.at(-1).content,task);
  }
  const before = calls.length;
  const prompt = "Use reviewer to describe TCP\nAsk missing to explain UDP.";
  const clarification = await engine.run({workspace,model:"auto",prompt});
  assert.match(clarification.text,/Which model.*missing/);
  assert.equal(calls.length,before);
});

test("escaped quotes and fenced code examples do not authorize a second model",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"Done."}));
  for (const task of [
    'explain "print(\\"wait and say hello to three/worker\\")"',
    'explain "print(\\"wait and ask three/worker to review\\")"',
    "explain this example:\n```text\nwait and ask three/worker to review\n```",
  ]) {
    const before = calls.length;
    await engine.run({workspace,model:"auto",prompt:"Use reviewer to "+task});
    assert.deepEqual(calls.slice(before).map(call=>call.model),["two/worker"]);
    assert.equal(calls.at(-1).messages.at(-1).content,task);
  }
});

test("a plural possessive does not hide a second assignment or skip clarification",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"Done."}));
  const first = "Ask reviewer to summarize employees' feedback.";
  const result = await engine.run({workspace,model:"auto",prompt:first+"\nAsk missing to explain UDP."});
  assert.match(result.text,/Which model.*missing/);
  assert.equal(calls.length,0);
  await engine.run({workspace,model:"auto",prompt:first+"\nAsk three/worker to explain UDP."});
  assert.deepEqual(calls.map(call=>call.model),["two/worker","three/worker","one/lead"]);
  assert.equal(calls[0].messages.at(-1).content,"summarize employees' feedback.");
});

test("dispatch ignores commands inside quoted messages and preserves contractions",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"Done."}));
  const prompt = 'Use reviewer to explain what\'s new and say "wait and ask missing to review" to three/worker.';
  await engine.run({workspace,model:"auto",prompt});
  assert.deepEqual(calls.map(call=>call.model),["two/worker","three/worker","one/lead"]);
  assert.deepEqual(calls.slice(0,2).map(call=>call.messages.at(-1).content),
    ["explain what's new","wait and ask missing to review"]);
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

test("parallel investigators preserve reads when their routed model rejects a round",async t=>{
  const questions = ["Alpha","Beta","Gamma"];
  const nativeId = "functions.read_file:0";
  const {engine,workspace,home,calls} = await setup(t,request=>{
    const last = request.messages.at(-1);
    const invoke = (name,args,id=name) => ({tool_calls:[{id,type:"function",function:{name,arguments:JSON.stringify(args)}}]});
    if (request.tools?.some(tool=>tool.function.name==="investigate")) {
      if (last.role === "tool") return {content:last.content};
      return invoke("investigate",{questions,...(last.content.includes("reviewer") && {model:"reviewer"})});
    }
    const question = request.messages[1].content;
    if (last.role==="user") return invoke("read_file",{path:question+".txt"},nativeId);
    if (request.model==="two/worker") return new Response("",{status:{Alpha:413,Beta:429,Gamma:401}[question]});
    return {content:last.content};
  });
  for (const question of questions) await fs.writeFile(path.join(workspace,question+".txt"),question+" evidence");
  for (const pinned of [false,true]) {
    const prompt = pinned ? "Investigate the cases using reviewer." : "Investigate the cases.";
    const before = calls.length;
    const result = await engine.run({workspace,prompt});
    const reports = JSON.parse(result.text);
    assert.deepEqual(reports.map(item=>item.question),questions);
    for (const report of reports) {
      const recovers = !pinned && report.question !== "Gamma";
      assert.equal(report.status,recovers ? "completed" : "failed",JSON.stringify(report));
      assert.equal(report.calls,recovers ? 3 : 2);
      assert.equal(report.inspections,1);
      if (recovers) {
        assert.match(report.answer,new RegExp(report.question+" evidence"));
        assert.equal(report.model,"one/lead");
      }
    }
    const {ledger} = await readSession(home,workspace,result.sessionId);
    const replays = calls.slice(before).filter(call => questions.includes(call.messages[1]?.content) && call.messages.at(-1).role==="tool");
    assert.equal(replays.length,pinned ? 3 : 5);
    for (const {model,messages} of replays) {
      const assistant = messages.at(-2), callId = assistant.tool_calls[0].id;
      assert.equal(messages.at(-1).tool_call_id,callId);
      assert.ok(!("toolCallModel" in assistant));
      if (model === "two/worker") assert.equal(callId,nativeId);
      else assert.match(callId,/^[a-zA-Z0-9_-]{1,64}$/);
    }
    assert.equal(ledger.filter(entry=>entry.kind==="investigation").length,pinned ? 6 : 8);
    assert.equal(result.cost.calls,calls.length-before);
  }
});

for (const [status, code] of [[400,"context_length_exceeded"],[404,"model_not_found"]]) {
  test("automatic consultation uses a backup after " + code + " and respects a user pin",async t=>{
    const {engine,workspace,calls} = await setup(t,request=>{
      const last=request.messages.at(-1);
      if (!request.tools)
        return request.model==="two/worker" ? Response.json({error:{code}},{status}) : {content:"Reviewed."};
      if (last.role==="tool") return {content:last.content};
      return {tool_calls:[{id:"check",type:"function",function:{name:"consult_model",arguments:JSON.stringify({
        task:"Review this evidence.",...(last.content.includes("reviewer") && {model:"reviewer"}),
      })}}]};
    });
    const auto=await engine.run({workspace,prompt:"Get a review."});
    assert.deepEqual(JSON.parse(auto.text),{model:"one/lead",text:"Reviewed."});
    assert.deepEqual(calls.map(body=>body.model),["one/lead","two/worker","one/lead","one/lead"]);
    const pinned=await engine.run({workspace,prompt:"Get a review using reviewer."});
    assert.ok(pinned.text.includes("HTTP "+status));
    assert.deepEqual(calls.slice(4).map(body=>body.model),["one/lead","two/worker","one/lead"]);
  });
}

test("repeated compaction carries bounded findings from investigators and consultations",async()=>{
  const tool=(name,id)=>({id,type:"function",function:{name,arguments:"{}"}});
  const session={messages:[
    {role:"user",content:"Review the repository."},
    {role:"assistant",content:null,tool_calls:[tool("investigate","a"),tool("consult_model","b"),tool("read_file","c")]},
    {role:"tool",tool_call_id:"a",content:JSON.stringify([
      {question:"Where?",status:"completed",answer:"Alpha at a.js:4"},
      {question:"Why?",status:"completed",answer:"Beta at b.js:9"},
      {question:"When?",status:"failed",error:"HTTP 429"},
    ])},
    {role:"tool",tool_call_id:"b",content:JSON.stringify({model:"reviewer",text:"Gamma at c.js:8 PRIVATE"})},
    {role:"tool",tool_call_id:"c",content:JSON.stringify({model:"reviewer",text:"Unrelated document"})},
  ]};
  const config={models:[{id:"lead"}],compaction:{strategy:"basic",inputTokens:8000}};
  for (let cycle=0;cycle<4;cycle++) {
    for (let i=0;i<80;i++) {
      session.messages.push({role:"user",content:"Continue."},
        {role:"assistant",content:"Progress "+i+" "+"More context. ".repeat(50)});
    }
    assert.ok(await compactContext({config,model:"lead",session,reason:"manual",save:async()=>{},
      clean:text=>text.replaceAll("PRIVATE","[removed]")}));
    const summary=projected(session)[0].content;
    for (const marker of ["Alpha at a.js:4","Beta at b.js:9","HTTP 429","Gamma at c.js:8"])
      assert.ok(summary.includes(marker),"lost "+marker+" in compaction "+(cycle+1));
    assert.doesNotMatch(summary,/PRIVATE|Unrelated document/);
    // Reopen with only the post-compaction journal tail in memory.
    const covered=session.compaction.covered;
    session.messages=session.messages.slice(covered-(session.messageOffset ?? 0));
    session.messageOffset=covered;
    session.compaction=structuredClone(session.compaction);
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

const messagePrompt = "Say these things to different models:\n- say hello to kimi 2.6\n- say good bye to qwen coder\n- say good night to GLM5.3";
const recipients = ["example/kimi-k2.6","example/qwen3-coder-480b","example/glm-5.3"];
function messageModels(config) {
  config.models.push(...recipients.map((id,index)=>({id,displayName:["Kimi K2.6","Qwen3 Coder 480B","GLM-5.3"][index]})));
  config.aliases.exact["Kimi 2.6"] = recipients[0];
}

test("a router dispatches the three addressed greetings to separate pinned subagents",async t=>{
  const {engine,workspace,home,calls} = await setup(t,request=>({content:"Received: "+request.messages.at(-1).content}),messageModels);
  const result = await engine.run({workspace,model:"auto",mode:"act",prompt:messagePrompt});
  assert.deepEqual(calls.map(call=>call.model),[...recipients,"one/lead"]);
  assert.deepEqual(calls.slice(0,3).map(call=>call.messages.at(-1).content),["hello","good bye","good night"]);
  assert.ok(calls.every(call=>!call.tools));
  const session = await readSession(home,workspace,result.sessionId);
  assert.deepEqual(session.ledger.map(row=>row.kind),["consultation","consultation","consultation","completion"]);
  const agents = session.subagentTurns[result.userMessageIndex];
  assert.deepEqual(agents.map(agent=>[agent.model,agent.status]),recipients.map(model=>[model,"completed"]));
  assert.equal(new Set(agents.map(agent=>agent.id)).size,3);
  assert.match(JSON.stringify(calls.at(-1).messages),/Received: good night/);
});

for (const issue of ["unknown","ambiguous","disabled"]) {
  test("an assignment with a recipient that is "+issue+" pauses the whole batch and a catalog ID resumes the assignments",async t=>{
    const {engine,workspace,home,calls} = await setup(t,()=>({content:"Done."}),config=>{
      messageModels(config);
      if (issue==="ambiguous") config.models.push({id:"other/qwen4-coder-70b",displayName:"Qwen4 Coder 70B"});
    });
    const target = issue==="unknown" ? "qwen coder 9.99" : "qwen coder";
    const features = issue==="disabled" ? {disabledModels:[recipients[1]]} : {};
    const first = await engine.run({workspace,model:"auto",prompt:messagePrompt.replace("qwen coder",target),features});
    assert.match(first.text,/Which model.*good bye/);
    if (issue==="ambiguous") assert.ok(first.text.includes(recipients[1]) && first.text.includes("other/qwen4-coder-70b"));
    assert.deepEqual(calls,[]);
    const journal = await readSession(home,workspace,first.sessionId);
    assert.ok(!journal.subagentTurns);
    const replacement = issue==="disabled" ? "two/worker" : recipients[1];
    await engine.run({workspace,sessionId:first.sessionId,model:"auto",prompt:"Use "+replacement,features});
    assert.deepEqual(calls.map(call=>call.model),[recipients[0],replacement,recipients[2],"one/lead"]);
  });
}

test("tool settings, quoted examples and ordinary recipients do not start addressed subagents",async t=>{
  const {engine,workspace,calls} = await setup(t,()=>({content:"OK."}),messageModels);
  const unavailable = await engine.run({workspace,model:"auto",prompt:messagePrompt,toolsEnabled:false});
  assert.match(unavailable.text,/consultations are unavailable/);
  assert.deepEqual(calls,[]);
  for (const prompt of ["Explain the following example:\n"+messagePrompt,"> "+messagePrompt.replaceAll("\n","\n> "),
    "Say hello to the design chat.","Don't say hello to kimi 2.6."]) {
    await engine.run({workspace,model:"auto",prompt});
  }
  assert.deepEqual(calls.map(call=>call.model),Array(4).fill("one/lead"));
});

test("a provider missing a named model records a failed subagent without substituting a backup",async t=>{
  const {engine,workspace,home,calls} = await setup(t,request=> request.model===recipients[1]
    ? Response.json({error:{code:"model_not_found"}},{status:404}) : {content:"Done."},messageModels);
  const result = await engine.run({workspace,model:"auto",prompt:messagePrompt});
  const journal = await readSession(home,workspace,result.sessionId);
  assert.deepEqual(calls.map(call=>call.model),recipients);
  assert.deepEqual(journal.subagentTurns[0].map(agent=>agent.status),["completed","failed","completed"]);
  assert.match(result.text,/Which model should receive “good bye”/);
  await engine.run({workspace,sessionId:result.sessionId,model:"auto",prompt:"two/worker"});
  assert.deepEqual(calls.slice(3).map(call=>call.model),["two/worker","one/lead"]);
});
