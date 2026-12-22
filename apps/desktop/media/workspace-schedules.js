(() => {
  const api = window.codefactory, by = id => document.getElementById(id);
  const dialog=by("workspaceSchedulesDialog"), list=by("workspaceScheduleList"), status=by("workspaceScheduleStatus");
  const form=by("workspaceScheduleForm"), time=by("workspaceScheduleAt"), save=by("workspaceScheduleSave");
  const refresh=by("workspaceScheduleRefresh");
  const prompt=by("workspaceSchedulePrompt"), runs=by("workspaceScheduleRuns"), interval=by("workspaceScheduleInterval");
  runs.oninput=()=>{interval.disabled=runs.valueAsNumber<=1;};
  let revision=0, selected, action, timer, clock, saving=false;
  const localFormat = new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",
    minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  const dayFormat=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",year:"numeric"});
  const timeFormat=new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
  function updateTimes() {
    const now=new Date();
    for (const time of list.querySelectorAll("time")) {
      const due=new Date(time.dateTime), late=now-due;
      time.classList.toggle("overdue",late>=0);
      if (late>=0) {
        const minutes=Math.floor(late/60000);
        time.textContent=minutes<1 ? "Due now" : "Overdue by "+(minutes<60 ? minutes+"m" : minutes<1440 ? Math.floor(minutes/60)+"h" : Math.floor(minutes/1440)+"d");
      } else {
        const day=due.toDateString()===now.toDateString() ? "Today" : dayFormat.format(due);
        time.textContent=day+" "+timeFormat.format(due);
      }
      time.setAttribute("aria-label",time.textContent+" · "+time.title);
      const open=time.closest("li").querySelector('[data-action="open"]');
      open.dataset.due=String(late>=0);
      open.textContent=late>=0 ? "Open chat and run follow-up" : "Open chat in new tab";
    }
  }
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
    const li=document.createElement("li"), header=document.createElement("div"), footer=document.createElement("div");
    header.className="agenda-heading";
    footer.className="agenda-footer";
    li.dataset.scheduleId=row.id;
    const location=node("small",row.label);
    location.title=row.location;
    const title=node("strong",row.title || "Untitled conversation");
    const prompt=node("p",row.prompt);
    prompt.className="schedule-prompt";
    const next=document.createElement("time");
    next.dateTime=new Date(row.nextAt).toISOString();
    next.title=localFormat.format(row.nextAt);
    next.tabIndex=0;
    next.dataset.action="time";
    header.append(title,next);
    const meta=document.createElement("div");
    meta.append(location,node("small",row.remaining+" run"+(row.remaining===1 ? "" : "s")+" remaining"+
      (row.remaining>1 ? " · every "+row.intervalMinutes+" min" : "")));
    const editButton=node("button","Edit follow-up");
    editButton.type="button";
    editButton.dataset.action="edit";
    editButton.onclick=()=>edit(row,"edit");
    const open=node("button","");
    open.type="button";
    open.dataset.action="open";
    open.onclick=async()=>{
      if (saving) return;
      saving=dialog.inert=true;
      const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
      try {
        await api.workspaceSchedules({action:"open",sessionId,projectId,folder,treeId,
          expected:{id,nextAt,remaining},due:open.dataset.due==="true"});
        dialog.close();
      } catch (error) {
        dialog.inert=false;
        await load(error.message,id,"open");
      } finally { saving=dialog.inert=false; }
    };
    const more=node("button","⋯");
    more.type="button";
    more.dataset.action="more";
    more.setAttribute("aria-label","More actions for "+title.textContent);
    const menu=document.createElement("div");
    menu.popover="auto";
    menu.className="agenda-menu";
    more.popoverTargetElement=menu;
    const cancel=node("button","Cancel follow-up");
    cancel.type="button";
    cancel.autofocus=true;
    cancel.onclick=()=>{ menu.hidePopover(); edit(row,"cancel"); };
    menu.append(cancel);
    const actions=document.createElement("div");
    actions.className="agenda-actions";
    actions.append(open,editButton,more,menu);
    footer.append(meta,actions);
    li.append(header,prompt,footer);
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
      const kind=focusAction ?? (focused.closest(".agenda-menu") ? "more" : focused.dataset.action);
      list.replaceChildren(...rows.map(makeRow));
      updateTimes();
      if (id) {
        const row=Array.from(list.children).find(li=>li.dataset.scheduleId===id);
        (Array.from(row?.querySelectorAll("[data-action]") || []).find(control=>control.dataset.action===kind) || refresh).focus();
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
    clearInterval(clock);
    clock=setInterval(updateTimes,1000*30);
    void load();
  };
  by("workspaceScheduleBack").onclick=()=>{
    const id=selected?.id;
    showList();
    void load("",id,action==="cancel" ? "more" : action);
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
      clearInterval(clock);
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
