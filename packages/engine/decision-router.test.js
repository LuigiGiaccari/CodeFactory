import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { decideRoute, decisionCompletion, validateDecisionRouter } from "./decision-router.js";
import { normalizeProfile } from "./profile.js";
import { selectRoute, withRouterPriorities } from "./router.js";

const roles = {planner:"p",coder:"c",smallWorker:"s",largeWorker:"w",longContext:"l"};
const config = normalizeProfile({version:1,connection:{baseURL:"http://localhost/v1"},defaultProfile:"frontier",
  models:Object.values(roles).map(id => ({id,images:true})),profiles:[{id:"frontier",pool:Object.values(roles),
    decisionRouter:{model:"decision",roles},automaticInputLimits:{s:100000},rules:[{name:"ordinary",prefer:["c"]}]}]});
const request = {profile:"frontier",mode:"ask",decisionPrompt:"Summarize the public interface.",estimatedTokens:2000};
const result = (choice,p) => ({data:{answers:[{type:"choice",name:"route",choice,probabilities:[{value:choice,probability:p}]}]}});
const choose = (req,opts,cfg=config) => decideRoute(cfg,req,selectRoute(cfg,req),opts);

test("accepts only confident in-pool answers, preserving deterministic retries",async () => {
  for (const [choice,p,wanted] of [["planner",.6,"p"],["planner",.59,"c"],["other",1,"c"],["smallWorker","1","c"],["coder",2,"c"]]) {
    const route = await choose(request,{complete:async () => result(choice,p)});
    assert.equal(route.model,wanted);
    assert.deepEqual(new Set(route.candidates),new Set(Object.values(roles)));
  }
  const unusable = [{}, {data:{}}, {data:{answers:[]}}, {data:{answers:[{type:"choice",name:"route",choice:"planner",confidence:.99}]}}];
  for (const answer of unusable) assert.equal((await choose(request,{complete:async () => answer})).model,"c");
});

test("skips decisions for explicit selections, priority, images, deterministic length bands and missing drafts",async () => {
  const noCall = {complete:async () => assert.fail("unexpected decision request")};
  for (const req of [{model:"s",estimatedTokens:125000},{hasImages:true},{estimatedTokens:180000},
      {estimatedTokens:100001,isSubAgent:true},{decisionPrompt:" "},{disabledModels:["decision"]},{failedModels:["decision"]}]) {
    const current = {...request,...req};
    assert.deepEqual(await choose(current,noCall), selectRoute(config,current));
  }
  const preferred = withRouterPriorities(config,{frontier:["p"]});
  assert.equal((await choose(request,noCall,preferred)).model,"p");
  for (const [tokens,offersSmall] of [[99999,true],[100000,true],[100001,false]]) {
    let called = false;
    await choose({...request,estimatedTokens:tokens},{complete:async ({body}) => {
      called = true;
      assert.equal(body.questions[0].choices.some(x=>x.value==="smallWorker"),offersSmall);
      return result("planner",.9);
    }});
    assert.ok(called);
  }
});

test("disabled and failed aliases skip the paid decision call for the main turn and delegated workers",async () => {
  const cfg = {...config,aliases:{exact:{OldSelector:"decision"},prefixes:[{from:"legacy-d",to:"d"}]}};
  let calls = 0;
  const complete = async () => { calls++; return result("planner",.9); };
  for (const isSubAgent of [false,true]) {
    for (const exclusions of [{disabledModels:["oldselector"]},{failedModels:["legacy-decision"]}]) {
      const current = {...request,isSubAgent,...exclusions};
      assert.deepEqual(await choose(current,{complete},cfg),selectRoute(cfg,current));
    }
  }
  assert.equal(calls,0);
});

test("shares in-flight duplicate decisions and respects the per-turn budget, including failures",async () => {
  let count = 0;
  const opts = {cache:new Map(),complete:async () => { count++; return result("planner",.95); }};
  const first = await Promise.all([choose(request,opts),choose(request,opts)]);
  assert.equal(count,1);
  assert.ok(first.every(route => route.model==="p"));
  const offline = {...opts,complete:async () => {count++; throw Object.assign(Error("offline"),{requestStarted:true});}};
  for (const task of ["second","second","third","fourth","fifth"]) {
    assert.equal((await choose({...request,decisionPrompt:task},offline)).model,"c");
  }
  assert.equal(count,4);
  const brokenLedger = {complete:async () => {throw Error("disk full");}};
  await assert.rejects(choose(request,brokenLedger),/disk full/);
  await assert.rejects(choose(request,{...opts,signal:AbortSignal.abort()}),{name:"AbortError"});
});

test("sends a bounded task and capabilities without changing the model prompt",async () => {
  const req = {...request,prompt:"attached-private-document",decisionPrompt:"q".repeat(780)+"\n\nprivate-appendix"};
  const original = structuredClone(req);
  await choose(req,{complete:async ({body}) => {
    const input = JSON.parse(body.input);
    assert.equal(input.task,"q".repeat(600));
    assert.doesNotMatch(JSON.stringify(body),/private-/);
    return result("smallWorker",.95);
  }});
  assert.deepEqual(req,original);
  const group=config.profiles[0];
  for (const bad of [{path:"//example.test/decisions"},{roles:{...roles,coder:"p"}},{model:""}]) {
    assert.throws(()=>validateDecisionRouter({...group,decisionRouter:{...group.decisionRouter,...bad}},new Set(group.pool)),/Invalid profile/);
  }
});

test("a rate-limited service backs off across new turns but keeps earlier usable decisions", async t => {
  const cfg = {...config,connection:{...config.connection}};
  t.mock.timers.enable({apis:["Date"],now:100000});
  let calls = 0;
  const cache = new Map();
  const complete = async () => {
    if (++calls === 2) throw Object.assign(Error("busy"),{status:429,retryAfterMs:2000,requestStarted:true});
    return result("planner",.9);
  };
  assert.equal((await choose(request,{cache,complete},cfg)).model,"p");
  assert.equal((await choose({...request,decisionPrompt:"Another operation"},{cache,complete},cfg)).model,"c");
  assert.equal((await choose(request,{cache,complete},cfg)).model,"p");
  assert.equal((await choose(request,{complete},cfg)).model,"c");
  assert.equal(calls,2);
  t.mock.timers.tick(2001);
  assert.equal((await choose(request,{complete},cfg)).model,"p");
  assert.equal(calls,3);
});

test("decision transport reads same-origin JSON, counts usage and rejects redirects",async t => {
  let seen = [];
  const server = createServer(async (req,res) => {
    seen.push(req.url);
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(JSON.parse(Buffer.concat(chunks)).model,"decision");
    if (req.url.endsWith("/redirect")) { res.writeHead(307,{location:"/unwanted"}); res.end(); return; }
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({...result("planner",.8).data,usage:{prompt_tokens:102,completion_tokens:0,total_tokens:102}}));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>{ server.closeAllConnections(); server.close(resolve); }));
  const opts={connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/api"},body:{model:"decision"},timeoutMs:1000};
  const response = await decisionCompletion({...opts,path:"v1/decisions"});
  assert.deepEqual(response.usage,{inputTokens:102,outputTokens:0,totalTokens:102});
  await assert.rejects(decisionCompletion({...opts,path:"redirect"}),{requestStarted:true});
  assert.deepEqual(seen,["/api/v1/decisions","/api/redirect"]);
});
