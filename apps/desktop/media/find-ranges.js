// Index rendered prose rather than Markdown source, including text split by inline
// formatting. Ranges leave links, code highlighting and the clipboard untouched.
function renderedTextMatches(body, pattern, blocks, ignore) {
  const groups = [];
  const walker = document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
  let block, nodes, ends, text;
  function finish() {
    if (!text) return;
    const offsets = Array.from(text.matchAll(pattern),match=>match.index);
    if (offsets.length) groups.push({block,nodes,ends,offsets});
  }
  for (let node=walker.nextNode(); node; node=walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.length || (ignore && parent.closest(ignore))) continue;
    const ancestor = parent.closest(blocks);
    const next = ancestor && body.contains(ancestor) ? ancestor : body;
    if (next !== block) {
      finish();
      block=next; nodes=[]; ends=[]; text="";
    }
    text += node.data;
    nodes.push(node); ends.push(text.length);
  }
  finish();
  return groups;
}

function renderedTextRange(group, offset, length) {
  const range = document.createRange();
  const start = group.ends.findIndex(end=>end>offset);
  const end = group.ends.findIndex(end=>end>=offset+length);
  range.setStart(group.nodes[start],offset-(group.ends[start-1] || 0));
  range.setEnd(group.nodes[end],offset+length-(group.ends[end-1] || 0));
  return range;
}
