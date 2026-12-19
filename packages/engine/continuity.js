// Small, verbatim anchors survive repeated compactions. Message numbers refer
// to the complete local transcript, including tool calls and responses.
const groups = ["Goal","Constraint","Decision","Action","Result","Open"];
const weights = {Goal:1,Constraint:4,Decision:3,Action:3,Result:3,Open:2};

export function excerpt(text, max) {
  if (max<=0) return "";
  if (text.length <= max) return text;
  const head = Math.ceil((max-1)*0.65);
  return text.slice(0,head) + "…" + text.slice(text.length-(max-head-1));
}

export function continuityNotes(previous, messages, start, end, clean=text=>text, offset=0) {
  const notes = Object.fromEntries(groups.map(name=>[name,[]]));
  function remember(group, number, value) {
    if (!value) return;
    const text = excerpt(clean(value.trim()),220);
    if (!text || notes[group].some(n => n.text === text)) return;
    const entries = notes[group];
    if (group==="Goal" && entries.length) return;
    entries.push({number,text});
    // Keep an early invariant and rotate newer observations independently.
    if (entries.length>weights[group]) entries.splice(1,1);
  }
  for (const group of groups)
    for (const {number,text} of previous?.[group] ?? []) remember(group,number,text);
  for (let i=start;i<end;i++) {
    const message = messages[i], number = offset+i+1, body = message.content;
    if (typeof body === "string" && body.trim()) {
      if (message.role === "user") remember("Goal",number,body);
      if (message.role === "assistant") remember("Result",number,body);
      if (message.role === "tool" && /^(?:Tool failed|Exit code|Command |Wrote |Replaced )/i.test(body))
        remember("Result",number,body);
      if (message.role === "user" || message.role === "assistant") {
        for (const line of body.matchAll(/[^\n.!?]+[.!?]?/g)) {
          if (message.role === "user" && /\b(must|never|required?|preserve|do not|only|without|avoid|keep)\b/i.test(line[0]))
            remember("Constraint",number,line[0]);
          if (/\b(decided|decision|chosen|agreed|selected|use instead)\b/i.test(line[0]))
            remember("Decision",number,line[0]);
          if (/\b(todo|pending|remaining|blocked|unresolved|next step|still need)\b/i.test(line[0]))
            remember("Open",number,line[0]);
        }
      }
    }
    for (const call of message.tool_calls ?? []) {
      let args;
      try { args = JSON.parse(call.function.arguments); } catch { /* malformed requests may be journaled */ }
      const target = typeof args?.path === "string" ? " " + args.path : "";
      remember("Action",number,call.function.name + target);
    }
  }
  return notes;
}

export function renderNotes(notes, max) {
  const rows = [];
  // Give each category one line before spending the rest on alternatives.
  for (let depth=0;depth<4;depth++) for (const group of groups) {
    const entries = notes[group];
    const item = depth===0 ? entries[0] : entries[entries.length-depth];
    if (depth>=entries.length || !item) continue;
    rows.push(group+" [m"+item.number+"]: "+item.text);
  }
  if (!rows.length) return "";
  const lineLimit = Math.max(36,Math.floor(max/Math.min(rows.length,groups.length))-1);
  const lines = [];
  let size = 0;
  for (const row of rows) {
    const line = excerpt(row,lineLimit);
    if (size+line.length+1>max) break;
    lines.push(line);
    size+=line.length+1;
  }
  return lines.join("\n");
}
