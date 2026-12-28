import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { acknowledgeAttention, listSessions, listSessionSchedules, organizeSession, preferenceStem, withSession } from "../packages/engine/sessions.js";
import { cancelScheduledFollowup, holdDueFollowup, manageCronJob, setFollowupPaused, nextResumeTime } from "../packages/engine/scheduled-followups.js";
import { nextCronTime } from "../packages/engine/cron.js";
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

test("the built-in scheduling guide explains setup before an explicitly requested cron job is created",async t=>{
  const how="How do I set up a weekday cron job in CodeFactory?";
  const apply="Schedule a build check at 9 each weekday.";
  const call=(name,args)=>({tool_calls:[{id:"fixture-"+name,type:"function",function:{name,arguments:JSON.stringify(args)}}]});
  const {engine,scope}=await fixture(t,request=>{
    const last=request.messages.at(-1);
    if (last.content===how || last.content===apply) {
      assert.ok(!request.messages[0].content.includes("five numeric fields"));
      return call("load_app_skill",{name:"scheduled-followups"});
    }
    if (last.tool_call_id==="fixture-load_app_skill") {
      const {instructions}=JSON.parse(last.content);
      assert.match(instructions,/0 9 \* \* 1-5/);
      if (request.messages.findLast(row=>row.role==="user").content===apply)
        return call("cron_job",{action:"schedule",cron:"0 9 * * 1-5",prompt:"Check build status"});
      return {content:"Open Scheduled follow-up and choose the next local run time."};
    }
    if (last.tool_call_id==="fixture-cron_job") assert.equal(JSON.parse(last.content).status,"scheduled");
    return {content:"Done."};
  });
  const guide=await engine.run({...scope,prompt:how});
  assert.deepEqual(guide.loadedSkills.map(item=>item.name),["Scheduled follow-ups"]);
  assert.equal(await engine.scheduledFollowup(scope),null);
  await engine.run({...scope,prompt:apply});
  const saved=await engine.scheduledFollowup(scope);
  assert.equal(saved.cron,"0 9 * * 1-5");
  assert.equal(saved.prompt,"Check build status");
  assert.equal(saved.remaining,null);
});

test("resume skips missed times and keeps interval, weekday and local daily boundaries",()=>{
  const local=(month,day,hour,minute=0)=>+new Date(2026,month-1,day,hour,minute);
  const daily={nextAt:local(3,5,8),remaining:4,intervalMinutes:1440};
  assert.equal(nextResumeTime(daily,local(3,5,7)),daily.nextAt);
  assert.equal(nextResumeTime(daily,local(4,5,8)),local(4,6,8));
  assert.equal(nextResumeTime({...daily,remaining:1},local(4,5,8)),local(4,6,8));
  assert.equal(nextResumeTime(daily,local(11,7,7)),local(11,7,8));
  assert.equal(nextResumeTime({...daily,intervalMinutes:30},local(3,5,10,5)),local(3,5,10,30));
  assert.equal(nextResumeTime({...daily,cron:"0 9 * * 1-5",remaining:null},local(12,25,10)),local(12,28,9));
});

test("cron matches local calendar dates, weekdays, lists, ranges and steps",()=>{
  const local=(year,month,day,hour=0,minute=0)=>new Date(year,month-1,day,hour,minute).getTime();
  assert.equal(nextCronTime("*/15 8-10 * * 1-5",local(2026,12,25,10,46)),local(2026,12,28,8));
  assert.equal(nextCronTime("5,20 9 * * 7",local(2026,12,27,9,5)),local(2026,12,27,9,20));
  assert.equal(nextCronTime("0 10 1 * 1",local(2027,1,1,10)),local(2027,1,4,10));
  assert.equal(nextCronTime("30 9 29 2 *",local(2096,2,29,9,30)),local(2104,2,29,9,30));
  for (const invalid of ["60 * * * *","* * *","*/0 * * * *","0 0 31 2 *","0 0 * 4-2 *"])
    assert.throws(()=>nextCronTime(invalid));
});

test("chat cron tool schedules, queues a run immediately and resumes the local calendar after dispatch",async t=>{
  let args;
  const {engine,scope,open,home}=await fixture(t,async request=>{
    if (args) {
      assert.ok(request.tools.some(tool=>tool.function.name==="cron_job"));
      const call={id:"call",type:"function",function:{name:"cron_job",arguments:JSON.stringify(args)}};
      args=null;
      return {tool_calls:[call]};
    }
    if (request.messages.at(-1).content==="Check build progress")
      assert.ok(!request.tools.some(tool=>tool.function.name==="cron_job"));
    return {content:"Done."};
  });
  let now=new Date(2026,11,22,10).getTime();
  t.mock.method(Date,"now",()=>now);
  const notifications=[];
  async function ask(prompt,action) {
    args=action;
    await engine.run({...scope,prompt,mode:"act",model:"sample",onScheduleChanged:id=>notifications.push(id)});
  }
  await ask("Check at 9 each weekday, three times",{action:"schedule",prompt:"Check build progress",cron:"0 9 * * 1-5",runs:3});
  const reopened=await open();
  const saved=await reopened.scheduledFollowup(scope);
  assert.equal(saved.nextAt,new Date(2026,11,23,9).getTime());
  assert.equal(saved.model,"sample");
  assert.equal((await listSessionSchedules(home,scope.workspace)).rows[0].cron,saved.cron);
  await ask("When will it run?",{action:"status"});
  await ask("Run it now",{action:"run_now"});
  assert.deepEqual(notifications,[scope.sessionId,scope.sessionId]);
  assert.equal((await reopened.scheduledFollowup(scope)).nextAt,now);
  await reopened.run({...scope,scheduledId:saved.id});
  const after=await engine.scheduledFollowup(scope);
  assert.equal(after.nextAt,saved.nextAt);
  assert.equal(after.remaining,2);
  assert.equal((await reopened.run({...scope,scheduledId:saved.id})).skippedSchedule,true);
  const edited=await engine.editScheduledFollowup({...scope,prompt:"Watch again",expected:after,
    nextAt:after.nextAt+60000,remaining:2,intervalMinutes:20});
  assert.equal(edited.cron,saved.cron);
  await ask("Cancel my cron job",{action:"cancel"});
  assert.equal(await reopened.scheduledFollowup(scope),null);
  await ask("Check in five minutes and again ten minutes later",{action:"schedule",prompt:"Inspect",delayMinutes:5,runs:2,intervalMinutes:10});
  assert.equal((await reopened.scheduledFollowup(scope)).nextAt,now+300000);
});

test("a chat request to check PRs every five minutes survives a missing cron tool prompt",async t=>{
  const prompt = "Check my PRs at http://localhost every 5 minutes.";
  const savedPrompt = "Check my PRs at [redacted] every 5 minutes.";
  const cron = "*/5 * * * *";
  const {engine,scope,open,calls} = await fixture(t,async request=>{
    const last = request.messages.at(-1);
    if (last.role === "user" && last.content.startsWith(prompt))
      return {tool_calls:[{id:"pr-check",type:"function",function:{
        name:"cron_job",arguments:JSON.stringify({action:"schedule",cron})
      }}]};
    return {content:"Done."};
  });
  let now = new Date(2026,11,22,10,3).getTime();
  t.mock.method(Date,"now",()=>now);
  await engine.run({...scope,mode:"act",prompt:"/model sample "+prompt,
    attachments:[{name:"notes.txt",text:"Context for this turn only."}]});

  const reopened = await open();
  const saved = await reopened.scheduledFollowup(scope);
  assert.ok(saved,"The timing-only tool call should create a schedule");
  assert.equal(saved.prompt,savedPrompt);
  assert.equal(saved.cron,cron);
  assert.equal(saved.remaining,null);
  assert.equal(saved.nextAt,new Date(2026,11,22,10,5).getTime());

  now = saved.nextAt;
  await reopened.run({...scope,scheduledId:saved.id});
  assert.equal(calls.at(-1).messages.at(-1).content,savedPrompt);
  assert.equal((await reopened.scheduledFollowup(scope)).nextAt,now+5*60000);
});

test("a missing schedule prompt follows the user's correction during a turn",async t=>{
  const correction = "Check my PRs in five minutes.";
  let pending = [];
  const {engine,scope} = await fixture(t,async request=>{
    const last = request.messages.at(-1);
    if (last.content === "Look at the build.") pending = [{id:"update",text:correction}];
    if (last.content === correction) return {tool_calls:[{id:"check",type:"function",function:{
      name:"cron_job",arguments:JSON.stringify({action:"schedule",delayMinutes:5})
    }}]};
    return {content:"Done."};
  });
  await engine.run({...scope,prompt:"Look at the build.",mode:"act",
    steering:{pending:()=>pending,received(){pending=[];}}});
  assert.equal((await engine.scheduledFollowup(scope))?.prompt,correction);
});

test("open-ended cron remains in Plan mode, excludes side questions and can stop on a scheduled turn",async t=>{
  let stop=false;
  const {engine,scope,home}=await fixture(t,async request=>{
    const text=request.messages.at(-1).content;
    const toolNames=request.tools?.map(tool=>tool.function.name) ?? [];
    const call=(name,args)=>({tool_calls:[{id:"job",type:"function",function:{name,arguments:JSON.stringify(args)}}]});
    if (text==="Schedule my weekday check") {
      assert.ok(toolNames.includes("cron_job"));
      return call("cron_job",{action:"schedule",prompt:"Inspect build at http://localhost",cron:"0 9 * * 1-5"});
    }
    if (text==="Explain the schedule") assert.ok(!toolNames.includes("cron_job"));
    if (text==="Release this job and run it now") return call("cron_job",{action:"run_now"});
    if (text==="Inspect build at [redacted]") {
      assert.ok(!toolNames.includes("start_job"));
      assert.ok(!toolNames.includes("cron_job"));
      assert.ok(toolNames.includes("finish_scheduled_followups"));
      if (stop) return call("finish_scheduled_followups",{});
    }
    return {content:"Done."};
  });
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  await engine.run({...scope,mode:"plan",prompt:"Schedule my weekday check"});
  const [saved]=(await listSessionSchedules(home,scope.workspace)).rows;
  assert.equal(saved.remaining,null);
  assert.equal(saved.prompt,"Inspect build at [redacted]");
  await engine.run({...scope,sideQuestion:true,prompt:"Explain the schedule"});
  now=saved.nextAt;
  const turn={...scope,scheduledId:saved.id};
  await holdDueFollowup(home,scope,saved,true);
  assert.equal((await engine.run(turn)).skippedSchedule,true);
  await engine.run({...scope,prompt:"Release this job and run it now"});
  assert.ok(!(await engine.scheduledFollowup(scope)).heldForReview);
  await assert.rejects(engine.run({...turn,executePlan:true}),/current mode/);
  const result=await engine.run({...turn,mode:"act"});
  assert.equal(result.mode,"plan");
  const next=await engine.scheduledFollowup(scope);
  assert.equal(next.remaining,null);
  assert.ok(next.nextAt>now);
  stop=true;
  now=next.nextAt;
  await engine.run(turn);
  assert.equal(await engine.scheduledFollowup(scope),null);
});

test("the chat host picks up a conversational schedule and runs it once on request",{timeout:8000},async t=>{
  const {engine,scope}=await fixture(t,async request=>{
    const last=request.messages.at(-1);
    const action = last.role==="user" && (last.content==="Schedule my check" ? {action:"schedule",prompt:"Check now",delayMinutes:20} :
      last.content==="Run my job now" ? {action:"run_now"} : null);
    if (action) return {tool_calls:[{id:"job",type:"function",function:{name:"cron_job",arguments:JSON.stringify(action)}}]};
    return {content:"Done."};
  });
  const events=[], settled=Promise.withResolvers();
  const host=createChatHost({getWorkspace:()=>scope.workspace,getProfile:()=>null,getSelectedSession:()=>undefined,
    createEngine:async()=>engine,post(message) {
      events.push(message);
      if (message.type==="scheduleDue") void host.handle({...message,type:"takeScheduled"}).then(settled.resolve,settled.reject);
    }});
  t.after(()=>host.cancel());
  const keepAlive=setInterval(()=>{},1000);
  t.after(()=>clearInterval(keepAlive));
  await host.handle({type:"ready"});
  const send=prompt=>host.handle({type:"run",prompt,conversationKey:events.findLast(m=>m.type==="ready").conversationKey});
  await send("Schedule my check");
  assert.equal(events.findLast(m=>m.type==="scheduleState").item.prompt,"Check now");
  await send("Run my job now");
  await settled.promise;
  assert.equal(events.filter(m=>m.type==="running" && m.scheduledPrompt==="Check now").length,1);
  assert.equal(events.findLast(m=>m.type==="scheduleState").item,null);
  assert.deepEqual(events.filter(m=>m.type==="error"),[]);
});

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

test("series edits preserve individual overrides by request and never silently drop a run",async t=>{
  const {engine,scope}=await fixture(t,async ()=>({content:"Done."}));
  const nextAt=Date.now()+60000;
  const series={...scope,prompt:"Watch",model:"sample",remaining:3,intervalMinutes:10,nextAt};
  const first=await engine.scheduleFollowup(series);
  const edited=await engine.editScheduledFollowup({...scope,expected:first,run:2,prompt:"Inspect",nextAt:nextAt+600000});
  const update={...series,expected:edited,prompt:"Observe",preserveExceptions:true,nextAt:nextAt+1000};
  await assert.rejects(engine.editScheduledFollowup({...update,remaining:1}),/drops individual/);
  const saved=await engine.editScheduledFollowup(update);
  assert.equal(saved.prompt,"Observe");
  assert.deepEqual(saved.exceptions,[{run:2,prompt:"Inspect",nextAt:nextAt+601000}]);
  const cleared=await engine.editScheduledFollowup({...series,expected:saved,replaceExceptions:true});
  assert.equal(cleared.exceptions,undefined);
});

test("an individual edit changes only the chosen dispatch and preserves the series clock",async t=>{
  const {engine,scope,calls,open}=await fixture(t,async ()=>({content:"Done."}));
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const first=now+60000;
  const original=await engine.scheduleFollowup({...scope,prompt:"Watch",model:"sample",remaining:3,intervalMinutes:10,nextAt:first});
  const change={...scope,run:2,prompt:"Inspect",expected:original};
  for (const minute of [0,20])
    await assert.rejects(engine.editScheduledFollowup({...change,nextAt:first+minute*60000}),/between/);
  const edited=await engine.editScheduledFollowup({...change,nextAt:first+12*60000});
  await assert.rejects(engine.editScheduledFollowup({...change,nextAt:first+9*60000}),/changed/);
  const other=await open();
  assert.deepEqual(await other.scheduledFollowup(scope),edited);
  for (const [minute,prompt] of [[0,"Watch"],[12,"Inspect"],[20,"Watch"]]) {
    const item=await other.scheduledFollowup(scope);
    assert.equal(item.nextAt,first+minute*60000);
    assert.equal(item.prompt,prompt);
    now=item.nextAt;
    await engine.run({...scope,scheduledId:item.id});
    assert.equal(calls.at(-1).messages.at(-1).content,prompt);
  }
  assert.ok(!await engine.scheduledFollowup(scope));
});

test("pause invalidates timers across hosts, survives edits and skips missed occurrences on resume",async t=>{
  const {engine,scope,calls,open,home}=await fixture(t,async ()=>({content:"Done."}));
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const original=await engine.scheduleFollowup({...scope,prompt:"Watch",model:"sample",remaining:3,intervalMinutes:45,nextAt:now+60000});
  const paused=await setFollowupPaused(home,scope,original,true);
  assert.notEqual(paused.id,original.id);
  assert.deepEqual(paused,{...original,seriesId:original.id,id:paused.id,paused:true});
  const other=await open();
  now+=86400000;
  assert.deepEqual(await other.scheduledFollowup(scope),paused);
  assert.equal((await manageCronJob(home,scope,{action:"status"})).status,"paused");
  await assert.rejects(manageCronJob(home,scope,{action:"run_now"}),/paused/);
  await assert.rejects(holdDueFollowup(home,scope,paused,false),/changed/);
  for (const scheduledId of [original.id,paused.id])
    assert.equal((await other.run({...scope,scheduledId})).skippedSchedule,true);
  await assert.rejects(other.editScheduledFollowup({...scope,...paused,expected:paused,nextAt:now-60000}),/future/);
  const revised=await other.editScheduledFollowup({...scope,...paused,expected:paused,prompt:"Watch again"});
  assert.equal(revised.paused,true);
  assert.equal(revised.nextAt,paused.nextAt);
  const edited=await other.editScheduledFollowup({...scope,...revised,expected:revised,nextAt:now+60000});
  assert.equal(edited.paused,true);
  await assert.rejects(setFollowupPaused(home,scope,paused,false,now+60000),/changed/);
  await assert.rejects(setFollowupPaused(home,scope,edited,false,now),/future/);
  const resumed=await setFollowupPaused(home,scope,edited,false,now+120000);
  assert.equal((await engine.run({...scope,scheduledId:resumed.id})).skippedSchedule,true);
  assert.equal(calls.length,1);
  now=resumed.nextAt;
  await engine.run({...scope,scheduledId:resumed.id});
  assert.equal(calls.length,2);
  assert.equal(calls.at(-1).messages.at(-1).content,"Watch again");
  const next=await other.scheduledFollowup(scope);
  assert.equal(next.model,"sample");
  assert.equal(next.remaining,2);
  assert.equal(next.nextAt,now+45*60000);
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

test("moving one weekday run and changing the recurring time are separate edits",async t=>{
  const {engine,scope}=await fixture(t,async()=>({content:"Done."}));
  const start=new Date(Date.now()+7*86400000);
  start.setHours(8,30,0,0);
  const original=await engine.scheduleFollowup({...scope,prompt:"Watch",remaining:4,cron:"30 8 * * 1-5",nextAt:+start});
  start.setHours(17,45,0,0);
  const moved=await engine.editScheduledFollowup({...scope,...original,expected:original,nextAt:+start});
  assert.equal(moved.cron,"30 8 * * 1-5");
  const changed=await engine.editScheduledFollowup({...scope,...moved,expected:moved,changeRecurringTime:true});
  assert.equal(changed.cron,"45 17 * * 1-5");
  assert.equal(changed.remaining,4);
  await assert.rejects(engine.editScheduledFollowup({...scope,...moved,expected:moved,changeRecurringTime:true}),/schedule changed/);
});
