import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, withSession } from "../packages/engine/sessions.js";
import { normalizeProfile } from "../packages/engine/profile.js";

async function fixture(t, respond, settings={}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-input-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(tmp,"home"), workspace = path.join(tmp,"repo"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}],...settings}));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    const request = JSON.parse(body);
    calls.push(request);
    return Response.json({choices:[{message:respond(request,calls.length)}],usage:{prompt_tokens:11,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,calls};
}

test("the last approved tool round is reported and saved, including with a longer coding profile",async t=>{
  for (const limit of [12,16]) await t.test("round limit "+limit,async t=>{
    const {engine,workspace,home,calls}=await fixture(t,(request,n)=>{
      if (request.tools) return {tool_calls:[{id:"read-"+n,type:"function",function:{
        name:"read_file",arguments:JSON.stringify({path:"example.txt",startLine:n,endLine:n}),
      }}]};
      const last=request.messages.at(-1);
      return {content:"Observed "+last.content.trim()};
    },limit===12 ? {} : {maxToolRounds:limit});
    const rows=Array.from({length:limit},(_,i)=>"result "+(i+1));
    await fs.writeFile(path.join(workspace,"example.txt"),rows.join("\n"));
    let approvals=0;
    const result=await engine.run({workspace,prompt:"Read each line and report the last observation.",
      actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},approveRead:()=>{approvals++;return true;}});
    assert.equal(approvals,limit);
    assert.equal(calls.length,limit+1);
    assert.equal(calls.at(-1).tools,undefined);
    assert.match(result.text,new RegExp("result "+limit+"$"));
    const saved=await readManifest(home,workspace,result.sessionId);
    assert.equal(saved.outcome,"complete");
    assert.equal(saved.messages.at(-1).content,result.text);
    assert.equal(result.cost.calls,calls.length);
  });
});

test("turn-specific output instructions follow the reusable system prefix, including the final tool-free round",async t=>{
  for (const promptCache of [undefined,"content-blocks"]) await t.test(promptCache ?? "ordinary",async t=>{
    const {engine,workspace,calls}=await fixture(t,(_request,n)=>n===1
      ? {tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'}}]}
      : {content:"Done."},{maxToolRounds:1,models:[{id:"sample",promptCache}]});
    await fs.writeFile(path.join(workspace,"AGENTS.md"),"Keep the default return type.");
    await fs.writeFile(path.join(workspace,"note.txt"),"Observation");
    const run=(responseDetail,instruction,sessionId)=>engine.run({workspace,sessionId,mode:"ask",prompt:"Read the note.",
      responseDetail,outputFormat:{instruction,validationError:()=>undefined}});
    const {sessionId}=await run("compact","Output format A");
    await run("detailed","Output format B",sessionId);
    assert.deepEqual(calls.map(call=>!!call.tools),[true,false,true]);
    assert.deepEqual(calls[0].tools,calls[2].tools);
    for (const call of calls) {
      assert.equal(call.messages[0].role,"system");
      assert.equal(call.messages.filter(m=>m.role==="system").length,1);
      assert.ok(!("systemSuffix" in call));
    }
    const [opening,final,other]=calls.map(call=>call.messages[0].content);
    assert.deepEqual(opening,final);
    if (promptCache) {
      assert.deepEqual(opening[0],other[0]);
      assert.match(opening[0].text,/read-only inspection/);
      assert.match(opening[0].text,/Keep the default return type/);
      assert.deepEqual(opening[0].cache_control,{type:"ephemeral"});
      assert.match(opening[1].text,/Answer concisely[\s\S]*Output format A/);
      assert.match(other[1].text,/detailed answer[\s\S]*Output format B/);
      assert.ok(!opening[1].cache_control);
      for (const call of calls) assert.ok(JSON.stringify(call).split('"cache_control"').length-1<=3);
    } else {
      const stable=opening.split("\n\nAnswer concisely.")[0];
      assert.match(stable,/read-only inspection/);
      assert.match(stable,/Keep the default return type/);
      assert.ok(other.startsWith(stable+"\n\nGive a detailed answer"));
      assert.ok(opening.endsWith("Output format A") && other.endsWith("Output format B"));
    }
  });
});

test("a tool-free turn with only output instructions marks the user history and leaves those instructions unmarked",async t=>{
  const {engine,workspace,calls}=await fixture(t,()=>({content:"Done."}),{models:[{id:"sample",promptCache:"content-blocks"}]});
  const options={workspace,mode:"act",toolsEnabled:false,responseDetail:"compact"};
  const {sessionId}=await engine.run({...options,prompt:"First question."});
  await engine.run({...options,sessionId,prompt:"Second question."});
  const marked=text=>[{type:"text",text,cache_control:{type:"ephemeral"}}];
  for (const {messages} of calls) {
    assert.equal(messages[0].role,"system");
    assert.match(messages[0].content,/^Answer concisely/);
    assert.deepEqual(messages[1].content,marked("First question."));
  }
  assert.deepEqual(calls[1].messages.at(-1).content,marked("Second question."));
});

test("steering during the final report stays tool-free and a later user turn gets a fresh allowance",async t=>{
  let pending=[];
  const {engine,workspace,calls}=await fixture(t,(request,n)=>{
    if (n===1) return {tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'}}]};
    if (n===2) pending=[{id:"update",text:"Also mention the source."}];
    return {content:n===3 ? "The source was note.txt." : "Finished."};
  },{maxToolRounds:1});
  await fs.writeFile(path.join(workspace,"note.txt"),"Found.");
  const result=await engine.run({workspace,prompt:"Read the note.",steering:{pending:()=>pending,received(){pending=[];}}});
  assert.equal(result.text,"The source was note.txt.");
  assert.deepEqual(calls.map(request=>!!request.tools),[true,false,false]);
  assert.equal(calls[2].messages.at(-1).content,"Also mention the source.");
  await engine.run({workspace,sessionId:result.sessionId,prompt:"Continue."});
  assert.ok(calls[3].tools);
});

test("profiles bound the maximum tool rounds to whole numbers",()=>{
  const raw={version:1,connection:{baseURL:"http://localhost"},models:[{id:"sample"}],
    profiles:[{id:"main",pool:["sample"],rules:[]}],defaultProfile:"main"};
  for (const value of [0,65,1.5,"12",null]) assert.throws(()=>normalizeProfile({...raw,maxToolRounds:value}),/maxToolRounds/);
  for (const value of [1,64]) assert.equal(normalizeProfile({...raw,maxToolRounds:value}).maxToolRounds,value);
});

test("the handoff respects a declined spending increase and rejects extra tool calls",async t=>{
  for (const budgeted of [true,false]) await t.test(budgeted ? "spending limit" : "tool limit",async t=>{
    const {engine,workspace,calls}=await fixture(t,(_request,n)=>{
      const name=n===1 ? "read_file" : "write_file";
      const args=n===1 ? {path:"existing.txt"} : {path:"extra.txt",content:"unapproved"};
      return {tool_calls:[{id:"call-"+n,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
    },{maxToolRounds:1,models:[{id:"sample",pricing:{currency:"USD",inputPerMillion:100000,outputPerMillion:0}}]});
    await fs.writeFile(path.join(workspace,"existing.txt"),"observed");
    const scope=budgeted ? await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}}) : {};
    let budgetPrompts=0,editPrompts=0;
    await assert.rejects(engine.run({workspace,sessionId:scope.sessionId,prompt:"Read the file.",
      approveBudget:()=>{budgetPrompts++;return false;},approveEdit:()=>{editPrompts++;return true;}}),
      budgeted ? {code:"BUDGET_REACHED"} : /unsupported tool use/);
    assert.equal(budgetPrompts,budgeted ? 1 : 0);
    assert.equal(calls.length,budgeted ? 1 : 2);
    assert.equal(editPrompts,0);
    await assert.rejects(fs.access(path.join(workspace,"extra.txt")),{code:"ENOENT"});
  });
});

test("side answers use the saved context and read tools; later prompts and summaries omit the entire exchange",async t => {
  const {engine,workspace,home,calls} = await fixture(t,(request,n) => {
    if (n===2) {
      assert.match(JSON.stringify(request.messages),/Main goal/);
      assert.ok(request.tools.some(tool=>tool.function.name==="read_file"));
      assert.ok(!request.tools.some(tool=>["write_file","save_memory","investigate","web_search"].includes(tool.function.name)));
      return {tool_calls:[{id:"denied",type:"function",function:{name:"write_file",arguments:JSON.stringify({path:"bad",content:"bad"})}}]};
    }
    if (n===3) {
      assert.match(request.messages.at(-1).content,/read-only/);
      return {content:"side-only reply"};
    }
    return {content:"Main response "+n};
  });
  const {sessionId} = await engine.run({workspace,prompt:"Main goal",mode:"act"});
  const side = await engine.run({workspace,sessionId,prompt:"side-only question",sideQuestion:true,
    approveEdit:()=>{throw Error("Side questions must never request edit approval");}});
  assert.equal(side.text,"side-only reply");
  assert.equal((await engine.sessionState({workspace,sessionId})).mode,"act");
  const entries = (await engine.conversationPage({workspace,sessionId})).entries;
  assert.deepEqual(entries.filter(row=>row.sideQuestion).map(row=>row.text),["side-only question","side-only reply"]);
  await assert.rejects(fs.access(path.join(workspace,"bad")),{code:"ENOENT"});
  await engine.run({workspace,sessionId,prompt:"Resume the goal"});
  await engine.compact({workspace,sessionId});
  await engine.run({workspace,sessionId,prompt:"Next step"});
  assert.doesNotMatch(JSON.stringify(calls.slice(3)),/side-only|Side questions allow/);
  assert.equal((await readManifest(home,workspace,sessionId)).ledger.length,calls.length);
});

test("side-question attachment receipts retain their parent index across repeated side exchanges",async t=>{
  const {engine,workspace} = await fixture(t,()=>({content:"Answer."}));
  const {sessionId} = await engine.run({workspace,prompt:"Start."});
  const session={workspace,sessionId};
  await engine.run({...session,prompt:"First aside.",sideQuestion:true});
  await fs.writeFile(path.join(workspace,"sample.txt"),"Attached text.");
  const selection=await engine.readSelection(workspace,"sample.txt",1,1);
  let receipt;
  const result=await engine.run({...session,prompt:"Second aside.",sideQuestion:true,attachments:[selection],
    onAttachmentReceipt:event=>{receipt=event;}});
  const {entries}=await engine.conversationPage(session);
  const attached=entries.find(entry=>entry.text.startsWith("Second aside."));
  assert.equal(attached.index,4);
  assert.equal(result.userMessageIndex,attached.index);
  assert.deepEqual((await engine.restartPoints({...session,includeIndices:true})).map(point=>point.index),[0]);
  assert.deepEqual(receipt,{index:attached.index,text:attached.text,attachments:attached.attachments});
  assert.equal(attached.attachments.promptLength,"Second aside.".length);
});

test("successive side questions keep their transcript positions and attachment receipts across reload", async t => {
  const {engine,workspace} = await fixture(t,()=>({content:"Answer"}));
  const first = await engine.run({workspace,prompt:"Main request"});
  const context = {workspace,sessionId:first.sessionId};
  const side = await engine.run({...context,prompt:"First question",sideQuestion:true});
  let receipt;
  const other = await engine.run({...context,prompt:"Second question",sideQuestion:true,
    attachments:[{name:"notes.txt",text:"A note"}],onAttachmentReceipt:entry=>{ receipt=entry; }});
  const last = await engine.run({...context,prompt:"Continue"});
  assert.deepEqual([first,side,other,last].map(row=>[row.userMessageIndex,row.replyIndex]),[[0,1],[2,3],[4,5],[6,7]]);
  assert.equal(receipt.index,4);
  const {entries} = await engine.conversationPage(context);
  assert.deepEqual(entries[4],{role:"user",sideQuestion:true,...receipt});
  assert.deepEqual((await engine.restartPoints({...context,includeIndices:true})).map(row=>row.index),[0,6]);
});

test("steering suppresses tools proposed before a correction, persists the correction and continues the same turn",async t => {
  let pending = [];
  const {engine,workspace,home,calls} = await fixture(t,(_request,n) => {
    if (n===1) {
      pending = [{id:"1",text:"Keep the file unchanged"}];
      return {tool_calls:[{id:"old",type:"function",function:{name:"write_file",arguments:JSON.stringify({path:"old",content:"bad"})}}]};
    }
    if (n===2) pending = [{id:"2",text:"Also mention the test"}];
    return {content:n===2 ? "File untouched." : "Test reported."};
  });
  const acknowledgements = [];
  const result = await engine.run({workspace,prompt:"Inspect the file",steering:{
    pending:()=>pending.slice(),received(items){acknowledgements.push(...items);pending=[];}
  },approveEdit:()=>{throw Error("The stale tool must be skipped");}});
  assert.equal(result.text,"Test reported.");
  assert.equal(calls.length,3);
  assert.match(calls[1].messages.at(-2).content,/Skipped/);
  assert.deepEqual(calls[1].messages.at(-1),{role:"user",content:"Keep the file unchanged"});
  assert.equal(calls[2].messages.at(-1).content,"Also mention the test");
  assert.equal(acknowledgements.length,2);
  await assert.rejects(fs.access(path.join(workspace,"old")),{code:"ENOENT"});
  const context = {workspace,sessionId:result.sessionId};
  const corrections = async () => (await engine.conversationPage({...context,before:7})).entries
    .filter(row=>row.steering).map(row=>row.text);
  assert.deepEqual(await corrections(),["Keep the file unchanged","Also mention the test"]);
  await withSession(home,workspace,result.sessionId,async (session,_root,save) => {
    session.messages.push(...Array.from({length:128},()=>({role:"assistant",content:"Later response"})));
    await save();
  });
  assert.ok((await readManifest(home,workspace,result.sessionId)).historyParts.messages.length);
  assert.deepEqual(await corrections(),["Keep the file unchanged","Also mention the test"]);
  const points=await engine.restartPoints({...context,includeIndices:true});
  assert.deepEqual(points.map(point=>point.index),[result.userMessageIndex]);
});
