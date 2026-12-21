import { randomUUID } from "node:crypto";
import { excerpt } from "./continuity.js";
import { visibleReplyText } from "./visible-reply.js";
import { privateToolArguments } from "./rules.js";

// Each worker has its own public exchange. System instructions and provider
// reasoning never enter the conversation inspector or its saved transcript.
export function trackSubagents({callerModel,clean,signal,onUpdate,store}) {
  let sequence = 0;
  return async (kind,task,run) => {
    const prompt = clean(task);
    const agent = {id:randomUUID(),kind,callerModel:callerModel(),title:excerpt(prompt.trim().split(/\r?\n/,1)[0],120),
      sequence:sequence++,startedAt:Date.now(),status:"running"};
    const messages = [];
    function append(role,text) {
      if (!text) return;
      const message = {role,text};
      messages.push(message);
      onUpdate?.({...agent,message});
    }
    append("Task",prompt);
    const observer = {
      message(role,text) {
        append(role,clean(role === "Assistant" ? visibleReplyText(text) : text));
      },
      tool(call,allowed) {
        const args = allowed ? privateToolArguments(call.arguments,clean) : "";
        append("Tool call",clean([call.name,args].filter(Boolean).join(" ")));
      },
      async attempt(model,request) {
        if (model !== agent.model) {
          agent.model = model;
          append("Model",model);
        }
        try { return await request(); }
        catch (error) {
          if (!signal?.aborted) append("Request failed",clean(error.message));
          throw error;
        }
      },
    };
    try {
      const result = await run(observer);
      agent.status = "completed";
      return result;
    } catch (error) {
      agent.status = signal?.aborted ? "cancelled" : "failed";
      const reason = clean(error.message);
      if (messages.at(-1)?.text !== reason) append("Status",reason);
      throw error;
    } finally {
      agent.finishedAt = Date.now();
      onUpdate?.({...agent});
      await store(agent,messages);
    }
  };
}
