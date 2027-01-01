const header = /^(?:please\s+)?(?:say|send|relay|dispatch|assign|delegate)\s+(?:(?:these|the following)\s+)?(?:things|messages|tasks|requests)\s+to\s+(?:(?:the|these|different|specific|following|named)\s+)*models\s*:?\s*$/i;
export function unquote(text) {
  return text.trim().replace(/^(["'\x60])(.*)\1$/u,"$2").replace(/^“(.*)”$|^‘(.*)’$/u,"$1$2");
}

// Both direct dispatch and tool routing must ignore commands quoted as data.
// Consume escaped delimiters together. An apostrophe after a letter or digit
// cannot start a quotation (employees' feedback, don't).
export const quotedDraft = new RegExp([
  /```[\s\S]*?(?:```|$)/, /(?:^|\n)[ \t]*>[^\n]*/,
  /"(?:\\[^\n]|[^"\\\n])*"/,
  /(?<![\p{L}\p{N}])'(?:\\[^\n]|[^'\\\n]|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])/u,
  /“[^”\n]*”/, /‘(?:[^’\n]|’(?=[\p{L}\p{N}]))*’(?![\p{L}\p{N}])/u,
  /\x60(?:\\[^\n]|[^\x60\\\n])*\x60/,
].map(pattern=>pattern.source).join("|"),"gu");

function assignment(line, hasHeader) {
  const item = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
  const delivery = /^(?:please\s+)?(?:say|send|relay)\s+(.+)\s+to\s+(.+)$/i.exec(item);
  const request = /^(?:please\s+)?(?:ask|consult|use)\s+(.+?)\s+to\s+(.+)$/i.exec(item);
  const label = hasHeader && /^([^:]+):\s*(.+)$/.exec(item);
  let target, message;
  if (delivery) [,message,target] = delivery;
  else if (request) [,target,message] = request;
  else if (label) [,target,message] = label;
  else return;
  const model = unquote(target.replace(/^(?:the\s+)?model\s+/i,"").replace(/[.!?]$/,""));
  const task = unquote(message);
  if (model && task) return {model,task,delivery:Boolean(delivery),explicit:hasHeader || /^(?:the\s+)?model\s+/i.test(target)};
}

// Only a complete, self-contained set of assignments in the user's own text
// can schedule calls here. Leave mixed requests and quoted examples to the caller.
export function parseModelAssignments(prompt) {
  if (!/^(?:[-*+]\s+|\d+[.)]\s+)?(?:please\s+)?(?:ask|consult|use|say|send|relay|dispatch|assign|delegate)\b/i.test(prompt.trimStart())) return;
  const lines = prompt.trim().split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const hasHeader = header.test(lines[0]);
  if (hasHeader) lines.shift();
  if (!lines.length) return;
  const separator = /(?:[,;]\s*(?:and\s+)?(?:then\s+)?|\band\s+(?:then\s+)?|\bthen\s+)(?=(?:please\s+)?(?:ask|consult|use|say|send|relay)\s)/gi;
  const clauses = [];
  for (const line of lines) {
    // Locate separators outside quoted messages, then slice the original
    // text so contractions and commands quoted as data reach the right model.
    if (line.includes("```")) return;
    const outside = line.replace(quotedDraft,part=>"_".repeat(part.length));
    if (/["“”‘\x60]|(?<![\p{L}\p{N}])'/u.test(outside)) return;
    let start = 0;
    for (const match of outside.matchAll(separator)) {
      clauses.push(line.slice(start,match.index));
      start = match.index + match[0].length;
    }
    clauses.push(line.slice(start));
  }
  const leadingUse = !hasHeader && /^(?:please\s+)?use\s/i.test(clauses[0]);
  if (leadingUse && clauses.length === 1) return;
  const items = clauses.map(line=>assignment(line,hasHeader));
  if (items.some(item=>!item)) return;
  return {items,leadingUse};
}
