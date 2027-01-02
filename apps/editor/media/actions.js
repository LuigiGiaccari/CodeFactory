// Bound the alignment table for long notes and imported instructions.
function changedWords(before,after) {
  const tokens=text=>text.match(/[\p{L}\p{M}\p{N}_]+|\s+|./gu) || [];
  const left=tokens(before), right=tokens(after);
  let i=0,j=0,m=left.length,n=right.length;
  while (i<m && j<n && left[i]===right[j]) {i++;j++;}
  while (m>i && n>j && left[m-1]===right[n-1]) {m--;n--;}
  const result=[{same:left.slice(0,i).join("")}];
  if ((m-i+1)*(n-j+1)<=500000) {
    const lengths=[];
    for (let x=m;x>=i;x--) {
      lengths[x]=new Uint32Array(n-j+1);
      const row=lengths[x], next=lengths[x+1];
      if (x<m) for(let y=n-1;y>=j;y--) row[y-j]=left[x]===right[y] ? next[y-j+1]+1 : Math.max(next[y-j],row[y-j+1]);
    }
    const offset=j;
    while (i<m && j<n) {
      const start=i, other=j;
      while (i<m && j<n && left[i]!==right[j]) {
        if (lengths[i+1][j-offset]>=lengths[i][j+1-offset]) i++;
        else j++;
      }
      if (i===m || j===n) { i=start;j=other;break; }
      if (i>start || j>other) result.push({old:left.slice(start,i).join(""),value:right.slice(other,j).join("")});
      const match=i;
      while (i<m && j<n && left[i]===right[j]) {i++;j++;}
      result.push({same:left.slice(match,i).join("")});
    }
  }
  if (i<m || j<n) result.push({old:left.slice(i,m).join(""),value:right.slice(j,n).join("")});
  if (m<left.length) result.push({same:left.slice(m).join("")});
  return result;
}

function compareSentences(container,before,after,labels) {
  const parts=changedWords(before,after);
  for (const [index,key] of ["old","value"].entries()) {
    const row=document.createElement("span"), label=document.createElement("strong");
    label.textContent=labels[index];
    for (const part of parts) {
      if (part.same) row.append(part.same);
      if (part[key]) {
        const node=document.createElement(index?"ins":"del");
        node.textContent=part[key];row.append(node);
      }
    }
    container.append(label,row);
  }
}

// Desktop menu buttons keep their icon when the label changes. Editor buttons use plain text.
function actionLabel(button) {
  const label=button.lastElementChild;
  return label?.matches(".action-label") ? label : button;
}

// Compare both edits with the same base. Adjacent line edits are independent,
// while insertions at the same boundary must be reviewed together.
function reconcilePlan(previous, draft, latest) {
  const lines=value=>value.replace(/\r\n?/g,"\n").split("\n"), base=lines(previous);
  function changes(text,side) {
    const next=lines(text), result=[];
    let i=0, j=0, m=base.length, n=next.length;
    while (i<m && j<n && base[i]===next[j]) {i++;j++;}
    while (m>i && n>j && base[m-1]===next[n-1]) {m--;n--;}
    if ((m-i+1)*(n-j+1)>500000) return [{start:i,end:m,rows:next.slice(j,n),side}];
    const lengths=[];
    for (let x=m;x>=i;x--) {
      const row=lengths[x]=new Uint32Array(n-j+1);
      if (x<m) for(let y=n-1;y>=j;y--) row[y-j]=base[x]===next[y] ?
        lengths[x+1][y-j+1]+1 : Math.max(lengths[x+1][y-j],row[y-j+1]);
    }
    const offset=j;
    while (i<m || j<n) {
      if (i<m && j<n && base[i]===next[j]) {i++;j++;continue;}
      const start=i, other=j;
      do {
        if (j===n || (i<m && lengths[i+1][j-offset]>=lengths[i][j+1-offset])) i++;
        else j++;
      } while ((i<m || j<n) && (i===m || j===n || base[i]!==next[j]));
      result.push({start,end:i,rows:next.slice(other,j),side});
    }
    return result;
  }
  const spans=[];
  for (const change of [...changes(draft,"mine"),...changes(latest,"disk")].sort((a,b)=>a.start-b.start||a.end-b.end)) {
    const {start,end}=change, last=spans.at(-1);
    if (!last || (last.end<=start && last.start!==start)) spans.push({start,end,changes:[change]});
    else {last.end=Math.max(last.end,end);last.changes.push(change);}
  }
  for(const span of spans) {
    for(const side of ["mine","disk"]) {
      let at=span.start;
      const rows=[];
      for(const change of span.changes.filter(c=>c.side===side)) {
        rows.push(...base.slice(at,change.start),...change.rows);
        at=change.end;
      }
      span[side]=rows.concat(base.slice(at,span.end));
    }
    const sides=new Set(span.changes.map(c=>c.side));
    if (sides.size===1 || JSON.stringify(span.mine)===JSON.stringify(span.disk)) span.use=span.changes[0].side;
  }
  // Equal-length replacements have an unambiguous per-line alignment.
  for (let i=spans.length-1;i>=0;i--) {
    const span=spans[i], n=span.end-span.start;
    if (!span.use && n>1 && n<=1000 && n===span.mine.length && n===span.disk.length) {
      spans.splice(i,1,...span.mine.map((mine,j)=>{
        const start=span.start+j, disk=span.disk[j];
        const use=mine===disk || disk===base[start]?"mine":mine===base[start]?"disk":undefined;
        return {start,end:start+1,mine:[mine],disk:[disk],use};
      }));
    }
  }
  for (const span of spans) span.conflict=!span.use;
  return {spans,merged(preview=false){
    let at=0;
    const result=[];
    for(const span of spans) {
      if (!span.use && !preview) return;
      span.line=result.length+span.start-at;
      result.push(...base.slice(at,span.start),...span[span.use || "mine"]);
      at=span.end;
    }
    return result.concat(base.slice(at)).join("\n");
  }};
}

function planTasks(text,sections=false) {
  let offset=0, fence="", section;
  const result=[];
  for(const row of text.split("\n")) {
    const mark=row.match(/^\s*(`{3,}|~{3,})/);
    if (mark && !fence) fence=mark[1];
    else if (mark && mark[1].startsWith(fence) && !row.slice(mark[0].length).trim()) fence="";
    else if (!fence) {
      const hit=row.match(/^(\s*[-+*]\s+\[)([ xX])\]\s+(.*)$/);
      const heading=sections && row.match(/^ {0,3}#{1,6}\s+(.+)/);
      if (heading) section={title:heading[1],tasks:[]};
      if (hit) {
        const task={at:offset+hit[1].length,checked:hit[2]!==" ",title:hit[3]};
        if (section) {task.section=section;section.tasks.push(task.at);}
        result.push(task);
      }
    }
    offset+=row.length+1;
  }
  return result;
}

function planControls(by,post,readDraft,saveDraft) {
  const dialog=by("planDialog"), leave=by("planLeave"), status=by("planStatus");
  const edit=by("planEdit"), saved=by("planText"), save=by("savePlan");
  const documentView=window.createDesktopPlanReader?.(saved);
  // Keep the draft usable in this window if persistent storage is full or unavailable.
  const volatileDrafts=new Map();
  let key, conversationKey, pending, sequence=0;
  let review, difference=0, checklist=false, noteTicket, baseText;
  const conflicts=()=>review?.spans.some(span=>!span.use);
  const dirty=()=>!!conflicts() || ((!edit.hidden || checklist) && edit.value!==saved.textContent.replace(/\r\n?/g,"\n"));
  const button=(label,action)=>{
    const node=document.createElement("button");
    node.textContent=label;node.type="button";node.onclick=action;
    return node;
  };
  let lastTask=0;
  const undoChecks=[], redoChecks=[];
  let previousMarkdown,resetCopy,reviewSource;
  function rebaseChecks(before,after) {
    // Adjust untouched marker offsets when Markdown is edited above a task.
    // Drop decisions for markers the author removed or replaced directly.
    if (before===undefined) {undoChecks.length=redoChecks.length=0;return;}
    let start=0, end=before.length, tail=after.length;
    while(start<end && before[start]===after[start]) start++;
    while(end>start && tail>start && before[end-1]===after[tail-1]) {end--;tail--;}
    const valid=new Set(planTasks(after).map(task=>task.at));
    for (const stack of [undoChecks,redoChecks]) {
      for(let i=stack.length-1;i>=0;i--) {
        const item=stack[i];
        if (item.at>=end) item.at+=tail-end;
        else if (item.at>=start) {stack.splice(i,1);continue;}
        if (!valid.has(item.at)) stack.splice(i,1);
      }
    }
  }
  function renderChecklist() {
    const list=by("planChecklist"), tasks=planTasks(edit.value,true);
    list.replaceChildren();
    const update=()=>{
      for (const {section} of tasks) {
        if (!section?.label) continue;
        const done=section.tasks.filter(i=>edit.value[i]!==" ").length;
        section.label.textContent=section.title+" · "+done+" of "+section.tasks.length;
      }
      undo.disabled=!undoChecks.length;
      redo.disabled=!redoChecks.length;
      const count=planTasks(edit.value).filter(item=>item.checked).length;
      summary.textContent=count+" of "+tasks.length+" complete"+(dirty()?" · Unsaved":"");
    };
    const summary=document.createElement("strong");
    function move(from,to) {
      const item=from.pop();
      lastTask=item.at;
      to.push({at:lastTask,mark:edit.value[lastTask]});
      edit.value=edit.value.slice(0,lastTask)+item.mark+edit.value.slice(lastTask+1);
      edit.oninput();renderChecklist();
      by("planChecklist").querySelectorAll("input")[tasks.findIndex(t=>t.at===lastTask)]?.focus();
    }
    const undo=button("Undo last check",()=>move(undoChecks,redoChecks));
    const redo=button("Redo check",()=>move(redoChecks,undoChecks));
    list.append(summary,undo,redo);
    if (resetCopy) list.append(button("Undo reset · "+resetCopy.summary,()=>{
      edit.value=resetCopy.text;
      undoChecks.splice(0,undoChecks.length,...resetCopy.undo);
      redoChecks.splice(0,redoChecks.length,...resetCopy.redo);
      lastTask=resetCopy.lastTask;
      resetCopy=undefined;edit.oninput();renderChecklist();
    }));
    for (const task of tasks) {
      if (task.section && !task.section.label) {
        task.section.label=document.createElement("h4");
        list.append(task.section.label);
      }
      const row=document.createElement("label"), box=document.createElement("input");
      box.type="checkbox";box.checked=task.checked;
      box.onchange=()=>{
        lastTask=task.at;
        undoChecks.push({at:lastTask,mark:edit.value[lastTask]});
        redoChecks.length=0;
        edit.value=edit.value.slice(0,task.at)+(box.checked?"x":" ")+edit.value.slice(task.at+1);
        edit.oninput();update();
      };
      row.append(box," "+task.title); list.append(row);
    }
    update();
    list.append(button("Reset all edits",()=>{
      if (!dirty()) return;
      const before=saved.textContent.replace(/\r\n?/g,"\n").split("\n"), after=edit.value.split("\n");
      const affected=Array.from({length:Math.max(before.length,after.length)},(_,i)=>i).filter(i=>before[i]!==after[i]);
      const count=affected.filter(i=>/^\s*[-+*]\s+\[[ xX]\]/.test(after[i] || before[i])).length;
      const snapshot={text:edit.value,lastTask,undo:undoChecks.slice(),redo:redoChecks.slice(),
        summary:count+" task lines · "+(affected.length-count)+" other lines"};
      undoChecks.length=redoChecks.length=lastTask=0;edit.value=saved.textContent;edit.oninput();
      resetCopy=snapshot;renderChecklist();
    }),
      button("Edit Markdown",()=>{previousMarkdown=edit.value;setEditing(true);edit.focus();edit.setSelectionRange(lastTask,lastTask);}));
  }
  by("planCheck").onclick=()=>{
    if (edit.hidden) edit.value=saved.textContent;
    else lastTask=edit.selectionStart;
    const tasks=planTasks(edit.value);
    const index=Math.max(0,tasks.findLastIndex(task=>task.at<=lastTask));
    lastTask=tasks[index]?.at || 0;
    setEditing(true,false,true);
    renderChecklist();
    by("planChecklist").querySelectorAll("input")[index]?.focus();
  };
  let companions, stale=false;
  function updateNotes() {
    const notes=by("planNotes"), markup=saved.textContent.replace(/\r\n?/g,"\n");
    const article=documentView && by("planDocument");
    notes.replaceChildren();
    const matches=[...markup.matchAll(/\[([^\]\n]+)\]\(plan\/([^)\n]*)\)/gi)];
    function link(match) {
      const [,label,name]=match;
      const valid=/^[^./\\:][^/\\:]*\.m(?:d|arkdown)$/i.test(name) && name.toLowerCase()!=="plan.md";
      if(!valid) {
        const warning=document.createElement("span");
        warning.className="plan-unavailable";
        warning.textContent=label+" (unavailable · use a Markdown file in the plan folder)";
        return warning;
      }
      const repair=()=>{
        by("planNoteDialog").close();by("editPlan").onclick();
        const start=match.index+match[0].lastIndexOf(name);
        edit.setSelectionRange(start,start+name.length);edit.focus();
      };
      const missing=companions && !companions.has(name);
      const control=button(missing?label+" · Missing · Edit link":"Open "+label,missing?repair:()=>{
        by("planNoteTitle").textContent=label+" · "+name;
        by("planEditLink").hidden=true;
        by("planEditLink").onclick=repair;
        by("planNoteText").textContent="Loading…";
        by("planNoteDialog").showModal();
        noteTicket="plan-note-"+(++sequence);
        post("readPlan",{ticket:noteTicket,companion:name,conversationKey});
      });
      control.className="plan-link";control.title=name;
      return control;
    }
    // Render only literal references in ordinary prose. Leave code and HTML alone.
    if(article) {
      const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT), nodes=[];
      while(walker.nextNode()) if(!walker.currentNode.parentElement.closest("code,pre,button,a")) nodes.push(walker.currentNode);
      for(const node of nodes) {
        let start=0;
        const fragment=document.createDocumentFragment();
        for(const m of node.data.matchAll(/\[([^\]\n]+)\]\(plan\/([^)\n]*)\)/gi)) {
          const index=matches.findIndex(x=>x[0]===m[0]);
          if(index<0) continue;
          fragment.append(node.data.slice(start,m.index),link(matches.splice(index,1)[0]));
          start=m.index+m[0].length;
        }
        if(start) {fragment.append(node.data.slice(start));node.replaceWith(fragment);}
      }
    } else for(const match of matches) notes.append(link(match));
    notes.hidden=!notes.childElementCount;
  }
  function persistReview() {
    if (!reviewSource || !conflicts()) return;
    const choices=review.spans.filter(span=>span.conflict && span.use)
      .map(({start,end,mine,disk,use})=>({start,end,mine,disk,use}));
    store({...reviewSource,choices,difference});
  }
  let manualUndo;
  function showDifference(index) {
    const spans=review.spans;
    difference=(index+spans.length)%spans.length;
    persistReview();
    const span=spans[difference];
    by("planBase").querySelector("pre").textContent=reviewSource.previousText.replace(/\r\n?/g,"\n")
      .split("\n").slice(span.start,span.end).join("\n") || "(empty)";
    by("planDifference").textContent="Change "+(difference+1)+" of "+spans.length+" · Original line "+(span.start+1);
    by("planPrev").disabled=by("planNext").disabled=spans.length<2;
    const jump=by("planJump");
    jump.replaceChildren(...spans.map((part,i)=>new Option("Line "+(part.start+1)+" · "+
      (part.manual?"Edited":!part.use?"Unresolved":part.use==="mine"?"Mine":"Saved"),i)));
    jump.selectedIndex=difference;
    by("planUndecided").hidden=!spans.some(part=>!part.use);
    const undo=manualUndo?.span===span;
    by("planRevisit").hidden=!span.manual && !undo;
    by("planReviewManual").hidden=!span.manual || span.ambiguous;
    by("planResetLine").hidden=true;
    by("planUndoLine").hidden=!undo;
    by("planChoice").hidden=!span.conflict;
    if (span.manual) by("planDifference").textContent+=" · Manually edited";
    by("planDisk").disabled=by("planMine").disabled=!!span.manual;
    by("planDifference").textContent+=span.conflict && !span.manual ? (span.use?" · Will save "+(span.use==="mine"?"my change":"saved change"):" · Choose one") : "";
    for(const id of ["planMine","planDisk"]) by(id).setAttribute("aria-pressed",String(!span.manual && span.use===(id==="planMine"?"mine":"disk")));
    const lines=by("planLines");
    lines.replaceChildren();
    for (const [side,title,tag] of [["disk","Latest saved","del"],["mine","My draft","ins"]]) {
      const value=document.createElement(span.manual?"span":span.conflict?(span.use?(span.use===side?"ins":"del"):"span"):tag), label=document.createElement("strong");
      label.textContent=title+(!span.manual && span.use===side?" · Kept":"");
      value.textContent=span[side].join("\n") || "(empty)";
      lines.append(label,value);
    }
    if (span.manual) {
      const current=document.createElement("ins"), label=document.createElement("strong");
      label.textContent=span.ambiguous?"Current block · edit in draft":"Will save · manual edit";
      current.textContent=edit.value.split("\n").slice(span.from,span.to).join("\n") || "(empty)";
      lines.append(label,current);
    }
    if (edit.hidden || conflicts()) return;
    const pos=edit.value.split("\n").slice(0,span.start).join("\n").length;
    const lineHeight=parseFloat(getComputedStyle(edit).lineHeight)||20;
    edit.scrollTop=edit.value.slice(0,pos).split("\n").length*lineHeight-edit.clientHeight/2;
  }
  function resolve(side) {
    manualUndo=undefined;
    const change=review.spans[difference], prior=change.use;
    const original=review.merged();
    if (change.manual) return;
    change.use=side;
    if (original!==undefined && original!==edit.value) {
      // Reapply just this decision on top of later, independent author edits.
      const revised=reconcilePlan(original,edit.value,review.merged()).merged();
      if (revised===undefined) {
        change.use=prior;change.manual=true;showDifference(difference);
        status.textContent="Manual edits overlap this choice. Edit these lines in the draft.";
        return;
      }
      edit.value=revised;
      edit.oninput();showDifference(difference);edit.focus();return;
    }
    const next=review.spans.findIndex(span=>!span.use);
    edit.value=review.merged(true);
    if (next>=0) {
      status.textContent="Preview includes your draft for undecided lines. Choose each change before saving.";
      showDifference(next);return;
    }
    edit.value=review.merged();
    baseText=saved.textContent;
    edit.oninput();showDifference(difference);edit.focus();
  }
  by("planMine").onclick=()=>resolve("mine");
  by("planDisk").onclick=()=>resolve("disk");
  by("planNext").onclick=()=>showDifference(difference+1);
  by("planPrev").onclick=()=>showDifference(difference-1);
  by("planJump").onchange=e=>showDifference(Number(e.target.value));
  by("planUndecided").onclick=()=>{
    const spans=review.spans;
    for(let i=1;i<=spans.length;i++)
      if(!spans[(difference+i)%spans.length].use) return showDifference(difference+i);
  };
  by("planReviewManual").onclick=()=>{
    const span=review.spans[difference];
    by("planReviewManual").hidden=true;
    const reset=by("planResetLine");
    reset.hidden=false;
    reset.textContent=span.use==="mine"?"Replace manual text with My draft":"Replace manual text with Latest saved";
    reset.focus();
  };
  by("planResetLine").onclick=()=>{
    const span=review.spans[difference];
    if (!span.manual || span.ambiguous) return;
    manualUndo={span,text:edit.value};
    const lines=edit.value.split("\n");
    lines.splice(span.from,span.to-span.from,...span[span.use]);
    edit.value=lines.join("\n");
    edit.oninput();
  };
  by("planUndoLine").onclick=()=>{
    if (!manualUndo) return;
    edit.value=manualUndo.text;
    manualUndo=undefined;edit.oninput();
  };
  function store(draft) {
    try {
      saveDraft(key,draft?JSON.stringify(draft):"");
      volatileDrafts.delete(key);
    } catch {
      volatileDrafts.set(key,draft);
    }
  }
  function restore() {
    if (volatileDrafts.has(key)) return volatileDrafts.get(key);
    try {
      const draft=JSON.parse(readDraft(key) || "null");
      if (typeof draft?.text==="string" && typeof draft.previousText==="string") return draft;
    } catch { /* An unreadable recovery copy must not block opening the saved plan. */ }
  }
  function buttons() {
    save.disabled=by("planSaveClose").disabled=!!pending || stale || conflicts() || !dirty() || !edit.value.trim();
    edit.readOnly=!!conflicts() || !!pending;
    by("reloadPlan").disabled=by("closePlan").disabled=!!pending;
    by("planChecklist").inert=by("planComparison").inert=!!pending;
  }
  function setEditing(editing,compare=false,tasks=false) {
    checklist=tasks;
    if (!compare) review=undefined;
    by("planOriginal").hidden=editing?!compare:!!documentView;
    by("planOriginal").open=!editing;
    by("planOriginal").querySelector("summary").hidden=!editing;
    by("planCheck").hidden=compare || tasks || !planTasks(editing?edit.value:saved.textContent).length;
    by("planChecklist").hidden=!tasks;
    by("planComparison").hidden=!compare;
    by("planNotes").hidden=true;

    save.hidden=!editing;edit.hidden=!editing || tasks;
    by("editPlan").hidden=editing;
    saved.hidden=editing ? !compare : !!documentView;
    if (documentView) documentView(!editing);
    if (!editing) updateNotes();
    by("planSavedLabel").hidden=!compare;
    by("reloadPlan").hidden=true;
    buttons();
  }
  function request(action,closeAfter=false) {
    if (pending || (action==="savePlan" && conflicts())) return;
    pending={ticket:"plan-"+(++sequence),action,closeAfter};
    buttons();
    status.textContent=action==="savePlan"?"Saving plan…":"Loading plan…";
    post(action,{ticket:pending.ticket,conversationKey,
      ...(action==="savePlan" && {text:edit.value,previousText:saved.textContent})});
  }
  function close() {
    if (pending) return;
    if (dirty()) {
      const changed=review?.spans || [], pendingLines=changed.filter(x=>!x.use).length;
      const cursor=edit.value.slice(0,edit.selectionStart).split("\n").length;
      const summary=changed.map(x=>"Line "+(x.start+1)+" · "+(x.manual?"edited":!x.use?"unresolved":x.use==="mine"?"mine":"saved"));
      by("planLeaveSummary").textContent=(checklist?"Checklist edits":"Editing line "+cursor)+
        (changed.length?" · "+pendingLines+" unresolved. "+summary.join(", "):"");
      leave.showModal();
    }
    else dialog.close();
  }
  by("showPlan").onclick=by("reloadPlan").onclick=()=>request("readPlan");
  by("editPlan").onclick=()=>{
    edit.value=baseText=saved.textContent;
    setEditing(true);
    status.textContent="";
    edit.focus();
  };
  edit.oninput=event=>{
    resetCopy=undefined;
    if (event) rebaseChecks(previousMarkdown,edit.value);
    previousMarkdown=edit.value;
    if (!checklist && !review) by("planCheck").hidden=!planTasks(edit.value).length;
    if (event) manualUndo=undefined;
    if (review && !conflicts()) {
      const original=review.merged();
      const edits=original===edit.value?[]:reconcilePlan(original,edit.value,original).spans;
      // Track the current line bounds. Never replace part of an ambiguous multi-line rewrite.
      for (const span of review.spans) {
        const start=span.line,end=start+span[span.use].length;
        span.manual=span.ambiguous=false;
        span.from=start;span.to=end;
        for(const part of edits) {
          const delta=part.mine.length-(part.end-part.start);
          if (part.end<=start) {span.from+=delta;span.to+=delta;continue;}
          if (part.start>=end) break;
          span.manual=true;
          span.to+=delta;
          if (part.mine.length===part.end-part.start) continue;
          if (part.start<start || part.end>end) {
            span.ambiguous=true;
            span.from-=Math.max(0,start-part.start);
            span.to+=Math.max(0,part.end-end);
          }
        }
      }
      showDifference(difference);
    }
    store(dirty()?{text:edit.value,previousText:baseText}:null);
    buttons();
    status.textContent=!dirty()?"":volatileDrafts.has(key)?"Unsaved changes. Save before reloading or closing the window.":"Unsaved changes.";
  };
  save.onclick=()=>request("savePlan");
  by("closePlan").onclick=close;
  dialog.oncancel=event=>{event.preventDefault();close();};
  by("planKeep").onclick=()=>leave.close();
  leave.onclose=()=>{if (dialog.open && !edit.hidden) edit.focus();};
  by("planDiscard").onclick=()=>{store(null);leave.close();dialog.close();};
  by("planSaveClose").onclick=()=>{leave.close();request("savePlan",true);};
  return message=>{
    if (message.type==="deletedChatDraft") volatileDrafts.delete(message.draftKey+".plan");
    if (message.type==="clear" || (message.type==="location" && key!==message.draftKey+".plan")) {
      leave.close();
      dialog.close();
      by("planNoteDialog").close();noteTicket=undefined;
      pending=undefined;
      conversationKey=undefined;
      key=message.type==="location"?message.draftKey+".plan":undefined;
    }
    if (message.type==="location" || message.type==="ready" || message.type==="running")
      conversationKey=message.conversationKey;
    if (message.type!=="plan" && !(message.type==="error" && String(message.ticket).startsWith("plan-"))) return false;
    if (noteTicket && message.ticket===noteTicket) {
      by("planEditLink").hidden=message.type!=="error";
      by("planNoteText").textContent=message.type==="error"?"Note unavailable. Check the filename in this plan.":message.text;
      return true;
    }
    if (!pending || message.ticket!==pending.ticket) return true;
    const {action,closeAfter}=pending;
    pending=undefined;
    buttons();
    if (message.type==="error") {
      (dialog.open?status:by("status")).textContent=message.message;
      if (action==="savePlan") {
        const reload=by("reloadPlan");
        reload.hidden=false;
        if(/plan changed since/i.test(message.message)) {
          stale=true;buttons();save.hidden=true;reload.focus();
          status.textContent="Comparison out of date. Review the latest saved plan before saving.";
        }
      }
      return true;
    }
    previousMarkdown=resetCopy=reviewSource=manualUndo=undefined;
    lastTask=undoChecks.length=redoChecks.length=0;
    stale=false;
    companions=Array.isArray(message.companions)?new Set(message.companions):undefined;
    saved.textContent=baseText=message.text;
    if (action==="savePlan") store(null);
    const draft=restore();
    if (draft && (draft.choices || draft.text!==message.text.replace(/\r\n?/g,"\n"))) {
      const changed=draft.previousText.replace(/\r\n?/g,"\n")!==message.text.replace(/\r\n?/g,"\n");
      review=changed?reconcilePlan(draft.previousText,draft.text,message.text):undefined;
      if (review) {
        reviewSource={previousText:draft.previousText,text:draft.text};
        const choices=new Map((Array.isArray(draft.choices)?draft.choices:[]).map(item=>[item.start,item]));
        for (const span of review.spans) {
          const choice=choices.get(span.start);
          if (span.conflict && choice?.end===span.end && ["mine","disk"].includes(choice.use) &&
              JSON.stringify([choice.mine,choice.disk])===JSON.stringify([span.mine,span.disk])) span.use=choice.use;
        }
      }
      edit.value=review?.merged(true) ?? draft.text;
      previousMarkdown=edit.value;
      setEditing(true,changed);
      if (changed) {
        const first=review.spans.findIndex(span=>!span.use);
        const resume=Number.isInteger(draft.difference) && review.spans[draft.difference] && !review.spans[draft.difference].use;
        showDifference(resume?draft.difference:Math.max(0,first));
        if (first<0) edit.oninput();
        status.textContent=first<0?"Independent changes combined. Review before saving.":"Choose a version for each overlapping edit before saving.";
      } else status.textContent="Unsaved draft restored.";
    } else {
      if (draft) store(null);
      setEditing(false);
      status.textContent=action==="savePlan"?"Plan saved.":"";
    }
    if (closeAfter) dialog.close();
    else {
      if (!dialog.open) dialog.showModal();
      (edit.hidden?by("editPlan"):edit).focus();
    }
    return true;
  };
}

function projectLessonControls(by,post,owner) {
  const dialog=by("lessonDialog"), list=by("lessonList"), form=by("lessonForm");
  const target=by("lessonTarget"), symptom=by("lessonSymptom"), remedy=by("lessonRemedy");
  const status=by("lessonStatus");
  const query=by("lessonQuery"), confirm=by("lessonConfirm"), revisions=by("lessonRevision");
  let entries=[], editing, pending, sequence=0, preferred, closeAfter=false;
  const normalized=text=>text.trim().replace(/\s+/g," ");
  const signature=text=>normalized(text).toLowerCase().replace(/\b0x[\da-f]+\b|:\d+(?::\d+)?\b/g,"#");
  const duplicate=()=>!editing?.id && entries.find(item=>item.target===normalized(target.value) &&
    signature(item.symptom)===signature(symptom.value));
  const when=event=>new Date(event.at).toLocaleString();
  function filter() {
    by("lessonReveal").hidden=true;
    const term=query.value.trim().toLowerCase();
    const current=item=>[item.target,item.symptom,item.remedy].some(v=>v?.toLowerCase().includes(term));
    const matches=entries.filter(item=>current(item) || (by("lessonEarlier").checked &&
      item.evidence?.some(event=>event.remedy?.toLowerCase().includes(term))));
    list.replaceChildren(...matches.map(item=>new Option((current(item)?"":"Earlier remedy · ")+item.target+" · "+item.symptom,item.id)));
    if (matches.some(item=>item.id===preferred)) list.value=preferred;
    by("lessonCount").textContent=matches.length+" of "+entries.length+" checks";
    render();
  }
  query.oninput=by("lessonEarlier").onchange=filter;
  function compare() {
    const changes=by("lessonChanges");
    changes.hidden=revisions.value==="";
    changes.replaceChildren();
    if (changes.hidden) return;
    const lesson=selected(), prior=lesson.evidence[Number(revisions.value)];
    changes.title=prior.at;
    compareSentences(changes,prior.remedy,lesson.remedy || "",["Earlier remedy","Current remedy"]);
  }
  revisions.onchange=compare;
  function validate() {
    const found=duplicate();
    by("lessonLimit").textContent=remedy.value.length+" / 320 · Line breaks become spaces";
    by("lessonSubmit").textContent=found?"Update existing lesson":"Save confirmed remedy";
    const extra=remedy.value.slice(320);
    by("lessonSubmit").disabled=!!extra;
    by("lessonExcess").hidden=!extra;
    by("lessonExcess").textContent=extra ? "Remove "+extra.length+" characters · "+extra.slice(0,80)+(extra.length>80?"…":"") : "";
    const invalid=extra ? remedy : [target,symptom,remedy].find(input=>!input.value.trim());
    by("lessonWarning").textContent=extra ? "Shorten the remedy before saving." : invalid ? "Enter "+(invalid===target?"a target.":invalid===symptom?"the observed error.":"a confirmed remedy.") :
      found ? "Existing lesson · Current remedy · "+(found.remedy || "None recorded") : "";
    for (const input of [target,symptom,remedy]) input.setAttribute("aria-invalid",String(invalid===input));
    return invalid;
  }
  for (const input of [target,symptom,remedy]) input.oninput=validate;
  const selected=()=>entries.find(lesson=>lesson.id===list.value);
  function render() {
    const lesson=selected();
    const active=editing!==undefined;
    form.hidden=!active;
    by("lessonEarlier").disabled=query.disabled=active;
    list.disabled=active || !list.options.length;
    by("lessonNew").disabled=active;
    by("lessonEdit").disabled=by("lessonForget").disabled=active || !lesson;
    const info=by("lessonInfo");
    info.replaceChildren();
    info.title=lesson?.updatedAt || "";
    const text=lesson ? [lesson.remedy && "Current remedy · "+lesson.remedy,lesson.target,lesson.symptom,
      [lesson.status,lesson.platform,lesson.version].filter(Boolean).join(" · ")].filter(Boolean).join("\n") :
      entries.length?"No matching checks.":"No recorded lessons.";
    const term=query.value.trim(), index=text.toLowerCase().indexOf(term.toLowerCase());
    if (term && index>=0) {
      const match=document.createElement("mark");match.textContent=text.slice(index,index+term.length);
      info.append(text.slice(0,index),match,text.slice(index+term.length));
    } else info.textContent=text;
    const events=lesson?.evidence || [];
    const choices=events.flatMap((event,i)=>{
      if (!event.remedy || event.remedy===lesson.remedy) return [];
      const option=new Option(when(event)+" · "+event.remedy.slice(0,40),String(i));
      option.title=event.at;
      return [option];
    });
    revisions.replaceChildren(new Option("Earlier remedy…",""),...choices.reverse());
    if (term && index<0 && by("lessonEarlier").checked) {
      const earlier=events.findIndex(event=>event.remedy?.toLowerCase().includes(term.toLowerCase()));
      if (earlier>=0) revisions.value=String(earlier);
    }
    by("lessonCompare").hidden=!choices.length || active;
    by("lessonHistory").hidden=!events.length || active;
    compare();
    by("lessonEvidence").textContent=(lesson?.evidence || []).map(event=>[
      [event.kind,when(event),event.at,event.target].filter(Boolean).join(" · "),event.symptom,event.remedy,
      (event.paths || []).join(", "),[event.sessionId && "Conversation "+event.sessionId,
        event.turnId!==undefined && (/^\d+$/.test(event.turnId) ? "Starting message "+(Number(event.turnId)+1) : "Turn ID "+event.turnId)].filter(Boolean).join(" · "),
    ].filter(Boolean).join("\n")).join("\n\n");
  }
  function request(action,fields={}) {
    if (pending) return;
    pending="lesson-"+(++sequence);
    by("lessonFields").disabled=true;
    post(action,{...fields,ticket:pending,conversationKey:owner()});
  }
  function edit(lesson) {
    editing=lesson || {};
    target.value=lesson?.target ?? "";
    target.readOnly=target.hidden=!!lesson;
    by("lessonLocked").textContent=lesson?.target || "";
    by("lessonLocked").hidden=by("lessonDuplicate").hidden=!lesson;
    symptom.value=lesson?.symptom ?? "";
    remedy.value=lesson?.remedy ?? "";
    render();
    validate();
    (lesson?remedy:target).focus();
  }
  by("memoryLessons").onclick=()=>{
    preferred=undefined;query.value="";closeAfter=false;
    entries=[]; editing=undefined; list.replaceChildren(); render();
    status.textContent="Loading lessons…";
    dialog.showModal();
    request("lessonList");
  };
  list.onchange=()=>{preferred=list.value;render();};
  by("lessonNew").onclick=()=>edit();
  by("lessonCopy").onclick=()=>{
    editing={};
    target.readOnly=target.hidden=false;
    by("lessonLocked").hidden=by("lessonDuplicate").hidden=true;
    validate();target.focus();target.select();
  };
  by("lessonEdit").onclick=()=>edit(selected());
  function save(close=false) {
    const invalid=validate();
    if (invalid) {
      invalid.focus();
      by("lessonWarning").scrollIntoView({block:"nearest"});
      return;
    }
    const match=duplicate() || editing;
    closeAfter=close;
    request("lessonCorrect",{id:match.id,previousUpdatedAt:match.updatedAt,target:target.value,
      symptom:symptom.value,remedy:normalized(remedy.value)});
  }
  form.onsubmit=event=>{event.preventDefault();save();};
  function leave(close,forget) {
    if (pending) return;
    const dirty=editing && (target.value!==(editing.target || "") || symptom.value!==(editing.symptom || "") ||
      remedy.value!==(editing.remedy || ""));
    const discard=()=>{editing=undefined;render();if (close) dialog.close();};
    if (!dirty && !forget) return discard();
    by("lessonQuestion").textContent=forget?"Forget this lesson and its evidence?":"Save this correction?";
    by("lessonDetail").textContent=forget ? [forget.target,forget.symptom,forget.remedy,forget.evidence.length+" evidence records"].join("\n") : target.value;
    if (!forget) {
      const prior=duplicate() || editing;
      by("lessonDetail").textContent+='\n'+symptom.value+'\n\nCurrent · '+(prior.remedy || "None")+'\nProposed · '+remedy.value;
    }
    by("lessonCommit").disabled=!forget && remedy.value.length>320;
    by("lessonKeep").textContent=forget?"Cancel":"Keep editing";
    by("lessonKeep").onclick=()=>confirm.close();
    by("lessonDiscard").hidden=!!forget;
    by("lessonDiscard").onclick=()=>{confirm.close();discard();};
    by("lessonCommit").textContent=forget?"Forget lesson":duplicate()?"Update existing lesson":"Save";
    by("lessonCommit").onclick=()=>{
      confirm.close();
      if (forget) request("lessonForget",{id:forget.id,previousUpdatedAt:forget.updatedAt});
      else save(close);
    };
    confirm.showModal();
  }
  by("lessonForget").onclick=()=>leave(false,selected());
  by("lessonCancel").onclick=()=>leave(false);
  by("lessonClose").onclick=()=>leave(true);
  dialog.oncancel=event=>{event.preventDefault();leave(true);};
  dialog.onclose=()=>{pending=undefined;editing=undefined;entries=[];};
  return message=>{
    if (message.type==="location") by("memoryLessons").disabled=!message.hasWorkspace;
    if (message.type==="clear") {confirm.close();dialog.close();}
    if (!pending || message.ticket!==pending || !["projectLessons","error"].includes(message.type)) return false;
    pending=undefined;
    by("lessonFields").disabled=false;
    status.textContent=message.type==="error"?message.message:"";
    if (message.type==="error") {closeAfter=false;status.scrollIntoView({block:"nearest"});return true;}
    by("lessonProject").textContent="Current folder · "+(message.folder || "");
    entries=message.entries;
    const savedEdit=!!editing;
    editing=undefined;
    preferred=message.selected;
    filter();
    if (savedEdit && preferred && list.value!==preferred) {
      status.textContent="Saved. This check is outside the current filter.";
      by("lessonReveal").hidden=false;
      by("lessonReveal").onclick=()=>{query.value="";preferred=message.selected;filter();status.textContent="";list.focus();};
    }
    if (closeAfter) dialog.close();
    return true;
  };
}

// Drafts live for one open Memory dialog. Each existing note keeps the text it
// was based on so the engine can reject a concurrent edit by another window.
function memoryControls(by,post) {
  const browser=window.createDesktopMemoryBrowser?.(by,noteDescription);
  const dialog=by("memoryDialog"), leave=by("memoryLeave");
  const list=by("memoryList"), text=by("memoryText"), scope=by("memoryScope");
  const status=by("memoryStatus"), applyMode=by("memoryApplyMode");
  const scopeNames={user:"User",workspace:"Project · current folder",project:"Project · all folders"};
  const originFilter=browser && by("memoryOriginFilter");
  let projectName,folderName;
  let previewTicket;
  function compareNote() {
    const other=entries.get(by("noteCompare").value);
    const panel=by("notePair");
    panel.replaceChildren();
    if(!other) return;
    const left={text:text.value,scope:scope.value,applyMode:applyMode.value};
    for(const [item,peer] of [[left,other],[other,left]]) {
      const col=document.createElement("div"), heading=document.createElement("strong");
      heading.textContent=destination(item.scope)+" · "+(item.applyMode==="always"?"Always":"When relevant");
      col.append(heading);
      const lines=new Set(peer.text.split("\n"));
      for(const line of item.text.split("\n")) {
        const part=document.createElement(lines.has(line)?"span":"mark");
        part.textContent=line;
        col.append("\n",part);
      }
      panel.append(col);
    }
  }
  if(browser) {
    by("noteCompare").onchange=compareNote;
    by("noteTrial").oninput=()=>{previewTicket=undefined;by("noteMatches").replaceChildren();};
    by("testNote").onclick=()=>{
      by("noteMatches").textContent="Checking saved notes…";
      previewTicket="preview-"+(++sequence);
      post("memoryPreview",{prompt:by("noteTrial").value,model:by("models").value,ticket:previewTicket,conversationKey});
    };
  }

  const destination=name=>name==="project" ? "Project · "+(projectName || "all folders") :
    name==="workspace" ? "Folder · "+(folderName || "current folder") : browser ? "Personal · all projects" : "User · all projects";
  function showDestination() {
    const duplicate=browser && by("memoryDuplicate");
    if(duplicate) {
      duplicate.replaceChildren();
      const create=by("memorySameScope");
      if(create) {
        create.hidden=!entries.has(list.value);
        create.textContent=scope.value==="project"?"New in this project":scope.value==="workspace"?"New in this folder":"New personal note · all projects";
        create.onclick=()=>{
          const same=scope.value;
          by("memoryNew").click();
          if(!scope.disabled && [...scope.options].some(option=>option.value===same)) {
            scope.value=same;
            scope.dispatchEvent(new Event("change",{bubbles:true}));
            showDestination();
            text.focus();
          }
        };
      }
      // Prose similarity is advisory. Keep paths and code case sensitive.
      const prose=value=>value.trim().split(/(\s+)/).map(word=>/[\\/_.:(){}=]|[\x60]/.test(word.slice(0,-1)) || /[\\/\x60_]/.test(word) ?
        word : word.toLowerCase().replace(/[,.!?;]+$/g,"")).join("").replace(/\s+/g," ");
      const candidates=[...entries].filter(([id,note])=>id!==list.value && note.scope!==scope.value);
      const field=by("noteCompare"), old=field.value;
      field.replaceChildren(new Option("Choose a saved note…",""),...[...entries].filter(([id])=>id!==list.value)
        .map(([id,note])=>new Option(destination(note.scope)+" · "+note.text.slice(0,70),id)));
      field.value=old===list.value?"":old;
      compareNote();
      const opposites=new Map();
      for(const line of text.value.split("\n")) {
        const parts=/^(always|never)\s+(.+)$/i.exec(prose(line));
        if(parts) opposites.set(parts[2],parts[1]);
      }
      const conflict=candidates.find(([,note])=>note.text.split("\n").some(line=>{
        const parts=/^(always|never)\s+(.+)$/i.exec(prose(line));
        return parts && opposites.has(parts[2]) && opposites.get(parts[2])!==parts[1];
      }));
      const exact=candidates.find(([,note])=>note.text.trim()===text.value.trim());
      const match=text.value.trim() && (exact || candidates.find(([,note])=>prose(note.text)===prose(text.value)));
      duplicate.hidden=!match && !conflict;
      if(conflict) {
        const [id,note]=conflict;
        duplicate.append("Opposite instructions · "+destination(scope.value)+" and "+destination(note.scope)+". ",
          button("Review conflict",()=>{
            field.value=id;by("memoryTools").open=true;compareNote();field.focus();
          }),button("Draft scope exception",()=>{
            text.value+="\n"+(scope.value==="user"?"Exception for "+destination(note.scope)+" — follow its local instruction.":
              "This is an exception to the "+destination(note.scope)+" instruction for "+destination(scope.value)+".");
            updateDraft();text.focus();
          }));
      } else if(match) {
        const [id,note]=match;
        const saved=entries.get(list.value)?.text===text.value;
        const inspect=button("Inspect "+destination(note.scope),()=>{filterNotes(id,true);browser.choose(id);});
        const compare=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Compare both notes";
        compare.append(summary);
        for(const entry of [{scope:scope.value,text:text.value},note]) {
          const content=document.createElement("p");
          content.textContent=destination(entry.scope)+" · "+entry.text;
          compare.append(content);
        }
        duplicate.append((exact?"Same instruction":"Similar instruction")+(saved ?
          " saved in "+destination(scope.value)+" and "+destination(note.scope)+". " : " already saved. Save note keeps both. "),inspect,compare);
      }
    }
    if (!browser) return;
    const icon=by(scope.value==="user" ? "memoryPersonal" : "memoryProjectDraft").querySelector("svg").cloneNode(true);
    by("memoryDestination").replaceChildren(icon," ",destination(scope.value));
  }
  let conversationKey,settings;
  let location,viewId;
  const notices=by("memoryNotices");
  const receiptNotes=new Map();
  function button(label,action) {
    const control=document.createElement("button");
    control.type="button"; control.textContent=label; control.onclick=action;
    return control;
  }
  function renderNotices() {
    notices.replaceChildren();
    for (const note of receiptNotes.values()) {
      const row=document.createElement("div");
      const label=note.scope==="user" ? "Saved to global memory" : "Saved to project memory";
      row.append(label+" · "+note.text+" ",button("View",()=>openMemory(note.id)));
      row.append(button("Undo",()=>request("memoryRemove",note.id,
        {scope:note.scope,id:note.id,previousText:note.text,previousApplyMode:note.applyMode})));
      notices.append(row);
    }
    notices.hidden=!receiptNotes.size;
  }
  notices.hidden=true;
  const lessons=projectLessonControls(by,post,()=>conversationKey);
  const drafts=new Map();
  let saveQueue=[],recoveryKey;
  const discarded=[];
  const excluded=new Set();
  function showDiscardUndo() {
    const undo=by("memoryUndoDiscard"), pick=by("memoryRecovery");
    const rows=discarded.filter(row=>row.key===recoveryKey);
    pick.replaceChildren(...rows.map(({draft},i)=>new Option(destination(draft.scope)+" · "+draft.text.slice(0,55),i)));
    pick.hidden=rows.length<2;
    undo.hidden=!rows.length;
    undo.textContent="Undo discard ("+rows.length+")"+(rows.length===1?" · "+pick.options[0].text:"");
    undo.title=rows.length===1?rows[0].draft.text:"";
    undo.onclick=()=>{
      const row=rows[pick.selectedIndex];
      if (!row) return;
      if (drafts.has(row.id)) {status.textContent="Kept newer edits. Finish them before restoring this version.";return;}
      discarded.splice(discarded.indexOf(row),1);
      drafts.set(row.id,row.draft);excluded.delete(row.id);
      showDiscardUndo();rememberDrafts();
      filterNotes(row.id,true);browser.choose(row.id);
      status.textContent="Discard undone.";
    };
  }
  function rememberDrafts() {
    if (!browser || !recoveryKey) return;
    try {
      if (drafts.size) sessionStorage.setItem(recoveryKey,JSON.stringify([...drafts]));
      else sessionStorage.removeItem(recoveryKey);
    } catch { status.textContent="Keep this tab open. Note recovery is unavailable."; }
    showPending();
  }
  function showPending() {
    if (!browser) return;
    for (const id of excluded) if (!drafts.has(id)) excluded.delete(id);
    const pendingButton=by("memoryPending");
    const count=[...drafts.keys()].filter(id=>![...list.options].some(option=>option.value===id)).length;
    pendingButton.hidden=!drafts.size;
    pendingButton.textContent=drafts.size+" unsaved"+(count ? " · "+count+" hidden" : "")+" · Review";
    pendingButton.onclick=close;
  }
  function restoreDrafts(message) {
    recoveryKey="codefactory.noteEdits."+JSON.stringify([message.location, message.project,message.folder]);
    showDiscardUndo();
    try {
      const restored=JSON.parse(sessionStorage.getItem(recoveryKey) || "[]");
      for (const [id,draft] of restored) {
        if (typeof id!=="string" || typeof draft?.text!=="string") continue;
        drafts.set(id,draft);
      }
    } catch { status.textContent="Could not read the previous note edits."; }
  }
  function noteDifference(before,after) {
    const fragment=document.createDocumentFragment();
    for (const part of changedWords(before,after)) {
      if (part.same!=null) {
        const s=part.same;
        fragment.append(s.length>64 ? s.slice(0,24)+" … "+s.slice(-24) : s);
      } else {
        for (const [tag,value] of [["del",part.old],["ins",part.value]]) {
          if (!value) continue;
          const span=document.createElement(tag);
          span.textContent=value.length>100 ? value.slice(0,100)+"…" : value;
          fragment.append(span," ");
        }
      }
    }
    return fragment;
  }
  let entries=new Map(), sequence=0, pending, saveAndClose=false, preferredNote="";
  const query=by("memoryQuery"), filter=by("memoryFilter"), matches=by("memoryMatches");
  const noteFor=id=>entries.get(id);
  function memoryTerms() {
    const value=query.value.trim();
    if (!browser) return value ? [value] : [];
    return Array.from(new Set(Array.from(value.matchAll(/"([^"]+)"|([^\s"]+)/g),hit=>hit[1] || hit[2])));
  }
  function matchesNoteScope(id) {
    const note=drafts.get(id) ?? noteFor(id);
    return (!filter.value || note?.scope===filter.value) &&
      (!originFilter?.value || originFilter.value===(noteFor(id)?.origin ? "learned" : "manual"));
  }
  function noteDescription(id) {
    const note=noteFor(id);
    const body=drafts.get(id)?.text ?? note?.text ?? "";
    const terms=memoryTerms(), lower=body.toLowerCase();
    const term=terms.find(word=>lower.includes(word.toLowerCase())) || "";
    const match=term ? lower.indexOf(term.toLowerCase()) : -1;
    let start=Math.max(0,match-24);
    if (start && !/\s/.test(body[start-1])) {
      const gap=body.slice(start,match).search(/\s+/);
      if (gap>=0) start+=gap+1;
    }
    let snippet=(start?"…":"")+body.slice(start,Math.max(start+80,match+term.length));
    for (const word of terms) {
      if (snippet.toLowerCase().includes(word.toLowerCase())) continue;
      const at=lower.indexOf(word.toLowerCase());
      if (at>=0) snippet+=" … "+body.slice(at,at+word.length+10);
    }
    const noteScope=note?.scope ?? drafts.get(id)?.scope;
    const lines=body.trimStart().split(/\r?\n/);
    return {scope:browser && noteScope ? destination(noteScope) : scopeNames[noteScope] ?? noteScope,applyMode:drafts.get(id)?.applyMode ?? note?.applyMode,
      snippet,preview:term ? snippet : lines[0].slice(0,160),dirty:drafts.has(id),origin:note?.origin,
      terms,body,outside:!matchesNoteScope(id) || terms.some(term=>!lower.includes(term.toLowerCase())),
      excerpt:term ? "" : lines.slice(1).find(line=>line.trim())?.trim().slice(0,120)};
  }
  function optionLabel(id) {
    const {scope,snippet,dirty}=noteDescription(id);
    const label=noteFor(id) ? scope+" · "+snippet : id ? "Removed note" : "New note";
    return label+(dirty?" · Unsaved":"");
  }
  function filterNotes(preferred=preferredNote,pin=false) {
    const term=query.value.trim(), words=memoryTerms().map(word=>word.toLowerCase());
    const ids=[...new Set([...entries.keys(),...drafts.keys()])].filter(id=>{
      if (!id) return false;
      const note=drafts.get(id) ?? noteFor(id);
      return matchesNoteScope(id) && words.every(word=>note.text.toLowerCase().includes(word));
    });
    const active=!!(term || filter.value || originFilter?.value);
    list.replaceChildren(new Option(optionLabel(""),""),...ids.map(id=>new Option(optionLabel(id),id)));
    if (browser && document.activeElement===by("memoryInlineSearch") && !ids.length) pin=true;
    if (pin && browser && preferred && !ids.includes(preferred) && (entries.has(preferred) || drafts.has(preferred)))
      list.add(new Option(optionLabel(preferred),preferred));
    const firstResult=active || preferred===null ? ids[0] : "";
    list.value=ids.includes(preferred) || pin && preferred ? preferred : firstResult || "";
    matches.hidden=!active && (!browser || !!ids.length);
    matches.textContent=ids.length ? ids.length+" matching "+(ids.length===1?"note":"notes") : "No matching notes.";
    if (!active && !ids.length && browser) matches.textContent="No saved notes.";
    browser?.render();
    showSelected();
    showPending();
  }
  function showSelected() {
    const id=list.value;
    const value=drafts.get(id) || noteFor(id);
    text.value=value?.text ?? "";
    scope.value=value?.scope || filter.value || "user";
    applyMode.value=value?.applyMode ?? "relevant";
    showDestination();
    const origin=noteFor(id)?.origin, source=by("memoryOrigin");
    source.hidden=!origin;
    if (origin) {
      const crossFolder=browser && origin.location!==location;
      source.textContent=crossFolder ? "Open source in "+origin.folder+" · separate tab" : origin.kind+" · "+origin.folder+" · Source turn";
      updateSource(origin);
      source.onclick=()=>{
        if (crossFolder) {
          request("memorySource",id,{id,scope:noteFor(id).scope,location:origin.location});
          return;
        }
        dialog.close();
        by("chat").dispatchEvent(new CustomEvent("open-chat-citation",{detail:{sessionId:origin.sessionId,focusIndex:origin.index}}));
      };
    }
    scope.disabled=!!id;
    by("memorySave").disabled=!drafts.has(id) || !text.value.trim();
    by("memoryRemove").disabled=!id || drafts.has(id);
    status.textContent=drafts.has(id)?"Unsaved changes.":"";
    browser?.select();
    browser?.draft();
  }
  function updateSource(origin) {
    const source=by("memoryOrigin"), remote=origin.location!==location;
    source.disabled=remote ? !browser : drafts.size>0;
    source.title=remote ? (browser ? "Open the original conversation without leaving this note." :
      "Open Memory in the originating project folder to visit this turn") :
      drafts.size ? "Save or discard your unsaved edits before opening this turn." : "Open the conversation at this note’s source";
  }
  function updateDraft() {
    const id=list.value;
    preferredNote=id;
    const previousText=drafts.get(id)?.previousText ?? noteFor(id)?.text ?? "";
    const previousApplyMode=drafts.get(id)?.previousApplyMode ?? noteFor(id)?.applyMode ?? "relevant";
    const changedMode=id && applyMode.value!==previousApplyMode;
    if (text.value!==previousText || changedMode)
      drafts.set(id,{text:text.value,scope:scope.value,applyMode:applyMode.value,previousText,previousApplyMode});
    else drafts.delete(id);
    rememberDrafts();
    showDestination();
    if (noteFor(id)?.origin) updateSource(noteFor(id).origin);
    list.selectedOptions[0].text=optionLabel(id);
    by("memorySave").disabled=!drafts.has(id) || !text.value.trim();
    by("memoryRemove").disabled=!id || drafts.has(id);
    status.textContent=drafts.has(id)?"Unsaved changes.":"";
    browser?.draft();
  }
  function request(action,id,fields={}) {
    if (pending) return;
    pending={action,id,ticket:"memory-"+(++sequence),newScope:by("memory").dataset?.newScope};
    by("memoryFields").disabled=true;
    by("closeMemory").disabled=action!=="memory";
    post(action,{...fields,ticket:pending.ticket,conversationKey});
  }
  function save(id) {
    const draft=drafts.get(id);
    // Save-all may include a note hidden by the current search.
    if (![...list.options].some(option=>option.value===id)) {
      if (!browser) query.value=filter.value="";
      filterNotes(id,!!browser);
    }
    list.value=id;
    showSelected();
    request("memorySave",id,{id:id||undefined,...draft});
  }
  const invalidNote=({text})=>!text.trim() || text.length>8000 || text.includes("\0");
  const savedBatch=[];
  function close() {
    if (pending && pending.action!=="memory") return;
    if (!drafts.size) {
      pending=undefined;
      dialog.close();
      return;
    }
    const n=drafts.size;
    by("memoryLeaveSummary").textContent=n+(n===1?" note has":" notes have")+" unsaved changes.";
    if (browser) {
      const review=by("memoryDraftReview");
      review.replaceChildren();
      const updateCount=()=>{
        const chosen=[...review.querySelectorAll("input:checked")];
        const count=chosen.length,valid=chosen.filter(x=>!invalidNote(drafts.get(x.value))).length;
        by("memorySaveAll").disabled=!valid;
        by("memorySaveAll").textContent=valid<count ? "Save valid ("+valid+")" : count===drafts.size ? "Save" : "Save selected ("+count+")";
        by("memoryDiscard").disabled=!count;
        by("memoryDiscard").textContent=count===drafts.size ? "Discard all ("+count+")" : "Discard selected ("+count+")";
        by("memoryDiscardAll").hidden=count===drafts.size;
        by("memoryDiscardAll").textContent="Discard all ("+drafts.size+")";
        const one=by("memorySingle");
        one.hidden=drafts.size!==1 || count!==0 || invalidNote(drafts.values().next().value);
        if (!one.hidden) {
          one.textContent="Save this note · "+destination(drafts.values().next().value.scope);
          one.onclick=()=>{
            review.querySelector("input").click();
            by("memorySaveAll").click();
          };
        }
      };
      for (const [id,draft] of drafts) {
        const hidden=![...list.options].some(option=>option.value===id);
        const row=document.createElement("button");
        row.type="button";
        const mode=value=>value==="always" ? "Always" : "When relevant";
        const change=draft.previousApplyMode!==draft.applyMode ? mode(draft.previousApplyMode)+" → "+mode(draft.applyMode) : "";
        const invalid=invalidNote(draft);
        const label=draft.previousText.trim().slice(0,55) || "New note";
        row.textContent=[invalid && "Fix note · Enter 1–8,000 characters",destination(draft.scope),hidden && "Outside filter",
          change,draft.previousText===draft.text && label].filter(Boolean).join(" · ");
        if (draft.previousText!==draft.text) {
          const result=document.createElement("span");
          if(n===1 && draft.previousText) {
            const prior=document.createElement("span");
            prior.className="memory-result";
            prior.textContent="Before · "+draft.previousText.slice(0,150)+(draft.previousText.length>150?"…":"");
            row.append(prior);
          }
          result.className="memory-result";
          result.textContent=(n===1 && draft.previousText?"After · ":"")+draft.text;
          row.append(result);
        }
        if (invalid) row.setAttribute("aria-invalid","true");
        row.onclick=()=>{
          leave.close();
          filterNotes(id,true);
          browser.choose(id);
        };
        const pair=document.createElement("div"),pick=document.createElement("input");
        pair.className="memory-choice";
        pick.type="checkbox";pick.checked=!excluded.has(id);pick.value=id;
        pick.setAttribute("aria-label","Save "+label);
        pick.onchange=()=>{if (pick.checked) excluded.delete(id); else excluded.add(id);updateCount();};
        pair.append(pick,row);review.append(pair);
        if(draft.previousText && draft.previousText!==draft.text) {
          const now=draft.text.split("\n");
          draft.previousText.split("\n").forEach((line,i)=>{
            if(!line.trim() || now.includes(line)) return;
            const restore=button("Restore line "+(i+1)+" · "+line.slice(0,80),()=>{
              const updated=[...now];
              updated.splice(i,0,line);
              row.click();
              text.value=updated.join("\n");
              updateDraft();text.focus();
            });
            restore.className="restore-note-line";
            review.append(restore);
          });
        }
        if(change) {
          const timing=document.createElement("small");
          timing.textContent=destination(draft.scope)+" · From the next turn after saving, "+
            (draft.applyMode==="always"?"include this note on every turn.":"include this note only when relevant.");
          review.append(timing);
        }
        if (invalid && draft.previousText) review.append(button("Restore text",()=>{
          row.click();
          text.value=draft.previousText;
          updateDraft();
        }));
        const words=document.createElement("div"), details=document.createElement("details");
        if (draft.previousText!==draft.text) {
          const title=document.createElement("summary");
          title.textContent="Compare words";
          words.append(noteDifference(draft.previousText,draft.text));
          details.append(title,words);review.append(details);
        }
        const changes=[...words.querySelectorAll("ins,del:not(:has(+ ins))")];
        if (changes.length>1) {
          let current=-1;
          const nav=document.createElement("div");
          const counter=document.createElement("span");
          const move=step=>{
            current=current<0 && step<0 ? changes.length-1 : (current+step+changes.length)%changes.length;
            for (const [n,el] of changes.entries()) el.classList.toggle("current-change",current===n);
            changes[current].scrollIntoView({block:"nearest"});
            counter.textContent=" "+(current+1)+" of "+changes.length;
          };
          counter.textContent=" "+changes.length+" changes";
          nav.append(button("Previous change",()=>move(-1)),button("Next change",()=>move(1)),counter);
          details.append(nav);
        }
        if (draft.previousText!==draft.text) {
          const detail=document.createElement("details"),caption=document.createElement("summary");
          caption.textContent="Full change";
          detail.append(caption,"Before\n"+draft.previousText+"\nAfter\n"+draft.text);
          review.append(detail);
        }
      }
      updateCount();
    }
    leave.showModal();
    if (browser) by("memoryDraftReview").querySelector('[aria-invalid="true"]')?.focus();
  }
  function openMemory(id) {
    if (pending) return;
    viewId=id;
    excluded.clear();
    drafts.clear();
    entries.clear();
    preferredNote="";
    query.value=filter.value="";
    if (browser) {
      originFilter.value="";
      by("memoryRemoval").hidden=true;
    }
    by("memoryGuide").textContent="";
    by("memoryApp").open=false;
    matches.hidden=true;
    list.replaceChildren(new Option("New note",""));
    browser?.render();
    browser?.browse(false);
    showSelected();
    status.textContent="Loading notes…";
    dialog.showModal();
    request("memory","");
  }
  by("memory").onclick=()=>openMemory(by("memory").dataset?.editId);
  text.oninput=scope.onchange=applyMode.onchange=updateDraft;
  list.onchange=()=>{preferredNote=list.value;showSelected();};
  query.oninput=()=>filterNotes();
  function filterKeepingEdit() {
    const id=list.value, {selectionStart,selectionEnd}=text;
    if(browser && drafts.has(id)) {
      filterNotes(id,true);
      text.setSelectionRange(selectionStart,selectionEnd);
      if(originFilter.value && originFilter.value!==(noteFor(id)?.origin?"learned":"manual"))
        status.textContent="Unsaved note outside the origin filter. Editing stays here.";
      else if(filter.value && filter.value!==scope.value)
        status.textContent="Unsaved note outside the scope filter. Editing stays here.";
    } else filterNotes();
  }
  filter.onchange=filterKeepingEdit;
  if (browser) originFilter.onchange=filterKeepingEdit;
  by("memoryEnabled").onchange=()=>request("memorySetting",list.value,{enabled:by("memoryEnabled").checked});
  by("memoryLearning").onchange=()=>request("memorySetting",list.value,{learnFromProjectErrors:by("memoryLearning").checked});
  by("memoryTurnLearning").onchange=()=>request("memorySetting",list.value,{learnFromTurns:by("memoryTurnLearning").checked});
  by("memoryOpenFile").onclick=()=>request("memoryOpenFile",list.value,{scope:scope.value});
  by("memorySave").onclick=()=>save(list.value);
  by("memoryRemove").onclick=()=>{
    const note=noteFor(list.value);
    request("memoryRemove",note.id,{scope:note.scope,id:note.id,previousText:note.text,previousApplyMode:note.applyMode ?? "relevant"});
  };
  by("closeMemory").onclick=close;
  dialog.oncancel=event=>{event.preventDefault();close();};
  by("memoryKeep").onclick=()=>leave.close();
  function discardNotes(all) {
    const rows=[...drafts].filter(([id])=>all || !excluded.has(id));
    if (browser) {
      discarded.unshift(...rows.map(([id,draft])=>({key:recoveryKey,id,draft})));
      discarded.splice(16);
      showDiscardUndo();
    }
    for (const [id] of rows) drafts.delete(id);
    rememberDrafts();
    leave.close();
    if (!drafts.size) return close();
    const next=drafts.keys().next().value;
    filterNotes(next,true);
    browser.choose(next);
    status.textContent="Discarded "+rows.length+(rows.length===1 ? " edit. " : " edits. ")+drafts.size+" still unsaved.";
  }
  by("memoryDiscard").onclick=()=>discardNotes(false);
  if (browser) {
    const confirm=by("memoryConfirmDiscard");
    by("memoryDiscardAll").onclick=()=>{
      const count=[...drafts.keys()].filter(id=>excluded.has(id)).length;
      by("memoryUnchecked").textContent="This will also discard "+count+" unchecked "+(count===1?"edit.":"edits.");
      confirm.showModal();
    };
    by("memoryCancelAll").onclick=()=>confirm.close();
    by("memoryConfirmAll").onclick=()=>{confirm.close();discardNotes(true);};
  }
  by("memorySaveAll").onclick=()=>{
    saveQueue=browser ? [...by("memoryDraftReview").querySelectorAll("input:checked")].map(x=>x.value).filter(id=>!invalidNote(drafts.get(id))) : [...drafts.keys()];
    if (!saveQueue.length) return;
    const failed=saveQueue.map(id=>[id,drafts.get(id)]).find(([,note])=>invalidNote(note));
    leave.close();
    if (failed) {
      filterNotes(failed[0],!!browser);
      browser?.choose(failed[0]);
      status.textContent="Nothing saved. Enter a note of 1–8,000 characters.";
      text.focus();
      return;
    }
    savedBatch.length=0;
    saveAndClose=true;
    save(saveQueue.shift());
  };
  return message=>{
    if (["ready","running","location"].includes(message.type)) conversationKey=message.conversationKey;
    if (message.type==="running") { receiptNotes.clear(); renderNotices(); }
    if (message.type==="viewSavedNote" && message.conversationKey===conversationKey) {
      openMemory(message.id);
      return true;
    }
    if (message.type==="clear") {
      leave.close(); dialog.close(); drafts.clear(); pending=undefined; saveAndClose=false;
      receiptNotes.clear(); renderNotices(); viewId=undefined;
    }
    if(browser && previewTicket && message.ticket===previewTicket && (message.type==="memoryPreview" || message.type==="error")) {
      previewTicket=undefined;
      const panel=by("noteMatches");
      if(message.type==="error") {panel.textContent=message.message;return true;}
      if(conversationKey!==message.conversationKey) return true;
      const selected=new Set(message.ids);
      panel.textContent=selected.size+" selected of "+entries.size+" saved here · "+folderName;
      for(const [id,note] of entries) {
        const item=document.createElement("p");
        item.textContent=(selected.has(id)?"Selected":"In scope only")+" · "+destination(note.scope)+" · "+note.text.slice(0,96);
        panel.append(item);
      }
      return true;
    }
    if (message.type==="memoryCollected" && message.conversationKey===conversationKey) {
      receiptNotes.clear();
      for (const note of message.notes) receiptNotes.set(note.id,note);
      renderNotices();
      return true;
    }
    if (lessons(message)) return true;
    if (!pending || message.ticket!==pending.ticket || !["memories","memorySourceOpened","error"].includes(message.type)) return false;
    const {id,action,newScope}=pending;
    pending=undefined;
    by("closeMemory").disabled=false;
    by("memoryFields").disabled=false;
    if (message.type==="memorySourceOpened") {
      status.textContent="Opened the source turn in a separate tab.";
      return true;
    }
    if (message.type==="error") {
      const saved=saveAndClose && savedBatch.length ? "Saved "+savedBatch.join(", ")+". " : "";
      saveAndClose=false;
      by("memoryFields").disabled=action==="memory";
      if (action==="memorySetting" && settings) {
        by("memoryEnabled").checked=settings.enabled;
        by("memoryLearning").checked=settings.learnFromProjectErrors;
        by("memoryTurnLearning").checked=settings.learnFromTurns;
      }
      status.textContent=saved+message.message;
      if (!dialog.open) by("status").textContent=message.message;
      return true;
    }
    if (action==="memorySave") {
      if (saveAndClose) savedBatch.push("“"+drafts.get(id).text.slice(0,36)+"”");
      drafts.delete(id);
      rememberDrafts();
    }
    if (browser) {
      previewTicket=undefined;
      by("noteMatches").replaceChildren();
      by("noteTrial").value="";
      projectName=message.project;
      folderName=message.folder;
      const undo=by("memoryRemoval"), recent=by("memoryRemoved");
      undo.hidden=!message.removals?.length;
      recent.replaceChildren(...(message.removals || []).map(note=>new Option(
        destination(note.scope)+" · "+(note.preview || noteDescription(note.id).preview || "Removed note"),note.id)));
      by("memoryUndoRemove").onclick=()=>request("memoryRestore",recent.value,{id:recent.value});
    }
    entries=new Map(message.entries.map(note=>[note.id,note]));
    location=message.location;
    if (action==="memoryRemove") receiptNotes.delete(id);
    renderNotices();
    const scopes=message.scopes || ["user","workspace"];
    const previousFilter=filter.value;
    const options=()=>["user","project","workspace"].filter(name=>scopes.includes(name))
      .map(name=>new Option(browser ? destination(name) : scopeNames[name],name));
    scope.replaceChildren(...options());
    filter.replaceChildren(new Option("All scopes",""),...options());
    if (scopes.includes(previousFilter)) filter.value=previousFilter;
    settings=message.settings;
    by("memoryEnabled").checked=settings.enabled;
    by("memoryLearning").checked=settings.learnFromProjectErrors;
    by("memoryTurnLearning").checked=settings.learnFromTurns;
    by("memoryTurnLearning").disabled=!message.folder || !settings.enabled;
    by("memoryGuide").textContent=message.guide;
    by("lessonProject").textContent="Current folder · "+(message.folder || "");
    by("memoryLessons").disabled=!message.folder;
    by("memoryLearning").disabled=!message.folder || !settings.enabled;
    if (browser && action==="memory") restoreDrafts(message);
    const pickFirst=browser && (action==="memory" || action==="memoryRemove");
    filterNotes(viewId || (pickFirst ? null : (browser && message.savedId) || id));
    if (browser && action==="memory" && drafts.size) {
      const first=drafts.keys().next().value;
      const newer=[...drafts].some(([key,value])=>key && (entries.get(key)?.text!==value.previousText ||
        (entries.get(key)?.applyMode ?? "relevant")!==value.previousApplyMode));
      if (!viewId) filterNotes(first,true);
      status.textContent="Recovered "+drafts.size+" unsaved note edit(s)."+(newer ? " Saved notes changed. Review before saving." : "");
    }
    if (browser && message.savedId && entries.has(message.savedId)) {
      if (list.value!==message.savedId) {
        filterNotes(message.savedId,true);
      }
      if (action==="memoryRestore") browser.choose(message.savedId);
      status.textContent=(action==="memoryRestore" ? "Restored to " : "Saved to ")+destination(entries.get(message.savedId).scope)+".";
      if (action==="memorySave" && dialog.dataset?.returnNote===message.savedId && !saveAndClose && !drafts.size) close();
    }
    if (viewId) {
      if (entries.has(viewId)) browser?.choose(viewId);
      else status.textContent="This note has been removed.";
      viewId=undefined;
    }
    if (browser) preferredNote=list.value;
    if (browser && action==="memory" && newScope) {
      if (scopes.includes(newScope)) {
        by("memoryNew").click();
        scope.value=newScope;
        showDestination();
      } else status.textContent="That note scope is no longer available. Check the active folder.";
    }
    if (browser && action==="memoryRemove") {
      browser.browse(true);
      if (message.removals?.length) by("memoryUndoRemove").focus();
    }
    if (saveAndClose) {
      if (saveQueue.length) save(saveQueue.shift());
      else {
        saveAndClose=false;
        if (!drafts.size) close();
        else {
          const next=drafts.keys().next().value;
          filterNotes(next,true);
          browser?.choose(next);
          status.textContent="Saved selected notes. "+drafts.size+" still unsaved.";
        }
      }
    }
    return true;
  };
}

function suggestionControls(by,post,composerText=()=>by("prompt").value,setComposer=text=>{by("prompt").value=text;},pastes,mentionLinks) {
  const prompt=by("prompt"), hint=by("promptHint"), improve=by("improve"), toggle=by("toggleSuggestions");
  const useFollowup=by("useFollowup"), regenerate=by("regenerateFollowup"), review=by("rewriteDialog");
  const preview=by("suggestionText"), defaultHint="Ask a question or describe a change";
  const insert=preview && by("insertFollowup");
  const withPastes=by("improveWithPastes"), undoButton=by("undoPromptRewrite");
  const starters={
    ask:"Explain how this project is organized and where I should start reading.",
    plan:"Help me plan my next change and identify how to verify it.",
    act:"Review this workspace and suggest a small improvement I can test.",
  };
  let key, ticket=0, request, ghost="", timer, eligible, sessionId, lastTurn, cached, rewrite, undoRewrite;
  let catalog=new Map(), ghostModel, generated=false;
  let visibleReply="", streamingReply, replyLocation;
  let mode="act", enabled=true, blocked=true, dismissed=false, modelFollowup=false;
  function draw() {
    const available=!!ghost && !blocked && !prompt.value;
    if (preview) {
      const starter=by("attachmentMessageHint")?.dataset;
      const filename=available && ghost===starter?.change && starter.changeFilename;
      if (filename) {
        const start=ghost.lastIndexOf(" in ")+4;
        const file=document.createElement("span");
        file.className="suggestion-file";
        file.textContent=filename;
        preview.replaceChildren(ghost.slice(0,start),file,ghost.slice(start+filename.length));
      } else preview.textContent=available ? ghost : "";
      const caption=sessionId ? "Suggested follow-up" : "Suggested first message";
      by("suggestionCaption").textContent=caption;
      by("suggestionKeys").textContent=available ? caption+". "+ghost+" Press Tab to use this suggestion or Escape to dismiss it." : "";
      insert.hidden=!sessionId || !ghost || !prompt.value || blocked || !enabled || dismissed || prompt.value.includes(ghost);
      insert.disabled=prompt.value.length+ghost.length>prompt.maxLength;
      if (insert.hidden) insert.removeAttribute("aria-description");
      else insert.setAttribute("aria-description",(insert.disabled ? "Shorten the draft to make room for this suggestion." :
        "Insert at the cursor without sending.")+"\n"+ghost);
    }
    // Desktop keeps suggestions in a separate control above the editable draft.
    prompt.placeholder=available && !preview ? ghost : by("attachmentMessageHint")?.textContent || defaultHint;
    useFollowup.hidden=!available || (!preview && !modelFollowup);
    regenerate.hidden=blocked || !enabled || !sessionId || !Number.isSafeInteger(eligible) || !!prompt.value;
    regenerate.disabled=!!request;
    if (by("cancelRewrite")) by("cancelRewrite").hidden=!request || request.followup;
    improve.disabled=blocked || !key || (request && !request.followup) || !(available || prompt.value.trim());
    if (withPastes) {
      const folded=pastes?.hasPastes();
      withPastes.hidden=!folded;
      withPastes.disabled=improve.disabled;
      actionLabel(improve).textContent=folded ? "Improve instruction only" : "Improve prompt";
    }
    toggle.setAttribute("aria-pressed",String(enabled));
    // Desktop draws a switch from aria-pressed. Keep its accessible name stable.
    if (!preview) actionLabel(toggle).textContent=enabled ? "Inline suggestions: on" : "Inline suggestions: off";
    if (available) {
      const label=catalog.get(ghostModel) || ghostModel;
      if (preview) useFollowup.title="Use in draft (Tab)"+(label ? " · Suggested by "+label : "");
      hint.textContent=preview ? label || "" : ["Tab to accept",label].filter(Boolean).join(" · ");
      hint.title=label ? "Suggested by " + ghostModel : generated ? "Model not recorded for this suggestion" : "Built-in suggestion";
      hint.setAttribute("aria-label",hint.textContent+". "+hint.title);
    } else {
      hint.title="";
      hint.removeAttribute?.("aria-label");
    }
  }
  function cancelRequest() {
    if (request) post("cancelSuggestion",{conversationKey:key,ticket:request.ticket});
    request=undefined;
  }
  function invalidate(edited=false) {
    clearTimeout(timer);
    timer=undefined;
    cancelRequest();
    rewrite=undefined;
    undoRewrite=undefined;
    if (undoButton) undoButton.hidden=true;
    if (review.open) review.close();
    hint.textContent="";
    // Typing hides the desktop suggestion, but does not dismiss it or
    // authorize another provider request when the draft is cleared.
    if (edited && insert && sessionId && enabled && ghost && !dismissed) {
      lastTurn=eligible;
      draw();
      return;
    }
    ghost="";
    generated=false;
    ghostModel=undefined;
    modelFollowup=false;
    dismissed=true;
    draw();
  }
  function begin(followup,draft,regenerate=false,plan) {
    if (followup) modelFollowup=false;
    request={ticket:++ticket,followup,original:composerText(),plan};
    post("suggest",{ticket,conversationKey:key,followup,draft,promptAction:followup ? undefined : plan?.interleaved ? "improveWithPastePositions" : "improve",
      ...(plan && {comparisonFrame:plan.comparisonFrame}),
      ...(followup && {replyIndex:eligible,regenerate}),model:by("models").value,profile:by("presets").value});
    draw();
  }
  function localFollowup() {
    // Use only an unresolved point the assistant actually displayed. Preserve
    // a neutral fallback for completed topics, code blocks and other languages.
    const lines=visibleReply.split(/\r?\n/);
    const fenced=lines.some(line=>/^ {0,3}(?:`{3,}|~{3,})/.test(line));
    const line=!fenced && lines.filter(line=>!/^(?: {4}|\t)/.test(line)).map(line=>line.trim()).findLast(line=>
      line.length>=16 && line.length<=180 && /\b(?:still need|remaining|remains|pending|blocked|unresolved|next step)\b/i.test(line) &&
      !/[<>{}]/.test(line));
    if (!line) return "Review the latest result and suggest how I can verify it.";
    // The desktop preview sits directly below the reply. Prefer its subject
    // over repeating an entire paragraph in the local fallback.
    if (preview) {
      const subject=line.match(/\b((?:the )?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) remaining [a-z]+) (?:are|is|need|needs|have|has)\b/i)
        || line.match(/\b(the [a-z]+(?: [a-z]+){0,3}) remains? (?:unchecked|pending|blocked|unresolved)\b/i);
      return subject && subject[1].length<=52 ? "How can I verify "+subject[1].replace(/^The /,"the ")+"?" :
        "How can I verify the remaining work?";
    }
    return "How can I verify the remaining work you identified in “"+line.replace(/^(?:[-*]\s+|#+\s+)/,"")+"”?";
  }
  function offer() {
    if (blocked || !enabled || !key || dismissed || request || (prompt.value && !(insert && sessionId))) return;
    if (!sessionId) {
      if (!generated) ghost=(preview && by("attachmentMessageHint")?.dataset?.change) || starters[mode] || starters.act;
      draw(); return;
    }
    if (cached?.dismissed) return;
    if (!ghost && cached?.text) { ghost=cached.text; modelFollowup=generated=true; ghostModel=cached.model; }
    ghost ||= localFollowup();
    draw();
    if (prompt.value || !Number.isSafeInteger(eligible) || lastTurn===eligible || timer) return;
    timer=setTimeout(()=>{
      timer=undefined;
      lastTurn=eligible;
      begin(true,"");
    },650);
  }
  function accept(text,metadata) {
    setComposer(text,metadata);
    prompt.oninput();
    prompt.focus();
  }
  useFollowup.onclick=()=>{if (!useFollowup.hidden && !prompt.value) accept(ghost);};
  if (insert) insert.onclick=()=>{
    if (insert.hidden || insert.disabled || prompt.readOnly || !ghost) return;
    prompt.focus();
    const caret=prompt.selectionDirection==="backward" ? prompt.selectionStart : prompt.selectionEnd;
    const at=pastes.selection(caret,caret)[0];
    mentionLinks?.remember(at,at);
    prompt.setRangeText(ghost,at,at,"end");
    prompt.dispatchEvent(new Event("input",{bubbles:true}));
  };
  regenerate.onclick=()=>{
    if (regenerate.hidden || regenerate.disabled) return;
    clearTimeout(timer);
    timer=undefined;
    lastTurn=eligible;
    begin(true,"",true);
    hint.textContent="Generating follow-up…";
  };
  function finishReview(use) {
    const preview=rewrite;
    rewrite=undefined;
    review.close();
    if (!preview || preview.key!==key || composerText()!==preview.original) return;
    if (use) {
      const recover=pastes?.hasPastes() && {key,original:preview.original,metadata:pastes.metadata(),
        offsets:mentionLinks?.offsets(),start:preview.start,end:preview.end,direction:preview.direction};
      accept(preview.text,preview.metadata);
      if (recover) {
        undoRewrite=recover;
        undoButton.hidden=false;
      }
    }
    else {
      prompt.focus();
      prompt.setSelectionRange?.(preview.start,preview.end,preview.direction);
    }
  }
  by("useRewrite").onclick=()=>finishReview(true);
  by("keepOriginal").onclick=()=>finishReview(false);
  review.oncancel=event=>{event.preventDefault();finishReview(false);};
  function undoAcceptedRewrite() {
    if (!undoRewrite || undoRewrite.key!==key || blocked) return;
    const {original,metadata,offsets,start,end,direction}=undoRewrite;
    setComposer(original,metadata);
    if (offsets) mentionLinks.restoreOffsets(offsets);
    prompt.oninput();
    prompt.focus();
    prompt.setSelectionRange(start,end,direction);
  }
  if (undoButton) undoButton.onclick=undoAcceptedRewrite;
  prompt.onkeydown=event=>{
    if (undoRewrite && !event.isComposing && !event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="z") {
      event.preventDefault();
      undoAcceptedRewrite();
      return;
    }
    if (!ghost || prompt.value || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key==="Tab" && !prompt.value) {
      event.preventDefault();
      accept(ghost);
    } else if (event.key==="Escape") {
      event.preventDefault();
      if (sessionId && Number.isSafeInteger(eligible)) {
        cached={dismissed:true};
        post("dismissFollowup",{conversationKey:key,replyIndex:eligible});
      }
      invalidate();
    }
  };
  function improveDraft(includePastes) {
    if (improve.disabled) return;
    clearTimeout(timer);
    timer=undefined;
    lastTurn=eligible;
    let plan;
    if (pastes?.hasPastes() && !includePastes) {
      plan=pastes.protectedRewrite();
      if (!plan) {
        hint.textContent="Add an instruction, or choose Improve including pasted text.";
        prompt.focus();
        return;
      }
    }
    if (request?.followup) post("cancelSuggestion",{conversationKey:key,ticket:request.ticket});
    begin(false,plan?.draft || composerText() || ghost,false,plan);
    hint.textContent="Improving prompt…";
    prompt.focus();
  }
  if (by("cancelRewrite")) by("cancelRewrite").onclick=()=>{
    if (!request || request.followup) return;
    // Cancel only the pending edit. The original follow-up and Undo still apply.
    cancelRequest();
    draw();
    if (prompt.value || !ghost) hint.textContent="Prompt improvement cancelled.";
    prompt.focus();
  };
  improve.onclick=()=>improveDraft(false);
  if (withPastes) withPastes.onclick=()=>improveDraft(true);
  toggle.onclick=()=>post("setFollowups",{conversationKey:key,enabled:!enabled});
  return {
    invalidate,
    updateButtons(disabled) {
      if (disabled && !blocked) {
        const wasDismissed=dismissed;
        invalidate();
        dismissed=wasDismissed;
      }
      blocked=disabled;
      draw(); offer();
    },
    receive(m) {
      if (m.type==="clear") visibleReply="";
      if (m.type==="location" && replyLocation!==m.conversationKey) {
        visibleReply="";
        replyLocation=m.conversationKey;
      }
      if (m.type==="running") { streamingReply=m.sideQuestion ? undefined : ""; if (!m.sideQuestion) visibleReply=""; }
      if (m.type==="delta" && streamingReply!==undefined) streamingReply=streamingReply.length+m.text.length<=4096 ? streamingReply+m.text : undefined;
      if (m.type==="finished" && m.outcome==="complete" && streamingReply) visibleReply=streamingReply;
      if (m.type==="finished" || m.type==="clear") streamingReply=undefined;
      if (m.type==="resumed") {
        const reply=m.history?.findLast(entry=>entry.role==="assistant" && !entry.sideQuestion);
        visibleReply=reply?.text?.length<=4096 ? reply.text : "";
      }
      if (m.type==="clear" || m.type==="running" || (m.type==="location" && key!==m.conversationKey)) {
        invalidate();
        key=undefined;
        eligible=lastTurn=sessionId=cached=undefined;
        mode="act";
      } else if (m.type==="ready") {
        catalog=new Map((m.modelCatalog || []).map(model=>[model.id,model.displayName]));
        const revisiting=key!==m.conversationKey || eligible!==m.suggestionReplyIndex;
        if (revisiting) {dismissed=false;ghost="";ghostModel=cached=undefined;modelFollowup=generated=false;hint.textContent="";}
        key=m.conversationKey;
        sessionId=m.sessionId;
        eligible=m.suggestionReplyIndex;
        if (Number.isSafeInteger(eligible)) {
          // Only a freshly completed turn schedules a provider request.
          lastTurn=eligible;
          if (revisiting || m.savedFollowup) {
            cached=m.savedFollowup;
            ghost="";
            generated=false;
            ghostModel=undefined;
            modelFollowup=false;
            dismissed=!!cached?.dismissed;
            hint.textContent="";
          }
        }
        enabled=m.followups!==false;
        draw(); offer();
      } else if (m.type==="workflowState") {
        if (!sessionId && ghost===starters[mode]) ghost="";
        mode=m.state.mode; offer();
      } else if (m.type==="followupSetting" && key===m.conversationKey) {
        enabled=m.enabled;
        invalidate();
        dismissed=!enabled;
        offer();
      } else if (m.type==="finished" && key && m.conversationKey===key) {
        eligible=m.outcome==="complete" ? m.suggestionReplyIndex : undefined;
        cached=undefined;
        dismissed=false;
        offer();
      } else if (m.type==="suggestion" && request && m.conversationKey===key && m.ticket===request.ticket) {
        const {original,followup,plan}=request;
        request=undefined;
        if (composerText()!==original) { invalidate(); return; }
        if (m.text && !followup && original) {
          let result;
          try { result=plan ? plan.apply(m.text) : {text:m.text}; }
          catch (error) { draw(); hint.textContent=error.message; return; }
          if (pastes && result.text.length>pastes.limit) {
            draw(); hint.textContent="The rewritten instruction and pasted text exceed the message limit. Shorten the draft and try again.";return;
          }
          rewrite={original,...result,key,start:prompt.selectionStart,end:prompt.selectionEnd,direction:prompt.selectionDirection};
          by("originalPrompt").textContent=plan ? prompt.value : original;
          by("rewrittenPrompt").textContent=result.display ?? result.text;
          const attribution=by("rewriteModel");
          attribution.hidden=!m.model;
          attribution.textContent=m.model ? "Rewritten by " + (catalog.get(m.model) || m.model) : "";
          attribution.title=m.model || "";
          hint.textContent="";
          draw();
          const before=by("originalPrompt").textContent, after=by("rewrittenPrompt").textContent;
          const parts=m.comparison || (before===after ? [{kind:"same",text:before}] :
            [{kind:"removed",text:before},{kind:"added",text:after}]);
          const diff=by("rewriteDiff");
          diff.replaceChildren();
          let firstChange;
          for (const part of parts) {
            if (part.kind==="same") { diff.append(part.text); continue; }
            const mark=document.createElement(part.kind==="added" ? "ins" : "del");
            mark.textContent=part.text;
            diff.append(mark);
            firstChange ||= mark;
          }
          by("rewriteVersions").open=false;
          by("rewriteLegend").hidden=!firstChange;
          by("rewriteUnchanged").hidden=!!firstChange;
          review.showModal();
          const body=by("rewriteBody");
          body.scrollTop=0;
          if (firstChange) body.scrollTop=Math.max(0,firstChange.getBoundingClientRect().top-body.getBoundingClientRect().top-32);
          return;
        }
        if (followup && !m.error) {
          cached={text:m.text,model:m.model,dismissed:m.dismissed===true};
          dismissed=cached.dismissed;
          if (dismissed) {invalidate();return;}
          if (!m.text) {ghost="";generated=false;ghostModel=undefined;offer();}
        }
        if (m.text) {ghost=m.text; modelFollowup=followup; generated=true; ghostModel=m.model;}
        draw();
        if (m.error && (!followup || !ghost)) hint.textContent=m.error;
        else if (!ghost) hint.textContent="";
      }
    },
  };
}

function formatJobCommand({command,args}) {
  // Display literal arguments (including empty strings). Never parse this as a shell command.
  return [command,...args].map(value=>/^[\w.\/:=-]+$/.test(value)?value:JSON.stringify(value)).join(" ");
}
// Deliberately limited to literal words and balanced quotes. This is a
// preview for an explicit edit, never a shell or the launch parser.
function jobSyntaxIssue(text) {
  let quote="",position,operator,offset;
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if (quote) {if (ch===quote) quote="";continue;}
    if (ch==='"' || ch==="'") {quote=ch;position=i+1;}
    else if (!operator) {
      operator=/^(?:&&|\|\||[|;<>])/.exec(text.slice(i,i+2))?.[0];
      if(operator) offset=i;
    }
  }
  return {quote,position,operator,offset};
}
function jobSyntaxWarning(text) {
  const {quote,position,operator}=jobSyntaxIssue(text);
  if (quote) return "Unclosed "+quote+" at character "+position+". Close the quote or confirm the literal name.";
  return operator?"The separator "+operator+" becomes a literal argument. No shell or second command will run.":"";
}
function jobDraftLabel({command,args,folder}) {
  const values=formatJobCommand({command,args});
  const summary=/(secret|password|token|key|auth|credential|bearer)/i.test(values)?"Command with private options":values;
  return summary.slice(0,65)+" · "+(folder || "workspace root");
}
function jobOptionPair(args,i) {
  const end=args.indexOf("--"), next=args[i+1];
  return (end<0 || i<end) && /^--?[a-z][^=]*$/i.test(args[i]||"") && next!==undefined &&
    (!next.startsWith("-") || /^-(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(next));
}
// Keep the forwarded tail opaque. Resolve options in source order without
// letting the last option of one list consume the first word of the other.
// Reuse a value only when the entire set of options is unchanged and unambiguous.
function reorderedJobChoice(signature,choices) {
  const [flag,items]=JSON.parse(signature);
  for(const [old,key] of choices) {
    if(!/^\d+$/.test(key)) continue;
    const [name,prior]=JSON.parse(old);
    if(name!==flag || !prior[Number(key)] || prior.length!==items.length) continue;
    const before=prior.map(x=>JSON.stringify(x)), now=items.map(x=>JSON.stringify(x));
    const selected=before[Number(key)], index=now.indexOf(selected);
    if(index>=0 && now.lastIndexOf(selected)===index &&
        JSON.stringify(now.sort())===JSON.stringify(before.sort())) return String(index);
  }
}
function commandSteps(text) {
  let quote="",start=0;
  const steps=[];
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(quote) {if(ch===quote) quote="";continue;}
    if(ch==="'" || ch==='"') {quote=ch;continue;}
    const sep=/^(?:&&|\|\||[;|\r\n])/.exec(text.slice(i,i+2))?.[0];
    if(!sep) continue;
    const step=text.slice(start,i).trim();
    if(step) steps.push(step);
    i+=sep.length-1;
    start=i+1;
  }
  if(quote) return [];
  return [...steps,text.slice(start).trim()].filter(Boolean);
}
function jobSplitPlan(pasted,existing,choices=new Map()) {
  const words=[], groups=new Map(), skip=new Set(), conflicts=[];
  for(const [args,source] of [[pasted,"new"],[existing,"old"]]) {
    const end=args.indexOf("--");
    for(let i=0;i<(end<0?args.length:end);i++) {
      const token=args[i], flag=token.split("=")[0], index=words.length;
      words.push({token,source});
      if(!/^--?[a-z]/i.test(flag)) continue;
      const pair=jobOptionPair(args,i);
      if(pair) words.push({token:args[++i],source});
      if(!groups.has(flag)) groups.set(flag,[]);
      groups.get(flag).push({index,source,pair,value:pair?args[i]:token.includes("=")?token.slice(flag.length+1):undefined});
    }
  }
  for(const args of [pasted,existing]) {
    const at=args.indexOf("--");
    if(at>=0) for(const token of args.slice(at)) words.push({token,source:"forwarded"});
  }
  for(const [flag,items] of groups) {
    if(items.length<2 || items[0].source!=="new") continue;
    const mixed=items.at(-1).source==="old";
    const signature=JSON.stringify([flag,items.map(x=>[x.source,x.pair,x.value])]);
    const options=[["both",items.length===2?"Keep both":"Keep all"]];
    if(mixed) options.push(["new","Keep pasted"],["old","Keep existing"]);
    if(!mixed || items.length>2) items.forEach((v,i)=>options.push([String(i),"Keep #"+(i+1)+(v.value!==undefined?" · "+v.value:"")]));
    const choice=options.find(([key])=>key===choices.get(signature))?.[0] ?? reorderedJobChoice(signature,choices) ?? "both";
    const reconsider=!choices.get(signature) && choice==="both" && [...choices].some(([prior,key])=>
      key!=="both" && JSON.parse(prior)[0]===flag);
    conflicts.push({flag,items,signature,choice,options,reconsider});
    items.forEach(({index,source,pair},i)=>{
      if(choice==="both" || choice===source || choice===String(i)) return;
      skip.add(index);
      if(pair) skip.add(index+1);
    });
  }
  return {conflicts,original:words,omitted:words.filter((_,i)=>skip.has(i)),words:words.filter((_,i)=>!skip.has(i))};
}
function splitJobCommand(text) {
  // Do not turn an unquoted Windows application path into a different program.
  const path=text.trim().match(/^((?:[a-z]:[\\/]|\\\\)[^"<>|]*?\.(?:exe|com|bat|cmd|ps1))(\s.*)?$/i);
  if (path && /\s/.test(path[1])) {
    if (!path[2]) return;
    text='"'+path[1]+'"'+path[2];
  }
  const values=[];
  let token="", quote="", started=false;
  for (const c of text) {
    if (quote) {
      if (c===quote) quote="";
      else token+=c;
    } else if (c==='"' || c==="'") { quote=c;started=true; }
    else if (/\s/.test(c)) {
      if (started) values.push(token);
      token=""; started=false;
    } else { token+=c;started=true; }
  }
  if (started) values.push(token);
  if (!quote && values.length>1 && values[0]) return {command:values.shift(),args:values};
}
if (typeof module !== "undefined") module.exports = {commandSteps,mailCutPoint,jobSyntaxIssue,jobSplitPlan,jobOptionPair,formatJobCommand,splitJobCommand,reconcilePlan,planTasks,mailBytes};

// Mail belongs to the sending conversation, including in secondary desktop windows.
// Separate recipient keys let two windows edit different replies independently.
function mailDraftStorage(editor) {
  const prefix=owner=>"codefactory.mail."+owner+".";
  function read(key) { return editor ? editor.getState()?.[key] : localStorage.getItem(key); }
  function write(key,value) {
    if (editor) {
      const state={...editor.getState()};
      if (value) state[key]=value; else delete state[key];
      editor.setState(state);
    } else if (value) localStorage.setItem(key,value);
    else localStorage.removeItem(key);
  }
  function keys(owner) {
    const all=editor ? Object.keys(editor.getState() || {}) : Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));
    return all.filter(key=>key?.startsWith(prefix(owner)));
  }
  const mail={
    recipients:owner=>keys(owner).filter(key=>key.startsWith(prefix(owner)+"to:")).map(key=>key.slice(prefix(owner).length+3)),
    text:(owner,to)=>read(prefix(owner)+"to:"+to) || "",
    edited:(owner,to)=>Number(read(prefix(owner)+"edited:"+to)),
    save:(owner,to,text)=>{
      write(prefix(owner)+"to:"+to,text);
      write(prefix(owner)+"edited:"+to,text?String(Date.now()):"");
    },
    quote:(owner,key)=>read(prefix(owner)+"quote:"+key) || "",
    setQuote:(owner,key,value)=>write(prefix(owner)+"quote:"+key,value),
    sent:owner=>{
      try {
        const list=JSON.parse(read(prefix(owner)+"sent") || "[]");
        return Array.isArray(list)?list.filter(item=>item && typeof item.text==="string" && Number.isFinite(Date.parse(item.sentAt))):[];
      } catch { return []; }
    },
    record:(owner,note)=>write(prefix(owner)+"sent",JSON.stringify([note,...mail.sent(owner)].slice(0,50))),
    selected:owner=>read(prefix(owner)+"selected") || "",
    select:(owner,to)=>write(prefix(owner)+"selected",to),
    discard:owner=>{ for (const key of keys(owner)) write(key,""); }
  };
  return mail;
}

function mailCutPoint(text) {
  let total=0, end=0;
  for(const {segment} of new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text)) {
    total+=mailBytes(segment);
    if(total>4096) break;
    end+=segment.length;
  }
  return end;
}
function mailBytes(text) {
  let total=0;
  for (const char of text) {
    const code=char.codePointAt(0);
    total+=code<128?1:code<2048?2:code<65536?3:4;
  }
  return total;
}

function conversationActions(by,post,mailStore) {
  const click=(id,fn)=>{by(id).onclick=fn;};
  const menu = by("conversationActions");
  if (menu) menu.onclick = event => {
    if (event.target.closest("button")) menu.hidePopover();
  };
  const say=(dialog,text,emptyHistory=false)=>{
    const status=by(dialog).querySelector("[role=status]");
    if (dialog==="jobsDialog" && desktopJobs) {
      if (emptyHistory) status.dataset.emptyHistory="";
      else delete status.dataset.emptyHistory;
    }
    status.textContent=text;
  };
  const draft=text=>{by("prompt").value=text; by("prompt").oninput(); by("prompt").focus();};
  const dialogs=["jobsDialog","restartDialog","mailDialog"];
  const restoreSelection=window.createRestoreSelection?.(by);
  let restoreNotice="";
  let review, jobTimer, selectedJob, reuseId, mailCursor, running=false, jobTicket=0, jobPending=false;
  let jobWorkspace, jobDialogVisit=0, jobWorkspaceKey, hasJobSession=false;
  const jobScope=by("jobScope");
  let jobDialogInitial;
  const workspaceJobs=window.codefactory?.workspaceJobs;
  const desktopJobs=!!workspaceJobs;
  // Until the first explicit toggle, only an empty chat starts with the form open.
  let editingJob, launchTicket;
  if (desktopJobs) {
    by("jobReuse").textContent="Edit and rerun";
    click("jobConfigure",()=>{
      editingJob=by("jobLaunch").hidden;
      jobControls(jobPending);
      (editingJob ? by("jobCommand") : by("jobConfigure")).focus();
    });
  }
  by("jobScopeControls").hidden=!workspaceJobs;
  let workspaceJobTicket=0, inspectedWorkspaceJob;
  const workspaceSearch=workspaceJobs && workspaceJobSearchControls(by,()=>void loadWorkspaceJobs(true));
  function inspectWorkspaceJob(id) {
    workspaceSearch.reset();
    inspectedWorkspaceJob=id;
    by("workspaceJobContent").toggleAttribute("data-output",!!id);
    by("workspaceJobOutput").hidden=true;
    by("workspaceJobStatus").textContent=id ? "Loading output…" : "";
  }
  by("workspaceJobBack").onclick=()=>{
    // Keep the existing button and scroll position. A fresh list request here
    // would replace the focused button as the user returns to the list.
    const opener=by("workspaceJobList").querySelector('[aria-current="true"]');
    opener?.removeAttribute("aria-current");
    inspectWorkspaceJob();
    (opener || by("workspaceJobRefresh")).focus();
  };
  const jobStartFormat=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
  const jobExactFormat=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"long",day:"numeric",hour:"numeric",
    minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  function jobStart(startedAt) {
    const date=new Date(startedAt);
    if (!startedAt || !Number.isFinite(date.getTime())) return;
    return {short:jobStartFormat.format(date),exact:jobExactFormat.format(date),iso:date.toISOString()};
  }
  async function loadWorkspaceJobs(refreshLog=false) {
    const ticket=++workspaceJobTicket, requestedJob=inspectedWorkspaceJob;
    const list=by("workspaceJobList"), status=by("workspaceJobStatus"), output=by("workspaceJobOutput");
    const current=()=>ticket===workspaceJobTicket && by("jobsDialog").open && jobScope.value==="workspace";
    clearTimeout(jobTimer);
    try {
      const rows=await workspaceJobs({action:"list",workspaceKey:jobWorkspaceKey});
      if (!current()) return;
      const focused=document.activeElement, focusedJob=focused.closest("[data-job-id]")?.dataset.jobId;
      list.replaceChildren(...rows.map(job=>{
        const row=document.createElement("li"), owner=document.createElement("strong");
        row.dataset.jobId=job.id;
        const command=document.createElement("code"), button=document.createElement("button");
        command.textContent=formatJobCommand(job);
        const state=document.createElement("span");
        state.append(jobStatusIcon(job.state),job.state+(job.exitCode!=null?" · exit "+job.exitCode:""));
        owner.textContent=job.title || "Untitled conversation";
        button.textContent="Open output";
        if (job.id===inspectedWorkspaceJob) button.setAttribute("aria-current","true");
        button.type="button";
        button.dataset.workspaceJob=job.id;
        const start=jobStart(job.startedAt);
        const label="Open output for "+command.textContent+" in "+owner.textContent+", "+state.textContent;
        button.setAttribute("aria-label",start ? label+", started "+start.exact : label);
        if (start) {
          const time=document.createElement("time");
          time.dateTime=start.iso;
          time.title="Started "+start.exact;
          time.textContent="Started "+start.short;
          time.tabIndex=0;
          time.setAttribute("aria-label",time.title);
          row.append(time);
        }
        button.onclick=()=>{
          list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
          button.setAttribute("aria-current","true");
          inspectWorkspaceJob(job.id);
          by("workspaceJobBack").focus();
          void loadWorkspaceJobs();
        };
        row.prepend(owner,state,command);
        row.append(button);
        return row;
      }));
      if (focusedJob) Array.from(list.children).find(row=>row.dataset.jobId===focusedJob)
        ?.querySelector(focused.tagName==="TIME" ? "time" : "button")?.focus({preventScroll:true});
      const selected=rows.find(job=>job.id===inspectedWorkspaceJob);
      if (selected) {
        const details=await workspaceJobs({action:"output",workspaceKey:jobWorkspaceKey,sessionId:selected.sessionId,id:selected.id,
          includeRetainedLog:workspaceSearch.needsLog(refreshLog,["running","starting"].includes(selected.state))});
        if (!current()) return;
        // Back can be pressed while output is loading. Keep polling live jobs
        // without reopening the log the user just left.
        if (selected.id===inspectedWorkspaceJob) {
          status.textContent="Output for "+formatJobCommand(selected)+" · "+(selected.title || "Untitled conversation");
          const text=[details.truncated && "[Earlier output omitted]",details.output,details.error].filter(Boolean).join("\n") || "No output.";
          if (output.textContent!==text) output.textContent=text;
          workspaceSearch.show(details);
        }
      } else {
        const wasInspecting=!!inspectedWorkspaceJob;
        inspectWorkspaceJob();
        if (!rows.length) status.textContent="No background jobs in this workspace.";
        if (wasInspecting) by("workspaceJobRefresh").focus();
      }
      if (rows.some(job=>["running","starting"].includes(job.state))) jobTimer=setTimeout(loadWorkspaceJobs,2500);
    } catch (error) {
      if (current() && requestedJob===inspectedWorkspaceJob) {
        output.hidden=true; workspaceSearch.reset(); status.textContent=error.message;
      }
    }
  }
  function showJobScope() {
    clearTimeout(jobTimer);
    ++workspaceJobTicket;
    workspaceSearch?.reset();
    const workspace=jobScope.value==="workspace";
    by("chatJobContent").hidden=workspace;
    by("workspaceJobContent").hidden=!workspace;
    if (workspace) {
      ++jobTicket;
      inspectWorkspaceJob();
      by("workspaceJobList").replaceChildren();
      by("workspaceJobStatus").textContent="Loading workspace jobs…";
      void loadWorkspaceJobs();
    } else {
      jobControls(true);
      post("jobList",{ticket:++jobTicket,id:by("jobList").value});
    }
  }
  jobScope.onchange=showJobScope;
  by("workspaceJobRefresh").onclick=()=>void loadWorkspaceJobs(true);
  let actionConversationKey, restartTicket=0, requestedIndex, restartSessionId;
  let mailTicket=0, pendingMail, mailOwner;
  const mailDrafts=new Map(), mailLabels=new Map();
  let mailRecipient="", mailRecipients=new Map(), mailMessages=[];
  for (const [button,dialog] of [["closeJobs","jobsDialog"],["closeRestart","restartDialog"],
    ["closeMail","mailDialog"]]) click(button,()=>by(dialog).close());
  if (by("newConversationTab")) click("newConversationTab",()=>post("newConversationTab"));
  const restartChoices=new Map(), turnList=by("restartTurn"), turnQuery=by("restartQuery");
  let turnPoints=[], chosenTurn="";
  const summaryLabel=by("summarizeThrough").textContent;
  const scope=by("restartScope");
  function filterTurns(preferred=turnList.value) {
    const term=turnQuery.value.toLowerCase().trim();
    const numeric=/\d/.test(term);
    by("restartNumberLabel").hidden=!numeric;
    const exact=numeric && by("restartNumber").checked;
    const pattern=exact?new RegExp((/^\d/.test(term)?"(?<!\\d)":"")+RegExp.escape(term)+(/\d$/.test(term)?"(?!\\d)":"")):null;
    const contains=value=>exact?pattern.test(value.toLowerCase()):value.toLowerCase().includes(term);
    const matches=turnPoints.filter(point=>!term || String(point.turn)===term ||
      (scope.value!=="reply" && contains(point.text)) ||
      (scope.value!=="ask" && contains(point.answer||"")));
    turnList.replaceChildren(...matches.map(p=>new Option(p.turn+". "+p.text.slice(0,120),String(p.turn))));
    if (matches.some(point=>String(point.turn)===preferred)) turnList.value=preferred;
    say("restartDialog",matches.length?"":term?"No matching messages.":"No earlier user messages.");
    preview();
  }
  turnQuery.oninput=by("restartNumber").onchange=scope.onchange=()=>filterTurns(chosenTurn);
  function stepMatch(delta) {
    const n=turnList.options.length;
    if (!n) return;
    turnList.selectedIndex=(turnList.selectedIndex+delta+n)%n;
    preview();
  }
  click("restartPrevious",()=>stepMatch(-1));
  click("restartForward",()=>stepMatch(1));
  click("restartClear",()=>{turnQuery.value="";filterTurns(chosenTurn);turnQuery.focus();});
  click("restartBoth",()=>{scope.value="both";filterTurns(chosenTurn);turnQuery.focus();});
  click("restartUse",()=>{chosenTurn=turnList.value;rememberRestart();preview();});
  turnQuery.onkeydown=event=>{
    if (event.key==="Enter") {event.preventDefault();stepMatch(event.shiftKey?-1:1);}
  };
  by("restartKeepOne").onclick=()=>{
    turnQuery.value="";
    chosenTurn=String(turnPoints.at(-2).turn);
    filterTurns(chosenTurn);rememberRestart();
  };
  function rememberRestart() {
    if (mailOwner && (chosenTurn || turnList.value)) restartChoices.set(mailOwner,{turn:chosenTurn || turnList.value,summary:!!by("restartSummary")?.checked});
  }
  // Switching destinations should change the explanation without resetting a
  // reviewed file selection or requesting another restore preview.
  function showFullQuestion() {
    const question=by("restartQuestion");
    if (!by("restartSummary") || !turnList.clientWidth) return;
    const context=document.createElement("canvas").getContext("2d");
    context.font=getComputedStyle(turnList).font;
    const text=question.textContent;
    question.hidden=!by("restartNew")?.checked && text===turnList.selectedOptions[0]?.textContent && !text.includes("\n") &&
      context.measureText(text).width+44<=turnList.clientWidth;
  }
  if (by("restartSummary") && window.ResizeObserver) new ResizeObserver(showFullQuestion).observe(turnList);
  for (const id of ["restartNew","restartSummary"]) if (by(id)) by(id).onchange=()=>{rememberRestart();preview(true);};
  function preview(keepFiles=false) {
    const point=turnPoints.find(p=>String(p.turn)===turnList.value);
    if (by("copyRestartLink")) {
      const target=linkPoint();
      const suffix=target?" · "+(point?"turn ":"selected turn ")+target.turn:"";
      by("copyRestartLink").textContent="Copy CodeFactory message link"+suffix;
      by("exportRestartLink").textContent="Save and copy file link"+(target?" through turn "+target.turn:"");
      by("copyRestartLink").disabled=by("exportRestartLink").disabled=!restartSessionId || !Number.isSafeInteger(target?.index);
      by("restartLinkStatus").textContent="";
    }
    by("restartContext").hidden=!point;
    const query=turnQuery.value.trim(), count=turnList.children.length;
    const boundary=Number(chosenTurn || turnList.value), summary=!by("restartNew")?.checked;
    by("restartSearchActions").hidden=!query;
    const picker=turnList.closest?.("label");
    if (picker) picker.hidden=!!query && !count;
    by("restartResults").textContent=!query?"":count?(turnList.selectedIndex+1)+" of "+count:
      "No matches for “"+query+"” in "+scope.selectedOptions[0].text.toLowerCase()+".";
    by("restartPrevious").hidden=by("restartForward").hidden=count<2;
    by("restartBoth").hidden=!!count || scope.value==="both";
    by("restartUse").hidden=!point || point.turn===boundary;
    if(by("restartNew")) {
      by("restartNew").closest("label").querySelector("small").textContent=point?"Draft from turn "+point.turn+" · Keep this chat":"Choose a matching turn for the draft.";
      by("restartSummary").closest("label").querySelector("small").textContent="Through turn "+boundary+" · "+
        (boundary===turnPoints.length?"Summarize all turns.":"Keep later messages in context.");
    }
    by("restartUse").textContent="Use turn "+turnList.value;
    const all=boundary===turnPoints.length;
    const selected=turnPoints.find(p=>p.turn===boundary), retained=turnPoints[boundary];
    by("restartSelected").hidden=!summary || !selected || point?.turn===boundary;
    by("restartSelectedCount").textContent="Selected · "+boundary+" summarized · "+(turnPoints.length-boundary)+" kept";
    by("restartInspectTitle").textContent="Inspect selected turn "+boundary;
    by("restartCurrentText").textContent=selected?.text || "";
    by("restartRetained").textContent=retained?"First kept · "+retained.turn+". "+retained.text:"No later turns to keep";
    if (by("restartNew")) by("forkKeep").textContent=point && !summary && query?"Open turn "+point.turn+" draft in new chat":"Open draft in new chat";
    by("summarizeThrough").textContent=!boundary?summaryLabel:all?"Summarize all "+boundary+" turns":"Summarize through turn "+boundary;
    if (point) {
      const next=turnPoints[point.turn], answer=by("restartAnswer");
      by("restartQuestion").textContent=(summary?point.turn+". ":"Copied to draft · ")+point.text;
      showFullQuestion();
      by("restartNext").hidden=!summary;
      by("restartBoundary").textContent=summary?
        (point.turn!==boundary?"Preview only · ":by("restartSummary")?"":"If summarized · ")+point.turn+" summarized · "+(turnPoints.length-point.turn)+" kept":
        "New chat · unsent draft · "+(point.turn===1?"No earlier turns":point.turn===2?"Includes turn 1":"Includes turns 1–"+(point.turn-1));
      const kept=next?.turn===turnPoints.length?"Turn "+next.turn:"Turns "+next?.turn+"–"+turnPoints.length;
      by("restartNext").textContent=next?(by("restartSummary")?kept+" kept":"First kept")+" · "+next.turn+". "+next.text:"No later turns to keep";
      by("restartKeepOne").hidden=!summary || !all || turnPoints.length<2;
      answer.open=false;
      answer.hidden=!point.answer;
      if (point.answer) {
        const term=turnQuery.value.trim(), at=term && scope.value!=="ask" ? point.answer.toLowerCase().indexOf(term.toLowerCase()) : -1;
        const body=answer.querySelector("p"), title=answer.querySelector("summary");
        const start=Math.max(0,at-45), end=start+Math.max(140,term.length+50);
        const excerpt=(start?"…":"")+point.answer.slice(start,end)+(end<point.answer.length?"…":"");
        const replyLabel=summary?"Reply":"Reply stays in original chat";
        const draw=()=>{title.textContent=replyLabel+" · "+(answer.open?"Collapse":excerpt);};
        answer.ontoggle=draw;
        body.textContent=point.answer;
        if (at>=0) {
          const mark=document.createElement("mark");mark.textContent=point.answer.slice(at,at+term.length);
          body.replaceChildren(point.answer.slice(0,at),mark,point.answer.slice(at+term.length));
          answer.open=true;
        }
        draw();
      }
    }
    by("summarizeThrough").disabled=!boundary;
    if (keepFiles) return;
    review=undefined;
    restoreNotice="";
    restoreSelection?.reset();
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    by("restoreDiff").textContent="";
    if (by("restartTurn").value) post("previewRestart",{turn:Number(by("restartTurn").value),
      conversationKey:actionConversationKey,restartTicket:++restartTicket});
  }
  function openRestart(index) {
    if (by("restart").disabled || by("restart").hidden || by("restartDialog").open) return;
    requestedIndex=index;
    by("restartNumber").checked=by("restartInspect").open=false;
    restartSessionId=undefined;
    scope.value="both";
    turnQuery.value="";
    turnPoints=[];
    chosenTurn="";by("restartTurn").replaceChildren();
    preview(); say("restartDialog","Loading messages…"); by("restartDialog").showModal();
    if (index!==undefined) by("restartTurn").focus();
    post("restartPoints",{conversationKey:actionConversationKey,restartTicket:++restartTicket});
  }
  function linkPoint() {
    return turnPoints.find(point=>String(point.turn)===(turnList.value || chosenTurn));
  }
  if (by("copyRestartLink")) {
    click("copyRestartLink",async()=>{
      const point=linkPoint(), ticket=restartTicket;
      if (!restartSessionId || !point) return;
      let status;
      try {
        await window.codefactory.copyText("codefactory://chat/"+restartSessionId+"/"+point.index);
        status="Copied CodeFactory message link.";
      } catch { status="Could not copy the message link."; }
      if (ticket===restartTicket) by("restartLinkStatus").textContent=status;
    });
    click("exportRestartLink",()=>{
      const point=linkPoint();
      if (point) post("exportRestartLink",{conversationKey:actionConversationKey,restartTicket,index:point.index});
    });
  }
  click("restart",()=>openRestart());
  by("restartTurn").onchange=()=>{if (!turnQuery.value.trim()) chosenTurn=turnList.value;rememberRestart();preview();};
  click("summarizeThrough",()=>{
    const throughTurn=Number(chosenTurn || turnList.value);
    if (!throughTurn) return;
    by("restartDialog").close();
    post("compact",{conversationKey:actionConversationKey,throughTurn,model:by("models").value,profile:by("presets").value});
  });
  for (const [id,restore] of [["forkKeep",false],["forkRestore",true]]) click(id,()=>{
    if (!review) return;
    const selectedPaths=restore && restoreSelection ? restoreSelection.selectedPaths() : undefined;
    if (selectedPaths && !selectedPaths.length) return;
    restoreSelection?.lock();
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    post("fork",{turn:review.turn,restore,revision:review.revision,conversationKey:actionConversationKey,
      ...(selectedPaths && {selectedPaths})});
  });
  function jobControls(pending) {
    jobPending=pending;
    by("jobFields").disabled=pending;
    if (desktopJobs) by("jobDraftActions").disabled=pending;
    by("jobRefresh").disabled=by("jobList").disabled=pending;
    by("jobStart").disabled=running||pending||!jobWorkspace||!by("jobFolder").validity.valid||!by("jobCommand").value.trim()||chooseProgram;
    by("jobCancel").disabled=pending||!["running","starting"].includes(selectedJob?.state);
    by("jobReuse").hidden=!selectedJob || !["succeeded","failed","cancelled","interrupted"].includes(selectedJob.state);
    by("jobReuse").disabled=pending;
    by("jobFindInOutput").hidden=!by("jobMonitorPanel") || !selectedJob;
    by("jobFindInOutput").disabled=pending;
    if (desktopJobs) {
      const launch=by("jobLaunch"), configure=by("jobConfigure");
      launch.hidden=!(editingJob ?? !selectedJob);
      configure.hidden=false;
      configure.textContent=launch.hidden?"New job":"Hide form";
      configure.disabled=pending;
      configure.setAttribute("aria-expanded",String(!launch.hidden));
      by("jobListLabel").hidden=by("jobList").options.length<2;
      by("jobResultCommand").hidden=!selectedJob;
      by("jobCancel").hidden=!["running","starting"].includes(selectedJob?.state);
    }
  }
  const argRows=by("jobArgs");
  const jobArguments=()=>Array.from(argRows.children,row=>row.querySelector("input").value);
  const jobDrafts=new Map(), clearedJobs=new Map();
  let folderTicket=0, checkedFolder, undoSplit, literalJob=false, chooseProgram=false;
  function splitChoices() {
    return new Map(Array.from(by("jobRepeated").querySelectorAll("select"),s=>[s.dataset.signature,s.value]));
  }
  function jobValues() {
    return {choices:splitChoices(),literal:literalJob,command:by("jobCommand").value,folder:by("jobFolder").value,args:jobArguments()};
  }
  function loadJobValues({command="",folder="",args=[],literal=false,choices=new Map()}={}) {
    literalJob=literal;
    by("jobCommand").value=command;
    by("jobFolder").value=folder;
    argRows.replaceChildren();
    for (const value of args) appendArgument(value);
    numberArguments();
    undoSplit=checkedFolder=undefined;
    ++folderTicket;
    updateJobPreview(choices);
  }
  function rememberJob() {
    if (!mailOwner) return;
    const draft=jobValues();
    if (draft.command || draft.folder || draft.args.length) jobDrafts.set(mailOwner,draft);
    else jobDrafts.delete(mailOwner);
  }
  click("jobClear",()=>{
    if (mailOwner) clearedJobs.set(mailOwner,[jobValues(),...(clearedJobs.get(mailOwner)||[])].slice(0,6));
    by("jobSaved").value="0";
    loadJobValues();rememberJob();by("jobCommand").focus();
  });
  function showCleared() {
    const saved=clearedJobs.get(mailOwner)?.[by("jobSaved").value];
    by("jobSavedPreview").textContent=saved?formatJobCommand(saved)+" · "+(saved.folder || "workspace root"):"";
    const parsed=saved && !saved.literal && splitJobCommand(saved.command);
    if (parsed) {
      const plan=jobSplitPlan(parsed.args,saved.args,saved.choices);
      const choices=plan.conflicts.map(({flag,choice,options})=>flag+" · "+options.find(([id])=>id===choice)[1]+
        (choice==="both"?" (review repeated values)":""));
      if (choices.length) by("jobSavedPreview").textContent+="\n"+choices.join(" · ")+"\nProposed split · "+
        formatJobCommand({command:parsed.command,args:plan.words.map(w=>w.token)});
    }
  }
  by("jobSaved").onchange=showCleared;
  click("jobUndoClear",()=>{
    const saved=clearedJobs.get(mailOwner), index=Number(by("jobSaved").value);
    if (!saved?.[index]) return;
    const [draft]=saved.splice(index,1);
    if (!by("jobClear").disabled) saved.unshift(jobValues());
    if (!saved.length) clearedJobs.delete(mailOwner);
    by("jobSaved").value="0";
    loadJobValues(draft);rememberJob();by("jobCommand").focus();
  });
  const forgotten=new Map();
  function forgetCommands(all) {
    const saved=clearedJobs.get(mailOwner);
    if (!saved) return;
    const index=all?0:by("jobSaved").selectedIndex;
    forgotten.set(mailOwner,{index,rows:saved.splice(index,all?saved.length:1)});
    if (!saved.length) clearedJobs.delete(mailOwner);
    updateJobPreview();by("jobUndoForget").focus();
  }
  click("jobForgetClear",()=>forgetCommands(false));
  click("jobForgetAll",()=>{
    by("jobForgetPrompt").textContent="Forget all "+by("jobSaved").length+" cleared job drafts for this chat?";
    by("jobForgetDialog").showModal();
  });
  click("jobKeepDrafts",()=>by("jobForgetDialog").close());
  click("jobForgetConfirmed",()=>{by("jobForgetDialog").close();forgetCommands(true);});
  click("jobUndoForget",()=>{
    const entry=forgotten.get(mailOwner);
    if (!entry) return;
    const saved=clearedJobs.get(mailOwner)||[];
    saved.splice(entry.index,0,...entry.rows);
    clearedJobs.set(mailOwner,saved);forgotten.delete(mailOwner);
    updateJobPreview();by("jobSaved").focus();
  });
  click("jobSplit",()=>{
    if (undoSplit) return loadJobValues(undoSplit);
    const original=jobValues(), split=splitJobCommand(original.command);
    if (!split || split.args.length+original.args.length>128) return;
    const args=jobSplitPlan(split.args,original.args,original.choices).words.map(w=>w.token);
    loadJobValues({...split,literal:true,args,folder:original.folder});
    undoSplit=original;
    updateJobPreview();
  });
  by("jobFolder").onblur=()=>{
    const field=by("jobFolder");
    if (field.value && field.validity.valid && jobWorkspace)
      post("checkJobFolder",{ticket:"folder-"+(++folderTicket),folder:field.value,conversationKey:actionConversationKey});
  };
  click("jobUseParent",()=>{
    by("jobFolder").value=checkedFolder.parent;
    checkedFolder=undefined;
    updateJobPreview();
    by("jobFolder").focus();
  });
  const programField=by("jobCommand"), longText=by("jobLongText");
  function editCommand(text) {
    programField.value=text;
    programField.dispatchEvent(new Event("input",{bubbles:true}));
  }
  const stepsPanel=by("jobSteps");
  function offerSteps(steps,lines=false) {
    stepsPanel.replaceChildren();
    stepsPanel.hidden=steps.length<2;
    if(stepsPanel.hidden) return;
    stepsPanel.append(lines?"Choose a line to edit. Other lines will be kept separately.":"Edit one command from this chain");
    steps.forEach((value,i)=>{
      const row=document.createElement("div");
      row.append(document.createTextNode((i+1)+" · "+value+" "));
      evidenceAction(row,"Use step "+(i+1),()=>{
        const rest=steps.filter((_,index)=>index!==i);
        const saved=clearedJobs.get(mailOwner)||[];
        if(lines && mailOwner) {
          const drafts=rest.map(command=>({command,args:[],folder:by("jobFolder").value,choices:new Map()}));
          clearedJobs.set(mailOwner,[...drafts,...saved]);
        }
        by("jobRemainder").hidden=false;
        by("jobRemainder").querySelector("pre").textContent=rest.join("\n");
        by("jobCopyRest").textContent="Copy remainder";
        editCommand(value);
        programField.focus();
      });
      stepsPanel.append(row);
    });
  }
  for(const input of [programField,longText]) input.addEventListener("paste",event=>{
    const text=event.clipboardData?.getData("text/plain");
    if(!text || !/[\r\n]/.test(text)) return;
    const lines=text.split(/\r\n?|\n/).map(x=>x.trim()).filter(Boolean);
    if(lines.length<2) return;
    event.preventDefault();
    offerSteps(lines,true);
    stepsPanel.querySelector("button")?.focus();
  });
  function reviewJobPairs() {
    const panel=by("jobPairReview"), args=jobArguments();
    panel.replaceChildren();
    for(const {flag,items,signature} of jobSplitPlan(args,[]).conflicts) {
      const row=document.createElement("div");
      row.append(flag+" appears "+items.length+" times. ");
      items.forEach((item,i)=>evidenceAction(row,"Keep "+flag+" "+(item.value ?? "#"+(i+1)),()=>{
        const plan=jobSplitPlan(args,[],new Map([[signature,String(i)]]));
        loadJobValues({...jobValues(),args:plan.words.map(w=>w.token)});
        rememberJob();
      }));
      evidenceAction(row,"Keep all "+flag,()=>row.remove());
      panel.append(row);
    }
    panel.hidden=!panel.childElementCount;
  }
  longText.oninput=()=>editCommand(longText.value.replace(/[\r\n]+/g," "));
  click("jobCopyRest",async()=>{
    const text=by("jobRemainder").querySelector("pre").textContent;
    if(window.codefactory?.copyText) await window.codefactory.copyText(text);
    else await navigator.clipboard.writeText(text);
    by("jobCopyRest").textContent="Copied";
  });
  click("jobCloseRest",()=>by("jobRemainder").hidden=true);
  function showRepairs(program,split,folder) {
    if(longText.value!==program) longText.value=program;
    by("jobLongHeading").textContent=(split?.command || program || "Program")+" · "+(folder || "workspace root");
    const repair=by("jobRepair");
    repair.replaceChildren();
    offerSteps(chooseProgram?commandSteps(program):[]);
    reviewJobPairs();
    if (!chooseProgram) return;
    const {quote,position,operator,offset}=jobSyntaxIssue(program);
    const input=by("jobLongEdit").open ? longText : programField;
    if (quote) {
      evidenceAction(repair,"Locate quote",()=>{
        input.focus();
        input.setSelectionRange(position-1,position);
      });
      evidenceAction(repair,"Append closing "+quote,()=>{
        editCommand(program+quote);
        input.focus();
        input.setSelectionRange(program.length,program.length+1);
      });
    } else if (["&&","||",";","|"].includes(operator) && program.slice(0,offset).trim() && program.slice(offset+operator.length).trim()) {
      evidenceAction(repair,"Keep first command only",()=>{
        by("jobRemainder").hidden=false;
        by("jobRemainder").querySelector("pre").textContent=program.slice(offset);
        by("jobCopyRest").textContent="Copy remainder";
        editCommand(program.slice(0,offset).trimEnd());
        input.focus();
      });
    }
  }
  function showRepeatedOptions(split,choices) {
    const panel=by("jobRepeated"), preview=by("jobSplitPreview");
    panel.replaceChildren();
    preview.textContent="";
    by("jobOriginal").hidden=!split || undoSplit || literalJob;
    by("jobSplit").disabled=false;
    if(!split || undoSplit) return;
    const render=()=>{
      by("jobSplit").disabled=[...panel.querySelectorAll("select")].some(select=>!select.value);
      const plan=jobSplitPlan(split.args,jobArguments(),splitChoices());
      const literal=formatJobCommand({command:by("jobCommand").value,args:[]});
      const heading="Program · "+split.command+" · "+plan.words.length+(plan.words.length===1?" argument":" arguments");
      const names={new:"New",old:"Existing",forwarded:"After --"};
      const command=formatJobCommand({command:split.command,args:plan.words.map(w=>w.token)});
      by("jobOriginal").querySelector("code").textContent=literal;
      preview.textContent=(literalJob?"Literal program · "+literal+"\nAlternative split · ":"Proposed split · ")+command+"\n"+
        (plan.omitted.length?"Omitted · "+plan.omitted.map(w=>JSON.stringify(w.token)).join(" ")+"\n":"")+heading+"\n"+
        plan.words.map(({token,source},i)=>(i+1)+" · "+names[source]+" · "+JSON.stringify(token)).join("\n");
    };
    const plan=jobSplitPlan(split.args,jobArguments(),choices);
    for(const {flag,items,signature,choice,options,reconsider} of plan.conflicts) {
      const row=document.createElement("label"), pick=document.createElement("select");
      row.textContent=flag+" · "+items.map(x=>{
        const position=x.index+1, previous=plan.original[x.index-1]?.token;
        const context=previous ? " after "+previous.slice(0,48) : " first";
        return (x.source==="new"?"Pasted":"Existing")+
          (x.value===undefined?" #"+position+context:" "+(x.value||'""'));
      }).join(" · ")+" ";
      if(items.every(x=>x.value===undefined)) row.append("Keep both preserves repetition. ");
      pick.dataset.signature=signature;
      for(const [key,label] of options) pick.add(new Option(label,key));
      if(reconsider) {
        const prompt=new Option("Values changed · Choose again","");
        prompt.disabled=true;
        pick.add(prompt,0);
      }
      pick.value=reconsider?"":choice;
      pick.onchange=()=>{render();rememberJob();};
      row.append(pick);panel.append(row);
    }
    render();
  }
  function updateJobPreview(choices) {
    const field=by("jobFolder"), folder=field.value, components=folder.split(/[\\/]/);
    const invalid=/^[\\/]/.test(folder) || /[:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(folder) || components.includes("..");
    if (checkedFolder?.value!==folder) checkedFolder=undefined;
    field.setCustomValidity(invalid ? "Enter a workspace-relative folder without '..'." : checkedFolder?.error || "");
    by("jobCorrection").hidden=!checkedFolder?.parent;
    const folderChoices=paths=>paths.map(path=>{
      const choice=document.createElement("button");
      choice.type="button";choice.textContent="Use "+path;
      choice.onclick=()=>{field.value=path;field.oninput();field.focus();field.onblur();};
      return choice;
    });
    by("jobNearby").replaceChildren(...folderChoices(checkedFolder?.nearby || []));
    if (checkedFolder?.parents) by("jobNearby").append(" Parent folders · ",...folderChoices(checkedFolder.parents));
    if (checkedFolder?.parent) by("jobUseParent").textContent="Use "+(checkedFolder.parent==="."?"workspace root":checkedFolder.parent);
    const separator=jobWorkspace?.includes("\\") ? "\\" : "/";
    const relative=components.filter(part=>part && part!==".").join(separator);
    by("jobDirectory").textContent=invalid ? field.validationMessage : !jobWorkspace ? "" :
      relative ? jobWorkspace.replace(/[\\/]$/,"")+separator+relative : jobWorkspace;
    const program=by("jobCommand").value;
    const split=splitJobCommand(program);
    const count=argRows.childElementCount;
    by("jobClear").disabled=!program && !folder && !count;
    by("jobRecovery").hidden=!clearedJobs.has(mailOwner);
    by("jobForgotten").hidden=!forgotten.has(mailOwner);
    by("jobForgetAll").hidden=!(clearedJobs.get(mailOwner)?.length>1);
    by("jobForgetAll").textContent="Forget all ("+(clearedJobs.get(mailOwner)?.length||0)+")";
    const select=by("jobSaved"), selected=select.value;
    select.replaceChildren(...(clearedJobs.get(mailOwner)||[]).map((draft,i)=>new Option((i+1)+" · "+jobDraftLabel(draft),i)));
    if (selected && select.options[Number(selected)]) select.value=selected;
    showCleared();
    by("jobUndoClear").textContent=by("jobClear").disabled?"Undo clear":"Exchange drafts";
    by("jobUndoClear").title="Restore the selected fields without starting a job. Keep any replacement in this list.";
    const issue=jobSyntaxWarning(program);
    const invalidQuote=issue.startsWith("Unclosed");
    chooseProgram=!literalJob && !undoSplit && (invalidQuote || (!!split && split.args.length+count<=128));
    by("jobArgumentWarning").textContent=chooseProgram?issue:"";
    by("jobSplit").hidden=invalidQuote && !undoSplit;
    by("jobLiteral").textContent=invalidQuote?"Confirm literal name":"Use literal program";
    by("jobLiteral").hidden=!chooseProgram;
    by("jobSplitOffer").hidden=!undoSplit && !chooseProgram && (!split || split.args.length+count>128);
    showRepairs(program,split,folder);
    showRepeatedOptions(split,choices instanceof Map?choices:splitChoices());
    by("jobSplit").textContent=undoSplit?"Undo split":"Split command";
    if (desktopJobs) {
      const preview=by("jobPreview"), error=by("jobFolderError");
      preview.hidden=!program.trim();
      if (preview.hidden) preview.open=false;
      error.hidden=field.validity.valid;
      error.textContent=field.validationMessage;
      const base=by("jobWorkspaceName");
      base.textContent=jobWorkspace ? " · "+(jobWorkspace.split(/[\\/]/).filter(Boolean).at(-1) || jobWorkspace) : "";
      base.title=jobWorkspace || "";
      by("jobWorkspacePath").textContent=jobWorkspace ? "Workspace root · "+jobWorkspace : "";
      const label=by("jobDirectoryLabel");
      label.textContent=!field.validity.valid?"Folder unavailable · Fix":relative && "In "+relative;
      label.classList.toggle("folder-error",!field.validity.valid);
      if (!field.validity.valid) {
        label.tabIndex=0;
        label.setAttribute("role","button");
      } else {
        label.removeAttribute("role");label.removeAttribute("tabindex");
      }
      label.onclick=event=>{
        if (field.validity.valid) return;
        event.preventDefault();field.focus();error.scrollIntoView({block:"center"});
      };
      label.onkeydown=event=>{if (event.key==="Enter" || event.key===" ") label.onclick(event);};
    }
    renderCommand();
    jobControls(jobPending);
  }
  const jobInputs=()=>Array.from(argRows.querySelectorAll("input"));
  function renderCommand() {
    const preview=by("jobCommandPreview"), {command,args}=jobValues();
    preview.replaceChildren();
    if (chooseProgram) {preview.textContent=by("jobArgumentWarning").textContent || "Choose Split command or Use literal program before review.";return;}
    if (!command.trim()) {preview.textContent=desktopJobs?"":"Enter a program.";return;}
    const inputs=jobInputs();
    for (const [i,row] of Array.from(argRows.children).entries()) {
      const pair=row.querySelector(".job-pair");
      pair.hidden=!jobOptionPair(args,i);
      pair.querySelector("button").disabled=i===0;
      pair.lastChild.disabled=i+2>=args.length;
    }
    [command,...args].forEach((value,i)=>{
      const part=document.createElement("span");
      if (i && inputs[i-1]===document.activeElement) part.className="job-highlight";
      part.textContent=formatJobCommand({command:value,args:[]});
      const role=!i?"Program":args.slice(0,i-1).includes("--")?"Forwarded":value==="--"?"End of options":
        jobOptionPair(args,i-2)?"Value after "+args[i-2]:value.startsWith("-")?"Option":"Argument";
      part.title=role;
      if (i) {
        preview.append(" ");
        argRows.children[i-1].querySelector("span").textContent="Argument "+i+(role==="Argument"?"":" · "+role);
      }
      preview.append(part);
    });
  }
  function numberArguments() {
    Array.from(argRows.children).forEach((row,index)=>{
      row.querySelector("span").textContent="Argument "+(index+1);
      const [,remove,insert,up,down,pair]=row.children;
      remove.setAttribute("aria-label","Remove argument "+(index+1));
      pair.setAttribute("aria-label","Move argument "+(index+1)+" with its value");
      insert.disabled=argRows.childElementCount>=128;
      up.disabled=!index;
      down.disabled=index===argRows.childElementCount-1;
      for (const button of [insert,up,down]) button.setAttribute("aria-label",button.title+" · Argument "+(index+1));
    });
    by("addJobArg").disabled=argRows.childElementCount>=128;
  }
  function appendArgument(value) {
    const row=document.createElement("div");
    const label=document.createElement("label");
    const input=document.createElement("input");
    input.placeholder="Empty argument";
    input.value=value;
    const remove=document.createElement("button");
    remove.type="button";
    remove.textContent="Remove";
    remove.onclick=()=>{
      const next=row.nextElementSibling || row.previousElementSibling;
      row.remove();
      undoSplit=undefined;
      numberArguments();
      updateJobPreview();
      (next?.querySelector("input") || by("addJobArg")).focus();
    };
    label.append(document.createElement("span"),input);
    const action=(title,symbol,run)=>{
      const button=document.createElement("button");
      button.type="button";button.title=title;button.textContent=symbol;button.onclick=run;
      return button;
    };
    const move=up=>{
      const other=up?row.previousElementSibling:row.nextElementSibling;
      if (!other) return;
      if (up) other.before(row);else other.after(row);
      undoSplit=undefined;
      numberArguments();updateJobPreview();input.focus();
    };
    const movePair=up=>{
      const args=jobArguments(), i=jobInputs().indexOf(input);
      if (!jobOptionPair(args,i)) return;
      const before=jobOptionPair(args,i-2), after=jobOptionPair(args,i+2);
      const at=up?i-(before?2:1):i+(after?2:1);
      if (at<0 || at>args.length-2) return;
      args.splice(at,0,...args.splice(i,2));
      loadJobValues({...jobValues(),args});jobInputs()[at].focus();
    };
    const pair=document.createElement("div");
    pair.className="job-pair";pair.hidden=true;
    pair.append(action("Move pair up (Alt+Shift+↑)","Pair ↑",()=>movePair(true)),action("Move pair down (Alt+Shift+↓)","Pair ↓",()=>movePair(false)));
    pair.setAttribute("role","group");
    input.onkeydown=e=>{
      if (e.altKey && ["ArrowUp","ArrowDown"].includes(e.key)) {e.preventDefault();(e.shiftKey?movePair:move)(e.key==="ArrowUp");}
    };
    const insert=action("Insert before","+",()=>{
      const next=appendArgument("");
      row.before(next.closest("div"));
      undoSplit=undefined;
      numberArguments();updateJobPreview();next.focus();
    });
    row.append(label,remove,insert,action("Move up (Alt+↑)","↑",()=>move(true)),action("Move down (Alt+↓)","↓",()=>move(false)),pair);
    argRows.append(row);
    return input;
  }
  click("addJobArg",()=>{
    undoSplit=undefined;
    const input=appendArgument("");
    numberArguments();
    updateJobPreview();
    input.focus();
  });
  function reuseCommand() {
    if (jobPending || !selectedJob || selectedJob.id!==by("jobList").value) return;
    editingJob=true;
    undoSplit=checkedFolder=undefined;
    literalJob=true;
    by("jobCommand").value=selectedJob.command;
    by("jobFolder").value=selectedJob.folder || "";
    argRows.replaceChildren();
    for (const value of selectedJob.args) appendArgument(value);
    numberArguments();
    updateJobPreview();
    say("jobsDialog","Command copied. Edit it or choose Review and start.");
    by("jobCommand").focus();
  }
  click("jobReuse",reuseCommand);
  let evidenceTicket=0, compareTicket;
  function evidenceNode(parent,tag,text) {
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  }
  function evidenceAction(parent,text,action) {
    const b=evidenceNode(parent,"button",text);
    b.type="button";
    b.onclick=action;
    return b;
  }
  function clearComparison() {
    compareTicket=undefined;
    by("failedRunHeading").hidden=true;
    by("jobUnique").checked=false;
    logPosition=-1;
    by("jobPassingLog").open=false;
    by("jobPassingLog").hidden=by("jobComparison").hidden=true;
    by("jobCurrentFiles").replaceChildren();
    by("jobBothFind").value=by("jobPassingOutput").textContent=by("jobDetails").textContent="";
  }
  function drawEvidence(m) {
    by("jobEvidence").textContent=m.error || [m.status,m.snapshotStatus,m.commit && "Tested commit · "+m.commit,
      m.currentCommit!==m.commit && m.currentCommit && "Current commit · "+m.currentCommit].filter(Boolean).join("\n");
    const files=by("jobCurrentFiles");
    files.replaceChildren();
    if (m.launchFiles) {
      const group=evidenceNode(files,"details","");
      const counts=new Map();
      for (const {kind} of m.launchFiles) counts.set(kind,1+(counts.get(kind)||0));
      const summary=Array.from(counts,([kind,n])=>n+" "+kind).join(" · ") || "No local edits recorded";
      evidenceNode(group,"summary","At launch · "+summary+(m.incomplete?" · Partial coverage":""));
      if (m.incomplete) evidenceNode(group,"p","Private, oversized or unavailable files may be omitted. Up to 256 paths are recorded.");
      for (const file of m.launchFiles) evidenceNode(group,"div",file.kind+" · "+file.path);
    }
    for (const {name,availability} of m.paths || []) {
      if (!desktopJobs || availability!=="open") evidenceNode(files,"div",name+(availability==="open"?"":" · "+availability));
      else evidenceAction(files,"Open "+name,()=>{
        const id=m.id,key=jobWorkspaceKey;
        by("jobsDialog").close();
        document.dispatchEvent(new CustomEvent("open-source-location",{detail:{workspaceKey:key,path:name,line:1}}));
        by("jobReturnRun")?.remove?.();
        const back=evidenceAction(by("backToChat")?.parentElement || by("prompt").parentElement,"Back to job · "+id.slice(0,8),()=>{
          back.remove(); if (key===jobWorkspaceKey) openJobs(id);
        });
        back.id="jobReturnRun";
        by("backToChat")?.before(back);
      });
    }
    for (const name of (m.changes || []).slice(m.paths?.length||0)) evidenceNode(files,"div",name);
  }
  let logPosition=-1;
  function searchJobLogs(step=0,keep=false) {
    const query=by("jobBothFind").value;
    const unique=by("jobUnique").checked;
    const shared=unique && new Set(by("jobPassingOutput").textContent.split(/\r?\n/).map(line=>line.trim()));
    const matches=[],counts=[];
    for(const id of ["jobPassingOutput","jobOutput"]) {
      const node=by(id),text=node.textContent;
      node.textContent="";
      const start=matches.length;
      let pos=0;
      if(query) {
        const pattern=new RegExp(query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,"\\$&"),"gi");
        for (const hit of text.matchAll(pattern)) {
          if(unique) {
            if(id==="jobPassingOutput") break;
            const end=text.indexOf("\n",hit.index);
            if(shared.has(text.slice(text.lastIndexOf("\n",hit.index-1)+1,end<0?undefined:end).trim())) continue;
          }
          if(matches.length-start>=1000) break;
          node.append(text.slice(pos,hit.index));
          matches.push(evidenceNode(node,"mark",hit[0]));
          pos=hit.index+hit[0].length;
        }
      }
      node.append(text.slice(pos));
      counts.push(matches.length-start);
    }
    by("jobPreviousHit").disabled=by("jobNextHit").disabled=!matches.length;
    logPosition=keep && logPosition<matches.length ? logPosition :
      step && matches.length ? ((logPosition<0 && step<0 ? 0 : logPosition)+step+matches.length)%matches.length :
        unique && matches.length ? 0 : -1;
    const count=n=>n===1000?"1,000+":String(n);
    by("jobLogMatches").textContent=query?"Pass "+count(counts[0])+" · Failure "+count(counts[1])+
      (logPosition<0?"":" · Match "+(logPosition+1)+" of "+matches.length+(logPosition<counts[0]?" · Passing run":" · Failed run")):"";
    if(logPosition<0) return;
    if(logPosition<counts[0]) by("jobPassingLog").open=true;
    const selected=matches[logPosition];
    selected.style.outline="2px solid currentColor";
    selected.scrollIntoView({block:"center"});
  }
  by("jobBothFind").oninput=()=>searchJobLogs();
  by("jobUnique").onchange=()=>searchJobLogs();
  click("jobPreviousHit",()=>searchJobLogs(-1));
  click("jobNextHit",()=>searchJobLogs(1));
  function drawRunComparison(m) {
    by("jobPassingLog").hidden=!m.baselineOutput;
    by("jobPassingOutput").textContent=m.baselineOutput || "";
    const info=m.comparisonInfo,delta=by("jobDelta");
    by("jobComparison").hidden=!info;
    if(!info) {
      evidenceNode(by("jobCurrentFiles"),"p",m.comparison || m.error);
      return;
    }
    delta.replaceChildren();
    const line=value=>evidenceNode(delta,"div",value);
    const describe=(title,run)=>{
      const duration=Date.parse(run.end)-Date.parse(run.start);
      return title+" · "+(run.id?.slice(0,8)||"Unknown run")+" · "+
        (Number.isFinite(duration)&&duration>=0 ? (duration/1000).toFixed(1)+" s" : "Duration unavailable");
    };
    by("jobPassingLog").querySelector("summary").textContent=describe("Passed",info.passed)+" · Open passing run output";
    by("failedRunHeading").textContent=describe("Failed",info.failed);
    by("failedRunHeading").hidden=false;
    const previous=info.passed.snapshot, current=info.failed.snapshot;
    if(previous && current && !previous.reason && !current.reason && previous.name===current.name) {
      const view=evidenceNode(delta,"details","");
      evidenceNode(view,"summary","Compare launch text · "+previous.name+(previous.text===current.text?" · Unchanged":" · Changed"));
      const pair=evidenceNode(view,"div","");
      pair.className="tree-pair";
      for(const [label,file] of [["Passed",previous],["Failed",current]]) {
        const col=evidenceNode(pair,"div","");
        evidenceNode(col,"strong",label+" at launch");
        evidenceNode(col,"pre",file.text || "(empty)");
      }
    } else {
      const saved=file=>file?.reason || file?.name || "No snapshot";
      line("Launch text unavailable · Pass — "+saved(previous)+" · Failure — "+saved(current));
    }
    line(info.changed.length ? "Different paths · "+info.changed.join(", ") : "No path differences recorded");
    for (const [label,run] of [["Passed",info.passed],["Failed",info.failed]]) {
      line(label+" · "+(run.diagnostic?.slice(0,500) || "No differing diagnostic"));
      const time=line("");
      for (const [name,date] of [["Started",run.start],["Finished",run.end]]) {
        const stamp=jobStart(date);
        if (!stamp) continue;
        const b=evidenceAction(time,name+" "+stamp.short,async()=>{
          if(window.codefactory?.copyText) await window.codefactory.copyText(stamp.iso);
          else await navigator.clipboard.writeText(stamp.iso);
          b.textContent="Copied UTC";
          setTimeout(()=>b.textContent=name+" "+stamp.short,1500);
        });
        b.title=stamp.iso+" · Copy UTC";
      }
    }
    line([info.sameCommand && "Same command and folder",info.sameCommit && "Same commit",info.partial && "Partial logs · Earlier output may be missing"].filter(Boolean).join(" · "));
    by("jobDetails").textContent=m.comparison;
    searchJobLogs(0,true);
  }
  function requestEvidence(compare) {
    if (!selectedJob) return;
    by("jobEvidence").hidden=false;
    by("jobEvidence").textContent="Checking changes…";
    by("jobCurrentFiles").replaceChildren();
    const ticket=++evidenceTicket;
    if(compare) compareTicket=ticket;
    post("jobEvidence",{id:selectedJob.id,ticket,compare});
  }
  click("jobInspectEvidence",()=>requestEvidence(false));
  click("jobCompare",()=>requestEvidence(true));
  by("jobFolder").oninput=()=>{++folderTicket;checkedFolder=undefined;undoSplit=undefined;updateJobPreview();};
  by("jobCommand").oninput=argRows.oninput=event=>{
    if (event?.target===by("jobCommand")) literalJob=false;
    undoSplit=undefined;updateJobPreview();
  };
  // The preview is also the disclosure target. Replacing the clicked span on blur
  // would interrupt the pointer event before the disclosure receives the click.
  function focusArgument(event) {
    const index=event.type==="focusin"?jobInputs().indexOf(event.target):-1;
    by("jobCommandPreview").querySelectorAll("span").forEach((part,i)=>{
      part.classList.toggle("job-highlight",index>=0 && i===index+1);
    });
  }
  argRows.addEventListener("focusin",focusArgument);
  argRows.addEventListener("focusout",focusArgument);
  click("jobLiteral",()=>{literalJob=true;updateJobPreview();});
  if (window.codefactory?.pickJobFolder) {
    by("jobBrowseFolder").hidden=false;
    click("jobBrowseFolder",async ()=>{
      const visit=jobDialogVisit;
      try {
        const folder=await window.codefactory.pickJobFolder();
        if (typeof folder==="string" && visit===jobDialogVisit && by("jobsDialog").open && !jobPending) {
          by("jobFolder").value=folder;
          updateJobPreview();
        }
      } catch (error) {
        if (visit===jobDialogVisit && by("jobsDialog").open) say("jobsDialog",error.message);
      }
    });
  }
  let refreshingJob;
  function requestJobs() {
    if (jobPending || !by("jobsDialog").open) return;
    const id=by("jobList").value;
    // Polls and repeated clicks must not invalidate a slow reply for this job.
    // Selection changes and explicit actions still get their own tickets.
    if (refreshingJob?.ticket===jobTicket && refreshingJob.id===id) return;
    refreshingJob={ticket:++jobTicket,id};
    post("jobList",refreshingJob);
  }
  function clearJobOutput() {
    evidenceTicket++;
    clearComparison();
    by("jobInspectEvidence").hidden=by("jobCompare").hidden=by("jobEvidence").hidden=true;
    selectedJob=undefined;
    by("jobState").textContent="";
    by("jobOutput").textContent="";
  }
  function openJobs(id,reuse=false) {
    editingJob=undefined;
    launchTicket=undefined;
    delete by("jobs").dataset.inspectedJob;
    const requested=id || by("jobList").value;
    clearJobOutput();
    by("jobList").replaceChildren();
    reuseId=reuse ? id : undefined;
    jobDialogVisit++;
    jobWorkspace=undefined;
    jobPending=false;updateJobPreview();
    by("jobsDialog").showModal(); say("jobsDialog","Loading jobs…");
    jobScope.options[0].disabled=!hasJobSession;
    jobScope.value=workspaceJobs && !hasJobSession ? "workspace" : "chat";
    if (jobScope.value==="workspace") return showJobScope();
    by("workspaceJobContent").hidden=true;
    by("chatJobContent").hidden=false;
    jobControls(true);
    // Only the first reply to an open action may set focus. Polling, refreshing
    // and returning from another scope must leave the user's current control alone.
    if (desktopJobs) jobDialogInitial={ticket:jobTicket+1,focus:document.activeElement};
    post("jobList",{ticket:++jobTicket,id:requested});
  }
  click("jobs",()=>openJobs(by("jobs").dataset.inspectedJob));
  if (by("jobMonitorReuse")) click("jobMonitorReuse",()=>openJobs(by("jobMonitorSelect").value,true));
    if (by("jobMonitorEvidence")) click("jobMonitorEvidence",()=>openJobs(by("jobMonitorSelect").value));
  by("jobsDialog").onclose=()=>clearTimeout(jobTimer);
  click("jobRefresh",()=>{
    if(!by("jobInspectEvidence").hidden) requestEvidence(!by("jobComparison").hidden);
    requestJobs();
  });
  by("jobList").onchange=()=>{
    editingJob=false;
    clearJobOutput();
    jobControls(jobPending);
    requestJobs();
  };
  click("jobStart",()=>{
    clearTimeout(jobTimer);
    jobControls(true); say("jobsDialog","Waiting for command review…");
    launchTicket=++jobTicket;
    post("jobStart",{ticket:launchTicket,snapshotPath:by("jobSnapshot").value.trim().replaceAll("\\","/"),command:by("jobCommand").value,args:jobArguments(),folder:by("jobFolder").value});
  });
  click("jobCancel",()=>{clearTimeout(jobTimer);jobControls(true);post("jobCancel",{ticket:++jobTicket,id:by("jobList").value});});
  const mailToggle=by("newMail"), inboxFirst=mailToggle.hidden===false;
  const mailDate=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});
  const recipientOf=key=>key.split("|")[0];
  const replyKey=(to,id)=>id?to+"|"+id:to;
  const sourceQuote=key=>mailMessages.find(note=>note.id && replyKey(note.from,note.id)===key)?.text ||
    (mailOwner && mailStore.quote(mailOwner,key)) || "";
  let focusedMail, inboxPosition=0;
  const discardedMail=new Map();
  let expandedQuote;
  const showSent=show=>{
    const panel=by("mailSent");
    by("sentTools").hidden=panel.hidden=!show;
    by("mailBack").hidden=true;
    if (inboxFirst) {
      by("mailSentToggle").setAttribute("aria-pressed",String(show));
      by("mailInboxToggle").setAttribute("aria-pressed",String(!show));
    } else by("mailSentToggle").textContent=show?"Inbox":"Sent";
    if (!show) return;
    panel.replaceChildren();
    const records=mailStore.sent(mailOwner);
    panel.append(records.length?"Accepted for delivery · Read status unknown · Last 50 on this device":"No sent messages on this device.");
    const recipients=by("sentTo"), selected=recipients.value;
    const ids=[...new Set(records.map(note=>note.to))];
    recipients.replaceChildren(new Option("All recipients",""),...ids.map(id=>new Option(mailLabels.get(id)||id,id)));
    if (ids.includes(selected)) recipients.value=selected;
    const match=(id,text)=>text.toLowerCase().includes(by(id).value.trim().toLowerCase());
    const matches=records.filter(note=>(!recipients.value || note.to===recipients.value) &&
      match("sentText",note.text) && match("sentQuote",note.reply?.text || ""));
    if (records.length && !matches.length) panel.append(document.createElement("p"),"No matching replies.");
    for (const note of matches) {
      const row=document.createElement("article"), label=document.createElement("strong"), body=document.createElement("p");
      label.textContent="To "+(mailLabels.get(note.to) || note.to)+" · "+mailDate.format(new Date(note.sentAt));
      body.textContent=note.text;
      row.append(label,body);
      if (note.reply) {
        const ref=replyReference(note.reply);
        ref.open=!!by("sentQuote").value;
        row.append(ref);
        const original=mailMessages.find(msg=>msg.id && msg.id===note.reply.id && msg.from===note.to);
        if (original) row.append(revealMail(original,true));
        else row.append(mailCursor?"Load older inbox messages to check for the original.":"Original no longer in this inbox.");
      }
      panel.append(row);
    }
  };
  by("sentTo").onchange=by("sentText").oninput=by("sentQuote").oninput=()=>showSent(true);
  function revealMail(note,sent) {
    const button=document.createElement("button");
    button.type="button";
    button.textContent=sent?"Show original":"Show in conversation messages";
    button.onclick=()=>{
      const row=by("inbox").children[mailMessages.indexOf(note)];
      if (!row) return;
      const sender=by("mailSender").value, query=by("mailQuery").value;
      showSent(false);
      by("mailQuery").value=by("mailSender").value="";
      filterInbox();
      const back=by("mailBack");
      back.hidden=false;
      back.textContent=sent?"Back to Sent":"Back to results";
      back.onclick=()=>{
        by("mailSender").value=sender;
        by("mailQuery").value=query;
        filterInbox();showSent(sent);
        (sent?by("sentText"):by("mailQuery")).focus();
      };
      row.tabIndex=-1;
      row.focus({preventScroll:true});row.scrollIntoView({block:"center"});
    };
    return button;
  }
  function replyReference(reply) {
    const details=document.createElement("details"), summary=document.createElement("summary");
    summary.textContent="In reply to · "+(reply.text?.slice(0,68) || "Original message unavailable")+(reply.text?.length>68?"…":"");
    details.append(summary,reply.text || "This message is no longer available.");
    return details;
  }
  if (inboxFirst) click("mailInboxToggle",()=>showSent(false));
  click("mailSentToggle",()=>showSent(inboxFirst || by("mailSent").hidden));
  click("mailFresh",()=>{
    if (pendingMail) return;
    // Keep an unaddressed draft separately when starting another blank message.
    rememberMailDraft();
    if (mailDrafts.has("")) {
      const key="|draft-"+crypto.randomUUID();
      const text=mailDrafts.get("");
      mailDrafts.set(key,text);mailDrafts.delete("");
      if (mailOwner) {mailStore.save(mailOwner,key,text);mailStore.save(mailOwner,"","");}
      if (!mailRecipient) by("mailText").value="";
    }
    addressMail("");showMailComposer(true);by("recipient").focus();
  });
  function recoverableMail() {
    return (discardedMail.get(mailOwner)||[]).filter(draft=>draft.until>Date.now());
  }
  // Keep the address and original reply id stable while distinguishing versions locally.
  const separateMailKey=key=>[recipientOf(key),key.split("|")[1]||"",crypto.randomUUID()].join("|");
  let plainQuote;
  by("mailPlain").onclick=()=>{
    plainQuote=plainQuote===mailRecipient?undefined:mailRecipient;
    mailControls();
  };
  function renderQuote(text) {
    const quote=by("mailQuote"), toggle=by("mailPlain");
    const plain=plainQuote===mailRecipient;
    toggle.hidden=quote.hidden;
    toggle.textContent=plain?"Formatted quote":"Plain text";
    quote.style.whiteSpace="pre-wrap";
    quote.textContent="Replying to · ";
    if(plain) {quote.append(text);return;}
    // Only format text nodes. No links, images, HTML or remote resources.
    const lines=text.split("\n");
    lines.forEach((line,i)=>{
      if(i) quote.append("\n");
      const content=line.replace(/^(\s*)[-*] /,"$1• ");
      for(const token of content.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/)) {
        const width=token.startsWith("**")?2:1;
        if(token.length<=2*width || !["*",String.fromCharCode(96)].includes(token[0]) || !token.endsWith(token[0])) {quote.append(token);continue;}
        const node=document.createElement(token[0]!=="*"?"code":width===2?"strong":"em");
        node.textContent=token.slice(width,-width);
        quote.append(node);
      }
    });
  }
  const continueMail=()=> {
    const value=by("mailText").value;
    if (!value) return "New message";
    const to=recipientOf(mailRecipient);
    const title=mailRecipients.get(to) || mailLabels.get(to) || (to?"Unavailable":"No recipient");
    const quote=sourceQuote(mailRecipient);
    const index=mailMessages.findIndex(note=>note.id===mailRecipient.split("|")[1] && note.from===to);
    const newer=index>0 && mailMessages.slice(0,index).some(note=>note.from===to);
    return "Continue draft · "+title.slice(0,32)+" · "+(quote?"“"+quote.trim().slice(0,36)+"”":value.trim().slice(0,22))+(newer?" · newer message":"");
  };
  function restoreMail(draft) {
    if (pendingMail || !draft || !recoverableMail().includes(draft)) return;
    rememberMailDraft();
    const key=mailDrafts.has(draft.key)?separateMailKey(draft.key):draft.key;
    if (mailOwner) {
      mailStore.setQuote(mailOwner,key,draft.quote);
      mailStore.save(mailOwner,key,draft.text);
    }
    mailDrafts.set(key,draft.text);
    if (mailRecipient===key) by("mailText").value=draft.text;
    discardedMail.set(mailOwner,discardedMail.get(mailOwner).filter(entry=>entry!==draft));
    addressMail(key);showMailComposer(true);by("mailText").focus();
  }
  click("mailUndo",()=>restoreMail(recoverableMail()[0]));
  click("mailExpand",()=>{
    const field=by("mailText"), start=field.selectionStart,end=field.selectionEnd;
    expandedQuote=expandedQuote===mailRecipient?undefined:mailRecipient;
    mailControls();field.focus();field.setSelectionRange(start,end);
  });
  click("mailReset",()=>{by("mailSender").value=by("mailQuery").value="";filterInbox();});
  function showMailComposer(open) {
    showSent(false);
    by("mailFresh").hidden=open || !inboxFirst || !by("mailText").value;
    if (!inboxFirst) return;
    const body=by("mailCompose").parentElement, toolbar=mailToggle.parentElement;
    by("mailHeading").textContent=open ? "New message" : "Conversation messages";
    if (open && by("mailCompose").hidden) inboxPosition=body.scrollTop;
    if (open) body.after(toolbar);
    else body.before(toolbar);
    by("mailCompose").hidden=!open;
    body.scrollTop=open?0:inboxPosition;
    if (open) by("mailDraftList").open=false;
    mailToggle.setAttribute("aria-expanded",String(open));
    mailToggle.textContent=open ? "Back to inbox" : continueMail();
  }
  if (inboxFirst) mailToggle.onclick=()=>{
    const opening=by("mailCompose").hidden;
    showMailComposer(opening);
    if (opening) (mailRecipient ? by("mailText") : by("recipient")).focus();
    else {mailToggle.focus();requestMail("inbox");}
  };
  let mailTransfer, inboxTimer;
  function showTransfer() {
    const panel=by("mailTransfer"), copy=mailTransfer;
    if(!panel) return;
    panel.replaceChildren();
    panel.hidden=!copy || copy.owner!==mailOwner || copy.key!==mailRecipient || !mailDrafts.has(copy.key);
    if(panel.hidden) return;
    panel.append((copy.moved?"Reply changed from ":"Copied from ")+(mailLabels.get(recipientOf(copy.from)) || "previous draft")+" ");
    evidenceAction(panel,copy.moved?"Return to previous quote":"Open original",()=>{
      rememberMailDraft();
      if(copy.moved && !mailDrafts.has(copy.from)) {
        const text=by("mailText").value;
        by("mailText").value="";
        addressMail(copy.from);by("mailText").value=text;rememberMailDraft();
      } else addressMail(copy.from);
      mailTransfer=undefined;
      mailControls();by("mailText").focus();
    });
    if(!copy.moved && copy.text===by("mailText").value) evidenceAction(panel,"Undo copy",()=>{
      by("mailText").value="";rememberMailDraft();
      mailTransfer=undefined;addressMail(copy.from);mailControls();by("mailText").focus();
    });
  }
  function mailControls() {
    showTransfer();
    by("refreshMail").disabled=by("olderMail").disabled=!!pendingMail;
    by("refreshMail").setAttribute("aria-busy",String(pendingMail?.type==="inbox"));
    const text=by("mailText").value, bytes=mailBytes(text), to=recipientOf(mailRecipient);
    by("sendMail").disabled=by("mailSwitch").open || !!pendingMail || bytes>4096 || !mailRecipients.has(to) || !text.trim();
    by("mailLimit").textContent=bytes+" / 4096 bytes"+(bytes>4096?" · Remove "+(bytes-4096)+" bytes to send":text && !mailRecipients.has(to)?" · Choose an available recipient":"");
    by("mailText").setAttribute("aria-invalid",String(bytes>4096));
    const excess=by("mailExcess");
    excess.hidden=bytes<=4096;
    if(!excess.hidden) {
      const cut=mailCutPoint(text);
      excess.textContent="Select excess · "+Array.from(text.slice(cut)).length+" characters";
      excess.onclick=()=>{
        const field=by("mailText");
        field.focus();field.setSelectionRange(mailCutPoint(field.value),field.value.length);
      };
    }
    const related=by("mailRelated");
    const source=mailMessages.findIndex(note=>note.id && replyKey(note.from,note.id)===mailRecipient);
    const newer=source>0?mailMessages.slice(0,source).filter(note=>note.from===to):[];
    related.hidden=!newer.length;
    if(related.dataset.key!==mailRecipient) related.open=false;
    related.dataset.key=mailRecipient;
    related.querySelector("summary").textContent=newer.length+" newer from this sender"+
      (newer.length?" · Latest · "+newer[0].text.slice(0,100):"");
    related.querySelector("div").replaceChildren(...newer.map((note,index)=>{
      const p=document.createElement("p");
      const stamp=new Date(note.sentAt);
      p.textContent=(index?"Earlier":"Latest")+" · "+(newer.length-index)+" of "+newer.length+" · "+
        (Number.isFinite(stamp.getTime())?stamp.toLocaleTimeString()+" · ":"")+note.text;
      if(note.id) {
        const replace=document.createElement("button");
        replace.type="button";
        replace.textContent="Reply to this instead";
        replace.onclick=()=>{
          const key=replyKey(note.from,note.id), text=by("mailText").value;
          const destination=mailDrafts.has(key) ? separateMailKey(key) : key;
          mailTransfer={owner:mailOwner,from:mailRecipient,key:destination,moved:true};
          by("mailText").value="";
          addressMail(destination);
          by("mailText").value=text;
          rememberMailDraft();
          mailControls();
          by("mailQuote").scrollIntoView({block:"nearest"});
          by("mailText").focus();
        };
        p.append(" ",replace);
      }
      return p;
    }));
    const quote=sourceQuote(mailRecipient);
    const expanded=expandedQuote===mailRecipient;
    by("mailQuote").hidden=!recipientOf(mailRecipient) || !mailRecipient.split("|")[1];
    renderQuote(quote.length>200 && !expanded?quote.slice(0,200)+"…":quote || "Earlier message");
    by("mailExpand").hidden=quote.length<=200;
    by("mailExpand").textContent=expanded?"Collapse message":"Show full message";
    by("mailExpand").setAttribute("aria-expanded",String(expanded));
    if (inboxFirst && by("mailCompose").hidden) {
      mailToggle.textContent=continueMail();
      by("mailFresh").hidden=!text;
    }
    const drafts=recoverableMail();
    by("mailUndo").hidden=by("mailRecovery").hidden=!drafts.length;
    by("mailUndo").disabled=!!pendingMail;
    by("mailRecoveries").replaceChildren(...drafts.map(draft=>{
      const button=document.createElement("button"), to=recipientOf(draft.key);
      button.type="button";button.disabled=!!pendingMail;
      button.textContent=[mailDrafts.has(draft.key)?"Restore as separate draft":"Restore",mailLabels.get(to)||to||"No recipient",draft.quote.slice(0,55),draft.text.slice(0,80)].filter(Boolean).join(" · ");
      button.onclick=()=>restoreMail(draft);
      return button;
    }));
    for(const reply of by("inbox").querySelectorAll("[data-draft]")) {
      const pending=mailDrafts.has(reply.dataset.draft);
      reply.textContent=pending?"Reply draft · Continue reply":"Reply";
      if(pending && reply.dataset.draft===mailRecipient) reply.setAttribute("aria-current","true");
      else reply.removeAttribute?.("aria-current");
      reply.setAttribute("aria-label",(pending?"Continue reply to ":"Reply to ")+reply.dataset.sender);
    }
    renderDrafts();
  }
  function rememberMailDraft() {
    const text=by("mailText").value;
    if ((mailDrafts.get(mailRecipient) || "")===text) return;
    if (text) mailDrafts.set(mailRecipient,text);
    else mailDrafts.delete(mailRecipient);
    if (mailOwner) {
      mailStore.save(mailOwner,mailRecipient,text);
      if (mailRecipient.includes("|")) mailStore.setQuote(mailOwner,mailRecipient,text?sourceQuote(mailRecipient):"");
    }
  }
  function addressMail(to,assignUnaddressed=false) {
    rememberMailDraft();
    if (assignUnaddressed && !recipientOf(mailRecipient) && to && !mailDrafts.has(to) && mailDrafts.has(mailRecipient)) {
      mailDrafts.set(to,mailDrafts.get(mailRecipient));
      mailDrafts.delete(mailRecipient);
      if (mailOwner) {
        mailStore.save(mailOwner,to,mailDrafts.get(to));
        mailStore.save(mailOwner,mailRecipient,"");
      }
    }
    mailRecipient=to;
    if (mailOwner) mailStore.select(mailOwner,to);
    by("recipient").value=recipientOf(to);
    by("mailText").value=mailDrafts.get(to) || "";
    mailControls();
  }
  const switchMail=by("mailSwitch");
  by("recipient").onchange=()=>{
    const to=by("recipient").value, text=by("mailText").value, existing=mailDrafts.get(to);
    if (!inboxFirst || !to || !text || (!existing && !recipientOf(mailRecipient))) return addressMail(to,true);
    const from=mailRecipient, owner=mailOwner;
    by("recipient").value=recipientOf(from);
    const identify=id=>id ? (mailRecipients.get(id) || "Chat")+" · "+id.slice(0,8) : "Unaddressed draft";
    by("mailSwitchHeading").replaceChildren("From "+identify(recipientOf(from)),document.createElement("br"),
      "To "+identify(to));
    by("mailSwitchHelp").textContent=sourceQuote(from) ? "Only your text is copied. The quoted message stays with the original draft." : "The original draft stays here.";
    by("mailSwitchTarget").textContent="Current text · "+text;
    by("mailSwitchExisting").textContent=existing?"Existing draft · "+existing:"Only the text will be copied. The original draft and any quote stay here.";
    const next=by("mailNextChange");
    next.hidden=true;
    if(existing && existing!==text) {
      const changes=changedWords(existing,text), targets=[];
      for(const [id,prefix,side] of [["mailSwitchTarget","Current text · ","value"],["mailSwitchExisting","Existing draft · ","old"]]) {
        const panel=by(id);
        panel.replaceChildren(prefix);
        let at=0;
        for(const part of changes) {
          if(part.same!==undefined) {panel.append(part.same);continue;}
          const diff=document.createElement("mark");
          diff.textContent=part[side] || "(absent)";
          diff.tabIndex=-1;
          panel.append(diff);
          if(side==="value") targets[at++]=diff;
        }
      }
      let pos=0;
      next.hidden=targets.length<2;
      next.onclick=()=>{targets[pos].focus();pos=(pos+1)%targets.length;};
    }
    by("mailOther").textContent=existing?"Open existing draft":"Start empty";
    by("mailCarry").textContent=(existing?"Copy as separate draft to ":"Copy text to ")+identify(to);
    by("mailStay").onclick=()=>switchMail.close();
    by("mailOther").onclick=()=>{switchMail.close();addressMail(to);};
    by("mailCarry").onclick=()=>{
      switchMail.close();
      if (mailOwner!==owner || mailRecipient!==from || !mailRecipients.has(to)) return;
      const key=mailDrafts.has(to)?separateMailKey(to):to;
      if (!recipientOf(from)) {
        mailDrafts.delete(from);
        if (owner) mailStore.save(owner,from,"");
        by("mailText").value="";
      }
      mailTransfer=recipientOf(from)?{owner:mailOwner,key,from,text}:undefined;
      addressMail(key);by("mailText").value=text;by("mailText").oninput();by("mailText").focus();
    };
    switchMail.showModal();
    by("sendMail").disabled=true;
  };
  switchMail.onclose=()=>mailControls();
  by("mailDialog").addEventListener("close",()=>{if(switchMail.open)switchMail.close();});
  by("mailText").oninput=()=>{rememberMailDraft();mailControls();};
  function renderDrafts() {
    const group=by("mailDraftList"), rows=by("mailDraftItems");
    group.hidden=!mailDrafts.size;
    by("mailDraftCount").textContent="Drafts · "+mailDrafts.size;
    rows.replaceChildren();
    for (const [key,text] of mailDrafts) {
      const row=document.createElement("div"), resume=document.createElement("button"), discard=document.createElement("button");
      const to=recipientOf(key), label=mailLabels.get(to) || (to?"Unavailable · "+to.slice(0,8):"No recipient");
      const quote=sourceQuote(key);
      if (key===mailRecipient) resume.setAttribute("aria-current","true");
      let start=0;
      for(const [other,body] of mailDrafts) {
        if(other===key || recipientOf(other)!==to || body===text) continue;
        let pos=0;
        while(pos<text.length && text[pos]===body[pos]) pos++;
        start=Math.max(start,pos-33);
      }
      const edited=mailOwner && mailStore.edited(mailOwner,key);
      const excerpt=(start?"…":"")+text.slice(start,start+74)+(text.length>start+74?"…":"");
      resume.title=text;
      resume.textContent=(key===mailRecipient?"Current · ":"")+label+(quote?" · Re “"+quote.slice(0,48)+"”":"")+" · "+excerpt+(edited?" · "+new Date(edited).toLocaleTimeString():"");
      resume.onclick=()=>{addressMail(key);showMailComposer(true);by("mailText").focus();};
      discard.textContent="Discard";
      discard.disabled=!!pendingMail;
      discard.setAttribute("aria-label","Discard draft · "+label);
      discard.onclick=()=>{
        const owner=mailOwner, draft={key,text,quote,until:Date.now()+60000};
        discardedMail.set(owner,[draft,...(discardedMail.get(owner)||[])].slice(0,12));
        setTimeout(()=>{
          const remaining=discardedMail.get(owner)?.filter(entry=>entry!==draft);
          if (remaining?.length) discardedMail.set(owner,remaining);
          else discardedMail.delete(owner);
          if (owner===mailOwner) mailControls();
        },60000);
        mailDrafts.delete(key);
        if (mailOwner) {mailStore.save(mailOwner,key,"");mailStore.setQuote(mailOwner,key,"");}
        if (mailRecipient===key) {
          mailRecipient="";
          by("recipient").value="";
          by("mailText").value=mailDrafts.get("") || "";
          mailStore.select(mailOwner,"");
        }
        mailControls();
      };
      row.append(resume,discard);
      if(text.length>74) {
        const view=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Full draft";
        view.append(summary,document.createTextNode(text));
        row.append(view);
      }
      if (mailRecipient!==key && !by("mailText").value) {
        const reuse=document.createElement("button");
        reuse.textContent="Reuse";
        reuse.title="Copy into the current empty draft";
        reuse.onclick=()=>{
          by("mailText").value=text;
          by("mailText").oninput();showMailComposer(true);by("mailText").focus();
        };
        row.append(reuse);
      }
      rows.append(row);
    }
  }
  function filterInbox() {
    const sender=by("mailSender").value, term=by("mailQuery").value.toLowerCase().trim();
    let count=0;
    mailMessages.forEach((note,i)=>{
      const row=by("inbox").children[i];
      row.hidden=!!((sender && sender!==note.from) || !note.text.toLowerCase().includes(term));
      if (!row.hidden) {
        count++;
        const body=row.querySelector(".mail-message");
        body.textContent=note.text;
        if (term) {
          const index=note.text.toLowerCase().indexOf(term), mark=document.createElement("mark");
          mark.textContent=note.text.slice(index,index+term.length);
          body.replaceChildren(note.text.slice(0,index),mark,note.text.slice(index+term.length));
        }
        if (term || sender) body.append(" ",revealMail(note,false));
      }
    });
    by("mailFilters").hidden=!mailMessages.length;
    by("mailMatches").textContent=count+" of "+mailMessages.length+(mailCursor?" · Older messages not searched":" · All messages searched");
    by("mailReset").hidden=!!count || !(term || sender);
    if (!by("mailReset").hidden) by("mailMatches").textContent="No loaded messages match "+[term && "“"+term+"”",sender && (mailLabels.get(sender)||sender)].filter(Boolean).join(" from ")+".";
    if (!term && !sender && focusedMail?.isConnected) focusedMail.scrollIntoView({block:"nearest"});
  }
  by("mailSender").onchange=by("mailQuery").oninput=filterInbox;
  function renderMail(m) {
    mailRecipients=new Map(m.recipients.map(s=>[s.sessionId,s.title || "Conversation"]));
    const options=[new Option("Choose a conversation…","")];
    for (const [id,title] of mailRecipients) {
      const label=title+" · "+id.slice(0,8);
      mailLabels.set(id,label);
      options.push(new Option(label,id));
    }
    for (const id of new Set([...mailDrafts.keys(),mailRecipient].map(recipientOf))) {
      if (id && !mailRecipients.has(id)) options.push(new Option("Unavailable · "+(mailLabels.get(id) || id.slice(0,8)),id));
    }
    by("recipient").replaceChildren(...options);
    by("recipient").value=recipientOf(mailRecipient);
    mailMessages=m.older ? mailMessages.concat(m.messages) : m.messages;
    mailCursor=m.before;
    const filter=by("mailSender"), prior=filter.value;
    const senders=[...new Set(mailMessages.map(note=>note.from))];
    filter.replaceChildren(new Option("All senders",""),...senders.map(id=>new Option(mailLabels.get(id) || id.slice(0,8),id)));
    filter.value=senders.includes(prior)?prior:"";
    mailControls();
    by("inbox").replaceChildren(...mailMessages.map(note=>{
      const row=document.createElement("article"), label=document.createElement("b"), body=document.createElement("span");
      const sender=mailRecipients.get(note.from);
      const senderName=sender || "Unavailable conversation · "+note.from.slice(0,8);
      label.textContent=senderName;
      if (inboxFirst) {
        const meta=document.createElement("div"), time=document.createElement("time");
        meta.className="mail-meta";
        const date=new Date(note.sentAt);
        time.dateTime=note.sentAt;
        time.textContent=Number.isFinite(date.getTime()) ? mailDate.format(date) : note.sentAt;
        if (sender) {
          const link=document.createElement("button");
          link.textContent=senderName;
          link.title="Open sender in a separate tab";
          link.onclick=()=>post("resume",{sessionId:note.from,openInTab:true,workspaceKey:jobWorkspaceKey});
          label.replaceChildren(link);
        }
        meta.append(label,time);
        row.append(meta);
      } else {
        label.textContent+=" · "+note.sentAt;
        row.append(label);
      }
      body.className="mail-message";body.textContent=note.text;
      const reply=document.createElement("button");
      reply.type="button"; reply.className="mail-reply";
      reply.textContent=sender ? "Reply" : "Sender unavailable";
      reply.disabled=!sender;
      if (sender) {
        reply.dataset.draft=replyKey(note.from,note.id);
        reply.dataset.sender=sender;
      }
      reply.onclick=()=>{
        if (!mailRecipients.has(note.from)) return;
        addressMail(replyKey(note.from,note.id));
        showMailComposer(true);
        by("mailText").focus();
      };
      row.onfocusin=()=>{focusedMail=row;};
      row.append(body,reply);
      if (note.reply) row.append(replyReference(note.reply));
      return row;
    }));
    mailControls();filterInbox();
  }
  function requestMail(type,fields={}) {
    if (pendingMail) return;
    pendingMail={type,ticket:"mail-"+ ++mailTicket,to:mailRecipient,text:fields.text};
    mailControls();
    say("mailDialog",type==="sendMessage"?"Sending message…":"Loading messages…");
    post(type,{...fields,conversationKey:actionConversationKey,ticket:pendingMail.ticket});
  }
  function clearDeliveredDraft(owner,to,text) {
    if (owner===mailOwner) rememberMailDraft();
    if (owner && mailStore.text(owner,to)===text) {mailStore.save(owner,to,"");mailStore.setQuote(owner,to,"");}
    if (owner!==mailOwner || mailDrafts.get(to)!==text) return;
    mailDrafts.delete(to);
    if (mailRecipient===to) {
      mailRecipient="";
      by("recipient").value="";
      by("mailText").value=mailDrafts.get("") || "";
      if (owner) mailStore.select(owner,"");
      mailControls();
      if (inboxFirst && !by("mailText").value) {
        const returnFocus=by("mailDialog").open && !by("mailCompose").hidden;
        showMailComposer(false);
        if (returnFocus) mailToggle.focus();
      }
    }
  }
  click("mail",()=>{
    if (mailOwner) {
      mailDrafts.clear();
      for (const id of mailStore.recipients(mailOwner)) mailDrafts.set(id,mailStore.text(mailOwner,id));
      mailRecipient=mailStore.selected(mailOwner);
      by("mailText").value=mailDrafts.get(mailRecipient) || "";
    }
    if (!pendingMail && !by("mailText").value) addressMail("");
    showMailComposer(false);
    by("mailDialog").showModal();
    clearInterval(inboxTimer);
    inboxTimer=setInterval(()=>{
      if(!by("mailDialog").open || by("mailCompose").hidden || pendingMail || switchMail.open || !mailOwner) return;
      post("inbox",{conversationKey:actionConversationKey,ticket:"watch-"+ ++mailTicket});
    },2500);
    requestMail("inbox");
  });
  by("mailDialog").addEventListener("close",()=>clearInterval(inboxTimer));
  click("refreshMail",()=>requestMail("inbox"));
  click("olderMail",()=>requestMail("inbox",{before:mailCursor}));
  click("sendMail",()=>{
    const to=recipientOf(mailRecipient), text=by("mailText").value;
    if (mailRecipients.has(to) && text.trim() && mailBytes(text)<=4096)
      requestMail("sendMessage",{to,text,...(mailRecipient.split("|")[1] && {replyId:mailRecipient.split("|")[1]})});
  });
  function receive(m) {
    if (m.type==="location") {
      if (mailOwner!==m.draftKey) {
        rememberJob();
        if (mailOwner || jobDrafts.has(m.draftKey)) loadJobValues(jobDrafts.get(m.draftKey));
      }
      if (mailOwner!==m.draftKey) {
        by("jobReturnRun")?.remove?.();
        by("jobRemainder").hidden=true;
        by("jobRemainder").querySelector("pre").textContent="";
      }
      if(mailOwner!==m.draftKey) {mailTransfer=undefined;mailTicket++;}
      mailOwner=m.draftKey;
      jobWorkspaceKey=m.hasWorkspace ? m.workspaceKey : undefined;
    } else if (m.type==="deletedChatDraft") {
      jobDrafts.delete(m.draftKey);clearedJobs.delete(m.draftKey);restartChoices.delete(m.draftKey);
      discardedMail.delete(m.draftKey);mailStore.discard(m.draftKey);
    } else if (m.type==="mailDelivered") {
      if (m.delivered) {
        try { mailStore.record(m.draftKey,m.delivered); }
        catch { by("mailSentToggle").title="Latest delivery could not be saved locally."; }
      }
      clearDeliveredDraft(m.draftKey,replyKey(m.to,m.replyId),m.text);
      if (pendingMail && m.ticket===pendingMail.ticket) pendingMail.delivered=true;
    } else if (m.type==="running" || m.type==="finished") {
      actionConversationKey=m.conversationKey;
      running=m.type==="running";jobControls(jobPending);
    } else if (m.type==="ready") {
      actionConversationKey=m.conversationKey;
      hasJobSession=!!(m.hasJobSession || m.sessionId);
      by("jobs").hidden=!(hasJobSession || (workspaceJobs && jobWorkspaceKey));
      for (const id of ["restart","mail"]) by(id).hidden=!m.sessionId;
    } else if (m.type==="clear") {
      rememberJob();
      ++folderTicket;
      mailOwner=undefined;
      actionConversationKey=undefined;
      restartTicket++;
      for (const dialog of dialogs) if (by(dialog).open) by(dialog).close();
      selectedJob=undefined;
      by("jobCommand").value="";
      by("jobFolder").value="";
      jobWorkspace=undefined;
      by("jobSnapshot").value="";
      hasJobSession=false;
      argRows.replaceChildren();
      numberArguments();
      for (const id of ["restart","jobs","mail"]) by(id).hidden=true;
      by("mailText").value=""; review=undefined;
      by("mailQuery").value=by("mailSender").value="";
      by("sentQuote").value=by("sentText").value=by("sentTo").value="";
      inboxPosition=0;focusedMail=undefined;
      mailRecipient=""; mailMessages=[]; mailRecipients.clear(); mailDrafts.clear(); mailLabels.clear();
      pendingMail=mailCursor=undefined;
      by("inbox").replaceChildren();
      by("recipient").replaceChildren();
      by("olderMail").hidden=true;
    } else if (m.type==="restartExported" && m.conversationKey===actionConversationKey && m.restartTicket===restartTicket && by("restartDialog").open) {
      by("restartLinkStatus").textContent=m.copied ? "Copied transcript file link." : "";
    } else if (m.type==="restartPoints" && m.restartTicket===restartTicket && by("restartDialog").open) {
      restartSessionId=m.sessionId;
      turnPoints=m.points;
      const choice=requestedIndex===undefined && restartChoices.get(mailOwner);
      const point=requestedIndex!==undefined?m.points.find(p=>p.index===requestedIndex):m.points.find(p=>String(p.turn)===choice?.turn);
      if (requestedIndex!==undefined && !point) { say("restartDialog","This message is no longer available."); return; }
      if (point && choice?.summary && by("restartSummary") && !by("restartSummary").disabled) by("restartSummary").checked=true;
      filterTurns(point ? String(point.turn) : "");
      chosenTurn=turnList.value;rememberRestart();
    } else if (m.type==="restartReview" && m.restartTicket===restartTicket &&
        by("restartDialog").open && Number(by("restartTurn").value)===m.turn) {
      review=m;
      if (restoreSelection) {
        restoreSelection.render(m);
        say("restartDialog",restoreNotice);
      } else {
        by("restoreDiff").textContent=m.files.map(f=>[f.action+" "+f.path+(f.conflict?" (changed since edit)":""),f.diff].join("\n")).concat(m.unavailable).join("\n\n");
        say("restartDialog",m.files.length?"Review each file before restoring.":"No recorded file changes to restore.");
        by("forkRestore").disabled=!m.canRestore||!m.files.length;
      }
      by("forkKeep").disabled=false;
      if (requestedIndex!==undefined && document.activeElement===by("restartTurn")) by("forkKeep").focus();
      requestedIndex=undefined;
    } else if (m.type==="restartDraft") {draft(m.prompt);}
    else if (m.type==="jobFolderCheck" && m.ticket==="folder-"+folderTicket) {
      checkedFolder={value:by("jobFolder").value,...m};
      updateJobPreview();
    } else if (m.type==="jobEvidence" && selectedJob?.id===m.id && by("jobsDialog").open) {
      if (m.ticket===evidenceTicket) drawEvidence(m);
      if (m.ticket===compareTicket) drawRunComparison(m);
    } else if (m.type==="jobs" && m.ticket===jobTicket && by("jobsDialog").open) {
      refreshingJob=undefined;
      clearTimeout(jobTimer);
      jobWorkspace=m.workspace;
      updateJobPreview();
      by("jobList").replaceChildren(...m.items.map(item=>{
        const command=formatJobCommand(item);
        const preview=command.length>120?command.slice(0,119)+"…":command;
        const start=jobStart(item.startedAt);
        const option=new Option([preview,item.state,start?.short,item.id.slice(0,8)].filter(Boolean).join(" · "),item.id);
        option.title=start ? command+" · Started "+start.exact : command;
        return option;
      }));
      if (m.id) by("jobList").value=m.id;
      const newResult=selectedJob?.id!==m.id || selectedJob?.state!==m.output?.state;
      if (newResult) {evidenceTicket++;clearComparison();by("jobEvidence").hidden=true;}
      selectedJob=m.output || m.items.find(j=>j.id===m.id);
      by("jobInspectEvidence").hidden=!["succeeded","failed"].includes(selectedJob?.state);
      by("jobCompare").hidden=selectedJob?.state!=="failed";
      if (newResult && selectedJob?.commit && !by("jobInspectEvidence").hidden) by("jobInspectEvidence").click();
      if (m.ticket===launchTicket) {by("jobSnapshot").value="";editingJob=undefined;clearedJobs.delete(mailOwner);by("jobRecovery").hidden=true;}
      by("jobState").textContent=selectedJob?.state || "";
      if (desktopJobs && selectedJob) {
        by("jobResultCommand").textContent=formatJobCommand(selectedJob);
        by("jobState").dataset.state=selectedJob.state;
        if (selectedJob.exitCode!=null) by("jobState").textContent+=" · exit "+selectedJob.exitCode;
        else if (selectedJob.signal) by("jobState").textContent+=" · "+selectedJob.signal;
        by("jobState").prepend(jobStatusIcon(selectedJob.state));
      }
      const latestOutput=[m.output?.truncated && "[Earlier output omitted]",m.output?.output,m.output?.error].filter(Boolean).join("\n");
      if (by("jobOutput").textContent!==latestOutput) by("jobOutput").textContent=latestOutput;
      jobControls(false);say("jobsDialog",m.items.length?"":"No background jobs.",desktopJobs && !m.items.length);
      if (jobDialogInitial?.ticket===m.ticket && !selectedJob && !by("jobLaunch").hidden &&
          (document.activeElement===jobDialogInitial.focus || document.activeElement===document.body))
        by("jobCommand").focus();
      if (reuseId) {
        if (reuseId===selectedJob?.id) reuseCommand();
        else say("jobsDialog","The inspected job is no longer available.");
        reuseId=undefined;
      }
      if (m.items.some(j=>["running","starting"].includes(j.state))) jobTimer=setTimeout(requestJobs,1500);
    } else if (m.type==="inbox" && m.ticket==="watch-"+mailTicket && by("mailDialog").open && !pendingMail) {
      if(m.messages?.some(note=>!mailMessages.some(old=>old.id===note.id))) {
        const unseen=m.messages.filter(note=>!mailMessages.some(old=>old.id===note.id));
        renderMail({...m,messages:[...unseen,...mailMessages],before:mailCursor});
      }
    } else if (m.type==="inbox" && pendingMail && m.ticket===pendingMail.ticket) {
      if (m.sent && !pendingMail.delivered) clearDeliveredDraft(mailOwner,pendingMail.to,pendingMail.text);
      pendingMail=undefined;
      if (m.refreshFailed) {
        by("recipient").value=recipientOf(mailRecipient);
        mailControls();
        say("mailDialog","Message sent. The inbox couldn’t refresh. Select Refresh inbox to try again.");
        return;
      }
      renderMail(m);
      mailCursor=m.before;by("olderMail").hidden=!mailCursor;
      const empty=!by("inbox").childElementCount && !m.sent;
      if (inboxFirst && empty) {
        const heading=document.createElement("strong");
        heading.className="empty-heading";
        heading.textContent="No incoming messages";
        by("inbox").replaceChildren(heading,"Messages from other conversations appear here.");
      }
      say("mailDialog",m.sent?"Message sent.":!inboxFirst && empty?"No messages received.":"");
    } else if (m.type==="error") {
      if (pendingMail && m.ticket===pendingMail.ticket) {
        pendingMail=undefined;
        mailControls();
      }
      if (m.ticket===jobTicket && by("jobsDialog").open) {
        refreshingJob=undefined;
        jobControls(false);
        say("jobsDialog",m.message);
      }
      if (review && by("restartDialog").open) {
        preview();
        restoreNotice=m.message;
      }
    }
  }
  return {receive,openRestart};
}
