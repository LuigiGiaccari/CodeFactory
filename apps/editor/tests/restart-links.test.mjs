import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../../../packages/engine/index.js";
import { organizeSession, preferenceStem, readManifest, withSession } from "../../../packages/engine/sessions.js";
import { createChatHost } from "../host.mjs";
import { restartActions } from "../../../packages/engine/restart.js";

test("the host checks only selected eligible paths before forking and rejects stale or altered selections",async t=>{
  const workspace=os.tmpdir(),checked=[],forks=[],events=[];
  const files=[
    {path:"keep.txt",action:"restore",selectable:true},
    {path:"restore.txt",action:"restore",selectable:true},
    {path:"external.txt",conflict:true,selectable:false}
  ];
  const review={turn:1,revision:"reviewed",files,unavailable:[],canRestore:false};
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],actPermissions:async()=>({current:{},defaults:{}}),
    sessions:async()=>[{sessionId:"source"},{sessionId:"child"}],conversationPage:async()=>({entries:[],before:null}),
    previewRestart:async()=>review,selectedRestoreFiles:restartActions(workspace).selectedRestoreFiles,
    restart:async args=>{forks.push(args);return {sessionId:"child",prompt:"Original prompt"};}
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>null,
    post:m=>events.push(m),checkRestore:(_root,items)=>checked.push(items.map(file=>file.path))});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:"source"});
  const conversationKey=events.findLast(m=>m.type==="ready").conversationKey;
  await host.handle({type:"previewRestart",turn:1,conversationKey});
  const fork={type:"fork",turn:1,conversationKey,restore:true,revision:"reviewed"};
  await host.handle({...fork,selectedPaths:["external.txt"]});
  await host.handle({...fork,selectedPaths:["restore.txt"],revision:"stale"});
  assert.deepEqual(checked,[]); assert.deepEqual(forks,[]);
  await host.handle({...fork,selectedPaths:["restore.txt"]});
  assert.deepEqual(checked,[["restore.txt"]]);
  assert.equal(forks.length,1);
  assert.deepEqual(forks[0],{workspace,sessionId:"source",turn:1,restore:true,revision:"reviewed",selectedPaths:["restore.txt"]});
});

test("restart links focus an archived prompt by identity and keep the return trip inside its conversation scope", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-restart-links-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"home"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const engine = await createEngine({profilePath,home});
  const source = await withSession(home,workspace,undefined,async (session,_root,save) => {
    session.title = "Original";
    for (let n=0;n<200;n++) session.messages.push({role:"user",content:"Repeat the check."},
      {role:"tool",content:"Done"},{role:"assistant",content:"Reply "+n});
    await save();
    return session.sessionId;
  });
  assert.ok((await readManifest(home,workspace,source)).historyParts.messages.length);
  const {sessionId:fork} = await engine.restart({workspace,sessionId:source,turn:5});
  await organizeSession(home,workspace,{sessionId:source,action:"rename",title:"Renamed original"});
  const events = [];
  let selected = fork;
  const host = createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m),getSelectedSession:()=>selected,setSelectedSession:(_root,id)=>{selected=id;}});
  t.after(() => host.cancel());
  const last = type => events.findLast(m=>m.type===type);
  const scope = () => ({workspaceKey:last("location").workspaceKey,conversationKey:last("ready").conversationKey});
  await host.handle({type:"ready"});
  assert.deepEqual(last("workflowState").state.forkedFrom,{sessionId:source,turn:5,index:12});
  assert.equal(last("ready").sessions.find(item=>item.sessionId===source).title,"Renamed original");
  const firstScope = scope();
  await host.handle({type:"openRestartOrigin",...firstScope,workspaceKey:"another project"});
  assert.equal(selected,fork);
  await host.handle({type:"openRestartOrigin",...firstScope,sessionId:"arbitrary target",index:0});
  assert.equal(selected,source);
  const focused = last("resumed");
  assert.equal(focused.focusIndex,12);
  assert.equal(focused.sourceTurn,5);
  assert.ok(focused.gapBefore>12);
  assert.deepEqual(focused.history.find(row=>row.index===12),{role:"user",index:12,text:"Repeat the check."});
  assert.equal(last("workflowState").returnToRestart,fork);
  await host.handle({type:"returnToRestart",...firstScope});
  assert.equal(selected,source);
  await host.handle({type:"returnToRestart",...scope()});
  assert.equal(selected,fork);
  assert.equal(last("resumed").returnedToRestart,true);
  assert.equal(last("workflowState").returnToRestart,undefined);

  // Existing forks only stored the source ID and the user-turn ordinal.
  await withSession(home,workspace,fork,async (session,_root,save) => { delete session.forkedFrom.index; await save(); });
  await host.handle({type:"resume",sessionId:fork,...scope()});
  await host.handle({type:"openRestartOrigin",...scope()});
  assert.equal(last("resumed").focusIndex,12);
  await host.handle({type:"resume",sessionId:source,...scope()});
  assert.equal(last("workflowState").returnToRestart,undefined);

  await host.handle({type:"resume",sessionId:fork,...scope()});
  const entered = Promise.withResolvers(), complete = Promise.withResolvers();
  t.mock.method(globalThis,"fetch",async () => {
    entered.resolve();
    await complete.promise;
    return Response.json({choices:[{message:{content:"Ready."}}]});
  });
  const pending = host.handle({type:"run",prompt:"Continue the fork."});
  try {
    await entered.promise;
    await host.handle({type:"openRestartOrigin",...scope()});
    assert.equal(selected,fork);
  } finally { complete.resolve(); await pending; }

  // The target may be removed by another window after this header appeared.
  const originalFile = (await preferenceStem(home,workspace,source))+".json";
  await fs.rename(originalFile,originalFile+".saved");
  await host.handle({type:"openRestartOrigin",...scope()});
  assert.equal(selected,fork);
  assert.match(last("notice").text,/original conversation is unavailable/i);
  assert.equal(last("error"),undefined);
});
