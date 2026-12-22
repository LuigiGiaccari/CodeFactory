import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../packages/engine/index.js";
import { readManifest } from "../packages/engine/sessions.js";
import { affordableOutputTokens, requestInspector } from "../packages/engine/request-insights.js";
import fixture from "./conversation-fixture.cjs";

test("the affordable output cap reserves input at the highest applicable cache rate",()=>{
  const budget={currency:"USD",amount:5}, cost={currencies:[{currency:"EUR",total:30},{currency:"USD",total:2}]};
  const pricing={currency:"USD",inputPerMillion:1,outputPerMillion:250000};
  for (const rates of [{cacheReadPerMillion:2000},{cacheWritePerMillion:2000},{inputPerMillion:2000}]) {
    const limit=target=>affordableOutputTokens({...pricing,...rates},budget,cost,1000,target);
    assert.deepEqual(limit(99),{outputTokens:4,minimumCost:2.25});
    assert.deepEqual(limit(2),{outputTokens:2,minimumCost:2.25});
  }
  assert.deepEqual(affordableOutputTokens({...pricing,inputPerMillion:2750},budget,cost,1000,9),{outputTokens:1,minimumCost:3});
  assert.deepEqual(affordableOutputTokens({...pricing,inputPerMillion:2900},budget,cost,1000,9),{outputTokens:0,minimumCost:3.15});
});

test("free output still reserves paid input and unknown or incomparable rates preserve the requested cap",()=>{
  const budget={currency:"USD",amount:1}, cost={currencies:[]}, target=8192;
  const pricing={currency:"USD",inputPerMillion:1000,outputPerMillion:0};
  assert.deepEqual(affordableOutputTokens(pricing,budget,cost,1000,target),{outputTokens:target,minimumCost:1});
  assert.deepEqual(affordableOutputTokens(pricing,budget,cost,1500,target),{outputTokens:0,minimumCost:1.5});
  const free={...pricing,inputPerMillion:0};
  assert.deepEqual(affordableOutputTokens(free,budget,{currencies:[{currency:"USD",total:2}]},1000,target),{outputTokens:target,minimumCost:0});
  for (const modelPrice of [undefined,{...pricing,currency:"EUR"},{currency:"USD",outputPerMillion:2},
    {...pricing,outputPerMillion:undefined},{...pricing,cacheWritePerMillion:-1}])
    assert.deepEqual(affordableOutputTokens(modelPrice,budget,cost,1,target),{outputTokens:target});
  assert.deepEqual(affordableOutputTokens(pricing,null,cost,1000,target),{outputTokens:target});
});

async function setup(t,respond) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-request-insights-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"), home=path.join(tmp,"home"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const profile=fixture.profile(9999);
  profile.models.push({id:"local",priceTier:"free"});
  const privateRule=path.join(tmp,"private.md");
  profile.rules={userFiles:[privateRule]};
  await fs.writeFile(privateRule,"Internal user instruction.");
  await fs.writeFile(path.join(workspace,"AGENTS.md"),"Include project tests.");
  await fs.writeFile(profilePath,JSON.stringify(profile));
  const sent=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    sent.push(request);
    const {message={role:"assistant",content:"Done."},usage} = await respond(request,sent.length);
    return Response.json({choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage});
  });
  const options={home,profilePath};
  return {engine:await createEngine(options),workspace,options,sent};
}

test("summarizing through a selected turn preserves later context, citations and journal",async t=>{
  const {engine,workspace,sent,options}=await setup(t,request=>({message:{role:"assistant",content:"Answer for "+request.messages.at(-1).content}}));
  const run={workspace,model:"sample",toolsEnabled:false};
  const {sessionId}=await engine.run({...run,prompt:"Investigate the old build."});
  const scope={workspace,sessionId};
  await engine.run({...run,sessionId,prompt:"Decision B: preserve  trailing spaces."});
  await engine.run({...run,sessionId,prompt:"Decision C: retain λ."});
  const before=await engine.conversationHistory(scope);
  const original=await readManifest(options.home,workspace,sessionId);
  await assert.rejects(engine.compact({...scope,throughTurn:0}),/existing main conversation turn/);
  const result=await engine.compact({...scope,throughTurn:1});
  assert.ok(result.compacted);
  const compacted=await readManifest(options.home,workspace,sessionId);
  assert.equal(compacted.compaction.covered,2);
  assert.deepEqual(compacted.messages,original.messages);
  assert.deepEqual(compacted.ledger,original.ledger);
  assert.deepEqual(await engine.conversationHistory(scope),before);
  await assert.rejects(engine.compact({...scope,throughTurn:1}),/already covered/);
  await engine.run({...run,sessionId,prompt:"Continue."});
  const wire=sent.at(-1).messages;
  const summary=wire.findIndex(message=>message.content?.startsWith("Earlier conversation summary:"));
  assert.ok(summary>=0);
  assert.deepEqual(wire.slice(summary+1,-1).map(message=>message.content),original.messages.slice(2).map(message=>message.content));
  const {requests}=await engine.requestInsights(scope);
  assert.ok(requests[0].sections.some(section=>section.text.startsWith("Earlier conversation summary:")));
  assert.ok(requests[0].sections.some(section=>section.text==="Decision C: retain λ."));
});

test("a paid selected-turn summary appears in usage snapshots and exports after reopening",async t=>{
  const {workspace,options}=await setup(t,request=>({message:{role:"assistant",content:
    request.messages[0].content.startsWith("Summarize earlier") ? "First turn summarized." : "Acknowledged."},
    usage:{prompt_tokens:7,completion_tokens:2}}));
  const config=JSON.parse(await fs.readFile(options.profilePath,"utf8"));
  config.compaction={strategy:"summary",inputTokens:16000};
  await fs.writeFile(options.profilePath,JSON.stringify(config));
  const engine=await createEngine(options), run={workspace,model:"sample",toolsEnabled:false};
  const {sessionId}=await engine.run({...run,prompt:"Investigate the initial report."});
  await engine.run({...run,sessionId,prompt:"Retain this decision."});
  const notices=[], scope={sessionId,workspace};
  await engine.compact({...scope,throughTurn:1,onUsageChanged:event=>notices.push(event.sessionId)});
  assert.deepEqual(notices,[sessionId]);
  const current=await engine.requestInsights(scope);
  const exported=await (await createEngine(options)).conversationUsageSummary(scope);
  assert.deepEqual(current.inferences,exported.inferences);
  const recorded=(await readManifest(options.home,workspace,sessionId)).ledger.map(call=>call.durationMs);
  assert.ok(recorded.every(ms=>Number.isSafeInteger(ms) && ms>=0));
  assert.deepEqual(exported.inferences.map(call=>call.durationMs),recorded);
  assert.equal(exported.inferences.at(-1).kind,"compaction");
  assert.equal(exported.inferences.at(-1).cost.source,"estimated");
  assert.equal(exported.cost.calls,3);
});

test("the first turn and side questions notify observers after each durable usage update",async t=>{
  const notifications=[], observed=[];
  const {engine,workspace}=await setup(t,async (_request,sequence)=>{
    const snapshot=await engine.requestInsights({workspace,sessionId:notifications.at(-1)});
    observed.push([snapshot.cost.calls,snapshot.inferences.length]);
    return sequence===1 ? {message:{role:"assistant",content:null,tool_calls:[
      {id:"r",type:"function",function:{name:"read_file",arguments:JSON.stringify({path:"AGENTS.md"})}}
    ]},usage:{prompt_tokens:5,completion_tokens:2}} : {usage:{prompt_tokens:7,completion_tokens:3}};
  });
  const onUsageChanged=({sessionId})=>notifications.push(sessionId);
  const {sessionId}=await engine.run({workspace,prompt:"Read the rules",model:"sample",onUsageChanged});
  assert.deepEqual(notifications,[sessionId,sessionId,sessionId]);
  await engine.run({workspace,sessionId,prompt:"What changed?",model:"sample",sideQuestion:true,onUsageChanged});
  assert.deepEqual(notifications,[sessionId,sessionId,sessionId,sessionId,sessionId]);
  assert.deepEqual(observed,[[0,0],[1,1],[2,2]]);
  const snapshot=await engine.requestInsights({workspace,sessionId});
  assert.equal(snapshot.cost.calls,3);
  assert.equal(snapshot.cost.tokens.totalTokens,27);
  assert.deepEqual(snapshot.inferences.map(call=>call.index),[1,2,3]);
});

test("private tool results stay hidden when a provider reuses a tool-call ID",()=>{
  const inspector=requestInspector(), messages=[];
  for (const [name,text] of [["recall_memory","personal note"],["read_file","project file"]]) {
    messages.push({role:"assistant",tool_calls:[{id:"again",function:{name,arguments:"{}"}}]},
      {role:"tool",tool_call_id:"again",content:text});
  }
  inspector.capture("root","id","completion",{model:"fixture",messages},text=>text);
  const sections=inspector.read("root","id")[0].sections;
  assert.deepEqual(sections.filter(item=>item.label.startsWith("tool")).map(item=>item.text),["project file","[private tool result]"]);
});

test("recent previews reflect dispatched requests, remain bounded and scoped, and exclude private data",async t=>{
  const {engine,workspace,sent,options}=await setup(t,()=>({}));
  let sessionId;
  for (const prompt of ["one","two","three","needle password=abc123 "+"x".repeat(9000)]) {
    ({sessionId}=await engine.run({workspace,sessionId,prompt,model:"sample"}));
  }
  const scope={workspace,sessionId};
  const {requests}=await engine.requestInsights(scope);
  assert.equal(requests.length,3);
  assert.equal(requests[0].model,"sample");
  assert.match(JSON.stringify(sent.at(-1)),/Internal user instruction/);
  assert.match(JSON.stringify(requests[0]),/Include project tests/);
  assert.match(JSON.stringify(requests[0]),/needle/);
  assert.doesNotMatch(JSON.stringify(requests),/Internal user instruction|abc123/);
  assert.equal(requests[0].truncated,true);
  assert.ok(requests[0].sections.every(s=>s.text.length<=4000));
  assert.ok(requests.every(r=>r.sections.reduce((sum,s)=>sum+s.text.length,0)<=48000));
  assert.equal((await engine.requestInsights({workspace})).requests.length,0);
  assert.deepEqual((await (await createEngine(options)).requestInsights(scope)).requests,[]);
  assert.doesNotMatch(JSON.stringify(await readManifest(options.home,workspace,sessionId)),/Available tools|Recent model requests/);
});

test("new conversations pause at the default USD 5 and retain an explicit unlimited choice",async t=>{
  const {engine,workspace,sent,options}=await setup(t,()=>({usage:{cost_usd:5}}));
  assert.deepEqual((await engine.requestInsights({workspace})).budget,{currency:"USD",amount:5});
  const first=await engine.run({workspace,prompt:"First call",model:"sample"});
  const scope={workspace,sessionId:first.sessionId};
  assert.deepEqual(first.cost.budget,{currency:"USD",amount:5});
  const reopened=await createEngine(options);
  await assert.rejects(reopened.run({...scope,prompt:"Second call",model:"sample"}),{code:"BUDGET_REACHED"});
  assert.equal(sent.length,1);
  await reopened.setConversationBudget({...scope,budget:null,previousBudget:first.cost.budget});
  const resumed=await engine.run({...scope,prompt:"Continue without a limit",model:"sample"});
  assert.equal(resumed.cost.budget,undefined);
  assert.equal(sent.length,2);
});

test("a conversation threshold pauses the next paid request and explicit approval resumes that same tool turn",async t=>{
  const {engine,workspace,sent,options}=await setup(t,(_request,sequence)=>sequence===1
    ? {message:{role:"assistant",content:null,tool_calls:[{id:"r",type:"function",function:{name:"read_file",arguments:JSON.stringify({path:"AGENTS.md"})}}]},usage:{cost_usd:1.25}}
    : {usage:sequence===2 ? {cost_usd:1} : undefined});
  const {sessionId}=await engine.setConversationBudget({workspace,budget:{currency:"usd",amount:1}});
  const scope={sessionId,workspace};
  const prompts=[];
  const result=await engine.run({...scope,prompt:"Read the rules",model:"sample",approveBudget:proposal=>{
    assert.equal(sent.length,1);
    prompts.push(proposal);
    return true;
  }});
  assert.equal(result.text,"Done.");
  assert.equal(prompts.length,1);
  assert.equal(prompts[0].spent,1.25);
  const reopened=await createEngine(options);
  assert.deepEqual((await reopened.requestInsights(scope)).budget,{amount:2.25,currency:"USD"});
  await assert.rejects(reopened.suggestPrompt({...scope,draft:"Test",model:"sample"}),{code:"BUDGET_REACHED"});
  assert.equal(sent.length,2);
  await assert.rejects(reopened.run({...scope,prompt:"Try again",model:"sample",approveBudget:()=>false}),{code:"BUDGET_REACHED"});
  assert.equal(sent.length,2);
  await reopened.run({...scope,prompt:"Use a free model",model:"local"});
  assert.equal(sent.length,3);
  await assert.rejects(reopened.setConversationBudget({...scope,budget:null,previousBudget:{amount:1,currency:"USD"}}),/changed/);
  await reopened.setConversationBudget({...scope,budget:{currency:"EUR",amount:1}});
  await reopened.run({...scope,prompt:"Other currency",model:"sample"});
  assert.equal(sent.length,4);
  const cost=await reopened.conversationCost({...scope,includeModels:true});
  assert.equal(cost.unknownCalls,2);
  assert.equal(cost.currencies[0].currency,"USD");
  assert.deepEqual(cost.budget,{currency:"EUR",amount:1});
  assert.equal(cost.models.find(row=>row.model==="sample").currencies[0].total,2.25);
  assert.equal(cost.models.find(row=>row.model==="local").unknownCalls,1);
  assert.equal((await reopened.conversationCost(scope)).models,undefined);
  await reopened.setConversationBudget({...scope,budget:null});
  assert.equal((await reopened.requestInsights(scope)).budget,null);
});

test("estimated spend triggers a pause and unpriced calls remain visible",async t=>{
  const {engine,workspace,sent}=await setup(t,(_request,sequence)=>sequence===2
    ? {usage:{prompt_tokens:1000,completion_tokens:500}} : {});
  const {sessionId}=await engine.setConversationBudget({workspace,mode:"ask",budget:{currency:"USD",amount:.002}});
  const scope={workspace,sessionId};
  assert.equal((await engine.sessionState(scope)).mode,"ask");
  await engine.run({...scope,prompt:"Unpriced first call",model:"sample"});
  await engine.run({...scope,prompt:"Estimated second call",model:"sample"});
  let review;
  await assert.rejects(engine.run({...scope,prompt:"Paid call at threshold",model:"sample",approveBudget:proposal=>{
    review=proposal; return false;
  }}),{code:"BUDGET_REACHED"});
  assert.equal(sent.length,2);
  assert.equal(review.spent,.002);
  assert.match(review.display,/estimated/);
  assert.match(review.display,/cost unknown for 1 call/);
});

test("in-flight charges during approval require a fresh threshold review",{timeout:60000},async t=>{
  const slowStarted=Promise.withResolvers(), finishSlow=Promise.withResolvers();
  const call=(name,args)=>({role:"assistant",content:null,tool_calls:[{id:"task",type:"function",function:{name,arguments:JSON.stringify(args)}}]});
  const {engine,workspace,sent}=await setup(t,async request=>{
    const prompt=request.messages.at(-1).content;
    if (prompt==="Inspect") return {message:call("investigate",{questions:["Fast","Slow"],model:"sample"}),usage:{cost_usd:0}};
    if (prompt==="Fast") {
      await slowStarted.promise;
      return {message:call("read_file",{path:"AGENTS.md"}),usage:{cost_usd:1}};
    }
    if (prompt==="Slow") {
      slowStarted.resolve();
      await finishSlow.promise;
      return {usage:{cost_usd:3}};
    }
    throw Error("Unexpected paid request");
  });
  const {sessionId}=await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}});
  const scope={workspace,sessionId}, reviews=[];
  await assert.rejects(engine.run({...scope,prompt:"Inspect",model:"sample",approveBudget:async pause=>{
    reviews.push(pause.next);
    if (reviews.length!==1) return false;
    finishSlow.resolve();
    // Wait until the already-dispatched investigator commits its charge.
    for (let i=0;i<100;i++) {
      if ((await engine.conversationCost(scope)).currencies[0]?.total===4) return true;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw Error("The in-flight charge was not recorded.");
  }}),{code:"BUDGET_REACHED"});
  assert.deepEqual(reviews,[2,6]);
  assert.equal(sent.length,3);
});
