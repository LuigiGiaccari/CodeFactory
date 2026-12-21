// Some chat gateways put a reasoning prefix in content instead of a separate
// response field. Recognize it only before the answer. Tags in Markdown code,
// quoted examples, and ordinary prose after that point are literal output.
const tags = [
  {open:"<think>",close:/<\/think>/i},
  {open:"<thinking>",close:/<\/thinking>/i},
];

export function replyTextReader() {
  let pending = "", activeTag, stripped = false, inAnswer = false;
  return function read(chunk, finished = false) {
    if (inAnswer) return chunk;
    pending += chunk;
    for (;;) {
      if (activeTag) {
        const closing = activeTag.close.exec(pending);
        if (!closing) {
          // A closing delimiter can span packets. Discard its hidden contents.
          pending = pending.slice(-activeTag.open.length);
          return "";
        }
        pending = pending.slice(closing.index + closing[0].length);
        activeTag = undefined;
      }
      if (stripped) pending = pending.replace(/^[\r\n]+/, "");
      const start = pending.trimStart();
      const prefix = start.slice(0, 10).toLowerCase();
      const tag = tags.find(candidate => prefix.startsWith(candidate.open));
      if (tag) {
        stripped = true;
        activeTag = tag;
        pending = start.slice(tag.open.length);
        continue;
      }
      if (!finished && tags.some(candidate => candidate.open.startsWith(prefix))) return "";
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
