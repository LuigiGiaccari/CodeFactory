import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../../../packages/engine/index.js";
import { createChatHost } from "../host.mjs";
import hostFlow from "./host-flow.cjs";

test("chat host handles setup, write consent, failed runs, reporting and workspace-bound resume",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-editor-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await hostFlow.verifyHostFlow({createEngine,createChatHost,dir});
});

test("MCP settings messages can only update the active profile in a trusted, current window", async t=>{
  const events=[], writes=[];
  let trusted=true;
  const settings={revision:"initial",servers:[]};
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{},defaults:{}}),
    mcpSettings:async()=>settings,
    setMcpServerEnabled:async input=>{writes.push(input);return settings;},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    post:m=>events.push(m),canManageMcp:()=>trusted});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const conversationKey=events.findLast(event=>event.type==="ready").conversationKey;
  await host.handle({type:"getMcpSettings",conversationKey,ticket:"load"});
  assert.deepEqual(events.at(-1),{type:"mcpSettings",conversationKey,ticket:"load",...settings});
  const toggle={type:"setMcpServerEnabled",conversationKey,ticket:"toggle",revision:"initial",name:"docs",enabled:false,
    profilePath:"from-renderer.json"};
  trusted=false;
  await host.handle(toggle);
  assert.match(events.at(-1).message,/trusted/);
  trusted=true;
  await host.handle(toggle);
  assert.deepEqual(writes,[{revision:"initial",name:"docs",enabled:false}]);
  await host.handle({type:"new"});
  await host.handle(toggle);
  assert.match(events.at(-1).message,/current conversation/);
  assert.equal(writes.length,1);
});

test("the job monitor reads and cancels in its own conversation while a reply is pending", async t=>{
  const entered=Promise.withResolvers(), reply=Promise.withResolvers(), events=[];
  let outputReads=0, cancellations=0;
  const jobs=[{id:"old",state:"succeeded"},{id:"active",state:"running"}];
  const engine={
    actPermissions:async()=>({current:{read:true,edit:false,commands:false,mcp:false,web:false},defaults:{read:true,edit:false,commands:false,mcp:false,web:false}}),
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[{sessionId:"chat"}],
    conversationHistory:async()=>[],run:()=>{entered.resolve();return reply.promise;},
    jobs:async()=>jobs,
    jobOutput:async({id})=>{outputReads++; return {...jobs.find(j=>j.id===id),output:"build started"};},
    cancelJob:async({id,sessionId})=>{assert.equal(id,"active");assert.equal(sessionId,"chat");cancellations++;},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:"chat"});
  const pending=host.handle({type:"run",prompt:"Continue working"});
  await entered.promise;
  try {
    const workspaceKey=events.findLast(m=>m.type==="location").workspaceKey;
    const scope={monitorTicket:1,sessionId:"chat",workspaceKey};
    await host.handle({type:"jobList",...scope});
    assert.equal(events.at(-1).type,"jobMonitor");
    assert.equal(events.at(-1).id,"active");
    assert.equal(outputReads,0);
    await host.handle({type:"jobList",...scope,includeOutput:true});
    assert.equal(events.at(-1).output.output,"build started");
    await host.handle({type:"jobCancel",...scope,sessionId:"previous",id:"active"});
    assert.equal(events.at(-1).stale,true);
    await host.handle({type:"jobCancel",...scope,workspaceKey:"previous",id:"active"});
    assert.equal(events.at(-1).stale,true);
    assert.equal(cancellations,0);
    await host.handle({type:"jobCancel",...scope,id:"active"});
    assert.equal(cancellations,1);
  } finally {
    reply.resolve({text:"Done.",sessionId:"chat"});
    await pending;
  }
});
