// Keep line terminators in the comparison. A final newline, a BOM, and a
// change from CRLF to LF must all be visible when approving a replacement.
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    const end = match.index + match[0].length;
    lines.push(text.slice(start,end));
    if (lines.length > 40000) return;
    start = end;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines.length <= 40000 ? lines : undefined;
}

// Myers line diff. Each frontier contains the furthest reachable old line
// on each diagonal. Cap the trace for unrelated files; their unmatched
// middle can still be reviewed as one contiguous replacement.
function matchingLines(before,after,start,oldEnd,newEnd) {
  const trace = [];
  let previous = new Map([[1,start]]);
  for (let distance = 0; distance <= 256; distance++) {
    const current = new Map();
    for (let k = -distance; k <= distance; k += 2) {
      const down = k === -distance || (k !== distance && previous.get(k-1) < previous.get(k+1));
      let x = down ? previous.get(k+1) : previous.get(k-1)+1;
      let y = x-k;
      while (x < oldEnd && y < newEnd && before[x] === after[y]) { x++; y++; }
      current.set(k,x);
      if (x !== oldEnd || y !== newEnd) continue;
      const matches = [];
      for (let d = distance; d > 0; d--) {
        const frontier = trace[d-1], diagonal = x-y;
        const inserted = diagonal === -d || (diagonal !== d && frontier.get(diagonal-1) < frontier.get(diagonal+1));
        const prior = inserted ? diagonal+1 : diagonal-1;
        const priorX = frontier.get(prior), priorY = priorX-prior;
        while (x > priorX && y > priorY) { matches.push([--x,--y]); }
        x = priorX;
        y = priorY;
      }
      return matches.reverse();
    }
    trace.push(current);
    previous = current;
  }
}

export function replacementDiff(original,proposed) {
  if (original === proposed) return {changes:[]};
  const before = splitLines(original), after = splitLines(proposed);
  if (!before || !after) return {notice:"Line comparison is unavailable for files over 40,000 lines."};
  return sequenceDiff(before,after);
}

function sequenceDiff(before,after) {
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd-1] === after[newEnd-1]) { oldEnd--; newEnd--; }
  const matched = oldEnd === start || newEnd === start ? [] : matchingLines(before,after,start,oldEnd,newEnd);
  const changes = [];
  let oldStart = start, newStart = start;
  for (const [oldLine,newLine] of [...(matched ?? []),[oldEnd,newEnd]]) {
    if (oldLine !== oldStart || newLine !== newStart) changes.push({oldStart,newStart,oldEnd:oldLine,newEnd:newLine});
    oldStart = oldLine+1;
    newStart = newLine+1;
  }
  return {before,after,changes,grouped:matched === undefined};
}

export function promptDiff(original,revised,frame) {
  // Compare the same compact paste labels that the user sees in the composer.
  if (frame) {
    for (const [marker,label] of frame.markers) {
      original=original.replace(marker,()=>label);
      revised=revised.replace(marker,()=>label);
    }
    original=frame.prefix+original+frame.suffix;
    revised=frame.prefix+revised+frame.suffix;
  }
  // Keep punctuation and whitespace so either prompt can be reconstructed exactly.
  const words=text=>text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) || [];
  const before=words(original), after=words(revised), parts=[];
  const {changes}=sequenceDiff(before,after);
  let start=0;
  function append(kind,tokens,from,to) {
    if (to>from) parts.push({kind,text:tokens.slice(from,to).join("")});
  }
  for (const change of changes) {
    append("same",before,start,change.oldStart);
    append("removed",before,change.oldStart,change.oldEnd);
    append("added",after,change.newStart,change.newEnd);
    start=change.oldEnd;
  }
  append("same",before,start,before.length);
  return parts;
}
