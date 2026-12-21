const path = require("node:path");
const {hunkRange,reviewHunk} = require("./media/review-anchors.js");

// Coordinates belong to the *proposed* side of the rejected workspace diff.
// The comparison with a revision uses that exact text as its old side.
function locateComment({start,count},diff) {
  if (diff.notice) return {status:"Location unavailable"};
  const end = start+count;
  let shifted = start, length = count, changeIndex;
  for (const [i,hunk] of diff.changes.entries()) {
    const added = hunk.newEnd-hunk.newStart, removed = hunk.oldEnd-hunk.oldStart;
    if (!count && !removed && hunk.oldStart === start)
      return {status:"Added at previous deletion",changeIndex:i,line:hunk.newStart+1};
    if (hunk.oldEnd <= start) { shifted += added-removed; continue; }
    if (hunk.oldStart >= end) break;
    // A broad replacement spans both the anchor and surrounding code. We
    // can link the reviewer to that change, but cannot assign new line numbers.
    if (diff.grouped || hunk.oldStart < start || hunk.oldEnd > end)
      return {status:"Location uncertain",changeIndex:i};
    changeIndex ??= i;
    length += added-removed;
  }
  if (!count) return {status:"Deletion retained",line:shifted+1};
  if (!length) return {status:"Removed",changeIndex};
  return {status:changeIndex === undefined ? "Unchanged" : "Edited",line:shifted+1,last:shifted+length,changeIndex};
}

function revisionReviews(replacementDiff) {
  // The host creates a new signal for each run, including follow-ups and
  // resumed chats. Weak keys release all pending reviews at the end of a run.
  const turns = new WeakMap();
  return async function review(proposal,signal,open) {
    if (!turns.has(signal)) turns.set(signal,new Map());
    const files = turns.get(signal);
    const filename = path.resolve(proposal.workspace,proposal.path);
    const key = process.platform === "win32" ? filename.toLowerCase() : filename;
    const snapshot = files.get(key);
    let previous;
    if (snapshot) {
      const diff = replacementDiff(snapshot.content,proposal.content);
      previous = {content:snapshot.content,general:snapshot.general,diff,
        comments:snapshot.comments.map(comment => ({...comment,...locateComment(comment,diff)}))};
    }
    const result = await open(previous);
    if (!signal.aborted && typeof result?.revision === "string") {
      const comments = (result.comments || []).map(({index,text}) => {
        const range = hunkRange(proposal,index);
        const {oldLines,newLines,excerpt} = reviewHunk(proposal,index);
        return {start:range.newStart-1,count:range.newCount,text:text.trim(),oldLines,newLines,excerpt};
      });
      files.set(key,{content:proposal.content,general:result.revision,comments});
      const {comments:submitted,...feedback} = result;
      return feedback;
    }
    files.delete(key);
    return result;
  };
}

module.exports = {locateComment,revisionReviews};
