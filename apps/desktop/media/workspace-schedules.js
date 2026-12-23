(() => {
  const api = window.codefactory, by = id => document.getElementById(id);
  const dialog=by("workspaceSchedulesDialog"), list=by("workspaceScheduleList"), status=by("workspaceScheduleStatus");
  const form=by("workspaceScheduleForm"), time=by("workspaceScheduleAt"), save=by("workspaceScheduleSave");
  const refresh=by("workspaceScheduleRefresh");
  const prompt=by("workspaceSchedulePrompt"), runs=by("workspaceScheduleRuns"), interval=by("workspaceScheduleInterval");
  const fields=by("workspaceScheduleFields"), conflicts=by("workspaceScheduleConflicts");
  const labels={prompt:"Message",nextAt:"Next run",remaining:"Runs remaining",intervalMinutes:"Interval (minutes)"};
  let displayedTime;
  runs.oninput=()=>{interval.disabled=runs.valueAsNumber<=1 || !!selected?.cron;};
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
        time.textContent=day+"\n"+timeFormat.format(due);
      }
      time.setAttribute("aria-label",time.textContent.replace("\n"," ")+" · "+time.title);
      const row=time.closest("li"), open=row.querySelector('[data-action="open"]');
      open.setAttribute("aria-label",late>=0 ? "Open chat" : "Open chat in new tab");
      open.title=late>=0 ? "Open chat without running this follow-up" : "Open chat in new tab";
      row.querySelector('[data-action="run"]').hidden=late<0;
    }
  }
  function node(tag,text) {
    const element=document.createElement(tag);
    element.textContent=text;
    return element;
  }
  function writeDraft(draft) {
    prompt.value=draft.prompt;
    runs.value=draft.remaining ?? "";
    runs.required=!selected?.cron;
    runs.placeholder=selected?.cron ? "Until cancelled" : "";
    interval.value=draft.intervalMinutes ?? "";
    interval.disabled=draft.remaining===1 || !!selected?.cron;
    const date=new Date(draft.nextAt);
    time.value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
    time.defaultValue=time.value;
    displayedTime=draft.nextAt;
  }
  function readDraft() {
    return {prompt:prompt.value,nextAt:time.value===time.defaultValue ? displayedTime : new Date(time.value).getTime(),
      remaining:selected?.cron && !runs.value ? null : runs.valueAsNumber,intervalMinutes:selected?.cron ? undefined : interval.valueAsNumber};
  }
  function edit(row,kind) {
    selected=row;
    action=kind;
    form.hidden=false;
    list.hidden=true;
    refresh.hidden=true;
    status.textContent=row.cron && kind==="edit" ? "Following runs use cron "+row.cron+" (local time)." : "";
    const editing=kind==="edit";
    by("workspaceScheduleSelection").textContent=(editing ? "Edit follow-up for " : "Cancel follow-up for ")+(row.title || "Untitled conversation");
    fields.hidden=fields.disabled=!editing;
    conflicts.hidden=true;
    conflicts.replaceChildren();
    save.disabled=false;
    save.textContent=editing ? "Save changes" : "Cancel follow-up";
    writeDraft(row);
    (editing ? prompt : by("workspaceScheduleBack")).focus();
    ++revision;
    clearTimeout(timer);
  }
  function makeRow(row) {
    const li=document.createElement("li"), details=document.createElement("div");
    details.className="agenda-details";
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
    const recurrence=row.cron ? " · cron "+row.cron+" (local time)" : row.remaining>1 ? " · every "+row.intervalMinutes+" min" : "";
    const count=row.remaining===null ? "Until cancelled" : row.remaining+" run"+(row.remaining===1 ? "" : "s")+" remaining";
    details.append(title,prompt,location,node("small",count+recurrence));
    const editButton=node("button","Edit");
    editButton.setAttribute("aria-label","Edit follow-up");
    editButton.type="button";
    editButton.dataset.action="edit";
    editButton.onclick=()=>edit(row,"edit");
    const open=node("button","Open chat");
    open.type="button";
    open.dataset.action="open";
    const run=node("button","Run now");
    run.type="button";
    run.dataset.action="run";
    run.dataset.due="true";
    run.title="Open chat and run this follow-up now";
    const navigate=async action=>{
      if (saving) return;
      saving=dialog.inert=true;
      const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
      try {
        await api.workspaceSchedules({action,sessionId,projectId,folder,treeId,
          expected:{id,nextAt,remaining},due:!run.hidden});
        dialog.close();
      } catch (error) {
        dialog.inert=false;
        await load(readableError(error),id,"open");
      } finally { saving=dialog.inert=false; }
    };
    open.onclick=()=>navigate("open");
    run.onclick=()=>navigate("run");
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
    actions.append(open,run,editButton,more,menu);
    li.append(next,details,actions);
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
      if (ticket===revision && dialog.open) status.textContent=readableError(error);
    }
  }
  function showList() {
    form.hidden=true;
    list.hidden=false;
    refresh.hidden=false;
    selected=undefined;
  }
  function reconcile(latest,draft) {
    if (!latest || (latest.seriesId ?? latest.id)!==(selected.seriesId ?? selected.id)) {
      status.textContent="The original follow-up ended or was canceled. You can copy your edits before going back.";
      save.disabled=true;
      return false;
    }
    const merged={...draft};
    for (const [key,label] of Object.entries(labels)) {
      if (draft[key]===selected[key]) merged[key]=latest[key];
      else if (latest[key]!==selected[key] && latest[key]!==draft[key]) {
        const group=document.createElement("fieldset");
        group.append(node("legend",label+" changed in both places"));
        for (const [caption,value] of [["Keep mine",draft[key]],["Use updated",latest[key]]]) {
          const choice=document.createElement("input"), option=document.createElement("label");
          choice.type="radio";
          choice.name="resolve-"+key;
          const display=key==="nextAt" ? localFormat.format(value) : String(value);
          option.append(choice,node("strong",caption),node("span",display));
          choice.onchange=()=>{
            merged[key]=value;
            writeDraft(merged);
            group.remove();
            const next=conflicts.querySelector("input");
            if (next) next.focus();
            else {
              fields.disabled=save.disabled=false;
              conflicts.hidden=true;
              status.textContent="Choices applied. Save changes to update the follow-up.";
              save.focus();
            }
          };
          group.append(option);
        }
        conflicts.append(group);
      }
    }
    selected={...selected,...latest};
    writeDraft(merged);
    if (!conflicts.childElementCount) return true;
    conflicts.hidden=false;
    fields.disabled=save.disabled=true;
    status.textContent="Choose which value to save for each changed field. Your other edits are preserved.";
    return false;
  }
  const readableError=error=>error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"");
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
    if (!selected || saving || save.disabled) return;
    saving=form.inert=true;
    const closeButton=dialog.querySelector('form[method="dialog"] button');
    closeButton.disabled=true;
    try {
      for (let attempt=0;attempt<2;attempt++) {
        const draft=readDraft(), {id,nextAt,remaining,sessionId,projectId,folder,treeId}=selected;
        const result=await api.workspaceSchedules({action,sessionId,projectId,folder,treeId,expected:{id,nextAt,remaining},...draft});
        if (result?.changed) {
          if (!reconcile(result.latest,draft)) return;
          continue;
        }
        const message=action==="cancel" ? "Follow-up canceled." :
          attempt ? "Follow-up updated with your edits and the latest schedule changes." : "Follow-up updated.";
        showList();
        refresh.focus();
        await load(message);
        return;
      }
      status.textContent="The follow-up changed again. Review the updated fields and save your edits.";
    } catch (error) {
      status.textContent=readableError(error);
    } finally {
      saving=form.inert=closeButton.disabled=false;
      if (!conflicts.hidden) conflicts.querySelector("input")?.focus();
    }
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
