function createRestoreSelection(by) {
  const fieldset=by("restoreSelection"), list=by("restoreFiles"), diff=by("restoreDiff");
  const toggle=by("toggleRestoreFiles"), confirm=by("forkRestore");
  let boxes=[], inspected;
  const selectedPaths=()=>boxes.filter(box=>box.checked).map(box=>box.value);
  function update() {
    const count=selectedPaths().length;
    const available=boxes.filter(box=>!box.disabled).length;
    confirm.disabled=count===0;
    toggle.hidden=available<2;
    toggle.textContent=count===available ? "Clear selection" : "Select all available";
    by("restoreCount").textContent=available ? count+" of "+available+" available "+(available===1 ? "file" : "files")+" selected" :
      "No files available to restore";
  }
  toggle.onclick=()=>{
    const select=boxes.some(box=>!box.disabled && !box.checked);
    for (const box of boxes) box.checked=select && !box.disabled;
    update();
  };
  function reset() {
    boxes=[]; inspected=undefined;
    fieldset.hidden=true;
    list.replaceChildren();
    diff.hidden=true;
    confirm.textContent="Restart with selected files";
  }
  function render(review) {
    reset();
    const rows=[];
    function inspect(file,button) {
      inspected?.setAttribute("aria-pressed","false");
      inspected=button;
      inspected.setAttribute("aria-pressed","true");
      diff.hidden=false;
      diff.tabIndex=0;
      diff.setAttribute("role","region");
      diff.setAttribute("aria-label","Checkpoint diff for "+file.path);
      diff.textContent=file.path+"\n"+file.diff;
      diff.scrollTop=0;diff.scrollLeft=0;
    }
    for (const file of review.files) {
      const row=document.createElement("div"), box=document.createElement("input");
      const button=document.createElement("button"), action=document.createElement("span");
      const verb=file.action==="remove" ? "Remove" : "Restore";
      box.type="checkbox"; box.value=file.path; box.disabled=!file.selectable;
      box.setAttribute("aria-label",verb+" "+file.path);
      box.onchange=()=>{inspect(file,button);update();};
      boxes.push(box);
      button.type="button"; button.textContent=file.path;
      button.title="Show checkpoint diff for "+file.path;
      button.setAttribute("aria-controls","restoreDiff");
      button.setAttribute("aria-pressed","false");
      button.onclick=()=>inspect(file,button);
      action.textContent=file.conflict ? "Changed since edit" : file.alreadyRestored ? "Already at checkpoint" :
        !file.selectable ? "Checkpoint unavailable" : file.action==="remove" ? "Remove created file" : "Restore contents";
      action.id="restoreAction"+boxes.length;
      box.setAttribute("aria-describedby",action.id);
      row.append(box,button,action);
      rows.push(row);
      if (!inspected) inspect(file,button);
    }
    const listed=new Set(review.files.map(file=>file.path));
    const unavailable=review.unavailable.filter(item=>!listed.has(item));
    const note=by("restoreUnavailable");
    note.textContent=unavailable.length ? "Unavailable: "+unavailable.join(", ") : "";
    note.hidden=!note.textContent;
    list.replaceChildren(...rows);
    fieldset.hidden=!rows.length && !unavailable.length;
    fieldset.disabled=false;
    update();
  }
  return {reset,render,selectedPaths,lock:()=>{fieldset.disabled=true;}};
}
