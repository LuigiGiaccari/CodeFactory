// Share the match boundaries between Quick Open and the composer's @ picker,
// including queries that span a folder boundary.
function appendPickerMatch(element,path,start,end,hits) {
  let position = start;
  for (const hit of hits) {
    const from = Math.max(start,hit.index), to = Math.min(end,hit.index+hit[0].length);
    if (from >= to) continue;
    const mark = document.createElement("mark");
    mark.textContent = path.slice(from,to);
    element.append(path.slice(position,from),mark);
    position = to;
  }
  element.append(path.slice(position,end));
}

// Compare adjacent leaves only. Equal names need their folders to disambiguate them.
function quickVariantStart(name,neighbor) {
  if (!neighbor) return 0;
  const peer=neighbor.path.slice(neighbor.path.lastIndexOf("/")+1), dot=name.lastIndexOf(".");
  if (dot<=0 || peer===name || !peer.endsWith(name.slice(dot))) return 0;
  let i=0;
  while (i<dot && name[i]===peer[i]) i++;
  if (i && /[\uD800-\uDBFF]/.test(name[i-1])) i--;
  // Keep the entire numeric field, including shared leading zeros.
  while (i && /[0-9]/.test(name[i-1])) i--;
  return i>=2 && i<dot ? i : 0;
}

function renderDesktopMention(row,item,query) {
  const term=query.replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
  const pattern=term && new RegExp(RegExp.escape(term),"giu");
  const name=document.createElement("strong"), parent=document.createElement("span");
  const path=item.path.replaceAll("\\","/"), hits=pattern ? [...path.matchAll(pattern)] : [];
  if (item.kind==="file") {
    const start=path.lastIndexOf("/")+1;
    const dot=path.lastIndexOf(".");
    if (dot>start && path.length-dot<=11) {
      const stem=document.createElement("span"), extension=document.createElement("span");
      appendPickerMatch(stem,path,start,dot,hits);
      appendPickerMatch(extension,path,dot,path.length,hits);
      name.append(stem,extension);
    } else appendPickerMatch(name,path,start,path.length,hits);
    if (start) appendPickerMatch(parent,path,0,start,hits);
    else parent.textContent="./";
    row.append(fileGlyph(path),name,parent);
  } else {
    const symbol=document.createElement("span");
    symbol.className="mention-symbol";
    symbol.setAttribute("aria-hidden","true");
    symbol.textContent="ƒ";
    appendPickerMatch(name,item.label,0,item.label.length,pattern ? [...item.label.matchAll(pattern)] : []);
    const source=document.createElement("span");
    appendPickerMatch(source,path,0,path.length,hits);
    parent.append(source,":"+item.line);
    row.append(symbol,name,parent);
  }
  row.title=[row.getAttribute("aria-label"),item.detail].filter(Boolean).join("\n");
}

function quickLocation(query) {
  if (!/^[a-z]+:\/\//i.test(query)) query=query.replace(/#L(\d+)C(\d+)(?:-L(\d+)C(\d+))?$/i,
    (_,n,c,last,end)=>":"+n+":"+c+(end?"-"+last+":"+end:""));
  query=query.replace(/:(\d+):(\d+)\s*[-–]\s*(\d+)$/,":$1:$2-$1:$3");
  // Normalize only numeric locations, leaving punctuation in filenames intact.
  query=query.replace(/:\s*\d+(?:\s*[-–]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-–]\s*\d+)?)*$/,suffix=>
    suffix.replaceAll("–","-").replace(/\s/g,""));
  query=query.replace(/(:\d+:\d+)\s*[-–]\s*(\d+:\d+)(?=["']?$)/,"$1-$2");
  const quoted=/^(["'])(.+)\1(:\d+:\d+-\d+:\d+|:\d+(?:-\d+|:\d+)?(?:,\s*\d+(?:-\d+)?)*)$/.exec(query);
  if (quoted) return quoted[2]+quoted[3];
  const stack=/^at\s+.*?\((.+:\d+:\d+)\)$/.exec(query);
  const wrapped=/^(["'`])(.+:\d+(?::\d+(?:-\d+:\d+)?|-\d+)?)\1$/.exec(query);
  const compiler=/^(.+)\(([1-9]\d*),\s*([1-9]\d*)\)(?:\s*:.*)?$/.exec(query);
  return stack?.[1] || wrapped?.[2] || (compiler ? compiler[1]+":"+compiler[2]+":"+compiler[3] : query);
}

// Route each requested position through the same single-location validator as
// a manually entered reference. Keep an accessible way to revisit the others.
function exactPositionList(text) {
  const match=/^(.+?):(\d+(?::\d+)?(?:\s*[-–]\s*\d+(?::\d+)?)?(?:\s*,|\r?\n)[\s\S]+)$/.exec(text.trim());
  if (!match || !/:\d+/.test(match[2]) || /\(\d+,\s*\d+\)$/.test(text)) return;
  const path=match[1];
  const entries=match[2].split(/\s*(?:,|\r?\n)\s*/).map(value=>{
    if (value.startsWith(path+":")) value=value.slice(path.length+1);
    return value.replace(/\s+/g,"").replace("–","-").replace(/^(\d+):(\d+)-(\d+)$/,"$1:$2-$1:$3");
  });
  if (entries.length>32) return {error:"Use up to 32 positions."};
  for (const [i,value] of entries.entries()) {
    if (/^\D.*:\d+/.test(value)) return {error:"Position "+(i+1)+" refers to a different file. Open it separately."};
    if (!/^[1-9]\d*(?::[1-9]\d*(?:-[1-9]\d*:[1-9]\d*)?)?$/.test(value) ||
        value.split(/[:-]/).some(n=>!Number.isSafeInteger(Number(n))))
      return {error:"Position "+(i+1)+" needs a positive line or location, such as 27:14."};
  }
  return {path,entries:[...new Set(entries)]};
}
function excerptEstimateBytes(name,first,last,text) {
  // Match turnAttachments and the JSON string accounting in draftTokenBreakdown.
  return new TextEncoder().encode(JSON.stringify("Selected code: "+name+":"+first+"-"+last+"\n"+text)).length-2;
}
function bindExactPositions(field,anchor,onList) {
  const host=document.createElement("div");
  host.className="exact-positions";
  host.hidden=true;
  anchor.before(host);
  let current,active;
  field.addEventListener("paste",event=>{
    const value=event.clipboardData?.getData("text/plain");
    if (!value || !/[\n\r]/.test(value) || !exactPositionList(value)) return;
    event.preventDefault();
    field.setRangeText(value.trim().replace(/\r?\n/g,","),field.selectionStart,field.selectionEnd,"end");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  field.addEventListener("input",()=>{
    if (current===field.value) return;
    const requested=exactPositionList(field.value);
    host.replaceChildren();
    host.hidden=!requested;
    active=undefined;
    if (!requested) {current=undefined;return;}
    if (requested.error) {host.textContent=requested.error;return;}
    const picker=document.createElement("select"), {path,entries}=requested;
    picker.setAttribute("aria-label","Requested position");
    for (const [i,value] of entries.entries()) picker.add(new Option((i+1)+" of "+entries.length+" · "+value,path+":"+value));
    host.append("Position ",picker);
    active={host,picker,requested};
    onList?.(active);
    current=field.value=picker.value;
    picker.onchange=()=>{
      current=field.value=picker.value;
      field.dispatchEvent(new Event("input",{bubbles:true}));
    };
  },true);
  field.closest("dialog")?.addEventListener("close",()=>{host.hidden=true;current=active=undefined;});
  return ()=>current===field.value ? active : undefined;
}

function quickColumns(query) {
  const match=/^(.+):(\d+):(\d+)-(\d+):(\d+)$/.exec(query);
  if (!match) return;
  const [line,column,endLine,endColumn]=match.slice(2).map(Number);
  if (![line,column,endLine,endColumn].every(n=>Number.isSafeInteger(n) && n>0) || Math.abs(endLine-line)>=256)
    return {error:"Use positive lines and columns, in order, within 256 lines."};
  if (line>endLine || line===endLine && column>endColumn)
    return {error:"End is before start.",swap:match[1]+":"+endLine+":"+endColumn+"-"+line+":"+column};
  return {path:match[1],line,column,endLine,endColumn};
}

function quickCharacterBounds(text,start,end) {
  const splits=offset=>/[\uD800-\uDBFF]/.test(text[offset-1]) && /[\uDC00-\uDFFF]/.test(text[offset]);
  return [splits(start)?start-1:start,splits(end)?end+1:end];
}

function quickRanges(query) {
  const match=/^(.+):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)+)$/.exec(query);
  if (!match) return;
  const parts=match[2].split(",").map(pair=>{
    const [first,last=first]=pair.split("-").map(Number);
    return {first,last};
  }).sort((a,b)=>a.first-b.first);
  if (parts.length>32 || parts.some(p=>!Number.isSafeInteger(p.last) || p.first<1 || p.first>p.last)) return;
  const ranges=[];
  for (const part of parts) {
    const prior=ranges.at(-1);
    if (prior && prior.last>=part.first) prior.last=Math.max(prior.last,part.last);
    else ranges.push(part);
  }
  return [query,match[1],ranges[0].first,ranges.at(-1).last,ranges];
}

// Read-only CSV projection. Preserve physical source positions across quoted
// newlines. Invalid, paged or very wide documents stay in the source reader.
function csvRecordRanges(records) {
  const ranges=[];
  for (const [first,last] of records) {
    const previous=ranges.at(-1);
    if (previous && previous[1]+1===first && last-previous[0]<256) previous[1]=last;
    else ranges.push([first,last]);
  }
  return ranges;
}

function csvDelimiter(text) {
  for (const delimiter of [",",";","\t"]) if (csvRecords(text,()=>{},delimiter)) return delimiter;
  return ",";
}

function csvHeadings(headings,header=true) {
  const reserved=new Set(header?headings.map(s=>s.trim()):[]), used=new Set();
  return headings.map((value,i)=>{
    const label=header?value.trim():"";
    let name=label||"Column "+(i+1), n=2;
    if (!label || used.has(name)) {
      const base=name;
      while (reserved.has(name) || used.has(name)) name=base+" ("+(n++)+")";
    }
    used.add(name);
    return name;
  });
}

function csvLikelyData(rows) {
  const pattern=row=>row.cells.map(value=>value.trim()===""?"-":Number.isFinite(Number(value))?"n":"t").join("");
  const first=pattern(rows[0]);
  return first.includes("n") && rows.slice(1,5).every(row=>pattern(row)===first);
}

function csvRecords(text,problem=()=>{},delimiter=",",skipBlank=false,trackFields=false,allowUneven=false) {
  let fields=[],fieldStart=0,fieldLine=1;
  const rows=[];
  let line=1, start=1, quoted=false, value="", cells=[], closed=false;
  for (let i=0;i<=text.length;i++) {
    const ch=text[i];
    if (quoted) {
      if (ch==='"') {
        if (text[i+1]==='"') {value+='"';i++;}
        else { quoted=false;closed=true; }
      } else {
        if (ch===undefined) return problem(start,"Unfinished quoted field");
        if (ch==="\n") line++;
        value+=ch;
      }
    } else if (ch===undefined || ch==="\n" || ch===delimiter) {
      cells.push(value);
      if (trackFields) fields.push({first:fieldStart,last:i,line:fieldLine});
      fieldStart=i+1;
      fieldLine=line+(ch==="\n"?1:0);
      if (cells.length>80) return problem(start,"Table limit is 80 columns");
      value="";
      closed=false;
      if (ch!==delimiter) {
        if ((ch!==undefined || i>0 && text[i-1]!=="\n") && !(skipBlank && cells.length===1 && cells[0]==="" && start===line && (i===0 || text[i-1]==="\n")))
          rows.push({cells,start,end:line,...(trackFields && {fields})});
        fields=[];
        cells=[];
        start=++line;
      }
    } else if (closed) return problem(line,"Unexpected text after a closing quote");
    else if (ch==='"' && !value) quoted=true;
    else value+=ch;
  }
  const width=rows[0]?.cells.length;
  const uneven=rows.filter(row=>row.cells.length!==width);
  if (uneven.length) {
    const warning=problem(uneven[0].start,"Expected "+width+" columns, found "+uneven[0].cells.length,uneven);
    if (!allowUneven || width<2) return warning;
  }
  if (rows.length>1 && width>1) return rows;
  problem(1,"Table view needs at least two records with multiple fields");
}

function combineAdjacent(parts,checked) {
  const combined=[];
  for (const {first,last} of parts) {
    const prior=combined.at(-1);
    if (prior && prior.last+1===first && last-prior.first<256 && (!checked || checked.has(prior.first) && checked.has(first))) prior.last=last;
    else combined.push({first,last});
  }
  return combined;
}

function uncoveredLines({first,last},covered) {
  const gaps=[];
  for (let n=first;n<=last;n++) {
    if (covered.has(n)) continue;
    if (gaps.at(-1)?.last===n-1) gaps.at(-1).last=n;
    else gaps.push({first:n,last:n});
  }
  return gaps;
}

// Compare just the filename. Suggestions never change directory or open automatically.
function quickSpelling(typed,files) {
  const slash=typed.lastIndexOf("/")+1, folder=typed.slice(0,slash).toLowerCase(), word=typed.slice(slash).toLowerCase();
  if (word.length<3 || word.length>160) return [];
  const score=name=>{
    let row=Array.from({length:word.length+1},(_,i)=>i);
    for (const c of name) {
      const next=[row[0]+1];
      for (let i=0;i<word.length;i++)
        next.push(Math.min(row[i]+(word[i]!==c),row[i+1]+1,next[i]+1));
      row=next;
    }
    return row.at(-1);
  };
  return files.filter(f=>f.path.length<=slash+word.length+2 &&
    f.path.slice(0,f.path.lastIndexOf("/")+1).toLowerCase()===folder)
    .map(f=>({file:f,distance:score(f.path.slice(slash).toLowerCase())}))
    .filter(x=>x.distance<=2).sort((a,b)=>a.distance-b.distance).slice(0,4).map(x=>x.file);
}

function quickRelocation(text,lines,firstLine) {
  const matches=[];
  if (text?.length) for (let i=0;i<=lines.length-text.length;i++) {
    if (text.every((s,j)=>s===lines[i+j])) matches.push(i+firstLine);

  }
  return matches;
}

function createQuickOpen(by, search, openFile, recentFiles, peek, attach, copy, chatKey, compare) {
  const dialog = by("quickOpenDialog");
  const input = by("quickOpenInput");
  const results = by("quickOpenResults");
  const status = by("quickOpenStatus");
  const lists=new Map();
  const exact=bindExactPositions(input,status,state=>{
    const {path,entries}=state.requested, query=input.value;
    const chat=chatKey(), previous=lists.get(chat);
    const plan=previous?.query===query && previous.scope===repository.value ? previous :
      {query,path,entries,scope:repository.value,unchecked:new Set(),original:[...entries]};
    state.requested.entries=plan.entries;
    function populate(active) {
      state.picker.replaceChildren();
      for (const [i,value] of plan.entries.entries()) state.picker.add(new Option((i+1)+" of "+plan.entries.length+" · "+value,path+":"+value));
      state.picker.selectedIndex=plan.index=Math.max(0,plan.entries.indexOf(active));
    }
    function apply(values,active,sort=false) {
      plan.entries=values;
      if (!sort) {
        plan.original=[...values];
        plan.query=path+":"+values.join(",");
        plan.sorted=false;
        plan.unchecked=new Set(values.filter(n=>plan.unchecked.has(n)));
      }
      populate(active);
      state.picker.onchange();
    }
    populate(plan.entries[plan.index||0]);
    const edit=choice(state.host,"Edit list",()=>editList());
    const sort=choice(state.host,"Use file order",()=>{
      const active=plan.entries[state.picker.selectedIndex];
      plan.sorted=!plan.sorted;
      const sorted=[...plan.original];
      if (plan.sorted) sorted.sort((a,b)=>a.localeCompare(b,"en",{numeric:true}));
      sort.textContent=plan.sorted?"Restore pasted order":"Use file order";
      apply(sorted,active,true);
    });
    sort.textContent=plan.sorted?"Restore pasted order":"Use file order";
    function editList(index) {
      state.host.querySelector(".position-edit")?.remove();
      const form=document.createElement("div"),field=document.createElement("textarea"),warning=document.createElement("span");
      form.className="position-edit";
      const single=index!==undefined;
      field.rows=single?1:3;
      field.value=single?plan.entries[index]:path+":"+plan.entries.join(",");
      field.setAttribute("aria-label",single?"Correct position "+(index+1):"All requested positions");
      form.append(field);
      const cancel=()=>{form.remove();edit.focus();};
      choice(form,"Apply changes",()=>{
        const value=field.value.trim();
        const requested=exactPositionList(single?path+":"+plan.entries.map((n,i)=>i===index?value:n).join(","):value);
        if (!requested || requested.error || requested.path!==path) {
          warning.textContent=requested?.error || "Keep the same filename and enter valid positions.";return;
        }
        apply(requested.entries,single?value:plan.entries[state.picker.selectedIndex]);
        form.remove();
        sort.textContent="Use file order";
      });
      choice(form,"Cancel",cancel);
      field.onkeydown=e=>{if (e.key==="Escape") {e.preventDefault();cancel();}};
      form.append(warning);
      state.host.insertBefore(form,state.host.querySelector(".quick-position-list"));
      field.focus();
      field.select();
    }
    state.edit=editList;
    state.apply=apply;
    lists.set(chat,plan);
    if (lists.size>40) lists.delete(lists.keys().next().value);
    state.plan=plan;
    state.picker.selectedIndex=plan.index||0;
    state.picker.oninput=()=>{plan.index=state.picker.selectedIndex;};
  });
  const repository = by("quickOpenRepository");
  const toggle = by("quickOpenPreviewToggle"), preview = by("quickOpenPreview");
  const heading = by("quickOpenPreviewPath"), content = by("quickOpenPreviewText"), notice = by("quickOpenPreviewStatus");
  const actions=by("quickOpenRangeActions"), lastLine=by("quickOpenLast"), whole=by("quickOpenFile");
  const extent=by("quickOpenExtent"), folderLabel=by("quickOpenFolder");
  const add=by("quickOpenAttach"), reference=by("quickOpenCopy");
  const wrap=by("quickOpenWrap");
  // The result itself handles pointer and keyboard activation. Keep one visible
  // affordance on the selected option, without nesting a button in a listbox.
  const action=document.createElement("b"), enter=document.createElement("kbd");
  action.className="quick-open-action";
  action.setAttribute("aria-hidden","true");
  enter.textContent="Enter";
  function showDestination(option,unavailable=false) {
    const suffix=line ? "L"+line+(endLine ? "–"+endLine : column ? ":"+column : "") : "";
    const verb=splitRange && !line ? "Preview part" : unavailable && !endColumn ? "Open without jump" : "Open";
    action.replaceChildren(verb,enter);
    option.append(action);
    const marker=option.querySelector("small");
    marker.textContent=suffix+(unavailable ? " unavailable" : "");
    marker.toggleAttribute("data-unavailable",unavailable);
    option.setAttribute("aria-label",[verb,option.title,marker.textContent].filter(Boolean).join(" "));
  }
  const exclusions=new Map();
  let generation = 0, timer, pending, selected = -1, line, column, endLine, endColumn, validColumns, acceptFirst = false;
  let recent = [];
  let awaitingWorkspace = false;
  let previewTimer, previewVersion = 0, openAfterValidation, splitRange, draft=[];
  const resume=by("quickResume");
  let savedPlan, resuming;
  const plans=new Map(), resumeList=document.createElement("div");
  resume.after(resumeList);
  function showPlans() {
    const plan=lists.get(chatKey());
    if (plan) choice(resumeList,"Resume "+plan.path+" · "+plan.entries.length+" positions",()=>{
      repository.value=plan.scope;
      input.value=plan.query;
      input.dispatchEvent(new Event("input",{bubbles:true}));
      input.focus();
    });
    const revisions=new Map();
    for (const item of [...plans.values()].reverse()) {
      if (item.chat!==chatKey()) continue;
      if (!revisions.has(item.list)) revisions.set(item.list,[]);
      revisions.get(item.list).push(item);
    }
    const choices=[...revisions.values()].slice(0,5);
    for (const [i,[plan,...prior]] of choices.entries()) {
      const row=document.createElement("div"), pick=i ? document.createElement("button") : resume;
      const dismiss=document.createElement("button");
      pick.type=dismiss.type="button";
      pick.className=dismiss.className="side-small";
      pick.textContent="Resume "+plan.path+" · "+plan.query.split(":").at(-1)+" · "+(plan.choices?.length || 0)+" checked";
      dismiss.textContent="Dismiss";
      dismiss.setAttribute("aria-label","Dismiss "+plan.query);
      pick.hidden=false;
      pick.onclick=()=>resumePlan(plan);
      dismiss.onclick=()=>{plans.delete(plan.id);input.oninput();input.focus();};
      row.append(pick,dismiss);
      if (prior.length) {
        const earlier=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Earlier revisions ("+prior.length+")";
        earlier.append(summary);
        for (const old of prior) choice(earlier,old.query,()=>resumePlan(old));
        row.append(earlier);
      }
      resumeList.append(row);
    }
    resumeList.hidden=!choices.length && !plan;
  }
  function resumePlan(plan) {
    savedPlan=plan;
    if (!savedPlan || savedPlan.chat!==chatKey()) return;
    repository.value=savedPlan.scope;
    input.value=savedPlan.query;
    input.oninput();
    resuming=savedPlan;
    if (splitRange) splitRange.inactive=savedPlan.inactive;
    input.focus();
  };
  const refresh=by("quickRefresh"), clamp=by("quickClamp"), partBar=by("quickParts");
  function navigate(query) {
    input.value=query;
    input.oninput();
    setPreview(true);
  }
  refresh.onclick=()=>updatePreview(results.children[selected]);

  function choice(parent,text,fn) {
    const button=document.createElement("button");
    button.type="button";
    button.className="side-small";
    button.textContent=text;
    button.onclick=fn;
    parent.append(" ",button);
    return button;
  }
  function repairList(query,parts,index,problem,action,correction) {
    status.textContent="Range "+(index+1)+" · "+parts[index].trim()+" · "+problem;
    choice(status,action,()=>{
      parts[index]=correction;
      navigate(query.slice(0,query.lastIndexOf(":")+1)+parts.filter(Boolean).join(","));
    });
    const pos=query.lastIndexOf(":")+1+parts.slice(0,index).join(",").length+(index ? 1:0);
    input.setSelectionRange(pos,pos+parts[index].length);
  }
  async function recoverRanges(entries,path,repository,ticket) {
    const panel=document.createElement("div"), choices=[], moves=[];
    panel.className="quick-review";
    panel.textContent="Review checked excerpts · matching up to 96 lines either side";
    let revision;
    try {
      for (const {first,last,text} of entries) {
        const lo=Math.max(1,first-96), lines=[];
        for (let from=lo;from<=last+96;from+=256) {
          const to=Math.min(last+96,from+255);
          const file=await peek(path,repository,from,to);
          if (!dialog.open || ticket!==previewVersion) return;
          if (revision && revision!==file.revision) throw Error("File changed again. Refresh the preview.");
          revision=file.revision;
          const all=file.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/);
          const page=all.slice(from-(file.firstLine||1),from-(file.firstLine||1)+to-from+1);
          lines.push(...page);
          if (page.length<to-from+1 || !file.hasNext && file.lastLine===to) break;
        }
        const matches=quickRelocation(text,lines,lo), row=document.createElement("div");
        const select=document.createElement("select"), details=document.createElement("details"), summary=document.createElement("summary");
        const span=first+"–"+last, current=lines.slice(first-lo,last-lo+1);
        select.setAttribute("aria-label","Refresh "+span);
        if (matches.length===1 && matches[0]!==first) {
          const end=matches[0]+last-first;
          select.add(new Option("Follow to "+matches[0]+"–"+end,matches[0]+"-"+end));
          moves.push({select,offset:matches[0]-first,value:select.value});
        } else if (matches.length!==1) select.add(new Option(matches.length ? "Multiple matches · choose…" : "Text changed · choose…","?"));
        if (matches.length>1) for (const at of matches) {
          const end=at+last-first, offset=at-first;
          select.add(new Option("Follow to "+at+"–"+end+" ("+(offset>0?"+":"")+offset+")",at+"-"+end));
          const context=document.createElement("pre");
          context.className="range-option";
          context.textContent="Lines "+at+"–"+end+"\n"+lines.slice(Math.max(0,at-lo-1),end-lo+2).join("\n");
          row.append(context);
        }
        if (current.length===text.length && !(matches.length>1 && matches.includes(first))) select.add(new Option("Keep lines "+span,first+"-"+last));
        select.add(new Option("Drop range",""));
        choices.push(select);
        summary.textContent="Compare "+span;
        const pre=document.createElement("pre");
        pre.textContent="Checked\n"+text.join("\n")+"\nCurrent\n"+current.join("\n");
        details.append(summary,pre);
        row.prepend(select,details);
        panel.append(row);
      }
      const apply=choice(panel,"Preview revised ranges",()=>{
        if (ticket!==previewVersion) return;
        const ranges=choices.map(c=>c.value).filter(Boolean);
        if (ranges.length) {
          // A checked revision review should never silently approve or erase an unchecked span.
          const inactive=splitRange.pieces.filter(p=>!splitRange.choices.has(p.first));
          const checks=ranges.map(r=>r.split("-").map(Number));
          const inactiveRanges=inactive.filter(p=>!checks.some(([lo,hi])=>lo<=p.last && p.first<=hi));
          const all=ranges.concat(inactiveRanges.map(p=>p.first+"-"+p.last));
          navigate(referenceFor(1).slice(0,-1)+all.join(","));
          if (splitRange) splitRange.inactive=inactiveRanges;
        }
        else { splitRange.choices.clear(); updatePreview(results.children[selected]); }
      });
      const validate=()=>apply.disabled=choices.some(c=>c.value==="?") || !choices.some(c=>c.value);
      if (moves.length>1 && moves.every(m=>m.offset===moves[0].offset)) {
        const offset=moves[0].offset;
        const follow=choice(panel,"Follow all exact moves ("+(offset>0?"+":"")+offset+")",()=>{
          for (const move of moves) if (!move.manual) move.select.value=move.value;
          validate();
          if (!apply.disabled) apply.click();
          else notice.textContent="Moved matching ranges. Review the remaining choices.";
        });
        follow.title="Honor manual choices and leave ambiguous ranges for review.";
      }
      choices.forEach(c=>c.onchange=()=>{
        const move=moves.find(m=>m.select===c);
        if (move) move.manual=true;
        validate();
      });
      validate();
      status.replaceChildren(panel);
    } catch (error) {
      if (ticket===previewVersion) notice.textContent=error.message;
    }
  }
  const endpoints=by("quickOpenEndpoints");
  function centerTarget() {
    const active=content.querySelector(".quick-endpoint") || content.querySelector(".quick-line-target");
    if (!active || !content.clientHeight) return;
    const marker=active.querySelector("mark");
    // Keep the requested column visible even when its line wraps many times.
    // Round to a visual line boundary so the preview never opens mid-glyph.
    const height=parseFloat(getComputedStyle(content).lineHeight);
    const markedLine=marker && wrap.getAttribute("aria-pressed")==="true"
      ? Math.floor(marker.offsetTop/height) : 0;
    const target=active.offsetTop+markedLine*height;
    const ideal=target-(content.clientHeight-height)/2;
    const first=content.firstElementChild.offsetTop;
    const max=content.scrollHeight-content.clientHeight;
    const steps=Math.min(Math.round((ideal-first)/height),Math.floor((max-first)/height));
    content.scrollTop=Math.max(0,first+steps*height);
    if (target+height>content.scrollTop+content.clientHeight) content.scrollTop=max;
    if (endpoints.children.length) {
      // Centering one endpoint can clip the other even when the entire range fits.
      const start=content.querySelector(".quick-line-target").offsetTop;
      const last=content.querySelector('[data-line="'+endLine+'"]');
      const bottom=last.offsetTop+last.offsetHeight;
      endpoints.hidden=bottom-start<=content.clientHeight;
      if (endpoints.hidden) content.scrollTop=Math.max(bottom-content.clientHeight,Math.min(start,content.scrollTop));
    }
    content.scrollLeft=marker ? Math.max(0,marker.offsetLeft-content.clientWidth/2) : 0;
  }
  new ResizeObserver(centerTarget).observe(content);
  wrap.onclick=()=>{
    wrap.setAttribute("aria-pressed",String(wrap.getAttribute("aria-pressed")!=="true"));
    centerTarget();
  };

  function referenceFor(start,end=start) {
    const {path,repositoryLabel}=results.children[selected].dataset;
    return (repositoryLabel && repository.options.length>1 ? repositoryLabel+"::" : "")+
      path+":"+start+(end>start ? "-"+end : "");
  }
  function recover(last) {
    actions.hidden=false;
    whole.hidden=!last && !endColumn;
    whole.textContent=endColumn ? "Open file" : "Open without jump";
    if (!endColumn) whole.append(" ",enter.cloneNode(true));
    lastLine.textContent="Go to last line ("+last+")";
    lastLine.hidden=!last;
    if (last && line) {
      preview.toggleAttribute("data-out-of-range",true);
      notice.textContent=(endLine ? "Lines "+line+"–"+endLine+" are" : "Line "+line+" is")+" outside lines 1–"+last+".";
      const warning=sidebarGlyph("icon-range-warning");
      notice.prepend(warning);
    }
    lastLine.onclick=()=>{
      input.value=referenceFor(last);
      input.focus();
      input.oninput();
    };
    whole.onclick=()=>{
      const {path,repository,repositoryLabel}=results.children[selected].dataset;
      dialog.close();
      openFile(path,undefined,undefined,undefined,repository,repositoryLabel);
    };
  }
  // Keep the search results and the exact selected repository/path. Repeating
  // a basename query when moving to another part can select a different file.
  function showPart(part) {
    line=part.first;
    endLine=part.last;
    if (!splitRange.unfinished) input.value=splitRange.ranges ? splitRange.query : referenceFor(line,endLine);
    showDestination(results.children[selected]);
    status.textContent="";
    setPreview(true);
  }
  async function planRange(option,ticket) {
    const {path,repository}=option.dataset, {start,end}=splitRange;
    let available=end,tailRevision;
    status.textContent="Checking lines in "+option.title+"…";
    try {
      // A one-line read at the requested end bounds the plan even for paged files.
      const tail=await peek(path,repository,end,end);
      tailRevision=tail.revision;
      available=Math.min(end,tail.lastLine ?? (tail.text ? tail.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/).length : 0));
    } catch (error) {
      const total=error.message.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
      if (!total) throw error;
      available=Number(total);
    }
    if (ticket!==previewVersion || !dialog.open) return;
    splitRange.available=available;
    const complete=splitRange.ranges?.filter(p=>p.last<=available);
    if (splitRange.ranges && available<end && !complete.length) {
      showRepairs();
      return;
    }
    function showRepairs() {
      const parts=splitRange.query.slice(splitRange.query.lastIndexOf(":")+1).split(",");
      const prefix=splitRange.query.slice(0,splitRange.query.lastIndexOf(":")+1);
      const repaired=parts.slice();
      const apply=list=>{
        const remaining=list.filter(Boolean);
        if (remaining.length) navigate(prefix+remaining.join(","));
        else { status.textContent="No ranges remain. Edit the line numbers.";input.focus(); }
      };
      status.textContent="File ends at line "+available+".";
      let issues=0;
      for (const [i,part] of parts.entries()) {
        const [first,last=first]=part.split("-").map(Number);
        if (last<=available) continue;
        issues++;
        const trim=first<=available;
        repaired[i]=trim ? first+"-"+available : "";
        const row=document.createElement("div");
        row.textContent="Range "+(i+1)+" · ";
        const field=document.createElement("input");
        field.size=10;
        field.value=part;
        field.setAttribute("aria-label","Correct range "+(i+1));
        row.append(field);
        const fix=choice(row,"Apply range",()=>apply(parts.with(i,field.value.trim())));
        fix.disabled=true;
        field.oninput=()=>{
          const [a,b=a]=field.value.split("-").map(Number);
          fix.disabled=!/^\d+(-\d+)?$/.test(field.value.trim()) || a<1 || b<a || b>available;
        };
        field.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();e.stopPropagation();fix.click();}};
        choice(row,trim ? "Trim to "+first+"–"+available : "Drop range",()=>apply(parts.with(i,repaired[i])));
        status.append(row);
      }
      if (issues>1 && repaired.some(Boolean)) {
        const valid=parts.filter((part,i)=>part===repaired[i]);
        if (valid.length) {
          status.append(" Omit "+parts.filter((part,i)=>part!==repaired[i]).join(", ")+" ");
          const original=splitRange.query;
          choice(status,"Keep "+valid.length+" valid ranges",()=>{
            navigate(prefix+valid.join(","));
            const undo=choice(status.parentElement,"Undo omitted ranges",()=>{undo.remove();navigate(original);});
            input.addEventListener("input",()=>undo.remove(),{once:true});
            dialog.addEventListener("close",()=>undo.remove(),{once:true});
          });
        }
        if (repaired.some((part,i)=>part && part!==parts[i]))
          choice(status,"Apply all "+issues+" repairs",()=>apply(repaired));
      }
      return;
    }
    splitRange.showRepairs=showRepairs;
    if (start>available) {
      status.textContent=option.title+" ends at line "+available+". Change the starting line.";
      return;
    }
    const pieces=[];
    for (const range of complete || [{first:start,last:available}]) {
      for (let first=range.first;first<=range.last;first+=256)
        pieces.push({first,last:Math.min(range.last,first+255)});
    }
    // Split a consolidated range at prior exclusions so the newly added
    // lines remain selectable without silently rechecking their neighbours.
    const skipped=exclusions.get(JSON.stringify([path,repository,tailRevision]));
    if (skipped?.size && splitRange.ranges) {
      const partition=[];
      for (const {first,last} of pieces) {
        let start=first;
        for (let i=first+1;i<=last;i++) if (skipped.has(i)!==skipped.has(start)) {
          partition.push({first:start,last:i-1});
          start=i;
        }
        partition.push({first:start,last});
      }
      pieces.splice(0,pieces.length,...partition);
    }
    for (const part of pieces)
      if (splitRange.inactive?.some(p=>p.first===part.first && p.last===part.last)) part.review=true;
    splitRange.pieces=pieces;
    if (resuming?.path===path && resuming.repository===(repository || "")) {
      const match=pieces.find(p=>p.first===resuming.first);
      splitRange.restore=resuming;
      resuming=undefined;
      if (match) { showPart(match);return; }
    }
    if (splitRange.ranges) {
      const requested=splitRange.query.split(":").at(-1).split(",").map(pair=>Number(pair.split("-")[0]));
      const rank=part=>requested.findIndex(n=>n>=part.first && n<=part.last);
      if (requested.some((n,i)=>i && n<requested[i-1])) {
        splitRange.inRequestOrder=true;
        pieces.sort((a,b)=>(rank(a)<0?Infinity:rank(a))-(rank(b)<0?Infinity:rank(b)));
      }
      showPart(pieces[0]);
      return;
    }
    status.textContent=option.title+" · "+(available<end ? "File ends at "+available+". " : "")+
      (pieces.length===1 ? "One valid range" : pieces.length+" parts · up to 256 lines each");
    const choices=document.createElement("span");
    choices.className="quick-repair";
    for (const [i,part] of pieces.entries()) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent=(i ? "Part "+(i+1)+" · " : "Use lines ")+part.first+"–"+part.last;
      button.onclick=()=>showPart(part);
      choices.append(button);
    }
    status.append(choices);
  }
  function covered({path,repository,revision,startLine,endLine}) {
    return draft.find(({excerpt:e})=>e && e.path===path && (e.repository||"")===(repository||"") &&
      e.revision===revision && e.lines[0]<=startLine && e.lines.at(-1)>=endLine &&
      e.lines.length===e.lines.at(-1)-e.lines[0]+1)?.id;
  }
  function review(id) {
    const chip=[...by("attachment").children].find(node=>node.dataset.id===id);
    chip?.querySelector(".attachment-open")?.click();
  }
  function offerRange(file,start,end) {
    const ticket=previewVersion, location=referenceFor(start,end)+(column ? ":"+column : "");
    const {path,repository}=results.children[selected].dataset;
    actions.hidden=add.hidden=reference.hidden=false;
    const slots=8-draft.length;
    const split=splitRange, current=split?.pieces?.find(part=>part.first===start && part.last===end);
    const sameFile=draft.filter(({excerpt:e})=>e && e.path===path && (e.repository||"")===(repository||""));
    const presentLines=new Set(sameFile.flatMap(({excerpt:e})=>e.revision===file.revision ? e.lines : []));
    const gaps=part=>uncoveredLines(part,presentLines);
    const missing=gaps({first:start,last:end});
    const present=!missing.length, partial=missing.length>1 || missing.length && (missing[0].first!==start || missing[0].last!==end);
    const exact=sameFile.some(({excerpt:e})=>e.revision===file.revision && e.lines.length===end-start+1 && e.lines.every((n,i)=>n===start+i));
    const range=start!==end;
    preview.toggleAttribute("data-range",range);
    reference.setAttribute("aria-label",range ? "Copy range reference for lines "+start+"–"+end : "Copy reference");
    add.disabled=slots<missing.length || present;
    add.textContent=present ? exact ? "Attached" : "Covered by draft" :
      slots<missing.length ? "Need "+missing.length+" slots" : partial ? "Add only missing lines" :
      range ? "Add range" : column ? "Add line "+start : "Add to draft";
    const accessibleName=add.textContent==="Add to draft" || add.textContent==="Add range" ?
      "Add "+(start===end ? "line "+start : "lines "+start+"–"+end)+" to draft" : add.textContent;
    add.setAttribute("aria-label",accessibleName);
    add.title=present ? "This range is already in your draft." : slots<missing.length ? "Remove an attachment to make room." :
      partial ? "Add "+missing.map(p=>p.first+"–"+p.last).join(", ") : "Attach these lines without sending your draft";
    if (column && !range && !endColumn) {
      add.onfocus=()=>content.toggleAttribute("data-full-line",true);
      add.onblur=()=>content.removeAttribute("data-full-line");
      notice.append(" · Add includes all of line "+start);
    } else add.onfocus=add.onblur=null;
    if (partial) notice.textContent+=" · Missing "+missing.map(p=>p.first+"–"+p.last).join(", ");
    const buttonFor=(label,action)=>{
      const button=document.createElement("button");
      button.type="button";
      button.textContent=label;
      button.onclick=action;
      partBar.hidden=false;
      partBar.append(button);
      return button;
    };
    const inspect=(id,label)=>buttonFor(label,()=>{dialog.close();review(id);});
    const old=split?.allowVersion===file.revision ? undefined : sameFile.find(item=>item.excerpt.revision!==file.revision);
    if (!current && old) {
      const lines=old.excerpt.lines;
      status.textContent="File changed · The draft has older lines "+lines[0]+"–"+lines.at(-1)+". Review before adding more.";
      add.hidden=add.disabled=true;
      inspect(old.id,"Review older attachment");
      buttonFor("Cancel",()=>dialog.close());
    } else if (present) {
      const id=covered({path,repository,revision:file.revision,startLine:start,endLine:end});
      if (id) inspect(id,"View in draft");
    } else if (!current && partial) {
      // Only a whole, current batch entirely inside the selection can be
      // replaced. Never discard padded lines, boundaries or other files.
      const originals=sameFile.filter(({excerpt:e})=>e.lines[0]>=start && e.lines.at(-1)<=end);
      const batch=originals[0]?.excerpt.batch;
      if (batch && originals.length>1 && draft.filter(item=>item.excerpt?.batch===batch).length===originals.length &&
          originals.every(({excerpt:e})=>e.batch===batch && !e.padding && !e.excluded?.length)) {
        const lines=file.text.split(/\r\n?|\n/), base=file.firstLine || 1;
        const tokens=ns=>Math.ceil(new TextEncoder().encode(ns.map(n=>lines[n-base]).join("\n")).length/4);
        const delta=tokens(Array.from({length:end-start+1},(_,i)=>start+i))-
          originals.reduce((total,row)=>total+tokens(row.excerpt.lines),0);
        const prompt=notice.textContent;
        const combine=buttonFor("Combine "+originals.length+" excerpts",()=>{
          const count=missing.reduce((total,p)=>total+p.last-p.first+1,0);
          notice.textContent=prompt+" · Add "+count+" lines · ≈"+(delta>=0?"+":"")+delta+" tokens";
          combine.hidden=add.hidden=true;
          accept.hidden=cancel.hidden=false;
          accept.focus();
        });
        const accept=buttonFor("Replace "+originals.length+" with 1",()=>
          submit([{first:start,last:end}],{batch,ids:originals.map(item=>item.id),consolidate:true}));
        const cancel=buttonFor("Cancel",()=>{
          notice.textContent=prompt;
          combine.hidden=add.hidden=false;
          accept.hidden=cancel.hidden=true;
          combine.focus();
        });
        accept.hidden=cancel.hidden=true;
      }
    }
    if (current && (split.unfinished || split.available<split.end && split.ranges)) {
      add.hidden=true;
      if (split.unfinished) {
        status.textContent="Unfinished list · Type the next number or finish this range.";
        if (split.incomplete) choice(status,"Use line "+split.incomplete,()=>navigate(split.query+","+split.incomplete));
      }
      else split.showRepairs();
      for (const piece of split.pieces) {
        const button=buttonFor("Preview "+piece.first+"–"+piece.last,()=>showPart(piece));
        button.setAttribute("aria-pressed",String(piece===current));
      }
      return;
    }
    if (current) {
      partBar.hidden=false;
      const pending=split.pieces.filter(part=>gaps(part).length);
      const allGaps=pending.flatMap(gaps);
      const query=split.ranges ? referenceFor(split.start).replace(/:[0-9]+$/,":")+split.ranges.map(r=>r.first+"-"+r.last).join(",") :
        referenceFor(split.start,split.end);
      const id=JSON.stringify([chatKey(),repository,path,query]);
      const prior=plans.get(id) || [...plans.values()].reverse().find(p=>p.chat===chatKey() && p.path===path &&
        p.repository===(repository||"") && p.ranges?.filter(old=>split.ranges?.some(next=>
          next.first<=old.last && next.last>=old.first)).length>=Math.max(2,p.ranges.length-1));
      plans.delete(id);
      if (pending.length) savedPlan={id,list:prior?.list || id,ranges:split.ranges,chat:chatKey(),scope:by("quickOpenRepository").value,query,
        first:start,repository:repository||"",path,revision:file.revision,inactive:split.inactive};
      else savedPlan=undefined;
      if (savedPlan) {
        plans.set(id,savedPlan);
        if (plans.size>40) plans.delete(plans.keys().next().value);
      }
      const requested=split.ranges ? split.ranges.length+" spans · "+split.ranges.reduce((n,r)=>n+r.last-r.first+1,0)+
        " lines · Preview "+start+"–"+end : "Requested "+split.start+"–"+split.end;
      status.textContent=requested+" · "+(split.pieces.length-pending.length)+
        " of "+split.pieces.length+" attached · "+slots+" free slots";
      const stale=old;
      const key=JSON.stringify([path,repository,file.revision]);
      if (!exclusions.has(key)) exclusions.set(key,new Set());
      const excludedLines=exclusions.get(key);
      if (pending.length) choice(status,"Next unattached range · "+pending.length,()=>
        showPart(pending[(pending.indexOf(current)+1)%pending.length]));
      if (split.ranges) {
        if (split.inRequestOrder) choice(status,"Use file order",()=>navigate(query));
        const source=split.query.split(":").at(-1).split(",").map(label=>{
          const [first,last=first]=label.split("-").map(Number);
          return {first,last,label};
        });
        if (source.length>split.ranges.length) {
          const details=document.createElement("details"), summary=document.createElement("summary");
          summary.textContent="Review "+source.length+" original ranges";
          details.append(summary);
          const included=new Set(source);
          for (const {first,last} of split.ranges) {
            const group=document.createElement("div");
            group.textContent=first+"–"+last+" from ";
            for (const part of source.filter(p=>p.first>=first && p.last<=last)) {
              const label=document.createElement("label"), box=document.createElement("input");
              box.type="checkbox";
              box.checked=true;
              box.onchange=()=>{
                if (box.checked) included.add(part);
                else included.delete(part);
                use.disabled=!included.size;
              };
              label.append(box,part.label);
              group.append(label);
            }
            details.append(group);
          }
          const use=choice(details,"Preview chosen inputs",()=>navigate(split.query.slice(0,split.query.lastIndexOf(":")+1)+
            source.filter(p=>included.has(p)).map(p=>p.label).join(",")));
          status.append(details);
        }
        const excluded=document.createElement("span");
        status.append(excluded);
        split.describeExcluded=()=>{
          const off=pending.filter(p=>excludedLines.has(p.first));
          excluded.textContent=off.length?" · Kept "+off.length+" unchecked · "+off.map(p=>p.first+"–"+p.last).join(", "):"";
        };
      }
      if (split.key!==key) {split.key=key;split.choices=new Map();}
      const small=by("quickCompactRanges");
      small.textContent=split.pieces.length+" ranges";
      small.onclick=()=>small.setAttribute("aria-expanded",String(small.getAttribute("aria-expanded")!=="true"));
      const choices=split.choices, subset=(allGaps.length>slots || !!split.ranges) && slots>0 && !stale;
      const budget=document.createElement("span");
      const restored=split.restore;
      split.restore=undefined;
      const resumeChecks=new Set(restored?.revision===file.revision ? restored.choices :
        split.ranges && !restored && !split.initialized && (allGaps.length<=slots || split.inactive || excludedLines.size) ? pending.filter(p=>!p.review && !excludedLines.has(p.first)).map(r=>r.first) : []);
      split.initialized=true;
      if (restored?.choices?.length && !resumeChecks.size) status.textContent+=" · File changed. Review your checks again.";
      const select=document.createElement("button");
      select.type="button";
      const checked=()=>[...choices.values()].flatMap(v=>v.ranges);
      const single=add.textContent,singleTitle=add.title;
      let updateControls;
      function syncSubset() {
        split.describeExcluded?.();
        updateControls?.();
        const used=checked().length;
        if (savedPlan && ticket===previewVersion) savedPlan.choices=[...choices.keys()];
        add.disabled=!!current.review || present || slots<missing.length+used || choices.has(start);
        select.toggleAttribute("data-checked",!!used);
        const excluded=excludedLines.has(start) && !choices.has(start) && !present;
        add.textContent=excluded ? "Review excluded "+start+"–"+end : used && !present ? "Add preview only" : single;
        add.setAttribute("aria-label",excluded || used && !present ? add.textContent : accessibleName);
        add.title=used && !present ? choices.has(start) ? "This part is checked." : add.disabled ?
          "Keep space for the checked parts." : "Attach only lines "+start+"–"+end+" and keep the other checks" : singleTitle;
        for (const box of partBar.querySelectorAll("input")) box.disabled=!box.checked && used+Number(box.dataset.slots)>slots;
        const loading=[...choices.values()].some(v=>v.tokens===undefined);
        const estimate=[...choices.values()].reduce((sum,v)=>sum+(v.tokens || 0),0);
        const countLines=ranges=>ranges.reduce((n,r)=>n+r.last-r.first+1,0);
        budget.textContent=countLines(checked())+" of "+countLines(split.pieces)+" lines · "+used+" excerpt"+(used===1?"":"s")+" · "+(slots-used)+" slots left ";
        if (split.ranges) {
          const omitted=pending.filter(p=>excludedLines.has(p.first)).map(p=>p.first===p.last?p.first:p.first+"–"+p.last);
          budget.textContent=split.ranges.length+" requested ranges · "+split.pieces.length+" parts"+
            (omitted.length?" · Excluded "+omitted.join(", "):"")+" · "+used+" excerpts · "+slots+" free now · "+(slots-used)+" left after adding";
          for (const row of content.querySelectorAll("[data-line]")) {
            const n=Number(row.dataset.line),part=pending.find(p=>p.first<=n && p.last>=n);
            if (!part) continue;
            const selected=choices.has(part.first), active=part===current;
            let indicator=row.querySelector("button");
            if (!indicator) {
              indicator=document.createElement("button");
              indicator.type="button";
              row.prepend(indicator);
            }
            indicator.textContent=(active?"›":"")+(selected?"✓":"−");
            indicator.setAttribute("aria-pressed",String(selected));
            indicator.setAttribute("aria-label",(active?"Preview · ":"")+(selected?"Included":"Excluded")+" · Line "+n);
            indicator.onclick=()=>partBar.querySelector('input[data-start="'+part.first+'"]')?.click();
          }
        }
        select.disabled=!used || loading || used>slots;
        select.textContent=!used ? "Choose up to "+slots+" excerpts" : "Add selected ("+used+") · "+(loading?"Estimating…":"≈"+estimate+" tokens");
      }
      for (const part of split.pieces) {
        const button=document.createElement("button");
        button.type="button";
        const ranges=gaps(part);
        const name=part.first+"–"+part.last;
        button.textContent=name+(part.review?" · Review new text":"")+(ranges.length>1 ? " · "+ranges.length+" slots" : ranges.length ? "" : " · Attached");
        button.setAttribute("aria-pressed",String(part===current));
        button.onclick=()=>showPart(part);
        if (subset && ranges.length) {
          const label=document.createElement("span"), box=document.createElement("input");
          box.type="checkbox";
          box.setAttribute("aria-label","Include "+name);
          box.dataset.slots=ranges.length;
          box.dataset.start=part.first;
          if (part.review) box.dataset.review="true";
          box.checked=choices.has(part.first);
          box.onchange=async()=>{
            if (part.review && box.checked) {
              box.checked=false;
              if (current!==part) { showPart(part); return; }
              notice.textContent="This range was unchecked when the file changed. Check the current text before including it.";
              choice(notice,"Use current "+name,()=>{
                part.review=false;
                split.inactive=split.inactive.filter(p=>p.first!==part.first);
                box.checked=true;
                void box.onchange();
                updatePreview(results.children[selected]);
              });
              return;
            }
            for (let n=part.first;n<=part.last;n++) {
              if (box.checked) excludedLines.delete(n);
              else excludedLines.add(n);
            }
            if (!box.checked) { choices.delete(part.first);syncSubset();return; }
            const entry={ranges};
            choices.set(part.first,entry);
            syncSubset();
            try {
              let bytes=0;
              entry.saved=[];
              for (const range of ranges) {
                const page=await peek(path,repository,range.first,range.last);
                if (page.revision!==file.revision) throw Error("The file changed. Refresh the preview.");
                const lines=page.text.split(/\r\n?|\n/), from=range.first-(page.firstLine || 1);
                const text=lines.slice(from,from+range.last-range.first+1);
                entry.saved.push({...range,text});
                bytes+=new TextEncoder().encode(text.join("\n")).length;
              }
              entry.tokens=Math.ceil(bytes/4);
            } catch (error) {
              if (choices.get(part.first)===entry) choices.delete(part.first);
              box.checked=false;
              if (ticket===previewVersion) notice.textContent=error.message;
            }
            if (ticket===previewVersion) syncSubset();
            else if (dialog.open && splitRange===split && split.key===key) split.syncSubset?.();
          };
          label.append(box,button);
          partBar.append(label);
          if (resumeChecks.has(part.first)) {
            if (checked().length+ranges.length<=slots) {
              box.checked=true;
              void box.onchange();
            } else status.textContent+=" · No room to restore "+name+".";
          }
        } else partBar.append(button);
      }
      if (stale) {
        const {batch,lines}=stale.excerpt;
        const originals=draft.filter(item=>item.excerpt?.batch===batch);
        const replaceable=batch && sameFile.every(item=>item.excerpt.revision===file.revision || originals.includes(item)) && originals.every(item=>sameFile.includes(item) && !item.excerpt.padding &&
          split.pieces.some(p=>item.excerpt.lines[0]>=p.first && item.excerpt.lines.at(-1)<=p.last) &&
          item.excerpt.lines.every((n,i)=>n===item.excerpt.lines[0]+i));
        const first=lines[0],last=lines.at(-1);
        status.textContent="File changed · The draft has older lines "+first+"–"+last+". Review before continuing.";
        add.hidden=add.disabled=true;
        const replace=document.createElement("button"), keep=document.createElement("button");
        replace.type=keep.type="button";
        keep.textContent="Keep draft and close";
        keep.onclick=()=>dialog.close();
        const piece=split.pieces.find(part=>part.first===first && part.last===last);
        if (replaceable && piece) {
          replace.textContent=current!==piece ? "Review current lines "+first+"–"+last :
            originals.length===1 ? "Replace older part" : "Replace "+originals.length+" older parts";
          replace.onclick=()=>current!==piece ? showPart(piece) :
            submit(originals.map(({excerpt:e})=>({first:e.lines[0],last:e.lines.at(-1)})),{batch,ids:originals.map(i=>i.id)});
          partBar.append(replace);
        } else status.textContent+=" Use Review in the draft to update this excerpt.";
        for (const item of sameFile.filter(i=>i.excerpt.revision!==file.revision)) {
          const lines=item.excerpt.lines;
          inspect(item.id,"Review older "+lines[0]+"–"+lines.at(-1));
        }
        buttonFor("Keep both versions",()=>{split.allowVersion=file.revision;updatePreview(results.children[selected]);});
        partBar.append(keep);
      } else if (subset) {
        by("quickSubset").hidden=false;
        const bar=by("quickSubset");
        const combine=choice(bar,"Combine adjacent",()=>{
          const combined=combineAdjacent(split.pieces,choices);
          const keep=combined.filter(p=>choices.has(p.first)).map(p=>p.first);
          if (combined.length===1 && keep.length===1) {
            navigate(referenceFor(combined[0].first,combined[0].last));
            return;
          }
          navigate(referenceFor(1).slice(0,-1)+combined.map(p=>p.first+"-"+p.last).join(","));
          if (splitRange) splitRange.restore={revision:file.revision,choices:keep};
        });
        let fill, undoChecks, previous;
        const boxes=[...partBar.querySelectorAll("input")];
        if (allGaps.length>slots) {
          function restoreChecks(mask) {
            for (const box of boxes) if (box.checked) box.click();
            boxes.forEach((box,i)=>{ if (mask[i] && !box.dataset.review && !box.disabled) box.click(); });
          }
          fill=choice(bar,"Select first "+slots,()=>{
            previous=boxes.map(box=>box.checked);
            for (const box of boxes) if (!box.checked && !box.dataset.review && !box.disabled && !excludedLines.has(+box.dataset.start)) box.click();
            undoChecks.hidden=false;
            undoChecks.focus();
          });
          undoChecks=choice(bar,"Undo selection",()=>{
            restoreChecks(previous);
            undoChecks.hidden=true;
            fill.focus();
          });
          undoChecks.hidden=true;
          status.append(" · Unchecked parts stay in the plan for later");
          const reset=choice(bar,"Reset exclusions",()=>{
            excludedLines.clear();
            syncSubset();
          });
          split.toggleReset=()=>{reset.hidden=!excludedLines.size;};
        }
        const changes=document.createElement("small");
        bar.append(changes);
        updateControls=()=>{
          const combined=combineAdjacent(split.pieces,choices);
          combine.hidden=!split.ranges || !!split.inactive || !!presentLines.size || combined.length===split.pieces.length;
          combine.textContent="Combine adjacent · "+choices.size+" → "+(choices.size+combined.length-split.pieces.length)+" slots";
          if (fill) {
            split.toggleReset?.();
            let room=slots-checked().length;
            const on=[],off=[];
            for (const box of boxes) {
              if (box.checked) continue;
              const include=!box.dataset.review && !excludedLines.has(+box.dataset.start) && Number(box.dataset.slots)<=room;
              if (include) room-=Number(box.dataset.slots);
              if (include!==box.checked) (include?on:off).push(box.getAttribute("aria-label").slice(8));
            }
            fill.disabled=!on.length && !off.length;
            if (excludedLines.size) fill.textContent="Fill available slots";
            else fill.textContent="Select first "+slots;
            changes.textContent=off.length ? ["Uncheck "+off.join(", "),on.length ? "check "+on.join(", "):""].filter(Boolean).join(" · ") : "";
          }
        };
        bar.append(budget,select);
        select.onclick=()=>submit(checked());
        split.syncSubset=syncSubset;
        syncSubset();
      } else if (allGaps.length && split.pieces.length>1) {
        select.disabled=slots<allGaps.length;
        select.textContent=select.disabled ? "No free slots" :
          allGaps.length===2 && split.pieces.length===2 ? "Add both" : "Add remaining ("+allGaps.length+")";
        select.onclick=()=>submit(allGaps);
        partBar.append(select);
      }
    }
    reference.title="Copy "+location;
    reference.onclick=async()=>{
      try {
        await copy(location);
        if (ticket===previewVersion) notice.textContent="Copied "+location;
      } catch {
        if (ticket===previewVersion) notice.textContent="Copy this reference manually: "+location;
      }
    };
    add.onclick=()=>{
      if (!current || !exclusions.get(split.key)?.has(start)) return submit(missing);
      notice.textContent="Override exclusion for "+start+"–"+end+" only? Other checked parts will stay in the plan.";
      choice(notice,"Add excluded preview",()=>submit(missing));
      choice(notice,"Cancel",()=>showPart(current));
    };
    async function submit(parts,replacing) {
      if (ticket!==previewVersion || !dialog.open) return;
      dialog.inert=true;
      try {
        if (parts.length>1 || parts[0].first!==start) {
          const {first,last}=parts.at(-1), other=await peek(path,repository,first,last);
          if (other.revision!==file.revision) throw Error("The file changed. Refresh the preview before attaching.");
          const available=other.lastLine ?? other.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/).length;
          if (last>available) throw Error("Review the second part. The file ends before line "+last+".");
          if (ticket!==previewVersion || !dialog.open) return;
        }
        await attach(parts.map(({first,last})=>({path,repository,revision:file.revision,startLine:first,endLine:last,
          lines:Array.from({length:last-first+1},(_,i)=>first+i),padding:0})),replacing);
        if (ticket!==previewVersion) return;
        if (split?.choices) for (const [first,choice] of split.choices)
          if (choice.ranges.every(r=>parts.some(p=>p.first<=r.first && p.last>=r.last))) split.choices.delete(first);
        const complete=current && split.pieces.flatMap(gaps).every(p=>parts.some(part=>part.first<=p.first && part.last>=p.last));
        if (complete && savedPlan) {plans.delete(savedPlan.id);savedPlan=undefined;}
        if (!current || complete) dialog.close();
        else updatePreview(results.children[selected]);
      } catch (error) {
        if (ticket===previewVersion) {
          notice.textContent=error.message.replace(/^Error invoking remote method 'codefactory:files': (?:Error: )?/,"");
          refresh.hidden=false;
          add.disabled=true;
          for (const button of actions.querySelectorAll("#quickParts button:not([aria-pressed]), #quickSubset button")) button.disabled=true;
          refresh.focus();
          if (split?.ranges && split.choices?.size) {
            const saved=[...split.choices.values()].flatMap(entry=>entry.saved||[]);
            if (saved.length) void recoverRanges(saved,path,repository,ticket);
          }
        }
      } finally {dialog.inert=false;}
    }
  }
  async function showPositions({plan,host,picker,edit,apply},file) {
    const {path,repository}=results.children[selected].dataset, ticket=previewVersion;
    const selections=document.createElement("div"), slots=8-draft.length;
    selections.className="quick-position-list";
    host.querySelector(".quick-position-list")?.remove();
    const scroll=document.createElement("div");
    scroll.className="position-rows";
    selections.append(scroll);
    host.append(selections);
    const entries=[];
    for (const [index,value] of plan.entries.entries()) {
      if (ticket!==previewVersion || !dialog.open) return;
      const [startLine,column,endLine=startLine,endColumn]=value.split(/[:-]/).map(Number);
      const label=document.createElement("label"), box=document.createElement("input");
      box.type="checkbox";
      label.append(box,value+(column?"":" · Full line"));
      scroll.append(label);
      try {
        if (endLine<startLine || endLine-startLine>=256 || (endLine===startLine && endColumn<column))
          throw Error("Use increasing positions within 256 lines.");
        const base=file.firstLine||1, total=file.lastLine??(base-1+file.text.split(/\r\n?|\n/).length-Number(/[\n\r]$/.test(file.text)));
        if (!file.truncated && endLine>total) throw Error("Last line "+total);
        const page=await peek(path,repository,startLine,endLine);
        if (page.revision!==file.revision) throw Error("Refresh changed file.");
        const offset=startLine-(page.firstLine||1), count=endLine-startLine+1;
        const lines=page.text.split(/\r\n?|\n/).slice(offset,offset+count);
        if (lines.length!==count) throw Error("Last line "+(page.lastLine||total));
        if (column>lines[0].length+Number(!endColumn) || endColumn>lines.at(-1).length)
          throw Error("Last column "+(column>lines[0].length?lines[0]:lines.at(-1)).length);
        const text=endColumn?(lines.slice(0,-1).join("\n")+(count>1?"\n":"")+lines.at(-1).slice(0,endColumn)).slice(column-1):lines[0];
        if (!text || !text.isWellFormed()) throw Error("Choose complete characters.");
        const sample=document.createElement("code");
        sample.textContent=text.slice(0,80);
        label.title=sample.title=text.slice(0,1024);
        label.append(" ",sample);
        const range={path,repository,revision:page.revision,startLine,endLine,
          ...(endColumn && {column,endColumn}),lines:Array.from({length:count},(_,i)=>startLine+i),padding:0};
        const present=endColumn ? draft.some(({partial:p})=>p && p.path===path && (p.repository||"")===(repository||"") &&
          p.revision===file.revision && p.startLine===startLine && p.endLine===endLine && p.first===column && p.last===endColumn) : covered(range);
        if (present) {
          label.append(" · Attached");
          box.disabled=true;
        } else {
          box.checked=!plan.unchecked.has(value);
          const scope=results.children[selected].dataset.repositoryLabel;
          const name=scope && by("fileTextRepository").options.length>1 ? scope+"/"+path : path;
          const source=page.text.match(/[^\n\r]*(?:\r\n|\n|\r|$)/g).slice(offset,offset+count).join("");
          const bytes=excerptEstimateBytes(name,startLine,endLine,endColumn ? text : source);
          entries.push({value,box,range,index,bytes,key:[startLine,endLine,range.column,range.endColumn].join(":")});
        }
      } catch (error) {
        const last=error.message.match(/\((\d+) lines\)/)?.[1];
        const reason=last?"Last line "+last:/^(Last |Choose |Refresh |Use )/.test(error.message)?error.message:"Check range";
        label.append(" · "+reason);
        choice(label,"Edit #"+(index+1),e=>{e.preventDefault();edit(index);});
        box.disabled=true;
      }
    }
    if (ticket!==previewVersion || !dialog.open || !entries.length) return;
    const toggle=choice(selections,"Hide positions",()=>{
      scroll.hidden=!scroll.hidden;
      toggle.textContent=scroll.hidden?"Show positions":"Hide positions";
    });
    const checked=()=>[...new Map(entries.filter(e=>e.box.checked).map(e=>[e.key,e])).values()];
    const fit=choice(selections,"Select next "+slots,()=>{
      const keys=new Set(checked().slice(0,slots).map(item=>item.key));
      for (const e of entries) e.box.checked=keys.has(e.key);
      update();
    });
    const overlap=document.createElement("div");
    overlap.className="position-overlap";
    selections.append(overlap);
    const next=entries.find(entry=>entry.index>picker.selectedIndex) || entries[0];
    choice(selections,"Next missing · "+next.value,()=>{picker.selectedIndex=plan.index=next.index;picker.onchange();});
    const add=choice(selections,"Add selected",async()=>{
      if (ticket!==previewVersion) return;
      dialog.inert=true;
      try {
        await attach(checked().map(entry=>entry.range));
        if (ticket===previewVersion) dialog.close();
      } catch (error) { notice.textContent=error.message; }
      finally {dialog.inert=false;}
    });
    function update() {
      const picked=checked();
      fit.hidden=!slots || picked.length<=slots;
      overlap.replaceChildren();
      const spans=picked.filter(e=>e.range.endColumn && e.range.startLine===e.range.endLine).sort((a,b)=>a.range.startLine-b.range.startLine || a.range.column-b.range.column);
      for (const [i,item] of spans.entries()) {
        const next=spans[i+1];
        if (!next || next.range.startLine!==item.range.startLine || next.range.column>item.range.endColumn) continue;
        const from=item.range.column,to=Math.max(item.range.endColumn,next.range.endColumn);
        const first=next.range.column,last=Math.min(item.range.endColumn,next.range.endColumn);
        overlap.append("Line "+item.range.startLine+" · "+(last-first+1)+" shared columns ("+first+"–"+last+") · ");
        choice(overlap,"Merge to "+from+"–"+to,()=>{
          const combined=item.range.startLine+":"+from+"-"+item.range.startLine+":"+to;
          apply([...new Set(plan.entries.filter(v=>v!==next.value).map(v=>v===item.value?combined:v))],combined);
        });
        choice(overlap,"Keep separate",()=>overlap.replaceChildren());
        break;
      }
      add.textContent="Add selected ("+picked.length+") · ≈"+Math.ceil(picked.reduce((n,entry)=>n+entry.bytes,0)/4)+" tokens"+
        (picked.length>slots?" · "+slots+" slots free":"");
      add.disabled=!picked.length || picked.length>slots;
    }
    for (const {box,value} of entries) box.onchange=()=>{
      if (box.checked) plan.unchecked.delete(value);
      else plan.unchecked.add(value);
      update();
    };
    update();
  }
  function showExcerpt(file,target) {
    const lines=file.text.split(/\r\n?|\n/);
    if (!lines.at(-1)) lines.pop();
    const first=file.firstLine ?? 1, last=file.lastLine ?? first+lines.length-1-Number(file.truncated);
    const start=target ?? first, end=endLine ?? start;
    // Closed previews read only the requested endpoint. Small files return
    // the whole text without firstLine or lastLine metadata in either mode.
    if (line) showDestination(results.children[selected],!file.text || (preview.hidden ? end : start)<first || end>last);
    if (preview.hidden) return;
    if (!file.text) { notice.textContent="Empty file."; recover(0);return; }
    if (start<first || end>last) {
      notice.textContent=(endLine ? "Lines "+start+"–"+end+" are" : "Line "+start+" is")+
        (file.truncated && file.hasNext!==false ? " outside this preview." : " outside this file.");
      const total=file.rangeNotice?.match(/\((\d+) lines\)/)?.[1];
      const available=total ? Number(total) : file.truncated && file.hasNext!==false ? 0 : last;
      recover(available);
      if (endLine && start<=available && available<endLine) {
        clamp.hidden=false;
        clamp.textContent="Use lines "+start+"–"+available;
        clamp.onclick=()=>navigate(referenceFor(start,available));
      }
      return;
    }
    // Keep the result list responsive even for generated files with long lines.
    const from=Math.max(first,start-10), to=Math.min(last,Math.max(end,start+19));
    const language=results.children[selected].dataset.path.split(".").at(-1);
    let columnNotice="", repair, fromColumn=column, throughColumn=endColumn;
    const rows=[];
    for (let n=from;n<=to;n++) {
      const row=document.createElement("span"), text=lines[n-first];
      row.dataset.line=n;
      const indentation=text.match(/^\s*/)[0].replaceAll("\t","    ").length;
      row.style.setProperty("--continuation",Math.min(8,indentation+2)+"ch");
      if (target && n>=start && n<=end) row.className="quick-line-target";
      const at=n===target && column ? column-1 : -1;
      // Columns are UTF-16 offsets. Keep each displayed slice (including the
      // separate mark node) on character boundaries without changing the address.
      const offset=at>=0 && at<=text.length ? Math.max(0,at-45) : 0;
      const [left,right]=quickCharacterBounds(text,offset,offset+1024);
      let shownEnd=right;
      if (left) row.append("…");
      if (endColumn && n>=start && n<=end) {
        const begin=n===start?column-1:0, finish=n===end?endColumn:text.length;
        const [lo,hi]=quickCharacterBounds(text,begin,finish);
        if (lo!==begin || hi!==finish) {
          columnNotice=" · The requested boundary splits a character. Expand to include it.";
          if (n===start) fromColumn=lo+1;
          if (n===end) throughColumn=hi;
        }
        if (lo>=text.length && n===start || hi>text.length) {
          columnNotice=" · Check line "+n+" · "+text.length+" characters available.";
          if (text.length) repair={n,length:text.length};
        }
        const mark=document.createElement("mark");
        const [,stop]=quickCharacterBounds(text,lo,Math.min(hi,lo+1024));
        mark.textContent=text.slice(lo,stop);
        shownEnd=Math.max(right,stop);
        row.append(text.slice(left,lo),mark,text.slice(hi,right));
      } else if (at>=0 && at<=text.length) {
        const mark=document.createElement("mark");
        const [lo,hi]=quickCharacterBounds(text,at,at+1);
        mark.textContent=text.slice(lo,hi) || " ";
        row.append(text.slice(left,lo),mark,text.slice(hi,right));
      } else {
        const snippet=text.slice(0,right);
        if (!desktopSyntax.paint(row,snippet,language)) row.append(snippet);
        if (at>text.length) columnNotice=" · Column "+column+" is outside this line.";
      }
      if (text.length>shownEnd) row.append("…");
      rows.push(row);
    }
    content.replaceChildren(...rows);
    // Keep focusable controls outside the listbox options.
    endpoints.replaceChildren();
    endpoints.hidden=true;
    if (target && endLine>line && !endColumn && !splitRange && start===line && end===endLine) {
      // Measure against the file, not just the portion rendered in the preview.
      const total=file.hasNext ? undefined : last;
      if (total && !file.hasNext && (!file.truncated || file.hasNext===false)) {
        extent.hidden=false;
        extent.dataset.edge="start";
        extent.title="Selection from line "+start+" to line "+end+" of "+total;
        extent.style.setProperty("--range-start",100*(start-1)/total+"%");
        extent.style.setProperty("--range-size",100*(end-start+1)/total+"%");
      }
      for (const n of [start,end]) {
        const jump=document.createElement("button");
        jump.type="button";
        jump.textContent="L"+n;
        jump.title="Jump to line "+n+" without changing the selection";
        jump.setAttribute("aria-label","Jump to selection "+(n===start?"start":"end")+", line "+n);
        jump.onclick=()=>{
          const row=content.querySelector('[data-line="'+n+'"]');
          if (!row) return;
          content.querySelector(".quick-endpoint")?.classList.remove("quick-endpoint");
          row.classList.add("quick-endpoint");
          extent.dataset.edge=n===start ? "start" : "end";
          endpoints.querySelector("[aria-current]")?.removeAttribute("aria-current");
          jump.setAttribute("aria-current","location");
          centerTarget();
          if (matchMedia("(prefers-reduced-motion: no-preference)").matches)
            row.animate([{backgroundColor:"var(--match-bg)"},{backgroundColor:"var(--side-selected)"}],650);
        };
        endpoints.append(jump);
      }
    }
    dialog.toggleAttribute("data-short-preview",rows.length<=3 && !line && !file.hasNext && !file.truncated);
    results.children[selected]?.scrollIntoView({block:"nearest"});
    content.style.setProperty("--line-digits",Math.max(4,String(to).length)+"ch");
    content.scrollTop=content.scrollLeft=0;
    centerTarget();
    const range=(a,b)=>a===b ? "Line "+a : "Lines "+a+"–"+b;
    const knownEnd=file.hasNext===false || (!file.hasNext && !file.truncated);
    const selection=endLine && !endColumn && !splitRange;
    const position=selection ? (end-start+1)+" selected"+(knownEnd ? " of "+last+" lines" : " lines") :
      target ? range(start,end)+(knownEnd ? " of "+last : "") : knownEnd ? range(1,last) : "";
    const partial=(from>1 || !knownEnd || to<last) && !(selection && from===start && to===end);
    notice.textContent=[position,partial && "Loaded "+range(from,to).toLowerCase(),"Read only"].filter(Boolean).join(" · ")+columnNotice;

    if (endColumn) {
      validColumns=!columnNotice;
      if (validColumns) {
        notice.append(" · Selected "+start+":"+column+"–"+end+":"+endColumn+" · Enter opens this text");
        const {path,repository}=results.children[selected].dataset, ticket=previewVersion;
        const duplicate=draft.some(({partial:p})=>p && p.path===path && (p.repository||"")===(repository||"") &&
          p.revision===file.revision && p.startLine===start && p.endLine===end && p.first===column && p.last===endColumn);
        actions.hidden=add.hidden=false;
        add.removeAttribute("aria-label");
          add.textContent=duplicate ? "Already in draft" : draft.length>=8 ? "No free slots" : "Add selected text";
        add.disabled=duplicate || draft.length>=8;
        add.title="Attach only the highlighted characters";
        const saveColumns=async(column,endColumn,replacing)=>{
          if (ticket!==previewVersion || !dialog.open) return;
          dialog.inert=true;
          try {
            await attach([{path,repository,revision:file.revision,startLine:start,endLine:end,column,endColumn,
              lines:Array.from({length:end-start+1},(_,i)=>start+i),padding:0}],replacing);
            if (ticket===previewVersion) dialog.close();
          } catch (error) {
            if (ticket===previewVersion) {notice.textContent=error.message;refresh.hidden=false;add.disabled=true;}
          } finally {dialog.inert=false;}
        };
        add.onclick=()=>saveColumns(column,endColumn);
        if (!duplicate && start===end) {
          const overlapping=draft.filter(({partial:p})=>p && p.path===path && (p.repository||"")===(repository||"") &&
            p.revision===file.revision && p.startLine===start && p.endLine===end && !p.includeBreak &&
            p.first<=endColumn && (p.last??Infinity)>=column);
          if (overlapping.length) {
            const size=lines[start-first].length;
            const left=Math.min(column,...overlapping.map(i=>i.partial.first));
            const right=Math.max(endColumn,...overlapping.map(i=>i.partial.last??size));
            const spans=overlapping.map(({partial:p})=>Math.max(column,p.first)+"–"+Math.min(endColumn,p.last??size));
            notice.append(" · Overlap at columns "+spans.join(", ")+" ");
            choice(notice,"Merge columns "+left+"–"+right,()=>saveColumns(left,right,{extend:overlapping.map(i=>i.id),mergeColumns:true}));
            if (!add.disabled) add.textContent="Add separately";
          }
        }
      } else {
        action.textContent="Check columns";
        if (!repair && (fromColumn!==column || throughColumn!==endColumn)) {
          actions.hidden=clamp.hidden=false;
          clamp.textContent="Expand to "+start+":"+fromColumn+"–"+end+":"+throughColumn;
          clamp.onclick=()=>navigate(referenceFor(start)+":"+fromColumn+"-"+end+":"+throughColumn);
        } else if (repair) {
          actions.hidden=clamp.hidden=false;
          clamp.textContent="Use column "+repair.length+" on line "+repair.n;
          const from=repair.n===start ? Math.min(column,repair.length) : column;
          const through=repair.n===end ? Math.min(endColumn,repair.length) : endColumn;
          clamp.onclick=()=>navigate(referenceFor(start)+":"+from+"-"+end+":"+through);
        }
      }
      return;
    }
    if (columnNotice) {
      actions.hidden=lastLine.hidden=false;
      const lastColumn=lines[start-first].length+1;
      lastLine.textContent="Go to last column ("+lastColumn+")";
      lastLine.onclick=()=>{
        input.value=input.value.replace(/:\d+\s*$/,":"+lastColumn);
        input.focus();
        input.oninput();
      };
    } else if (line && end-start<256) offerRange(file,start,end);
  }
  function updatePreview(option) {
    validColumns=false;
    const ticket=++previewVersion;
    clearTimeout(previewTimer);
    delete dialog.dataset.shortPreview;
    extent.hidden=true;
    preview.removeAttribute("data-out-of-range");
    preview.removeAttribute("data-range");
    heading.textContent=heading.title="";
    content.replaceChildren();
    endpoints.hidden=true;
    endpoints.replaceChildren();
    partBar.replaceChildren();
    by("quickSubset").replaceChildren();
    by("quickSubset").hidden=true;
    refresh.hidden=clamp.hidden=partBar.hidden=true;
    actions.hidden=whole.hidden=lastLine.hidden=add.hidden=reference.hidden=true;
    notice.textContent="";
    if (!option) return;
    if (splitRange && !line) {
      splitRange.pieces=undefined;
      status.textContent="Checking file…";
      previewTimer=setTimeout(()=>planRange(option,ticket).catch(error=>{
        if (ticket===previewVersion) status.textContent=error.message;
      }),100);
      return;
    }
    if (preview.hidden && !line) return;
    if (!preview.hidden) {
      heading.textContent=heading.title=option.title;
      notice.textContent="Loading preview…";
    }
    const target=line ?? recent[selected]?.atLine;
    previewTimer=setTimeout(async()=>{
      try {
        const end=endLine || target;
        const file=await peek(option.dataset.path,option.dataset.repository,preview.hidden ? end : target,preview.hidden ? end : endLine);
        if (ticket!==previewVersion || !dialog.open) return;
        if (exact() && !preview.hidden) void showPositions(exact(),file);
        showExcerpt(file,target);
        if (validColumns && openAfterValidation===ticket) choose(selected);
      } catch (error) {
        if (ticket===previewVersion && dialog.open) {
          if (line) showDestination(option,true);
          if (preview.hidden) return;
          notice.textContent=error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
          const total=notice.textContent.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
          if (total) recover(Number(total));
          if (exact()) {
            const fallback=await peek(option.dataset.path,option.dataset.repository,1).catch(()=>null);
            if (fallback && ticket===previewVersion && exact()) void showPositions(exact(),fallback);
          }
        }
      }
    },100);
  }
  function setPreview(enabled) {
    preview.hidden=!enabled;
    toggle.setAttribute("aria-expanded",String(enabled));
    updatePreview(results.children[selected]);
    if (dialog.open) {
      input.focus({preventScroll:true});
      results.children[selected]?.scrollIntoView({block:"nearest"});
    }
  }
  toggle.onclick=()=>setPreview(preview.hidden);
  dialog.addEventListener("keydown",event=>{
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key==="Escape" && !preview.hidden) setPreview(false);
    else if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase()==="p") setPreview(preview.hidden);
    else return;
    event.preventDefault();
  });

  function select(index) {
    const previous=results.children[selected];
    if (previous) {
      previous.setAttribute("aria-selected","false");
      previous.setAttribute("aria-label",previous.title);
      previous.querySelector("small").textContent="";
      action.remove();
    }
    const option = results.children[index];
    if (selected>=0 && selected!==index && splitRange && line) {
      input.value=splitRange.query;
      line=endLine=undefined;
    }
    selected = option ? index : -1;
    updatePreview(option);
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    showDestination(option);
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const option = results.children[index],path = option?.dataset.path;
    if (!path) return;
    if (splitRange && !line) {
      if (selected!==index) select(index);
      else if (splitRange.pieces?.length) showPart(splitRange.pieces[0]);
      return;
    }
    if (endColumn) {
      // Only a preview of this result can validate both columns. A new search,
      // selection or closed preview invalidates the pending Enter request.
      if (selected!==index) select(index);
      if (!validColumns) {
        if (preview.hidden) setPreview(true);
        openAfterValidation=previewVersion;
        input.focus();
        return;
      }
    }
    if (!endColumn && option.querySelector("small[data-unavailable]")) {
      dialog.close();
      openFile(path,undefined,undefined,undefined,option.dataset.repository,option.dataset.repositoryLabel);
      return;
    }
    const saved = recent[index];
    dialog.close();
    openFile(path,line,column,saved,option.dataset.repository,option.dataset.repositoryLabel,endLine,endColumn);
  }
  function reset() {
    splitRange=undefined;
    generation++;
    clearTimeout(timer);
    results.replaceChildren();
    folderLabel.textContent="";
    recent = [];
    line = column = endLine = endColumn = undefined;
    select(-1);
    acceptFirst = false;
    input.setAttribute("aria-expanded","false");
    status.textContent = "";
    if (pending) {
      pending = undefined;
      void search("").catch(() => {});
    }
  }
  function render(files,query = "") {
    const term = query.split(":")[0].replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
    const pattern = term && new RegExp(RegExp.escape(term),"giu");
    const parentOf=file=>file.path.slice(0,file.path.lastIndexOf("/")+1);
    const shared=files.length>1 && parentOf(files[0]) &&
      files.every(f=>f.repository===files[0].repository && parentOf(f)===parentOf(files[0]));
    folderLabel.textContent=shared ? [files[0].repositoryLabel,parentOf(files[0]),files.length+" files"].filter(Boolean).join(" · ") : "";
    for (const [i,file] of files.entries()) {
      const {path,repository,repositoryLabel} = file;
      const option = document.createElement("li"), split = path.lastIndexOf("/");
      option.id = "quickOpenOption" + i;
      option.dataset.path = path;
      if (repositoryLabel) Object.assign(option.dataset,{repository:repository || "",repositoryLabel});
      option.title = repositoryLabel ? repositoryLabel+" · "+path : path;
      option.setAttribute("role","option");
      option.setAttribute("aria-selected","false");
      const name = document.createElement("strong"), parent = document.createElement("span");
      const hits = pattern ? [...path.matchAll(pattern)] : [];
      const base=document.createElement("bdi");
      const leaf=path.slice(split+1);
      const variant=quickVariantStart(leaf,files[i-1]) || quickVariantStart(leaf,files[i+1]);
      if (variant) {
        const value=document.createElement("b"), dot=path.lastIndexOf(".");
        value.className="quick-variant";
        appendPickerMatch(base,path,split+1,split+1+variant,hits);
        appendPickerMatch(value,path,split+1+variant,dot,hits);
        base.append(value);
        appendPickerMatch(base,path,dot,path.length,hits);
      } else appendPickerMatch(base,path,split+1,path.length,hits);
      name.append(base);
      name.append(document.createElement("small"));
      if (repositoryLabel) parent.append(repositoryLabel+(split<0 ? "" : " · "));
      let start = 0;
      if (split > 0) {
        const normalized = "/"+path.toLowerCase();
        const peers = files.filter(other => other !== file && other.repository === repository)
          .map(other => "/"+other.path.toLowerCase())
          .filter(other => other.endsWith(normalized.slice(normalized.lastIndexOf("/"))));
        if (peers.length) {
          start = path.lastIndexOf("/",split-1)+1;
          while (start && peers.some(other => other.endsWith("/"+path.slice(start).toLowerCase())))
            start = path.lastIndexOf("/",start-2)+1;
          if (hits.length && hits[0].index < start) start = 0;
        }
      }
      if (start) parent.append("…/");
      if (split>=0) appendPickerMatch(parent,path,start,split+1,hits);
      if (shared) parent.replaceChildren();
      option.setAttribute("aria-label",option.title);
      option.append(fileGlyph(path),name,parent);
      option.onpointermove=event=>{
        if (!preview.hidden && event.pointerType==="mouse" && selected!==i) select(i);
      };
      option.onclick = () => choose(i);
      results.append(option);
    }
    select(0);
    input.setAttribute("aria-expanded",String(!!files.length));
  }
  input.oninput = () => {
    reset();
    if (awaitingWorkspace) {
      status.textContent = "Loading workspace…";
      return;
    }
    resuming=undefined;
    resume.hidden=resumeList.hidden=true;
    resumeList.replaceChildren();
    const raw=input.value.trim(), normalized=quickLocation(raw);
    const partialEnd=/:\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)+,\s*([1-9]\d*)-$/.exec(normalized);
    const unfinished=!!partialEnd || /:\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)+,$/.test(normalized);
    const query=(unfinished?normalized.slice(0,normalized.lastIndexOf(",")):normalized).replace(/^((?![a-z]+:\/\/).+)#L([1-9]\d*)(?:-L([1-9]\d*))?$/i,
      (_,path,first,last)=>path+":"+first+(last ? "-"+last : "")), ticket=generation;
    const list=/^.+:(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)+)$/.exec(query);
    if (list) {
      const parts=list[1].split(",");
      const reversed=parts.findIndex(part=>{const [a,b]=part.split("-");return Number(a)>Number(b);});
      if (reversed>=0) {
        const [last,first]=parts[reversed].trim().split("-");
        return repairList(query,parts,reversed,"End is before start.","Swap to "+first+"–"+last,first+"-"+last);
      }
    }
    const numericList=/^.+:([-\d, ]+,[\d, -]*)$/.exec(query);
    if (numericList) {
      const parts=numericList[1].split(",");
      const bad=parts.findIndex(p=>/^\s*(-\d+|0)$/.test(p));
      if (bad>=0) return repairList(query,parts,bad,"Use positive line numbers.","Drop this entry","");
    }
    const diagnostic=!quickColumns(query) && /^(.+:[1-9]\d*:[1-9]\d*):?\s+.+$/.exec(raw) ||
      /^(.+:[1-9]\d*):\s*(?:warning|error|fatal error|note|info)\b.*$/i.exec(raw);
    if (diagnostic && !raw.includes("://")) {
      status.textContent="Diagnostic location";
      choice(status,"Preview "+diagnostic[1],()=>navigate(diagnostic[1]));
      return;
    }
    const partial=/^.+:(\d+(?:-\d*)?(?:,\s*\d+(?:-\d*)?)+)$/.exec(query);
    if (partial) {
      const parts=partial[1].split(","), i=parts.findIndex(p=>p.endsWith("-"));
      if (i>=0) {
        const first=parts[i].trim().slice(0,-1);
        return repairList(query,parts,i,"Type an ending line or use this line alone.","Use line "+first,first);
      }
    }
    const columns=quickColumns(query);
    if (columns?.error) {
      status.textContent=columns.error;
      if (columns.swap) choice(status,"Swap endpoints",()=>navigate(columns.swap));
      return;
    }
    const ranges=quickRanges(query);
    const range=ranges || /^(.+):([1-9]\d*)-([1-9]\d*)$/.exec(query);
    if (ranges) splitRange={query,unfinished,incomplete:partialEnd?.[1],start:ranges[2],end:ranges[3],ranges:ranges[4]};
    else if (range && Number.isSafeInteger(+range[3]) && +range[3]-range[2]>=256)
      splitRange={query,start:+range[2],end:+range[3]};
    if (!query) {
      showPlans();
      const scope = repository.value;
      recent = recentFiles(scope);
      status.textContent = recent.length ? "Recently opened files" : "";
      render(recent.map(item => {
        const option = [...repository.options].find(option => option.value === (item.repository || ""));
        return {...item,repositoryLabel:option?.dataset.repositoryLabel || option?.text || item.repositoryLabel};
      }));
      return;
    }
    timer = setTimeout(async () => {
      pending = ticket;
      status.textContent = "Searching…";
      try {
        const found = await search(columns?.path ?? (splitRange ? range[1] : query),repository.value);
        if (generation !== ticket || !dialog.open) return;
        line = columns?.line ?? found.line;
        column = columns?.column ?? found.column;
        endLine = columns?.endLine ?? found.endLine;
        endColumn=columns?.endColumn;
        const files = found.files || found.paths.map(path=>({path}));
        render(files,found.matchPath || query);
        status.textContent = found.truncated ? "Search limit reached. Try a more specific path." :
          !files.length ? "No matching files." : "";
        if (columns && files.length) setPreview(true);
        if (raw!==normalized && files.length) {
          status.textContent="Resolved location · "+normalized;
          setPreview(true);
        }
        if (found.unavailable?.length) status.textContent += " Unavailable: "+found.unavailable.join(", ")+".";
        if (files.length===2 && compare && !splitRange &&
            files[0].path.split("/").at(-1)===files[1].path.split("/").at(-1)) {
          choice(status,"Compare these matches",async()=>{
            const page=line && {startLine:line,endLine:endLine||line};
            const start=request=>{dialog.close(); compare(files,request,()=>open(raw));};
            if (!page) return start(page);
            try {
              const limits=await Promise.all(files.map(async f=>{
                try {
                  const end=page.endLine, data=await peek(f.path,f.repository,end,end);
                  return Math.min(end,data.lastLine ?? (data.text ? data.text.replace(/(?:\r\n|\n|\r)$/,"").split(/\r\n?|\n/).length:0));
                } catch (error) {
                  const total=error.message.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
                  if (!total) throw error;
                  return Number(total);
                }
              }));
              if (generation!==ticket || !dialog.open) return;
              if (limits.every(n=>n===page.endLine)) return start(page);
              const pair=limits.map(endLine=>({startLine:Math.min(page.startLine,endLine),endLine}));
              status.textContent=limits.map((n,i)=>n<page.endLine ? files[i].path+" ends at line "+n+". ":"").join("");
              if (limits.every(Boolean)) choice(status,"Compare "+pair.map(r=>r.startLine+"–"+r.endLine).join(" / "),()=>start(pair));
              choice(status,"Edit request",()=>input.focus());
            } catch (error) {if (generation===ticket) status.textContent=error.message;}
          });
        }
        if (!files.length && !found.truncated) {
          const path=query.replace(/:\d+[-\d,: ]*$/,"").replaceAll("\\","/");
          const slash=path.lastIndexOf("/");
          if (slash>=0 && !path.includes(":")) {
            const result=await search(path.slice(0,slash+1),repository.value);
            if (generation!==ticket || !dialog.open) return;
            for (const item of quickSpelling(path,result.files || result.paths.map(path=>({path})))) {
              const location=item.path+query.slice(path.length);
              choice(status,"Try "+location,()=>navigate(location));
            }
          }
        }
        if (acceptFirst && selected >= 0) choose(selected);
      } catch (error) {
        if (generation === ticket && dialog.open) {
          status.textContent = error.message.replace(/^Error invoking remote method 'codefactory:files': Error: /,"");
        }
      } finally { if (pending === ticket) pending = undefined; }
    },120);
  };
  repository.onchange = () => input.oninput();
  input.onkeydown = event => {
    const last = results.childElementCount-1;
    if (event.isComposing) return;
    if (event.key === "Enter") {
      if (selected >= 0) choose(selected);
      else acceptFirst = true;
    }
    else if (event.key === "ArrowDown" && last >= 0) select(Math.min(last,selected+1));
    else if (event.key === "ArrowUp" && last >= 0) select(Math.max(0,selected-1));
    else return;
    event.preventDefault();
  };
  dialog.addEventListener("close",() => { if (!dialog.open) {exclusions.clear();setPreview(false);reset();} });
  function open(name) {
    if (dialog.open || by("sideFindFile").disabled || document.querySelector("dialog[open]")) return;
    input.value=typeof name==="string" ? name : "";
    dialog.showModal();
    input.oninput();
    input.focus();
  }
  by("sideFindFile").onclick = open;
  document.addEventListener("keydown",event => {
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      open();
    }
  });
  return {
    open,
    covered,review,
    exactSpan(path,repository,revision,startLine,endLine,first,last,includeBreak) {
      return draft.find(({partial:p})=>p && p.path===path && (p.repository||"")===(repository||"") &&
        p.revision===revision && p.startLine===startLine && p.endLine===endLine &&
        p.first===first && p.last===last && p.includeBreak===includeBreak)?.id;
    },
    containedPartials(path,repository,revision,first,last) {
      return draft.filter(({partial:p})=>p && p.path===path && (p.repository||"")===(repository||"") &&
        p.revision===revision && p.startLine>=first && p.endLine<=last).map(item=>item.id);
    },
    overlap(path,repository,revision,first,last) {
      const covered=new Set(), ids=[];
      for (const {id,coverage:c} of draft) {
        if (!c || c.path!==path || (c.repository || "")!==(repository || "") || c.revision!==revision ||
            c.lines[0]>last || c.lines.at(-1)<first) continue;
        ids.push(id);
        c.lines.forEach(n=>covered.add(n));
      }
      if (!ids.length) return;
      return {ids,first:Math.min(first,...covered),last:Math.max(last,...covered),
        gaps:uncoveredLines({first,last},covered)};
    },
    attachments(items) {
      draft=items.map(item=>item.coverage ? {...item,excerpt:{...item.excerpt,...item.coverage}} : item);
    },
    get awaitingWorkspace() { return awaitingWorkspace; },
    changeScope(pending = false) {
      awaitingWorkspace = pending;
      if (!dialog.open) return;
      if (!pending && by("sideFindFile").disabled) dialog.close();
      else input.oninput();
    }
  };
}

if (typeof module!=="undefined") module.exports={excerptEstimateBytes,exactPositionList,csvRecordRanges,csvHeadings,csvLikelyData,quickCharacterBounds,csvDelimiter,csvRecords,combineAdjacent,quickLocation,quickRanges,quickColumns,uncoveredLines,quickSpelling,quickRelocation,quickVariantStart};
