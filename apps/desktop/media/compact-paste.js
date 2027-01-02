// Only send the editable instruction. Keep leading/trailing evidence local and
// use opaque positions for pastes interleaved with more instructions.
function protectedPasteRewrite(full,ranges) {
  const parts=[];
  let at=0, prefix="[[paste:";
  while (full.includes(prefix)) prefix="["+prefix;
  for (const [start,length,id,sourceIndex,reference,sourceKey] of ranges) {
    parts.push({text:full.slice(at,start)});
    const text=full.slice(start,start+length);
    parts.push({text,id,sourceIndex,reference,sourceKey,marker:prefix+id+"]]",label:pasteLabel(id)});
    at=start+length;
  }
  parts.push({text:full.slice(at)});
  const instruction=part=>!part.marker && part.text.trim();
  const first=parts.findIndex(instruction), last=parts.findLastIndex(instruction);
  if (first<0) return;
  const editable=parts.slice(first,last+1);
  const markers=editable.filter(part=>part.marker);
  const draft=editable.map(part=>part.marker || part.text).join("").trim();
  const leading=parts[first].text.match(/^\s*/)[0], trailing=parts[last].text.match(/\s*$/)[0];
  const display=part=>part.label || part.text;
  const comparisonFrame={prefix:parts.slice(0,first).map(display).join("")+leading,
    suffix:trailing+parts.slice(last+1).map(display).join(""),markers:markers.map(part=>[part.marker,part.label])};
  return {draft,interleaved:markers.length>0,comparisonFrame, apply(rewritten) {
    const result=parts.slice(0,first);
    result.push({text:leading});
    let start=0;
    for (const block of markers) {
      const position=rewritten.indexOf(block.marker);
      if (position<start || rewritten.indexOf(block.marker,position+block.marker.length)>=0)
        throw Error("The rewrite changed a paste position. Your draft is intact. Try improving the instruction again.");
      result.push({text:rewritten.slice(start,position)},block);
      start=position+block.marker.length;
    }
    result.push({text:rewritten.slice(start)},{text:trailing},...parts.slice(last+1));
    let text="", display="";
    const kept=[];
    for (const part of result) {
      if (part.marker) kept.push(pasteRange(text.length,part));
      text+=part.text;
      display+=part.label || part.text;
    }
    return {text,display,metadata:JSON.stringify(kept)};
  }};
}
function pasteLabel(id) {
  return "["+id+"]";
}
// The optional message index belongs to the local draft, never to the prompt sent to a provider.
function pasteRange(start,block) {
  const range=[start,block.text.length,block.id];
  if (block.sourceIndex!==undefined) range.push(block.sourceIndex);
  if (block.reference || block.sourceKey) range.push(block.reference);
  if (block.sourceKey) range.push(block.sourceKey);
  return range;
}

// Only extend badges into free space at the end of a line. Keep the native
// textarea's token positions for editing, selection, and copying.
function quoteLines(block) {
  const clean=block.text.replace(/^\n\n/,"");
  return clean.trimEnd().split(/\r\n?|\n/).length-Number(clean.startsWith("> "+block.reference+"\n"));
}
function shortQuoteTitle(block) {
  const match=block.reference?.match(/^(.+) · line (\d+)$/);
  if (!match) return block.reference || block.title;
  const command=match[1].replace(/ · (?:stdout|stderr)$/,"");
  const name=command.length>11 ? command.slice(0,5)+"…"+command.slice(-5) : command;
  return "L"+match[2]+" × "+quoteLines(block)+" · "+name;
}
function pasteReferences(prompt,list,ink,summary) {
  if (!window.ResizeObserver) return ()=>{};
  let active, composing=false, tails=[];
  function fitTitles() {
    // Measure with the original [n] widths so shrinking the window cannot
    // wrap titles onto another line or move the next instruction.
    for (const run of tails) for (const {mark} of run) mark.removeAttribute("data-title");
    const widths=tails.map(run=>Math.floor((ink.clientWidth-run[0].mark.offsetLeft-4)/run.length));
    tails.forEach((run,i)=>{
      if (widths[i]<90) return;
      for (const {mark,title} of run) {
        mark.dataset.title=title;
        mark.style.setProperty("--paste-width",widths[i]+"px");
      }
    });
  }
  function clear() {
    if (!active) return;
    active.mark.classList.remove("active");
    active.row.classList.remove("active");
    active=undefined;
    summary.textContent="";
  }
  function preview(mark) {
    if (mark===active?.mark) return;
    clear();
    if (!mark || composing) return;
    const row=list.querySelector('[data-paste-id="'+mark.dataset.reference+'"]');
    active={mark,row};
    mark.classList.add("active");
    row.classList.add("active");
    summary.textContent=mark.textContent+" · "+row.querySelector(".paste-count").textContent+" · "+row.querySelector(".paste-name").textContent+(mark.title ? " · "+mark.title : "");
  }
  function scroll() {
    if (ink.hidden) return;
    ink.scrollTop=prompt.scrollTop;
    ink.scrollLeft=prompt.scrollLeft;
  }
  new ResizeObserver(()=>{
    ink.style.width=prompt.clientWidth+"px";
    ink.style.height=prompt.clientHeight+"px";
    fitTitles();
    scroll();
  }).observe(prompt);
  prompt.addEventListener("scroll",()=>{clear(); scroll();});
  prompt.addEventListener("pointermove",event=>{
    if (ink.hidden || event.buttons) return;
    // The badges ignore pointer events so click, drag and selection stay native.
    preview(document.elementsFromPoint(event.clientX,event.clientY).find(el=>el.parentElement===ink));
  });
  for (const type of ["pointerleave","pointerdown"]) prompt.addEventListener(type,clear);
  prompt.addEventListener("blur",()=>{ink.removeAttribute("data-native"); clear();});
  prompt.addEventListener("compositionstart",()=>{composing=true; ink.toggleAttribute("data-native",true); clear();});
  prompt.addEventListener("compositionend",()=>{composing=false; updateSelection();});
  prompt.addEventListener("keydown",event=>{if (event.key==="Escape") clear();});
  function updateSelection() {
    if (ink.hidden || document.activeElement!==prompt || composing) return;
    const at=prompt.selectionStart;
    const caret=at===prompt.selectionEnd;
    let inside;
    for (const mark of ink.children) {
      const start=Number(mark.dataset.start), end=start+mark.textContent.length;
      mark.toggleAttribute("data-caret",caret && at===end);
      if (caret && at>start && at<end) inside=mark;
    }
    ink.toggleAttribute("data-native",!caret || Boolean(inside));
    preview(inside);
  }
  for (const type of ["selectionchange","focus"]) prompt.addEventListener(type,updateSelection);
  for (const type of ["pointerover","focusin"]) list.addEventListener(type,event=>{
    const summary=event.target.closest("summary");
    if (summary) preview(ink.querySelector('[data-reference="'+summary.parentElement.dataset.pasteId+'"]'));
  });
  for (const type of ["pointerout","focusout"]) list.addEventListener(type,event=>{
    if (!event.target.closest("summary")?.contains(event.relatedTarget)) clear();
  });
  return (display,blocks)=>{
    clear();
    ink.hidden=!blocks.length;
    ink.replaceChildren();
    tails=[];
    if (ink.hidden) {ink.removeAttribute("data-native"); return;}
    let at=0, run=[];
    for (const [i,block] of blocks.entries()) {
      const mark=document.createElement("span");
      mark.dataset.reference=block.id;
      mark.dataset.start=block.start;
      mark.textContent=block.label;
      ink.append(display.slice(at,block.start),mark);
      at=block.start+block.label.length;
      mark.toggleAttribute("data-caret",at===prompt.selectionStart);
      if (block.matchedLine) mark.title=block.matchedLine;
      run.push({mark,title:shortQuoteTitle(block)});
      if (blocks[i+1]?.start!==at) {
        if (at===display.length || display[at]==="\n") tails.push(run);
        run=[];
      }
    }
    ink.append(display.slice(at),display.endsWith("\n") ? "\u200b" : "");
    fitTitles();
    scroll();
  };
}

// The textarea edits the short display. Positions, never a search for label
// text, identify each paste so literal copies of labels stay literal.
function compactPasteControls(prompt,list,status,by) {
  const paint=pasteReferences(prompt,list,by("pasteInk"),by("pasteReferencePreview"));
  const limit=prompt.maxLength;
  const removal=by("removedPaste"), removalStatus=by("removedPasteStatus"), undo=by("undoPasteRemoval");
  const editor=by("editPasteDialog"), editText=by("editPasteText"), saveEdit=by("savePasteEdit");
  let editing, undoReplacement, redoQuote;
  let showSource, refreshQuote;
  let display=prompt.value, blocks=[], sequence=0, editRange, removed, undoOnKey=false;
  const end=block=>block.start+block.label.length;
  function slice(from,to) {
    let start=from, text="";
    for (const block of blocks) {
      if (end(block)<=from || block.start>=to) continue;
      text+=display.slice(start,block.start)+block.text;
      start=end(block);
    }
    return text+display.slice(start,to);
  }
  function draw() {
    refreshQuote?.();
    globalThis.CSS?.highlights?.delete("folded-current");
    list.replaceChildren();
    list.hidden=!blocks.length;
    const history=by("pasteHistory");
    history.replaceChildren();
    for (const block of blocks) {
      const details=document.createElement("details"), summary=document.createElement("summary");
      const preview=document.createElement("pre"), remove=document.createElement("button");
      const row=document.createElement("span"), number=document.createElement("span");
      const name=document.createElement("span"), count=document.createElement("span");
      row.className="paste-description";
      number.className="paste-number";
      number.textContent=block.label;
      name.className="paste-name";
      if (block.matchedLine) summary.title=block.matchedLine;
      name.textContent=block.reference ? "Quote · "+block.reference : block.title;
      count.className="paste-count";
      const tokens=Math.ceil(new TextEncoder().encode(block.text).length/4);
      details.dataset.tokens=String(tokens);
      count.textContent=block.lines+" · "+block.count+(block.sourceIndex===undefined ? " · ≈"+tokens.toLocaleString()+" tokens" : "");
      const quote=block.sourceIndex!==undefined;
      summary.setAttribute("aria-label",(quote ? "Quote " : "Paste ")+block.id+", "+(block.reference || block.title)+", "+block.lines+", "+block.count);
      row.append(number,name,count);
      summary.append(row);
      preview.textContent=quote ? block.text.trimEnd().replace(/^\n\n/,"") : block.text;
      const edit=document.createElement("button");
      edit.type="button";
      edit.textContent="Edit paste "+block.id;
      edit.setAttribute("aria-haspopup","dialog");
      edit.onclick=()=>{
        if (prompt.readOnly) return;
        editing=block;
        by("editPasteHeading").textContent="Edit paste "+block.id+" · "+block.title;
        editText.value=block.text;
        validateEdit();
        editor.showModal();
        clearPasteUndo();
        closePlan();
        preserve.checked=false;
        pasteCase.checked=!!block.editorPosition?.sensitive;
        pasteWord.checked=!!block.editorPosition?.word;
        replacement.value=block.editorPosition?.replacement || "";
        pasteQuery.value=block.editorPosition?.query || "";
        pasteSearch.hidden=!pasteQuery.value;
        by("findInPaste").hidden=!pasteSearch.hidden;
        const {start=0,finish=0,direction="none",top=0,fraction}=block.editorPosition || {};
        editText.setSelectionRange(start,finish,direction);
        editText.scrollTop=fraction===undefined ? top : editText.scrollHeight*fraction-editText.clientHeight/2;
        if (pasteQuery.value) findInPaste(start,false);
      };
      if (quote) {
        details.className="reply-quote";
        edit.textContent=/^(?:Turn|Message) \d+ · /.test(block.reference) ?
          block.reference.includes(" + ") ? "Go to turn" : block.reference.endsWith("You") ? "Go to prompt" :
            block.reference.endsWith("Reply") ? "Go to reply" : "Go to source" : block.reference ? "Go to source" : "Go to reply";
        edit.removeAttribute("aria-haspopup");
        edit.onclick=()=>showSource(block.sourceIndex);
      }
      remove.type="button";
      remove.textContent=(quote ? "Remove quote " : "Remove paste ")+block.id;
      remove.onclick=()=>{
        removed={id:block.id,text:block.text,at:block.start,sourceIndex:block.sourceIndex,reference:block.reference,sourceKey:block.sourceKey};
        replace(block.start,end(block),"");
        undoOnKey=true;
        prompt.focus();
      };
      details.dataset.pasteId=String(block.id);
      details.append(summary,preview,edit,remove);
      if (!quote) {
        const peers=blocks.filter(peer=>peer!==block && peer.sourceIndex===undefined && peer.title===block.title);
        for (const peer of peers) {
          const compare=document.createElement("button");
          compare.type="button";
          compare.textContent="Compare with paste "+peer.id;
          compare.onclick=()=>{
            details.querySelector(".paste-difference")?.remove();
            const a=block.text.split("\n"), b=peer.text.split("\n");
            let i=0;
            while (i<a.length && a[i]===b[i]) i++;
            const result=document.createElement("div");
            result.className="paste-difference";
            result.setAttribute("role","status");
            result.textContent=i===Math.max(a.length,b.length) ? "Identical pastes" : "First difference · line "+(i+1);
            for (const [source,lines] of [[block,a],[peer,b]]) {
              const jump=document.createElement("button");
              jump.type="button";
              jump.textContent="Open paste "+source.id;
              jump.onclick=()=>{
                const from=i>=lines.length ? source.text.length : lines.slice(0,i).join("\n").length+Number(i>0);
                list.querySelector('[data-paste-id="'+source.id+'"] > button').click();
                if (editor.open) revealEdit(from,from+(lines[i]?.length || 0));
              };
              result.append("\n",jump,"  ",lines[i] ?? "(end)");
            }
            compare.after(result);
            result.scrollIntoView({block:"nearest"});
          };
          details.append(compare);
        }
        if (block.previousText!==undefined) {
          const restore=document.createElement("button");
          restore.type="button";
          restore.textContent="Undo changes to paste "+block.id;
          restore.onclick=()=>{
            if (prompt.readOnly || !blocks.includes(block)) return;
            if (text().length-block.text.length+block.previousText.length>limit) {
              status.textContent="Shorten the message to restore this paste.";
              return;
            }
            const original=blockFor(block.previousText,block.start,block.id);
            replace(block.start,end(block),original.label,original);
            prompt.focus();
          };
          history.append(restore);
        }
      }
      if (quote && block.reference) {
        const source=document.createElement("button"), prefix="> "+block.reference+"\n";
        const lines=block.text.replace(/^\n\n/,""), included=lines.startsWith(prefix);
        source.type="button";
        source.textContent=included ? "Omit reference" : "Include reference";
        source.setAttribute("aria-pressed",String(included));
        source.title=block.reference;
        source.onclick=()=>{
          if (prompt.readOnly || prompt.disabled) return;
          const raw=(block.text.startsWith("\n\n") ? "\n\n" : "")+(included ? lines.slice(prefix.length) : prefix+lines);
          if (text().length-block.text.length+raw.length>limit) {
            status.textContent="The reference exceeds the draft limit.";
            return;
          }
          const updated=blockFor(raw,block.start,block.id,block.sourceIndex,block.reference,block.sourceKey);
          updated.matchedLine=block.matchedLine;
          replace(block.start,end(block),updated.label,updated);
          const item=list.querySelector('[data-paste-id="'+block.id+'"]');
          if (item) {item.open=true;item.lastElementChild.focus();}
        };
        if (block.sourceKey?.startsWith("find:")) {
          const jump=document.createElement("button");
          jump.type="button";
          jump.textContent="Show source";
          jump.onclick=()=>{
            const entry=by("chat").querySelector('article[data-message-index="'+block.sourceIndex+'"]');
            if (entry) entry.scrollIntoView({block:"center"});
            else status.textContent="Load earlier messages to see this source.";
          };
          details.append(jump);
        }
        details.append(source);
      }
      list.append(details);
    }
    paint(display,blocks);
  }
  function lengthLimit() {
    const folded=blocks.reduce((sum,b)=>sum+b.text.length-b.label.length,0);
    prompt.maxLength=Math.max(display.length,limit-folded);
    removal.hidden=!removed;
    if (!removed) return;
    const excess=display.length+folded+removed.text.length-limit;
    const label=(removed.sourceIndex!==undefined ? "Quote " : "Paste ")+removed.id;
    const message=excess>0 ? "Shorten the message by "+excess.toLocaleString()+" characters to restore "+label+"."
      : "Removed "+label+".";
    if (removalStatus.textContent!==message) removalStatus.textContent=message;
    undo.setAttribute("aria-label","Undo removal of "+label);
    undo.disabled=excess>0;
  }
  function moveRemoval(from,to,newLength) {
    undoOnKey=false;
    if (!removed || removed.at<=from) return;
    // Keep the insertion point relative to text surviving the edit. If the
    // edit spans it, place the recovered paste after the replacement.
    if (removed.at>=to) removed.at+=newLength-(to-from);
    else removed.at=from+newLength;
  }
  function undoRemoval() {
    if (!removed || undo.disabled) return;
    const {at,text,id,sourceIndex,reference,sourceKey}=removed;
    removed=undefined;
    const block=blockFor(text,at,id,sourceIndex,reference,sourceKey);
    replace(at,at,block.label,block);
    prompt.focus();
  }
  undo.onclick=undoRemoval;
  prompt.addEventListener("keydown",event=>{
    if (!undoOnKey || !removed || event.isComposing || event.shiftKey || event.altKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=="z") return;
    event.preventDefault();
    undoRemoval();
  });
  function reconcile() {
    const next=prompt.value;
    if (display===next) return;
    // Repeated text near the insertion can make a string diff ambiguous.
    // Anchor the diff at the actual selection recorded by beforeinput.
    const [from,to]=editRange || [display.length,0];
    editRange=undefined;
    let first=0, suffix=0;
    while (first<Math.min(from,next.length) && display[first]===next[first]) first++;
    const maxSuffix=Math.min(display.length-to,Math.min(display.length,next.length)-first);
    while (suffix<maxSuffix && display.at(-1-suffix)===next.at(-1-suffix)) suffix++;
    moveRemoval(first,display.length-suffix,next.length-first-suffix);
    const oldLength=blocks.length;
    blocks=blocks.filter(block=>{
      if (end(block)<=first) return true;
      if (block.start<display.length-suffix) return false;
      block.start+=next.length-display.length;
      return true;
    });
    display=next;
    if (oldLength!==blocks.length) draw();
    else if (blocks.length) paint(display,blocks);
    lengthLimit();
  }
  function text() { reconcile(); return slice(0,display.length); }
  function selection(from=prompt.selectionStart,to=prompt.selectionEnd) {
    for (const block of blocks) {
      if (from===to && from>block.start && from<end(block)) return [end(block),end(block)];
      if (from<end(block) && to>block.start) {
        from=Math.min(from,block.start);
        to=Math.max(to,end(block));
      }
    }
    return [from,to];
  }
  function blockFor(raw,start,id=++sequence,sourceIndex,reference,sourceKey) {
    if (typeof sourceKey!=="string" || sourceKey.length>80) sourceKey=undefined;
    if (typeof reference!=="string" || reference.length>320) reference=undefined;
    if (!Number.isSafeInteger(sourceIndex) || sourceIndex<0) sourceIndex=undefined;
    const content=sourceIndex===undefined ? raw : raw.replace(/^\n\n/,"").replace(/^> /gm,"");
    const words=content.match(/\S+/gu)?.length || 0;
    const opening=content.match(/[^\s][^\r\n]*/u)?.[0].trimEnd() || "Blank text";
    const name=sourceIndex===undefined ? opening : "Quote · "+opening;
    const title=name.length>120 ? name.slice(0,119)+"…" : name;
    // Clipboard text has no file provenance. Count CRLF once and don't count
    // an empty line after a final terminator.
    const lines=(content.match(/\r\n?|\n/g)?.length || 0)+(/[\r\n]$/.test(content) ? 0 : 1);
    return {start,id,sourceIndex,reference,sourceKey,text:raw,label:pasteLabel(id),title,lines:lines+(lines===1 ? " line" : " lines"),
      count:words+" "+(words===1 ? "word" : "words")};
  }
  // Textareas normalize newlines. Keep the saved separators on untouched lines
  // and use the paste's own newline style for additional lines.
  function editedText() {
    const separators=editing.text.match(/\r\n|\r|\n/g) || [];
    if (!separators.length) return editText.value;
    const before=editing.text.split(/\r\n|\r|\n/), after=editText.value.split("\n");
    let tail=0;
    while (tail<Math.min(before.length,after.length) && before.at(-1-tail)===after.at(-1-tail)) tail++;
    return after.map((line,i)=>{
      if (i===after.length-1) return line;
      const original=i>=after.length-tail-1 ? i+before.length-after.length : i;
      return line+(separators[original] ?? separators[0]);
    }).join("");
  }
  function validateEdit() {
    if (!editing) return;
    const replacement=editedText();
    const excess=text().length-editing.text.length+replacement.length-limit;
    const message=!replacement ? "Enter text or cancel and remove the paste." :
      excess>0 ? "Shorten this paste by "+excess.toLocaleString()+" characters to save." : "";
    by("editPasteStatus").textContent=message;
    saveEdit.disabled=Boolean(message) || prompt.readOnly;
    return replacement;
  }
  const pasteSearch=by("pasteSearch"), pasteQuery=by("pasteQuery"), pasteCount=by("pasteCount");
  const pasteCase=by("pasteCase"), pasteWord=by("pasteWord"), replacement=by("pasteReplacement");
  const plan=by("pastePlan"), review=by("reviewPaste"), undoPaste=by("undoPasteChange"), apply=by("applyPaste");
  let localHits=[], cursor=-1, shown, checked;
  const redoPaste=by("redoPasteChange"), selectedOnly=by("pasteSelected");
  const history=[], future=[], deletion=by("pasteDelete"), undoPicks=by("pasteUndoPicks");
  const summary=by("pasteSummary"), commit=by("pasteCommit");
  const preserve=by("pastePreserve"), skipped=by("pasteSkipped"), whole=by("pasteWholePlan");
  let skippedOnly=false, hiddenSelection;
  const replacementAt=at=>preserve.checked ?
    promptCaseText(editText.value.slice(at,at+pasteQuery.value.length),replacement.value) : replacement.value;
  preserve.onchange=()=>showPlan();
  function filterPlan(skip=false,subset) {
    selectedOnly.checked=false;
    skippedOnly=skip;
    hiddenSelection=subset;
    showPlan();
  }
  skipped.onclick=()=>filterPlan(true);
  whole.onclick=()=>filterPlan();
  by("pasteHidden").onclick=()=>{
    commit.close();
    const visible=new Set(shownHits());
    filterPlan(false,new Set([...checked].filter(at=>!visible.has(at))));
    whole.focus();
  };
  let previousPicks;
  function resetPicks() {
    previousPicks=undefined;
    undoPicks.hidden=true;
    confirmedHidden=false;
  }
  function clearPasteUndo() {
    undoPaste.hidden=redoPaste.hidden=true;
    history.length=future.length=0;
    deletion.checked=false;
    summary.hidden=true;
  }
  function capturePaste() {
    return {text:editText.value,start:editText.selectionStart,end:editText.selectionEnd,top:editText.scrollTop,
      query:pasteQuery.value,sensitive:pasteCase.checked,word:pasteWord.checked,cursor,shown,
      plan:!plan.hidden,only:selectedOnly.checked,checked:checked && Array.from(checked),choiceTop:by("pasteChoices").scrollTop};
  }
  function checkpoint() {
    history.push(capturePaste());
    if (history.length>24) history.shift();
    future.length=0;
    undoPaste.hidden=false;
    redoPaste.hidden=true;
  }
  function restorePaste(from,to) {
    if (!from.length) return;
    summary.hidden=true;
    to.push(capturePaste());
    const state=from.pop();
    undoPaste.hidden=!history.length;
    redoPaste.hidden=!future.length;
    editText.value=state.text;
    validateEdit();
    if (!pasteSearch.hidden) {
      findInPaste(state.start,false);
      if (state.query===pasteQuery.value && state.word===pasteWord.checked && state.sensitive===pasteCase.checked) {
        shown=state.shown;
        selectedOnly.checked=state.only;
        checked=state.checked && new Set(state.checked);
        if (state.plan) review.click();
        showHit(state.cursor,false);
        by("pasteChoices").scrollTop=state.choiceTop;
      }
    }
    editText.focus();
    editText.setSelectionRange(state.start,state.end);
    editText.scrollTop=state.top;
  }
  function closePlan(reset=true) {
    plan.hidden=true;
    review.setAttribute("aria-expanded","false");
    by("pasteChoices").replaceChildren();
    if (reset) {checked=hiddenSelection=undefined;skippedOnly=selectedOnly.checked=false;resetPicks();}
  }
  let confirmedHidden=false;
  // Wrapping from the first hit to the last should not render a potentially
  // 200,000-row list. Include the active hit alongside the loaded matches.
  function shownHits() {
    if (skippedOnly) return localHits.filter(at=>!checked.has(at)).slice(0,shown);
    if (hiddenSelection) return localHits.filter(at=>hiddenSelection.has(at)).slice(0,shown);
    const hits=selectedOnly.checked ? localHits.filter(at=>checked.has(at)).slice(0,shown) : localHits.slice(0,shown);
    if (cursor>=shown && cursor<localHits.length && (!selectedOnly.checked || checked.has(localHits[cursor])) &&
        !hits.includes(localHits[cursor])) hits.push(localHits[cursor]);
    return hits;
  }
  function selectionCount() {
    confirmedHidden=false;
    const hits=shownHits(), visible=hits.length;
    const hidden=checked.size-hits.filter(at=>checked.has(at)).length;
    skipped.textContent="Skipped ("+(localHits.length-checked.size)+")";
    skipped.disabled=checked.size===localHits.length;
    skipped.hidden=skippedOnly;
    whole.hidden=!skippedOnly && !hiddenSelection;
    whole.textContent=hiddenSelection ? "Hidden selection · Show all matches" : "Show all matches";
    by("pasteShown").hidden=visible===localHits.length || selectedOnly.checked || !whole.hidden;
    by("pasteOnlyShown").hidden=by("pasteShown").hidden;
    by("pasteOnlyShown").textContent="Keep only shown · drop "+hidden;
    by("pasteReveal").hidden=!selectedOnly.checked || checked.size>0;
    by("pastePrevSelected").disabled=by("pasteNextSelected").disabled=!checked.size;
    by("pastePlanCount").textContent=visible+" of "+localHits.length+" shown · "+checked.size+" selected"+(hidden ? " · "+hidden+" selected beyond this list" : "");
    apply.dataset.unseen=String(hidden);
    const pending=!replacement.value && !deletion.checked;
    apply.disabled=pending || !checked.size || checked.size*replacement.value.length>limit;
    apply.textContent=(deletion.checked ? "Delete " : "Replace ")+checked.size+" in this paste";
    apply.title=pending ? "Enter a replacement or choose Delete matches." :
      checked.size && apply.disabled ? "Shorten the replacement to fit the draft." : "Review the updated text before saving.";
  }
  function revealChoice() {
    if (plan.hidden || cursor<0) return;
    const choices=by("pasteChoices");
    if (cursor>=shown || !choices.querySelector('[data-index="'+cursor+'"]')) showPlan();
    choices.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const row=choices.querySelector('[data-index="'+cursor+'"]');
    if (row) {row.setAttribute("aria-current","true");row.scrollIntoView({block:"nearest"});}
  }
  function showPlan() {
    if (plan.hidden || !checked) return;
    const choices=by("pasteChoices"), text=editText.value;
    choices.replaceChildren();
    const lines=text.split("\n");
    let i=0,line=0,start=0;
    const visible=shownHits(), combined=new Map();
    function linePreview(entry) {
      // Include selected hits beyond the visible page, without building unbounded previews.
      const {begin,end,output,number}=entry;
      let endOfEdit=begin, result="";
      for (let k=entry.index;k<localHits.length && localHits[k]<end;k++) {
        const offset=localHits[k];
        if (!checked.has(offset)) continue;
        result+=text.slice(endOfEdit,offset)+replacementAt(offset);
        endOfEdit=offset+pasteQuery.value.length;
        if (result.length>limit) break;
      }
      output.textContent="L"+number+" after · "+(result.length>limit ? "Replacement exceeds the draft limit" :
        result+text.slice(endOfEdit,end) || "(empty line)");
    }
    for (const at of visible) {
      while (i<localHits.length && localHits[i]!==at) i++;
      while (line<lines.length-1 && start+lines[line].length<at) start+=lines[line++].length+1;
      const source=lines[line],pos=at-start,finish=pos+pasteQuery.value.length;
      const row=document.createElement("div"), box=document.createElement("input");
      row.className="paste-choice";
      row.dataset.index=String(i);
      if (i===cursor) row.setAttribute("aria-current","true");
      box.type="checkbox";
      box.checked=checked.has(at);
      box.onchange=()=>{
        resetPicks();
        if (box.checked) checked.add(at); else checked.delete(at);
        if (selectedOnly.checked || skippedOnly) showPlan();
        else {
          selectionCount();
          if (combined.has(lineStart)) linePreview(combined.get(lineStart));
        }
      };
      const old=document.createElement("del"), preview=document.createElement("ins");
      old.textContent=text.slice(at,at+pasteQuery.value.length);
      preview.textContent=replacementAt(at) || (deletion.checked ? "[omitted]" : "…");
      if (deletion.checked) preview.className="paste-omitted";
      const sample=document.createElement("button");
      sample.type="button";
      sample.className="paste-jump";
      sample.title="Show match "+(i+1)+" in the paste";
      const index=i;
      sample.onclick=event=>{event.preventDefault();showHit(index);};
      const head=source.slice(0,pos),tail=source.slice(finish);
      sample.append("L"+(line+1)+" · ",head.length<=32 ? head : "… "+head.slice(-32).replace(/^\S+\s+/,""),
        old," → ",preview,tail.length<=32 ? tail : tail.slice(0,32).replace(/\s+\S+$/,"")+" …");
      const expand=document.createElement("button");
      expand.type="button";
      expand.textContent="Line";
      expand.setAttribute("aria-expanded","false");
      expand.setAttribute("aria-label","Show original line "+(line+1));
      expand.onclick=()=>{
        const open=expand.getAttribute("aria-expanded")==="true";
        expand.setAttribute("aria-expanded",String(!open));
        if (open) row.nextElementSibling.remove();
        else {
          const context=document.createElement("div");
          context.className="paste-line";
          context.textContent=source;
          row.after(context);
        }
      };
      box.setAttribute("aria-label","Include match "+(i+1)+" · "+sample.textContent);
      row.append(box,sample,expand);
      choices.append(row);
      const lineStart=start;
      if ((deletion.checked || replacement.value) && (localHits[i+1]<start+source.length || localHits[i-1]>=start)) {
        if (!combined.has(start)) {
          let index=i;
          while (index>0 && localHits[index-1]>=start) index--;
          const output=document.createElement("div");
          output.className="paste-line paste-combined";
          combined.set(start,{begin:start,end:start+source.length,output,number:line+1,index});
        }
        choices.append(combined.get(start).output);
      }
    }
    for (const entry of combined.values()) linePreview(entry);
    const available=skippedOnly ? localHits.length-checked.size : hiddenSelection?.size;
    by("pasteMore").hidden=visible.length>=(available ?? (selectedOnly.checked ? checked.size : localHits.length));
    selectionCount();
  }
  review.onclick=()=>{
    if (!plan.hidden) return closePlan(false);
    plan.hidden=false;
    review.setAttribute("aria-expanded","true");
    if (!checked) {shown=40;checked=new Set(localHits);}
    showPlan();
    revealChoice();
    replacement.focus();
  };
  function jumpChecked(step) {
    for (let i=1;i<=localHits.length;i++) {
      const index=(cursor+step*i+localHits.length)%localHits.length;
      if (checked.has(localHits[index])) return showHit(index);
    }
  }
  selectedOnly.onchange=()=>{
    skippedOnly=false;
    hiddenSelection=undefined;
    showPlan();
    if (selectedOnly.checked && !checked.has(localHits[cursor])) jumpChecked(1);
    else revealChoice();
  };
  by("pastePrevSelected").onclick=()=>jumpChecked(-1);
  by("pasteNextSelected").onclick=()=>jumpChecked(1);
  by("pasteMore").onclick=()=>{shown+=40;showPlan();};
  function pick(hits) {
    previousPicks=checked;
    checked=new Set(hits);
    undoPicks.hidden=false;
    showPlan();
  }
  by("pasteShown").onclick=()=>pick([...checked,...shownHits()]);
  by("pasteOnlyShown").onclick=()=>pick(shownHits());
  by("pasteAll").onclick=()=>pick(localHits);
  by("pasteNone").onclick=()=>pick([]);
  by("pasteReveal").onclick=()=>selectedOnly.click();
  undoPicks.onclick=()=>{checked=previousPicks;resetPicks();showPlan();};
  replacement.oninput=()=>{deletion.checked=false;showPlan();};
  deletion.onchange=()=>{if (deletion.checked) replacement.value="";showPlan();};
  function applyChecked() {
    if (apply.disabled || !checked?.size) return;
    if (Number(apply.dataset.unseen) && !confirmedHidden) {
      confirmedHidden=true;
      apply.textContent="Confirm "+checked.size+" changes including "+apply.dataset.unseen+" hidden";
      return;
    }
    const before=editText.value;
    let last=0, lines=0, lastStart=0, index=0, delta=0, lastLength=0, length=0;
    const pieces=[];
    for (const at of localHits) if (checked.has(at)) {
      if (!last || before.slice(last,at).includes("\n")) lines++;
      const value=replacementAt(at);
      if (!index++) length=value.length;
      lastStart=at+delta;
      lastLength=value.length;
      delta+=lastLength-pasteQuery.value.length;
      pieces.push(before.slice(last,at),value);
      last=at+pasteQuery.value.length;
    }
    const start=localHits.find(at=>checked.has(at));
    checkpoint();
    editText.value=pieces.join("")+before.slice(last);
    validateEdit();
    findInPaste(start,false);
    summary.hidden=false;
    by("pasteChanges").textContent=index+(index===1 ? " match" : " matches")+" changed on "+lines+
      (lines===1 ? " line" : " lines")+" · Save to update the draft.";
    by("pasteFirstEdit").onclick=()=>revealEdit(start,start+length);
    by("pasteLastEdit").onclick=()=>revealEdit(lastStart,lastStart+lastLength);
    revealEdit(start,start+length);
    return true;
  }
  apply.onclick=applyChecked;
  undoPaste.onclick=()=>restorePaste(history,future);
  redoPaste.onclick=()=>restorePaste(future,history);
  function revealEdit(start,end) {
    editText.focus();
    editText.setSelectionRange(start,end);
    const lines=editText.value.slice(0,start).split("\n").length-1;
    editText.scrollTop=editText.scrollHeight*(lines+.5)/editText.value.split("\n").length-editText.clientHeight/2;
  }
  function showHit(index,move=true) {
    cursor=localHits.length ? (index+localHits.length)%localHits.length : -1;
    by("pastePrevious").disabled=by("pasteNext").disabled=localHits.length<2;
    pasteCount.textContent=!pasteQuery.value ? "" : cursor<0 ? "No matches" : "Match "+(cursor+1)+" of "+localHits.length;
    revealChoice();
    if (move && cursor>=0) {
      const start=localHits[cursor];
      revealEdit(start,start+pasteQuery.value.length);
    }
  }
  function findInPaste(at,move) {
    closePlan();
    const boundary="[\\p{L}\\p{M}\\p{N}_]", term=RegExp.escape(pasteQuery.value);
    const regex=new RegExp(pasteWord.checked ? "(?<!"+boundary+")"+term+"(?!"+boundary+")" : term,pasteCase.checked ? "gu" : "giu");
    localHits=pasteQuery.value ? Array.from(editText.value.matchAll(regex),m=>m.index) : [];
    review.disabled=!localHits.length;
    review.textContent="Review "+localHits.length+" paste "+(localHits.length===1 ? "match" : "matches");
    showHit(Math.max(0,localHits.findIndex(offset=>offset>=at)),move);
  }
  by("findInPaste").onclick=()=>{
    by("findInPaste").hidden=true;
    pasteSearch.hidden=false;
    findInPaste(editText.selectionStart,false);
    pasteQuery.focus();pasteQuery.select();
  };
  by("closePasteSearch").onclick=()=>{
    closePlan();
    pasteSearch.hidden=true;
    by("findInPaste").hidden=false;
    editText.focus();
  };
  pasteQuery.oninput=()=>findInPaste(0,false);
  pasteCase.onchange=pasteWord.onchange=()=>{
    const picks=checked, only=selectedOnly.checked, open=!plan.hidden;
    findInPaste(0,false);
    if (picks) {
      checked=new Set(localHits.filter(at=>picks.has(at)));
      selectedOnly.checked=only;
      if (open && localHits.length) review.click();
    }
  };
  by("pastePrevious").onclick=()=>showHit(cursor-1);
  by("pasteNext").onclick=()=>showHit(cursor+1);
  editor.addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if (event.target===editText && !event.altKey && (event.ctrlKey || event.metaKey) &&
        ["z","y"].includes(event.key.toLowerCase())) {
      (event.shiftKey || event.key.toLowerCase()==="y" ? redoPaste : undoPaste).click();
    }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") by("findInPaste").click();
    else if (pasteSearch.hidden) return;
    else if (event.key==="Escape") by("closePasteSearch").click();
    else if (event.key==="Enter" && event.target===pasteQuery) showHit(cursor);
    else if (event.key==="F3") showHit(cursor+(event.shiftKey ? -1 : 1));
    else return;
    event.preventDefault();event.stopPropagation();
  });
  editText.onbeforeinput=event=>{
    if (["historyUndo","historyRedo"].includes(event.inputType)) {
      event.preventDefault();
      (event.inputType==="historyUndo" ? undoPaste : redoPaste).click();
    } else checkpoint();
  };
  editText.oninput=()=>{
    summary.hidden=true;
    validateEdit();
    if (!pasteSearch.hidden) findInPaste(editText.selectionStart,false);
  };
  function rememberPosition() {
    if (editing) editing.editorPosition={start:editText.selectionStart,finish:editText.selectionEnd,
      direction:editText.selectionDirection,top:editText.scrollTop};
  }
  const leave=by("pasteLeave");
  editor.oncancel=event=>{
    if (!editing || editText.value===editing.text.replace(/\r\n?/g,"\n")) return rememberPosition();
    event.preventDefault();
    by("saveLeavingPaste").disabled=saveEdit.disabled;
    leave.showModal();
  };
  by("discardPaste").onclick=()=>{leave.close();editor.close();};
  by("saveLeavingPaste").onclick=()=>{leave.close();saveEdit.click();};
  by("cancelPasteEdit").onclick=()=>editor.requestClose();
  editor.onclose=()=>{ if (!editor.open) editing=undefined; };
  saveEdit.onclick=()=>{
    if (!checked?.size || !replacement.value && !deletion.checked) return saveCurrentText();
    if (plan.hidden) review.click();
    confirmedHidden=false;
    const unseen=Number(apply.dataset.unseen);
    by("pasteHidden").hidden=!unseen;
    by("pasteHidden").textContent="Review "+unseen+" hidden";
    by("pasteCommitInfo").textContent=checked.size+" of "+localHits.length+" matches selected. "+
      (unseen ? unseen+" selected beyond this list. " : "")+
      (apply.disabled ? apply.title : "These changes are still in preview.");
    by("pasteApplySave").disabled=apply.disabled;
    by("pasteApplySave").textContent="Apply and save";
    commit.showModal();
  };
  by("pasteContinue").onclick=()=>commit.close();
  by("pasteAsIs").onclick=()=>{commit.close();saveCurrentText();};
  by("pasteApplySave").onclick=()=>{
    if (!applyChecked()) {
      by("pasteApplySave").textContent=apply.textContent+" and save";
      return;
    }
    commit.close();
    saveCurrentText();
  };
  function saveCurrentText() {
    if (!editing || !blocks.includes(editing)) return;
    const replacement=validateEdit();
    if (saveEdit.disabled) return;
    rememberPosition();
    const block=blockFor(replacement,editing.start,editing.id);
    block.editorPosition=editing.editorPosition;
    block.previousText=block.text===editing.text ? editing.previousText : editing.text;
    editor.close();
    replace(editing.start,end(editing),block.label,block);
    list.querySelector('[data-paste-id="'+block.id+'"] summary')?.focus();
  }
  function replace(from,to,value,block) {
    moveRemoval(from,to,value.length);
    blocks=blocks.filter(item=>end(item)<=from || item.start>=to);
    for (const item of blocks) if (item.start>=to) item.start+=value.length-(to-from);
    if (block) { blocks.push(block); blocks.sort((a,b)=>a.start-b.start); }
    prompt.value=display=display.slice(0,from)+value+display.slice(to);
    prompt.setSelectionRange(from+value.length,from+value.length);
    draw(); lengthLimit();
    prompt.dispatchEvent(new Event("input",{bubbles:true}));
  }
  function addQuote(excerpt,index,reference,historyEdit,matchedLine,sourceKey) {
    if (!excerpt || prompt.readOnly || prompt.disabled) return;
    // Keep separators inside the removable block. Removing it restores the exact original draft.
    const draft=text();
    const at=historyEdit ? prompt.selectionStart : display.length;
    const finish=historyEdit?.replace ? prompt.selectionEnd : at;
    if (historyEdit?.replace && display.slice(at,finish)!==historyEdit.replace) return;
    const raw=(at ? "\n\n" : "")+excerpt.replace(/^/gm,"> ")+"\n";
    if (draft.length+raw.length-(finish-at)>limit) {
      status.textContent="Select less text to keep the draft within "+limit.toLocaleString()+" characters.";
      return;
    }
    const block=blockFor(raw,at,undefined,index,reference,sourceKey);
    block.matchedLine=matchedLine;
    const saved=historyEdit && metadata(), offsets=historyEdit?.links.offsets();
    replace(at,finish,block.label,block);
    if (historyEdit) {
      by("undoRecallInsert").hidden=false;
      undoReplacement=()=>{
        restore(draft,saved);
        historyEdit.links.restoreOffsets(offsets);
        prompt.dispatchEvent(new Event("input",{bubbles:true}));
        redoQuote=()=>addQuote(excerpt,index,reference,historyEdit);
        return {start:at,end:finish,scroll:historyEdit.scroll};
      };
    }
    prompt.focus();
  }
  function findQuote(key) {
    return blocks.findLast(block=>block.sourceKey===key);
  }
  function expandQuote(sourceKey,excerpt,index,reference,links) {
    const prior=findQuote(sourceKey);
    if (!prior || !excerpt || prompt.readOnly || prompt.disabled) return;
    const draft=text(), saved=metadata(), offsets=links.offsets(), scroll=prompt.scrollTop;
    const prefix=prior.text.startsWith("\n\n") ? "\n\n" : "";
    const include=prior.reference && prior.text.startsWith(prefix+"> "+prior.reference+"\n");
    const raw=prefix+(include ? "> "+reference+"\n" : "")+excerpt.replace(/^/gm,"> ")+"\n";
    if (draft.length-prior.text.length+raw.length>limit) {
      status.textContent="The expanded quote exceeds the draft limit.";
      return;
    }
    const block=blockFor(raw,prior.start,prior.id,index,reference,sourceKey);
    replace(prior.start,end(prior),block.label,block);
    by("undoRecallInsert").hidden=false;
    undoReplacement=()=>{
      restore(draft,saved);
      links.restoreOffsets(offsets);
      prompt.dispatchEvent(new Event("input",{bubbles:true}));
      redoQuote=()=>expandQuote(sourceKey,excerpt,index,reference,links);
      return {start:prior.start,end:prior.start,scroll};
    };
    prompt.focus();
  }
  function enableQuotes(chat,goTo,bookmarks) {
    showSource=goTo;
    const result=by("chatQuoteHit");
    if (result) {
      const sourceKey=()=>result.dataset.cell || result.dataset.command;
      const sameSource=block=>block.sourceIndex===Number(result.dataset.index) &&
        block.sourceKey===sourceKey() && block.reference===result.dataset.reference;
      const currentQuote=()=>blocks.find(block=>sameSource(block) && [
          result.dataset.excerpt?.replace(/^/gm,"> ")+"\n",
          block.reference && "> "+block.reference+"\n"+result.dataset.excerpt?.replace(/^/gm,"> ")+"\n"
        ].includes(block.text.replace(/^\n\n/,"")));
      const expandCell=by("expandCellQuote"), row=by("chatQuoteRow");
      expandCell.onclick=()=>{
        const cell=currentQuote();
        if (!cell || !result.dataset.cell || row.hidden || prompt.readOnly || prompt.disabled) return;
        const raw=(cell.text.startsWith("\n\n") ? "\n\n" : "")+row.dataset.excerpt.replace(/^/gm,"> ")+"\n";
        if (text().length-cell.text.length+raw.length>limit) {
          status.textContent="The full row exceeds the draft limit. Shorten the draft to expand this quote.";
          return;
        }
        const updated=blockFor(raw,cell.start,cell.id,cell.sourceIndex);
        replace(cell.start,end(cell),updated.label,updated);
        const item=list.querySelector('[data-paste-id="'+cell.id+'"]');
        if (item) { item.open=true;item.querySelector("summary").focus(); }
      };
      const update=by("updateCommandQuote");
      update.onclick=()=>{
        const prior=blocks.find(sameSource);
        if (!prior || !result.dataset.command || prompt.readOnly || prompt.disabled) return;
        const reference="> "+prior.reference+"\n";
        const raw=(prior.text.startsWith("\n\n") ? "\n\n" : "")+
          (prior.text.replace(/^\n\n/,"").startsWith(reference) ? reference : "")+result.dataset.excerpt.replace(/^/gm,"> ")+"\n";
        if (text().length-prior.text.length+raw.length>limit) {
          status.textContent="The new quote exceeds the draft limit.";
          return;
        }
        const updated=blockFor(raw,prior.start,prior.id,prior.sourceIndex,prior.reference,prior.sourceKey);
        updated.matchedLine=result.dataset.matchedLine;
        replace(prior.start,end(prior),updated.label,updated);
        result.focus();
      };
      refreshQuote=()=>{
        const prior=!result.hidden && result.dataset.command && !currentQuote() && blocks.find(sameSource);
        update.hidden=!prior;
        if (prior) {
          const lines=result.dataset.excerpt.split(/\r\n?|\n/).length;
          update.textContent="Update quote "+prior.id+" · "+quoteLines(prior)+" → "+lines+(lines===1 ? " line" : " lines");
        }
        expandCell.hidden=result.hidden || !result.dataset.cell || row.hidden || !currentQuote();
        if (!expandCell.hidden) {
          expandCell.textContent="Replace cell quote"+(blocks.length>1 ? " "+currentQuote().id : "")+" with row";
          row.textContent="Add row separately";
        } else if (row.dataset.label) row.textContent=row.dataset.label;
        row.title=expandCell.hidden ? "Quote row with column names" : "Keep both the quoted cell and the full row";
        if (result.hidden) return;
        const quoted=!!currentQuote();
        result.textContent=quoted ? "Quoted · Show" : prior ? "Add separately" : result.dataset.cell ? "Quote cell" : "Quote result";
        result.title=quoted ? "Show this quote in the draft" : "Add this result to your draft without sending";
      };
      if (typeof MutationObserver==="function") new MutationObserver(refreshQuote).observe(result,{attributes:true,attributeFilter:["hidden","data-index","data-excerpt","data-cell","data-reference","data-command"]});
      result.onclick=()=>{
        if (result.matchParts?.length && new Set(result.matchParts.map(part=>part.block.closest("article"))).size>1) {
          chat.dispatchEvent(new CustomEvent("quote-search-turn",{detail:result.matchParts}));
          return;
        }
        const existing=currentQuote();
        if (!existing) {
          const source=Number(result.dataset.index);
          const range=CSS.highlights.get("transcript-current")?.values().next().value;
          const article=range?.startContainer.parentElement?.closest("article[data-message-index]");
          if (result.dataset.cell || !article || Number(article.dataset.messageIndex)===source)
            return addQuote(result.dataset.excerpt,source,result.dataset.reference,undefined,result.dataset.matchedLine,sourceKey());
          const dialog=by("quoteTarget");
          const pair=[];
          function choice(button,where,index,text) {
            const turn=Array.from(chat.querySelectorAll('article[data-role="user"]')).filter(el=>Number(el.dataset.messageIndex)<=index).length;
            const label=turn && by("earlier").hidden && !chat.querySelector(".history-gap") ? "turn "+turn : "message "+(index+1);
            const strong=document.createElement("strong");
            pair.push({index,label,text});
            strong.textContent="Quote "+where+" "+label;
            button.replaceChildren(strong,text);
            button.onclick=()=>{
              dialog.close();
              if (Number(result.dataset.index)===source && chat.contains(article)) addQuote(text,index);
            };
          }
          choice(by("quoteProjectTurn"),chat.projectMatch && !chat.projectMatch.global ? "project" : "search",source,result.dataset.excerpt);
          const body=range.startContainer.parentElement.closest(".turn-body,pre,code") || range.startContainer.parentElement;
          const prefix=new Range();
          prefix.selectNodeContents(body);
          prefix.setEnd(range.startContainer,range.startOffset);
          const at=prefix.toString().length;
          choice(by("quoteFindTurn"),"Find",Number(article.dataset.messageIndex),body.textContent.slice(Math.max(at-120,0),at+range.toString().length+240));
          pair.sort((a,b)=>a.index-b.index);
          const both=by("quoteBothTurns");
          both.hidden=pair[0].text===pair[1].text;
          both.textContent="Quote both · "+pair.map(item=>item.label).join(" then ");
          both.onclick=()=>{
            dialog.close();
            if (Number(result.dataset.index)!==source || !chat.contains(article) || prompt.readOnly || prompt.disabled) return;
            const value=(display ? "\n\n" : "")+pair.map(item=>"> "+item.label+"\n"+item.text.replace(/^/gm,"> ")).join("\n\n")+"\n";
            if (text().length+value.length>limit) {
              status.textContent="The two quotes exceed the draft limit.";
              return;
            }
            prompt.focus();
            prompt.setSelectionRange(display.length,display.length);
            if (!document.execCommand("insertText",false,value)) status.textContent="Could not insert both quotes.";
          };
          by("quoteCancel").onclick=()=>dialog.close();
          dialog.showModal();
          return;
        }
        const item=list.querySelector('[data-paste-id="'+existing.id+'"]');
        if (item) {item.open=true;item.querySelector("summary").focus();}
      };
    }
    const menu=by("replySelectionMenu"), quote=by("quoteInDraft"), copy=by("copyReplySelection");
    chat.addEventListener("contextmenu",event=>{
      const selection=getSelection();
      const body=event.target.closest(".turn-body.reply-markdown");
      const article=body?.closest("article[data-message-index]");
      if (!article || !selection.rangeCount || selection.isCollapsed ||
          !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return;
      const excerpt=selection.toString();
      if (!excerpt.trim()) return;
      event.preventDefault();
      const index=Number(article.dataset.messageIndex);
      bookmarks?.prepare(body,index,selection.getRangeAt(0));
      quote.disabled=prompt.readOnly || prompt.disabled;
      quote.onclick=()=>{
        menu.hidePopover();
        if (chat.contains(article)) addQuote(excerpt,index);
      };
      copy.onclick=async()=>{
        menu.hidePopover();
        try { await window.codefactory.copyText(excerpt); }
        catch { status.textContent="Could not copy the selected text."; }
      };
      const rect=selection.getRangeAt(0).getBoundingClientRect();
      menu.showPopover();
      menu.style.left=Math.max(6,Math.min(event.clientX || rect.left,innerWidth-menu.offsetWidth-6))+"px";
      menu.style.top=Math.max(6,Math.min(event.clientY || rect.bottom,innerHeight-menu.offsetHeight-6))+"px";
      (quote.disabled ? copy : quote).focus({preventScroll:true});
    });
  }
  prompt.addEventListener("paste",event=>{
    const raw=event.clipboardData?.getData("text/plain");
    if (prompt.readOnly || !raw || (raw.length<1000 && raw.split(/\r\n|\n|\r/).length<8)) return;
    event.preventDefault();
    reconcile();
    const [from,to]=selection();
    if (text().length-slice(from,to).length+raw.length>limit) {
      status.textContent="The paste would exceed the "+limit.toLocaleString()+" character message limit.";
      return;
    }
    const block=blockFor(raw,from);
    replace(from,to,block.label,block);
  });
  for (const type of ["copy","cut"]) prompt.addEventListener(type,event=>{
    if (!blocks.length || prompt.selectionStart===prompt.selectionEnd) return;
    const [from,to]=selection();
    if (!blocks.some(block=>block.start<to && end(block)>from)) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain",slice(from,to));
    if (type==="cut" && !prompt.readOnly) replace(from,to,"");
  });
  prompt.addEventListener("dragstart",event=>{
    const [from,to]=selection();
    if (!blocks.some(block=>from<end(block) && to>block.start)) return;
    event.dataTransfer.setData("text/plain",slice(from,to));
    event.dataTransfer.effectAllowed="copy";
  });
  prompt.addEventListener("beforeinput",event=>{
    if (!blocks.length && !removed) return;
    if (event.inputType==="historyUndo" || event.inputType==="historyRedo") { editRange=undefined; return; }
    let {selectionStart:from,selectionEnd:to}=prompt;
    if (from===to && event.inputType.startsWith("delete")) {
      if (event.inputType.endsWith("Backward")) from=Math.max(0,from-1);
      if (event.inputType.endsWith("Forward")) to=Math.min(display.length,to+1);
    }
    const overlaps=blocks.some(block=>from<end(block) && to>block.start);
    if (overlaps) {
      [from,to]=selection(from,to);
      // Expand affected atoms before the native edit. Undo can then restore
      // their real text even after their button and range have disappeared.
      if (from<to) {
        const selected=slice(from,to).replace(/\r\n?/g,"\n");
        replace(from,to,selected);
        to=from+selected.length;
      }
      prompt.setSelectionRange(from,to);
    }
    editRange=[from,to];
  });
  function ranges() {
    reconcile();
    let offset=0;
    return blocks.map(block=>{
      const start=block.start+offset;
      offset+=block.text.length-block.label.length;
      return pasteRange(start,block);
    });
  }
  function metadata(kept=ranges()) {
    if (!removed) return kept.length ? JSON.stringify(kept) : "";
    return JSON.stringify({ranges:kept,removed:{...removed,at:sourceOffset(removed.at)}});
  }
  function restore(full,metadata) {
    undoReplacement=redoQuote=undefined;
    by("historyInsertSource").hidden=true;
    by("historyInsertSource").onclick=null;
    by("undoRecallInsert").hidden=true;
    if (editor.open) editor.close();
    let saved;
    try { saved=JSON.parse(metadata); } catch { saved=[]; }
    // Earlier drafts stored just the folded ranges, without IDs or recovery.
    const kept=Array.isArray(saved) ? saved : saved?.ranges;
    const recovery=saved?.removed;
    const validId=id=>Number.isSafeInteger(id) && id>0 && id<Number.MAX_SAFE_INTEGER;
    let last=0;
    blocks=[]; sequence=0; display=""; editRange=removed=undefined; undoOnKey=false;
    const entries=Array.isArray(kept) ? kept : [];
    for (const range of entries) if (validId(range?.[2])) sequence=Math.max(sequence,range[2]);
    if (validId(recovery?.id)) sequence=Math.max(sequence,recovery.id);
    for (const range of entries) {
      if (!Array.isArray(range)) break;
      const [start,length]=range;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start<last || length<1 || start+length>full.length) break;
      display+=full.slice(last,start).replace(/\r\n?/g,"\n");
      const block=blockFor(full.slice(start,start+length),display.length,validId(range[2]) ? range[2] : undefined,range[3],range[4],range[5]);
      blocks.push(block); display+=block.label; last=start+length;
    }
    prompt.value=display+=full.slice(last).replace(/\r\n?/g,"\n");
    if (validId(recovery?.id) && typeof recovery.text==="string" && recovery.text.length>0 && recovery.text.length<=limit &&
        Number.isSafeInteger(recovery.at) && recovery.at>=0 && recovery.at<=full.length) {
      let at=recovery.at;
      for (const block of blocks) {
        if (at<=block.start) break;
        at=Math.max(block.start,at-block.text.length+block.label.length);
      }
      removed={id:recovery.id,text:recovery.text,at,sourceIndex:recovery.sourceIndex,reference:recovery.reference,sourceKey:recovery.sourceKey};
    }
    draw(); lengthLimit();
  }
  function selectSource(start,finish) {
    const full=text(), saved=ranges(), kept=[];
    let unfolded=false;
    for (const range of saved) {
      const [at,length]=range;
      if (at+length<=start || at>=finish) { kept.push(range); continue; }
      // Expose the selected source text for editing; leave the rest of the log
      // folded so the textarea cannot normalize its original line endings.
      unfolded=true;
      if (at<start && (start-at>256 || /[\r\n]/.test(full.slice(at,start)))) kept.push([at,start-at]);
      if (at+length>finish) kept.push([finish,at+length-finish]);
    }
    if (unfolded) {
      restore(full,metadata(kept));
      prompt.dispatchEvent(new Event("input",{bubbles:true}));
    }
    const at=displayOffset(start);
    prompt.setSelectionRange(at,at+finish-start);
  }
  // For editable text, subtract the space saved by each preceding badge.
  function displayOffset(start) {
    let delta=0;
    for (const block of blocks) {
      if (block.start+delta>=start) break;
      delta+=block.text.length-block.label.length;
    }
    return start-delta;
  }
  function sourceOffset(at) {
    reconcile();
    return slice(0,at).length;
  }
  // Match editable spans independently. A literal "[1]" may be editable
  // even when an identical paste badge in the same draft is protected.
  function findEditable(pattern) {
    reconcile();
    const matches=[];
    let start=0, delta=0;
    for (const block of [...blocks,null]) {
      for (const hit of display.slice(start,block?.start).matchAll(pattern))
        matches.push({start:start+hit.index,source:start+hit.index+delta});
      if (!block) break;
      start=end(block);
      delta+=block.text.length-block.label.length;
    }
    return matches;
  }
  function findFolded(pattern,scope) {
    reconcile();
    const matches=[];
    let delta=0;
    for (const block of blocks) {
      if (!scope || block.start>=scope.start && end(block)<=scope.end) {
        for (const hit of block.text.matchAll(pattern))
          matches.push({start:block.start+delta+hit.index,text:hit[0],id:block.id,quote:block.sourceIndex!==undefined});
      }
      delta+=block.text.length-block.label.length;
    }
    return matches;
  }
  // Drafts records offsets in the original text, while the editor substitutes
  // a short label for each paste. Reveal the original without unfolding it.
  function revealFolded({start,text:needle},edit=false,options={}) {
    reconcile();
    let delta=0;
    for (const block of blocks) {
      const offset=start-block.start-delta;
      delta+=block.text.length-block.label.length;
      if (offset<0 || block.text.slice(offset,offset+needle.length)!==needle) continue;
      const item=list.querySelector('[data-paste-id="'+block.id+'"]');
      const toggle=by("draftItemsToggle");
      if (!toggle.hidden && toggle.ariaExpanded==="false") toggle.click();
      item.open=true;
      const pre=item.querySelector("pre"), node=pre.firstChild;
      const within=offset-block.text.indexOf(pre.textContent);
      if (!node || within<0 || within+needle.length>node.length) return false;
      const range=new Range();
      range.setStart(node,within);
      range.setEnd(node,within+needle.length);
      CSS.highlights.set("folded-current",new Highlight(range));
      // When the draft tray is expanded it owns scrolling. In the compact
      // composer the paste list does. The <pre> itself always grows to fit.
      const box=getComputedStyle(list).overflowY==="visible" ? by("draftItems") : list;
      const rect=range.getBoundingClientRect();
      const fraction=(rect.top-pre.getBoundingClientRect().top)/Math.max(1,pre.scrollHeight);
      box.scrollTop+=rect.top-box.getBoundingClientRect().top-(box.clientHeight-rect.height)/2;
      box.scrollIntoView({block:"nearest"});
      if (block.sourceIndex===undefined) {
        const at=block.text.slice(0,offset).replace(/\r\n?/g,"\n").length;
        block.editorPosition={start:at,finish:at+needle.length,fraction,query:needle,...options};
        if (edit) item.querySelector("button").click();
      }
      return true;
    }
    return false;
  }
  prompt.addEventListener("reveal-folded-match",event=>{
    if (revealFolded(event.detail,!!event.detail.edit)) event.preventDefault();
    else event.detail.start=displayOffset(event.detail.start);
  });
  // Apply a batch in one pass so unchanged references between edits keep
  // their IDs, original line endings, and positions in both representations.
  function replaceMatches(matches,length,value,links,beforeEdit,format) {
    const full=text(), saved=metadata(), offsets=links?.offsets();
    // Preserve offsets when Unicode case conversion expands one occurrence.
    const edits=matches.map(({start})=>format ? format(display.slice(start,start+length)) : value);
    const shifts=[0];
    for (const edit of edits) shifts.push(shifts.at(-1)+edit.length-length);
    function shift(at,key="start",size=0) {
      let low=0, high=matches.length;
      while (low<high) {
        const mid=(low+high)>>1;
        if (matches[mid][key]+length<=at) low=mid+1;
        else high=mid;
      }
      if (low<matches.length && matches[low][key]<at+size)
        return size ? null : matches[low][key]+shifts[low]+edits[low].length;
      return at+shifts[low];
    }
    let from=0, result="";
    for (const [index,{start}] of matches.entries()) {
      result+=display.slice(from,start)+edits[index];
      from=start+length;
    }
    for (const block of blocks) block.start=shift(block.start);
    if (removed) removed.at=shift(removed.at);
    undoOnKey=false;
    editRange=undefined;
    prompt.value=display=result+display.slice(from);
    draw();lengthLimit();
    links?.remapOffsets((at,size)=>shift(at,"source",size));
    prompt.dispatchEvent(new Event("input",{bubbles:true}));
    by("undoRecallInsert").hidden=length!==0;
    undoReplacement=()=>{
      restore(full,saved);
      if (offsets) links.restoreOffsets(offsets);
      prompt.dispatchEvent(new Event("input",{bubbles:true}));
      return beforeEdit;
    };
  }
  prompt.addEventListener("input",()=>{
    undoReplacement=redoQuote=undefined;
    by("historyInsertSource").hidden=true;
    by("historyInsertSource").onclick=null;
    by("undoRecallInsert").hidden=true;
  });
  prompt.addEventListener("keydown",event=>{
    if (!redoQuote || event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase()!==(event.shiftKey ? "z" : "y")) return;
    event.preventDefault();
    redoQuote();
  });
  return {text,metadata,restore,selectSource,sourceOffset,selection,findEditable,findFolded,revealFolded,replaceMatches,enableQuotes,addQuote,findQuote,expandQuote,
    canUndoReplacement:()=>!!undoReplacement,undoReplacement:()=>undoReplacement?.(),hasPastes:()=>blocks.length>0,
    protectedRewrite:()=>protectedPasteRewrite(text(),ranges()),limit};
}
if (typeof module!=="undefined") module.exports={protectedPasteRewrite};
