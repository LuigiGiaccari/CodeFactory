function diffPattern(query,sensitive=false,whole=false,global=false) {
  const escaped=query.replace(/[.*+?^\x24{}()|[\]\\]/g,"\\$&");
  const boundary="[\\p{L}\\p{M}\\p{N}_]";
  return new RegExp(whole ? "(?<!"+boundary+")"+escaped+"(?!"+boundary+")" : escaped,
    (global ? "g" : "")+(sensitive ? "u" : "iu"));
}

// Pair the same ordinal removal and insertion within one replacement block.
// Never imply a correspondence across unchanged context or a different hunk.
function acceptsDiffSide(side,scope) {
  return scope==="all" || side==="+" && scope!=="removed" || side==="-" && scope!=="added";
}

function diffJumpPair(source,query,pattern=diffPattern(query),scope="all") {
  const range=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(source[0]);
  if (!range) return [];
  let old=Number(range[1]), current=Number(range[2]), first, context;
  for (let i=1;i<source.length;) {
    const text=source[i];
    if (!/^[+-]/.test(text)) {
      if (text.startsWith(" ")) {
        if (scope==="all" && query && pattern.test(text.slice(1))) context ??= {side:" ",number:current,text:text.slice(1)};
        old++;current++;
      }
      i++;
      continue;
    }
    const minus=[], plus=[];
    while (i<source.length && /^[+\-\\]/.test(source[i])) {
      const line=source[i++], side=line[0];
      if (side!=="\\") (side==="+" ? plus : minus).push({side,number:side==="+" ? current++ : old++,text:line.slice(1)});
    }
    for (let j=0;j<Math.max(minus.length,plus.length);j++) {
      const pair=[minus[j],plus[j]].filter(Boolean);
      first ??= pair;
      if (!query || pair.some(row=>acceptsDiffSide(row.side,scope) && pattern.test(row.text))) return pair;
    }
  }
  return context ? [context] : first || [];
}
// Line searches count context on both sides and skip the other side of a replacement.
function diffJumpLine(source,number,old) {
  return diffLineSpan(source,number,number,old)[0];
}
// Both the diff links and the reader need the same index-to-working-tree map.
// Each caller supplies lines in increasing order for a single patch.
function workingLineMapper(workingChanges=[]) {
  let changeIndex=0, shift=0;
  return line=>{
    if (!workingChanges) return;
    while (changeIndex<workingChanges.length) {
      const change=workingChanges[changeIndex];
      if (line<change.first || (!change.count && line===change.first)) break;
      if (line<change.first+change.count) return;
      shift+=change.replacement-change.count;
      changeIndex++;
    }
    return line+shift;
  };
}

function readerChangeMarks(patches,lines,first,last,eof=true) {
  const marks=[];
  // A working-tree replacement hides its old index line from source links.
  // For the gutter only, corroborate one-to-one replacements on both sides
  // of the unstaged patch before drawing a second, staged track.
  const replaced=new Map();
  for (const patch of patches) if (patch.kind==="unstaged") for (const hunk of patch.hunks) {
    const [header,...body]=hunk.split("\n");
    const range=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(header);
    if (!range) continue;
    let old=Number(range[1]),current=Number(range[2]);
    for (let i=0;i<body.length;) {
      if (body[i].startsWith(" ")) {old++;current++;i++;continue;}
      if (!/^[+-]/.test(body[i])) {i++;continue;}
      const start=i;
      while (body[i]?.startsWith("-")) i++;
      const added=i;
      while (body[i]?.startsWith("+")) i++;
      if (added-start===i-added) for (let j=0;j<i-added;j++) {
        const line=current+j;
        if (line>=first && line<=last && lines[line-first]===body[added+j].slice(1))
          replaced.set(old+j,{line,text:body[start+j].slice(1)});
      }
      old+=added-start;
      current+=i-added;
    }
  }
  for (const {kind,hunks,workingChanges} of patches) {
    const mapped=workingLineMapper(workingChanges);
    for (const hunk of hunks) {
      const [header,...body]=hunk.split("\n");
      const match=/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(header);
      if (!match) continue;
      let n=Number(match[1])+(match[2]==="0" ? 1 : 0), removed=false, block;
      function deletion() {
        if (!removed) return;
        const line=mapped(n);
        if (line>=first && (line<=last || (line===last+1 && eof)))
          marks.push({line,kind,hunk,deletion:true});
        removed=false;
      }
      for (const row of body) {
        if (row.startsWith("-")) { removed=true; block=undefined; }
        else if (row.startsWith("+")) {
          removed=false;
          const replacement=kind==="staged" && workingChanges && replaced.get(n);
          const line=replacement ? replacement.line : mapped(n);
          n++;
          if (line>=first && line<=last && (replacement ? replacement.text : lines[line-first])===row.slice(1)) {
            if (block && block.end+1===line) block.end=line;
            else {
              block={line,end:line,kind,hunk};
              marks.push(block);
            }
          }
        } else if (row.startsWith(" ")) {
          deletion();
          block=undefined;
          n++;
        }
      }
      deletion();
    }
  }
  return marks.sort((a,b)=>a.line-b.line);
}

function diffLineSpan(source,first,last,old,lines) {
  const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(source[0]);
  const rows=[];
  if (!match || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first<1 || last<first) return rows;
  let number=Number(match[old ? 1 : 2]);
  for (const line of source.slice(1)) {
    const side=line[0];
    if (side!==" " && side!==(old ? "-" : "+")) continue;
    if (number>last) break;
    if (number>=first && (!lines || lines.includes(number))) rows.push({side,number,text:line.slice(1)});
    number++;
  }
  return rows;
}

// Outside the hunks, the two sides differ only by preceding line count changes.
function diffGap(hunks,line,old,workingMap) {
  let shift=0,previous,next;
  for (const [index,{source}] of hunks.entries()) {
    const head=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(source[0]);
    if (!head) continue;
    const start=Number(head[old ? 1 : 3]), count=Number(head[old ? 2 : 4] ?? 1);
    if (line<start || (!count && line===start)) { next=index;break; }
    if (line<start+count) return;
    if (old) shift+=Number(head[4] ?? 1)-count;
    previous=index;
  }
  const current=line+shift;
  let working=workingMap && current;
  for (const change of workingMap || []) {
    if (current<change.first || (!change.count && current===change.first)) break;
    if (current<change.first+change.count) { working=undefined;break; }
    working+=change.replacement-change.count;
  }
  return {previous,next,working};
}
function jumpPaths(paths,requested,windows) {
  const unique=[...new Set(paths)];
  const exact=path=>path===requested;
  if (unique.some(exact)) return [requested];
  const clean=path=>windows ? path.toLowerCase() : path;
  const reference=clean(requested);
  const local=unique.filter(path=>clean(path)===reference);
  if (local.length) return local;
  const relative=reference.replace(/^[ab]\//,"");
  const direct=unique.filter(path=>clean(path)===relative);
  if (direct.length) return direct;
  return unique.filter(path=>clean(path).endsWith("/"+relative));
}

function jumpReference(path,{first,last,column,endColumn,lines}) {
  // The chosen path may be longer than a suffix, or shorter than a ./ reference.
  // Use the parsed location rather than slicing the original query by path length.
  if (lines) return path+":"+lines.join(",");
  const start=path+":"+first+(column ? ":"+column : "");
  if (endColumn) return start+"-"+last+":"+endColumn;
  return first===last ? start : start+"-"+last;
}

function repairDiffFilter(value) {
  const match=/^(.+):([1-9]\d*)-(\d+)$/.exec(value);
  if (match && +match[2]>+match[3] && +match[3]>0) return {
    message:"End is before start.",label:"Swap to "+match[3]+"–"+match[2],
    replacement:match[1]+":"+match[3]+"-"+match[2]};
  if (/:\d+(?:,\s*\d+)*,\s*$/.test(value)) return {
    message:"Type the next line number.",label:"Finish list",replacement:value.replace(/,\s*$/,"")};
}

function jumpLocation(query) {
  query=query.replace(/^(.+?:\d+:\d+):\s*(?:warning|error|note|fatal error)\b.*$/i,"$1");
  const list=/^(.+):([1-9]\d*(?:,\s*[1-9]\d*)+)$/.exec(query);
  if (list) {
    const lines=[...new Set(list[2].split(",").map(Number))].sort((a,b)=>a-b);
    if (lines.length<=100 && lines.every(Number.isSafeInteger))
      return {first:lines[0],last:lines.at(-1),lines,path:list[1].replaceAll("\\","/").replace(/^(?:\.\/)+/,""),explicit:true};
  }
  const compiler=/^(.+)\(([1-9]\d*),\s*([1-9]\d*)\)(?:\s*:.*)?$/.exec(query);
  if (compiler) query=compiler[1]+":"+compiler[2]+":"+compiler[3];
  const span=/^(?:(.+):)?([1-9]\d*):([1-9]\d*)\s*[-–]\s*([1-9]\d*):([1-9]\d*)$/.exec(query);
  if (span) return {first:+span[2],last:+span[4],column:span[3],endColumn:span[5],explicit:true,
    ...(span[1] && {path:span[1].replaceAll("\\","/").replace(/^(?:\.\/)+/,"")})};
  const reference=/^(.+?)(?:#L|:)(\d+(?:[-–]L?\d+|:\d+)?)$/i.exec(query);
  if (reference && !/^\d+$/.test(reference[1])) {
    const location=jumpLocation(reference[2]);
    if (location) return {...location,path:reference[1].replaceAll("\\","/").replace(/^(?:\.\/)+/,""),explicit:true};
  }
  const match=/^(?:#?L)?(\d+)(?:\s*[-–]\s*L?(\d+)|:([1-9]\d*))?$/i.exec(query);
  if (!match) return;
  return {first:Number(match[1]),last:Number(match[2] || match[1]),column:match[3],explicit:!(/^\d+$/).test(query)};
}
// Hunk headers include context. Report edits in their own coordinate space.
function changedLineSpan(source) {
  const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(source[0]);
  if (!match) return;
  let old=+match[1], current=+match[2];
  const removed={}, added={};
  for (let i=1;i<source.length;i++) {
    const sign=source[i][0];
    if (sign==="-") { removed.first??=old; removed.last=old++; }
    else if (sign==="+") { added.first??=current; added.last=current++; }
    else if (sign===" ") { old++; current++; }
  }
  const span=added.first ? added : removed;
  if (span.first) return {...span,removed:!added.first};
}
function changedLineLabel(source) {
  const span=changedLineSpan(source);
  if (!span) return "";
  return (span.removed ? "Removed · " : "")+(span.first===span.last ?
    "Line "+span.first : "Lines "+span.first+"–"+span.last);
}
function hunkLabels({source,first,count,location}) {
  const span=changedLineSpan(source);
  if (!span) return {title:location};
  const lines=(a,b)=>"L"+a+(a===b ? "" : "–"+b);
  const title=(span.removed ? "Removed " : "Changed ")+lines(span.first,span.last);
  const includesContext=source.some(line=>line.startsWith(" "));
  return {title,context:includesContext ? "Includes "+lines(first,first+count-1) : ""};
}
function diffLocation(oldLine,oldCount,newLine,newCount) {
  const deletion=newCount==="0";
  const first=Number(deletion ? oldLine : newLine), count=Number((deletion ? oldCount : newCount) ?? 1);
  const label=count===1 ? "Line" : "Lines";
  const numbers=count===1 ? String(first) : first+"–"+(first+count-1);
  return {first,count,location:(deletion ? "Removed "+label.toLowerCase() : label)+" "+numbers};
}

// Keep raw labels and patch contents intact for the preview, draft and retry.
function diffChipNames(items) {
  const changes=new Map();
  for (const item of items) {
    const match=item.kind==="text" && /^Diff · (.+) · (staged|unstaged|untracked) · -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?( \(attachment \d+\))?$/.exec(item.name);
    if (!match) continue;
    const [,path,stage,oldLine,oldCount,newLine,newCount,ordinal=""]=match;
    const {location}=diffLocation(oldLine,oldCount,newLine,newCount);
    changes.set(item.id,{path,location,stage:stage[0].toUpperCase()+stage.slice(1),ordinal});
  }
  for (const change of changes.values()) {
    const {path,location,stage,ordinal}=change;
    const name=path.split("/").at(-1);
    const ambiguous=[...changes.values()].some(other=>other.path!==path && other.path.split("/").at(-1)===name);
    change.filename=ambiguous ? path : name;
    change.label=change.filename+" · "+location+" · "+stage+ordinal;
  }
  return changes;
}

// Roll up the same bounded Git snapshot as the tree legend, once per path and state.
function changedFolders(edits) {
  const folders=new Map();
  for (const [path,kinds] of edits) {
    for (let i=path.indexOf("/");i!==-1;i=path.indexOf("/",i+1)) {
      const parent=path.slice(0,i);
      if (!folders.has(parent)) folders.set(parent,{staged:0,unstaged:0,untracked:0});
      const counts=folders.get(parent);
      for (const kind of Object.keys(counts)) if (kinds.includes(kind)) counts[kind]++;
    }
  }
  return folders;
}
// Git lists the removals before the additions. Pair them by position within
// each replacement block, just as Jump does. A pure deletion keeps its anchor.
function diffReviewLines(source) {
  const lines=[], removed=[];
  let number=Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(source[0])?.[1]);
  for (let i=1;i<=source.length;i++) {
    const side=source[i]?.[0];
    if (side==="\\") continue; // No newline at end of file
    if (side==="-") { removed.push(i); continue; }
    for (let j=0;j<removed.length;j++) {
      if (side!=="+") lines[removed[j]]=number;
      else if (source[i+j]?.startsWith("+")) lines[removed[j]]=number+j;
    }
    removed.length=0;
    if (side==="+" || side===" ") lines[i]=number++;
  }
  return lines;
}

function requestedEdits(source,target) {
  const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(source[0]);
  if (!match) return "";
  let old=Number(match[1]);
  const lines=diffReviewLines(source);
  const rows=[];
  for (let i=1;i<source.length;i++) {
    const text=source[i], current=lines[i];
    const side=text[0];
    if (![" ","-","+"].includes(side)) continue;
    const include=target.lines?target.lines.includes(current):current>=target.first && current<=target.last;
    if (include && side!==" ") rows.push((side==="-"?"Old "+old:"New "+current)+"  "+text);
    if (side!=="+") old++;
  }
  return rows.join("\n");
}

function diffCoordinates(hunks,target) {
  if (target.lines) return target.lines.flatMap(n=>diffCoordinates(hunks,{first:n,last:n}).filter(point=>point.number===n));
  const matches=[];
  let closest,delta=Infinity;
  for (const [index,{source}] of hunks.entries()) {
    let line=Number(/^\@\@ -\d+(?:,\d+)? \+(\d+)/.exec(source[0])?.[1]);
    let first;
    for (let i=1;i<source.length;i++) {
      const side=source[i][0];
      if (![" ","+","-"].includes(side)) continue;
      const number=line;
      if (side!=="-") line++;
      const point={index,number,position:i,text:source[i].slice(1)};
      if (side!=="-" && Math.abs(number-target.first)<delta) {
        closest=point;
        delta=Math.abs(number-target.first);
      }
      if (number<target.first || number>target.last) continue;
      if (target.first===target.last && side!=="-") return [point];
      if (side!== " " && (!first || side==="+")) {
        first=point;
        if (side==="+") break;
      }
    }
    if (first && target.first!==target.last) matches.push(first);
  }
  return matches.length ? matches : closest ? [closest] : [];
}

if (typeof module!=="undefined") module.exports={repairDiffFilter,requestedEdits,changedLineLabel,hunkLabels,diffCoordinates,jumpLocation,jumpReference,jumpPaths,diffJumpPair,diffPattern,diffJumpLine,diffLineSpan,diffGap,readerChangeMarks,diffChipNames,changedFolders};

function createProjectDiffs(by, request, errorText, openFile, addChange) {
  const list = by("projectDiffList"), patch = by("projectDiffPatch"), status = by("projectDiffStatus");
  const refresh = by("projectDiffRefresh");
  const repo = by("projectDiffRepository"), child = by("projectDiffSubfolder");
  const review = by("projectDiffReview"), raw = by("projectDiffRaw"), rawToggle = by("projectDiffRawToggle");
  const labels = {staged:"Staged", unstaged:"Unstaged", untracked:"Untracked"};
  const filter = by("projectDiffFilter"), kindFilter = by("projectDiffKind");
  const exact=bindExactPositions(filter,filter.closest(".project-diff-filters"));
  function requestedPositions() {
    const list=exact()?.requested;
    return list ? list.entries.map(value=>jumpLocation(list.path+":"+value)).filter(Boolean) : [];
  }
  const reviewFilter=by("projectDiffReviewFilter");
  const filters=by("projectDiffFilters"), filtersToggle=by("projectDiffFiltersToggle"), clearFilters=by("projectDiffClearFilters");
  const reviewLabels=new Map([...reviewFilter.options].map(option=>[option.value,option.textContent]));
  const groupBar = by("projectDiffGroups"), collapsed = new Set(), groupControls=[];
  const pages = by("projectDiffPages"), previous = by("projectDiffPrevious"), next = by("projectDiffNext");
  const pane = by("projectDiffPane"), fileBar = by("projectDiffFileBar"), fileToggle = by("projectDiffFileToggle");
  const previousFile = by("projectDiffFilePrevious"), nextFile = by("projectDiffFileNext");
  const only=by("projectDiffMatchedOnly"),hitCounts=new Map();
  let unfiltered, pendingSearch=false;
  const searchRows=()=>unfiltered?.rows || matches;
  const find = createDiffFind(by,pane,patch,review,raw,()=>hunks,{
    rows:searchRows,
    hunk:()=>activeHunk,restore:selectHunk,
    requested:lineFilter,positions:requestedPositions,
    returnToTarget:()=>focusFilteredLine(true,coordinateIndex||0),
    focusMatch(index,number) {
      if (!hunks[index]) return;
      manual=false;
      const target=lineFilter();
      if (target) {
        const at=diffCoordinates(hunks,target).findIndex(p=>p.index===index && p.number===number);
        if (at>=0) focusFilteredLine(false,at,true);
      }
      selectHunk(index);
      trackedTop=patch.scrollTop;
    },
    current:()=>unfiltered && selected ? searchRows().findIndex(item=>reviewKey(item)===reviewKey(selected)) : selectedIndex(),
    revision:()=>revision,
    labels,
    hits:showHits,
    pending:()=>{
      pendingSearch=true;
      hitCounts.clear();
      for (const button of list.querySelectorAll("button[data-path]")) showBadge(button);
      updateProgress();
    },
    read:items=>request({action:"projectDiffSearch",workspaceKey,repository,sessionId,subfolder:child.value,items}),
    jump:index=>stepFile(matches.indexOf(searchRows()[index])-selectedIndex())
  });
  const shortWindow = matchMedia("(max-height:680px)");
  createDiffSplit(pane,by("projectDiffDivider"),shortWindow);
  const pathBar = by("projectDiffPathBar"), pathLabel = by("projectDiffPath");
  const back = by("projectDiffBack"), forward = by("projectDiffForward");
  const recall = by("promptRecall"), recallNotice = by("projectDiffRecall");
  let attached=new Set();
  function updateAttachmentActions() {
    const buttons=review.querySelectorAll(".diff-hunk-actions button");
    recallNotice.hidden=recall.hidden || !buttons.length;
    for (const button of buttons) {
      const added=attached.has(button.dataset.hunkKey);
      const label=added?"Added to draft":lineFilter()?"Preview · "+button.getAttribute("aria-description"):"Add to draft";
      if (button.textContent!==label) {
        button.replaceChildren(sidebarGlyph(added ? "icon-reviewed" : "icon-paperclip"),label);
      }
      button.setAttribute("aria-disabled",String(added));
      button.disabled=!recall.hidden || button.hasAttribute("data-truncated");
      button.title=!recall.hidden ? recallNotice.textContent : button.hasAttribute("data-truncated") ?
        "The preview ends before this change can be attached in full." : added ? "This change is already attached to this draft." : "Attach this change with its path and original diff lines";
    }
  }
  new MutationObserver(updateAttachmentActions).observe(recall,{attributes:true,attributeFilter:["hidden"]});
  const pageSize = 100;
  let workspaceKey, repository, sessionId, selected, visible = false, generation = 0;
  // Only pagination follows the folded list. Review progress and navigation
  // always use every matching change, even if its group is closed.
  let groups, reviewScope = [], matches = [], listed = [], offset = 0;
  let pathLabels = new Map();
  let returnPoint, workingMap;
  let browsing = false;
  const progress=by("diffProgress"), mark=by("diffMarkReviewed"), nextPending=by("diffNextUnreviewed");
  const advanceReview=by("diffReviewedNext"), undoReview=by("diffUndoReviewedNext");
  let lastReview;
  const loadRemaining=by("diffLoadRemaining"), nextIncomplete=by("diffNextIncomplete");
  const reviewed=new Set(), incomplete=new Map(), expandedRevisions=new Map();
  const meter=by("diffReviewMeter");
  const reviewKey=({kind,path})=>kind+":"+path;
  function inReviewFilter(item) {
    const key=reviewKey(item);
    switch (reviewFilter.value) {
      case "remaining": return !reviewed.has(key);
      case "incomplete": return incomplete.has(key);
      case "reviewed": return reviewed.has(key);
      default: return true;
    }
  }
  let revision, continuation;
  function readMarks(key) {
    try { return new Map(JSON.parse(localStorage.getItem(key) || "[]")); }
    catch { return new Map(); }
  }
  function writeMarks(key,marks) {
    try {
      if (marks.size) localStorage.setItem(key,JSON.stringify([...marks]));
      else localStorage.removeItem(key);
    } catch { report("Could not save review progress on this device."); }
  }
  function nextReviewStep(needsFull) {
    const current=selectedIndex();
    for (let step=1;step<matches.length;step++) {
      const to=(current+step)%matches.length, key=reviewKey(matches[to]);
      if (!reviewed.has(key) && incomplete.has(key)===needsFull) return to-current;
    }
    return 0;
  }
  const appliedFilters=by("projectDiffApplied"), stageChoice=appliedFilters.querySelector("select");
  appliedFilters.querySelector("button").onclick=()=>clearFilters.click();
  function lineFilter() {
    const target=jumpLocation(retained || filter.value.trim());
    if (target?.path && target.last>=target.first && target.first>0 && Number.isSafeInteger(target.last)) return target;
  }
  let sourceLines, coordinateIndex, locationBar, manual=false, retained, lastValid;
  const repair=document.createElement("div");
  repair.hidden=true;
  repair.setAttribute("role","status");
  filter.closest(".project-diff-filters").after(repair);
  function clearCoordinate() {
    locationBar?.remove();
    locationBar=undefined;
    coordinateIndex=undefined;
    CSS.highlights.delete("diff-coordinate");
    review.querySelector("[data-target-line]")?.removeAttribute("data-target-line");
  }
  function focusFilteredLine(focus=false,at=0,fromFind=false) {
    manual=!fromFind;
    clearCoordinate();
    const target=lineFilter();
    if (!target || patch.hidden || !selected || !hunks.length) return;
    const points=diffCoordinates(hunks,target);
    const point=points[at];
    if (!point) return;
    const {index,number,position,text}=point;
    const hunk=hunks[index], column=Number(target.column);
    const range=target.first!==target.last;
    const wanted=number===target.first;
    const located=wanted && column>0 && column<=text.length;
    const outside=sourceLines!==undefined && target.last>sourceLines;
    const context=range && (!wanted && (number<target.first || number>target.last) || hunk.source[position]?.[0]===" ");
    const closest=context && hunks.flatMap(({source})=>{
      let n=Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(source[0])?.[1]);
      return source.slice(1).flatMap(text=>{
        if (text.startsWith(" ")) {n++;return [];}
        return text.startsWith("+")?[n++]:text.startsWith("-")?[n]:[];
      });
    }).sort((a,b)=>Math.abs(a-target.first)-Math.abs(b-target.first))[0];
    const message=outside && !target.lines ? "Outside the "+selected.kind+" revision · "+(sourceLines?"Last line "+sourceLines:"Empty file") :
      context && !target.lines ? "Lines "+target.first+"–"+target.last+" · "+(wanted?"Unchanged context":"Outside the patch")+
        " · No edits in range"+(closest?" · Nearest edit "+closest:"") :
      target.lines ? "Requested "+target.lines.join(", ")+" · line "+number :
      range ? "Lines "+target.first+"–"+target.last+" · "+(at+1)+" of "+points.length+" patches · line "+number :
      !wanted ? "Line "+target.first+" is outside the patch. Showing nearby line "+number+"." :
      "Line "+number+(column ? " · Column"+(target.endColumn?"s ":" ")+column+(target.endColumn?"–"+target.endColumn:"")+
        (located?"":" exceeds "+text.length+" characters."):"");
    coordinateIndex=at;
    locationBar=document.createElement("div");
    locationBar.textContent=message;
    status.append(locationBar);
    const action=(label,fn,disabled=false)=>{
      const button=document.createElement("button");
      button.type="button";
      button.className="side-small";
      button.textContent=label;
      button.disabled=disabled;
      button.onclick=fn;
      locationBar.append(button);
      return button;
    };
    if (manual && find.hasMatch()) action("Back to Find",()=>find.resumeMatch());
    if (!wanted && !target.lines && exact()) {
      const {picker}=exact();
      const available=requestedPositions().findIndex(position=>diffCoordinates(hunks,position).some(p=>p.number===position.first));
      if (available!==-1) action("Go to requested "+requestedPositions()[available].first,()=>{
        picker.selectedIndex=available;
        picker.onchange();
      });
    }
    const correct=ref=>{
      filter.value=target.path+":"+ref;
      updateFilterSummary();
      stageChoice.value=String(selectedIndex());
      const updated=diffCoordinates(hunks,lineFilter());
      focusFilteredLine(true,Math.max(0,updated.findIndex(p=>p.number===number)));
      find.toggleView(true);
    };
    if (target.lines) {
      locationBar.prepend(points.length+" of "+target.lines.length+" in patch · ");
      const missing=target.lines.filter(n=>sourceLines!==undefined && n>sourceLines);
      const skipped=target.lines.filter(n=>!missing.includes(n) && !points.some(p=>p.number===n));
      if (missing.length) {
        locationBar.append(" · Outside the "+selected.kind+" revision (last line "+sourceLines+") ");
        for (const n of missing) {
          const field=document.createElement("input");
          field.type="number";field.min=1;field.max=sourceLines;field.value=n;
          field.setAttribute("aria-label","Correct line "+n);
          field.style.width="8ch";
          locationBar.append(field);
          const replace=action("Replace "+n,()=>correct([...new Set(target.lines.map(m=>m===n?field.valueAsNumber:m))].join(",")),true);
          field.oninput=()=>{replace.disabled=!Number.isSafeInteger(field.valueAsNumber) || !field.checkValidity();};
          field.onkeydown=e=>{if (e.key==="Enter") {e.preventDefault();replace.click();}};
          action("Remove "+n,()=>correct(target.lines.filter(m=>m!==n).join(",")));
        }
      }
      if (skipped.length) {
        locationBar.append(" · Between changes ");
        for (const n of skipped) {
          const line=workingLineMapper(workingMap)(n);
          action("Open "+n+" in source",()=>{
            returnPoint={button:by("diffHunkPosition"),top:patch.scrollTop,left:patch.scrollLeft,listTop:list.scrollTop};
            openFile(sourcePath(),line,null);
          },!line);
        }
      }
    } else if (outside) {
      const current=sourceLines && workingLineMapper(workingMap)(sourceLines);
      if (current) action("Open last line",()=>openFile(sourcePath(),current));
      action("Correct range",()=>{filter.focus();filter.select();});
    }
    if (wanted && column>text.length && text.length) action("Use column "+text.length,()=>correct(number+":"+text.length));
    if (target.endColumn && !outside) {
      const row=hunks.flatMap(h=>diffLineSpan(h.source,target.last,target.last,false))[0];
      if (!row) {
        locationBar.append(" · Endpoint "+target.last+":"+target.endColumn+" outside this patch ");
        const working=workingLineMapper(workingMap), first=working(target.first), last=working(target.last);
        action("Open requested text",()=>{
          returnPoint={button:by("diffHunkPosition"),top:patch.scrollTop,left:patch.scrollLeft,listTop:list.scrollTop};
          openFile(sourcePath(),first,null,last,+target.column,+target.endColumn);
        },!first || !last);
      } else if (+target.endColumn>row.text.length) {
        locationBar.append(" · End column "+target.endColumn+" exceeds "+row.text.length+" characters on line "+target.last+". ");
        const last=row.text.length;
        if (last && (range || column<=last)) action("Use end column "+last,()=>correct(target.first+":"+column+"-"+target.last+":"+last));
      }
    }
    if (range && points.length>1) {
      const prev=action("Previous in range",()=>focusFilteredLine(true,at-1),!at);
      const next=action("Next in range",()=>focusFilteredLine(true,at+1),at===points.length-1);
      if (points[at-1]) prev.title="Previous requested line "+points[at-1].number;
      if (points[at+1]) next.title="Next requested line "+points[at+1].number;
      locationBar.append(" · Requested position "+(at+1)+" of "+points.length+
        (points[at+1]?" → line "+points[at+1].number:""));
    }
    const gap=!wanted && !target.lines && diffGap(hunks,target.first,false,workingMap);
    if (!outside && !target.endColumn && sourceLines!==undefined && gap?.working) action("Open line "+target.first,()=>{
      returnPoint={button:by("diffHunkPosition"),top:patch.scrollTop,left:patch.scrollLeft,listTop:list.scrollTop};
      openFile(sourcePath(),gap.working,null,undefined,column||undefined);
    });
    selectHunk(index);
    const width=located && target.endColumn?Math.max(1,Math.min(text.length,number===target.last?+target.endColumn:text.length)-column+1):1;
    const mark=(node,start,length)=>{
      const span=document.createRange();
      span.setStart(node,start);
      let end=start+length;
      if (end>node.length) {
        const walker=document.createTreeWalker(node.parentElement.closest("code"),NodeFilter.SHOW_TEXT);
        walker.currentNode=node;
        while (end>node.length) {
          const next=walker.nextNode();
          if (!next) break;
          end-=node.length;
          node=next;
        }
      }
      span.setEnd(node,Math.min(node.length,end));
      CSS.highlights.set("diff-coordinate",new Highlight(span));
      return span;
    };
    if (!raw.hidden) {
      const source=raw.firstChild;
      let start=hunk.range.startOffset;
      for (let i=0;i<position;i++) start=source.data.indexOf("\n",start)+1;
      const span=mark(source,start+(located?column:0),located?width:text.length+1);
      if (!fromFind) patch.scrollTop+=span.getBoundingClientRect().top-patch.getBoundingClientRect().top-patch.clientHeight/2;
      if (!rawToggle.hidden) action("Formatted view",()=>{setRaw(false);focusFilteredLine(true,at);});
    } else {
      const row=hunk.section.children[position];
      if (!row) return;
      row.dataset.targetLine=number;
      if (!fromFind) row.scrollIntoView({block:"center"});
      if (located) {
        const walker=document.createTreeWalker(row.querySelector("code"),NodeFilter.SHOW_TEXT);
        let offset=column-1,node;
        while ((node=walker.nextNode())) {
          if (offset<node.length) {mark(node,offset,width);break;}
          offset-=node.length;
        }
      }
      if (focus) {row.tabIndex=-1; row.focus({preventScroll:true});}
    }
    trackedTop=patch.scrollTop;
  }
  stageChoice.onchange=async()=>{
    const target=matches[Number(stageChoice.value)];
    if (!target) return;
    browsing=false;
    collapsed.delete(target.kind);
    updateListed();
    offset=pageStart(listed.indexOf(target));
    showPage(false,undefined,target);
    const wasRaw=!raw.hidden;
    await open(target,list.querySelector('[aria-current]'));
    if (selected && reviewKey(selected)===reviewKey(target)) {
      if (wasRaw && raw.hidden && !rawToggle.hidden) setRaw(true);
      focusFilteredLine(true);
    }
  };
  function updateFilterSummary() {
    const coordinate=lineFilter();
    const active=[filter.value,kindFilter.value!=="all" && labels[kindFilter.value],
      reviewFilter.value!=="all" && reviewLabels.get(reviewFilter.value)].filter(Boolean);
    appliedFilters.hidden=!groups || (!coordinate && (!shortWindow.matches || !active.length));
    const compact=!appliedFilters.hidden && shortWindow.matches && reviewScope.length>0 && !unfiltered &&
      !reviewScope.some(item=>incomplete.has(reviewKey(item)));
    by("diffReviewedCount").hidden=Boolean(compact);
    if (appliedFilters.hidden) return;
    const count=Object.keys(labels).reduce((n,key)=>n+groups[key].length,0);
    const term=document.createElement("b");
    term.textContent=active.join(" · ");
    const summary=compact ?
      reviewScope.reduce((n,item)=>n+Number(reviewed.has(reviewKey(item))),0)+"/"+reviewScope.length+" reviewed · "+count+" total" :
      matches.length+" of "+count+" diff entries";
    appliedFilters.querySelector("span").replaceChildren(term," "+summary);
    stageChoice.hidden=!coordinate || !matches.length;
    if (!stageChoice.hidden) {
      const options=matches.map((item,i)=>new Option(labels[item.kind]+" · "+item.path,i));
      stageChoice.replaceChildren(new Option("Jump to line "+coordinate.first,""),...options);
      stageChoice.value="";
    }
  }
  function updateProgress() {
    updateFilterSummary();
    const active=[];
    if (filter.value) active.push("Path: "+filter.value);
    if (kindFilter.value!=="all") active.push(labels[kindFilter.value]);
    if (reviewFilter.value!=="all") active.push(reviewLabels.get(reviewFilter.value));
    by("projectDiffFilterCount").textContent=active.length || "";
    filtersToggle.title=["Diff filters",...active].join(" · ");
    // Keep the summary accessible without opening a tooltip over the first file on Escape.
    by("projectDiffFilterSummary").textContent=active.length ? active.length+" active · "+active.join(" · ") : "No active filters";
    clearFilters.disabled=!active.length;
    const count=reviewScope.reduce((n,item)=>n+Number(reviewed.has(reviewKey(item))),0);
    const blocked=reviewScope.reduce((n,item)=>n+Number(incomplete.has(reviewKey(item))),0);
    const counts={all:reviewScope.length,remaining:reviewScope.length-count,incomplete:blocked,reviewed:count};
    for (const option of reviewFilter.options)
      option.textContent=reviewLabels.get(option.value)+" ("+counts[option.value]+")";
    progress.hidden=!groups || !reviewScope.length;
    by("diffReviewUndo").hidden=!lastReview || !reviewed.has(lastReview.key);
    if (progress.hidden) return;
    const done=selected && reviewed.has(reviewKey(selected));
    const matching=matches.reduce((n,item)=>n+Number(reviewed.has(reviewKey(item))),0);
    by("diffReviewedCount").textContent=(unfiltered ? pendingSearch ? "Updating matches… · " : matching+"/"+matches.length+" matching · " : "")+
      count+" of "+reviewScope.length+" reviewed"+
      (blocked ? " · Needs full review: "+blocked : "");
    loadRemaining.hidden=!continuation;
    nextIncomplete.hidden=!nextReviewStep(true);
    meter.max=reviewScope.length;
    meter.value=count;
    mark.disabled=!revision;
    mark.setAttribute("aria-pressed",String(!!done));
    mark.title=done ? "Mark this patch unreviewed" : revision ? "Remember this exact patch on this device without changing Git" :
      "Review requires a complete text diff";
    const step=nextReviewStep(false), destination=selectedIndex()+step;
    const target=step && matches[destination];
    const hint=by("diffNextDestination");
    const next=target ? labels[target.kind]+" "+target.path : "";
    hint.textContent=next ? (step<0 ? "↩ " : "")+"Next · "+next : "";
    hint.title=hint.textContent;
    nextPending.disabled=nextPending.hidden=!target;
    nextPending.title=target ? "Skip without marking · "+next : "";
    advanceReview.title=target ? "Mark reviewed and open "+next : "";
    advanceReview.hidden=!!done || reviewFilter.value==="reviewed" || !target;
    advanceReview.disabled=!revision || nextPending.disabled;
    for (const button of list.querySelectorAll("button[data-path]")) {
      const key=reviewKey(button.dataset), checked=reviewed.has(key), reason=incomplete.get(key);
      button.toggleAttribute("data-reviewed",checked);
      button.toggleAttribute("data-incomplete",!!reason);
      button.title=button.dataset.path+(reason ? "\n"+reason : "");
      button.setAttribute("aria-label",button.dataset.path+" · "+labels[button.dataset.kind]+
        (checked ? " · Reviewed" : reason ? " · Needs full review" : ""));
    }
  }
  function toggleReview(advance) {
    if (!revision || !selected || !groups) return;
    const key=reviewKey(selected), marks=readMarks(groups.storage);
    const step=advance && !reviewed.has(key) ? nextReviewStep(false) : 0;
    const target=step && matches[selectedIndex()+step];
    if (advance && !target) return;
    lastReview=reviewed.has(key) ? undefined : {key,revision,position:rememberHunk(),
      matchedSearch:hitCounts.has(key) ? find.searchKey() : undefined};
    if (lastReview) {
      const label=by("diffReviewSaved");
      label.textContent=label.title="Reviewed "+labels[selected.kind].toLowerCase()+" · "+selected.path;
      undoReview.hidden=false;
    }
    if (reviewed.delete(key)) marks.delete(key);
    else {
      reviewed.add(key);
      marks.set(key,revision);
    }
    writeMarks(groups.storage,marks);
    if (advance && inReviewFilter(selected)) stepFile(step);
    else if (advance) {
      collapsed.delete(target.kind);
      filterChanges(true,undefined,false,target);
    } else if (inReviewFilter(selected)) updateProgress();
    else {
      filterChanges(false,undefined,true);
      if (!matches.length) filtersToggle.focus({preventScroll:true});
    }
  }
  mark.onclick=()=>toggleReview(false);
  advanceReview.onclick=()=>toggleReview(true);
  undoReview.onclick=()=>{
    if (!groups || !lastReview) return;
    const {key,revision:expected,position,matchedSearch}=lastReview;
    lastReview=undefined;
    const marks=readMarks(groups.storage);
    const item=reviewScope.find(row=>reviewKey(row)===key);
    if (!item || marks.get(key)!==expected) {
      updateProgress();
      report("Review progress changed. Refresh to see the latest marks.");
      return;
    }
    marks.delete(key);
    writeMarks(groups.storage,marks);
    reviewed.delete(key);
    if (unfiltered && matchedSearch!==find.searchKey()) filterChanges();
    else {
      collapsed.delete(item.kind);
      filterChanges(true,position,false,item);
    }
    undoReview.hidden=true;
    (filtersToggle.getClientRects().length ? filtersToggle : fileToggle).focus({preventScroll:true});
  };
  nextPending.onclick=()=>stepFile(nextReviewStep(false));
  nextIncomplete.onclick=()=>stepFile(nextReviewStep(true));
  loadRemaining.onclick=()=>open(selected,list.querySelector('[aria-current="true"]'),undefined,continuation);
  // Recheck saved patches in the background. Never skip a file based on an
  // old mark, and don't let a slow verification replace an explicit decision.
  async function checkMarks(snapshot) {
    const marks=readMarks(snapshot.storage);
    if (!marks.size) return;
    const paths=new Map(Object.keys(labels).map(kind=>[kind,new Set(snapshot[kind])]));
    for (const [key,expected] of marks) {
      if (typeof key!=="string" || typeof expected!=="string") continue;
      const split=key.indexOf(":"), kind=key.slice(0,split), path=key.slice(split+1);
      let actual;
      if (paths.get(kind)?.has(path)) {
        try {
          const result=await request({action:"projectDiff",workspaceKey,repository,sessionId,
            subfolder:child.value,kind,path,checkReview:true});
          actual=result.revision;
        } catch { if (groups!==snapshot) return; continue; }
      }
      if (groups!==snapshot) return;
      const latest=readMarks(snapshot.storage);
      if (latest.get(key)!==expected) continue;
      if (actual===expected) reviewed.add(key);
      else {
        latest.delete(key);
        writeMarks(snapshot.storage,latest);
      }
      if (reviewFilter.value==="remaining" || reviewFilter.value==="reviewed") filterChanges(false,undefined,true);
      else updateProgress();
    }
  }

  // Count distinct paths once per listing; staged and unstaged entries can share one path.
  function changedFileLabels(groups) {
    const paths = new Set(Object.keys(labels).flatMap(kind=>groups[kind]));
    const counts = new Map(), names = new Map();
    for (const path of paths) {
      const parts = path.split("/");
      for (let i=0;i<parts.length;i++) {
        const suffix=parts.slice(i).join("/");
        counts.set(suffix,(counts.get(suffix) || 0)+1);
      }
    }
    for (const path of paths) {
      const parts=path.split("/");
      let from=parts.length-1;
      while (from>0 && counts.get(parts.slice(from).join("/"))>1) from--;
      const label=parts.slice(from).join(" / ");
      names.set(path,counts.get(path)>1 ? "./"+label : label);
    }
    return names;
  }
  function selectedIndex() {
    return matches.findIndex(item => item.path === selected?.path && item.kind === selected.kind);
  }
  // The stacked layout only needs its pinned title when the selection has
  // scrolled away, moved off-page or been folded into a closed group.
  const rowPosition=document.createElement("small");
  rowPosition.className="diff-row-position";
  rowPosition.setAttribute("aria-hidden","true");
  let watchSelection;
  function watchSelectedRow(active) {
    watchSelection?.disconnect();
    pane.removeAttribute("data-selection-visible");
    rowPosition.remove();
    if (!active || shortWindow.matches) return;
    active.append(rowPosition);
    // Exclude the sticky group title, which covers rows as they scroll past.
    const headerHeight=list.querySelector("h3").offsetHeight;
    watchSelection=new IntersectionObserver(entries=>{
      const entry=entries.at(-1);
      if (entry.target===rowPosition.parentElement)
        pane.toggleAttribute("data-selection-visible",entry.intersectionRatio>=.95);
    },{root:list,rootMargin:"-"+headerHeight+"px 0px 0px",threshold:.95});
    watchSelection.observe(active);
  }
  function updateFileBar() {
    const index = selectedIndex();
    const focused = document.activeElement;
    // Short windows already identify the patch in the collapsed file picker.
    pathBar.hidden = index < 0 || shortWindow.matches;
    if (index < 0) progress.setAttribute("aria-label","File review progress");
    if (index >= 0) {
      const name = (repo.options.length > 1 ? repo.selectedOptions[0].text+" · " : "")+sourcePath();
      rowPosition.textContent = "Entry "+(index+1)+" of "+matches.length;
      const position = labels[selected.kind]+" · "+rowPosition.textContent;
      progress.setAttribute("aria-label","File review progress · "+position);
      const shortName = pathLabels.get(selected.path) || selected.path;
      pathLabel.textContent = sourcePath();
      pathBar.title = name;
      by("projectDiffName").textContent = shortName;
      by("projectDiffPosition").textContent = position;
      by("projectDiffCurrentFile").textContent = shortName;
      by("projectDiffFilePosition").textContent = labels[selected.kind];
      by("projectDiffFilePosition").dataset.position=rowPosition.textContent;
      fileToggle.title = name+" · "+position;
      fileToggle.setAttribute("aria-label","Choose changed file: "+fileToggle.title);
      previousFile.disabled = back.disabled = index === 0;
      nextFile.disabled = forward.disabled = index === matches.length-1;
    }
    fileBar.hidden = !shortWindow.matches || index < 0;
    // Use one keyboard target, beside the file identity in both layouts.
    const host=fileBar.hidden ? pathBar.parentElement : fileBar;
    if (hunkBar.parentNode!==host) host.moveBefore(hunkBar,fileBar.hidden ? progress : null);
    updateFilterSummary();
    pane.toggleAttribute("data-file-collapsed",!fileBar.hidden && !browsing);
    watchSelectedRow(list.querySelector('[aria-current="true"]'));
    if (fileBar.hidden) {
      if (fileBar.contains(focused) && visible) (list.querySelector('[aria-current]') || filter).focus();
      return;
    }
    fileToggle.setAttribute("aria-expanded",String(browsing));
    if (pane.contains(focused) && (!focused.getClientRects().length || focused.disabled))
      fileToggle.focus({preventScroll:true});
  }
  shortWindow.addEventListener("change",()=>{ filters.hidePopover(); browsing=false; updateFileBar(); });
  fileToggle.onclick = () => {
    browsing = !browsing;
    updateFileBar();
    if (browsing) filter.focus();
  };
  const switcher=fileBar.parentElement;
  function dismissPicker() {
    browsing=false;
    updateFileBar();
  }
  switcher.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || filters.matches(":popover-open") || !browsing || fileBar.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    dismissPicker();
    fileToggle.focus();
  });
  for (const type of ["pointerdown","focusin"]) document.addEventListener(type,event=>{
    if (browsing && !fileBar.hidden && !switcher.contains(event.target)) dismissPicker();
  });
  function stepFile(step) {
    const target = matches[selectedIndex()+step];
    if (!target) return;
    if (collapsed.delete(target.kind)) updateListed();
    offset = pageStart(listed.indexOf(target));
    showPage(true,undefined,target);
    list.querySelector('[aria-current]')?.scrollIntoView({block:"nearest"});
  }
  previousFile.onclick = back.onclick = () => stepFile(-1);
  nextFile.onclick = forward.onclick = () => stepFile(1);

  const announcement=by("projectDiffAnnouncement");
  function report(message = "") {
    announcement.textContent="";
    announcement.removeAttribute("data-error");
    status.textContent = message;
  }

  function sourcePath() {
    return child.value ? child.value+"/"+selected.path : selected.path;
  }

  const hunkBar=by("diffHunks"), prevHunk=by("diffHunkPrevious"), nextHunk=by("diffHunkNext");
  let hunks=[], activeHunk=-1, trackedTop=0;
  const jump=by("diffJumpDialog"), jumpQuery=by("diffJumpQuery"), jumpResults=by("diffJumpResults"), more=by("diffJumpMore");
  const mode=by("diffJumpMode"), reuse=by("diffJumpReuse");
  const sideFilter=by("diffJumpScope");
  let lastJump;
  function showJumpResults() {
    const query=jumpQuery.value.trim();
    const target=jumpLocation(query);
    const paths=target?.path ? jumpPaths([sourcePath(),...Array.from(list.querySelectorAll("button[data-path]"),button=>
      child.value ? child.value+"/"+button.dataset.path : button.dataset.path)],target.path,window.codefactory.platform.startsWith("Windows")) : [];
    const byLine=mode.value==="old" || mode.value==="new" || (mode.value==="auto" && target?.explicit);
    const oldSide=mode.value==="old" || (mode.value==="auto" && sideFilter.value==="removed");
    by("diffJumpCase").disabled=by("diffJumpWord").disabled=byLine;
    sideFilter.hidden=byLine;
    jumpQuery.placeholder=byLine ? "Line or range, e.g. 26–28" : mode.value==="text" ? "Search patch text" : "Search by line number or text";
    const pattern=diffPattern(query,by("diffJumpCase").checked,by("diffJumpWord").checked);
    const line=target?.first,last=target?.last;
    const scope=byLine ? "all" : sideFilter.value;
    jumpResults.replaceChildren();
    if (target?.path && byLine && (paths.length!==1 || paths[0]!==sourcePath())) {
      more.hidden=true;
      by("diffJumpCount").textContent=paths.length>1 ? "Multiple files match. Choose a patch to continue." : "The reference points to another file. Choose a matching patch or use Text only.";
      for (const button of list.querySelectorAll("button[data-path]")) {
        const {path,kind}=button.dataset;
        if (!paths.includes(child.value ? child.value+"/"+path : path)) continue;
        const choose=document.createElement("button");
        choose.type="button";
        choose.textContent="Open "+labels[kind]+" · "+path;
        choose.onclick=async()=>{
          jump.close();
          await open({path,kind},button);
          if (selected?.path===path && selected.kind===kind && hunks.length) showJump(jumpReference(sourcePath(),target));
        };
        jumpResults.append(choose);
      }
      return;
    }
    const matches=[];
    for (const [index,item] of hunks.entries()) {
      const {first,count,key,location,source}=item;
      const added=attached.has(key);
      const label="Change "+(index+1)+" · "+location+(added ? " · Added to draft" : "");
      const hit=query && source.find((text,i)=>i && acceptsDiffSide(text[0],scope) && pattern.test(text.slice(1)));
      const requested=byLine && query ? diffLineSpan(source,line,last,oldSide,target?.lines) : undefined;
      if (query && (byLine ? !requested.length : !hit && (scope!=="all" || mode.value==="text" || !pattern.test(label) && !(line>=first && line<first+count)))) continue;
      matches.push({index,label,added,source,requested});
    }
    // Raw-only patches can contain thousands of hunks. Search all of them,
    // but only create the next page of buttons as needed.
    let shown=0;
    function appendPage(focus) {
      const start=shown, firstNew=jumpResults.childElementCount;
      for (const {index,label,added,source,requested} of matches.slice(start,start+100)) {
        const row=document.createElement("button"), name=document.createElement("span");
        row.type="button";
        if (index===activeHunk) row.setAttribute("aria-current","true");
        row.toggleAttribute("data-attached",added);
        const location=changedLineLabel(source);
        name.textContent=location || label;
        row.append(name);
        if (location) {
          const context=document.createElement("small");
          context.textContent=" · "+label;
          row.append(context);
        }
        const lines=requested || diffJumpPair(source,query,pattern,scope);
        const pair=[];
        for (const {side,number,text} of lines.slice(0,12)) {
          const code=document.createElement("code");
          code.dataset.side=side;
          const at=target?.endColumn && number!==line ? 1 : Number(target?.column);
          const column=requested && at && at<=text.length ? at-1 : -1;
          const hit=column>=0 ? column : query && !requested && acceptsDiffSide(side,scope) ? text.search(pattern) : -1;
          const end=requested && target.endColumn ? (number===last ? Math.max(hit+1,+target.endColumn) : text.length)
            : hit+(column>=0 ? 1 : query.length);
          const [offset,stop]=quickCharacterBounds(text,hit>32 ? hit-20 : 0,hit<0 ? 240 : end+200);
          const numberLabel=document.createElement(requested ? "mark" : "span");
          numberLabel.textContent=String(number);
          code.append((side==="-" ? "−" : side)+" ",numberLabel,"  "+(offset ? "…" : ""));
          const fragment=document.createElement("span");
          fragment.className="jump-code";
          code.append(fragment);
          if (!requested) pair.push(fragment);
          const paint=desktopSyntax.slices(text,selected.path.split(".").at(-1));
          if (hit<0) paint(fragment,0,stop);
          else {
            const mark=document.createElement("mark");
            const [lo,hi]=quickCharacterBounds(text,hit,end);
            mark.textContent=text.slice(lo,hi);
            paint(fragment,offset,lo);
            fragment.append(mark);
            paint(fragment,hi,stop);
          }
          row.append(code);
        }
        if (pair.length===2 && !pair.some(item=>item.querySelector("mark"))) emphasizeReplacement(pair[0],pair[1],true);
        if (lines.length>12) row.append("… "+(lines.length-12)+" more lines through "+lines.at(-1).number);
        row.onclick=()=>{
          jump.close();
          seek(index);
          if (!requested) find.selectHunkMatch(index);
          patch.focus({preventScroll:true});
        };
        jumpResults.append(row);
      }
      shown=Math.min(start+100,matches.length);
      more.hidden=shown===matches.length;
      if (focus) jumpResults.children[firstNew]?.focus();
    }
    more.onclick=()=>appendPage(true);
    appendPage(false);
    by("diffJumpCount").textContent=matches.length ? matches.length+(matches.length===1 ? " change" : " changes")+
      " · ↑ ↓ to select · Enter to jump" : "No matching changes in this patch.";
    const lineLabel=target?.lines ? target.lines.join(", ") : line+"–"+last;
    if (matches.length && byLine && query)
      by("diffJumpCount").prepend((oldSide?"Old":"New")+" line"+(line===last?" "+line:"s "+lineLabel)+
        (target.endColumn?" · columns "+target.column+"–"+target.endColumn : target.column?" · column "+target.column:"")+" · ");
    const length=matches[0]?.requested?.[0]?.text.length;
    if (target?.column && byLine && Number(target.column)>length) {
      const summary=by("diffJumpCount");
      summary.textContent="Column "+target.column+" is beyond line "+line+" ("+length+" characters).";
      if (length) {
        const clamp=document.createElement("button");
        clamp.type="button";
        clamp.textContent="Use column "+length;
        clamp.onclick=()=>{jumpQuery.value=line+":"+length;showJumpResults();jumpQuery.focus();};
        jumpResults.prepend(clamp);
      }
    }
    // A numeric literal can occur in an unrelated change. Keep those
    // matches, and offer line navigation when the requested line is absent.
    const numberGap=!byLine && mode.value==="auto" && line && diffGap(hunks,line,oldSide,workingMap);
    if ((numberGap || !matches.length && (byLine || mode.value==="auto" && line)) && query) {
      const summary=by("diffJumpCount");
      if (Number.isSafeInteger(line) && Number.isSafeInteger(last) && last>0 && last<line) {
        summary.textContent="The range is reversed.";
        const swap=document.createElement("button");
        swap.type="button";
        swap.textContent="Use lines "+last+"–"+line;
        swap.onclick=()=>{
          jumpQuery.value=last+"-"+line;
          showJumpResults();
          jumpQuery.focus();
        };
        jumpResults.append(swap);
      } else if (!Number.isSafeInteger(line) || line<1 || !Number.isSafeInteger(last) || last<line)
        summary.textContent="Enter a positive line number or an ascending range such as 26–28.";
      else {
        summary.textContent=(line===last ? "Line "+line+" is" : "Lines "+lineLabel+" are")+" outside the displayed changes.";
        if (matches.length) summary.textContent+=" "+matches.length+" matching "+(matches.length===1?"change":"changes")+" shown.";
        const gap=numberGap || diffGap(hunks,line,oldSide,workingMap);
        function option(text,action) {
          const button=document.createElement("button");
          button.type="button";
          button.textContent=text;
          button.onclick=()=>{jump.close();action();};
          jumpResults.append(button);
        }
        const finish=!target.lines && last>line && diffGap(hunks,last,oldSide,workingMap)?.working;
        const endLine=finish && finish>=gap?.working ? finish : undefined;
        if (gap?.working) option("Open working file at "+(endLine ? "lines "+gap.working+"–"+endLine : "line "+gap.working),()=>{
          returnPoint={button:by("diffHunkPosition"),top:patch.scrollTop,left:patch.scrollLeft,listTop:list.scrollTop};
          openFile(sourcePath(),gap.working,null,endLine);
        });
        for (const index of [gap?.previous,gap?.next]) if (index!==undefined)
          option((index===gap.previous ? "Previous" : "Next")+" change · "+hunks[index].location,()=>{
            seek(index);
            patch.focus({preventScroll:true});
          });
      }
    }
    jumpResults.scrollTop=0;
    jumpResults.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
  }
  reuse.onclick=()=>{
    mode.value="text";
    sideFilter.value=by("projectDiffFindScope").value;
    jumpQuery.value=by("projectDiffQuery").value;
    by("diffJumpCase").checked=by("projectDiffCase").checked;
    by("diffJumpWord").checked=by("projectDiffWord").checked;
    showJumpResults();
    jumpQuery.focus();
  };
  sideFilter.onchange=mode.onchange=jumpQuery.oninput=by("diffJumpCase").onchange=by("diffJumpWord").onchange=showJumpResults;
  jump.onkeydown=event=>{
    if (event.target===mode || event.target===sideFilter || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target===jumpQuery && event.key==="Enter") {
      event.preventDefault();
      (jumpResults.querySelector("[aria-current]") || jumpResults.firstElementChild)?.click();
    } else if (event.key==="ArrowDown" || event.key==="ArrowUp") {
      event.preventDefault();
      const next=event.key==="ArrowDown";
      if (event.target===jumpQuery) (next ? jumpResults.firstElementChild : jumpResults.lastElementChild)?.focus();
      else if (jumpResults.contains(event.target))
        (next ? event.target.nextElementSibling || (more.hidden ? jumpQuery : more) : event.target.previousElementSibling || jumpQuery).focus();
      else if (event.target===more && !next) jumpResults.lastElementChild?.focus();
    }
  };
  by("diffHunkPosition").onclick=()=>showJump();
  function showJump(reference) {
    // Following a cross-file reference can land on a one-hunk patch,
    // where the in-patch Previous and Next toolbar stays hidden.
    if (!hunks.length || !selected || jump.open) return;
    by("diffJumpPath").textContent=labels[selected.kind]+" · "+selected.path;
    const identity=JSON.stringify([workspaceKey,sessionId,repo.value,child.value,selected.kind,selected.path,revision || continuation]);
    if (reference) jumpQuery.value=reference;
    else if (lastJump!==identity || !(revision || continuation)) {
      jumpQuery.value="";
      mode.value="auto";
      sideFilter.value="all";
      by("diffJumpCase").checked=by("diffJumpWord").checked=false;
    }
    lastJump=identity;
    const query=by("projectDiffQuery").value;
    reuse.hidden=by("projectDiffFind").hidden || !query;
    reuse.textContent="Use “"+query+"”";
    reuse.title=reuse.textContent;
    jump.showModal();
    showJumpResults();
    jumpQuery.select();
  }
  // Keep the most recent review positions in this conversation only.
  const positions=new Map();
  const positionKey=({subfolder,path,kind})=>JSON.stringify([subfolder,path,kind]);
  function savePosition() {
    if (!selected || !hunks.length || patch.hidden) return;
    const saved=rememberHunk();
    if (!saved) return;
    const key=positionKey(saved);
    positions.delete(key);
    positions.set(key,saved);
    if (positions.size>40) positions.delete(positions.keys().next().value);
    return saved;
  }
  function hunkTop(index) {
    const item=hunks[index];
    if (!item) return patch.scrollHeight;
    const target=raw.hidden ? item.section : item.range;
    const pinned=raw.hidden && review.firstElementChild?.classList.contains("diff-legend") ? review.firstElementChild.offsetHeight : 0;
    return target.getBoundingClientRect().top-patch.getBoundingClientRect().top+patch.scrollTop-patch.clientTop-pinned;
  }
  function selectHunk(index) {
    hunks[activeHunk]?.section?.removeAttribute("data-current");
    CSS.highlights.delete("diff-heading");
    activeHunk=index;
    hunkBar.hidden=hunks.length<2;
    if (hunkBar.hidden) return;
    if (raw.hidden) hunks[index].section.setAttribute("data-current","");
    else CSS.highlights.set("diff-heading",new Highlight(hunks[index].range));
    by("diffHunkPosition").textContent="Change "+(index+1)+" of "+hunks.length;
    const destination=item=>changedLineLabel(item.source)||item.location;
    prevHunk.title=hunks[index-1]?"Previous change · "+destination(hunks[index-1])+" (Alt+Up)":"First change";
    nextHunk.title=hunks[index+1]?"Next change · "+destination(hunks[index+1])+" (Alt+Down)":"Last change";
    nextHunk.textContent=hunks[index+1]?"Next · "+destination(hunks[index+1])+" ↓":"Next ↓";
    prevHunk.disabled=index===0;
    nextHunk.disabled=index===hunks.length-1;
  }
  function trackScroll() {
    if (!hunks.length || trackedTop===patch.scrollTop) return;
    trackedTop=patch.scrollTop;
    // Search by section positions so a large patch doesn't require a layout read per change.
    let low=0, high=hunks.length;
    while (low+1<high) {
      const mid=(low+high)>>1;
      if (hunkTop(mid)<=trackedTop+4) low=mid;
      else high=mid;
    }
    const last=trackedTop>0 && trackedTop+patch.clientHeight>=patch.scrollHeight-1;
    const index=last ? hunks.length-1 : low;
    if (activeHunk!==index) selectHunk(index);
  }
  patch.addEventListener("scroll",trackScroll);
  function seek(index,fraction=0) {
    if (!hunks[index]) return;
    selectHunk(index);
    const top=hunkTop(index);
    patch.scrollTop=top+fraction*(hunkTop(index+1)-top);
    trackedTop=patch.scrollTop;
  }
  function rememberHunk() {
    trackScroll();
    const item=hunks[activeHunk];
    if (!item) return;
    const top=hunkTop(activeHunk), height=hunkTop(activeHunk+1)-top;
    const fraction=height>0 ? Math.max(0,Math.min(1,(patch.scrollTop-top)/height)) : 0;
    return {...selected,subfolder:item.subfolder,index:activeHunk,first:item.first,body:item.source.slice(1).join("\n"),
      fraction,raw:!raw.hidden,left:patch.scrollLeft,atStart:!patch.scrollTop && activeHunk===0};
  }
  function restoreHunk(saved) {
    if (!saved) return;
    if (!hunks.length || selected.path!==saved.path || selected.kind!==saved.kind || child.value!==saved.subfolder)
      return "The selected change is no longer in this list.";
    let best=0, exact=false;
    for (const [i,hunk] of hunks.entries()) {
      const same=hunk.source.slice(1).join("\n")===saved.body;
      if (same && !exact || same===exact && Math.abs(hunk.first-saved.first)<Math.abs(hunks[best].first-saved.first)) {
        best=i; exact=same;
      }
    }
    if (saved.raw) setRaw(true);
    if (!saved.atStart || best) seek(best,exact ? saved.fraction : 0);
    if (exact) patch.scrollLeft=saved.left;
    if (!exact) return "Change updated or removed. Showing the nearest change.";
  }
  function navigateHunk(index) {
    manual=true;
    const target=lineFilter(), at=coordinateIndex;
    if (target && at!==undefined && hunks[index]) {
      const points=diffCoordinates(hunks,target);
      const next=points.findIndex(point=>point.index===index);
      if (next!==-1) return focusFilteredLine(true,next);
      clearCoordinate();
      coordinateIndex=at;
      locationBar=document.createElement("div");
      locationBar.dataset.outside="true";
      locationBar.textContent="Outside requested range · Current hunk starts at line "+hunks[index].first+" ";
      const back=document.createElement("button");
      back.type="button";
      back.className="side-small";
      back.textContent="Back to range";
      back.onclick=()=>focusFilteredLine(true,at);
      locationBar.append(back);
      status.append(locationBar);
    }
    seek(index);
  }
  prevHunk.onclick=()=>navigateHunk(activeHunk-1);
  nextHunk.onclick=()=>navigateHunk(activeHunk+1);
  pane.addEventListener("keydown",event=>{
    if (hunkBar.hidden || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest("input,select") || !["ArrowUp","ArrowDown","j"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key==="j") return by("diffHunkPosition").click();
    navigateHunk(activeHunk+(event.key==="ArrowUp" ? -1 : 1));
  });
  function setRaw(expanded) {
    rawToggle.setAttribute("aria-expanded",String(expanded));
    raw.hidden = !expanded;
    review.hidden = expanded;
    patch.scrollTo(0,0);
    trackedTop=0;
  }
  rawToggle.onclick = () => {
    const saved=rememberHunk();
    setRaw(raw.hidden);
    if (saved && !saved.atStart) seek(saved.index,saved.fraction);
    else selectHunk(activeHunk);
    if (manual && locationBar?.isConnected && !locationBar.dataset.outside) focusFilteredLine(false,coordinateIndex);
    find.toggleView(manual);
  };

  function showDiff(diff,workingChanges=[],truncated=false,hunkKeys=[]) {
    if (jump.open) jump.close();
    clearCoordinate();
    manual=false;
    workingMap=workingChanges;
    const lines = diff.replace(/\r?\n$/,"").split(/\r?\n/);
    // Keep the DOM bounded for patches with tens of thousands of short lines.
    // Raw mode still provides scoped search and hunk navigation.
    const rawOnly=lines.length>6000;
    patch.toggleAttribute("data-incomplete",truncated);
    // Apply the preview size bound to the entire patch, not each line.
    const language = diff.length <= 65536 && /\.([\w+]+)$/.exec(selected?.path || "")?.[1];
    const rows = document.createDocumentFragment();
    hunks=[];
    activeHunk=-1;
    let inHunk = false, oldLine, newLine, maxLine = 0;
    let removed = [], replacement = 0;
    const workingLine=workingLineMapper(workingChanges);
    let hunk, section, add, hunkIndex=0;
    for (const line of lines) {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (range) {
        inHunk = true;
        oldLine = Number(range[1]);
        newLine = Number(range[3]);
        removed = [];
        replacement = 0;
        const {first,count,location}=diffLocation(...range.slice(1));
        const details={first,count,location,key:hunkKeys[hunkIndex++],subfolder:child.value};
        if (rawOnly) {
          hunk=[line];
          hunks.push({...details,source:hunk});
          continue;
        }
        const heading = document.createElement("h3");
        heading.className = "diff-hunk";
        const header = document.createElement("div");
        header.className = "diff-columns";
        const actions = document.createElement("div");
        actions.className = "diff-hunk-actions";
        const snapshot = {workspaceKey,repository,sessionId,subfolder:child.value,...selected};
        const source = [line];
        hunk = source;
        add = document.createElement("button");
        add.type = "button";
        add.dataset.hunkKey = details.key;
        add.setAttribute("aria-description",location);
        const button=add;
        add.onclick = ()=>{
          const target=lineFilter();
          if (!target) return attach();
          const preview=by("diffAttachPreview"), scope=by("diffAttachScope");
          by("diffAttachHeading").textContent=selected.path+" · "+selected.kind+" · "+location;
          const edits=requestedEdits(source,target);
          scope.value="all";
          scope.options[1].disabled=!edits;
          scope.options[1].textContent=edits?"Requested edits only":"No requested edits here";
          scope.onchange=()=>{preview.querySelector("pre").textContent=scope.value==="all"?source.join("\n"):edits;};
          scope.onchange();
          by("confirmDiffAttach").onclick=()=>{preview.close();if (button.isConnected) void attach(scope.value==="requested"?edits:undefined);};
          by("cancelDiffAttach").onclick=()=>preview.close();
          preview.showModal();
        };
        async function attach(excerpt) {
          if (!recall.hidden || attached.has(button.dataset.hunkKey) || button.hasAttribute("data-adding")) return;
          button.setAttribute("data-adding","");
          announcement.textContent="";
          announcement.removeAttribute("data-error");
          try {
            await addChange({...snapshot,hunk:source.join("\n"),excerpt});
            // Success is already visible on the action. Keep the patch anchored.
            if (button.isConnected) {
              announcement.textContent="Change attached to your next message. "+location+".";
            }
          } catch (error) {
            if (button.isConnected) {
              announcement.setAttribute("data-error","");
              announcement.textContent=errorText(error);
            }
          }
          finally { button.removeAttribute("data-adding"); updateAttachmentActions(); }
        };
        actions.append(heading,add);
        header.append(actions);
        section = document.createElement("div");
        section.className = "diff-section";
        hunks.push({...details,section,source});
        section.append(header);
        rows.append(section);
      } else if (line.startsWith("diff --git ")) {
        inHunk = false;
      } else if (inHunk) {
        hunk.push(line);
        if (rawOnly) continue;
        const row = document.createElement("div");
        if (/^[ +\-]/.test(line)) {
          row.className = "diff-code";
          if (line[0] === "+") row.classList.add("diff-add");
          if (line[0] === "-") row.classList.add("diff-remove");
          const target=line[0] !== "-" && workingLine(newLine);
          const old = document.createElement("span"), current = document.createElement(target ? "button" : "span");
          old.className = "diff-old-line";
          current.className = "diff-new-line";
          if (line[0] !== "+") old.textContent = oldLine++;
          if (line[0] !== "-") current.textContent = newLine++;
          row.setAttribute("role","group");
          row.setAttribute("aria-label",[old.textContent && "Old line "+old.textContent,current.textContent && "New line "+current.textContent].filter(Boolean).join(" · "));
          row.title=row.getAttribute("aria-label");
          old.setAttribute("aria-hidden","true");
          maxLine = Math.max(maxLine,oldLine-1,newLine-1);
          if (target) {
            current.type="button";
            current.title="Open "+sourcePath()+" at working line "+target;
            current.setAttribute("aria-label",current.title);
            current.setAttribute("aria-description","Old "+(old.textContent || "—")+" · New "+current.textContent);
            current.onclick=()=>{
              returnPoint={button:current,top:patch.scrollTop,left:patch.scrollLeft,listTop:list.scrollTop};
              const location=lineFilter();
              openFile(sourcePath(),target,line.slice(1),undefined,
                location?.first===Number(current.textContent) && location.column ? Number(location.column) : undefined);
            };
          } else if (line[0] !== "-") {
            current.title="This staged line is unavailable in the working file.";
            current.setAttribute("aria-hidden","true");
          }
          const sign = document.createElement("span"), code = document.createElement("code");
          sign.textContent = line[0];
          const sourceLine = line.slice(1);
          const indent = sourceLine.match(/^\s*/)[0].replaceAll("\t","    ").length;
          code.style.setProperty("--continuation",Math.min(8,indent+2)+"ch");
          if (!language || !desktopSyntax.paint(code,sourceLine,language)) code.textContent = sourceLine;
          if (line[0] === "-") removed.push(code);
          else if (line[0] === "+" && replacement < removed.length) emphasizeReplacement(removed[replacement++],code);
          else if (line[0] === " ") { removed = []; replacement = 0; }
          row.append(old,current,sign,code);
        } else {
          row.className = "diff-note";
          row.textContent = line;
        }
        section.append(row);
      }
    }
    if (truncated && add) add.setAttribute("data-truncated","");
    if (diff && !rawOnly && !rows.childElementCount) {
      // Binary changes, mode changes and combined diffs may have no unified text hunk.
      const metadata = diff.startsWith("diff --git ")
        ? lines.filter(line => !/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) : lines;
      const note = document.createElement("div");
      note.className = "diff-note";
      note.textContent = metadata.join("\n") || diff;
      rows.append(note);
    }
    raw.textContent = diff;
    review.style.setProperty("--number-width",Math.max(2,String(maxLine).length)+"ch");
    // Keep the original raw text in a single node for copying and Find in diff.
    let start=0;
    for (const hunk of hunks) {
      hunk.reviewLines=diffReviewLines(hunk.source);
      if (hunk.section) {
        const heading=hunk.section.querySelector(".diff-hunk");
        const {title,context}=hunkLabels(hunk);
        heading.textContent=title;
        if (context) {
          const label=document.createElement("small");
          label.textContent=context;
          heading.after(label);
        }
      }
      if (hunk.section) hunk.reviewLines.forEach((number,i)=>{hunk.section.children[i].dataset.sourceLine=number;});
      start=diff.indexOf(hunk.source[0],start);
      const range=document.createRange();
      range.setStart(raw.firstChild,start);
      start+=hunk.source[0].length;
      range.setEnd(raw.firstChild,start);
      hunk.range=range;
    }
    // A one-change patch has space for both labels beside the range. Longer
    // patches share a pinned legend while the local range and actions scroll.
    if (!rawOnly && hunks.length) {
      const legend=hunks.length===1 ? rows.querySelector(".diff-columns") : document.createElement("div");
      const old=document.createElement("span"), current=document.createElement("span");
      old.textContent="Old";
      current.textContent="New";
      legend.prepend(old,current);
      if (hunks.length>1) {
        legend.className="diff-legend";
        rows.prepend(legend);
      }
    }
    review.replaceChildren(rows);
    updateAttachmentActions();
    patch.hidden = !diff;
    rawToggle.hidden = !diff || rawOnly;
    by("projectDiffFindToggle").hidden = !diff;
    setRaw(rawOnly);
    if (!diff) find.refresh();
    selectHunk(hunks.length ? 0 : -1);
  }

  async function open({path,kind},button,saved,expand,loaded) {
    savePosition();
    const wasRaw=!raw.hidden, top=patch.scrollTop, left=patch.scrollLeft;
    const current = ++generation;
    list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
    button?.setAttribute("aria-current","true");
    selected = {path,kind};
    continuation=revision=undefined;
    updateProgress();
    const previous=positions.get(positionKey({subfolder:child.value,path,kind}));
    updateFileBar();
    showDiff("");
    report("Loading diff…");
    try {
      const key=reviewKey(selected);
      const expandedRevision=expand || find.expandedRevision() || expandedRevisions.get(key) || readMarks(groups.storage).get(key);
      const result = loaded || await request({action:"projectDiff",workspaceKey,repository,sessionId,subfolder:child.value,path,kind,expandedRevision,sourceLength:true});
      if (current !== generation) return;
      sourceLines=result.sourceLines;
      showDiff(result.diff,result.workingChanges,result.truncated,result.hunkKeys);
      revision=result.revision;
      continuation=result.continuation;
      const marks=readMarks(groups.storage);
      const changed=expandedRevision && expandedRevision!==revision;
      if (revision) {
        incomplete.delete(key);
        if (revision===expandedRevision) expandedRevisions.set(key,revision);
      } else {
        incomplete.set(key,result.notice || "Load the remaining patch lines to finish reviewing.");
      }
      if (changed) expandedRevisions.delete(key);
      if (revision && revision===marks.get(key)) reviewed.add(key);
      else {
        reviewed.delete(key);
        if (marks.delete(key)) writeMarks(groups.storage,marks);
      }
      if (!inReviewFilter(selected)) {
        if (reviewed.has(key)) return filterChanges(false,undefined,true);
        // Keep a newly expanded or invalidated patch open for the reviewer.
        reviewFilter.value="remaining";
        filterChanges();
      } else updateProgress();
      const detail = result.notice || (!result.diff && "No diff available for this change.");
      // Remove the loading row before positioning. Its height changes the scroll
      // limit and can otherwise move the selection to the last visible change.
      const scope=continuation ? "Showing 2000 of "+result.lineCount+" patch lines. Find searches the preview." :
        result.lineCount>6000 ? "Full patch in raw view · "+result.lineCount+" lines." :
        expand && revision ? "Full patch · "+result.lineCount+" lines." : "";
      const notice=[changed && "Patch changed. Review the latest version.",detail,scope].filter(Boolean).join(" ");
      report(notice);
      if (expand) {
        if (wasRaw && raw.hidden && result.diff) setRaw(true);
        find.loaded();
        if (!changed && (by("projectDiffFind").hidden || !by("projectDiffQuery").value)) patch.scrollTo(left,top);
        (continuation ? loadRemaining : result.diff ? patch : refresh).focus({preventScroll:true});
        return;
      }
      const change=restoreHunk(saved || previous);
      if (change) report([notice,change].filter(Boolean).join(" "));
      focusFilteredLine();
      find.loaded();
    } catch (error) {
      if (current === generation) {
        const key=reviewKey(selected);
        incomplete.set(key,errorText(error));
        reviewed.delete(key);
        if (!inReviewFilter(selected)) {
          reviewFilter.value="remaining";
          filterChanges();
        } else updateProgress();
        report(errorText(error));
        find.loaded();
      }
    }
  }

  // The working file may have changed while reading source, even with Find
  // closed. Keep the existing selection and ranges only for the same patch
  // and staged-to-working line mapping.
  async function recheckPatch() {
    if (!selected) return;
    const ticket=++generation;
    let result;
    try {
      result=await request({action:"projectDiff",workspaceKey,repository,sessionId,
        subfolder:child.value,...selected,expandedRevision:revision});
    } catch {
      // Reopen through the regular error path if the file disappeared.
    }
    if (!visible || ticket!==generation) return;
    if (result && (result.revision || result.continuation)===(revision || continuation) &&
      JSON.stringify(result.workingChanges===undefined ? [] : result.workingChanges)===JSON.stringify(workingMap)) return;
    const refocus=review.contains(document.activeElement);
    await open(selected,list.querySelector('[aria-current]'),savePosition(),undefined,result);
    if (refocus && visible && document.activeElement===document.body)
      (by("projectDiffFind").hidden ? refresh : by("projectDiffQuery")).focus({preventScroll:true});
  }

  function showRepositories(repositories=[]) {
    const saved=child.value;
    child.parentElement.hidden=!repositories.length;
    child.replaceChildren();
    if (!repositories.length) return;
    const placeholder=new Option("Choose a repository…","");
    placeholder.disabled=true;
    child.add(placeholder);
    for (const path of repositories) child.add(new Option(path,path));
    child.value=repositories.includes(saved) ? saved : "";
  }

  async function reload(discover=true,saved,target) {
    const current = ++generation;
    find.cancelSearch();
    list.replaceChildren();
    groupControls.length=0;
    groupBar.replaceChildren();
    showDiff("");
    groups = undefined;
    lastReview=undefined;
    reviewed.clear();
    incomplete.clear();
    // Incomplete previews are discovered on open, not persisted across refreshes.
    if (reviewFilter.value==="incomplete") reviewFilter.value="remaining";
    expandedRevisions.clear();
    continuation=revision=undefined;
    reviewScope = matches = listed = [];
    updateProgress();
    updateFileBar();
    pages.hidden = true;
    filters.hidePopover();
    filter.disabled = kindFilter.disabled = reviewFilter.disabled = filtersToggle.disabled = true;
    refresh.disabled = !workspaceKey;
    if (!visible || !workspaceKey) {
      report(visible ? "Open a project to view file diffs." : "");
      return;
    }
    report("Loading changes…");
    try {
      const scope={action:"projectDiffs",workspaceKey,repository,sessionId};
      let result = await request({...scope,subfolder:discover ? "" : child.value});
      if (current !== generation) return;
      if (discover) showRepositories(result.repositories);
      if (target && !result[target.kind]?.includes(target.path)) {
        report("The "+target.kind+" change for "+target.path+" is no longer available. Refresh Files to see current changes.");
        return;
      }
      if (result.repositories) {
        if (!child.value) {
          const hint=result.repositories.length ? "Choose a repository to review changes." :
            "No Git repositories found within two levels of this folder.";
          report(hint+(result.limited ? " Scan limit reached. Open a more specific folder." : ""));
          return;
        }
        result = await request({...scope,subfolder:child.value});
        if (current !== generation) return;
      }
      groups = result;
      groups.storage="codefactory.diffReviewed."+result.reviewScope;
      pathLabels = changedFileLabels(groups);
      filter.disabled = kindFilter.disabled = reviewFilter.disabled = filtersToggle.disabled = false;
      if (target) selected=target;
      filterChanges(true,saved);
      if (target) list.querySelector('[aria-current]')?.scrollIntoView({block:"nearest"});
      void checkMarks(groups);
    } catch (error) {
      if (current === generation) report(errorText(error));
    }
  }

  function pageStart(index) {
    return Math.floor(Math.max(0,index)/pageSize)*pageSize;
  }
  function showBadge(button) {
    const {path,kind}=button.dataset, counts=groups?.lineCounts?.[kind]?.[path];
    const count=hitCounts.get(reviewKey(button.dataset));
    const stats=counts?.added || counts?.removed ? counts.added+" added, "+counts.removed+" removed" : "";
    const hits=count ? count+(count===1 ? " hit" : " hits") : "";
    button.querySelector(".diff-hit-badge")?.remove();
    if (stats || hits) button.setAttribute("aria-description",[stats,hits].filter(Boolean).join(" · "));
    else button.removeAttribute("aria-description");
    if (!count) return;
    const badge=document.createElement("small");
    badge.className="diff-hit-badge";
    badge.textContent=hits;
    button.append(badge);
  }
  const showAll=by("projectShowAllPatches");
  showAll.onclick=()=>{only.checked=false;restrictList();only.focus();};
  function showHits(rows,clear=false) {
    pendingSearch=false;
    hitCounts.clear();
    for (const row of rows) if (row.count) hitCounts.set(reviewKey(row),row.count);
    if (clear) only.checked=false;
    by("projectDiffMatchedLabel").hidden=!hitCounts.size && !only.checked;
    if (unfiltered) {
      restrictList();
    } else {
      for (const button of list.querySelectorAll("button[data-path]")) showBadge(button);
      updateProgress();
    }
  }
  function restrictList() {
    showAll.hidden=!only.checked;
    if (only.checked) {
      unfiltered ??={rows:matches,offset,top:list.scrollTop,collapsed:[...collapsed]};
      collapsed.clear();
      matches=unfiltered.rows.filter(item=>hitCounts.has(reviewKey(item)));
      offset=pageStart(selectedIndex());
    } else if (unfiltered) {
      matches=unfiltered.rows;
      collapsed.clear();
      for (const kind of unfiltered.collapsed) collapsed.add(kind);
      offset=unfiltered.offset;
    } else return;
    updateGroupCounts();
    const top=only.checked ? 0 : unfiltered.top;
    if (!only.checked) unfiltered=undefined;
    updateListed();
    offset=Math.min(offset,pageStart(listed.length-1));
    showPage();
    list.scrollTop=top;
    updateProgress();
  }
  function updateGroupCounts() {
    for (const button of groupControls) {
      const kind=button.dataset.kind, count=matches.filter(row=>row.kind===kind).length;
      button.hidden=only.checked && !count;
      button.lastChild.textContent=labels[kind]+" ("+count+")";
    }
  }
  only.onchange=restrictList;
  function updateListed() {
    listed=collapsed.size ? matches.filter(item=>!collapsed.has(item.kind)) : matches;
    for (const button of groupControls)
      button.setAttribute("aria-expanded",String(!collapsed.has(button.dataset.kind)));
  }
  function groupToggle(kind,heading) {
    const toggle=document.createElement("button");
    toggle.type="button";
    toggle.id="diffGroup-"+kind;
    toggle.dataset.kind=kind;
    toggle.setAttribute("aria-controls",list.id);
    toggle.append(sidebarGlyph("icon-chevron-down"),heading);
    toggle.onclick=()=>{
      const expanding=collapsed.delete(kind);
      if (!expanding) collapsed.add(kind);
      updateListed();
      const current=matches[selectedIndex()];
      // Bring the opened group into view even if a large earlier group fills a page.
      const target=expanding && current?.kind!==kind ? listed.find(item=>item.kind===kind) : current;
      offset=pageStart(listed.indexOf(target));
      showPage();
      if (expanding) list.querySelector(current?.kind===kind ? '[aria-current]' : 'button[data-path][data-kind="'+kind+'"]')?.scrollIntoView({block:"nearest"});
    };
    groupControls.push(toggle);
    groupBar.append(toggle);
  }
  function placeGroupControls() {
    // In split view the same buttons serve as sticky headings. Keep folded
    // and off-page groups available even when they have no visible files.
    for (const control of groupControls) {
      const header=pane.hasAttribute("data-split") && list.querySelector('h3[data-group="'+control.dataset.kind+'"]');
      const parent=header || groupBar;
      if (parent===control.parentElement) continue;
      if (control.isConnected) parent.moveBefore(control,null);
      else parent.append(control);
    }
  }
  new MutationObserver(placeGroupControls).observe(pane,{attributes:true,attributeFilter:["data-split"]});
  function showPage(reloadPatch = false,saved,target=matches[selectedIndex()]) {
    const rows = document.createDocumentFragment();
    let active, group, lastKind;
    for (const {path,kind} of listed.slice(offset,offset+pageSize)) {
      if (kind !== lastKind) {
        const section = document.createElement("li"), title = document.createElement("h3");
        const caption=document.createElement("span");
        caption.textContent=labels[kind];
        title.dataset.group=kind;
        title.append(caption);
        group = document.createElement("ul");
        group.setAttribute("aria-labelledby","diffGroup-"+kind);
        section.append(title,group);
        rows.append(section);
        lastKind = kind;
      }
      const row = document.createElement("li"), button = document.createElement("button");
      const filename = document.createElement("span");
      filename.textContent = pathLabels.get(path);
      if (path.includes("/")) filename.dataset.directory = path.slice(0,path.lastIndexOf("/"));
      button.type = "button";
      button.dataset.path = path;
      button.dataset.kind = kind;
      button.setAttribute("aria-controls",patch.id);
      button.title = path;
      const version=sidebarGlyph(kind==="staged" ? "icon-staged" : kind==="unstaged" ? "icon-rename" : "icon-untracked");
      version.classList.add("diff-version");
      button.setAttribute("aria-description",labels[kind]);
      button.append(fileGlyph(path),version,filename);
      showBadge(button);
      const counts=groups.lineCounts?.[kind]?.[path];
      if (counts?.added || counts?.removed) {
        const stats=document.createElement("small");
        stats.className="diff-counts";
        stats.setAttribute("aria-hidden","true");
        for (const [sign,count] of [["+",counts.added],["−",counts.removed]]) {
          if (!count) continue;
          const value=document.createElement("span");
          value.className=sign==="+" ? "diff-add" : "diff-remove";
          value.textContent=sign+count;
          stats.append(value);
        }
        button.append(stats);
      }
      button.onclick = () => {
        browsing = false;
        if (button.hasAttribute("aria-current") && !patch.hidden) updateFileBar();
        else void open(button.dataset,button);
      };
      row.append(button);
      group.append(row);
      if (target?.path === path && target.kind === kind) active = button;
    }
    const focusGroup=groupControls.includes(document.activeElement) && document.activeElement;
    list.replaceChildren(rows);
    placeGroupControls();
    if (focusGroup?.isConnected) focusGroup.focus({preventScroll:true});
    pages.hidden = listed.length <= pageSize;
    previous.disabled = offset === 0;
    next.disabled = offset + pageSize >= listed.length;
    by("projectDiffPage").textContent = (offset+1) + "–" + Math.min(offset+pageSize,listed.length) + " of " + listed.length;
    if (!matches.length) {
      savePosition();
      generation++;
      selected = undefined;
      continuation=revision=undefined;
      updateFileBar();
      updateProgress();
      showDiff("");
      const empty={remaining:"All matching changes reviewed.",reviewed:"No matching changes reviewed yet.",
        incomplete:"No matching previews need full review. Open changes in Remaining to check them."};
      report(only.checked ? "No patches match this search." : reviewScope.length ? empty[reviewFilter.value] :
        filter.value || kindFilter.value !== "all" ? "No changes match these filters." : "No working tree or staged changes.");
    } else if (target && !reloadPatch) {
      active?.setAttribute("aria-current","true");
      updateFileBar();
      updateProgress();
    } else {
      void open(target || listed[offset] || matches[0],target ? active : list.querySelector("button[data-path]"),saved);
    }
  }

  function filterChanges(reloadPatch = false,saved,advance=false,target) {
    if (!groups) return;
    // Review decisions change the search scope. Keep navigation on the known
    // matches (and an explicit undo destination) until Find rescans that scope.
    const matching=unfiltered && new Set(matches.map(reviewKey));
    if (target) matching?.add(reviewKey(target));
    const query = (lineFilter()?.path || filter.value).toLowerCase();
    const oldIndex=selectedIndex();
    let total = 0;
    reviewScope = [];
    matches = [];
    groupControls.length=0;
    groupBar.replaceChildren();
    for (const option of kindFilter.options) {
      const kind = option.value;
      if (kind === "all") continue;
      const paths = query ? groups[kind].filter(path => path.toLowerCase().includes(query)) : groups[kind];
      total += paths.length;
      option.textContent = labels[kind] + " (" + paths.length + ")";
      if (paths.length && (kindFilter.value === "all" || kindFilter.value === kind)) {
        const start=matches.length;
        for (const path of paths) {
          const item={path,kind};
          reviewScope.push(item);
          if (inReviewFilter(item)) matches.push(item);
        }
        if (matches.length>start) groupToggle(kind,labels[kind]+" ("+(matches.length-start)+")");
      }
    }
    kindFilter.options[0].textContent = "All changes (" + total + ")";
    if (unfiltered) {
      unfiltered.rows=matches;
      matches=matches.filter(item=>matching.has(reviewKey(item)));
      updateGroupCounts();
    }
    let current=target ? matches.find(item=>reviewKey(item)===reviewKey(target)) : matches[selectedIndex()];
    const moved=advance && !current && matches.length;
    if (moved) {
      current=matches[oldIndex] || matches[0];
      collapsed.delete(current.kind);
    }
    updateListed();
    offset=pageStart(listed.indexOf(current));
    find.refilter();
    showPage(reloadPatch || moved,saved,current);
    if (moved || target) list.querySelector('[aria-current]')?.scrollIntoView({block:"nearest"});
  }
  function applyFilters() {
    const problem=repairDiffFilter(filter.value);
    repair.hidden=!problem;
    if (problem) {
      const fix=document.createElement("button");
      fix.type="button";fix.className="side-small";
      fix.textContent=problem.label;
      fix.onclick=()=>{filter.value=problem.replacement;applyFilters();filter.focus();};
      repair.replaceChildren(problem.message+" ",fix);
      if (lastValid && selected) {retained=lastValid;return;}
      retained=problem.replacement;
    } else {
      retained=undefined;
      lastValid=filter.value;
    }
    unfiltered=undefined;
    only.checked=false;
    showAll.hidden=true;
    lastReview=undefined;
    browsing = shortWindow.matches;
    collapsed.clear();
    filterChanges();
    updateAttachmentActions();
    focusFilteredLine();
  }
  filter.oninput = kindFilter.onchange = reviewFilter.onchange = applyFilters;
  clearFilters.onclick=()=>{
    filter.value="";
    kindFilter.value=reviewFilter.value="all";
    filters.hidePopover();
    applyFilters();
    filter.focus();
  };
  previous.onclick = () => { offset -= pageSize; showPage(true,undefined,listed[offset]); };
  next.onclick = () => { offset += pageSize; showPage(true,undefined,listed[offset]); };
  refresh.onclick = () => reload(true,savePosition());
  child.onchange = () => {
    savePosition();
    collapsed.clear();
    find.close();
    selected = undefined;
    filter.value = "";
    kindFilter.value = reviewFilter.value = "all";
    browsing = false;
    void reload(false);
  };
  return {
    setAttached(keys) {
      attached=new Set(keys);
      updateAttachmentActions();
    },
    setVisible(value,target) {
      if (visible === value && !target) return;
      if (jump.open) jump.close();
      if (!value) savePosition();
      visible = value;
      if (target) {
        returnPoint=undefined;
        selected=undefined;
        collapsed.clear();
        find.close();
        filter.value="";
        kindFilter.value=reviewFilter.value="all";
        browsing=false;
        showRepositories();
        return void reload(true,undefined,target);
      }
      if (returnPoint) {
        if (visible) {
          patch.scrollTo(returnPoint.left,returnPoint.top);
          list.scrollTop=returnPoint.listTop;
          returnPoint.button.focus({preventScroll:true});
          returnPoint=undefined;
          find.resume();
          void recheckPatch();
        }
        return;
      }
      if (!visible) find.close();
      void reload();
    },
    discardReturn() {
      if (returnPoint) find.close();
      returnPoint=undefined;
    },
    setScope(key,folder,session) {
      if (workspaceKey === key && repository === folder && sessionId === session) return;
      if (jump.open) jump.close();
      positions.clear();
      collapsed.clear();
      find.close();
      workspaceKey = key;
      repository = folder;
      sessionId = session;
      showRepositories();
      returnPoint=undefined;
      selected = undefined;
      browsing = false;
      filter.value = "";
      kindFilter.value = reviewFilter.value = "all";
      void reload();
    },
  };
}

// Align words and punctuation on paired replacement lines. Bound the work on
// minified sources; those lines still have their full +/- row treatment.
function emphasizeReplacement(before, after, comparison=false) {
  if (before.textContent.length > 4096 || after.textContent.length > 4096) return;
  const tokenize = text => text.match(/\b\d+\.\d+(?:[eE][+-]?\d+)?\b|[\p{L}\p{M}\p{N}_$]+|\s+|[^\s]/gu) || [];
  const old = tokenize(before.textContent), next = tokenize(after.textContent);
  // Very long identifiers can differ by one character. Split shared ends
  // before token alignment without building a quadratic character matrix.
  if (comparison && old.length===next.length) {
    for (let i=old.length-1;i>=0;i--) {
      const a=old[i], b=next[i], limit=Math.min(a.length,b.length);
      if (a===b || limit<24) continue;
      let start=0,end=0;
      while (start<limit && a[start]===b[start]) start++;
      while (end<limit-start && a.at(-1-end)===b.at(-1-end)) end++;
      if (start+end<8) continue;
      for (const tokens of [old,next]) {
        const t=tokens[i], last=t.length-end;
        tokens.splice(i,1,...[t.slice(0,start),t.slice(start,last),t.slice(last)].filter(Boolean));
      }
    }
  }
  const stride = next.length + 1, cells = (old.length + 1) * stride;
  if (!old.length || !next.length || cells > 16384) return;
  const lengths = new Uint16Array(cells);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      const k = i * stride + j;
      lengths[k] = old[i] === next[j] ? 1 + lengths[k + stride + 1] : Math.max(lengths[k + stride], lengths[k + 1]);
    }
  }
  if (!lengths[0]) return;
  const oldMatches = new Set(), newMatches = new Set();
  let i = 0, j = 0;
  while (i < old.length && j < next.length) {
    if (old[i] === next[j]) {
      oldMatches.add(i++);
      newMatches.add(j++);
    } else if (lengths[(i + 1) * stride + j] > lengths[i * stride + j + 1]) i++;
    else j++;
  }
  // Whitespace alone is not a useful anchor for unrelated replacements.
  if (![...oldMatches].some(index => old[index].trim())) return;
  for (const [code,tokens,matched] of [[before,old,oldMatches],[after,next,newMatches]]) {
    // Replacement boundaries can fall inside a string or comment. Slice the
    // already-colored line so its unchanged portions keep their token colors.
    const content = document.createDocumentFragment();
    let part = code.firstChild, offset = 0;
    for (let start = 0; start < tokens.length;) {
      const unchanged = matched.has(start);
      let end = start + 1;
      while (end < tokens.length && matched.has(end) === unchanged) end++;
      const text = tokens.slice(start,end).join("");
      let target = content;
      if (!unchanged) {
        target = document.createElement(comparison ? "span" : "mark");
        if (comparison) target.className="changed-word";

        content.append(target);
      }
      for (let left = text.length; left > 0;) {
        const value = part.textContent;
        const take = Math.min(left,value.length-offset);
        // Preserve syntax spans and Find hits even inside a changed word.
        if (take) {
          const slice = part.cloneNode(false);
          slice.textContent = value.slice(offset,offset+take);
          target.append(slice);
        }
        left -= take;
        offset += take;
        if (offset === value.length) { part = part.nextSibling; offset = 0; }
      }
      start = end;
    }
    code.replaceChildren(content);
  }
}
