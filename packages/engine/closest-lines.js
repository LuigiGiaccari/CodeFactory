// Rank line-aligned passages by a handful of evenly spaced nonblank lines.
// Each cursor moves forward once through the file. A file with millions of
// short lines needs no file-sized line index or table of candidate positions.
function nextLine(text,start) {
  const end = text.indexOf("\n",start);
  return end < 0 ? text.length+1 : end+1;
}

function normalized(line) {
  return line.slice(0,320).trim().replace(/\s+/gu," ").toLowerCase();
}

function pairs(text) {
  const result = new Set();
  for (let i=1;i<text.length;i++) result.add(text.slice(i-1,i+1));
  return result;
}

function similarity(anchor,line) {
  if (line === anchor.line) return 1;
  const value = normalized(line);
  if (value === anchor.value) return 0.96;
  if (!value || !anchor.grams.size) return 0;
  const grams = pairs(value);
  let shared = 0;
  for (const pair of grams) if (anchor.grams.has(pair)) shared++;
  return 2*shared/(grams.size+anchor.grams.size);
}

export function closestLines(text,needle,showText) {
  if (!text) return "";
  const wanted = needle.replace(/\n$/,"").split("\n");
  const rows = [];
  for (let i=0;i<wanted.length;i++) if (wanted[i].trim()) rows.push(i);
  if (!rows.length) return "";
  const count = Math.min(5,rows.length), anchors = [];
  let position = 0, offset = 0;
  for (let i=0;i<count;i++) {
    const row = rows[Math.round(i*(rows.length-1)/Math.max(1,count-1))];
    while (offset<row && position<text.length) { position=nextLine(text,position); offset++; }
    const line = wanted[row], value = normalized(line);
    anchors.push({line,value,grams:pairs(value),position});
  }
  let best = 0, bestStart, bestLine;
  for (let start=0,line=1;start<text.length;start=nextLine(text,start),line++) {
    let score = 0;
    for (const anchor of anchors) {
      if (anchor.position>=text.length) continue;
      const next = nextLine(text,anchor.position);
      score += similarity(anchor,text.slice(anchor.position,next-1));
      anchor.position = next;
    }
    if (score>best) { best=score; bestStart=start; bestLine=line; }
    if (best === count) break;
  }
  if (best/count < 0.45) return "";
  let last = bestLine, difference;
  position = bestStart;
  for (let i=0;i<wanted.length;i++) {
    const next = nextLine(text,position);
    const actual = text.slice(position,next-1);
    if (position<text.length) last=bestLine+i;
    const needsBreak = i<wanted.length-1 || needle.endsWith("\n");
    if (!difference && (actual!==wanted[i] || position>=text.length || (needsBreak && next>text.length))) {
      difference = {line:bestLine+i,expected:wanted[i],actual,
        missing:position>=text.length,missingBreak:actual===wanted[i] && next>text.length};
    }
    position = next;
    if (position>text.length && difference) break;
  }
  let hint = " Closest passage: lines "+bestLine+"–"+last+".";
  if (difference) {
    hint += " First differing line: "+difference.line+".";
    if (difference.missing) hint += " The file ends before this line.";
    else if (difference.missingBreak) hint += " The final newline is missing.";
    else if (showText) {
      let column=0;
      while (column<difference.expected.length && difference.expected[column]===difference.actual[column]) column++;
      const start=Math.max(0,column-65);
      const quote = value => JSON.stringify((start ? "…" : "")+value.slice(start,start+150)+(value.length>start+150 ? "…" : ""));
      hint += " Expected "+quote(difference.expected)+". Found "+quote(difference.actual)+".";
    }
  }
  return hint;
}
