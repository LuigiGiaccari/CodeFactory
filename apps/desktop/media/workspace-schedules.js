(() => {
  const api = window.codefactory, by = id => document.getElementById(id);
  const dialog=by("workspaceSchedulesDialog"), list=by("workspaceScheduleList"), status=by("workspaceScheduleStatus");
  const form=by("workspaceScheduleForm"), time=by("workspaceScheduleAt"), save=by("workspaceScheduleSave");
  const refresh=by("workspaceScheduleRefresh");
  const prompt=by("workspaceSchedulePrompt"), runs=by("workspaceScheduleRuns"), interval=by("workspaceScheduleInterval");
  runs.oninput=()=>{interval.disabled=runs.valueAsNumber<=1;};
  let revision=0, selected, action, timer, saving=false;
  const localFormat = new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",
    minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  function node(tag,text) {
    const element=document.createElement(tag);
    element.textContent=text;
    return element;
  }
  function edit(row,kind) {
    selected=row;
    action=kind;
    form.hidden=false;
    list.hidden=true;
    refresh.hidden=true;
    status.textContent="";
    const editing=kind==="edit", fields=by("workspaceScheduleFields");
    by("workspaceScheduleSelection").textContent=(editing ? "Edit follow-up for " : "Cancel follow-up for ")+(row.title || "Untitled conversation");
    fields.hidden=fields.disabled=!editing;
    save.textContent=editing ? "Save changes" : "Cancel follow-up";
    prompt.value=row.prompt;
    runs.value=row.remaining;
    interval.value=row.intervalMinutes;
    interval.disabled=row.remaining===1;
    const date=new Date(row.nextAt);
    time.value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
    time.defaultValue=time.value;
    (editing ? prompt : by("workspaceScheduleBack")).focus();
    ++revision;
    clearTimeout(timer);
  }
  function makeRow(row) {
    const li=document.createElement("li"), controls=document.createElement("div");
    li.dataset.scheduleId=row.id;
    const location=node("small",row.label);
    location.title=row.location;
    li.append(node("strong",row.title || "Untitled conversation"),location);
    const prompt=node("p",row.prompt);
    prompt.className="schedule-prompt";
    const next=node("time",(row.nextAt<=Date.now() ? "Overdue · " : "Next run · ")+localFormat.format(row.nextAt));
    next.dateTime=new Date(row.nextAt).toISOString();
    li.append(prompt,next,node("small",row.remaining+" run"+(row.remaining===1 ? "" : "s")+" remaining"+
      (row.remaining>1 ? " · every "+row.intervalMinutes+" min" : "")));
    for (const [label,kind] of [["Edit follow-up","edit"],["Cancel follow-up","cancel"]]) {
      const button=node("button",label);
      button.type="button";
      button.dataset.action=kind;
      button.onclick=()=>edit(row,kind);
      controls.append(button);
    }
    li.append(controls);
    return li;
  }
  async function load(message="",focusId,focusAction) {
    if (!dialog.open || selected) return;
    const ticket=++revision;
    clearTimeout(timer);
    try {
      const {rows,unavailable}=await api.workspaceSchedules({action:"list"});
      if (ticket!==revision || !dialog.open) return;
      const focused=document.activeElement;
      const id=focusId ?? focused.closest("li")?.dataset.scheduleId;
      const kind=focusAction ?? focused.dataset.action;
      list.replaceChildren(...rows.map(makeRow));
      if (id) {
        const row=Array.from(list.children).find(li=>li.dataset.scheduleId===id);
        (Array.from(row?.querySelectorAll("button") || []).find(button=>button.dataset.action===kind) || refresh).focus();
      }
      const partial=by("workspaceScheduleUnavailable");
      partial.hidden=!unavailable.length;
      partial.querySelector("ul").replaceChildren(...unavailable.map(label=>node("li",label)));
      const empty=unavailable.length ? "No follow-ups found in available conversations." : "No scheduled follow-ups.";
      status.textContent=[message,!rows.length && empty].filter(Boolean).join(" ");
      const future=rows.find(row=>row.nextAt>Date.now());
      if (future) timer=setTimeout(()=>void load(),Math.min(2147483647,Math.max(1,future.nextAt-Date.now())));
    } catch (error) {
      if (ticket===revision && dialog.open) status.textContent=error.message;
    }
  }
  function showList() {
    form.hidden=true;
    list.hidden=false;
    refresh.hidden=false;
    selected=undefined;
  }
  by("workspaceSchedules").onclick=()=>{
    showList();
    list.replaceChildren();
    by("workspaceScheduleUnavailable").hidden=true;
    status.textContent="Checking schedules…";
    dialog.showModal();
    void load();
  };
  by("workspaceScheduleBack").onclick=()=>{
    const id=selected?.id;
    showList();
    void load("",id,action);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if (!selected || saving) return;
    const nextAt=time.value===time.defaultValue ? selected.nextAt : new Date(time.value).getTime();
    if (action==="edit" && (!Number.isFinite(nextAt) || nextAt<=Date.now())) {
      status.textContent="Choose a next run in the future.";
      time.focus();
      return;
    }
    const {id,nextAt:previous,remaining,sessionId,projectId,folder,treeId}=selected;
    saving=form.inert=true;
    const closeButton=dialog.querySelector('form[method="dialog"] button');
    closeButton.disabled=true;
    try {
      await api.workspaceSchedules({action,sessionId,projectId,folder,treeId,expected:{id,nextAt:previous,remaining},nextAt,
        prompt:prompt.value,remaining:runs.valueAsNumber,intervalMinutes:interval.valueAsNumber});
      const message=action==="cancel" ? "Follow-up canceled." : "Follow-up updated.";
      showList();
      refresh.focus();
      await load(message);
    } catch (error) {
      status.textContent=error.message+" Use Back to review the latest schedules.";
    } finally { saving=form.inert=closeButton.disabled=false; }
  };
  refresh.onclick=()=>void load();
  dialog.addEventListener("cancel",event=>{ if (saving) event.preventDefault(); });
  dialog.addEventListener("beforetoggle",event=>{
    if (event.newState === "closed") {
      ++revision;
      clearTimeout(timer);
      selected=undefined;
    }
  });
  api.onMessage(message=>{
    if (message.type==="workspaceSchedulesChanged" && dialog.open && !selected) {
      clearTimeout(timer);
      timer=setTimeout(()=>void load(),100);
    }
  });
})();
