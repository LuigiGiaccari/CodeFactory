import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";

async function setup(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-router-settings-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace = path.join(tmp,"workspace"), home = path.join(tmp,"data");
  await fs.mkdir(workspace);
  const profilePath = path.join(workspace,"profile.json");
  const raw = {version:1,connection:{baseURL:"http://localhost",stream:false},defaultProfile:"main",
    models:[{id:"fast",maxInputTokens:5000},{id:"vision",images:true},{id:"other"}],
    profiles:[
      {id:"main",displayName:"Task review",modelId:"auto/main",sticky:true,pool:["vision","fast","other"],rules:[
        {name:"plan",match:{mode:"plan"},prefer:["vision"]},{name:"default",prefer:["fast","fast"]}]},
      {id:"alternate",pool:["vision","other"],rules:[]},
    ]};
  const bytes = JSON.stringify(raw,null,2);
  await fs.writeFile(profilePath,bytes);
  const open = (file=profilePath) => createEngine({profilePath:file,home});
  return {workspace,open,profilePath,bytes,raw,first:await open(),second:await open()};
}

test("suggestion model preferences survive restart, retain the chat model, and preserve the true source on reopen",async t=>{
  const {workspace,open,profilePath,raw}=await setup(t);
  raw.models.push({id:"outside-preset"});
  raw.suggestions={model:"other"};
  await fs.writeFile(profilePath,JSON.stringify(raw));
  const first=await open(),second=await open(),calls=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    calls.push(request.model);
    const content=request.messages[0].content.startsWith("Suggest a single short next message") ?
      JSON.stringify({suggestion:"Check the second sample row."}) : "The second row still needs validation.";
    return Response.json({choices:[{message:{content}}],usage:{prompt_tokens:20,completion_tokens:10}});
  });
  const chat={workspace,model:"fast"}, turn=await first.run({...chat,prompt:"Validate the rows."});
  const input={...chat,sessionId:turn.sessionId,followup:true,expectedReplyIndex:turn.replyIndex};
  assert.equal((await first.suggestPrompt(input)).model,"other");
  await first.suggestionModel({workspace,model:"outside-preset",previousModel:""});
  assert.equal(await (await open()).suggestionModel({workspace}),"outside-preset");
  assert.equal((await second.suggestPrompt(input)).model,"other");
  assert.equal(calls.length,2,"Reopening must not charge again or relabel an old suggestion");
  const result=await second.suggestPrompt({...input,regenerate:true});
  assert.equal(result.model,"outside-preset");
  assert.equal(result.cost.calls,3);
  assert.equal((await first.savedFollowup({...input,replyIndex:turn.replyIndex})).model,"outside-preset");
  await first.run({...chat,sessionId:turn.sessionId,prompt:"Continue validating."});
  assert.deepEqual(calls,["fast","other","outside-preset","fast"]);
  await assert.rejects(first.suggestionModel({workspace,model:"other",previousModel:""}),/changed/);
  await assert.rejects(first.suggestionModel({workspace,model:"missing",previousModel:"outside-preset"}),/available/);
  await first.suggestionModel({workspace,model:"",previousModel:"outside-preset"});
  assert.equal(await second.suggestionModel({workspace}),"");
});

test("the selected routing preset survives restart, stays with its provider, and can be replaced after removal",async t=>{
  const {workspace,open,profilePath,raw,first,second} = await setup(t);
  assert.equal(await first.routingPreset({workspace}),"");
  await first.routingPreset({workspace,preset:"alternate",previousPreset:""});
  assert.equal(await (await open()).routingPreset({workspace}),"alternate");
  await assert.rejects(second.routingPreset({workspace,preset:"main",previousPreset:""}),/changed/);
  const other = path.join(workspace,"other.json");
  await fs.copyFile(profilePath,other);
  assert.equal(await (await open(other)).routingPreset({workspace}),"");
  raw.profiles.pop();
  await fs.writeFile(profilePath,JSON.stringify(raw));
  const reopened = await open();
  assert.equal(await reopened.routingPreset({workspace}),"alternate");
  await assert.rejects(reopened.routingPreset({workspace,preset:"alternate",previousPreset:"alternate"}),/available/);
  await reopened.routingPreset({workspace,preset:"",previousPreset:"alternate"});
  assert.equal(await (await open()).routingPreset({workspace}),"");
});

test("router priorities are scoped by preset and provider profile, merge concurrent updates, and reset to rules",async t=>{
  const {workspace,open,profilePath,bytes,raw,first,second} = await setup(t);
  const initial = await first.routerSettings({workspace});
  assert.deepEqual(first.presets(),["main","alternate"]);
  assert.deepEqual(first.presetLabels(),{main:"Task review"});
  assert.equal(initial.profiles[0].modelId,"auto/main");
  assert.deepEqual(initial.profiles.map(p => [p.defaultOrder,p.priority]),[[["fast"],[]],[["vision","other"],[]]]);
  const edit = {profile:"main",workspace,priority:["other","fast"],previousPriority:[]};
  await Promise.all([first.saveRouterPriority(edit),
    second.saveRouterPriority({...edit,profile:"alternate",priority:["other"]})]);
  assert.deepEqual((await second.routerSettings({workspace})).profiles.map(p => p.priority),[["other","fast"],["other"]]);
  const newer = await open();
  for (const engine of [second,newer]) {
    assert.deepEqual(engine.route({model:"auto/main",mode:"plan",stickyModelId:"vision"}).candidates,["other","fast","vision"]);
    assert.deepEqual(engine.route({profile:"main",model:"vision"}).candidates,["vision"]);
    assert.deepEqual(engine.route({hasImages:true}).candidates,["vision"]);
    assert.equal(engine.canRouteImages({model:"fast"}),false);
    assert.equal(engine.canRouteImages({model:"auto/main"}),true);
    assert.deepEqual(engine.route({failedModels:["other"],estimatedTokens:5500}).candidates,["vision"]);
  }
  await assert.rejects(second.saveRouterPriority(edit),/changed/);
  for (const priority of [["fast"],["vision","vision"]]) {
    await assert.rejects(first.saveRouterPriority({...edit,profile:"alternate",previousPriority:["other"],priority}),/once from this routing preset/);
  }
  const otherFile = path.join(workspace,"other-profile.json");
  await fs.copyFile(profilePath,otherFile);
  assert.deepEqual((await (await open(otherFile)).routerSettings({workspace})).profiles[0].priority,[]);
  assert.equal(await fs.readFile(profilePath,"utf8"),bytes);
  await first.saveRouterPriority({...edit,priority:[],previousPriority:["other","fast"]});
  assert.deepEqual(second.route({mode:"plan"}).candidates,["vision","fast","other"]);
  assert.deepEqual(second.route({}).candidates,["fast","vision","other"]);
  // A retired candidate drops out of both the panel and live routing after reopening the provider profile.
  raw.profiles[1].pool = ["vision"];
  await fs.writeFile(profilePath,JSON.stringify(raw));
  const revised = await open();
  assert.deepEqual((await revised.routerSettings({workspace})).profiles[1].priority,[]);
  assert.deepEqual(revised.route({profile:"alternate"}).candidates,["vision"]);
});

test("running conversations and suggestions use a priority saved in another window, including fallback on a retry",async t=>{
  const {workspace,first,second} = await setup(t);
  const calls = [];
  t.mock.method(globalThis,"fetch",async(_url,{body}) => {
    const request = JSON.parse(body);
    calls.push(request.model);
    if (request.model === "other") return new Response("Temporarily unavailable",{status:503});
    return Response.json({choices:[{message:{content:"Draft a release note."}}]});
  });
  const start = await first.run({workspace,prompt:"Start the chat",mode:"ask"});
  assert.deepEqual(calls,["fast"]);
  await second.saveRouterPriority({workspace,profile:"main",priority:["other","vision"],previousPriority:[]});
  const input = {workspace,sessionId:start.sessionId};
  await first.run({...input,prompt:"Continue the chat"});
  assert.deepEqual(calls,["fast","other","vision"]);
  const suggestion = await first.suggestPrompt({...input,draft:"Revise the release note"});
  assert.equal(suggestion.model,"vision");
  assert.deepEqual(calls,["fast","other","vision","other","vision"]);
});

test("standard routers use independent worker orders, skip larger callers and keep free backups eligible",async t=>{
  const {workspace,open,profilePath,raw}=await setup(t);
  const lead="coordinator-70b", haiku="api/claude-haiku-5-5", kimi="api/kimi-k2.6";
  const qwen="api/qwen-7b", compact="api/gemma-2b";
  raw.defaultProfile="frontier";
  raw.models=[{id:lead,priceTier:"free"},{id:haiku,priceTier:"paid"},{id:kimi,priceTier:"free"},
    {id:qwen,priceTier:"free"},{id:compact,priceTier:"free"},
    {id:"qwen-1b",priceTier:"paid"},{id:"qwen-3b"}];
  raw.profiles=["frontier","balance","default"].map(id=>({
    id,...(id==="default" && {modelId:"provider/auto-free"}),pool:[lead,kimi],sticky:true,rules:[{name:"lead",prefer:[lead]}],
  }));
  await fs.writeFile(profilePath,JSON.stringify(raw));
  const engine=await open();
  const worker=(profile,extra={})=>engine.route({profile,isSubAgent:true,callerModel:lead,...extra}).candidates;
  assert.equal(worker("frontier")[0],haiku);
  assert.equal(worker("balance")[0],kimi);
  assert.deepEqual(worker("default"),[qwen,compact]);
  assert.deepEqual(worker("default",{failedModels:[qwen]}),[compact]);
  assert.deepEqual(worker("default",{callerModel:qwen}),[compact]);
  assert.deepEqual(worker("default",{callerModel:compact,diagnostic:true}),[]);
  const edit={workspace,profile:"frontier",priority:[lead],previousPriority:[],subagentPriority:[kimi],previousSubagentPriority:[]};
  const calls=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const {model,tools,messages}=JSON.parse(body);
    calls.push(model);
    if (model===kimi && !tools) return new Response("",{status:503});
    const message = !tools ? {content:"Worker finding."} : messages.at(-1).role==="tool" ? {content:messages.at(-1).content} :
      {tool_calls:[{id:"check",type:"function",function:{name:"consult_model",arguments:JSON.stringify({task:"Check this."})}}]};
    return Response.json({choices:[{message}]});
  });
  await engine.saveRouterPriority(edit);
  const reopened=await open();
  assert.deepEqual((await reopened.routerSettings({workspace})).profiles[0].subagents.priority,[kimi]);
  await assert.rejects(reopened.saveRouterPriority({...edit,previousPriority:[lead]}),/changed/);
  const result=await reopened.run({workspace,profile:"frontier",prompt:"Get a second opinion."});
  assert.equal(JSON.parse(result.text).model,haiku);
  assert.deepEqual(calls,[lead,kimi,haiku,lead]);
  // New worker settings survive a caller-only save by an older client.
  await engine.saveRouterPriority({workspace,profile:"frontier",priority:[],previousPriority:[lead]});
  assert.equal(worker("frontier",{stickyModelId:lead})[0],kimi);
  await engine.saveRouterPriority({...edit,priority:[],subagentPriority:[],previousSubagentPriority:[kimi]});
  assert.equal(worker("frontier")[0],haiku);
  raw.models=raw.models.filter(entry=>![qwen,haiku,kimi].includes(entry.id));
  for (const group of raw.profiles) group.pool=[lead,compact];
  await fs.writeFile(profilePath,JSON.stringify(raw));
  const removed=await open();
  for (const profile of ["frontier","balance","default"]) {
    assert.deepEqual(removed.route({profile,isSubAgent:true,callerModel:lead}).candidates,[compact]);
  }
});
