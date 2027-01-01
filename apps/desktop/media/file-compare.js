// The engine's change ranges are zero-based, with exclusive ends. Keep the two
// line counters independent so context links still work after an insertion.
function comparisonHits(text,query,{sensitive,word}={}) {
  if (!query) return [];
  const literal=query.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const edge="[\\p{L}\\p{M}\\p{N}_]";
  const pattern=new RegExp(word?"(?<!"+edge+")"+literal+"(?!"+edge+")":literal,sensitive?"gu":"giu");
  return Array.from(text.matchAll(pattern),hit=>hit.index);
}
function adjacentDifference(differences,match,step) {
  return step>0 ? differences.findIndex(i=>i>match) : differences.findLastIndex(i=>i<match);
}
function fileComparisonRows({before,after,changes,beforeRange,afterRange},expanded=new Set(),query="",scope="all",options={}) {
  const hits=text=>comparisonHits(text,query,options);
  const rows=[], differences=[], matches=[];
  const oldOffset=(beforeRange?.startLine ?? 1)-1, newOffset=(afterRange?.startLine ?? 1)-1;
  let old=0, next=0, added=0, removed=0;
  function line() {
    const left=before[old],right=after[next];
    const row={kind:"context",text:left,before:oldOffset+(++old),after:newOffset+(++next)};
    if (query && scope==="all" && left!==right) {
      const l=hits(left).length,r=hits(right).length;
      if (l!==r) {
        row.source=l>r?"Before":"After";
        if (r>l) row.text=right;
      }
    }
    rows.push(row);
  }
  function context(end,tail=false) {
    if (end-old>(tail ? 2 : 4)) {
      if (old || next) for (let i=0;i<2;i++) line();
      const skip=end-old-(tail ? 0 : 2);
      const expandedHere=expanded.has(old);
      const found=query && scope==="all" && before.slice(old,old+skip).some((text,i)=>hits(text).length || hits(after[next+i]).length);
      const gap={kind:"gap",text:skip+" unchanged "+(skip===1?"line":"lines"),start:old,opposite:next,expanded:!!(expandedHere||found),found:!!found};
      rows.push(gap);
      if (!expandedHere && !found) {old+=skip;next+=skip;}
      else if (found) {
        const stop=old+skip;
        gap.hitCount=0;
        while (old<stop) {
          line();
          rows.at(-1).gap=gap;
          if (hits(rows.at(-1).text).length) gap.hitCount++;
        }
      }
    }
    while (old<end) line();
  }
  for (const change of changes) {
    context(change.oldStart);
    differences.push(rows.length);
    while (old<change.oldEnd) rows.push({kind:"remove",text:before[old],before:oldOffset+(++old)});
    while (next<change.newEnd) rows.push({kind:"add",text:after[next],after:newOffset+(++next)});
    const replacements=Math.min(change.oldEnd-change.oldStart,change.newEnd-change.newStart);
    const start=differences.at(-1), second=start+change.oldEnd-change.oldStart;
    for (let i=0;i<replacements;i++) {
      rows[start+i].paired=second+i;
      rows[second+i].paired=start+i;
    }
    removed+=change.oldEnd-change.oldStart;
    added+=change.newEnd-change.newStart;
  }
  if (changes.length || query) context(before.length,true);
  if (query) rows.forEach((row,index)=>{
    if (row.kind==="gap" || (scope!=="all" && (scope==="changes" ? row.kind==="context" : row.kind!==scope))) return;
    const [at]=hits(row.text);
    if (at>=0) {row.match=at; matches.push(index);}
  });
  const summary=classifyChanges(rows,differences,added,removed);
  return {rows,added,removed,differences,matches,summary};
}

function classifyChanges(rows,differences,added,removed) {
  const identities=new Map();
  let moves=0,replacements=0;
  for (const [i,row] of rows.entries()) {
    if (!["remove","add"].includes(row.kind) || !row.text.trim()) continue;
    const key=row.text.replace(/[\r\n]+$/,"");
    if (!identities.has(key)) identities.set(key,[]);
    identities.get(key).push(i);
  }
  for (const pair of identities.values()) {
    if (pair.length!==2) continue;
    const [a,b]=pair;
    if (rows[a].kind===rows[b].kind) continue;
    if (rows[a].paired===b) continue;
    rows[a].partner=b;
    rows[b].partner=a;
    moves++;
  }
  for (const start of differences) {
    const old=[],fresh=[];
    for (let i=start;i<rows.length && ["remove","add"].includes(rows[i].kind);i++) {
      const row=rows[i];
      delete row.paired;
      if (row.partner===undefined) (row.kind==="remove"?old:fresh).push(i);
    }
    if (!old.length || old.length!==fresh.length) continue;
    // Multiple replacements require a stable key in the same order. Keep
    // raw rows and line anchors intact, including repeated or reordered keys.
    if (old.length>1) {
      const key=i=>rows[i].text.match(/^\s*([^,;:\t=|\r\n]+?)[ \t]*[,;:\t=|]/)?.[1].trim();
      const names=old.map(key);
      if (new Set(names).size!==names.length || !names.every((name,i)=>name && name===key(fresh[i]))) continue;
    }
    old.forEach((a,i)=>{
      const b=fresh[i];
      rows[a].paired=b;
      rows[b].paired=a;
      replacements++;
    });
  }
  return {moves,replacements,insertions:added-moves-replacements,deletions:removed-moves-replacements};
}

function markSpacing(code) {
  const walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT), nodes=[];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (!/[ \t]/.test(node.data)) continue;
    const tokens=node.data.split(/([ \t]+)/).map(text=>{
      if (!/^[ \t]+$/.test(text)) return text;
      const span=document.createElement("span");
      span.className="comparison-spacing";
      span.dataset.spaces=text.replaceAll(" ","·").replaceAll("\t","→");
      span.textContent=text;
      return span;
    });
    node.replaceWith(...tokens);
  }
}

// Anchor a comparison to the line of the actual file, even when it switches sides.
// Only pairs aligned as unchanged by the active options are hidden edits.
function whitespaceDescription(text) {
  const tabs=text.split("\t").length-1,spaces=text.split(" ").length-1;
  return [tabs && tabs+" tab"+(tabs===1?"":"s"),spaces && spaces+" space"+(spaces===1?"":"s")].filter(Boolean).join(" and ");
}
function hiddenFormatting({before,after,changes,beforeRange,afterRange}) {
  const count={spaces:0,endings:0,both:0},samples=[];
  let old=0,next=0;
  const ending=line=>line.match(/[\r\n]+$/)?.[0]||"";
  const sample=line=>line.replace(/[\r\n]+$/,"").slice(-44).replace(/[ \t]+$/,s=>s.replaceAll(" ","·").replaceAll("\t","→"))+
    ({"\r\n":" CRLF","\n":" LF","\r":" CR"}[ending(line)]||" No newline");
  for (const change of [...changes,{oldStart:before.length}]) {
    while (old<change.oldStart && next<after.length) {
      const left=before[old++],right=after[next++];
      if (left===right) continue;
      const spaces=left.replace(/[\r\n]+$/,"")!==right.replace(/[\r\n]+$/,"");
      const kind=spaces && ending(left)!==ending(right) ? "both" : spaces?"spaces":"endings";
      count[kind]++;
      const detail=text=>sample(text)+" · "+(whitespaceDescription(text.replace(/[\r\n]+$/,"").match(/[ \t]+$/)?.[0]||"") || "no trailing whitespace");
      samples.push({old:old+(beforeRange?.startLine||1)-1,next:next+(afterRange?.startLine||1)-1,
        before:detail(left),after:detail(right)});
    }
    old=change.oldEnd;
    next=change.newEnd;
  }
  return {...count,samples};
}

function compactReplacement(text,other,focus=-1,length=0) {
  if (text.length<100) return;
  const limit=Math.min(text.length,other.length);
  let start=0,end=0;
  while (start<limit && text[start]===other[start]) start++;
  while (end<limit-start && text[text.length-1-end]===other[other.length-1-end]) end++;
  start=Math.max(0,start-24);
  end=Math.max(0,end-24);
  if (focus>=0) {
    start=Math.min(start,Math.max(0,focus-16));
    end=Math.min(end,Math.max(0,text.length-focus-length-16));
  }
  if (start+end<34) return;
  if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
  if (/[\uDC00-\uDFFF]/.test(text[text.length-end])) end--;
  return (start?"… ":"")+text.slice(start,text.length-end)+(end?" …":"");
}

function comparisonAnchor(view,position,swapped) {
  const side=swapped ? (position.side==="before" ? "after" : "before") : position.side;
  const found=view.matches.length>0;
  let best, distance=Infinity;
  const candidates=position.matched && found ? view.matches : view.rows.map((_,i)=>i);
  if (position.matched && position.text && found) {
    const identical=candidates.filter(i=>view.rows[i].text===position.text);
    const same=identical.filter(i=>view.rows[i][side]!==undefined);
    const options=same.length?same:identical;
    if (options.length===1) return {index:options[0],match:view.matches.indexOf(options[0]),missing:false};
    if (options.length>1) return {ambiguous:options};
  }
  for (const index of candidates) {
    const line=view.rows[index][side];
    if (line===undefined) continue;
    const gap=Math.abs(line-position.line);
    if (gap<distance) { best=index;distance=gap; }
    if (!gap) break;
  }
  const index=best ?? candidates[0];
  return {index,match:Math.max(0,view.matches.indexOf(index)),missing:position.matched && (!found || distance>0)};
}

function comparisonStep(pair,step) {
  return pair.map(range=>{
    if (!range) return;
    const span=range.endLine-range.startLine+1;
    const startLine=Math.max(1,range.startLine+step*span);
    return {startLine,endLine:startLine+span-1};
  });
}
function comparisonProblem(start,end) {
  if (![start,end].every(n=>Number.isSafeInteger(n) && n>0)) return {text:"Enter two positive line numbers."};
  if (end<start) return {text:"Last line precedes first.",action:"Swap endpoints",values:[end,start]};
  if (end-start>=256) return {text:"This range exceeds 256 lines.",action:"Use "+start+"–"+(start+255),values:[start,start+255]};
}

// Use only unambiguous anchors. Repeated boilerplate is not evidence for a shift.
function rangeOffset(before,after,start,end) {
  const anchors=page=>{
    const found=new Map();
    for (const [i,text] of page.text.split(/\r\n?|\n/).entries()) {
      if (text.trim()) found.set(text,found.has(text) ? 0 : (page.firstLine||1)+i);
    }
    return found;
  };
  const right=anchors(after), votes=new Map();
  for (const [text,line] of anchors(before)) {
    if (!line || line<start-5 || line>end+5 || !right.get(text)) continue;
    const shift=right.get(text)-line;
    votes.set(shift,(votes.get(shift)||0)+1);
  }
  const [best,second]=[...votes].sort((a,b)=>b[1]-a[1]);
  if (best && best[1]>=2 && (!second || best[1]>2*second[1]) && start+best[0]>0) return best[0];
}

function createFileComparison(by,compare,open,errorText,workspace=()=>"",find,peek) {
  const button=by("sideCompareFile"), dialog=by("fileCompareDialog"), base=by("fileCompareBase");
  const status=by("fileCompareStatus"), diff=by("fileCompareDiff"), pages=by("fileComparePages");
  const previous=by("fileComparePrevious"), next=by("fileCompareNext"), pageSize=160;
  const back=by("backToComparison"), ranges=by("fileCompareRanges"), form=by("fileCompareRangeForm");
  const sensitive=by("fileCompareCase"), word=by("fileCompareWord");
  const options=()=>({sensitive:sensitive.checked,word:word.checked});
  const query=by("fileCompareQuery"), navigation=by("fileCompareNavigation");
  const previousChange=by("fileComparePreviousChange"), nextChange=by("fileCompareNextChange");
  const previousMatch=by("fileComparePreviousMatch"), nextMatch=by("fileCompareNextMatch");
  const label=item=>(item.repositoryLabel || by("sideFileWorkspace").dataset.primaryLabel || ".")+" / "+item.path;
  const ref=(item,range)=>({path:item.path,repository:item.repository || "",range});
  const fields=["Before","After"].map(side=>[by("fileCompare"+side+"Start"),by("fileCompare"+side+"End")]);
  const link=by("fileCompareLink"), around=by("fileCompareAround");
  const earlier=by("fileCompareEarlier"), later=by("fileCompareLater");
  const expanded=new Set(), scope=by("fileCompareScope");
  const history=[], revert=by("fileCompareRevert"), repair=by("fileCompareRepair"), pending=by("fileComparePending");
  let cursor=0, occurrence=0, lastSearchPosition, atEnd=false, independent, successful;
  const endAction=by("fileCompareEnd");
  let current, pins=[], generation=0, snapshot, resume;
  let pinnedFiles, active, reversed, before, after, applied, view, page, difference, match;
  const records=new Map(), restore=by("fileCompareResume"), broaden=by("fileCompareBroaden");
  let previousRanges, returnToSearch;
  const ignoreEndings=by("fileCompareIgnoreEndings"), ignoreTrailing=by("fileCompareIgnoreTrailing");
  const nearest=by("fileCompareNearest"), ignoreFinal=by("fileCompareIgnoreFinal");
  const collapse=by("fileCompareCollapse");
  collapse.onchange=()=>{showPage(page);centerMatch();};
  const fold=by("fileCompareFold"), format=by("fileCompareFormatting");
  let folded=false,atEdit=false;
  fold.onclick=()=>{
    folded=!folded;
    fold.textContent=folded?"Expand replacements":"Compact replacements";
    if (view) showRow(!atEdit && view.matches.length?view.matches[match]:view.differences[difference]||0);
  };
  ignoreFinal.onchange=ignoreEndings.onchange=ignoreTrailing.onchange=()=>{
    const saved=position();
    if (saved && !saved.matched && view.differences.length) saved.edit=true;
    void load(saved);
  };
  const align=by("fileCompareAlign");
  let alignmentTicket=0;
  align.onclick=async()=>{
    const [start,end]=fields[0].map(input=>input.valueAsNumber);
    if (comparisonProblem(start,end)) { pending.textContent="Enter a valid Before range.";return; }
    const token=++alignmentTicket, version=generation;
    try {
      const pair=await Promise.all([before,after].map(item=>peek(item.path,item.repository,Math.floor((start+end)/2))));
      if (token!==alignmentTicket || version!==generation) return;
      const offset=rangeOffset(...pair,start,end);
      if (offset===undefined) {pending.textContent="No unique alignment nearby. Set the After range manually.";return;}
      link.checked=false;
      independent=undefined;
      fields[1][0].value=start+offset;
      fields[1][1].value=end+offset;
      validate();
      pending.textContent="Offset "+(offset>0?"+":"")+offset+" lines · After "+(start+offset)+"–"+(end+offset)+" · Compare ranges to apply";
      by("fileCompareApply").focus();
    } catch (error) {
      if (token===alignmentTicket && version===generation) pending.textContent=errorText(error);
    }
  };
  const compact=matchMedia("(max-height:680px)");
  function centerMatch() {
    if (!dialog.open) return;
    if (compact.matches && ranges.open && !ranges.contains(document.activeElement)) ranges.open=false;
    const target=atEdit ? diff.querySelector("[data-active]") : diff.querySelector("mark[aria-current]");
    target?.scrollIntoView({block:"center",inline:"nearest"});
  }
  compact.addEventListener("change",centerMatch);
  new ResizeObserver(()=>{ if (!ranges.open) centerMatch(); }).observe(diff);
  const pairKey=()=>JSON.stringify([workspace(),...[active,pinnedFiles[base.selectedIndex]].map(i=>JSON.stringify([i.repository,i.path])).sort()]);
  function remember() {
    if (!view || !snapshot || !successful || !dialog.open) return;
    const key=pairKey();
    records.delete(key);
    records.set(key,{before:label(before),pair:successful.pair,linked:link.checked,term:query.value,
      scope:scope.value,...options(),saved:position(),revisions:snapshot.revisions});
    if (records.size>10) records.delete(records.keys().next().value);
  }
  restore.onclick=()=>{
    const item=records.get(pairKey());
    if (!item) return;
    reversed=label(active)===item.before;
    query.value=item.term;
    sensitive.checked=!!item.sensitive;
    word.checked=!!item.word;
    scope.value=item.scope;
    link.checked=item.linked;
    ranges.open=item.pair.some(Boolean);
    history.splice(0,history.length,item.pair.slice());
    cursor=0;
    applied=history[0];
    writeRanges(applied);
    restore.hidden=true;
    void load(item.saved,false,item.revisions);
  };
  broaden.onclick=()=>{
    const returning=previousRanges;
    previousRanges=returning ? undefined : {applied:applied.slice(),linked:link.checked};
    link.checked=!!returning?.linked;
    ranges.open=!!returning;
    history.splice(0,history.length,returning?.applied || [undefined,undefined]);
    cursor=0;
    applyPair(history[0]);
  };
  dialog.addEventListener("cancel",remember);
  function discard() {
    generation++;
    resume=snapshot=view=successful=independent=undefined;
    diff.replaceChildren();
    back.hidden=true;
  }
  function close() {
    remember();
    if (dialog.open) dialog.close();
    discard();
  }
  function lineButton(item,line,text) {
    if (!line) return document.createElement("span");
    const link=document.createElement("button");
    link.type="button";
    link.dataset.line=link.textContent=String(line);
    link.title="Open "+label(item)+" at line "+line;
    link.setAttribute("aria-label",link.title);
    link.onclick=()=>{
      remember();
      resume={link,top:diff.scrollTop,left:diff.scrollLeft,outer:dialog.scrollTop};
      back.hidden=false;
      dialog.close();
      open(item,line,text);
    };
    return link;
  }
  function gapButton(row) {
    const gap=document.createElement("button");
    gap.type="button";
    const open=row.expanded && (!row.found || !collapse.checked || expanded.has(row.start));
    gap.textContent=(open ? "− " : "+ ")+row.text+(row.found ? " · "+row.hitCount+" matching lines" : "");
    gap.setAttribute("aria-expanded",String(open));
    gap.disabled=row.found && !collapse.checked;
    gap.onclick=()=>{
      if (!expanded.delete(row.start)) expanded.add(row.start);
      rebuild();
      showRow(view.rows.findIndex(item=>item.kind==="gap" && item.start===row.start),true);
    };
    return gap;
  }
  function rowNode(row,index) {
    const node=document.createElement("div");
    node.dataset.kind=row.kind;
    if (collapse.checked && row.gap && !expanded.has(row.gap.start) && (atEdit || index!==view.matches[match])) {
      node.hidden=true;
      return node;
    }
    node.toggleAttribute("data-active",index===view.differences[difference]);
    node.toggleAttribute("data-match",index===view.matches[match]);
    if (row.kind==="gap") node.append(gapButton(row));
    else {
      const code=document.createElement("code"), marker=document.createElement("span");
      marker.textContent=row.kind==="remove" ? "−" : row.kind==="add" ? "+" : "";
      const text=row.text.replace(/[\r\n]+$/,"");
      const pair=view.rows[row.paired]?.text.replace(/[\r\n]+$/,"");
      const offsets=row.match!==undefined?comparisonHits(text,query.value,options()):[];
      const active=index===view.matches[match]?offsets[occurrence]:undefined;
      const shortened=pair!==undefined && folded && text.length<=4096 && compactReplacement(text,pair,active,query.value.length);
      const visible=shortened||text;
      if (shortened) code.title=text;
      if (offsets.length) {
        const current=shortened && active!==undefined ?
          (visible.startsWith("… ")?active-text.indexOf(visible.slice(2,visible.endsWith(" …")?-2:undefined))+2:active):active;
        let cursor=0;
        for (const at of shortened ? comparisonHits(visible,query.value,options()) : offsets) {
          const highlight=document.createElement("mark");
          highlight.textContent=visible.slice(at,at+query.value.length);
          if (/^[ \t]+$/.test(query.value)) highlight.dataset.whitespace=query.value.replaceAll(" ","·").replaceAll("\t","⇥");
          if (at===current) highlight.setAttribute("aria-current","true");
          code.append(visible.slice(cursor,at),highlight);
          cursor=at+query.value.length;
        }
        code.append(visible.slice(cursor));
      } else code.textContent=visible;
      if (pair!==undefined && text.length<=4096) {
        const other=document.createElement("code");
        other.textContent=shortened?compactReplacement(pair,text)??pair:pair;
        emphasizeReplacement(...(row.kind==="remove"?[code,other]:[other,code]),true);
      }
      node.append(lineButton(before,row.before,text),lineButton(after,row.after,text),marker,code);
      const indent=text.match(/^[ \t]+/)?.[0];
      if (indent) code.setAttribute("aria-label",whitespaceDescription(indent)+" indentation · "+text);
      if (by("fileCompareWhitespace").checked) markSpacing(code);
      if (row.partner!==undefined) {
        const partner=view.rows[row.partner], jump=document.createElement("button");
        jump.type="button";
        jump.textContent=partner.before ? "Moved from "+partner.before : "Moved to "+partner.after;
        jump.onclick=()=>{
          showRow(row.partner);
          diff.children[row.partner%pageSize].querySelector("code button")?.focus({preventScroll:true});
        };
        code.append(jump);
      }
      if (row.kind!=="context") {
        const ending=document.createElement("small");
        ending.textContent=row.text.endsWith("\r\n") ? "CRLF" : row.text.endsWith("\n") ? "LF" :
          row.text.endsWith("\r") ? "CR" : "No newline";
        const trailing=text.match(/[ \t]+$/)?.[0];
        if (trailing) ending.textContent=trailing.slice(0,15).replaceAll(" ","·").replaceAll("\t","→")+" × "+trailing.length+" · "+ending.textContent;
        const gaps=[...text.matchAll(/ {4,}(?=\S)/g)];
        if (gaps.length) {
          const info=gaps.map(gap=>gap[0].length+" spaces at column "+(gap.index+1));
          ending.textContent=info[0]+(gaps.length>1?" · +"+(gaps.length-1)+" more":"")+" · "+ending.textContent;
          ending.title=info.join("\n");
        }
        code.append(ending);
      }
    }
    return node;
  }
  function showPage(index) {
    page=index;
    const start=index*pageSize;
    diff.replaceChildren(...view.rows.slice(start,start+pageSize).map((row,i)=>rowNode(row,start+i)));
    diff.scrollTop=diff.scrollLeft=0;
    pages.hidden=view.rows.length<=pageSize;
    previous.disabled=!index;
    next.disabled=(index+1)*pageSize>=view.rows.length;
    by("fileComparePage").textContent="Page "+(index+1)+" of "+Math.ceil(view.rows.length/pageSize);
    const anchor=!atEdit && view.matches[match]!==undefined && view.rows[view.matches[match]].kind==="context";
    previousChange.disabled=anchor ? adjacentDifference(view.differences,view.matches[match],-1)<0 : difference<=0;
    nextChange.disabled=anchor ? adjacentDifference(view.differences,view.matches[match],1)<0 : difference>=view.differences.length-1;
    by("fileCompareChange").textContent=view.differences.length ? "Difference "+(difference+1)+" of "+view.differences.length : "No differences";
    const context=view.rows[view.matches[match]];
    nearest.hidden=true;
    if (atEdit && context) {
      nearest.hidden=false;
      nearest.textContent="Back to match";
      nearest.onclick=()=>showMatch(0);
      by("fileCompareChange").textContent+=" · Saved hit at "+(context.before?"Before "+context.before:"After "+context.after);
    } else if (context?.kind==="context") {
      const current=view.matches[match];
      by("fileCompareChange").textContent="Unchanged · Before "+context.before+" / After "+context.after;
      if (view.differences.length) {
        const distance=index=>{
          const row=view.rows[index];
          return row.before!==undefined ? Math.abs(row.before-context.before) : Math.abs(row.after-context.after);
        };
        const closest=view.differences.reduce((x,y)=>distance(y)<distance(x)?y:x);
        nearest.hidden=false;
        const edit=view.rows[closest];
        nearest.textContent="Nearest edit · "+(edit.before?"Before "+edit.before:"After "+edit.after)+(closest<current?" above":" below");
        nearest.onclick=()=>{
          difference=view.differences.indexOf(closest);
          atEdit=true;
          showRow(closest);
        };
      }
    }
    previousMatch.disabled=nextMatch.disabled=!view.matches.length;
    by("fileCompareMatches").textContent=!query.value ? "" : view.matches.length ?
      (match+1)+" of "+view.matches.length+" matching "+(view.matches.length===1?"line":"lines")+
        (context?.source?" · "+context.source+" only":"")+(hits()>1?" · hit "+(occurrence+1)+"/"+hits():"") : "No matches"+
          (applied.some(Boolean) ? " in "+[snapshot.beforeRange,snapshot.afterRange].map(r=>r ? r.startLine+"–"+r.endLine : "whole file").join(" / ") : "");
    if (/^[ \t]+$/.test(query.value)) by("fileCompareMatches").prepend(whitespaceDescription(query.value)+" · ");
    if (view.breakdown) by("fileCompareMatches").append(view.breakdown);
    broaden.hidden=!previousRanges && (!applied.some(Boolean) || !query.value || !!view.matches.length);
    if (previousRanges) {
      const [left,right]=previousRanges.applied.map(r=>r ? r.startLine+"–"+r.endLine : "whole file");
      broaden.textContent="Return to "+(left===right?left:"Before "+left+" / After "+right);
    } else broaden.textContent="Search whole files";
  }
  function showRow(index,focus=false) {
    showPage(Math.floor(index/pageSize));
    const node=diff.children[index%pageSize];
    node.scrollIntoView({block:"center"});
    if (focus) node.querySelector("button")?.focus({preventScroll:true});
  }
  function hits() {
    const row=view.rows[view.matches[match]];
    return row && query.value ? comparisonHits(row.text,query.value,options()).length : 0;
  }
  function showMatch(step) {
    atEdit=false;
    const total=view.matches.length;
    if (!total) return;
    occurrence+=step;
    if (occurrence<0 || occurrence>=hits()) {
      match=(match+step+total)%total;
      occurrence=step<0 ? hits()-1 : 0;
    }
    difference=Math.max(0,view.differences.findLastIndex(i=>i<=view.matches[match]));
    showRow(view.matches[match]);
    diff.querySelector("mark[aria-current]")?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  function showDifference(step) {
    if (step && !atEdit && view.rows[view.matches[match]]?.kind==="context") {
      const next=adjacentDifference(view.differences,view.matches[match],step);
      if (next<0) return;
      difference=next;
    } else difference+=step;
    atEdit=true;
    showRow(view.differences[difference]);
  }
  function rebuild() {
    view=fileComparisonRows(snapshot,expanded,query.value,scope.value,options());
    by("fileCompareCollapseLabel").hidden=!view.rows.some(row=>row.found);
    const counts={context:0,add:0,remove:0};
    for (const index of view.matches) counts[view.rows[index].kind]++;
    view.breakdown=counts.add && counts.remove && scope.value==="all"
      ? " · "+counts.context+" unchanged · "+counts.remove+" removed · "+counts.add+" added" : "";
    fold.hidden=!view.rows.some(row=>row.paired!==undefined && row.text.length<=4096 &&
      compactReplacement(row.text,view.rows[row.paired].text));
  }
  const recovery=document.createElement("span");
  sensitive.onchange=word.onchange=scope.onchange=query.oninput=()=>{
    recovery.remove();
    atEdit=false;
    occurrence=0;lastSearchPosition=undefined;
    if (!snapshot) return;
    rebuild();
    match=0;
    if (view.matches.length) showMatch(0);
    else if (view.differences.length) showDifference(0);
    else showPage(0);
  };
  dialog.addEventListener("keydown",event=>{
    if (navigation.hidden || event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") {
      query.focus();query.select();
    } else if (event.altKey && event.key==="ArrowUp") previousChange.click();
    else if (event.altKey && event.key==="ArrowDown") nextChange.click();
    else if (event.key==="F3" || event.target===query && event.key==="Enter") showMatch(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  function pageStep(step) {
    const target=page+step;
    difference=Math.max(0,view.differences.findLastIndex(i=>i<=target*pageSize));
    showPage(target);
  }
  previous.onclick=()=>pageStep(-1);
  next.onclick=()=>pageStep(1);
  previousChange.onclick=()=>showDifference(-1);
  nextChange.onclick=()=>showDifference(1);
  previousMatch.onclick=()=>showMatch(-1);
  nextMatch.onclick=()=>showMatch(1);

  const read=()=>compare(ref(before,applied[0]),ref(after,applied[1]),{
    ignoreEndings:ignoreEndings.checked,ignoreTrailing:ignoreTrailing.checked,ignoreFinal:ignoreFinal.checked});
  const source=(item,range)=>label(item)+(range?.empty ? " · End of file at "+range.endLine :
    range ? " · Lines "+range.startLine+"–"+range.endLine : "");
  function position() {
    if (!view?.rows.length) return;
    const bounds=diff.getBoundingClientRect();
    const visible=node=>{
      if (!node || node.dataset.kind==="gap") return false;
      const rect=node.getBoundingClientRect();
      return rect.bottom>bounds.top && rect.top<bounds.bottom;
    };
    const onScreen=index=>visible(diff.children[index-page*pageSize]);
    const matched=!atEdit && onScreen(view.matches[match]) ? view.matches[match] : undefined;
    const activeChange=onScreen(view.differences[difference]) ? view.differences[difference] : undefined;
    const index=matched ?? activeChange ?? page*pageSize+Math.max(Array.from(diff.children).findIndex(visible),0);
    const row=view.rows[index], side=row.before ? "before" : "after";
    const node=diff.children[index-page*pageSize];
    const hit=view.rows[view.matches[match]], hitSide=hit?.before?"before":"after";
    const column=hit ? comparisonHits(hit.text,query.value,options())[occurrence] : 0;
    return {matched:matched!==undefined,side,line:row[side],text:row.text,column,left:diff.scrollLeft,
      edit:atEdit && activeChange!==undefined,
      hit:hit && {matched:true,side:hitSide,line:hit[hitSide],text:hit.text},
      opposite:view.rows.filter(row=>row.kind==="gap" && expanded.has(row.start)).map(row=>row.opposite),
      offset:node && node.getBoundingClientRect().top-bounds.top};
  }
  function replaceMissing(side) {
    const target=side==="Before" ? before : after;
    by("fileCompare"+side).textContent=label(target)+" · Missing";
    const field=document.createElement("input"), action=document.createElement("button");
    field.setAttribute("aria-label","Replacement path for "+side);
    field.value=target.path;
    action.textContent="Replace "+side.toLowerCase()+" file";
    action.type="button";
    action.onclick=()=>{
      const path=field.value.trim();
      if (!path || path===target.path) {field.focus();return;}
      const item={path,repository:target.repository,repositoryLabel:target.repositoryLabel};
      if (target===active) active=item;
      else {
        pinnedFiles=pinnedFiles.slice();
        pinnedFiles[base.selectedIndex]=item;
        base.selectedOptions[0].textContent=label(item);
      }
      restore.hidden=true;
      void load(position());
    };
    const choose=document.createElement("button"), list=document.createElement("div"), preview=document.createElement("pre");
    choose.type="button";
    choose.textContent="Find replacement";
    let search=0;
    field.oninput=()=>{search++;list.replaceChildren();preview.replaceChildren();};
    choose.onclick=async()=>{
      const n=++search, term=field.value.trim();
      list.textContent="Searching…";
      preview.replaceChildren();
      try {
        const result=await find(term,target.repository);
        if (!choose.isConnected || search!==n) return;
        const paths=result.paths||result.files.map(item=>item.path);
        list.textContent=paths.length ? "" : "No files found. Try part of the name.";
        for (const name of paths.slice(0,20)) {
          const button=document.createElement("button");
          button.type="button";
          button.textContent=name;
          button.onclick=async()=>{
            const ticket=++search;
            field.value=name;
            preview.textContent="Loading…";
            try {
              const page=await peek(name,target.repository,1);
              if (ticket===search) preview.textContent=page.text.slice(0,800);
            } catch (error) {if (ticket===search) preview.textContent=errorText(error);}
          };
          list.append(button);
        }
      } catch (error) {if (n===search) list.textContent=errorText(error);}
    };
    status.append(" ",field,choose,action,list,preview);
  }
  async function load(saved,swapped=false,revisions) {
    const id=++generation, pinned=pinnedFiles[base.selectedIndex];
    [before,after]=reversed ? [active,pinned] : [pinned,active];
    const previous=successful?.before===before && successful.after===after ? successful : undefined;
    if (!previous) {
      by("fileCompareBefore").textContent=label(before);
      by("fileCompareAfter").textContent=label(after);
      diff.replaceChildren();
      navigation.hidden=pages.hidden=true;
      view=snapshot=undefined;
    }
    endAction.hidden=true;
    occurrence=0;
    atEnd=false;
    if (!saved || swapped) expanded.clear();
    if (swapped && saved) for (const index of saved.opposite) expanded.add(index);
    const line=active.atLine || active.page?.startLine;
    around.hidden=!line;
    if (line) around.textContent="Compare around line "+line;
    earlier.hidden=later.hidden=!applied.some(Boolean);
    validate();
    status.textContent="Reading both files…";
    try {
      const result=await read();
      if (id!==generation || !dialog.open) return;
      by("fileCompareBefore").textContent=source(before,result.beforeRange);
      by("fileCompareAfter").textContent=source(after,result.afterRange);
      atEnd=!result.more.some(Boolean);
      successful={before,after,pair:applied.slice(),atEnd};
      validate();
      if (result.notice) {
        status.textContent=result.notice;
        ranges.open=true;
        navigation.hidden=pages.hidden=true;
        view=snapshot=undefined;
        diff.replaceChildren();
        return;
      }
      const endings=lines=>[...new Set(lines.map(t=>t.endsWith("\r\n")?"CRLF":t.endsWith("\n")?"LF":t.endsWith("\r")?"CR":"").filter(Boolean))].join(" / ");
      const oldEnd=endings(result.before), nextEnd=endings(result.after);
      by("fileCompareSeparators").textContent=oldEnd===nextEnd?"":(oldEnd||"No separator")+" → "+(nextEnd||"No separator");
      snapshot=result;
      atEdit=!!saved?.edit;
      const hidden=hiddenFormatting(result);
      format.hidden=!hidden.samples.length;
      const total=hidden.samples.length;
      format.querySelector("summary").textContent="Hidden · "+total+" "+(total===1?"line":"lines")+" · "+
        (hidden.spaces+hidden.both)+" with whitespace changes · "+(hidden.endings+hidden.both)+" with ending changes";
      const list=format.querySelector("pre");
      function showFormatting(all) {
        const sample=!all && total>3;
        list.replaceChildren((sample?"Sample · 3 of "+total:"All "+total)+" · → tab   · space ");
        if (sample) {
          const more=document.createElement("button");
          more.type="button";
          more.textContent="Show all "+total;
          more.onclick=()=>showFormatting(true);
          list.append(more);
        }
        for (const row of hidden.samples.slice(0,sample?3:total)) {
          const old=row.old-(result.beforeRange?.startLine??1), next=row.next-(result.afterRange?.startLine??1);
          list.append("\nBefore ",lineButton(before,row.old,result.before[old].replace(/[\r\n]+$/,"")),"  ",row.before,
            "\nAfter  ",lineButton(after,row.next,result.after[next].replace(/[\r\n]+$/,"")),"  ",row.after,"\n");
        }
      }
      showFormatting(false);
      rebuild();
      difference=match=0;
      const {moves,replacements,insertions,deletions}=view.summary;
      const counts=[moves && moves+(moves===1?" possible move":" possible moves"),
        replacements && replacements+(replacements===1?" replacement":" replacements"),
        insertions && insertions+(insertions===1?" insertion":" insertions"),
        deletions && deletions+(deletions===1?" deletion":" deletions")].filter(Boolean).join(" · ");
      status.textContent=(counts?counts+" · Raw totals · ":"")+view.removed+" removed · "+view.added+" added"+
        (result.grouped ? " · Large changes grouped" : "")+" · Select a line number to open its file.";
      const left=result.before,right=result.after;
      const body=line=>line.replace(/(?:\r\n|\r|\n)$/,"");
      const onlyEndings=left.length===right.length && view.added>0 && left.every((line,i)=>body(line)===body(right[i]) &&
        (line===body(line))===(right[i]===body(right[i])));
      if (onlyEndings) status.textContent="Only line endings changed · "+left.filter((line,i)=>line!==right[i]).length+
        " lines · "+oldEnd+" → "+nextEnd+" · Ignore line endings to hide these rows.";
      if (!applied.some(Boolean) && view.removed===1 && view.added===1 && left.length===right.length &&
          left.slice(0,-1).every((line,i)=>line===right[i])) {
        const a=left.at(-1), b=right.at(-1),strip=s=>s.replace(/(?:\r\n|\r|\n)$/,"");
        if (strip(a)===strip(b) && (strip(a)===a || strip(b)===b))
          status.textContent="Final newline "+(strip(a)===a?"added":"removed")+" · Ignore line endings only normalizes line ending styles.";
      }
      navigation.hidden=false;
      if (!result.changes.length) {
        status.textContent=ignoreFinal.checked || ignoreEndings.checked || ignoreTrailing.checked ? "No differences with these options." : applied.some(Boolean) ? "The selected text is identical." : "The files have identical text.";
        if (!view.matches.length) return showPage(0);
        if (!saved) return showMatch(0);
      }
      if (!atEnd) {
        const ended=result.more.findIndex((more,i)=>applied[i] && !more);
        if (ended>=0) status.textContent+=" "+(ended?"After":"Before")+" has ended. Later lines continue on the other side.";
      }
      if (!saved) {
        if (view.matches.length) {
          if (lastSearchPosition) match=comparisonAnchor(view,lastSearchPosition,false).match;
          return showMatch(0);
        }
        return showPage(0);
      }
      const restored=comparisonAnchor(view,saved,swapped);
      const target=saved.hit?comparisonAnchor(view,saved.hit,swapped):restored;
      if (target.ambiguous) {
        const chooser=document.createElement("select");
        chooser.setAttribute("aria-label","Choose matching line");
        chooser.add(new Option("Choose a matching line…",""));
        for (const index of target.ambiguous) {
          const row=view.rows[index];
          chooser.add(new Option(row.before?"Before "+row.before:"After "+row.after,String(index)));
        }
        chooser.onchange=()=>{
          if (!chooser.value) return;
          match=view.matches.indexOf(Number(chooser.value));
          showMatch(0);
          chooser.remove();
        };
        status.append(" ",chooser);
        diff.replaceChildren();
        chooser.focus();
        return;
      }
      if (saved.edit && view.differences.length) {
        const distance=i=>{
          const row=view.rows[i],paired=view.rows[row.paired];
          const side=swapped?(saved.side==="before"?"after":"before"):saved.side;
          return Math.abs((row[side]??paired?.[side]??row.before??row.after)-saved.line);
        };
        const target=view.differences.reduce((x,y)=>distance(y)<distance(x)?y:x);
        if (distance(target)) status.textContent+=" Previous edit hidden. Showing the closest remaining edit.";
        restored.index=target;
      }
      match=target.match;
      if (saved.matched) restored.index=target.index;
      if ((saved.matched || saved.hit) && hits()) {
        const offsets=comparisonHits(view.rows[view.matches[match]].text,query.value,options());
        occurrence=offsets.reduce((best,n,i)=>Math.abs(n-saved.column)<Math.abs(offsets[best]-saved.column)?i:best,0);
      }
      if (revisions?.some((v,i)=>v!==result.revisions[i])) status.textContent+=" Updated from disk.";
      difference=Math.max(0,view.differences.findLastIndex(i=>i<=restored.index));
      showRow(restored.index);
      const side=saved.hit?.side, opposite=side==="before"?"after":"before";
      const otherScope=opposite==="before"?"remove":"add";
      const followIndex=swapped && side && (scope.value==="add" || scope.value==="remove") && scope.value!==otherScope ?
        view.rows.findIndex(row=>row[opposite]===saved.hit.line && row.kind===otherScope && row.text===saved.hit.text) : -1;
      if (followIndex>=0) {
        const follow=document.createElement("button");
        follow.type="button";
        follow.textContent="Follow in "+(otherScope==="add"?"Added":"Removed")+" · "+saved.hit.line;
        follow.onclick=()=>{
          scope.value=otherScope;
          scope.onchange();
          match=Math.max(0,view.matches.indexOf(followIndex));
          occurrence=Math.max(0,comparisonHits(saved.hit.text,query.value,options()).indexOf(saved.column));
          showMatch(0);
          scope.focus();
        };
        recovery.replaceChildren(" Previous match switched sides. ",follow);
        status.append(recovery);
      } else if (restored.missing) {
        recovery.textContent=view.matches.length ?
          " Previous match moved or disappeared. Showing the nearest match." : " Previous match no longer found.";
        status.append(recovery);
      } else if (saved.offset!==undefined) {
        const node=diff.children[restored.index%pageSize];
        diff.scrollTop+=node.getBoundingClientRect().top-diff.getBoundingClientRect().top-saved.offset;
      }
      diff.scrollLeft=saved.left;
    } catch (error) {
      if (id!==generation || !dialog.open) return;
      const message=errorText(error);
      if (previous) {
        applied=previous.pair.slice();
        history.splice(0,history.length,applied);
        cursor=0;
        atEnd=previous.atEnd;
        validate();
      }
      status.textContent=message+(previous ? " Showing previous comparison." : "");
      const missing=/(Before|After) file missing/.exec(message);
      if (missing) replaceMissing(missing[1]);
      const exceeded=/(Before|After) range starts beyond .* \(last line (\d+)\)/.exec(message);
      if (exceeded && +exceeded[2]) {
        const index=exceeded[1]==="Before" ? 0 : 1, last=+exceeded[2];
        const [start,end]=fields[index], first=Math.max(1,last-(end.valueAsNumber-start.valueAsNumber));
        endAction.hidden=false;
        endAction.textContent="Use lines "+first+"–"+last;
        endAction.onclick=()=>{
          start.value=first;
          end.value=last;
          mirror(index);
          validate();
          form.requestSubmit();
        };
      }
      ranges.open=true;
    }
  }
  function reset(clearSearch=false) {
    previousRanges=undefined;
    restore.hidden=!records.has(pairKey());
    independent=undefined;
    if (clearSearch) { sensitive.checked=word.checked=ignoreFinal.checked=collapse.checked=ignoreEndings.checked=ignoreTrailing.checked=false; query.value="";scope.value="all";lastSearchPosition=undefined; }
    else if (view?.matches.length) lastSearchPosition=position();
    history.length=0;
    cursor=0;
    form.reset();
    ranges.open=false;
    applied=[undefined,undefined];
    void load();
  }
  function mirror(index) {
    if (link.checked) fields[index].forEach((input,i)=>fields[1-index][i].value=input.value);
  }
  function writeRanges(values) {
    fields.forEach(([start,end],i)=>{
      start.value=values[i]?.startLine ?? "";
      end.value=values[i]?.endLine ?? "";
    });
    validate();
  }
  function validate() {
    endAction.hidden=true;
    const selection=fields.map(([start,end])=>!start.value && !end.value && !start.validity.badInput && !end.validity.badInput
      ? undefined : {startLine:start.valueAsNumber,endLine:end.valueAsNumber});
    alignmentTicket++;
    const dirty=JSON.stringify(selection)!==JSON.stringify(applied,["startLine","endLine"]);
    const problems=selection.map(range=>range && comparisonProblem(range.startLine,range.endLine));
    const i=problems.findIndex(Boolean), problem=problems[i];
    ranges.querySelector("summary").textContent=dirty ? "Pending ranges · "+fields.map(pair=>pair.map(el=>el.value||"…").join("–")).join(" / ") : "Compare line ranges";
    revert.hidden=!dirty;
    repair.hidden=!problem?.values;
    if (problem?.values) {
      repair.textContent=problem.action;
      repair.onclick=()=>{
        fields[i].forEach((input,j)=>input.value=problem.values[j]);
        mirror(i);
        validate();
        by("fileCompareApply").focus();
      };
    }
    by("fileCompareApply").disabled=!!problem;
    pending.textContent=problem ? (i?"After":"Before")+" · "+problem.text+" Showing previous comparison." :
      dirty ? "Pending edits · Apply or revert before paging." : "";
    earlier.disabled=dirty || !applied.some(range=>range?.startLine>1);
    later.disabled=dirty || atEnd;
    return problem ? null : selection;
  }
  fields.forEach((pair,index)=>pair.forEach(input=>input.oninput=()=>{mirror(index);validate();}));
  link.onchange=()=>{
    if (link.checked) {
      independent=fields.map(pair=>pair.map(input=>input.value));
      mirror(fields[0][0].value ? 0 : 1);
    } else if (independent) {
      fields.forEach((pair,i)=>pair.forEach((input,j)=>input.value=independent[i][j]));
      independent=undefined;
    }
    validate();
  };
  revert.onclick=()=>{
    independent=undefined;
    if (JSON.stringify(applied[0])!==JSON.stringify(applied[1])) link.checked=false;
    writeRanges(applied);
    fields[0][0].focus();
  };
  around.onclick=()=>{
    const startLine=Math.max(1,(active.atLine || active.page.startLine)-32);
    link.checked=true;
    writeRanges(Array(2).fill({startLine,endLine:startLine+63}));
    form.requestSubmit();
  };
  function applyPair(pair) {
    independent=undefined;
    if (view?.matches.length) lastSearchPosition=position();
    applied=pair;
    writeRanges(applied);
    void load();
  }
  // An earlier step can clip just one side at line 1. Replay the exact pair
  // on the return trip instead of adding a full window to the clipped side.
  function stepWindow(step) {
    if (!revert.hidden) return;
    if (cursor+step<0) history.unshift(comparisonStep(applied,step));
    else {
      cursor+=step;
      if (cursor===history.length) {
        const pair=comparisonStep(applied,step);
        for (const [i,range] of applied.entries()) {
          if (!range || snapshot?.more[i]!==false) continue;
          const end=(i ? snapshot.afterRange : snapshot.beforeRange).endLine;
          pair[i]={startLine:end,endLine:end,terminalRevision:snapshot.revisions[i]};
          link.checked=false;
        }
        history.push(pair);
      }
    }
    applyPair(history[cursor]);
  }
  earlier.onclick=()=>stepWindow(-1);
  later.onclick=()=>stepWindow(1);
  form.onsubmit=event=>{
    event.preventDefault();
    const selection=validate();
    if (!selection) return;
    history.splice(0,history.length,selection);
    cursor=0;
    applyPair(selection);
  };
  button.onclick=()=>{
    discard();
    pinnedFiles=pins;
    active=current;
    base.replaceChildren(...pins.map(item=>new Option(label(item))));
    reversed=false;
    dialog.showModal();
    reset(true);
  };
  base.onchange=()=>reset(true);
  by("fileCompareReset").onclick=()=>reset();
  by("fileCompareSwap").onclick=()=>{
    previousRanges?.applied.reverse();
    reversed=!reversed;
    independent?.reverse();
    if (history.length) history.forEach(pair=>pair.reverse());
    else applied.reverse();
    lastSearchPosition=undefined;
    for (let i=0;i<2;i++) {
      const left=fields[0][i], right=fields[1][i];
      [left.value,right.value]=[right.value,left.value];
    }
    void load(position(),true);
  };
  by("fileCompareWhitespace").onchange=()=>showPage(page);
  by("fileCompareRefresh").onclick=()=>load(position());
  by("fileCompareBack").onclick=close;
  dialog.onclose=()=>{
    if (!dialog.open && !resume) {
      discard();
      const done=returnToSearch;
      returnToSearch=undefined;
      done?.();
    }
  };
  back.onclick=async()=>{
    if (!resume || !snapshot) return;
    const {link,top,left,outer}=resume;
    resume=undefined;
    back.hidden=true;
    dialog.showModal();
    link.focus({preventScroll:true});
    diff.scrollTo(left,top);
    dialog.scrollTop=outer;
    const id=++generation;
    // Keep the original snapshot under the cursor. Only Refresh can replace
    // viewed lines if a file changed while the source link was open.
    try {
      const now=await read();
      if (id===generation && dialog.open && now.revisions.some((value,i)=>value!==snapshot.revisions[i]))
        status.textContent="A file changed on disk. Showing the saved comparison. Refresh to read the latest text.";
    } catch (error) {
      if (id===generation && dialog.open) {
        status.textContent="Saved comparison · "+errorText(error);
        const missing=/(Before|After) file missing/.exec(errorText(error));
        if (missing) replaceMissing(missing[1]);
      }
    }
  };
  return {close,fromSearch(files,range,done) {
    discard();
    pinnedFiles=[files[0]];
    active=files[1];
    base.replaceChildren(new Option(label(files[0])));
    reversed=false;
    returnToSearch=done;
    ignoreFinal.checked=collapse.checked=ignoreEndings.checked=ignoreTrailing.checked=false;
    dialog.showModal();
    previousRanges=independent=lastSearchPosition=undefined;
    restore.hidden=true;
    query.value="";
    scope.value="all";
    form.reset();
    cursor=0;
    const pair=Array.isArray(range) ? range : [range && {...range},range && {...range}];
    history.splice(0,history.length,pair);
    applyPair(pair);
  },update(newActive,available) {
    if (dialog.open && (current!==newActive || available.length!==pins.length || pins.some((pin,i)=>pin!==available[i]))) close();
    current=newActive;
    pins=available;
    button.hidden=!newActive || !pins.length;
  }};
}

if (typeof module!=="undefined") module.exports={classifyChanges,adjacentDifference,whitespaceDescription,comparisonHits,compactReplacement,hiddenFormatting,fileComparisonRows,comparisonAnchor,comparisonStep,comparisonProblem,rangeOffset};
