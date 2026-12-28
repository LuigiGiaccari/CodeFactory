import { randomUUID } from "node:crypto";
import { readJson, updateFile } from "./private-json.js";
import { preferenceStem, withSessionMetadata } from "./sessions.js";
import { nextCronTime } from "./cron.js";

export const cronJobTool = {type:"function",function:{name:"cron_job",
  description:"Manage this conversation's scheduled follow-up when the user asks to schedule or run a cron job. A job sends its prompt as a new turn with normal permissions while its Desktop or VS Code chat is open. One overdue run is delivered on reopening. Use run_now to queue the next occurrence of the existing schedule after this turn.",
  parameters:{type:"object",additionalProperties:false,required:["action"],properties:{
    action:{type:"string",enum:["schedule","run_now","status","cancel"]},
    prompt:{type:"string",description:"For schedule, describe the task to perform once per occurrence. If omitted, the current user request supplies the message."},
    cron:{type:"string",description:"Five numeric cron fields in host local time. Use this or delayMinutes."},
    delayMinutes:{type:"integer",minimum:1,maximum:43200,description:"Minutes from now to the first occurrence."},
    intervalMinutes:{type:"integer",minimum:1,maximum:43200,description:"Minutes between repeats for a delay-based schedule."},
    runs:{type:"integer",minimum:1,maximum:10,description:"Total occurrence count. For cron, omit unless the user asks for a finite count. Required for repeated delay-based runs."}
  }}}};

export const stopScheduleTool = {type:"function",function:{name:"finish_scheduled_followups",
  description:"Cancel the remaining runs of this schedule when the user's stated stop condition is satisfied.",
  parameters:{type:"object",properties:{},additionalProperties:false}}};

async function fileFor(home, {workspace,sessionId}) {
  return (await preferenceStem(home,workspace,sessionId))+".schedule";
}

export async function scheduledFollowup(home, scope) {
  return (await readJson(await fileFor(home,scope),{})).schedule ?? null;
}

function scheduleFields(input,pausedTime) {
  const {prompt,nextAt,remaining,intervalMinutes,model,profile,cron} = input;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000)
    throw Error("Enter a follow-up of 1 to 8,000 characters.");
  if (!Number.isSafeInteger(nextAt) || (nextAt!==pausedTime && nextAt<=Date.now()) || nextAt>8640000000000000)
    throw Error("Choose a first run in the future.");
  if (!(cron && remaining === null) && (!Number.isInteger(remaining) || remaining < 1 || remaining > 10))
    throw Error("Choose between 1 and 10 runs.");
  const validInterval=Number.isInteger(intervalMinutes) && intervalMinutes>=1 && intervalMinutes<=43200;
  if (cron !== undefined) nextCronTime(cron, nextAt);
  if (remaining>1 && !cron && !validInterval)
    throw Error("Choose an interval of 1 minute to 30 days.");
  for (const route of [model,profile]) {
    if (route != null && (typeof route !== "string" || route.length > 256)) throw Error("Select a valid model or profile.");
  }
  return {id:randomUUID(),prompt:prompt.trim(),nextAt,remaining,...(cron ? {cron:cron.trim()} : {intervalMinutes:validInterval ? intervalMinutes : 20}),
    ...(model && {model}),...(profile && {profile})};
}

export async function scheduleFollowup(home, input) {
  const schedule = scheduleFields(input);
  return withSessionMetadata(home,input.workspace,input.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    if (data.schedule) throw Error("Cancel the existing follow-up before scheduling another.");
    return data.schedule = schedule;
  },"Scheduled follow-up",1000));
}

// Exceptions count from the next unclaimed run. Keep the public timer and
// prompt effective so existing hosts always show what will actually run.
function nextStart(schedule,at) {
  return schedule.cron ? nextCronTime(schedule.cron,at) : at+schedule.intervalMinutes*60000;
}

function applyExceptions(schedule,base,changes) {
  const {exceptions,series,...item}=schedule;
  if (!changes.length) return {...item,...base};
  const first=changes.find(change=>change.run===1);
  return {...item,series:base,exceptions:changes,prompt:first?.prompt ?? base.prompt,nextAt:first?.nextAt ?? base.nextAt};
}

function editOccurrence(current,{run,prompt,nextAt}) {
  if (!Number.isInteger(run) || run<1 || run>(current.remaining ?? 3)) throw Error("Select an upcoming run.");
  const validated=scheduleFields({...current,prompt,nextAt},current.paused ? current.nextAt : undefined);
  const base=current.series ?? {prompt:current.prompt,nextAt:current.nextAt};
  const changes=(current.exceptions ?? []).filter(change=>change.run!==run);
  let at=base.nextAt,previous=-Infinity;
  for (let n=1;n<=(current.remaining ?? 3);n++) {
    if (n===run && (validated.prompt!==base.prompt || nextAt!==at)) changes.push({run,prompt:validated.prompt,nextAt});
    const actual=changes.find(change=>change.run===n)?.nextAt ?? at;
    if (actual<=previous) throw Error("Keep the selected run between its previous and following runs.");
    previous=actual;
    if (n<(current.remaining ?? 3)) at=nextStart(current,at);
  }
  return applyExceptions({...current,id:validated.id,seriesId:current.seriesId ?? current.id},base,changes);
}

export async function editScheduledFollowup(home, input) {
  return withSessionMetadata(home,input.workspace,input.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    const current=data.schedule, expected=input.expected;
    if (!current || current.id!==expected?.id || current.nextAt!==expected.nextAt || current.remaining!==expected.remaining)
      throw Object.assign(Error("The schedule changed while you were editing. Review its latest details."), {
        code:"SCHEDULE_CHANGED", latest:current ?? null
      });
    if (input.run!==undefined) return data.schedule=editOccurrence(current,input);
    if (current.exceptions?.length && !input.replaceExceptions && input.preserveExceptions!==true)
      throw Error("This series has individual edits. Choose a run or review all remaining runs in Schedules.");
    // A replacement gets a new ID so any timer already offering the old run cannot claim it.
    let cron=current.cron;
    if (input.changeRecurringTime===true) {
      // Derive the new time from the reviewed local instant. The caller cannot
      // replace the day rule or convert an interval into a calendar schedule.
      const fields=cron?.trim().split(/\s+/);
      if (!fields || !fields.slice(0,2).every(value=>/^\d+$/.test(value)))
        throw Error("The schedule needs a fixed time of day to update the series.");
      const at=new Date(input.nextAt);
      cron=[at.getMinutes(),at.getHours(),...fields.slice(2)].join(" ");
    }
    const edited={...scheduleFields({...input,cron,model:current.model,profile:current.profile},
      current.paused ? current.nextAt : undefined),
      seriesId:current.seriesId ?? current.id,...(current.paused && {paused:true})};
    if (!current.exceptions?.length || input.replaceExceptions) return data.schedule=edited;
    const changes=[],base={nextAt:edited.nextAt,prompt:edited.prompt};
    let oldAt=current.series.nextAt,at=base.nextAt,previous=-Infinity;
    const count=edited.remaining ?? 3;
    if (current.exceptions.some(change=>change.run>count))
      throw Error("The new run count drops individual edits. Keep those runs or explicitly replace the edits.");
    for (let run=1;run<=count;run++) {
      const prior=current.exceptions.find(change=>change.run===run);
      const nextAt=prior && prior.nextAt!==oldAt ? prior.nextAt : at;
      const prompt=prior && prior.prompt!==current.series.prompt ? prior.prompt : base.prompt;
      if (nextAt<=previous) throw Error("Run "+run+" overlaps an individual edit. Check the times or replace the edits.");
      if (prompt!==base.prompt || nextAt!==at) changes.push({run,prompt,nextAt});
      previous=nextAt;
      if (run<count) {
        at=nextStart(edited,at);
        oldAt=nextStart(current,oldAt);
      }
    }
    return data.schedule=applyExceptions(edited,base,changes);
  },"Scheduled follow-up",1000));
}

// Suggest a future occurrence without consuming any missed runs. Day-based
// schedules retain their local hour even across a daylight-saving transition.
export function nextResumeTime({nextAt,cron,intervalMinutes,remaining},now=Date.now()) {
  if (nextAt>now) return nextAt;
  if (cron) return nextCronTime(cron,now);
  // A recurring series can also have one run left. Keep its saved interval.
  if (remaining===1 && intervalMinutes==null) return now+20*60000;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes<1 || intervalMinutes>43200)
    throw Error("Choose an interval of 1 minute to 30 days.");
  const interval=intervalMinutes*60000;
  if (intervalMinutes%1440) return nextAt+(Math.floor((now-nextAt)/interval)+1)*interval;
  const date=new Date(nextAt);
  const day=value=>Date.UTC(value.getFullYear(),value.getMonth(),value.getDate());
  const periods=Math.floor((day(new Date(now))-day(date))/interval);
  const occurrence=n=>{
    const target=new Date(date);
    return target.setDate(date.getDate()+n*(intervalMinutes/1440));
  };
  const candidate=occurrence(periods);
  return candidate>now ? candidate : occurrence(periods+1);
}

// Pause invalidates an already offered timer. Only an explicit resume with a
// future occurrence can rearm it, even when another host has the chat open.
export async function setFollowupPaused(home,scope,expected,paused,nextAt) {
  return withSessionMetadata(home,scope.workspace,scope.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    const item=data.schedule;
    if (!item || item.id!==expected?.id || item.nextAt!==expected.nextAt || item.remaining!==expected.remaining ||
        typeof paused!=="boolean" || !!item.paused===paused)
      throw Error("The schedule changed. Open it again.");
    if (!paused && (!Number.isSafeInteger(nextAt) || nextAt<=Date.now() || nextAt>8640000000000000))
      throw Error("Choose a future time to resume this follow-up.");
    item.seriesId ??= item.id;
    item.id=randomUUID();
    delete item.heldForReview;
    if (paused) item.paused=true;
    else {
      delete item.paused;
      if (item.exceptions) {
        const delta=nextAt-item.nextAt;
        item.series.nextAt+=delta;
        for (const change of item.exceptions) change.nextAt+=delta;
      }
      item.nextAt=nextAt;
    }
    return item;
  },"Scheduled follow-up",1000));
}

export async function cancelScheduledFollowup(home, scope, id, expected) {
  return withSessionMetadata(home,scope.workspace,scope.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    if (!data.schedule || data.schedule.id !== id || (expected &&
        (expected.nextAt!==data.schedule.nextAt || expected.remaining!==data.schedule.remaining)))
      throw Error("The schedule changed. Open it again.");
    delete data.schedule;
  },"Scheduled follow-up",1000));
}

// Inspection belongs to the displayed occurrence, including across windows and restarts.
// Serialize it with claims so a timer already offered by another host also sees the hold.
export async function holdDueFollowup(home, scope, expected, hold) {
  return withSessionMetadata(home,scope.workspace,scope.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    const item=data.schedule;
    if (!item || item.id!==expected?.id || item.nextAt!==expected.nextAt ||
        item.remaining!==expected.remaining || item.nextAt>Date.now() || item.paused)
      throw Error("This follow-up changed. Review its updated time before running it.");
    if (hold) item.heldForReview=true;
    else delete item.heldForReview;
  },"Scheduled follow-up",1000));
}

// Called only after obtaining the conversation writer lock. Commit the occurrence
// before dispatch so reopening the same chat cannot repeat an external action.
export async function claimScheduledFollowup(home, scope, id) {
  return updateFile(await fileFor(home,scope),{},data=>{
    const now = Date.now(), current = data.schedule;
    if (!current || current.id !== id || current.nextAt > now || current.heldForReview || current.paused) return null;
    if (current.remaining === 1) delete data.schedule;
    else if (current.exceptions?.length) {
      const remaining=current.remaining===null ? null : current.remaining-1;
      const changes=current.exceptions.filter(x=>x.run>1).map(x=>({...x,run:x.run-1}));
      const nextAt=nextStart(current,current.series.nextAt);
      data.schedule=applyExceptions({...current,remaining},{...current.series,nextAt},changes);
      // A missed occurrence must never dispatch a burst of overdue turns.
      if (data.schedule.nextAt<=now) {
        const future=nextStart(current,now);
        const delta=future-data.schedule.nextAt;
        data.schedule.nextAt=future;
        if (data.schedule.series) data.schedule.series.nextAt+=delta;
        for (const change of changes) change.nextAt+=delta;
      }
    }
    else data.schedule = {...current,remaining:current.remaining===null ? null : current.remaining-1,
      nextAt:current.cron ? nextCronTime(current.cron,now) : now + current.intervalMinutes*60000};
    return current;
  },"Scheduled follow-up",1000);
}

export async function manageCronJob(home, scope, args) {
  if (args?.action === "schedule") {
    const {prompt, cron, delayMinutes, intervalMinutes, runs} = args;
    if ((cron !== undefined) === (delayMinutes !== undefined) || (cron !== undefined && intervalMinutes !== undefined))
      throw Error("Choose either cron or delayMinutes with an optional intervalMinutes.");
    if (delayMinutes !== undefined && (!Number.isInteger(delayMinutes) || delayMinutes < 1 || delayMinutes > 43200))
      throw Error("Choose a first run 1 minute to 30 days from now.");
    if (intervalMinutes !== undefined && (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 43200))
      throw Error("Choose an interval of 1 minute to 30 days.");
    if (runs === null || (intervalMinutes !== undefined && runs === undefined))
      throw Error("Specify a total count of 1 to 10 scheduled occurrences.");
    const nextAt = cron !== undefined ? nextCronTime(cron) : Date.now() + delayMinutes * 60000;
    const item = await scheduleFollowup(home,{...scope,prompt,cron,nextAt,remaining:runs ?? (cron ? null : 1),intervalMinutes});
    return {status:"scheduled",item};
  }
  const item = await scheduledFollowup(home,scope);
  if (args?.action === "status") return {status:item?.paused ? "paused" : item ? "scheduled" : "none",item};
  if (!item) throw Error("This conversation has no scheduled follow-up.");
  if (args?.action === "cancel") {
    await cancelScheduledFollowup(home,scope,item.id,item);
    return {status:"cancelled"};
  }
  if (args?.action !== "run_now") throw Error("Choose schedule, run_now, status or cancel.");
  if (item.paused) throw Error("Resume this paused follow-up in Schedules first.");
  return withSessionMetadata(home,scope.workspace,scope.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    const current=data.schedule;
    if (current?.id!==item.id || current.nextAt!==item.nextAt || current.remaining!==item.remaining ||
        current.heldForReview!==item.heldForReview)
      throw Error("The schedule changed. Review it again.");
    delete current.heldForReview;
    current.nextAt=Math.min(current.nextAt,Date.now());
    return {status:"queued for dispatch when the chat is open and idle",item:current};
  },"Scheduled follow-up",1000));
}
