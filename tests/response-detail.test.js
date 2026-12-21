import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { accumulateCosts, summarizeCosts } from "../packages/engine/accounting.js";

test("response detail persists, applies to the actual model and preserves default request contents",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-detail-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"data"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"deep",contextWindow:32000,maxOutputTokens:2000,
      reasoning:{levels:["low","high"]}},{id:"plain"}],profiles:[{id:"default",pool:["deep","plain"],rules:[]}]}));
  const options={home,profilePath}, engine=await createEngine(options), calls=[];
  t.mock.method(globalThis,"fetch",async(_url,{body}) => {
    calls.push(JSON.parse(body));
    return Response.json({choices:[{message:{content:"Ready."}}]});
  });
  assert.equal(await engine.responseDetail({workspace}),"compact");
  await engine.responseDetail({workspace,value:"default"});
  assert.equal(await (await createEngine(options)).responseDetail({workspace}),"default");
  await engine.responseDetail({workspace,value:"compact"});
  assert.equal(await (await createEngine(options)).responseDetail({workspace}),"compact");
  await assert.rejects(engine.responseDetail({workspace,value:"invalid"}),/Choose Compact/);
  const request={workspace,prompt:"Summarize the changes.",toolsEnabled:false};
  for (const [responseDetail,model,effort,instruction] of [
    ["compact","deep","low","Answer concisely."],["detailed","deep","high","Give a detailed answer"],
    ["compact","plain",undefined,"Answer concisely."],["default","deep",undefined,null]]) {
    const result=await engine.run({...request,model,responseDetail});
    const body=calls.at(-1);
    assert.equal(body.reasoning_effort,effort);
    const system=body.messages.filter(item=>item.role === "system").map(item=>item.content).join("\n");
    if (instruction) assert.ok(system.includes(instruction));
    else assert.doesNotMatch(system,/Answer concisely|Give a detailed answer/);
    const before=calls.length;
    const idle=await engine.estimateContext({...request,model,contextOnly:true,prompt:"",sessionId:result.sessionId});
    assert.ok(idle.estimatedTokens > 0);
    assert.equal(calls.length,before);
    if (model === "deep") assert.equal(idle.inputLimit,30000);
  }
});

test("cache efficiency uses paired counters across archived and current calls",() => {
  const archive=accumulateCosts([{usage:{inputTokens:80,cachedInputTokens:60}},{usage:{inputTokens:500}}]);
  const result=summarizeCosts([{usage:{inputTokens:20,cachedInputTokens:0}},{usage:{cachedInputTokens:12}}],archive);
  assert.deepEqual(result.cacheSample,{calls:2,input:100,hits:60});
  delete archive.cacheSample;
  assert.deepEqual(summarizeCosts([{usage:{inputTokens:20,cachedInputTokens:2}}],archive).cacheSample,
    {calls:1,input:20,hits:2});
});
