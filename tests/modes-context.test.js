import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";
import { compactContext, projected } from "../packages/engine/context.js";

async function setup(t, respond, compaction) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-mode-context-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"data"), file = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const calls = [];
  const server = http.createServer(async (req,res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    const body = JSON.parse(payload);
    calls.push(body);
    const reply = respond(body);
    res.setHeader("content-type","application/json");
    if (reply.error) { res.writeHead(reply.status || 400).end(JSON.stringify(reply)); return; }
    res.end(JSON.stringify({choices:[{message:reply}],usage:{prompt_tokens:4,completion_tokens:2}}));
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await fs.writeFile(file,JSON.stringify({version:1,defaultProfile:"main",connection:{
    baseURL:"http://127.0.0.1:"+server.address().port,stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}],compaction}));
  return {workspace, home, calls, engine:await createEngine({profilePath:file,home})};
}

test("modes guard tool dispatch, persist the private plan, and execute only an explicitly reviewed plan",async t => {
  const {workspace,engine,calls} = await setup(t,body => {
    const msg = body.messages.at(-1), prompt = msg.content;
    if (msg.role === "tool" || prompt.startsWith("Execute the following reviewed plan.")) return {content:prompt};
    const name = prompt === "command" ? "run_command" : "write_file";
    const args = name === "run_command" ? {command:"node",args:["--version"]} : {path:prompt,content:"# Initial proposal"};
    return {tool_calls:[{id:"id-"+body.messages.length,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
  });
  let approvals = 0;
  const input = {workspace, approveEdit:() => { approvals++; return true; }, approveCommand:() => { approvals++; return true; }};
  const first = await engine.run({...input, prompt:"README.md",mode:"ask"});
  const sessionId = first.sessionId;
  assert.match(first.text,/read-only/);
  assert.ok(!calls[0].tools.some(tool => tool.function.name === "write_file"));
  assert.match((await engine.run({...input,sessionId,prompt:"command"})).text,/read-only/);
  assert.match((await engine.run({...input,sessionId,prompt:"src.js",mode:"plan"})).text,/only Markdown/);
  assert.equal(approvals,0);
  const projectNote = await engine.run({...input,sessionId,prompt:"README.md"});
  assert.equal(await fs.readFile(path.join(workspace,"README.md"),"utf8"),"# Initial proposal");
  assert.equal(projectNote.planPath,null);
  const companion = await engine.run({...input,sessionId,prompt:"plan/implementation.md"});
  assert.equal(companion.planPath,null);
  await assert.rejects(engine.run({...input,sessionId,executePlan:true}),/Save a private Markdown plan/);
  const plan = await engine.run({...input,sessionId,prompt:"PLAN.md"});
  assert.equal(approvals,3);
  assert.equal(plan.mode,"plan");
  assert.equal(await engine.readPlan({workspace,sessionId}),"# Initial proposal");
  assert.deepEqual(await fs.readdir(workspace),["README.md"]);
  assert.equal(await fs.readFile(path.join(path.dirname(plan.planPath),"implementation.md"),"utf8"),"# Initial proposal");
  await fs.writeFile(plan.planPath,"# External edit");
  await assert.rejects(engine.savePlan({workspace,sessionId,text:"stale edit",previousText:"# Initial proposal"}),/changed/);
  assert.equal(await engine.savePlan({workspace,sessionId,text:"# Reviewed changes",previousText:"# External edit"}),"# Reviewed changes");
  const count = calls.length;
  await engine.setMode({workspace,sessionId,mode:"act"});
  assert.equal(calls.length,count);
  assert.equal((await engine.sessionState({workspace,sessionId})).mode,"act");
  const result = await engine.run({...input,sessionId,executePlan:true});
  assert.match(result.text,/# Reviewed changes/);
  assert.doesNotMatch(result.text,/Initial proposal/);
});

test("automatic summaries are counted, survive restart, and leave the full history available", async t => {
  const {workspace, home, engine, calls} = await setup(t,body => {
    if (body.messages[0].role === "system" && body.messages[0].content.startsWith("Summarize earlier"))
      return {content:"Remember the earlier decision."};
    return {content:"Completed the turn."};
  }, {strategy:"summary",inputTokens:1500,threshold:0.9});
  const long = "original detail ".repeat(440);
  const first = await engine.run({workspace,prompt:long,toolsEnabled:false});
  const sessionId = first.sessionId;
  const next = await engine.run({workspace,sessionId,prompt:"Continue.",toolsEnabled:false});
  assert.equal(next.compactionCount,1);
  assert.equal(next.compaction.strategy,"summary");
  assert.ok(next.compaction.beforeTokens > next.compaction.afterTokens);
  assert.ok(!JSON.stringify(calls.at(-1).messages).includes(long));
  assert.ok(JSON.stringify(calls.at(-1).messages).includes("Remember the earlier decision."));
  assert.equal(next.cost.calls,3);
  assert.equal((await readSession(home,workspace,sessionId)).ledger[1].kind,"compaction");
  assert.equal((await engine.conversationHistory({workspace,sessionId}))[0].text,long);
  assert.deepEqual((await engine.sessionState({workspace,sessionId})).compaction,next.compaction);
});

test("context overflow retries once with a smaller projection; failed summaries use basic compaction",async t => {
  let overflow = 0;
  const {workspace,engine} = await setup(t,body => {
    if (body.messages[0].content.startsWith("Summarize earlier")) return {error:{code:"unavailable"},status:503};
    if (body.messages.at(-1).content === "overflow" && overflow++ === 0)
      return {error:{code:"context_length_exceeded",message:"test limit"}};
    return {content:body.messages.at(-1).content === "first observations" ? "earlier investigation ".repeat(120) : "ok"};
  });
  const {sessionId} = await engine.run({workspace,prompt:"first observations"});
  const resumed = await engine.run({workspace,sessionId,prompt:"overflow"});
  assert.equal(overflow,2);
  assert.equal(resumed.compaction.reason,"overflow");
  assert.equal(resumed.compaction.strategy,"basic");
  assert.equal(resumed.cost.calls,3);
  await engine.run({workspace,sessionId,prompt:"later observations ".repeat(50)});
  const manual = await engine.compact({workspace,sessionId});
  assert.equal(manual.compacted,true);
  assert.equal(manual.compaction.strategy,"basic");
  assert.equal(manual.cost.calls,5);
  assert.equal(manual.compactionCount,2);
});

test("a long tool sequence compacts between complete tool cycles and retains the user's request", async () => {
  const session = {messages:[{role:"user",content:"Review these files."}]};
  for (let i=0; i<5; i++) session.messages.push(
    {role:"assistant",tool_calls:[{id:String(i),function:{name:"read_file",arguments:"{}"}}]},
    {role:"tool",tool_call_id:String(i),content:"text ".repeat(500)});
  const transcript = structuredClone(session.messages);
  const config = {models:[{id:"sample"}],compaction:{strategy:"basic",inputTokens:500}};
  assert.ok(await compactContext({config,session,model:"sample",reason:"threshold",save:async()=>{}}));
  const view = projected(session);
  assert.deepEqual(view[1],transcript[0]);
  assert.deepEqual(view.at(-1),transcript.at(-1));
  for (const [i,m] of view.entries()) if (m.role === "tool") assert.equal(view[i-1].tool_calls[0].id,m.tool_call_id);
  assert.deepEqual(session.messages,transcript);
});

test("private memory tool payloads and private tool parse failures stay out of transcripts, summaries, and reports",async t => {
  const marker = "unused-private-memory-fixture";
  const {workspace,engine,home,calls} = await setup(t,body => {
    const last = body.messages.at(-1);
    if (body.messages[0].content.startsWith("Summarize earlier")) return {content:"Earlier workflow."};
    if (last.role === "tool" || last.content === "Continue.") return {content:"Finished."};
    const lookup = last.content === "Find the note.";
    return {tool_calls:[{id:"private-"+body.messages.length,type:"function",
      function:{name:lookup?"recall_memory":"save_memory",arguments:lookup?JSON.stringify({query:marker}):marker}}]};
  });
  await engine.addMemory({workspace,scope:"workspace",text:marker});
  const {sessionId} = await engine.run({workspace,prompt:"Find the note."});
  assert.ok(calls.at(-1).messages.at(-1).content.includes(marker));
  await engine.run({workspace,sessionId,prompt:"Propose a note.",mode:"ask"});
  await engine.run({workspace,sessionId,prompt:"Continue."});
  const manual = await engine.compact({workspace,sessionId});
  assert.equal(manual.compacted,true);
  assert.ok(calls.at(-1).messages[0].content.startsWith("Summarize earlier"));
  assert.ok(!JSON.stringify(calls.at(-1)).includes(marker));
  assert.ok(!JSON.stringify(await readSession(home,workspace,sessionId)).includes(marker));
  const report = await engine.reportConversation({workspace,sessionId,description:"Check the run.",includeTranscript:true});
  assert.ok(!(await fs.readFile(report.path,"utf8")).includes(marker));
});
