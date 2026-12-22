import { privateToolArguments } from "./rules.js";

export const DEFAULT_CONVERSATION_BUDGET = Object.freeze({currency:"USD", amount:5});

// V8 slices can keep the entire source string alive. Detach a shortened
// preview, including on Windows where usage text may contain lone surrogates.
function prefix(text,length) {
  return Buffer.from(text.slice(0,length),"utf16le").toString("utf16le");
}

// Previews stay in this engine instance. Retain the instruction and most
// recent context even when a large conversation exceeds the preview budget.
export function requestInspector() {
  const conversations = new Map();
  const keyOf = (root,id) => JSON.stringify([root,id]);
  function capture(root,id,kind,body,clean) {
    let remaining=48000, truncated=false;
    const sections=[];
    function add(label,text) {
      if (!remaining) { truncated=true; return; }
      const safeLabel=prefix(clean(label),128);
      const safe=clean(String(text).replace(/data:image\/[^\s,]+;base64,[A-Za-z0-9+/=]+/gi,"[image omitted]"));
      const length=Math.min(Math.max(0,remaining-safeLabel.length),4000,safe.length);
      truncated ||= length<safe.length;
      sections.push({label:safeLabel,text:prefix(safe,length),truncated:length<safe.length});
      remaining=Math.max(0,remaining-length-safeLabel.length);
    }
    const messages=body.messages ?? [];
    if (kind==="routing-decision") {
      add("Decision input",body.input);
      add("Routing questions",JSON.stringify(body.questions));
    }
    const namedTools=new WeakMap();
    let batch=new Map();
    for (const message of messages) {
      if (message.role==="tool") namedTools.set(message,batch.get(message.tool_call_id));
      else batch=new Map((message.tool_calls ?? []).map(call=>[call.id,call.function?.name]));
    }
    const recent=messages.filter(m=>m.role!=="system");
    const systems=messages.filter(m=>m.role==="system");
    truncated ||= recent.length>48 || systems.length>4;
    const show = message => {
      const tool=namedTools.get(message);
      const privateTool=message.role==="tool" && (!tool || ["recall_memory","save_memory","chat_evidence"].includes(tool));
      let text=privateTool ? "[private tool result]" : Array.isArray(message.content)
        ? message.content.map(part=>part.type==="text" ? part.text : "[media included]").join("\n")
        : message.content ?? "";
      for (const call of message.tool_calls ?? []) {
        const name=call.function?.name;
        const args=["recall_memory","save_memory","chat_evidence"].includes(name) ? "[private arguments]" :
          privateToolArguments(call.function?.arguments ?? "",clean);
        text+="\nTool call: "+name+" "+args;
      }
      add(message.role+(tool ? " · "+tool : ""),text);
    };
    for (const m of systems.slice(0,4)) show(m);
    if (body.tools?.length) add("Available tools",body.tools.map(t=>t.function?.name).join(", "));
    for (const m of recent.slice(-48).reverse()) show(m);
    for (const tool of body.tools ?? []) add("Tool definition · "+tool.function?.name,JSON.stringify(tool.function));
    const key=keyOf(root,id), previous=conversations.get(key) ?? [];
    conversations.delete(key);
    conversations.set(key,[{model:body.model,kind,at:new Date().toISOString(),sections,truncated},...previous.slice(0,2)]);
    if (conversations.size>12) conversations.delete(conversations.keys().next().value);
  }
  return {capture,read:(root,id)=>structuredClone(conversations.get(keyOf(root,id)) ?? [])};
}

export function checkedBudget(value) {
  if (value === null) return null;
  if (typeof value?.currency !== "string" || !/^[a-z]{3}$/i.test(value.currency) ||
      !Number.isFinite(value.amount) || value.amount <= 0 || value.amount > Number.MAX_SAFE_INTEGER)
    throw Error("Enter a three-letter currency and a positive spending threshold.");
  return {currency:value.currency.toUpperCase(),amount:value.amount};
}

export function budgetPause(limit,cost) {
  const group=cost.currencies.find(item=>item.currency===limit.currency);
  if (!group || group.total<limit.amount) return;
  const next=Number((group.total+limit.amount).toPrecision(15));
  return {...limit,spent:group.total,next,display:cost.display};
}

export function affordableOutputTokens(pricing,budget,cost,estimatedInputTokens,target) {
  if (!budget || pricing?.currency !== budget.currency) return {outputTokens:target};
  const inputRates=[pricing.inputPerMillion,pricing.cacheReadPerMillion ?? pricing.inputPerMillion,
    pricing.cacheWritePerMillion ?? pricing.inputPerMillion];
  if (![...inputRates,pricing.outputPerMillion].every(rate=>Number.isFinite(rate) && rate>=0)) return {outputTokens:target};

  // Pending input may be entirely uncached, read from cache or written to it.
  const inputRate=Math.max(...inputRates);
  const inputCost=estimatedInputTokens * (inputRate / 1_000_000);
  const outputCost=pricing.outputPerMillion / 1_000_000;
  const minimumCost=inputCost+outputCost;
  if (inputRate===0 && outputCost===0) return {outputTokens:target,minimumCost};
  const spent=cost.currencies.find(group=>group.currency===budget.currency)?.total ?? 0;
  const remaining=budget.amount-spent;
  if (remaining<minimumCost) return {outputTokens:0,minimumCost};
  const affordable=outputCost===0 ? target : Math.max(1,Math.floor((remaining-inputCost)/outputCost));
  return {outputTokens:Math.min(target,affordable),minimumCost};
}
