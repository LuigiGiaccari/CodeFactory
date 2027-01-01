// Multiple picked mentions may refer to a single immutable excerpt. Offsets
// refer to the expanded draft so folding a paste is harmless.
function mentionAttachmentLinks(by,post,draft) {
  const field=by("prompt"), choice=by("mentionAttachmentChoice");
  let scope, records=[], previous="", selection, removed, undoEdit, pendingId, swapped, mentionUndo;
  const removals=new Map(), receipts=new Map();
  let group, chips=[], costs=new Map(), project;
  const summary=by("mentionGroup");
  function restoreChoices(one) {
    if (!group || pendingId) return;
    if (!group.ids.length) return finishGroup();
    pendingId=group.ids[0];
    group.restoringOne=!!one;
    summary.hidden=true;
    post("undoAttachmentRemoval",{id:pendingId,draftKey:scope,one});
    draft.refresh();
  }
  function finishGroup() {
    const restored=group.saved.filter(item=>chips.some(chip=>chip.id===item.id) &&
      !records.some(row=>row.id===item.id && row.at!==null));
    group=undefined;
    records=records.filter(row=>!restored.some(item=>item.id===row.id));
    records.push(...restored);
    save();draft.refresh();field.focus();
  }
  const unresolved=()=>records.find(item=>!item.independent && item.at===null && !records.some(other=>other.id===item.id && other.at!==null));
  function inspectChoice(id,token,origin,select) {
    const dialog=by("mentionReadOnly"), status=by("mentionPreviewChoice");
    dialog.dataset.id=id;
    by("mentionReadHeading").textContent=token;
    dialog.querySelector("pre").textContent="Loading snapshot…";
    const nav=by("mentionPreviewNav"), controls=Array.from(by("mentionDecisions").querySelectorAll("select"));
    const next=by("mentionPreviewPending"), at=controls.indexOf(select);
    nav.hidden=at<0 || controls.length<2;
    const jump=index=>controls[(index+controls.length)%controls.length].previousElementSibling.click();
    by("mentionPreviewPrev").onclick=()=>jump(at-1);
    by("mentionPreviewNext").onclick=()=>jump(at+1);
    function describe() {
      const remaining=controls.slice(at+1).concat(controls.slice(0,at)).find(control=>!control.value);
      next.disabled=!remaining;
      next.onclick=()=>jump(controls.indexOf(remaining));
      status.textContent=select ? (at+1)+" of "+controls.length+" · Pending · "+(select.value || "undecided") : "Removed · excluded from this message";
    }
    for (const action of ["Keep","Remove"]) {
      const button=by("mentionPreview"+action);
      button.hidden=!select;
      button.onclick=()=>{
        if (!select?.isConnected) return;
        select.value=action.toLowerCase();
        select.onchange();
        describe();
      };
    }
    describe();
    if (!dialog.open) dialog.showModal();
    dialog.onclose=()=>origin.focus();
    post("attachmentPreview",select ? {id} : {id,removedChoice:true,draftKey:scope});
  }
  function occurrences(token) {
    const value=field.value, offsets=[];
    let i=0;
    while ((i=value.indexOf(token,i))>=0) {
      if ((!i || /\s/.test(value[i-1])) && !/[\w/\\.#-]/u.test(value[i+token.length] || "")) offsets.push(i);
      i+=token.length;
    }
    return offsets;
  }
  function dangling() {
    if (!group || pendingId) return [];
    return group.ids.flatMap(id=>{
      const row=group.saved.find(item=>item.id===id && !records.some(r=>r.token===item.token) &&
        !group.plain?.has(item.token) && occurrences(item.token).length);
      return row ? [row] : [];
    });
  }
  const strip=by("mentionLinks"), recovery=by("mentionRecovery"), range=by("mentionRange");
  const originalCheck=field.spellcheck, ink=by("mentionInk");
  let spellingRanges=[];
  function scrollReferences() {
    ink.scrollTop=field.scrollTop;
    ink.scrollLeft=field.scrollLeft;
  }
  function checkSpelling() {
    // A native textarea exposes a single spellcheck flag. Limit the pause to a caret or selection
    // inside one file token, so checking remains enabled while writing ordinary prose.
    const inside=spellingRanges.some(([start,end])=>field.selectionStart>=start && field.selectionEnd<=end);
    const enabled=originalCheck && !inside;
    if (enabled!==field.spellcheck) field.spellcheck=enabled;
  }
  if (ink && typeof ResizeObserver!=="undefined") {
    new ResizeObserver(()=>{
      ink.style.width=field.clientWidth+"px";
      ink.style.height=field.clientHeight+"px";
      scrollReferences();
    }).observe(field);
    field.addEventListener("scroll",scrollReferences);
    field.addEventListener("selectionchange",checkSpelling);
  }
  let compare, sequence=0;
  function showReferences(missing) {
    strip.replaceChildren();
    recovery.replaceChildren();
    const references=Array.from(field.value.matchAll(/(?:^|(?<=\s))@(?:"[^"\n]+"|[^\s#,:;!?]+)(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)?/gu));
    const known=references.filter(([token])=>token.includes(".") || token.includes("/") || records.some(row=>row.token===token));
    spellingRanges=known.map(match=>[match.index,match.index+match[0].length]);
    checkSpelling();
    ink.replaceChildren();
    ink.hidden=!known.length;
    let last=0;
    for (const match of known.slice(0,40)) {
      const token=match[0], offset=draft.offset(match.index), button=document.createElement("button");
      const linked=records.some(row=>row.at===offset && row.token===token);
      const pending=!linked && [...missing.values()].some(row=>row.token===token);
      const mark=document.createElement("span");
      mark.toggleAttribute("data-plain",!linked);
      mark.textContent=token;
      ink.append(field.value.slice(last,match.index),mark);
      last=match.index+token.length;
      button.type="button";
      button.toggleAttribute("data-plain",!linked);
      button.textContent=(linked ? "Linked" : pending ? "Pending" : "Plain text")+" · "+token;
      button.title=linked ? "This reference includes its saved attachment." :
        pending ? "Choose whether to reconnect the saved attachment." : "This reference sends only the typed text.";
      button.setAttribute("aria-label",button.textContent+". "+button.title);
      button.onclick=()=>{field.focus();field.setSelectionRange(match.index,match.index+token.length);};
      strip.append(button);
    }
    if (last) {
      ink.append(field.value.slice(last),field.value.endsWith("\n") ? "\u200b" : "");
      scrollReferences();
    }
    strip.hidden=!strip.childElementCount;
    const exact=[];
    for (const row of missing.values()) {
      if (!chips.some(chip=>chip.id===row.id && chip.kind!=="missing")) continue;
      const hits=occurrences(row.token);
      if (hits.length===1 && records.filter(other=>other.token===row.token).length===1) exact.push([row,hits[0]]);
      const parent=/^@(.+)#L\d+(?:-L\d+)?$/.exec(row.token)?.[1];
      if (!parent || hits.length) continue;
      const proposed=known.filter(([token])=>token.startsWith("@"+parent) &&
        /^(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)$/.test(token.slice(1+parent.length)));
      if (proposed.length!==1 || records.some(other=>other!==row && other.token===proposed[0][0])) continue;
      const token=proposed[0][0], start=proposed[0].index;
      const review=document.createElement("button");
      review.type="button";
      review.textContent="Compare "+row.token+" → "+token;
      review.onclick=()=>{
        const request="compare-"+(++sequence);
        compare={request,row,start,token,original:field.value};
        range.querySelector("pre").textContent="";
        range.querySelector("[role=status]").textContent="Loading lines…";
        by("mentionRangeApply").disabled=true;
        by("mentionRangeCancel").onclick=()=>range.close();
        range.showModal();
        post("findMentions",{query:token.slice(1).replace(/#L(\d+)(?:-L?(\d+))?$/,(_,a,b)=>":"+a+(b ? "-"+b : "")),
          request,editedId:row.id,compare:true,draftKey:scope});
      };
      recovery.append(review);
    }
    if (exact.length) {
      const reconnect=document.createElement("button");
      reconnect.type="button";
      reconnect.textContent="Reconnect "+exact.length+" exact "+(exact.length===1 ? "match" : "matches");
      reconnect.title=exact.map(([row])=>row.token).join("\n");
      reconnect.onclick=()=>{
        if (field.readOnly || pendingId) return;
        for (const [row,start] of exact) {
          if (!records.includes(row) || occurrences(row.token).length!==1 || !field.value.startsWith(row.token,start)) continue;
          row.at=draft.offset(start);
          delete row.editedAt;
          delete row.decision;
        }
        save();draft.refresh();field.focus();
      };
      recovery.prepend(reconnect);
    }
    recovery.hidden=!recovery.childElementCount;
  }
  function reviewRange(m) {
    if (!compare || !range.open || m.request!==compare.request || m.draftKey!==scope) return;
    const {row,original,token}=compare;
    const index=m.items.findIndex(item=>item.combine===row.id && item.update?.current!==undefined);
    const item=m.items[index], status=range.querySelector("[role=status]");
    if (!item || original!==field.value || !records.includes(row)) {
      status.textContent=m.error || "This range is unavailable or the source changed. Pick the reference again.";
      return;
    }
    status.textContent="Replace "+row.token+" with "+token+"?";
    range.querySelector("pre").textContent=row.token+" · saved\n"+item.update.previous+"\n\n"+token+" · proposed\n"+item.update.current;
    const apply=by("mentionRangeApply");
    apply.disabled=false;
    apply.onclick=()=>{
      if (original!==field.value || !records.includes(row) || field.readOnly || pendingId) return;
      pendingId=row.id;
      compare.applying=true;
      range.close();
      post("attachMention",{index,token:m.token});
      draft.refresh();
    };
  }
  let choicesSnapshot;
  function draw() {
    project=undefined;
    if (summary) {
      const alerts=by("mentionDangling"), unmatched=dangling();
      alerts.hidden=!unmatched.length;
      alerts.replaceChildren(...unmatched.map(row=>{
        const item=document.createElement("div"), restore=document.createElement("button"), plain=document.createElement("button");
        restore.type=plain.type="button";
        restore.textContent="Restore saved copy";
        plain.textContent="Keep plain text";
        restore.onclick=()=>restoreChoices(row.id);
        plain.onclick=()=>{
          (group.plain ??=new Set()).add(row.token);
          draw();draft.refresh();
        };
        item.append(row.token+" was removed. ",restore,plain);
        return item;
      }));
      const strip=by("mentionIndependent");
      const independent=new Map(records.filter(item=>item.independent && item.at===null).map(row=>[row.id,row]));
      strip.hidden=!independent.size;
      strip.replaceChildren(...Array.from(independent,([id,row])=>{
        const item=document.createElement("div"), insert=document.createElement("button");
        insert.type="button";
        insert.textContent="Insert reference";
        insert.onclick=()=>{
          if (field.readOnly || field.disabled || !chips.some(chip=>chip.id===id)) return;
          const start=field.selectionEnd, prefix=start && !/\s/.test(field.value[start-1]) ? " " : "";
          const text=prefix+row.token+" ";
          if (field.value.length+text.length>field.maxLength) return;
          const at=draft.offset(start)+prefix.length;
          remember(start,start);
          field.setRangeText(text,start,start,"end");
          field.dispatchEvent(new Event("input",{bubbles:true}));
          add(id,row.token,at);
          field.focus();
        };
        insert.setAttribute("aria-label","Insert reference for "+row.token);
        item.append("Kept independently · "+row.token+" ");
        const offsets=occurrences(row.token);
        if (!offsets.length) item.append(insert);
        else {
          const pick=document.createElement("select"), link=document.createElement("button");
          if (offsets.length>1) {
            pick.setAttribute("aria-label","Choose occurrence of "+row.token);
            offsets.forEach((offset,i)=>pick.add(new Option("Occurrence "+(i+1)+" · character "+(offset+1),offset)));
            item.append(pick);
          }
          link.type="button";
          link.textContent="Link here";
          link.setAttribute("aria-label","Link here · "+row.token);
          link.onclick=()=>{
            const offset=offsets.length>1 ? Number(pick.value) : offsets[0];
            if (field.readOnly || field.disabled || !chips.some(chip=>chip.id===id) || !field.value.startsWith(row.token,offset)) return;
            add(id,row.token,draft.offset(offset));
            field.focus();field.setSelectionRange(offset,offset+row.token.length);
          };
          item.append(link);
        }
        return item;
      }));
      summary.hidden=!group || !!pendingId;
      if (group) {
        summary.querySelector("span").textContent="Removed "+group.ids.length+" · Kept "+group.keep.length;
        by("undoMentionGroup").onclick=()=>restoreChoices();
        by("mentionReceipt").hidden=!group.ids.length;
        by("mentionReceipt").querySelector("div").replaceChildren(...group.ids.map(id=>{
          const row=document.createElement("div"), removed=group.ids.includes(id);
          const name=group.saved.find(item=>item.id===id).token;
          const inspect=document.createElement("button");
          inspect.type="button";
          inspect.textContent="Removed "+name;
          inspect.onclick=()=>inspectChoice(id,name,inspect);
          row.append(inspect);
          if (removed) {
            const restore=document.createElement("button");
            restore.type="button";restore.textContent="Restore";
            restore.setAttribute("aria-label","Restore "+name);
            restore.onclick=()=>restoreChoices(id);
            row.append(restore);
          }
          return row;
        }));
      }
    }
    const item=unresolved();
    choice.hidden=!item;
    const many=by("mentionDecisions"), apply=by("applyMentionDecisions");
    if (many) {
      const restore=by("restoreMentionPath");
      restore.hidden=true;
      const missing=new Map(records.filter(row=>!row.independent && row.at===null && !records.some(s=>s.id===row.id && s.at!==null)).map(row=>[row.id,row]));
      if (strip) showReferences(missing);
      const multiple=missing.size>1;
      const linked=chips.filter(item=>!missing.has(item.id));
      const retained=by("mentionRetained");
      retained.hidden=!linked.length || !missing.size;
      retained.textContent="Already linked · "+linked.map(item=>item.label).join(", ");
      for (const [id,label] of [["keepMentions","Keep all"],["removeMentions","Remove all"]])
        by(id).textContent=linked.length ? label+" "+missing.size+" pending" : label;
      const undoStage=by("mentionRestoreChoices"), nextChoice=by("mentionNextChoice");
      if (!multiple || choicesSnapshot?.scope!==scope || choicesSnapshot?.key!==JSON.stringify([...missing.keys()])) choicesSnapshot=undefined;
      undoStage.hidden=!choicesSnapshot;
      nextChoice.hidden=true;
      many.hidden=apply.hidden=by("mentionBulk").hidden=by("mentionProjection").hidden=!multiple;
      by("mentionKeep").hidden=by("mentionRemove").hidden=multiple;
      if (multiple) {
        by("mentionAttachmentMessage").textContent=missing.size+" mentions changed. Choose what to send.";
        const controls=[];
        const refresh=project=()=>{
          const remove=new Set(controls.filter(s=>s.value==="remove").map(s=>s.dataset.id));
          const remaining=chips.filter(item=>!remove.has(item.id));
          const total=remaining.reduce((sum,c)=>sum+costs.get(c.id),0);
          const pending=controls.filter(s=>!s.value).length;
          apply.disabled=!!pendingId || !!pending;
          const undecided=controls.filter(s=>!s.value);
          const confirmed=total-undecided.reduce((sum,s)=>sum+costs.get(s.dataset.id),0);
          nextChoice.hidden=!pending;
          nextChoice.onclick=()=>{
            const first=undecided[0];
            first?.scrollIntoView({block:"nearest"});
            first?.focus({preventScroll:true});
          };
          for (const [id,value] of [["keepRemaining","Keep"],["removeRemaining","Remove"]]) {
            const button=by(id);
            button.hidden=!pending || pending===controls.length;
            button.textContent=value+" remaining ("+pending+")";
            button.onclick=()=>chooseMany(value.toLowerCase(),true);
          }
          by("mentionProjection").textContent=pending ? pending+(pending===1 ? " decision left" : " decisions left")+
            (Number.isFinite(confirmed) ? " · ≈"+confirmed.toLocaleString()+" confirmed · "+confirmed.toLocaleString()+"–"+total.toLocaleString()+" possible tokens" : "") : remaining.length ?
            "After applying · "+remaining.map(item=>item.label).join(", ")+(Number.isFinite(total) ? " · ≈"+total.toLocaleString()+" tokens at current formatting. File headings and numbering are recalculated after removal." : "") :
            "After applying · no files · 0 tokens";
        };
        function chooseMany(value,onlyEmpty=false) {
          choicesSnapshot={scope,key:JSON.stringify([...missing.keys()]),values:controls.map(s=>s.value)};
          for (const select of controls) if (!onlyEmpty || !select.value) select.value=value;
          undoStage.hidden=false;
          stage();
        }
        undoStage.onclick=()=>{
          if (!choicesSnapshot) return;
          controls.forEach((s,i)=>s.value=choicesSnapshot.values[i]);
          choicesSnapshot=undefined;
          undoStage.hidden=true;
          stage();
          (controls.find(s=>!s.value) || controls[0]).focus();
        };
        function stage() {
          for (const select of controls) missing.get(select.dataset.id).decision=select.value;
          if (scope) draft.save(scope+".mentions",JSON.stringify(records));
          refresh();
        }
        for (const [id,value] of [["keepMentions","keep"],["removeMentions","remove"]]) {
          by(id).onclick=()=>chooseMany(value);
        }
        many.replaceChildren(...Array.from(missing,([id,row])=>{
          const label=document.createElement("label"), select=document.createElement("select");
          select.append(new Option("Choose…",""),new Option("Keep","keep"),new Option("Remove","remove"));
          select.dataset.id=id;
          select.value=row.decision || "";
          select.onchange=stage;
          const inspect=document.createElement("button");
          inspect.type="button";
          inspect.textContent=row.token;
          inspect.onclick=()=>inspectChoice(id,row.token,select,select);
          select.setAttribute("aria-label","Choose for "+row.token);
          const hits=occurrences(row.token), context=document.createElement("small");
          context.textContent=!hits.length ? "Missing · 0 matches" : (hits.length===1 ? "1 exact match" : hits.length+" candidates")+
            " · "+hits.slice(0,2).map(offset=>field.value.slice(Math.max(0,offset-12),offset+row.token.length+14).trim()).join(" … ");
          context.title=context.textContent;
          label.append(context,inspect,select);
          controls.push(select);
          return label;
        }));
        refresh();
        apply.onclick=()=>{
          if (apply.disabled) return;
          choicesSnapshot=undefined;
          const keep=new Set(controls.filter(s=>s.value==="keep").map(s=>s.dataset.id));
          const ids=controls.filter(s=>s.value==="remove").map(s=>s.dataset.id);
          group={saved:records.filter(row=>missing.has(row.id)).map(row=>({...row,decision:""})),ids,keep:[...keep]};
          by("mentionReceipt").open=false;
          if (ids.length) {
            pendingId=ids[0];
            apply.disabled=true;
            post("removeAttachment",{id:pendingId,draftKey:scope,choiceIds:ids});
          } else {
            for (const row of records) if (keep.has(row.id)) row.independent=true;
            save();
          }
          draft.refresh();field.focus();
        };
        return;
      }
      many.replaceChildren();
      const changed=item?.editedAt;
      const duplicate=Number.isInteger(changed) && records.find(other=>other.at!==null && other.at!==changed &&
        previous.startsWith(other.token,changed) && !/[\w/\\.#-]/u.test(previous[changed+other.token.length] || ""));
      if (duplicate) {
        by("mentionAttachmentMessage").textContent=duplicate.token+" appears twice. It replaced "+item.token+".";
        restore.hidden=false;
        restore.textContent="Restore "+item.token;
        restore.onclick=()=>{
          if (draft.text()!==previous || !previous.startsWith(duplicate.token,changed)) return;
          replace(changed,changed+duplicate.token.length,item.token);
          item.at=changed;
          delete item.editedAt;
          save();draft.refresh();field.focus();
        };
        return;
      }
    }
    by("mentionAttachmentMessage").textContent=item ? "The mention "+item.token+" was edited or removed. Send its attachment anyway?" : "";
  }
  function save() {
    if (scope) draft.save(scope+".mentions",records.length ? JSON.stringify(records) : "");
    draw();
  }
  function load(key) {
    if (group && !pendingId && scope) {
      receipts.set(scope,{group,text:previous});
      if (receipts.size>8) receipts.delete(receipts.keys().next().value);
    }
    scope=key;
    const receipt=receipts.get(key);
    receipts.delete(key);
    group=receipt?.text===draft.text() ? receipt?.group : undefined;
    chips=[];costs.clear();
    removals.clear();
    try { records=JSON.parse(draft.read(key+".mentions") || "[]"); } catch { records=[]; }
    if (!Array.isArray(records)) records=[];
    records=records.filter(item=>item && typeof item.id==="string" && typeof item.token==="string" &&
      item.token.startsWith("@") && (item.at===null || Number.isSafeInteger(item.at) && item.at>=0));
    previous=draft.text();
    for (const item of records) if (item.at!==null && previous.slice(item.at,item.at+item.token.length)!==item.token) item.at=null;
    selection=removed=undoEdit=pendingId=swapped=mentionUndo=compare=undefined;
    if (range?.open) range.close();
    draw();
  }
  function remember(from,to,type) {
    selection={from:draft.offset(from),to:draft.offset(to),type};
  }
  field.addEventListener("beforeinput",event=>{
    if (!records.length || draft.recalling?.()) return;
    let from=field.selectionStart, to=field.selectionEnd;
    if (from===to && event.inputType==="deleteContentBackward") from=Math.max(0,from-1);
    if (from===to && event.inputType==="deleteContentForward") to=Math.min(field.value.length,to+1);
    remember(from,to,event.inputType);
  });
  function sync() {
    const next=draft.text(), edit=selection;
    selection=undefined;
    if (next===previous) return;
    if (!records.length && !group) {previous=next;if (strip) showReferences(new Map());return;}
    // Constrain the common prefix and suffix to the native edit range. An
    // identical, manually typed @path elsewhere in the draft never takes over.
    let first=0, suffix=0;
    const end=Math.min(previous.length,next.length,edit?.from ?? previous.length);
    while (first<end && previous[first]===next[first]) first++;
    const tail=Math.min(previous.length-(edit?.to ?? 0),Math.min(previous.length,next.length)-first);
    while (suffix<tail && previous[previous.length-1-suffix]===next[next.length-1-suffix]) suffix++;
    let changed=false;
    const lost=[];
    for (const item of records) {
      if (item.at===null) {
        if (item.editedAt>=previous.length-suffix) {
          item.editedAt+=next.length-previous.length;
          changed=true;
        } else if (item.editedAt>first) {
          delete item.editedAt;
          changed=true;
        }
        continue;
      }
      const old=item.at;
      if (old>=previous.length-suffix) item.at+=next.length-previous.length;
      else if (old+item.token.length>first) item.at=null;
      if (item.at!==null && (item.at && !/\s/.test(next[item.at-1]) ||
          /[\w/\\.#-]/u.test(next[item.at+item.token.length] || ""))) item.at=null;
      if (item.at===null) {item.editedAt=old;lost.push([item,old]);}
      changed ||= old!==item.at;
    }
    if (edit?.type==="historyUndo" && undoEdit?.text===next) {
      for (const [item,at] of undoEdit.lost) {
        if (records.includes(item)) {item.at=at;changed=true;}
      }
      undoEdit=undefined;
    }
    if (lost.length) undoEdit={text:previous,lost};
    previous=next;
    if (changed) save();
    else if (strip || unresolved() || group || records.some(row=>row.independent)) draw();
  }
  function add(id,token,at) {
    sync();
    if (at!==null) records=records.filter(item=>item.id!==id || item.at!==null);
    records.push({id,token,at});
    save();draft.refresh();
  }
  function replace(start,end,value) {
    draft.select(start,end);
    remember(field.selectionStart,field.selectionEnd);
    field.setRangeText(value,field.selectionStart,field.selectionEnd,"end");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  }
  function attached(message) {
    if (message.draftKey!==scope) return;
    if (message.items) chips=message.items;
    if (group && pendingId && message.removedChoices) {
      records=records.filter(row=>!group.ids.includes(row.id));
      for (const row of records) if (group.keep.includes(row.id)) row.independent=true;
      pendingId=removed=undefined;
      save();draft.refresh();
      return;
    }
    if (group && pendingId && message.restoredChoices) {
      pendingId=undefined;
      group.ids=group.ids.filter(id=>!message.restoredChoices.includes(id));
      if (!group.restoringOne) finishGroup();
      else {
        group.keep.push(...message.restoredChoices);
        group.restoringOne=false;
        for (const row of group.saved) if (message.restoredChoices.includes(row.id))
          records.push({...row,independent:true});
        save();draft.refresh();
      }
      return;
    }
    if (group && message.undoRemoval?.choices && message.undoRemoval.ids) {
      group.ids=group.ids.filter(id=>message.undoRemoval.ids.includes(id));
      draw();
    }
    if (group && (message.undoRemoval?.id!==group.ids[0] || message.removedId || message.replacedId)) {group=undefined;draw();}
    if (pendingId && (message.removedId===pendingId || message.restoredId===pendingId)) {
      pendingId=undefined;
    }
    if (!message.removedId && !message.restoredId && !message.undoRemoval) removals.clear();
    if (message.swaps) {
      for (const pair of message.swaps) attached({...pair,draftKey:message.draftKey});
      return;
    }
    if (message.replacedId) {
      sync();
      const item=records.find(item=>item.id===message.replacedId);
      if (!item) return;
      if (message.updatedSource) {
        if (compare?.applying && item===compare.row) {
          if (field.value===compare.original) {
            item.token=compare.token;
            item.at=draft.offset(compare.start);
            delete item.editedAt;
          }
          compare=pendingId=undefined;
          draft.refresh();
        }
        for (const link of records) if (link.id===message.replacedId) {link.id=message.replacementId;delete link.decision;}
        save();
        return;
      }
      if (message.swap) (swapped??=new Map()).set(item.id,item.token);
      const reference=message.undoSwap ? swapped?.get(message.replacementId) : message.reference;
      if (message.undoSwap) swapped?.delete(message.replacementId);
      records=records.filter(link=>link!==item);
      if (item.at!==null && item.token!==reference)
        replace(item.at,item.at+item.token.length,reference || "");
      if (reference) records.push({...item,id:message.replacementId,token:reference});
      save();
    } else if (message.removedId) {
      sync();
      const linked=records.filter(item=>item.id===message.removedId);
      const item=linked[0];
      if (removed) removals.set(removed.item.id,removed);
      removed=undefined;
      if (linked.length>1) {
        records=records.filter(link=>link.id!==message.removedId);
        const cuts=[];
        for (const ref of linked.filter(link=>link.at!==null).sort((a,b)=>b.at-a.at)) {
          const end=ref.at+ref.token.length, cut=ref.token+(previous[end]===" " ? " " : "");
          cuts.unshift({at:ref.at,cut});
          replace(ref.at,ref.at+cut.length,"");
        }
        removed={item,linked,cuts,after:draft.text()};
        save();
        return;
      }
      if (!item) return;
      records=records.filter(link=>link!==item);
      let cut="";
      if (item.at!==null) {
        const end=item.at+item.token.length;
        cut=item.token+(previous[end]===" " ? " " : "");
        const prefix=mentionUndo?.id===item.id && mentionUndo.requested && previous===mentionUndo.after ? mentionUndo.prefix : "";
        mentionUndo=undefined;
        replace(item.at,item.at+cut.length,prefix);
        if (prefix) {save();return;}
      }
      removed={item,cut,after:draft.text()};
      save();
    } else if (message.restoredId && (removed?.item.id===message.restoredId || removals.has(message.restoredId))) {
      const {item,cut,after,linked,cuts}=removals.get(message.restoredId) || removed;
      removals.delete(message.restoredId);
      removed=undefined;
      if (linked) {
        if (after===draft.text()) {
          for (const {at,cut} of cuts) replace(at,at,cut);
          records.push(...linked);
        } else records.push({...item,at:null});
        save();
        return;
      }
      if (cut && draft.text()===after) replace(item.at,item.at,cut);
      else item.at=null;
      records.push(item);
      save();
    } else {
      const ids=new Set((message.items || []).map(item=>item.id));
      const retained=records.filter(item=>ids.has(item.id));
      if (retained.length!==records.length) {records=retained;save();}
    }
  }
  function sendAction(type,payload) {
    if (type==="removeAttachment" && records.some(item=>item.id===payload.id) ||
        type==="undoAttachmentRemoval" && (removed?.item.id===payload.id || removals.has(payload.id))) {
      pendingId=payload.id;
      draft.refresh();
    }
    post(type,payload);
  }
  by("mentionKeep").onclick=()=>{
    const item=unresolved();
    if (!item) return;
    if (summary) {
      for (const link of records) if (link.id===item.id) link.independent=true;
    } else records=records.filter(link=>link.id!==item.id);
    save();draft.refresh();field.focus();
  };
  by("mentionRemove").onclick=()=>{
    const item=unresolved();
    if (item) sendAction("removeAttachment",{id:item.id});
    field.focus();
  };
  function canUndo() {
    return mentionUndo && !pendingId && !draft.recalling?.() && draft.text()===mentionUndo.after &&
      records.some(item=>item.id===mentionUndo.id && item.at!==null);
  }
  field.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase()!=="z" || field.readOnly || field.disabled || !canUndo()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const shared=records.filter(link=>link.id===mentionUndo.id);
    if (shared.length>1) {
      const current=shared.at(-1), prefix=mentionUndo.prefix;
      records=records.filter(link=>link!==current);
      mentionUndo=undefined;
      if (current.at!==null) replace(current.at,current.at+current.token.length+1,prefix);
      save();
      return;
    }
    mentionUndo.requested=true;
    sendAction("removeAttachment",{id:mentionUndo.id});
  },true);
  return {sync,load,remember,add,attached,sendAction,reviewRange,
    trackMention(id,prefix) {mentionUndo={id,prefix,after:draft.text()};},
    blocked:()=>!!pendingId || !!unresolved() || dangling().length>0,
    attachmentIds:()=>[...new Set(records.map(record=>record.id))],
    offsets:()=>new Map(records.map(item=>[item,item.at])),
    afterMention(offset) {
      const owner=records.find(item=>item.at!==null && item.at<offset && offset<item.at+item.token.length);
      return owner ? owner.at+owner.token.length : offset;
    },
    remapOffsets(map) {
      if (draft.recalling?.() || !records.length) return;
      const next=draft.text();
      for (const item of records) {
        if (item.at===null) continue;
        item.at=map(item.at,item.token.length);
        if (item.at!==null && (item.at && !/\s/.test(next[item.at-1]) ||
            /[\w/\\.#-]/u.test(next[item.at+item.token.length] || ""))) item.at=null;
      }
      previous=next;save();
    },
    restoreOffsets(offsets) {
      if (draft.recalling?.()) return;
      for (const item of records) if (offsets.has(item)) item.at=offsets.get(item);
      previous=draft.text();save();
    },
    orphan:token=>records.find(row=>row.token===token && row.at===null)?.id,
    editedId:at=>records.find(row=>row.at===null && row.editedAt===draft.offset(at) &&
      !records.some(other=>other.id===row.id && other.at!==null))?.id,
    groupActive:()=>!!group,
    costs(rows) { costs=new Map(rows.map(row=>[row.attachmentId,row.tokens]));project?.(); },
    failed() {if (pendingId) {group=mentionUndo=pendingId=compare=undefined;draw();draft.refresh();}},
    take() {const saved=records;records=[];group=undefined;save();return saved;},
    restore(saved) {records=saved || [];previous=draft.text();save();}};
}

function composerMentions(by,post,links,draft) {
  const field=by("prompt"), panel=by("mentionPicker"), list=by("mentionOptions"), status=by("mentionStatus");
  const desktop=typeof renderDesktopMention==="function";
  let draftKey, request=0, timer, token, items=[], index=0, active, attaching;
  const kinds=desktop && by("mentionKinds"), preview=desktop && by("mentionPreview");
  let kind="all", options=[];
  if (kinds) {
    kinds.onmousedown=e=>e.preventDefault();
    kinds.onclick=e=>{
      if (e.target.dataset.kind) {kind=e.target.dataset.kind;renderOptions();}
    };
  }
  function close() {
    if (kinds) kinds.hidden=true;
    if (preview) {preview.hidden=true;preview.textContent="";}
    options=[];
    clearTimeout(timer);
    request++;
    active=token=undefined;
    items=[];
    panel.hidden=true;
    list.replaceChildren();
    field.removeAttribute("aria-activedescendant");
  }
  function current() {
    if (field.readOnly || field.disabled || draft.recalling?.() || field.selectionStart!==field.selectionEnd) return;
    const end=field.selectionStart;
    if (end<field.value.length && !/\s/.test(field.value[end])) return;
    const source=field.value.slice(0,end);
    const quoted=desktop && /(?:^|\s)@"([^"\n@]{0,128})"?(?:(?:#L|:)\d+(?:-L?\d+)?)?$/iu.exec(source);
    if (quoted) {
      const start=end-quoted[0].length+quoted[0].indexOf("@");
      return {start,end,query:source.slice(start+2).replace('"',"")};
    }
    const match=/(?:^|\s)@([^\s@]{0,128})$/u.exec(source);
    if (match) return {start:end-match[1].length-1,end,query:match[1]};
  }
  function refresh() {
    close();
    active=current();
    if (!active || !draftKey || attaching) return;
    panel.hidden=false;
    status.textContent=active.query ? (desktop ? "Searching for @"+active.query+"…" : "Searching…") : "Type a filename or symbol after @.";
    const query=active.query;
    if (query) timer=setTimeout(()=>post("findMentions",{query,request,draftKey,editedId:desktop ? links.editedId(active.start) : undefined}),150);
  }
  function highlight(next) {
    if (preview) preview.hidden=true;
    index=next;
    for (const [i,row] of Array.from(list.children).entries()) row.setAttribute("aria-selected",String(i===index));
    const row=list.children[index];
    if (row) {
      field.setAttribute("aria-activedescendant",row.id);
      row.scrollIntoView({block:"nearest"});
    }
  }
  function attach(i) {
    const at=current();
    if (!items[i] || !token || !at || at.start!==active?.start || at.query!==active.query) return close();
    const item=items[i];
    const path=desktop && /\s/u.test(item.path) ? '"'+item.path+'"' : item.path;
    const location=item.line ? "#L"+item.line+(item.endLine>item.line ? "-L"+item.endLine : "") : "";
    attaching={...at,token,original:field.value,text:"@"+path+location+" "};
    const reconnect=desktop && links.orphan(attaching.text.trimEnd());
    post("attachMention",{index:options.indexOf(item),token,...(reconnect && {reconnect})});
    close();
  }
  field.addEventListener("input",refresh);
  field.addEventListener("click",refresh);
  field.addEventListener("blur",close);
  field.addEventListener("keydown",event=>{
    if (!panel.hidden && kinds && !kinds.hidden && event.altKey && ["ArrowRight","ArrowLeft"].includes(event.key)) {
      const cycle=["all","file","symbol"];
      kind=cycle[(cycle.indexOf(kind)+(event.key==="ArrowRight" ? 1 : 2))%3];
      event.preventDefault();event.stopPropagation();renderOptions();return;
    }
    if (panel.hidden || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key==="Escape") close();
    else if (items.length && event.key==="F4" && preview) {
      preview.hidden=!preview.hidden;
      if (!preview.hidden) {
        preview.textContent="Loading…";
        post("previewMention",{index:options.indexOf(items[index]),token});
      }
    }
    else if (items.length && event.key==="ArrowDown") highlight(Math.min(index+1,items.length-1));
    else if (items.length && event.key==="ArrowUp") highlight(Math.max(index-1,0));
    else if (items.length && event.key==="Enter") attach(index);
    else { if (["ArrowLeft","ArrowRight","Home","End","Tab"].includes(event.key)) close();return; }
    event.preventDefault();
    event.stopPropagation();
  });
  field.form.addEventListener("submit",event=>{
    if (attaching) {event.preventDefault();event.stopImmediatePropagation();}
  },true);
  return m=>{
    if (m.type==="location" && draftKey!==m.draftKey || ["clear","running"].includes(m.type)) {
      close();attaching=undefined;
    }
    if (m.type==="location") draftKey=m.draftKey;
    if (m.type==="error") attaching=undefined;
    if (m.type==="mentionAttached" && attaching?.token===m.token && m.draftKey===draftKey) {
      const {start,end,original,text}=attaching;
      attaching=undefined;
      let at=null;
      if (field.value===original) {
        at=draft.offset(start);
        links.remember(start,end);
        field.setRangeText(text,start,end,"end");
        field.dispatchEvent(new Event("input",{bubbles:true}));
      }
      links.add(m.id,text.trimEnd(),at);
      if (desktop && at!==null) links.trackMention(m.id,original.slice(start,end));
    }
    if (m.type==="mentionPreview" && preview && !preview.hidden && m.token===token && options[m.index]===items[index] && m.draftKey===draftKey)
      preview.textContent=items[index].path+"\n"+m.preview;
    if (m.type!=="mentionResults" || m.request!==request || m.draftKey!==draftKey || panel.hidden) return;
    token=m.token; options=m.items;
    kind="all";renderOptions(m.error);
  };
  function renderOptions(error) {
    items=options.filter(item=>kind==="all" || item.kind===kind);
    if (kinds) {
      kinds.hidden=!options.some(item=>item.kind==="symbol") || !options.some(item=>item.kind==="file");
      for (const button of kinds.children) {
        const type=button.dataset.kind;
        button.textContent=({all:"All",file:"Files",symbol:"Symbols"})[type]+" ("+options.filter(item=>type==="all" || item.kind===type).length+")";
        button.setAttribute("aria-pressed",String(type===kind));
      }
    }
    list.replaceChildren(...items.map((item,i)=>{
      const row=document.createElement("li");
      row.id="mention-option-"+i;
      row.setAttribute("role","option");
      const label=item.kind==="file" ? "File · "+item.path : item.label+" · "+item.path+":"+item.line;
      if (desktop) {
        row.setAttribute("aria-label",label);
        renderDesktopMention(row,item,active.query);
        if (item.kind==="file" && !item.line) {
          const parts=item.path.split("/"), others=items.filter(peer=>peer!==item && peer.kind==="file");
          if (others.some(peer=>peer.path.split("/").at(-1)===parts.at(-1))) {
            let depth=2;
            while (depth<parts.length && others.some(peer=>peer.path.split("/").slice(-depth).join("/")===parts.slice(-depth).join("/"))) depth++;
            const folder=document.createElement("small");
            folder.textContent=parts.slice(-depth,-1).join("/") || "./";
            if (depth>=parts.length) row.lastElementChild.replaceChildren();
            row.querySelector("strong").append(folder);
          }
        }
        const ref="@"+(/\s/u.test(item.path) ? '"'+item.path+'"' : item.path)+(item.line ? "#L"+item.line+(item.endLine>item.line ? "-L"+item.endLine : "") : "");
        if (links.orphan(ref)) row.lastElementChild.append(" · Reconnect if unchanged");
        if (item.kind==="file" && item.line) {
          const detail=item.update ? "Update excerpt "+item.update.from+"–"+item.update.to+" → "+item.line+"–"+item.endLine+
            " · ≈"+(item.update.delta>=0 ? "+" : "")+item.update.delta+" tokens" :
            item.combine ? "Combine "+item.line+"–"+item.endLine+" · ≈"+item.tokens+" tokens" :
            item.clipped ? "Use "+item.line+"–"+item.endLine+" · End of file" : " · Lines "+item.line+"–"+item.endLine;
          if (item.combine || item.clipped) row.lastElementChild.replaceChildren();
          row.lastElementChild.append(detail);
          row.title=item.detail;
          row.setAttribute("aria-label",label+detail);
        }
      } else {
        row.textContent=label;
        if (item.detail) row.title=item.detail;
      }
      row.onmousedown=e=>e.preventDefault();
      row.onclick=()=>attach(i);
      return row;
    }));
    const directions=desktop ? "↑ ↓ Navigate  ·  F4 Preview  ·  Enter Attach  ·  Esc Close" : "Choose a file or symbol to attach";
    status.textContent=error || (items.length ? directions+(kinds && !kinds.hidden ? " · Alt+←/→ Type" : "") : "No matching files or symbols.");
    highlight(0);
  }
}

function attachmentControls(by,post,draft) {
  const click=(id,fn)=>{by(id).onclick=fn;};
  const say=(dialog,text)=>{by(dialog).querySelector("[role=status]").textContent=text;};
  let items=[],sourceToken,resultToken,matches=[],pendingQuery,conversationKey,previewRequest=0,previewDiff;
  const chosen=()=>matches[Number(by("contextResults").value)];
  const links=mentionAttachmentLinks(by,post,draft);
  const mentions=composerMentions(by,post,links,draft);
  function showResult() {
    const item=chosen();
    by("openContext").disabled=by("attachContext").disabled=!item;
    by("contextDetail").textContent=item?[item.path+":"+item.line+":"+item.column,
      [item.severity,item.source,item.code].filter(x=>x!=null).join(" "),item.label,item.detail].filter(Boolean).join("\n"):"";
  }
  function clearResults() {
    pendingQuery=undefined;matches=[];resultToken=undefined;
    by("contextResults").replaceChildren();showResult();
    say("editorContextDialog","");
  }
  function updateFields() {
    const kind=by("contextKind").value;
    by("contextQueryField").hidden=kind!=="workspaceSymbols";
    by("contextPathField").hidden=kind==="workspaceSymbols";
    by("contextPath").placeholder=kind==="diagnostics"?"All workspace files":"Active source file";
    by("contextPositionFields").hidden=["diagnostics","symbols","workspaceSymbols"].includes(kind);
    clearResults();
  }
  function query() {
    clearResults();
    const query={kind:by("contextKind").value};
    if (!by("contextPathField").hidden && by("contextPath").value.trim()) query.path=by("contextPath").value.trim();
    if (!by("contextQueryField").hidden) query.query=by("contextQuery").value.trim();
    if (!by("contextPositionFields").hidden) {
      if (by("contextLine").value) query.line=Number(by("contextLine").value);
      if (by("contextColumn").value) query.column=Number(by("contextColumn").value);
    }
    pendingQuery=crypto.randomUUID();
    say("editorContextDialog","Searching…");post("queryContext",{query,request:pendingQuery,conversationKey});
  }
  function clearPreview() {
    previewRequest++;
    previewDiff=undefined;
    chips?.showSourceStatus();
    by("attachmentImage").hidden=true;
    by("attachmentImage").removeAttribute("src");
    by("attachmentText").textContent=by("attachmentInfo").textContent="";
    chips?.textPreview();
  }
  function preview() {
    clearPreview();
    chips?.syncReview();
    const id=by("pendingAttachments").value;
    if (id) post("attachmentPreview",{id,request:previewRequest});
  }
  function list(selected=by("pendingAttachments").value,appended=false) {
    const select=by("pendingAttachments");
    const previousIndex=select.selectedIndex;
    select.replaceChildren(...items.map(item=>new Option(item.label+
      (item.columns?" · cols "+item.columns.first+"–"+(item.columns.last??"end"):""),item.id)));
    if (items.some(item=>item.id===selected)) select.value=selected;
    else if (items.length) select.selectedIndex=Math.min(Math.max(0,previousIndex),items.length-1);
    chips?.listReview();
    if (appended) chips.syncReview();
    else if (items.length) preview();
    else by("attachmentsDialog").close();
  }
  click("attachSelection",()=>post("attachSelection"));
  click("attachImage",()=>post("attachImage"));
  function review(id) { by("attachmentsDialog").showModal(); list(id); chips?.checkSources(); chips?.focusReview(); }
  const chips=window.createAttachmentChips?.(by,links.sendAction,review);
  if (!chips) click("reviewAttachments",()=>review());
  by("pendingAttachments").onchange=preview;
  by("attachmentsDialog").onclose=()=>{
    clearPreview();
    if (chips && document.activeElement===document.body)
      (by("attachment").querySelector("button") || by("prompt")).focus();
  };
  click("removeAttachment",()=>links.sendAction("removeAttachment",{id:by("pendingAttachments").value}));
  click("closeAttachments",()=>by("attachmentsDialog").close());
  click("addLines",()=>{
    const startLine=Number(by("selectionStart").value),endLine=Number(by("selectionEnd").value);
    if (!Number.isSafeInteger(startLine)||!Number.isSafeInteger(endLine)||startLine<1||endLine<startLine) {
      say("selectionDialog","Enter an inclusive range starting at line 1 or later.");return;
    }
    post("addLines",{startLine,endLine,token:sourceToken});
  });
  click("closeLines",()=>by("selectionDialog").close());
  click("editorContext",()=>{by("editorContextDialog").showModal();updateFields();query();});
  by("contextKind").onchange=updateFields;
  for (const id of ["contextPath","contextQuery","contextLine","contextColumn"]) by(id).oninput=clearResults;
  by("contextResults").onchange=showResult;
  click("queryContext",query);
  for (const action of ["openContext","attachContext"]) click(action,()=>{
    if (chosen()) post(action,{index:Number(by("contextResults").value),token:resultToken});
  });
  click("closeContext",()=>by("editorContextDialog").close());
  function receive(m) {
    mentions(m);
    if (m.type==="mentionResults") links.reviewRange(m);
    if (m.conversationKey && ["location","ready","running"].includes(m.type) && m.conversationKey!==conversationKey) {
      conversationKey=m.conversationKey;
      clearResults();
    }
    if (m.type==="error") links.failed();
    if (m.type==="ready") by("editorContext").hidden=!m.editorContext;
    else if (m.type==="clear") {
      items=[];conversationKey=undefined;
      if (chips) chips.update(items);
      else by("reviewAttachments").hidden=true;
      for (const id of ["editorContextDialog","selectionDialog","attachmentsDialog"]) if (by(id).open) by(id).close();
      clearResults();
    } else if (m.type==="chooseLines") {
      sourceToken=m.token;by("selectionSource").textContent=m.name;
      by("selectionStart").value=by("selectionEnd").value="1";
      say("selectionDialog","");by("selectionDialog").showModal();
    } else if (m.type==="linesAdded" && by("selectionDialog").open) by("selectionDialog").close();
    else if (m.type==="attached") {
      links.attached(m);
      // A preview can overtake a pending attachment save. Adding more
      // snapshots leaves the reviewed one and its search and trim state intact.
      const appended=chips && items.length>0 && m.items?.length>items.length &&
        items.every((item,i)=>item.id===m.items[i].id && item.kind===m.items[i].kind);
      items=m.items||[];
      if (chips && m.draftPaths) items=items.map((item,index)=>({...item,path:m.draftPaths[index]}));
      if (chips) chips.update(items,links.groupActive() || m.undoRemoval?.choices ? undefined : m.undoRemoval,m.draftKey,m.resolvedId);
      else {
        by("attachment").textContent=m.name || "";
        by("reviewAttachments").hidden=!items.length;
      }
      if (by("attachmentsDialog").open) {
        // A slow save must not move the reader away from a newer selection.
        const advance=m.resolvedId===by("pendingAttachments").value && m.resolvedRequest===previewRequest;
        const staying=advance && m.updatedSource && chips?.transferSearch(m.replacementId);
        const next=advance && !staying && chips?.nextAffected(true);
        // Keep already rechecked the source and saved the exact revision.
        // Acknowledge it in place instead of clearing the preview for another Git read.
        if (advance && !next && m.keptRevision && previewDiff?.revision===m.keptRevision) {
          chips.showSourceStatus({...previewDiff,status:"kept",changedAgain:false});
        } else list(next || (m.returnToSource || advance && m.updatedSource ? m.replacementId : undefined),
          appended && !advance && !m.returnToSource);
        if (next) chips.focusReview();
      }
    } else if (m.type==="reusedAttachments" || m.type==="snapshotComparison") {
      chips?.snapshot(m);
    } else if (m.type==="attachmentCounts") {
      chips?.searchCounts(m);
    } else if (m.type==="attachmentChecked") {
      chips?.checked(m);
    } else if (m.type==="attachmentThumbnail") {
      chips?.thumbnail(m);
    } else if (m.type==="attachmentRangeError" && by("attachmentsDialog").open && m.id===by("pendingAttachments").value) {
      by("attachmentProjection").textContent=m.message;
      by("applyAttachmentLines").disabled=false;
    } else if (m.type==="attachmentSource" && by("attachmentsDialog").open && m.id===by("pendingAttachments").value && m.request===previewRequest) {
      previewDiff=m.diff ? m : undefined;
      chips?.showSourceStatus(m);
    } else if (m.type==="attachmentPreview" && by("mentionReadOnly")?.open && m.id===by("mentionReadOnly").dataset.id) {
      by("mentionReadOnly").querySelector("pre").textContent=m.text || m.caption || "Empty snapshot";
    } else if (m.type==="attachmentPreview" && by("attachmentsDialog").open && m.id===by("pendingAttachments").value) {
      if (m.image) {
        by("attachmentImage").src=m.image;by("attachmentImage").alt=m.name;
        by("attachmentImage").hidden=false;by("attachmentInfo").textContent=m.width+" × "+m.height;
        by("attachmentText").textContent=m.caption || "";
        chips?.annotationText(m.id,m.caption);
      } else {
        by("attachmentText").textContent=m.text;
        chips?.textPreview(m.format,m.sourceLocation,m.canTrim);
      }
    } else if (m.type==="contextResults" && pendingQuery && m.request===pendingQuery && by("editorContextDialog").open) {
      pendingQuery=undefined;
      resultToken=m.token;matches=m.items;
      const options=matches.map((item,i)=>new Option(item.label+" · "+item.path+":"+item.line+":"+item.column,String(i)));
      by("contextResults").replaceChildren(...options);
      if (options.length) by("contextResults").value="0";
      const summary=options.length?(m.truncated?"Showing the first "+options.length+" results.":""):"No results.";
      say("editorContextDialog",m.error || summary);
      showResult();
    } else if (m.type==="contextAttached" && by("editorContextDialog").open) by("editorContextDialog").close();
  }
  return Object.assign(receive,{links,attachmentCosts(rows=[]) {chips?.attachmentCosts(rows);links.costs(rows);}});
}
