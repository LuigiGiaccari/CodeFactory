// Exact numbers limits standalone numeric terms without forcing text fragments
// to match whole words. Keep all original spaces and punctuation in phrases.
function conversationLiteralSource(value,numbers) {
  if (!numbers) return RegExp.escape(value);
  const boundary="[\\p{L}\\p{M}\\p{N}_]";
  return value.split(/((?<![\p{L}\p{M}\p{N}_])\d+(?![\p{L}\p{M}\p{N}_]))/u).map((token,i)=>
    i%2 ? "(?<!"+boundary+")"+token+"(?!"+boundary+")" : RegExp.escape(token)).join("");
}

// Index rendered prose rather than Markdown source, including text split by inline
// formatting. Ranges leave links, code highlighting and the clipboard untouched.
function renderedTextMatches(body, pattern, blocks, ignore, variableLength=false) {
  const groups = [];
  const walker = document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
  let block, nodes, ends, text;
  function finish() {
    if (!text) return;
    const lengths=variableLength ? [] : undefined;
    const offsets = Array.from(text.matchAll(pattern),match=>{
      lengths?.push(match[0].length);
      return match.index;
    });
    if (offsets.length) groups.push({block,nodes,ends,offsets,...(lengths && {lengths})});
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

function revealTranscriptMatch(chat,group,range) {
  range.endContainer.parentElement.closest("[data-folded-detail]")?.dispatchEvent(new Event("reveal-reply-detail"));
  range.endContainer.parentElement.closest(".prompt-tail[hidden]")?.dispatchEvent(new Event("reveal-prompt"));
  for (let el=group.block; el && el!==chat; el=el.parentElement) {
    if (el.tagName!=="DETAILS" || el.open) continue;
    el.open=true;
    if (el.classList.contains("turn-work")) el.dispatchEvent(new Event("reveal-work"));
  }
  group.block.closest('.work-invocation[aria-expanded="false"]')?.click();
  group.block.closest(".work-raw[hidden]")?.previousElementSibling.click();
  const pre=group.block.closest("pre");
  if (pre) {
    if (pre.hidden) pre.parentElement.querySelector('.code-disclosure[aria-expanded="false"]')?.click();
    const box=range.getBoundingClientRect(), viewport=pre.getBoundingClientRect();
    pre.scrollTop += box.top-viewport.top-(pre.clientHeight-box.height)/2;
    pre.scrollLeft += box.left-viewport.left-(pre.clientWidth-box.width)/2;
  }
  const cell=group.block.closest("td,th");
  const table=cell?.closest(".reply-table");
  if (table && cell.cellIndex>0) {
    const box=range.getBoundingClientRect();
    const left=cell.parentElement.cells[0].getBoundingClientRect().right;
    const right=table.getBoundingClientRect().left+table.clientLeft+table.clientWidth;
    if (box.left<left) table.scrollLeft+=box.left-left;
    else if (box.right>right) table.scrollLeft+=Math.min(box.left-left,box.right-right);
  }
  const box=range.getBoundingClientRect();
  const inset=table && cell.tagName==="TD" ? table.querySelector("thead")?.offsetHeight || 0 : 0;
  chat.scrollTop += box.top-chat.getBoundingClientRect().top-inset-(chat.clientHeight-inset-box.height)/2;
}

// Expanding a suggestion is explicit. Keep the original text so the
// reader can always return to the same literal search.
function conversationAlternatives(query) {
  const text=query.trim();
  if (text.includes('"')) return;
  const range=/^(.+?\s+)(\d+)\s*[-–]\s*(\d+)$/.exec(text);
  if (range) {
    const [,prefix,first,last]=range;
    const length=BigInt(last)-BigInt(first)+1n;
    if (length>=2n && length<=16n)
      return Array.from({length:Number(length)},(_,i)=>prefix+String(BigInt(first)+BigInt(i)).padStart(first.startsWith("0") ? first.length : 0,"0"));
  }
  const parts=text.split(/\s+or\s+/i);
  if (parts.length<2 || !parts.every(Boolean)) return;
  const prefix=/^(.+?\s+)\d+$/.exec(parts[0])?.[1];
  return parts.map(part=>prefix && /^\d+$/.test(part) ? prefix+part : part);
}
if (typeof module!=="undefined") module.exports={conversationAlternatives};

function conversationSearchTerms(query) {
  return Array.from(query.matchAll(/"([^"]+)"|\S+/g),match=>match[1] || match[0]);
}

// Keep one navigation stop per qualifying message or row. Paint all of
// the matching terms separately, including terms in other table cells.
function groupedTextMatches(body,patterns,rowsOnly,column="") {
  if (!patterns.length) return [];
  let scopes=new Map();
  for (const [i,pattern] of patterns.entries()) {
    const next=new Map();
    for (const group of transcriptMatches(body,pattern,true)) {
      const cell=group.block.closest("td"), scope=rowsOnly ? cell?.parentElement : body;
      if (!scope || column!=="" && cell?.cellIndex!==Number(column) || i && !scopes.has(scope)) continue;
      if (!next.has(scope)) next.set(scope,scopes.get(scope) || []);
      next.get(scope).push(group);
    }
    scopes=next;
    if (!scopes.size) break;
  }
  return Array.from(scopes.values(),parts=>{
    const first=parts[0];
    return {...first,offsets:first.offsets.slice(0,1),parts};
  });
}

function transcriptHighlights(groups,length) {
  const highlights=new Highlight();
  for (const item of groups) for (const group of item.parts || [item]) {
    // A one-letter query in a pasted log can have hundreds of thousands of hits.
    // Keep navigation and the total exact while bounding the passive paint work.
    if (highlights.size>=2000) return highlights;
    for (let i=0;i<group.offsets.length && highlights.size<2000;i++)
      highlights.add(renderedTextRange(group,group.offsets[i],group.lengths?.[i] ?? length));
  }
  return highlights;
}

function transcriptMatches(body,pattern,variableLength=false) {
  return renderedTextMatches(body,pattern,"p,li,h1,h2,h3,h4,h5,h6,pre,td,th,summary",
    ".code-toolbar,.code-excerpt,.code-disclosure,.table-toolbar,.reply-detail-link",variableLength);
}
