import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { acknowledgeAttention, listSessions, listSessionSchedules, organizeSession, preferenceStem, withSession } from "../packages/engine/sessions.js";
import { cancelScheduledFollowup, holdDueFollowup } from "../packages/engine/scheduled-followups.js";
import { createChatHost } from "../apps/editor/host.mjs";

async function fixture(t, responder) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-schedule-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home = path.join(tmp,"private"), workspace = path.join(tmp,"repo"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const request = JSON.parse(body);
    calls.push(request);
    const message = await responder(request,calls.length);
    return Response.json({choices:[{message}]});
  });
  const open = () => createEngine({profilePath,home});
  const engine = await open();
  const {sessionId} = await engine.run({workspace,prompt:"Watch this build",mode:"ask"});
  const scope = {workspace,sessionId};
  return {open,engine,scope,calls,home};
}

test("an overdue inspection survives reopen and rejects outstanding timer claims until it is explicitly released",async t=>{
  const {engine,open,scope,home,calls}=await fixture(t,async()=>({content:"Ready."}));
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const item=await engine.scheduleFollowup({...scope,prompt:"Update the build",nextAt:now+60000,remaining:2,intervalMinutes:20});
  await assert.rejects(holdDueFollowup(home,scope,item,true),/changed/);
  now+=120000;
  await holdDueFollowup(home,scope,item,true);
  const reopened=await open();
  const run=()=>reopened.run({...scope,scheduledId:item.id});
  assert.equal((await run()).skippedSchedule,true);
  assert.equal(calls.length,1); // Only the fixture's initial turn.
  assert.deepEqual(await reopened.scheduledFollowup(scope),{...item,heldForReview:true});
  await reopened.releaseDueFollowup({...scope,expected:item});
  await run();
  assert.equal(calls.length,2);
  await assert.rejects(holdDueFollowup(home,scope,item,true),/changed/);
  assert.equal((await run()).skippedSchedule,true);
  const next=await reopened.scheduledFollowup(scope);
  assert.equal(next.remaining,1);
  assert.equal(next.nextAt,now+20*60000);
  assert.equal(next.heldForReview,undefined);
  now=next.nextAt;
  await run();
  assert.equal(calls.length,3);
  assert.equal(await reopened.scheduledFollowup(scope),null);
});

test("overdue schedules survive reopening, claim at most once and keep their interval", async t=>{
  const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
  const {open,engine,scope,calls,home} = await fixture(t,async (_,n)=>{
    if (n===2) { entered.resolve(); await proceed.promise; }
    return {content:"Running."};
  });
  let now = Date.now();
  t.mock.method(Date,"now",()=>now);
  const fields = {...scope,prompt:"Check the build",nextAt:now+60000,remaining:3,intervalMinutes:20,model:"sample"};
  const inbox = async () => (await listSessions(home,scope.workspace,undefined,true))[0];
  const first = await inbox();
  await acknowledgeAttention(home,scope.workspace,first);
  for (const bad of [{remaining:11},{remaining:0},{intervalMinutes:0},{nextAt:now},{prompt:" "}])
    await assert.rejects(engine.scheduleFollowup({...fields,...bad}));
  const {id} = await engine.scheduleFollowup(fields);
  const reopened = await open();
  assert.equal((await reopened.scheduledFollowup(scope)).id,id);
  await assert.rejects(reopened.scheduleFollowup(fields),/Cancel the existing/);
  const run = () => reopened.run({...scope,scheduledId:id});
  assert.equal((await run()).skippedSchedule,true);
  assert.equal((await inbox()).reviewed,true);
  now += 10*86400000;
  const pending = run();
  await entered.promise;
  try {
    await assert.rejects(engine.run({...scope,scheduledId:id}),{code:"SESSION_BUSY"});
    assert.equal((await engine.scheduledFollowup(scope)).remaining,2);
  } finally { proceed.resolve(); }
  await pending;
  assert.equal((await inbox()).reviewed,false);
  await assert.rejects(acknowledgeAttention(home,scope.workspace,first),/changed/);
  assert.equal((await run()).skippedSchedule,true);
  assert.equal((await engine.scheduledFollowup(scope)).nextAt,now+20*60000);
  assert.equal(calls.length,2);
  await assert.rejects(reopened.cancelScheduledFollowup({...scope,id:"stale"}),/schedule changed/);
  await reopened.cancelScheduledFollowup({...scope,id});
  now += 21*60000;
  assert.equal((await run()).skippedSchedule,true);
  assert.equal(await engine.scheduledFollowup(scope),null);
});

test("editing a schedule invalidates stale offers and rejects stale edits after another client claims a run",async t=>{
  const {engine,scope,calls,open}=await fixture(t,async ()=>({content:"Done."}));
  const other=await open();
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const original=await engine.scheduleFollowup({...scope,prompt:"Original",nextAt:now+60000,remaining:2,intervalMinutes:5,model:"sample"});
  const edit={...scope,prompt:"Edited",nextAt:now+120000,remaining:3,intervalMinutes:12,expected:original};
  await assert.rejects(engine.editScheduledFollowup({...edit,remaining:20}),/1 and 10 runs/);
  assert.deepEqual(await other.scheduledFollowup(scope),original);
  const edits=await Promise.allSettled([engine.editScheduledFollowup(edit),other.editScheduledFollowup(edit)]);
  assert.equal(edits.filter(result=>result.status==="fulfilled").length,1);
  assert.match(edits.find(result=>result.status==="rejected").reason.message,/schedule changed/);
  const updated=await other.scheduledFollowup(scope);
  const conflict=edits.find(result=>result.status==="rejected").reason;
  assert.equal(conflict.code,"SCHEDULE_CHANGED");
  assert.deepEqual(conflict.latest,updated);
  assert.equal(updated.seriesId,original.id);
  assert.notEqual(updated.id,original.id);
  assert.equal(updated.model,"sample");
  assert.equal(updated.intervalMinutes,12);
  now=edit.nextAt;
  assert.equal((await other.run({...scope,scheduledId:original.id})).skippedSchedule,true);
  await engine.run({...scope,scheduledId:updated.id});
  assert.equal(calls.length,2);
  assert.equal(calls.at(-1).messages.at(-1).content,"Edited");
  const afterRun=await other.scheduledFollowup(scope);
  assert.equal(afterRun.remaining,2);
  assert.equal(afterRun.nextAt,now+12*60000);
  await assert.rejects(other.editScheduledFollowup({...edit,expected:updated,nextAt:now+60000}),/schedule changed/);
  assert.deepEqual(await engine.scheduledFollowup(scope),afterRun);
  assert.equal((await other.run({...scope,scheduledId:updated.id})).skippedSchedule,true);
  await engine.cancelScheduledFollowup({...scope,id:updated.id});
  await assert.rejects(other.editScheduledFollowup({...edit,expected:afterRun}),{code:"SCHEDULE_CHANGED",latest:null});
  assert.equal(await engine.scheduledFollowup(scope),null);
});

test("the schedule inventory reads renamed and overdue chats through locks without claiming them and reports unreadable sidecars",async t=>{
  const {engine,scope,home,calls}=await fixture(t,async ()=>({content:"Done."}));
  const {workspace,sessionId}=scope;
  const create=()=>withSession(home,workspace,null,async (session,_root,save)=>{
    session.title="Another chat";
    await save();
    return session.sessionId;
  });
  const broken=await create(), unscheduled=await create();
  await fs.writeFile((await preferenceStem(home,workspace,broken))+".schedule","{");
  await fs.writeFile((await preferenceStem(home,workspace,unscheduled))+".schedule","{}");
  await organizeSession(home,workspace,{sessionId,action:"rename",title:"Overnight build"});
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const item=await engine.scheduleFollowup({...scope,prompt:"Watch",nextAt:now+60000,remaining:2,intervalMinutes:20});
  now+=120000;
  const file=await preferenceStem(home,workspace,sessionId);
  const before=await fs.readFile(file+".schedule","utf8");
  await withSession(home,workspace,sessionId,async ()=>{
    const {rows,unavailable}=await listSessionSchedules(home,workspace);
    assert.deepEqual(rows,[{...item,sessionId,title:"Overnight build"}]);
    assert.deepEqual(unavailable,[broken]);
    assert.equal(await fs.readFile(file+".schedule","utf8"),before);
  });
  assert.equal(calls.length,1);
  await engine.run({...scope,scheduledId:item.id});
  await assert.rejects(cancelScheduledFollowup(home,scope,item.id,item),/schedule changed/);
  const updated=await engine.scheduledFollowup(scope);
  assert.equal(updated.remaining,1);
  await cancelScheduledFollowup(home,scope,updated.id,updated);
  assert.deepEqual((await listSessionSchedules(home,workspace)).rows,[]);
});

test("a reopened chat dispatches its saved prompt and can stop when the scheduled condition is met",{timeout:8000},async t=>{
  const {engine,scope,calls} = await fixture(t,async (request,n)=>{
    if (n===2) {
      assert.equal(request.messages.at(-1).content,"Check the build. Stop when finished.");
      assert.ok(request.tools.some(tool=>tool.function.name==="finish_scheduled_followups"));
      return {tool_calls:[{id:"done",type:"function",function:{name:"finish_scheduled_followups",arguments:"{}"}}]};
    }
    return {content:"Build complete."};
  });
  let now = Date.now();
  t.mock.method(Date,"now",()=>now);
  const events = [], settled = Promise.withResolvers();
  const createHost = () => {
    const host = createChatHost({
      getWorkspace:()=>scope.workspace, getProfile:()=>null, getSelectedSession:()=>scope.sessionId,createEngine:async()=>engine,
      post(message) {
        events.push(message);
        if (message.type==="scheduleDue") void host.handle({...message,type:"takeScheduled"});
        if (message.type==="runSettled") settled.resolve();
      }
    });
    return host;
  };
  const first = createHost();
  await first.handle({type:"ready"});
  const conversationKey = events.findLast(m=>m.type==="ready").conversationKey;
  await first.handle({type:"createSchedule",conversationKey,prompt:"Check the build. Stop when finished.",
    nextAt:now+60000,intervalMinutes:20,remaining:3,model:"",profile:""});
  assert.equal(events.at(-1).item.remaining,3);
  first.cancel();
  now += 3600000;
  const reopened = createHost();
  t.after(()=>reopened.cancel());
  // The host timer is unref'd so tests must keep the event loop alive like the actual UI.
  const keepAlive = setInterval(()=>{},1000);
  t.after(()=>clearInterval(keepAlive));
  await reopened.handle({type:"ready"});
  await settled.promise;
  assert.equal(calls.length,3);
  assert.ok(events.some(m=>m.type==="running" && m.scheduledPrompt==="Check the build. Stop when finished."));
  assert.equal(await engine.scheduledFollowup(scope),null);
  assert.equal(events.filter(m=>m.type==="error").length,0);
});
