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
