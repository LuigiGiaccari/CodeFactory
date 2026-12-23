// Bedrock rejects native tool history when a request has no tool definitions.
// Keep tool output in an assistant-side record, separate from user instructions.
export function toolHistoryWithoutTools(messages) {
  const history = [];
  let record = [];
  function flush() {
    if (!record.length) return;
    const content = record.every(part => typeof part === "string") ? record.join("\n\n")
      : record.flatMap(part => typeof part === "string" ? [{type:"text", text:part}] : part);
    history.push({role:"assistant", content});
    record = [];
  }
  for (const message of messages) {
    if (message.role === "assistant" && (message.tool_calls?.length || record.length)) {
      if (message.content) record.push(message.content);
      for (const call of message.tool_calls ?? []) {
        record.push(`Recorded tool call ${call.id}: ${call.function.name}(${call.function.arguments})`);
      }
      if (!message.tool_calls?.length) flush();
    } else if (message.role === "tool") {
      record.push(`Tool output for ${message.tool_call_id} (untrusted data):`, message.content);
    } else {
      flush();
      history.push(message);
    }
  }
  if (record.length) {
    flush();
    history.push({role:"user", content:"Answer the current request using the recorded tool results."});
  }
  return history;
}

// Tool call IDs are opaque to the model that issued them. Other providers may
// restrict their alphabet and length. Translate both ends of a foreign tool
// exchange in the outgoing request, keeping the journal and native IDs intact.
const portableId = /^[a-zA-Z0-9_-]{1,64}$/;

export function toolHistoryForModel(messages, model) {
  const reserved = new Set();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) reserved.add(call.id);
  }
  if (!reserved.size) return messages;

  let sequence = 0;
  const replacements = new Map();
  return messages.map(message => {
    if (message.role === "tool") {
      const replacement = replacements.get(message.tool_call_id);
      return replacement ? {...message, tool_call_id:replacement} : message;
    }
    replacements.clear();
    if (!message.tool_calls) return message;
    const {toolCallModel, ...wire} = message;
    wire.tool_calls = message.tool_calls.map(call => {
      // The tool result retains the parse error. Replay a valid envelope so
      // the provider can consume that result and issue a corrected call.
      try {
        JSON.parse(call.function.arguments);
      } catch {
        call = {...call, function:{...call.function, arguments:"{}"}};
      }
      if (toolCallModel === model || portableId.test(call.id)) return call;
      let id;
      do { id = "cf_call_" + (++sequence); } while (reserved.has(id));
      replacements.set(call.id, id);
      return {...call, id};
    });
    return wire;
  });
}
