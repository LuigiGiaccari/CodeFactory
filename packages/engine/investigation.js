import { excerpt } from "./continuity.js";
import { tryWorkerModels, workerRecovery } from "./model-operation.js";

const maxTasks = 3;
const inspectionRounds = 8;
const maxInspections = 24;
const readNames = new Set(["read_file","search_workspace","project_read","project_search"]);

export const investigationTool = {type:"function",function:{
  name:"investigate",
  description:"Scope a repository subproblem or investigate independent questions in parallel when a short finding with sources will keep lengthy inspection out of the conversation. Handle simple lookups and dependent steps directly. Up to three questions per turn.",
  parameters:{type:"object",properties:{questions:{type:"array",minItems:1,maxItems:maxTasks,
    items:{type:"string",minLength:1,maxLength:2000}},
    model:{type:"string",description:"The concrete model requested for these questions. Omit for automatic worker selection."}},
    required:["questions"],additionalProperties:false},
}};

const instruction = "Investigate with read-only tools at the requested revision. Follow callers into the owning repository and check existing behavior and its consumers. Open the implementation behind search hits before recommending changes. Cite repository, commit, file and line. Separate observed costs from estimated gains and identify what remains unverified.";

export function turnInvestigations({tools,read,callModel,rules,select,signal,subagent,cleanQuestion=question=>question}) {
  const allowed = tools.filter(tool => readNames.has(tool.function.name));
  const available = new Set(allowed.map(tool => tool.function.name));
  let remaining = maxTasks;
  // Provider calls can overlap. Hosts have a single approval dialog, so file
  // operations (and the corresponding scoped instruction updates) take turns.
  let reads = Promise.resolve();
  function readOne(call, reserveInspection) {
    const operation = reads.then(() => {
      signal?.throwIfAborted();
      return read(call,reserveInspection);
    });
    reads = operation.catch(() => {});
    return operation;
  }

  async function investigate(question,requestedModel) {
    const history = [{role:"user",content:question}];
    let calls = 0, inspections = 0, priorRoute;
    function reserveInspection() {
      if (inspections >= maxInspections) return false;
      inspections++;
      return true;
    }
    async function run(observer) {
      for (let turn=0;turn<=inspectionRounds;turn++) {
        signal?.throwIfAborted();
        const definitions = turn < inspectionRounds && inspections < maxInspections ? allowed : [];
        const summary = turn > 0 && !definitions.length && "Summarize the inspections recorded below. Report any remaining questions.";
        const messages = [{role:"system",content:[instruction,summary,await rules()].filter(Boolean).join("\n\n")},...history];
        const route = await select(question,requestedModel,messages,definitions,priorRoute);
        const {id,response} = await tryWorkerModels(route.candidates,signal,id=>observer.attempt(id,async ()=>{
          calls++;
          const response = await callModel(messages,definitions,{id,route,operationRecovery:error=>workerRecovery(route.candidates,id,error)});
          if (!response.text?.trim() && !response.toolCalls?.length) {
            const error=Object.assign(Error("The investigator returned no answer."),
              {retryable:!response.receivedRefusal && response.finishReason!=="content_filter"});
            await response.recordUnusable?.(workerRecovery(route.candidates,id,error));
            throw error;
          }
          return {id,response};
        }));
        priorRoute = {...route,model:id};
        const requested = response.toolCalls ?? [];
        if (response.text) observer.message("Assistant",response.text);
        if (!requested.length) {
          return {question,status:"completed",model:id,answer:excerpt(response.text.trim(),4000),calls,inspections};
        }
        if (!definitions.length)
          throw Error("The investigation exceeded its inspection limit.");
        // Bound total work across the investigation. A batch of independent
        // reads can consume the remaining allowance and still yield a summary.
        const batch = requested.slice(0,maxInspections-inspections);
        history.push({role:"assistant",content:null,toolCallModel:id,tool_calls:batch.map(({id,name,arguments:args})=>
          ({id,type:"function",function:{name,arguments:args.length<=5000 ? args : "{}"}}))});
        for (const call of batch) {
          const oversized = call.arguments.length > 5000;
          observer.tool(call,available.has(call.name) && !oversized);
          let result = "This investigation permits only the listed read tools.";
          if (oversized) result = "Supply shorter inspection arguments (up to 5000 characters).";
          else if (available.has(call.name) && reserveInspection()) {
            try { result = (await readOne(call,reserveInspection)).content; }
            catch (error) { signal?.throwIfAborted(); result = "Read failed: " + error.message; }
          } else if (available.has(call.name)) result = "The investigation reached its inspection limit.";
          const content = excerpt(result,4000);
          history.push({role:"tool",tool_call_id:call.id,content});
          observer.message("Tool result",content);
        }
      }
    }
    try { return await subagent("Investigation",question,run); }
    catch (error) {
      signal?.throwIfAborted();
      return {question,status:"failed",error:excerpt(error.message,400),calls,inspections};
    }
  }

  return async call => {
    const {questions,model} = JSON.parse(call.arguments);
    if (!Array.isArray(questions) || !questions.length || questions.length>remaining ||
      questions.some(question=>typeof question!=="string" || !question.trim() || question.length>2000))
      throw Error("Supply one to three short investigation questions. At most three are allowed in a turn.");
    remaining -= questions.length;
    // Wait for every child to settle (including cancellation and its usage
    // write) before the parent can save its final transcript or release its lock.
    const settled = await Promise.allSettled(questions.map(question=>investigate(cleanQuestion(question),model)));
    signal?.throwIfAborted();
    return settled.map(item => {
      if (item.status === "rejected") throw item.reason;
      return item.value;
    });
  };
}
