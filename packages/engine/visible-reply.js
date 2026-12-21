// Some chat gateways put a reasoning prefix in content instead of a separate
// response field. Recognize it only before the answer. Tags in Markdown code,
// quoted examples, and ordinary prose after that point are literal output.
const tags = ["<think>", "<thinking>"];

export function replyTextReader() {
  let pending = "", closing = "", stripped = false, inAnswer = false;
  return function read(chunk, finished = false) {
    if (inAnswer) return chunk;
    pending += chunk;
    for (;;) {
      if (closing) {
        const index = pending.toLowerCase().indexOf(closing);
        if (index < 0) {
          // A closing delimiter can span packets. Discard its hidden contents.
          pending = pending.slice(1 - closing.length);
          return "";
        }
        pending = pending.slice(index + closing.length);
        closing = "";
      }
      if (stripped) pending = pending.replace(/^[\r\n]+/, "");
      const start = pending.trimStart();
      const prefix = start.slice(0, 10).toLowerCase();
      const tag = tags.find(candidate => prefix.startsWith(candidate));
      if (tag) {
        stripped = true;
        closing = "</" + tag.slice(1);
        pending = start.slice(tag.length);
        continue;
      }
      if (!finished && tags.some(candidate => candidate.startsWith(prefix))) return "";
      inAnswer = true;
      const visible = pending;
      pending = "";
      return visible;
    }
  };
}

export function visibleReplyText(text) {
  return /^\s*<think(?:ing)?>/i.test(text) ? replyTextReader()(text, true) : text;
}
