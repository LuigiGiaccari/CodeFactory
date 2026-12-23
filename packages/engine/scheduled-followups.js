import { randomUUID } from "node:crypto";
import { readJson, updateFile } from "./private-json.js";
import { preferenceStem, withSessionMetadata } from "./sessions.js";

export const stopScheduleTool = {type:"function",function:{name:"finish_scheduled_followups",
  description:"Cancel the remaining runs of this schedule when the user's stated stop condition is satisfied.",
  parameters:{type:"object",properties:{},additionalProperties:false}}};

async function fileFor(home, {workspace,sessionId}) {
  return (await preferenceStem(home,workspace,sessionId))+".schedule";
}

export async function scheduledFollowup(home, scope) {
  return (await readJson(await fileFor(home,scope),{})).schedule ?? null;
}

function scheduleFields(input) {
  const {prompt,nextAt,remaining,intervalMinutes,model,profile} = input;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000)
    throw Error("Enter a follow-up of 1 to 8,000 characters.");
  if (!Number.isSafeInteger(nextAt) || nextAt <= Date.now() || nextAt > 8640000000000000)
    throw Error("Choose a first run in the future.");
  if (!Number.isInteger(remaining) || remaining < 1 || remaining > 10)
    throw Error("Choose between 1 and 10 runs.");
  const validInterval=Number.isInteger(intervalMinutes) && intervalMinutes>=1 && intervalMinutes<=43200;
  if (remaining>1 && !validInterval)
    throw Error("Choose an interval of 1 minute to 30 days.");
  for (const route of [model,profile]) {
    if (route != null && (typeof route !== "string" || route.length > 256)) throw Error("Select a valid model or profile.");
  }
  return {id:randomUUID(),prompt:prompt.trim(),nextAt,remaining,intervalMinutes:validInterval ? intervalMinutes : 20,
    ...(model && {model}),...(profile && {profile})};
}

export async function scheduleFollowup(home, input) {
  const schedule = scheduleFields(input);
  return withSessionMetadata(home,input.workspace,input.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    if (data.schedule) throw Error("Cancel the existing follow-up before scheduling another.");
    return data.schedule = schedule;
  },"Scheduled follow-up",1000));
}

export async function editScheduledFollowup(home, input) {
  return withSessionMetadata(home,input.workspace,input.sessionId,stem=>updateFile(stem+".schedule",{},data=>{
    const current=data.schedule, expected=input.expected;
    if (!current || current.id!==expected?.id || current.nextAt!==expected.nextAt || current.remaining!==expected.remaining)
      throw Object.assign(Error("The schedule changed while you were editing. Review its latest details."), {
        code:"SCHEDULE_CHANGED", latest:current ?? null
      });
    // A replacement gets a new ID so any timer already offering the old run cannot claim it.
    return data.schedule={...scheduleFields({...input,model:current.model,profile:current.profile}),seriesId:current.seriesId ?? current.id};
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
        item.remaining!==expected.remaining || item.nextAt>Date.now())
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
    if (!current || current.id !== id || current.nextAt > now || current.heldForReview) return null;
    if (current.remaining === 1) delete data.schedule;
    else data.schedule = {...current,remaining:current.remaining-1,nextAt:now + current.intervalMinutes*60000};
    return current;
  },"Scheduled follow-up",1000);
}
