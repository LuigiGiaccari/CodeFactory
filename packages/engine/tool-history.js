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
    if (toolCallModel === model) return wire;
    wire.tool_calls = message.tool_calls.map(call => {
      if (portableId.test(call.id)) return call;
      let id;
      do { id = "cf_call_" + (++sequence); } while (reserved.has(id));
      replacements.set(call.id, id);
      return {...call, id};
    });
    return wire;
  });
}
