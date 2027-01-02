import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { recordOperationFailure, recordProviderFailure } from "../packages/engine/fallback-diagnostics.js";
import { turnDiagnostics } from "../packages/engine/reports.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";

const primary = "fixture-hidden-model-a", backup = "fixture-hidden-model-b";
const text = content=>Response.json({choices:[{message:{role:"assistant",content},finish_reason:"stop"}]});
const unavailable = ()=>Response.json({error:{message:"fixture-hidden-provider-message"}},{status:503});
const outputFormat = {instruction:"Return true.",validationError:value=>value==="true" ? undefined : "Expected true."};

async function setup(t,respond,extra={}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-operation-report-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home=path.join(tmp,"state"),workspace=path.join(tmp,"workspace"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const pool = [primary,backup,"fixture-hidden-reserve"];
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"main",models:pool.map(id=>({id,contextWindow:200000})),
    profiles:[{id:"main",pool,rules:[],...extra}]}));
  const engine=await createEngine({home,profilePath}),calls=[];
  t.mock.method(globalThis,"fetch",async(url,{body})=>{
    assert.equal(new URL(url).hostname,"localhost");
    const request=JSON.parse(body);
    calls.push(request);
    return respond(request,calls.length);
  });
  const run = options=>engine.run({workspace,prompt:"fixture-hidden-user-task",toolsEnabled:false,...options});
  const open = async sessionId => JSON.parse(await fs.readFile(await engine.providerReportPath({workspace,sessionId}),"utf8"));
  return {engine,home,workspace,calls,run,open};
}

test("a failed formatter switches within its route, completes, and saves one local sanitized report",async t=>{
  const f=await setup(t,(_request,call)=>[()=>text("fixture-hidden-unformatted-draft"),unavailable,()=>text("true"),()=>text("clean")][call-1]());
  const result=await f.run({outputFormat});
  assert.equal(result.text,"true");
  assert.deepEqual(f.calls.map(c=>c.model),[primary,primary,backup]);
  const report=await f.open(result.sessionId);
  assert.equal(report.reportId,result.lastProviderReportId);
  assert.equal(report.lastOutcome,"complete");
  assert.equal(report.automaticReason,"provider_failure");
  assert.deepEqual(report.operationFailures.map(e=>[e.operation,e.httpStatus,e.recovery]),[["output-repair",503,"backup_available"]]);
  assert.equal(report.providerFailures,undefined);
  assert.equal(report.cost.failedCalls,1);
  assert.doesNotMatch(JSON.stringify(report),/fixture-hidden|transcript/);
  const reopened=await f.run({sessionId:result.sessionId});
  assert.equal(reopened.lastProviderReportId,result.lastProviderReportId);
  assert.deepEqual(await fs.readdir(path.join(f.home,"reports")),[result.lastProviderReportId+".json"]);
});

test("an explicitly pinned formatter preserves the original draft and never submits it to another model",async t=>{
  const f=await setup(t,(_request,call)=>call===1 ? text("fixture-hidden-unsaved-draft") : unavailable());
  let failure;
  await assert.rejects(f.run({outputFormat,model:primary}),error=>Boolean(failure=error));
  assert.deepEqual(f.calls.map(c=>c.model),[primary,primary]);
  const session=await readSession(f.home,f.workspace,failure.sessionId);
  assert.equal(session.messages.at(-1).content,"fixture-hidden-unsaved-draft");
  const report=await f.open(failure.sessionId);
  assert.equal(report.reportId,failure.lastProviderReportId);
  assert.equal(report.lastOutcome,"failed");
  assert.equal(report.operationFailures[0].recovery,"draft_preserved");
  assert.doesNotMatch(JSON.stringify(report),/fixture-hidden/);
});

test("a successful third provider preserves each distinct upstream failure in the automatic report",async t=>{
  const f=await setup(t,(_request,call)=>{
    const errors=[{code:"rate_limit_exceeded",type:"rate_limit_error"},{code:"service_unavailable",type:"server_error"}];
    return call<=2 ? Response.json({error:{...errors[call-1],message:"fixture-hidden-provider-message"}},
      {status:call===1 ? 429 : 503}) : text("done");
  });
  const result=await f.run({});
  assert.equal(result.text,"done");
  assert.equal(f.calls.length,3);
  const report=await f.open(result.sessionId);
  assert.deepEqual(report.providerFailures.map(e=>[e.responseHttpStatus,e.httpStatus,e.providerDetails.code,e.providerDetails.type,e.fallbackDecision.reason]),[
    [429,429,"rate_limit_exceeded","rate_limit_error","next_candidate"],
    [503,503,"service_unavailable","server_error","next_candidate"],
  ]);
  assert.equal(report.lastFailedCompletion.httpStatus,503);
  assert.doesNotMatch(JSON.stringify(report),/fixture-hidden/);
});

test("usage retains fallback decisions when a failed call closes a ledger segment",async t=>{
  const f=await setup(t,(_request,call)=>call%2 ? unavailable() : text("done"));
  const expected={reason:"next_candidate",remainingCandidates:2};
  for (const index of [127,128,129,256]) {
    const sessionId=await withSession(f.home,f.workspace,undefined,async(session,_root,save)=>{
      session.ledger=Array.from({length:index-1},()=>({model:primary,kind:"completion",status:"success"}));
      await save();
      return session.sessionId;
    });
    const scope={workspace:f.workspace,sessionId};
    assert.equal((await f.run({sessionId})).text,"done");
    const manifest=await readManifest(f.home,f.workspace,sessionId);
    assert.equal(manifest.ledgerCheckpoint.count,Math.floor((index+1)/128)*128);
    assert.equal(manifest.ledgerCheckpoint.costs.failedCalls,index===129 ? 0 : 1);
    const page=await f.engine.requestInsights({...scope,before:index,failures:true});
    assert.deepEqual(page.inferences.map(call=>[call.index,call.failure.fallbackDecision]),[[index,expected]]);
    const summary=await f.engine.conversationUsageSummary(scope);
    assert.deepEqual(summary.inferences[index-1].failure.fallbackDecision,expected);
    assert.equal(summary.cost.calls,index+1);
    assert.equal(summary.cost.failedCalls,1);
    assert.equal(summary.inferences[index].failure,undefined);
  }
});

test("earlier attempts retain a safe finish reason and constrain imported upstream details",()=>{
  const turn={}, decision={reason:"next_candidate",remainingCandidates:2};
  recordProviderFailure(turn,{name:"ProviderError",providerFinishReason:"length",status:429,responseHttpStatus:200,
    providerDetails:{code:"rate_limit_exceeded",type:"fixture-secret",message:"fixture-secret"}},decision);
  turn.providerFailures.push({finishReason:"fixture-secret",httpStatus:700,providerDetails:{code:"fixture-secret"},fallbackDecision:decision});
  const attempts=turnDiagnostics({outcome:"complete",restartTurns:[turn]}).providerFailures;
  assert.deepEqual(attempts[0],{finishReason:"length",httpStatus:429,responseHttpStatus:200,providerDetails:{code:"rate_limit_exceeded"},fallbackDecision:decision});
  assert.deepEqual(attempts[1],{finishReason:"other",fallbackDecision:decision});
});

test("a failed optional classifier uses deterministic routing and records its operation on a successful turn",async t=>{
  const classifier={enabled:true,model:backup,timeoutMs:1000,maxChars:400,
    categories:{routine:"Short tasks",complex:"Detailed tasks"},modes:["act"]};
  const rules=["routine","complex"].map(category=>({name:category,category,prefer:[primary]}));
  const f=await setup(t,(_request,call)=>call===1 ? unavailable() : text("done"),{classifier,rules});
  const result=await f.run({});
  assert.equal(result.text,"done");
  const report=await f.open(result.sessionId);
  assert.deepEqual(report.operationFailures.map(e=>[e.operation,e.recovery]),[["classification","deterministic_route"]]);
});

test("a standalone suggestion saves its failure separately and preserves the successful main turn",async t=>{
  const f=await setup(t,(_request,call)=>call === 2 ? unavailable() : text("done"));
  const main=await f.run({});
  const suggestion=await f.engine.suggestPrompt({workspace:f.workspace,sessionId:main.sessionId,draft:"fixture-hidden-draft"});
  assert.equal(suggestion.suggestion,"done");
  const {inferences}=await f.engine.requestInsights({workspace:f.workspace,sessionId:main.sessionId});
  const failed=inferences.find(call=>call.status==="failed");
  assert.equal(failed.kind,"suggestion");
  assert.equal(failed.failure.httpStatus,503);
  assert.equal(failed.failure.transportReason,"http_error");
  assert.equal(failed.failure.retryable,true);
  assert.equal(failed.failureSummary,"HTTP 503");
  assert.doesNotMatch(JSON.stringify(failed),/fixture-hidden-(provider-message|draft)/);
  assert.equal(inferences.at(-1).failure,undefined);
  assert.equal(inferences.at(-1).failureSummary,undefined);
  const report=await f.open(main.sessionId);
  assert.equal(report.operationScope,"standalone");
  assert.deepEqual(report.operationFailures.map(e=>[e.operation,e.httpStatus,e.recovery]),[["suggestion",503,"backup_available"]]);
  assert.equal(report.providerFinishReasons,undefined);
  const session=await readSession(f.home,f.workspace,main.sessionId);
  assert.equal(session.outcome,"complete");
  assert.equal(session.restartTurns[0].providerReportId,undefined);
  assert.doesNotMatch(JSON.stringify(report),/fixture-hidden|transcript/);
});

test("a report I/O failure leaves a completed turn usable and never retries a provider call",async t=>{
  const f=await setup(t,(_request,call)=>call===1 ? unavailable() : text("done"));
  await fs.mkdir(f.home,{recursive:true});
  await fs.writeFile(path.join(f.home,"reports"),"fixture");
  const result=await f.run({});
  assert.equal(result.text,"done");
  assert.equal(result.providerReportUnavailable,true);
  assert.equal(f.calls.length,2);
  assert.equal((await readSession(f.home,f.workspace,result.sessionId)).outcome,"complete");
});

test("a recovered side question publishes its own receipt without changing the prior main turn",async t=>{
  const f=await setup(t,(_request,call)=>call===2 ? unavailable() : text("done"));
  const main=await f.run({});
  const side=await f.run({sessionId:main.sessionId,sideQuestion:true});
  const report=await f.open(main.sessionId);
  assert.equal(report.reportId,side.lastProviderReportId);
  assert.equal(report.lastOutcome,"complete");
  assert.equal(report.mode,"ask");
  assert.equal(report.providerFailures.length,1);
  const parent=await readSession(f.home,f.workspace,main.sessionId);
  assert.equal(parent.restartTurns.length,1);
  assert.equal(parent.restartTurns[0].providerFailures,undefined);
  assert.equal(parent.messages.at(-1).sideQuestion,true);
});

test("a primary refusal preserves the structured output contract and is never reformatted",async t=>{
  const f=await setup(t,()=>Response.json({choices:[{message:{role:"assistant",refusal:"Declined."},finish_reason:"stop"}]}));
  let failure;
  await assert.rejects(f.run({outputFormat}),error=>{
    failure=error;
    return error.code==="OUTPUT_SCHEMA_INVALID" && error.receivedRefusal;
  });
  assert.equal(f.calls.length,1);
  const report=await f.open(failure.sessionId);
  assert.equal(report.providerFailures[0].fallbackDecision.reason,"non_retryable");
  assert.equal((await readSession(f.home,f.workspace,failure.sessionId)).messages.at(-1).content,"Declined.");
});

test("a refused formatter does not submit its response to a backup",async t=>{
  const f=await setup(t,(_request,call)=>call===1 ? text("fixture-hidden-unformatted") :
    Response.json({choices:[{message:{role:"assistant",refusal:"fixture-hidden-refusal"},finish_reason:"stop"}]}));
  let failure;
  await assert.rejects(f.run({outputFormat}),error=>Boolean(failure=error));
  assert.deepEqual(f.calls.map(c=>c.model),[primary,primary]);
  const report=await f.open(failure.sessionId);
  assert.equal(report.operationFailures[0].recovery,"draft_preserved");
  assert.doesNotMatch(JSON.stringify(report),/fixture-hidden/);
});

test("opening an automatic report rejects an imported reference to another conversation",async t=>{
  const f=await setup(t,(_request,call)=>call===1 ? unavailable() : text("done"));
  const original=await f.run({});
  const other=await f.run({});
  await withSession(f.home,f.workspace,other.sessionId,async(session,_root,save)=>{
    session.lastProviderReportId=original.lastProviderReportId;
    await save();
  });
  await assert.rejects(f.engine.providerReportPath({workspace:f.workspace,sessionId:other.sessionId}),/belong/);
});

test("imported auxiliary history is bounded and retains only approved operations, decisions and transport details",()=>{
  const turn={}, raw={type:"provider",transportReason:"timeout",responseHttpStatus:200,message:"fixture-secret",id:"fixture-secret"};
  for(let i=0;i<18;i++) recordOperationFailure(turn,"compaction",raw,"local_summary");
  turn.operationFailures.push({...raw,operation:"fixture-secret",recovery:"fixture-secret"}, {...raw,operation:"suggestion",recovery:"fixture-secret"});
  const diagnostics=turnDiagnostics({outcome:"complete",restartTurns:[turn]});
  assert.equal(diagnostics.earlierOperationFailuresOmitted,true);
  assert.ok(diagnostics.operationFailures.length<=16);
  assert.deepEqual(diagnostics.operationFailures.at(-1),{operation:"suggestion",type:"provider",transportReason:"timeout",responseHttpStatus:200});
  assert.doesNotMatch(JSON.stringify(diagnostics),/fixture-secret/);
});
