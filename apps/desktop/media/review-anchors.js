const reviewLimits = {change:400, general:1000};

// Use the proposal already on screen. The main process resolves each submitted
// block number against that same proposal before returning feedback to the tool.
function hunkRange(proposal,index) {
  if (!Number.isInteger(index) || index < 0) return;
  let oldStart, newStart, oldCount, newCount, removed, added;
  if (proposal.comparison) {
    const hunk = proposal.comparison.changes?.[index];
    if (!hunk) return;
    oldStart = hunk.oldStart + 1; newStart = hunk.newStart + 1;
    oldCount = hunk.oldEnd - hunk.oldStart; newCount = hunk.newEnd - hunk.newStart;
    if (oldCount) removed = proposal.comparison.before[hunk.oldStart];
    if (newCount) added = proposal.comparison.after[hunk.newStart];
  } else if (index === 0 && proposal.anchor) {
    oldStart = newStart = proposal.anchor.start;
    ({oldCount,newCount,removed,added} = proposal.anchor);
  } else if (index === 0 && !proposal.exists && proposal.content) {
    oldStart = newStart = 1; oldCount = 0;
    const lines = proposal.content.split(/\r\n|[\r\n]/);
    newCount = lines.length - Number(lines.at(-1) === "");
    added = lines[0];
  } else return;
  return {oldStart,oldCount,newStart,newCount,removed,added};
}

function reviewHunk(proposal,index) {
  const found = hunkRange(proposal,index);
  if (!found) return;
  const {oldStart,oldCount,newStart,newCount,removed,added} = found;
  const range = (start,count) => count === 0 ? "none (at " + start + ")" :
    count === 1 ? String(start) : start + "–" + (start+count-1);
  function excerpt(line) {
    const text = line.replace(/[\r\n]+$/,"");
    return text.length > 100 ? text.slice(0,99)+"…" : text;
  }
  return {oldLines:range(oldStart,oldCount),newLines:range(newStart,newCount),
    excerpt:[removed !== undefined && "- "+excerpt(removed),added !== undefined && "+ "+excerpt(added)].filter(Boolean).join("\n")};
}

function hunkFeedback(proposal,comments) {
  if (!Array.isArray(comments) || comments.length > 8) return;
  const notes = [];
  for (const item of comments) {
    const hunk = reviewHunk(proposal,item?.index);
    if (!hunk || typeof item.text !== "string" || !item.text.trim() || item.text.length > reviewLimits.change) return;
    notes.push("Old lines " + hunk.oldLines + " · New lines " + hunk.newLines + "\n" + hunk.excerpt + "\nComment: " + item.text.trim());
  }
  return notes.join("\n\n");
}

if (typeof module !== "undefined") module.exports = {reviewHunk,hunkRange,hunkFeedback,reviewLimits};
