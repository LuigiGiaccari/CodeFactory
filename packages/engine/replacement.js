import { replacementFileLimit, textLimit, validText } from "./text-file.js";

const endings = /\r\n|[\n\r]/g;
function normalize(text) {
  if (!text.includes("\r")) return text;
  const chunks=[];
  for (let start=0; start<text.length;) {
    let end=Math.min(start+64*1024,text.length);
    if (text[end-1]==="\r" && text[end]==="\n") end++;
    chunks.push(text.slice(start,end).replace(/\r\n?/g,"\n"));
    start=end;
  }
  return chunks.join("");
}

function countLines(text, start, end) {
  let count = 0;
  for (let i=start; i<end; i++) if (text.charCodeAt(i) === 10) count++;
  return count;
}

const lineNumber = (text, offset) => 1 + countLines(text,0,offset);
const lineStart = (text, offset) => offset > 0 ? text.lastIndexOf("\n",offset-1)+1 : 0;
function lineEnd(text, offset) {
  const end = text.indexOf("\n",offset);
  return end < 0 ? text.length : end+1;
}

// CRLF counts as a single character while matching. All untouched bytes are
// copied from the original string using these original-file offsets.
function rawOffset(text, normalizedOffset) {
  let raw = 0;
  for (let n=0; n<normalizedOffset; n++) {
    if (text[raw] === "\r" && text[raw+1] === "\n") raw++;
    raw++;
  }
  return raw;
}

// Keep offsets instead of splitting the file into a potentially huge line array.
function hunk(before, after, offset) {
  const start = lineStart(before,offset);
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd>offset && newEnd>offset && before[oldEnd-1]===after[newEnd-1]) { oldEnd--; newEnd--; }
  // Start trailing context at a complete line boundary shared by both sides.
  if ((oldEnd>0 && before[oldEnd-1]!=="\n") || (newEnd>0 && after[newEnd-1]!=="\n")) {
    oldEnd=lineEnd(before,oldEnd);
    newEnd=lineEnd(after,newEnd);
  }
  let contextStart=start, contextEnd=oldEnd;
  for (let i=0; i<2; i++) {
    if (contextStart>0) contextStart=lineStart(before,contextStart-1);
    if (contextEnd<before.length) contextEnd=lineEnd(before,contextEnd);
  }
  const linesIn = (text,a,b) => countLines(text,a,b) + Number(b>a && text[b-1]!=="\n");
  const first = lineNumber(before,contextStart);
  const oldCount=linesIn(before,contextStart,contextEnd);
  const newCount=linesIn(after,contextStart,newEnd) + linesIn(before,oldEnd,contextEnd);
  const result=["@@ -" + first + "," + oldCount + " +" + first + "," + newCount + " @@"];
  function block(prefix,source,left,right) {
    const count=linesIn(source,left,right);
    for (let row=0; left<right; row++) {
      if (row===10 && count>20) {
        result.push("… " + (count-20) + " lines omitted …");
        let tail=right;
        for (let i=0; i<10; i++) tail=lineStart(source,tail-Number(source[tail-1]==="\n"));
        left=tail;
      }
      const next=Math.min(right,lineEnd(source,left));
      const end=next-Number(source[next-1]==="\n");
      // On very long lines, include the column that actually changes.
      const focus=left===start ? Math.min(offset,end) : left;
      const from=Math.max(left,Math.min(focus-64,end-240));
      result.push(prefix + (from>left?"…":"") + source.slice(from,Math.min(end,from+240)) + (end>from+240?"…":""));
      left=next;
    }
  }
  block(" ",before,contextStart,start);
  block("-",before,start,oldEnd);
  block("+",after,start,newEnd);
  block(" ",before,oldEnd,contextEnd);
  return result.join("\n");
}

export function prepareReplacement(original, {oldText,newText}) {
  if (!validText(oldText) || !oldText.length || !validText(newText)) throw new Error("Provide nonempty oldText and valid UTF-8 replacement text.");
  if (Buffer.byteLength(oldText)>textLimit || Buffer.byteLength(newText)>textLimit) throw new Error("Replacement inputs must be at most 512 KiB each.");
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = original.slice(bom.length), before = normalize(source);
  const includesBom = Boolean(bom && oldText.startsWith(bom));
  const needle = normalize(includesBom ? oldText.slice(1) : oldText);
  if (!needle) throw new Error("Choose text beyond the byte order mark.");
  const pos = before.indexOf(needle);
  if (pos<0 || (includesBom && pos!==0)) throw new Error("No exact match. Read the current lines and retry with their exact text.");
  const second = includesBom ? -1 : before.indexOf(needle,pos+1);
  if (second!==-1) throw new Error("More than one match at lines " + lineNumber(before,pos) + " and " + lineNumber(before,second) + ". Include surrounding text.");
  const a=rawOffset(source,pos), b=rawOffset(source,pos+needle.length);
  const old=source.slice(a,b);
  const style=/\r\n|[\n\r]/g;
  const suffixStyle=/\r\n|[\r\n]/.exec(source.slice(b))?.[0];
  const prefix=source.slice(0,a);
  const lf=prefix.lastIndexOf("\n"), cr=prefix.lastIndexOf("\r");
  const prefixStyle=cr>lf ? "\r" : lf>0 && cr===lf-1 ? "\r\n" : "\n";
  let fallback=suffixStyle || prefixStyle;
  if (!bom && pos===0 && newText.startsWith("\uFEFF")) throw new Error("Targeted edits preserve the original byte order mark.");
  let inserted=(bom && pos===0 && newText.startsWith(bom) ? newText.slice(1) : newText)
    .replace(endings,()=>{
      if (style.lastIndex<old.length) {
        const match=style.exec(old);
        if (match) fallback=match[0];
        else style.lastIndex=old.length;
      }
      return fallback;
    });
  if (b===source.length) {
    const terminal=/(\r\n|[\n\r])$/.exec(source)?.[0];
    if (terminal && inserted) {
      inserted=/[\r\n]$/.test(inserted) ? inserted.replace(/(\r\n|[\n\r])$/,terminal) : inserted+terminal;
    } else if (terminal && !/[\n\r]$/.test(prefix)) inserted=terminal;
    else if (!terminal) {
      inserted=inserted.replace(/[\n\r]+$/,"");
      if (!inserted && /[\r\n]$/.test(prefix))
        throw new Error("Include the preceding line break in oldText to preserve the file's final newline setting.");
    }
  }
  const changed=prefix+inserted+source.slice(b);
  const content=bom+changed;
  if (content===original) throw new Error("The replacement makes no change.");
  if (Buffer.byteLength(content)>replacementFileLimit) throw new Error("Targeted edits support files up to 8 MiB.");
  const replacement=normalize(inserted);
  let lead=0;
  while (lead<needle.length && lead<replacement.length && needle[lead]===replacement[lead]) lead++;
  return {content,diff:hunk(before,normalize(changed),pos+lead),line:lineNumber(before,pos+lead)};
}
