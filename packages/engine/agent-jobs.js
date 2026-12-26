import { setTimeout as delay } from "node:timers/promises";
import { excerpt } from "./continuity.js";
import { terminal } from "./job-store.js";
import { jobActions } from "./jobs.js";

const id = {type:"string", description:"Job ID from this conversation."};
function tool(name,description,properties,required) {
  return {type:"function",function:{name,description,parameters:{
    type:"object",properties,required,additionalProperties:false,
  }}};
}

export const jobTools = [
  tool("start_job","Start a long-running command on the workspace host with command approval. Arguments may reference absolute paths on other local drives. Use job_output to wait for its result.",
    {command:{type:"string"},args:{type:"array",items:{type:"string"}}},["command","args"]),
  tool("list_jobs","List the latest background jobs in this conversation.",{},[]),
  tool("job_output","Read bounded output and observed exit status. Optionally wait for completion (up to 600 seconds).",
    {id,waitSeconds:{type:"integer",minimum:0,maximum:600}},["id"]),
  tool("cancel_job","Request termination of one background job in this conversation.",{id},["id"]),
];

export function turnJobTools({home,root,session,start,signal,approveCommand,onCommand,onJobStarted,prepareLesson}) {
  const jobs = jobActions(home,{root,session,start,prepareLesson});
  const scope = {workspace:root,sessionId:session.sessionId,signal};
  let started = 0;
  const observed = new Set();
  async function record(result) {
    if (!onCommand || observed.has(result.id) || !terminal(result.state) ||
      (!Number.isInteger(result.exitCode) && !result.signal)) return;
    observed.add(result.id);
    await onCommand(result,{jobId:result.id,combinedOutput:true,exitCode:result.exitCode ?? null,
      terminationSignal:result.signal ?? null,timedOut:false,truncated:result.truncated,
      stdout:result.output,stderr:""},result.state==="cancelled");
  }
  return async call => {
    const args = JSON.parse(call.arguments);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("Provide an object of job arguments.");
    signal?.throwIfAborted();
    if (call.name === "start_job") {
      if (started >= 4) throw Error("A turn can start at most four background jobs.");
      const job = await jobs.startJob({...scope,command:args.command,args:args.args,approveCommand});
      const {id,state,exitCode} = job;
      started++;
      onJobStarted?.({sessionId:scope.sessionId,job});
      if (terminal(state)) await record(await jobs.jobOutput({...scope,id}));
      return {id,state,exitCode,...(job.lessonWarning && {lessonWarning:job.lessonWarning})};
    }
    if (call.name === "list_jobs") {
      const records = await jobs.jobs(scope);
      return {total:records.length,jobs:records.slice(0,32).map(({id,command,args,state,exitCode})=>({
        id, command:excerpt(command,256), argumentsPreview:excerpt(JSON.stringify(args),256), state, exitCode,
      }))};
    }
    const selection = {...scope,id:args.id};
    if (call.name === "cancel_job") {
      const current = await jobs.jobStatus(selection);
      if (terminal(current.state)) return {id:current.id,state:current.state,exitCode:current.exitCode};
      const approved = await approveCommand?.({workspace:root,command:"Cancel background job",args:[current.id,current.command,...current.args]});
      signal?.throwIfAborted();
      if (approved !== true) throw Error("The user did not approve cancelling this job.");
      const {id,state,exitCode,cancelRequested} = await jobs.cancelJob(selection);
      if (terminal(state)) await record(await jobs.jobOutput(selection));
      return {id,state,exitCode,cancelRequested};
    }
    const seconds = args.waitSeconds ?? 0;
    if (!Number.isInteger(seconds) || seconds<0 || seconds>600) throw Error("Choose a wait from 0 to 600 seconds.");
    const until = Date.now()+seconds*1000;
    let result = await jobs.jobOutput(selection);
    while (!terminal(result.state) && Date.now()<until) {
      await delay(Math.min(1000,Math.max(1,until-Date.now())),undefined,{signal});
      result = await jobs.jobOutput(selection);
    }
    const {id,state,output,truncated,exitCode,error,signal:exitSignal} = result;
    await record(result);
    return {id,state,output,truncated,exitCode,error,signal:exitSignal,...(result.lessonWarning && {lessonWarning:result.lessonWarning})};
  };
}
