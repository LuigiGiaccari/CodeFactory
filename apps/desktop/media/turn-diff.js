function recordedDiffBlock(diff) {
  const pre = document.createElement("pre");
  pre.className = "work-diff";
  for (const line of diff.split(/\r?\n/)) {
    const row = document.createElement("span");
    if (line.startsWith("+")) row.className = "work-add";
    if (line.startsWith("-")) row.className = "work-remove";
    row.textContent = line + "\n";
    pre.append(row);
  }
  return pre;
}

// Find the first change in the recorded, bounded unified diff. A deletion
// points at the surviving context with a caret, never at the removed text.
function recordedChangeAnchor(diff) {
  const [header,...rows] = diff.split(/\r?\n/);
  const match = /^@@ -\d+,\d+ \+(\d+),\d+ @@$/.exec(header);
  if (!match) return;
  const first = rows.findIndex(row => row.startsWith("+") || row.startsWith("-"));
  if (first < 0) return;
  const line = Number(match[1]) + first;
  const additions = rows.findIndex(row => row.startsWith("+"));
  const lines = [];
  if (additions >= 0) {
    for (const row of rows.slice(additions)) {
      if (!row.startsWith("+")) break;
      lines.push(row.slice(1));
    }
    return {line,lines,select:true};
  }
  const following = rows.slice(first).find(row => row.startsWith(" "));
  if (following) return {line,lines:[following.slice(1)],select:false};
  if (first) return {line:line-1,lines:[rows[first-1].slice(1)],select:false};
}

function locateRecordedChange(text,anchor,firstLine) {
  const rows = text.split("\n");
  const matches = index => index >= 0 && anchor.lines.every((line,i) => rows[index+i] === line);
  let index = anchor.line - firstLine;
  if (!matches(index)) {
    index = -1;
    for (let i=0;i<rows.length;i++) {
      if (!matches(i)) continue;
      if (index >= 0) return; // Several moved copies would be ambiguous.
      index = i;
    }
    if (index < 0) return;
  }
  let start = 0;
  for (let i=0;i<index;i++) start += rows[i].length + 1;
  const end = anchor.select ? start + anchor.lines.join("\n").length : start;
  return {start,end,line:index+1};
}
