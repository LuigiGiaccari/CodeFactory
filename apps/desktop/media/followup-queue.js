// Textareas display CRLF and CR as LF. Patch only the edited span into the
// stored follow-up so changing its question preserves the pasted log verbatim.
function editedQueueText(raw,display,selection,pasted) {
  const normalize=text=>text.replace(/\r\n?/g,"\n");
  if (!raw.includes("\r") && !pasted?.includes("\r")) return display;
  const previous=normalize(raw);
  const [from,to]=selection || [previous.length,0];
  let start=0, suffix=0;
  while (start<Math.min(from,display.length) && previous[start]===display[start]) start++;
  const maxSuffix=Math.min(previous.length-to,Math.min(previous.length,display.length)-start);
  while (suffix<maxSuffix && previous.at(-1-suffix)===display.at(-1-suffix)) suffix++;
  const inserted=display.slice(start,display.length-suffix);
  function rawOffset(offset) {
    let index=0;
    for (let i=0;i<offset;i++,index++) if (raw[index]==="\r" && raw[index+1]==="\n") index++;
    return index;
  }
  return raw.slice(0,rawOffset(start))+(pasted && normalize(pasted)===inserted ? pasted : inserted)+
    raw.slice(rawOffset(previous.length-suffix));
}

function createDesktopFollowupQueue(by, {readDraft,saveDraft,getItems,setItems,resume,sendNext}) {
  const list = by("pendingTurns"), header = by("followupQueueHeader"), toggle = by("pauseFollowups");
  let key, paused = false, expanded, edit, state, lastRender;
  const controls = new Map();
  function store(suffix,value) {
    if (key) saveDraft(key+suffix,value);
  }
  function selectScope(next,adoptFrom) {
    if (key && key === adoptFrom) {
      for (const suffix of [".queuePaused",".queueEdit"]) {
        saveDraft(next+suffix,readDraft(key+suffix));
        store(suffix,"");
      }
    }
    key = next;
    paused = readDraft(key+".queuePaused") === "1";
    edit = undefined;
    try {
      const saved = JSON.parse(readDraft(key+".queueEdit") || "null");
      if (typeof saved?.text === "string" && getItems().some(item => item.id === saved.id))
        edit = saved;
    } catch { /* Older drafts have no pending edit. */ }
    expanded = edit?.id;
    lastRender = undefined;
  }
  function setPaused(next) {
    paused = next;
    store(".queuePaused",paused ? "1" : "");
  }
  function focus(id,action) {
    const target = controls.get(id+":"+action);
    (target && !target.disabled ? target : controls.get(id+":summary"))?.focus();
  }
  toggle.onclick = () => {
    if (edit) return;
    if (paused || state.held) { setPaused(false); resume(); }
    else { setPaused(true); render(state); }
  };
  function action(id,name,label,click) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.onclick = click;
    control.dataset.queueId = id;
    control.dataset.queueAction = name;
    controls.set(id+":"+name,control);
    return control;
  }
  function startEdit(item) {
    // Saving a correction must never dispatch it because the active turn happened to finish.
    setPaused(true);
    edit = {id:item.id,text:item.text};
    store(".queueEdit",JSON.stringify(edit));
    render(state);
    focus(item.id,"input");
  }
  function finishEdit(save) {
    const {id,text} = edit;
    if (save && (!text.trim() || text.length>200000)) return;
    edit = undefined;
    store(".queueEdit","");
    if (save) setItems(getItems().map(item => item.id === id ? {...item,text} : item));
    else render(state);
    focus(id,"edit");
  }
  function liveSteering(item) {
    return !!state.runningKey && item.kind === "steer" && item.turnKey === state.runningKey;
  }
  function move(item,delta) {
    const items = getItems().slice(), from = items.indexOf(item);
    let to = from+delta;
    while (items[to] && liveSteering(items[to])) to += delta;
    if (from < 0 || !items[to]) return;
    [items[from],items[to]] = [items[to],items[from]];
    setItems(items);
    focus(item.id,delta < 0 ? "up" : "down");
  }
  function render(next) {
    state = next;
    const {revision,busy,held,runningKey,canSend} = state;
    const signature = [revision,busy,held,runningKey,canSend,paused,expanded,edit?.id];
    if (lastRender?.every((value,i) => value === signature[i])) return;
    lastRender = signature;
    const items = getItems();
    const oldFocus = document.activeElement;
    const cursor = oldFocus?.dataset?.queueAction === "input" ? [oldFocus.selectionStart,oldFocus.selectionEnd] : undefined;
    controls.clear();
    header.hidden = list.hidden = !items.length;
    const manual = paused || held;
    by("followupQueueCount").textContent = String(items.length);
    by("followupQueueState").textContent = paused ? "Paused" : held ? "Held" : "Automatic";
    toggle.textContent = manual ? "Resume queue" : "Pause queue";
    toggle.disabled = !!edit || !canSend && !busy;
    toggle.title = edit ? "Save or cancel the edit before resuming" : toggle.textContent;
    const queued = items.filter(item => !liveSteering(item));
    const rows = items.map((item,index) => {
      const li = document.createElement("li"), open = expanded === item.id, editing = edit?.id === item.id;
      const liveSteer = liveSteering(item);
      const summary = action(item.id,"summary","",() => {
        if (edit) return;
        expanded = open ? undefined : item.id;
        render(state);
        focus(item.id,"summary");
      });
      summary.className = editing ? "queue-summary queue-editing" : "queue-summary";
      summary.disabled = !!edit;
      summary.setAttribute("aria-expanded",String(open));
      const position = document.createElement("span"), text = document.createElement("span");
      position.className = "queue-position";
      position.textContent = String(index+1);
      text.className = "queue-preview";
      text.textContent = (liveSteer ? "Steering pending · " : "") + item.text;
      summary.append(position,text);
      li.append(summary);
      if (!open) return li;
      const actions = document.createElement("div");
      actions.className = "queue-row-actions";
      if (editing) {
        const input = document.createElement("textarea");
        input.className = "queue-editor";
        input.setAttribute("aria-label","Edit queued follow-up");
        input.rows = 3; input.maxLength = 200000; input.value = edit.text;
        input.dataset.queueId = item.id; input.dataset.queueAction = "input";
        controls.set(item.id+":input",input);
        const save = action(item.id,"save","Save",() => finishEdit(true));
        let selection,pasted;
        input.onpaste=event=>{pasted=event.clipboardData?.getData("text/plain");};
        input.onbeforeinput=()=>{selection=[input.selectionStart,input.selectionEnd];};
        function validate() {
          save.disabled = !edit.text.trim() || edit.text.length>200000;
          save.title=edit.text.length>200000 ? "Shorten this follow-up to 200,000 characters." : "";
        }
        validate();
        input.oninput = () => {
          edit.text = editedQueueText(edit.text,input.value,selection,pasted);
          selection=pasted=undefined;
          store(".queueEdit",JSON.stringify(edit));
          validate();
        };
        input.onkeydown = event => {
          if (event.key === "Escape" || event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            finishEdit(event.key === "Enter");
          }
        };
        li.append(input);
        actions.append(save,action(item.id,"cancel","Cancel",() => finishEdit(false)));
      } else if (!liveSteer) {
        const rank = queued.indexOf(item);
        const up = action(item.id,"up","Move up",() => move(item,-1));
        const down = action(item.id,"down","Move down",() => move(item,1));
        up.disabled = rank <= 0; down.disabled = rank < 0 || rank === queued.length-1;
        const change = action(item.id,"edit","Edit",() => startEdit(item));
        change.title = "Edit follow-up and pause automatic sending";
        actions.append(change,up,down);
        if (index === 0 && !busy && canSend) actions.append(action(item.id,"send","Send next",sendNext));
        actions.append(action(item.id,"remove","Remove",() => {
          const next = items[index+1] || items[index-1];
          expanded = undefined;
          setItems(items.filter(other => other.id !== item.id));
          if (next) focus(next.id,"summary");
          else by("prompt").focus();
        }));
      }
      if (actions.childElementCount) li.append(actions);
      return li;
    });
    list.replaceChildren(...rows);
    if (oldFocus?.dataset?.queueId) {
      focus(oldFocus.dataset.queueId,oldFocus.dataset.queueAction);
      if (cursor && edit) controls.get(edit.id+":input")?.setSelectionRange(...cursor);
    }
  }
  return {selectScope,render,get paused(){return paused;},get editing(){return !!edit;}};
}
