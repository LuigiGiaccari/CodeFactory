(() => {
  function readScheduleClocks(phrase,literal) {
    if (literal) return {phrase,clocks:[]};
    phrase=phrase.replace(/(\d{1,2}:\d\d(?::\d\d)?(?:\s*[ap]m)?)(?:\s*[-–]\s*|\s+to\s+)(?=\d{1,2}:\d\d)/g,"$1 ");
    const valid=String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[ap]m)?`;
    const list=new RegExp(String.raw`(?:^|\s)${valid}(?:(?:\s*,\s*|\s+or\s+)${valid})+(?=\s|$)`,"g");
    const source=phrase;
    phrase=phrase.replace(list,value=>value.replace(/\s*,\s*|\s+or\s+/g," "));
    const asList=source!==phrase;
    const pattern=/(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\s*([ap]m))?(?=\s|$)/g;
    const clocks=[...phrase.matchAll(pattern)].filter(c=>!c[4] || +c[1]>=1 && +c[1]<=12);
    // Remove only the matched tokens, preserving the same digits inside words.
    for (const c of clocks.slice().reverse()) phrase=phrase.slice(0,c.index)+" "+phrase.slice(c.index+c[0].length);
    return {phrase:phrase.trim(),clocks,...(asList && clocks.length>=2 && {list:true})};
  }
  const minutes=c=>(c[4] ? +c[1]%12+(c[4]==="pm" ? 12 : 0) : +c[1])*60 + +c[2];

  const seconds=c=>minutes(c)*60+Number(c[3] || 0);
  const inWindow=(at,start,end)=>start>end ? at>=start || at<=end : !(at<start || at>end);
  function timeRange(clocks,alternate=false) {
    const [first,last]=clocks;
    const start=seconds(first), end=seconds(last)+(last[3] ? 0 : 59);
    const guess=last[4] && !first[4] && +first[1]>=1 && +first[1]<=12
      ? (start%43200)+(last[4]==="pm" ? 43200 : 0) : start;
    // Prefer the shorter forward interval and always offer the other half-day.
    const options=[guess,(guess+43200)%86400].sort((a,b)=>(end-a+86400)%86400-(end-b+86400)%86400);
    return last[4] && !first[4] && +first[1]>=1 && +first[1]<=12
      ? {lo:options[Number(alternate)],hi:end,other:options[Number(!alternate)]} : {lo:start,hi:end};
  }

  const has=(text,term)=>/^\d+$/.test(term) ? (text?.match(/\d+/g) || []).includes(term) :
    text?.toLowerCase().includes(term);
  function matchesAgendaRun(row,runPrompt,terms,phrase) {
    const prompt=runPrompt ?? row.series?.prompt ?? row.prompt;
    return terms.every(term=>[row.title,row.label,prompt].some(text=>has(text,term)) ||
      has(row.location,term) && (!/^\d+$/.test(term) || terms.length===1 || row.location.toLowerCase().includes(phrase)));
  }
  if (typeof window==="undefined") {
    module.exports={readScheduleClocks,minutes,matchesAgendaRun,timeRange,inWindow};
    return;
  }
  const api = window.codefactory, by = id => document.getElementById(id);
  const dialog=by("workspaceSchedulesDialog"), list=by("workspaceScheduleList"), status=by("workspaceScheduleStatus");
  const form=by("workspaceScheduleForm"), time=by("workspaceScheduleAt"), save=by("workspaceScheduleSave");
  const refresh=by("workspaceScheduleRefresh");
  const launch=by("workspaceSchedules"), badge=by("workspaceOverdue"), filter=by("workspaceScheduleFilter");
  const from=by("scheduleFrom"), to=by("scheduleTo");
  const filters=by("scheduleFilters"), filterFields=by("scheduleWindow");
  function showFilters(show) {
    filterFields.hidden=!show;
    filters.setAttribute("aria-expanded",String(show));
  }
  filters.onclick=()=>showFilters(filterFields.hidden);
  const shortDay=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric"});
  const localISO=date=>[date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
  const agenda=by("workspaceScheduleAgenda"), cron=by("workspaceScheduleCron");
  const query=by("workspaceScheduleQuery"), project=by("workspaceScheduleProject"), state=by("workspaceScheduleReadiness");
  const create=by("workspaceScheduleNew"), target=by("workspaceScheduleTarget"), manage=by("manageSchedule");
  const unit=by("workspaceScheduleUnit"), preview=by("workspaceSchedulePreview");
  const conflict=by("workspaceScheduleConflict"), clearTime=by("workspaceScheduleClearTime");
  const summary=by("workspaceScheduleSummary"), pauseInstead=by("workspaceSchedulePauseInstead");
  const prompt=by("workspaceSchedulePrompt"), runs=by("workspaceScheduleRuns"), interval=by("workspaceScheduleInterval");
  const frequency=by("scheduleRepeat");
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone || "Local time";
  const offsetFormat=new Intl.DateTimeFormat(undefined,{timeZoneName:"shortOffset"});
  by("emptyScheduleZone").textContent=zone+" · ";
  let previousRuns=2;
  const fields=by("workspaceScheduleFields"), conflicts=by("workspaceScheduleConflicts");
  const unsaved=by("scheduleUnsaved"), apply=by("scheduleApply");
  const scope=by("workspaceScheduleTimeScope");
  const runChoice=by("scheduleEditRun");
  const singleRun=()=>action==="edit" && !!Number(runChoice.value);
  const replace=by("scheduleReplace"), transfer=by("scheduleTransfer"), defaults=by("scheduleDefaults");
  const baseDates=new WeakMap();
  const pickedChats=new Set(), openGroup=by("scheduleOpenGroup"), openPicked=by("openScheduleChats");
  let visibleClosed=[], eligibleClosed=[], suggestedAt, currentDraft;
  const models=new Map();
  const selectClosed=by("pickVisibleSchedules"), openVisible=by("openVisibleSchedules");
  const startChoice=by("scheduleStartChoice");
  const later=by("scheduleLaterRuns"), drafts=by("scheduleDrafts");
  const effectiveRun=(row,run)=>row.exceptions?.find(change=>change.run===run);
  const editValues=()=>{
    const minutes=window.scheduleMinutes(interval,unit);
    return [prompt.value,time.value,runs.value,Number.isFinite(minutes) ? minutes : interval.value+"@"+unit.value,scope.value,runChoice.value,replace.checked];
  };
  let originalValues, closeAfterSave=false, lastField;
  fields.addEventListener("focusin",event=>{ lastField=event.target; });
  const labels={prompt:"Message",nextAt:"Next run",remaining:"Runs remaining",intervalMinutes:"Interval (minutes)"};
  let displayedTime;
  const unitNames={1:"minute",60:"hour",1440:"day"};
  const unitFor=minutes=>minutes && minutes%1440===0 ? 1440 : minutes && minutes%60===0 ? 60 : 1;
  window.scheduleDuration=minutes=>{
    const unit=unitFor(minutes), amount=minutes/unit;
    return amount+" "+unitNames[unit]+(amount===1 ? "" : "s");
  };
  function displayMinutes(input,minutes,scale) {
    // Keep an exact value while showing a short approximation. An actual edit
    // invalidates this association, including a paste of the displayed digits.
    delete input.dataset.exactMinutes;
    if (!Number.isFinite(minutes)) {input.value="";return;}
    const amount=minutes/scale;
    input.value=Number.isInteger(minutes) ? String(+amount.toPrecision(7)) : String(amount);
    if (Number.isInteger(minutes) && Math.abs(input.valueAsNumber*scale-minutes)>1e-8)
      input.dataset.exactMinutes=String(minutes);
  }
  window.setScheduleDuration=(input,select,minutes)=>{
    const unit=unitFor(minutes);
    select.value=String(unit);
    displayMinutes(input,minutes,unit);
  };
  window.scheduleMinutes=(input,select)=>{
    const minutes=Number(input.dataset.exactMinutes ?? input.valueAsNumber*Number(select.value));
    return Math.abs(minutes-Math.round(minutes))<1e-8 ? Math.round(minutes) : NaN;
  };
  for (const [amount,units] of [[interval,unit],[by("scheduleInterval"),by("scheduleUnit")]]) {
    amount.step="any";
    amount.addEventListener("input",()=>{delete amount.dataset.exactMinutes;},true);
    // A unit change is a conversion. Keep e.g. 90 minutes as 1.5 hours.
    units.addEventListener("input",()=>{
      const before=Number(units.dataset.previousUnit || 1);
      if (Number.isFinite(amount.valueAsNumber))
        displayMinutes(amount,Number(amount.dataset.exactMinutes ?? amount.valueAsNumber*before),Number(units.value));
    });
  }
  function intervalHelp(amount,units,minutes,bad) {
    const id=amount.id+"Conversion";
    let hint=by(id);
    if (!hint) {
      hint=node("div","");
      hint.id=id;
      hint.className="interval-conversion";
      hint.setAttribute("role","status");
      amount.closest("label").parentElement.after(hint);
    }
    hint.hidden=true;
    hint.replaceChildren();
    if (amount.disabled || !Number.isFinite(amount.valueAsNumber)) return;
    const raw=amount.valueAsNumber*Number(units.value);
    const offer=n=>{
      const scale=n%1440===0 ? 1440 : n%60===0 ? 60 : 1;
      const button=node("button",(n/scale)+" "+unitNames[scale]+(n===scale ? "" : "s"));
      button.type="button";
      button.onclick=()=>{
        units.value=units.dataset.previousUnit=String(scale);
        amount.value=String(n/scale);
        amount.dispatchEvent(new Event("input",{bubbles:true}));
        amount.focus();
      };
      hint.append(button);
    };
    if (amount.dataset.exactMinutes && !bad) {
      hint.hidden=false;
      hint.append("Approximate display · Exact interval "+window.scheduleDuration(minutes)+". Switch to ");
      offer(minutes);
    } else if (bad && raw>0 && raw<43200 && !Number.isInteger(raw)) {
      hint.hidden=false;
      hint.append("This equals "+Number(raw.toPrecision(8))+" minutes. Choose ");
      if (raw>=1) offer(Math.floor(raw));
      offer(Math.ceil(raw));
    }
  }
  const gapChoice=by("scheduleGap");
  const occurrences=new WeakMap();
  const datesFor=row=>occurrences.get(row) ?? [row.nextAt];
  const conflictsAt=(at,next,gap)=>gap ? Math.abs(at-next)<gap : second(at)===second(next);
  const expandedStarts=()=>otherStarts().flatMap(row=>datesFor(row).map((nextAt,index)=>({...row,nextAt,run:index+1})));
  const distanceLabel=(a,b)=>Math.abs(a-b)<1000 ? "same time" : Math.abs(a-b)%60000===0 ?
    Math.abs(a-b)/60000+" min apart" : Math.round(Math.abs(a-b)/1000)+" sec apart";
  const otherStarts=()=>(latest?.rows || []).filter(row=>!row.paused && row.id!==selected?.id);
  const describeStart=row=>rowTitle(row)+" · "+row.label+" · Run "+row.run+" · "+clockTime(new Date(row.nextAt));
  // Each pair excludes an interval of possible offsets for a fixed-period series.
  // Advancing past sorted intervals avoids retrying every minute in a busy agenda.
  function freeSeriesStart(times,rows,gap) {
    const offsets=times.flatMap(at=>rows.map(row=>second(row.nextAt)-second(at))).sort((a,b)=>a-b);
    let shift=60;
    const min=Math.max(1,gap/1000);
    for (const delta of offsets) {
      if (delta-shift>=min) break;
      if (Math.abs(delta-shift)<min) shift=Math.ceil((delta+min)/60)*60;
    }
    return second(times[0])*1000+shift*1000;
  }
  function timeSuggestion(free,label) {
    const offer=node("button",label+localFormat.format(free));
    offer.type="button";
    offer.onclick=()=>{
      const date=new Date(free);
      time.value=new Date(free-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
      updatePreview();
      time.focus();
    };
    return offer;
  }
  function showCollision(nextAt) {
    const warning=by("scheduleOverlap");
    const active=expandedStarts();
    const gap=Number(gapChoice.value)*60000;
    by("scheduleSpacing").hidden=!active.length || (action==="edit" && !!selected?.paused);
    const at=value=>active.filter(row=>conflictsAt(value,row.nextAt,gap));
    const overlaps=at(nextAt);
    warning.hidden=!overlaps.length || by("scheduleSpacing").hidden;
    if (warning.hidden) return;
    let free=nextAt;
    do {free+=60000;} while (at(free).length);
    const closest=active.reduce((a,b)=>Math.abs(a.nextAt-free)<=Math.abs(b.nextAt-free) ? a : b);
    const offer=timeSuggestion(free,"Use ");
    const matches=node("details","");
    matches.append(node("summary",overlaps.length+(gap ? " within the selected gap" :
      overlaps.length===1 ? " other chat also starts then" : " other chats also start then")));
    for (const other of overlaps) matches.append(node("div",describeStart(other)+" · "+distanceLabel(nextAt,other.nextAt)));
    matches.open=overlaps.length<=3;
    warning.replaceChildren(matches,offer,node("small"," Closest to suggestion · "+describeStart(closest)));
  }
  function updatePreview() {
    by("scheduleEditTimeLabel").textContent=singleRun() ? "Run "+runChoice.value+" time (local)" : "Next run (local time)";
    const blank=!prompt.value.trim();
    by("workspaceScheduleLength").textContent=blank ? "Message is empty" : prompt.value.length.toLocaleString()+" of 8,000 characters";
    prompt.setAttribute("aria-invalid",String(blank));
    interval.disabled=unit.disabled=singleRun() || runs.valueAsNumber<=1 || !!selected?.cron || action==="resume";
    const once=runs.valueAsNumber===1;
    frequency.parentElement.hidden=!!selected?.cron || singleRun() || action==="resume";
    frequency.value=once ? "once" : "repeat";
    runs.parentElement.hidden=singleRun() || !frequency.parentElement.hidden && once && document.activeElement!==runs;
    unit.parentElement.hidden=interval.parentElement.hidden=!!selected?.cron || once;
    interval.max=String(43200/Number(unit.value));
    if (action==="cancel") return;
    const draft=readDraft();
    showCollision(draft.nextAt);
    if (selected?.cron) {
      const rule=effectiveRule(selected.cron,draft.nextAt,draft.changeRecurringTime);
      cron.replaceChildren("Following runs",recurrence(rule));
    }
    if (action==="resume") by("workspaceProposedTime").textContent=Number.isSafeInteger(draft.nextAt) ? localFormat.format(draft.nextAt) : "Choose a time";
    if (action==="edit") {
      const only=singleRun(), count=draft.remaining;
      replace.parentElement.hidden=only || !selected.exceptions?.length;
      const neighbors=only ? bounds() : "";
      by("scheduleEditHint").textContent=only ? "Editing run "+runChoice.value+" of "+(selected.remaining ?? "a recurring series")+". Only this occurrence will change. "+neighbors :
        selected.exceptions?.length ? exceptionSummary() : "";
      if (!selected.paused && (selected.remaining!==1 || only))
        save.textContent=only ? "Save run "+runChoice.value : count===null ? "Save recurring series" : "Save "+count+" run"+(count===1?"":"s");
    }
    window.desktopSchedulePreview(preview,{...selected,...draft,...(singleRun() ? {remaining:1,cron:undefined}:{}),paused:action!=="resume" && selected.paused});
  }
  // A run change is only accepted after guarding the existing draft in onchange.
  fields.oninput=event=>{
    if (event.target===frequency) {
      if (frequency.value==="once" && runs.validity.valid && runs.valueAsNumber>1) previousRuns=runs.valueAsNumber;
      runs.value=frequency.value==="once" ? 1 : previousRuns;
    }
    if (event.target!==runChoice) updatePreview();
  };
  let revision=0, selected, action, timer, clock, saving=false;
  let visible=false;
  // Only scan for the active sidebar, on changes or when the next follow-up falls due.
  function showCounts(times,partial,now,total=times.length) {
    const count=times.filter(at=>at<=now).length;
    badge.hidden=!count;
    badge.textContent=String(count);
    badge.title="Show "+count+" overdue follow-up"+(count===1 ? "" : "s")+(partial ? " (some locations unavailable)" : "");
    badge.setAttribute("aria-label",badge.title);
    filter.options[0].textContent="All ("+total+")";
    filter.options[1].textContent="Overdue ("+count+")";
    const future=times.find(at=>at>now);
    if (future) timer=setTimeout(()=>void load(),Math.min(2147483647,Math.max(1,future-Date.now())));
  }
  function refreshBadge() {
    if (dialog.open) return;
    ++revision;
    clearTimeout(timer);
    if (visible && !document.hidden) timer=setTimeout(()=>void load(),150);
  }
  const localFormat = new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",
    minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  const dayFormat=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",year:"numeric"});
  const timeFormat=new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
  const preciseTime=new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",second:"2-digit"});
  const clockTime=date=>(date.getSeconds() ? preciseTime : timeFormat).format(date);
  const expandedDate=new Intl.DateTimeFormat(undefined,{weekday:"short",year:"numeric",month:"short",
    day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit",timeZoneName:"short"});
  const previewTokens=new WeakMap();
  function fieldIssue(field,message) {
    let hint=by(field.id+"Issue");
    if (!hint) {
      hint=document.createElement("small");
      hint.className="schedule-field-issue";
      hint.id=field.id+"Issue";
      hint.setAttribute("role","status");
      field.after(hint);
      field.setAttribute("aria-describedby",hint.id);
    }
    hint.hidden=!message;
    hint.textContent=message;
    field.setAttribute("aria-invalid",String(!!message));
    field.setCustomValidity(message);
    return !!message;
  }
  function bounds(at) {
    const run=Number(runChoice.value),dates=datesFor(selected);
    const before=dates[run-2],after=dates[run];
    if (at!=null && !(at<=before || at>=after)) return "";
    return [before && "After "+localFormat.format(before),after && "Before "+localFormat.format(after)].filter(Boolean).join(" · ");
  }
  function exceptionSummary() {
    return (replace.checked ? "Replacing" : "Keeping")+" individual edits · "+selected.exceptions.map(x=>
      "Run "+x.run+" · "+localFormat.format(x.nextAt)+" · "+x.prompt.slice(0,100)).join(" / ");
  }
  function invalidSchedule(agendaEditor,nextAt) {
    const date=agendaEditor ? time : by("scheduleAt");
    const count=agendaEditor ? runs : by("scheduleCount");
    const amount=agendaEditor ? interval : by("scheduleInterval");
    const units=agendaEditor ? unit : by("scheduleUnit");
    const invalid=field=>field.willValidate && (field.required || field.value || field.validity.badInput) &&
      (!Number.isInteger(field.valueAsNumber) || field.valueAsNumber<Number(field.min) || field.valueAsNumber>Number(field.max));
    const keptTime=agendaEditor && action==="edit" && selected?.paused && nextAt===selected.nextAt;
    const orderIssue=agendaEditor && singleRun() ? bounds(nextAt) : "";
    const badDate=fieldIssue(date,!Number.isSafeInteger(nextAt) ? "Choose a valid local date and time." :
      !keptTime && nextAt<=Date.now() ? "Choose a future time." : orderIssue);
    const badCount=fieldIssue(count,invalid(count) ? "Enter "+count.min+"–"+count.max+" runs." : "");
    units.dataset.previousUnit=units.value;
    amount.min="0";
    const label=unitNames[units.value]+(amount.valueAsNumber===1 ? "" : "s");
    units.selectedOptions[0].textContent=label[0].toUpperCase()+label.slice(1);
    const minutes=window.scheduleMinutes(amount,units);
    const badAmount=fieldIssue(amount,amount.willValidate && (!Number.isInteger(minutes) || minutes<1 || minutes>43200) ?
      "Enter 1–"+amount.max+" "+unitNames[units.value]+"s, or a fraction equal to whole minutes." : "");
    intervalHelp(amount,units,minutes,badAmount);
    if (agendaEditor) {
      if (!saving && conflicts.hidden && action==="edit") save.disabled=!transfer.hidden || !prompt.value.trim() || badAmount || badCount || badDate;
    } else {
      by("saveSchedule").dataset.invalidInterval=String(badAmount || badCount || badDate);
      window.syncScheduleSave?.();
    }
    return badDate || badCount || badAmount;
  }
  window.canRetimeSeries=expression=>!!expression && /^\d+\s+\d+\s+/.test(expression.trim());
  function effectiveRule(expression,nextAt,changeTime) {
    if (!changeTime || !Number.isSafeInteger(nextAt) || !window.canRetimeSeries(expression)) return expression;
    const at=new Date(nextAt);
    return [at.getMinutes(),at.getHours(),...expression.trim().split(/\s+/).slice(2)].join(" ");
  }
  function seriesException(expression,nextAt) {
    if (!expression) return "";
    const [,,day,month,days]=expression.trim().split(/\s+/);
    if (day!=="*" || month!=="*") return "";
    const weekday=new Date(nextAt).getDay();
    const outside=days==="1-5" ? weekday===0 || weekday===6 :
      /^\d(?:,\d)*$/.test(days) && !days.split(",").some(d=>Number(d)%7===weekday);
    return outside ? "One-off date outside the usual days. The following runs keep their weekday rule." : "";
  }
  async function plannedDates(cron,nextAt,remaining,intervalMinutes) {
    const count=remaining ?? 3;
    return cron && count>1 ? api.workspaceSchedules({action:"previewCron",cron,nextAt,remaining}) :
      Array.from({length:count},(_,i)=>nextAt+i*(intervalMinutes || 0)*60000);
  }
  function appendUpcoming(output,times,remaining,expanded) {
    if (times.length<2) return;
    const dates=node("details",""), list=node("ol","");
    dates.open=!!expanded;
    dates.append(node("summary",remaining===null ? "Show upcoming dates" : "Show all "+times.length+" dates"),list);
    for (const at of times) list.append(node("li",expandedDate.format(at)));
    output.append(dates);
  }
  window.showCalendarSummary=async(output,item,summary)=>{
    output.textContent=summary;
    output.append(recurrence(item.cron));
    const marker=node("div","");
    output.append(marker);
    try {
      const times=await plannedDates(item.cron,item.nextAt,item.remaining);
      appendUpcoming(marker,times,item.remaining,false);
    } catch {marker.textContent="Could not preview dates.";}
  };
  // The recurring message is a copy. Editing or excluding evidence must not change the original draft.
  window.prepareScheduleMessage=(full,metadata)=>{
    const text=by("schedulePrompt"), options=by("schedulePasteOptions"), references=by("scheduleReferences");
    const just=by("scheduleJustInstruction"), include=by("scheduleIncludePaste");
    const saved=JSON.parse(metadata || "[]");
    const ranges=(saved.ranges || saved).filter(range=>range[3]==null);
    options.hidden=!ranges.length;
    const versions=new Map([[include,full]]);
    let active;
    const resetPosition=()=>{
      text.setSelectionRange(0,0);
      text.scrollTop=0;
    };
    function choose(next) {
      if (active && active!==next) {
        versions.set(active,text.value);
        text.value=versions.get(next);
        resetPosition();
        text.dispatchEvent(new Event("input",{bubbles:true}));
      }
      active=next;
      for (const button of [just,include]) button.setAttribute("aria-pressed",String(button===active));
    }
    if (ranges.length) {
      let instruction=full;
      for (const [at,length] of ranges.reverse()) instruction=instruction.slice(0,at)+instruction.slice(at+length);
      versions.set(just,instruction.trim());
      just.disabled=!instruction.trim();
      just.onclick=()=>choose(just);
      include.onclick=()=>choose(include);
      choose(include);
    }
    let previous;
    function updateReferences() {
      const paths=[...new Set(text.value.match(/(?<!\S)@(?:"[^"\n]+"|[^\s#,:;!?]+)(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)?/gu) || [])];
      const key=paths.join("\n");
      if (key===previous) return;
      previous=key;
      references.hidden=!paths.length;
      by("scheduleTextOnly").hidden=false;
      references.querySelector("small").textContent=paths.map(path=>path+" · text only").join("  /  ");
      by("saveSchedule").dataset.pendingReferences=String(!!paths.length);
      window.syncScheduleSave?.();
    }
    by("scheduleTextOnly").onclick=()=>{
      by("scheduleTextOnly").hidden=true;
      by("saveSchedule").dataset.pendingReferences="false";
      window.syncScheduleSave?.();
    };
    by("scheduleReviewFiles").onclick=()=>{
      by("closeSchedule").click();
      const toggle=by("draftItemsToggle");
      if (!toggle.hidden && toggle.ariaExpanded!=="true") toggle.click();
      by("prompt").focus();
    };
    text.onchange=updateReferences;
    if (text.refreshReferences) text.removeEventListener("input",text.refreshReferences);
    text.refreshReferences=updateReferences;
    text.addEventListener("input",updateReferences);
    updateReferences();
    resetPosition();
  };
  const lastDay=document.createElement("input"), deadline=node("label","Last date (optional, up to 10 runs)");
  lastDay.type="date";
  lastDay.id="scheduleEnd";
  deadline.hidden=true;
  const basis=node("small","Calculated from last date · up to 10 runs, ending on or before that date. ");
  basis.id="scheduleCountMode";
  const fixed=node("button","Use fixed count");
  fixed.type="button";
  fixed.onclick=()=>{lastDay.value="";lastDay.oninput();by("scheduleCount").focus();};
  basis.append(fixed);
  basis.hidden=true;
  by("scheduleRecurrence").append(basis);
  const adjustments=node("div","");
  adjustments.id="scheduleAdjustments";
  const suggest=(message,action,accept)=>{
    const button=node("button",action);
    button.type="button";
    button.onclick=accept;
    adjustments.append(node("small",message),button);
    adjustments.hidden=false;
  };
  const setCutoff=value=>{lastDay.value=value;lastDay.oninput();};
  deadline.append(lastDay);
  by("scheduleRecurrence").after(deadline,adjustments);
  lastDay.oninput=()=>by("scheduleAt").oninput();
  window.desktopSchedulePreview=async (output,item)=>{
    const token={};
    previewTokens.set(output,token);
    const {nextAt,remaining,intervalMinutes}=item;
    const cron=effectiveRule(item.cron,nextAt,item.changeRecurringTime);
    const count=remaining ?? 3;
    const name=models.get(item.model);
    const route="Model · "+(item.model ? (name ? name===item.model ? name : name+" ("+item.model+")" :
      item.model+" · Unavailable in this profile") : "Automatic"+(item.profile ? " · "+item.profile : ""));
    const summary=[route,item.paused ? "Paused" : "",
      cron && !item.hint ? cronLabel(cron)+(remaining===null ? " · until cancelled" : "") : "",
      seriesException(cron,nextAt)].filter(Boolean).join("\n");
    const expanded=output.querySelector("details")?.open;
    output.textContent=summary;
    output.removeAttribute("title");
    if (output!==preview) {
      if (!deadline.isConnected) by("scheduleRecurrence").after(deadline,adjustments);
      adjustments.hidden=true;
      adjustments.replaceChildren();
      const start=by("scheduleAt");
      if (by("scheduleFrequency").value==="weekdays" && Number.isSafeInteger(nextAt) && nextAt!==+new Date(start.value))
        suggest("First eligible Monday · "+localFormat.format(nextAt),"Move to Monday",()=>{
          start.value=localISO(new Date(nextAt))+start.value.slice(10);
          start.oninput();
        });
      const field=by("scheduleCount");
      deadline.hidden=field.disabled;
      lastDay.disabled=field.disabled;
      if (!lastDay.value && field.readOnly && !field.value) {
        field.value="2";
        field.oninput();
        return;
      }
      field.readOnly=!field.disabled && !!lastDay.value;
      basis.hidden=!field.readOnly;
      if (field.readOnly) field.setAttribute("aria-describedby",basis.id);
      else if (field.getAttribute("aria-describedby")===basis.id) field.removeAttribute("aria-describedby");
      lastDay.dataset.checking="false";
      fieldIssue(lastDay,"");
      if (field.readOnly && Number.isSafeInteger(nextAt) && (cron || Number.isInteger(intervalMinutes) && intervalMinutes>0)) {
        lastDay.dataset.checking="true";
        window.syncScheduleSave?.();
        try {
          const candidates=await plannedDates(cron,nextAt,10,intervalMinutes);
          if (previewTokens.get(output)!==token) return;
          const until=candidates.filter(at=>localISO(new Date(at))<=lastDay.value).length;
          lastDay.dataset.checking="false";
          const startDate=localISO(new Date(candidates[0])), secondDate=localISO(new Date(candidates[1]));
          const finalDate=localISO(new Date(candidates.at(-1)));
          if (until<2) {
            field.value="";
            fieldIssue(lastDay,lastDay.value<startDate ? "Last date is before the start on "+startDate+"." :
              "Select a date that includes at least two runs.");
            suggest("Run 2 · "+secondDate,"Use "+secondDate,()=>setCutoff(secondDate));
          } else if (until!==count) {
            field.value=String(until);
            field.oninput();
            return;
          } else if (until===10 && lastDay.value>finalDate) {
            const extra=await plannedDates(cron,candidates.at(-1),2,intervalMinutes);
            if (previewTokens.get(output)!==token) return;
            if (lastDay.value>=localISO(new Date(extra[1])))
              suggest("10-run limit · Last run "+localFormat.format(candidates.at(-1))+" before "+lastDay.value+".",
                "Use "+finalDate,()=>setCutoff(finalDate));
          }
        } catch {
          if (previewTokens.get(output)!==token) return;
          lastDay.dataset.checking="false";
          fieldIssue(lastDay,"Cannot calculate this cutoff. Check the recurrence or clear the date.");
        }
      }
    }
    if (invalidSchedule(output===preview,nextAt) || output!==preview && !lastDay.validity.valid) return;
    if (!Number.isSafeInteger(nextAt) || !Number.isInteger(count) || count<1 || count>10 ||
        (!cron && count>1 && (!Number.isInteger(intervalMinutes) || intervalMinutes<1 || intervalMinutes>43200))) return;
    try {
      const times=await plannedDates(cron,nextAt,remaining,intervalMinutes);
      if (output===preview && item.preserveExceptions) {
        for (const change of item.exceptions || []) {
          const index=change.run-1;
          if (index<times.length && baseDates.get(selected)?.[index]!==change.nextAt) times[index]=change.nextAt;
        }
      }
      if (previewTokens.get(output)!==token) return;
      const today=new Date(), tomorrow=new Date(today);
      tomorrow.setDate(today.getDate()+1);
      const local=times.map(at=>{
        const date=new Date(at);
        const relative=date.toDateString()===today.toDateString() ? "Today" :
          date.toDateString()===tomorrow.toDateString() ? "Tomorrow" : "";
        const day=relative ? relative+", "+shortDay.format(date) : dayFormat.format(date);
        return day+" · "+clockTime(date).replaceAll(" ","\u00a0");
      });
      const first=local[0]+(output===preview ? "\u00a0·\u00a0" : "\n")+zone+
        (remaining===null ? " · Repeating" : count===1 ? "" : " · "+count+" runs");
      const labels=local.slice(1,3).map((text,index)=>
        (index+2===remaining ? "Final run · " : "Run "+(index+2)+" · ")+text);
      if (remaining>3) labels.push("Final run · "+local.at(-1));
      output.title=times.map(at=>localFormat.format(at)).join("\n");
      const shift=times.some(at=>new Date(at).getTimezoneOffset()!==new Date(nextAt).getTimezoneOffset());
      const timing=shift ? "Clock change during this series. "+(cron ? "Calendar times follow the local clock." :
        "The fixed interval may change the local hour.") : "";
      output.textContent=[item.paused ? "Saved time · "+first : first,summary,...labels,item.hint,timing].filter(Boolean).join("\n");
      appendUpcoming(output,times,remaining,expanded);
      if (output===preview && !item.paused) {
        const rows=expandedStarts(), gap=Number(gapChoice.value)*60000;
        const conflicts=times.slice(1).flatMap((at,i)=>rows.filter(row=>conflictsAt(at,row.nextAt,gap))
          .sort((a,b)=>Math.abs(a.nextAt-at)-Math.abs(b.nextAt-at))
          .map(row=>"Run "+(i+2)+" · "+localFormat.format(at)+" · "+describeStart(row)+" · "+distanceLabel(at,row.nextAt)));
        if (conflicts.length) {
          const info=node("details","");
          info.id="scheduleRepeatConflicts";
          info.append(node("summary",(gap ? "Later starts within "+gapChoice.value+" min" :
            "Later runs overlapping other scheduled starts")+" ("+conflicts.length+")"));
          for (const match of conflicts.slice(0,3)) info.append(node("div",match));
          if (conflicts.length>3) {
            const more=node("details","");
            more.append(node("summary","Show "+(conflicts.length-3)+" more conflicts"));
            for (const match of conflicts.slice(3)) more.append(node("div",match));
            info.append(more);
          }
          info.open=conflicts.length<=2;
          output.append(info);
          if (!cron) output.append(timeSuggestion(freeSeriesStart(times,rows,gap),"Shift series to "));
        }
        const others=otherStarts(), unavailable=latest?.unavailable.length;
        if (others.length || unavailable) {
          const limitations=[];
          if (unavailable) limitations.push("Some locations were unavailable. Their follow-ups could not be checked.");
          if (others.some(row=>!occurrences.has(row)))
            limitations.push("Some calendar dates were unavailable. Only the next start of those schedules was checked.");
          const clear=!conflicts.length && by("scheduleOverlap").hidden;
          const checked=node("details","");
          checked.className="schedule-check";
          checked.classList.toggle("attention",!clear || limitations.length>0);
          const result=!others.length ? "No other schedules available" :
            clear ? (gap ? "No gap conflicts found" : "No overlaps found") : "Timing conflict";
          checked.append(node("summary",result+(limitations.length ? " · Partial check" : "")),limitations.join(" ") ||
            "Checked up to 10 dates per series, 3 for open-ended schedules.");
          checked.open=limitations.length>0;
          output.append(checked);
        }
      }
    } catch {
      if (previewTokens.get(output)===token) output.textContent=summary+"\nCould not preview these calendar dates.";
    }
  };
  const readinessLabels={ready:"Ready",closed:"Chat closed",busy:"Busy"};
  const readinessHelp={
    ready:"This chat is open and idle. Keep it open until the scheduled time.",
    closed:"Open the chat before the scheduled time to let the follow-up run.",
    busy:"This chat has an active turn. Its follow-up waits for the turn to finish."
  };
  function updateTimes() {
    const now=new Date();
    const tomorrow=new Date(now);
    tomorrow.setDate(now.getDate()+1);
    for (const section of list.children) {
      const time=section.querySelector("time"), date=new Date(time.dateTime);
      const prefix=time.closest("li").dataset.paused==="true" ? "Paused" : date<=now ? "Overdue" :
        date.toDateString()===now.toDateString() ? "Today" : date.toDateString()===tomorrow.toDateString() ? "Tomorrow" : "";
      const heading=section.querySelector("h3");
      if (prefix==="Overdue") heading.replaceChildren(by("agendaOverdue").content.cloneNode(true), " · "+dayFormat.format(date));
      else heading.textContent=[prefix,dayFormat.format(date)].filter(Boolean).join(" · ");
      const offset=node("small",offsetFormat.formatToParts(date).find(part=>part.type==="timeZoneName")?.value || zone);
      offset.title=zone;
      offset.className="agenda-offset";
      heading.append(offset);
      const closed=new Set(Array.from(section.querySelectorAll('li[data-paused="false"][data-readiness="closed"] time'))
        .filter(time=>new Date(time.dateTime)>now).map(time=>time.closest("li").dataset.scheduleId)).size;
      const total=new Set(Array.from(section.querySelectorAll("li[data-readiness]"),row=>row.dataset.scheduleId)).size;
      section.classList.toggle("all-need-chat",closed>0 && closed===total);
      if (closed) {
        const warning=node("span",closed+(closed===1 ? " needs an open chat" : " need an open chat"));
        warning.className="agenda-blocked";
        heading.append(warning);
      }
    }
    for (const time of list.querySelectorAll("time")) {
      const row=time.closest("li"), open=row.querySelector('[data-action="open"]');
      const paused=row.dataset.paused==="true";
      const due=new Date(time.dateTime), late=paused ? -1 : now-due;
      time.classList.toggle("overdue",late>=0);
      const parts=preciseTime.formatToParts(due);
      time.replaceChildren(...parts.map(({type,value},i)=>{
        if (type!=="second" && !(type==="literal" && parts[i+1]?.type==="second")) return value;
        const part=node("span",value);
        part.className="agenda-seconds";
        return part;
      }));
      let label=time.textContent;
      if (late>=0) {
        const minutes=Math.floor(late/60000);
        const delay=minutes<60 ? minutes+"m" : minutes<1440 ? Math.floor(minutes/60)+"h" : Math.floor(minutes/1440)+"d";
        const elapsed=node("span",minutes<1 ? "Due now" : delay+" late");
        elapsed.className="agenda-elapsed";
        time.append(elapsed);
        label=minutes<1 ? "Due now" : "Overdue by "+delay;
      }
      time.setAttribute("aria-label",label+" · "+time.title);
      const state=row.dataset.readiness, badge=row.querySelector(".agenda-readiness");
      badge.dataset.state=paused ? "Paused" : late>=0 ? "Overdue" : readinessLabels[state];
      const needsOpen=!paused && late<0 && state==="closed";
      row.classList.toggle("needs-open",needsOpen);
      badge.textContent=needsOpen ? "Needs open chat" : late>=0 ? readinessLabels[state] : badge.dataset.state;
      const title=row.querySelector(".agenda-details strong");
      if (late>=0 && badge.previousElementSibling!==title) title.after(badge);
      else if (late<0 && badge.previousElementSibling!==time) time.after(badge);
      const consequence=row.querySelector(".agenda-consequence");
      consequence.hidden=late<0;
      badge.title=paused ? "No follow-up will run until you resume. Time shown is the saved time." :
        late>=0 ? readinessLabels[state]+". The scheduled time has passed. Inspect to open without sending."
        : readinessHelp[state];
      badge.setAttribute("aria-label",badge.textContent+". "+badge.title);
      const action=state==="closed" ? "Open chat in new tab" : "Open chat in existing tab";
      open.textContent=late>=0 ? "Inspect without sending" : "Open chat";
      open.setAttribute("aria-label",late>=0 ? open.textContent : action);
      open.title=late>=0 ? action+" without running this follow-up" : action;
      for (const action of row.querySelectorAll('[data-action="run"],[data-action="snooze"]'))
        action.hidden=late<0;
    }
  }
  function node(tag,text) {
    const element=document.createElement(tag);
    element.textContent=text;
    return element;
  }
  function cronLabel(expression) {
    // Only describe unambiguous patterns. Preserve all other calendar rules verbatim.
    const [minute,hour,day,month,weekday]=expression.trim().split(/\s+/);
    if (day!=="*" || month!=="*") return "Custom schedule";
    if (weekday==="*" && hour==="*") {
      if (minute==="*") return "Every minute";
      if (minute==="0") return "Every hour";
      const step=Number(/^\*\/(\d+)$/.exec(minute)?.[1]);
      if (step>1 && step<60 && 60%step===0) return "Every "+step+" minutes";
    }
    const days={"*":"Daily","1-5":"Weekdays","1,2,3,4,5":"Weekdays","0,6":"Weekends","6,0":"Weekends","6,7":"Weekends"};
    const name=days[weekday] || ["Sundays","Mondays","Tuesdays","Wednesdays","Thursdays","Fridays","Saturdays","Sundays"][weekday];
    if (!name || !/^\d+$/.test(hour) || !/^\d+$/.test(minute)) return "Custom schedule";
    return name+" at "+timeFormat.format(new Date(2000,0,1,Number(hour),Number(minute)));
  }
  function recurrence(expression) {
    const details=document.createElement("details"), summary=node("summary",cronLabel(expression));
    details.className="agenda-cron";
    summary.dataset.action="cron";
    summary.title="Show cron expression in local time";
    details.append(summary,node("code",expression));
    return details;
  }
  function updatePreviews() {
    for (const message of list.querySelectorAll(".schedule-prompt")) {
      const toggle=message.nextElementSibling;
      toggle.hidden=!message.dataset.short && !message.classList.contains("expanded") && message.scrollHeight<=message.clientHeight;
    }
  }
  new ResizeObserver(updatePreviews).observe(list);
  function writeDraft(draft) {
    prompt.value=draft.prompt;
    runs.value=singleRun() ? 1 : draft.remaining ?? "";
    previousRuns=runs.valueAsNumber>1 ? runs.valueAsNumber : 2;
    runs.readOnly=singleRun() || action==="resume";
    runs.required=!selected?.cron;
    runs.placeholder=selected?.cron ? "Until cancelled" : "";
    window.setScheduleDuration(interval,unit,draft.intervalMinutes);
    unit.parentElement.hidden=interval.parentElement.hidden=!!selected?.cron;
    cron.hidden=!selected?.cron;
    scope.parentElement.hidden=singleRun() || action!=="edit" || !window.canRetimeSeries(selected?.cron);
    scope.value=draft.changeRecurringTime ? "series" : "next";
    const date=new Date(draft.nextAt);
    time.value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
    time.defaultValue=time.value;
    displayedTime=draft.nextAt;
    updatePreview();
  }
  function readDraft() {
    const date=new Date(time.value);
    const valid=date.getTime()-date.getTimezoneOffset()*60000===Date.parse(time.value+"Z");
    return {prompt:prompt.value,...(singleRun() ? {run:Number(runChoice.value)} : {replaceExceptions:!!selected.exceptions && replace.checked,preserveExceptions:!!selected.exceptions && !replace.checked}),nextAt:time.value===time.defaultValue ? displayedTime : valid ? date.getTime() : NaN,
      remaining:selected?.cron && !runs.value ? null : runs.valueAsNumber,
      changeRecurringTime:!scope.parentElement.hidden && scope.value==="series",
      intervalMinutes:selected?.cron ? undefined : window.scheduleMinutes(interval,unit)};
  }
  function draftFor(row,run) {
    if (!run) return {...row,...row.series};
    const at=datesFor(row)[run-1];
    return {...row,nextAt:at,prompt:effectiveRun(row,run)?.prompt ?? row.series?.prompt ?? row.prompt};
  }
  function showDefaults() {
    transfer.hidden=true;
    const run=Number(runChoice.value), at=baseDates.get(selected)?.[run-1];
    defaults.hidden=!singleRun() || !effectiveRun(selected,run) || at==null;
    defaults.replaceChildren();
    if (defaults.hidden) return;
    const original=draftFor(selected,0), revert=node("button","Revert this run");
    revert.type="button";
    defaults.append(node("small","Inherited · "+localFormat.format(at)+" · "+original.prompt+" "),revert);
    let prior;
    revert.onclick=()=>{
      if (!prior) {
        prior={message:prompt.value,time:time.value};
        writeDraft({...original,nextAt:at});
        revert.textContent="Undo revert";
      } else {
        writeDraft(draftFor(selected,run));
        prompt.value=prior.message;
        time.value=prior.time;
        prior=undefined;
        revert.textContent="Revert this run";
        updatePreview();
      }
    };
  }
  runChoice.onchange=()=>{
    if (!selected) return;
    const run=Number(runChoice.value);
    const changed=editValues().some((v,i)=>i!==5 && v!==originalValues[i]);
    if (changed) {
      runChoice.value=originalValues[5];
      updatePreview();
      transfer.hidden=false;
      save.disabled=true;
      const carry=node("button","Carry message only"), stay=node("button","Stay here");
      carry.type=stay.type="button";
      const target=run ? [datesFor(selected)[run-1]] : datesFor(selected);
      transfer.replaceChildren(node("small","Move just the message to "+(run ? "run "+run : "all remaining runs")+
        "? Time and interval edits will reset. "+target.map((at,i)=>"Run "+(run || i+1)+" · "+localFormat.format(at)).join(" / ")),
        node("small","Message · "+prompt.value.slice(0,160)+(prompt.value.length>160 ? "…" : "")),carry,stay);
      stay.onclick=()=>{transfer.hidden=true;updatePreview();runChoice.focus();};
      carry.onclick=()=>{
        const value=prompt.value;
        runChoice.value=String(run);
        replace.checked=false;
        loadSaved(selected);
        prompt.value=value;
        updatePreview();
        prompt.focus();
      };
      return;
    }
    replace.checked=false;
    writeDraft(draftFor(selected,run));
    showDefaults();
    originalValues=editValues();
    status.textContent="";
  };
  function loadSaved(row) {
    selected=row;
    showDefaults();
    writeDraft(action==="edit" ? draftFor(row,Number(runChoice.value)) : row);
    // Compare the values as displayed, including local time and textarea normalization.
    originalValues=editValues();
  }
  function edit(row,kind,resumeTime,run=0) {
    const dates=datesFor(row);
    runChoice.replaceChildren(new Option("All remaining runs","0"),...dates.map((at,i)=>
      new Option("Only run "+(i+1)+" · "+localFormat.format(at)+(effectiveRun(row,i+1) ? " · edited" : ""),String(i+1))));
    runChoice.parentElement.hidden=kind!=="edit" || (dates.length<2 && !row.exceptions);
    runChoice.value=String(run);
    by("scheduleEditHint").textContent="";
    action=kind;
    replace.checked=false;
    transfer.hidden=defaults.hidden=replace.parentElement.hidden=true;
    form.hidden=false;
    agenda.hidden=true;
    refresh.hidden=true;
    filter.hidden=true;
    status.textContent="";
    const editing=kind==="edit", resume=kind==="resume";
    by("workspaceSchedulesHeading").textContent=editing ? "Edit follow-up" : resume ? "Resume follow-up" : "Cancel follow-up";
    const destination=by("workspaceScheduleSelection");
    destination.replaceChildren(node("small","Destination"),node("span",[row.projectName || row.label,row.title || "Untitled conversation"].filter(Boolean).join(" · ")));
    destination.title=row.location || row.label || "";
    by("workspaceScheduleBody").scrollTop=0;
    by("scheduleOverlap").hidden=by("scheduleSpacing").hidden=true;
    gapChoice.value="0";
    undoStagger.hidden=true;
    fields.hidden=fields.disabled=preview.hidden=kind==="cancel";
    prompt.readOnly=runs.readOnly=resume;
    conflicts.hidden=true;
    conflicts.replaceChildren();
    save.disabled=false;
    summary.hidden=kind!=="cancel";
    pauseInstead.hidden=kind!=="cancel" || !!row.paused;
    by("workspaceResumeTimes").hidden=!resume;
    save.textContent=editing ? (row.paused ? "Save and stay paused" : "Save changes") : resume ? "Resume follow-up" :
      row.remaining===null ? "Cancel all future runs" : row.remaining===1 ? "Cancel remaining run" :
      "Cancel all "+row.remaining+" remaining runs";
    if (kind==="cancel") {
      summary.querySelector("strong").textContent=row.label;
      summary.querySelector("p").textContent=row.prompt;
      summary.querySelector("span").textContent=(row.paused ? "Paused · saved time " : "Next run · ")+localFormat.format(row.nextAt)+
        " · "+(row.remaining===null ? "Repeats until canceled" : row.remaining+(row.remaining===1 ? " run" : " runs")+" remaining");
    }
    loadSaved(row);
    if (resume) {
      by("workspaceSavedTime").textContent=localFormat.format(row.nextAt);
      status.textContent="Missed runs will be skipped. Edit the next run to choose a different time.";
      writeDraft({...row,nextAt:resumeTime});
    }
    lastField=prompt;
    (editing ? prompt : resume ? time : by("workspaceScheduleBack")).focus();
    ++revision;
    clearTimeout(timer);
  }
  function snoozeControls(row) {
    const button=node("button","Snooze");
    button.type="button";
    button.dataset.action="snooze";
    button.title="Postpone the next run without sending the message";
    const menu=document.createElement("div");
    menu.popover="auto";
    menu.className="agenda-snooze";
    menu.setAttribute("role","group");
    menu.setAttribute("aria-label","Snooze until");
    button.popoverTargetElement=menu;
    menu.onbeforetoggle=event=>{
      if (event.newState!=="open") return;
      // Calculate calendar time locally, including across daylight-saving changes.
      const now=Date.now(), tomorrow=new Date(now);
      tomorrow.setDate(tomorrow.getDate()+1);
      tomorrow.setHours(9,0,0,0);
      menu.replaceChildren(node("strong","Snooze until"));
      for (const [label,at] of [["15 minutes",now+15*60000],["1 hour",now+3600000],["Tomorrow morning",+tomorrow]]) {
        const option=node("button",label);
        option.type="button";
        option.autofocus=menu.childElementCount===1;
        const preview=node("small",localFormat.format(at));
        option.append(preview);
        option.onclick=async()=>{
          if (saving) return;
          menu.hidePopover();
          saving=dialog.inert=true;
          const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
          let message;
          try {
            await api.workspaceSchedules({action:"reschedule",sessionId,projectId,folder,treeId,
              expected:{id,nextAt,remaining},nextAt:at});
            message="Snoozed until "+localFormat.format(at)+".";
          } catch (error) {
            message=readableError(error);
          } finally { saving=dialog.inert=false; }
          refresh.focus();
          await load(message);
        };
        menu.append(option);
      }
    };
    return [button,menu];
  }
  function showHits(element,text,terms,short=false) {
    element.textContent=text;
    if (!terms.length || !text) return;
    const keys=[...new Set(terms)].sort((a,b)=>b.length-a.length);
    const matcher=new RegExp(keys.map(key=>/^\d+$/.test(key) ? "(?<!\\d)"+key+"(?!\\d)" : RegExp.escape(key)).join("|"),"giu");
    const hits=[...text.matchAll(matcher)];
    if (!hits.length) return;
    const snippets=short && text.length>165;
    element.classList.add("with-hits");
    if (snippets) element.dataset.short="true";
    else delete element.dataset.short;
    element.replaceChildren();
    let end=0;
    const seen=new Set();
    for (const {0:word,index} of hits) {
      if (snippets && seen.has(word.toLowerCase())) continue;
      seen.add(word.toLowerCase());
      const gap=text.slice(end,index);
      if (snippets && gap.length>65) element.append((end ? gap.slice(0,32) : "")+"…"+gap.slice(-32));
      else element.append(gap);
      element.append(node("mark",word));
      end=index+word.length;
    }
    element.append(snippets && text.length-end>65 ? text.slice(end,end+40)+"…" : text.slice(end));
  }
  function updatePicks() {
    const visible=visibleClosed.filter(row=>pickedChats.has(row.id)).length, hidden=pickedChats.size-visible;
    openGroup.hidden=!pickedChats.size && !visibleClosed.length;
    by("pickVisibleGroup").hidden=!visibleClosed.length;
    selectClosed.checked=visible>0 && visible===visibleClosed.length;
    selectClosed.indeterminate=visible>0 && visible<visibleClosed.length;
    selectClosed.nextElementSibling.textContent="Select all visible closed chats ("+visibleClosed.length+")";
    by("openScheduleHint").hidden=!pickedChats.size;
    const selectedRuns=list.querySelectorAll(".agenda-occurrence").length && by("scheduleOccurrence").value==="timeline" ?
      Array.from(list.querySelectorAll("li[data-schedule-id]")).filter(li=>pickedChats.has(li.dataset.scheduleId)).length : 0;
    const runTotal=eligibleClosed.reduce((n,row)=>n+(pickedChats.has(row.id) ? datesFor(row).length : 0),0);
    by("schedulePickSummary").textContent=pickedChats.size ? visible+" selected in view · "+hidden+" hidden"+
      (by("scheduleOccurrence").value==="timeline" ? " · "+selectedRuns+" linked runs in "+visible+" chat"+(visible===1 ? "" : "s")+
        " · "+Math.max(0,runTotal-selectedRuns)+" outside filter" : "") : "";
    const review=by("scheduleHidden");
    review.hidden=!hidden;
    if (!hidden) review.open=false;
    review.querySelector("summary").textContent="Review hidden ("+hidden+")";
    const invisible=eligibleClosed.filter(row=>pickedChats.has(row.id) && !visibleClosed.some(other=>other.id===row.id));
    review.querySelector("div").replaceChildren(...invisible.map(row=>{
      const check=document.createElement("input"), label=node("label",row.title+" · "+row.label+" · "+localFormat.format(row.nextAt));
      check.type="checkbox";
      check.checked=true;
      check.onchange=()=>{
        pickedChats.delete(row.id);
        updatePicks();
        (review.querySelector("input") || openPicked).focus();
      };
      label.prepend(check);
      return label;
    }));
    by("clearScheduleChats").hidden=openPicked.hidden=!pickedChats.size;
    openVisible.hidden=!hidden || !visible;
    openVisible.textContent="Open visible ("+visible+")";
    openPicked.textContent=!visible && invisible.length ? "Open hidden · "+(invisible[0].title || invisible[0].label)+
      (invisible.length>1 ? " +"+(invisible.length-1) : "") : "Open all selected ("+pickedChats.size+")";
    openPicked.title=invisible.map(row=>row.title || row.label).join("\n");
    for (const box of list.querySelectorAll(".schedule-pick input")) box.checked=pickedChats.has(box.closest("li").dataset.scheduleId);
  }
  selectClosed.onchange=()=>{
    for (const row of visibleClosed) {
      if (selectClosed.checked) pickedChats.add(row.id);
      else pickedChats.delete(row.id);
    }
    updatePicks();
  };
  by("clearScheduleChats").onclick=()=>{pickedChats.clear();updatePicks();};
  openVisible.onclick=()=>openSelected(visibleClosed);
  openPicked.onclick=()=>openSelected(eligibleClosed);
  async function openSelected(rows) {
    if (saving || !pickedChats.size) return;
    const batch=rows.filter(row=>pickedChats.has(row.id));
    let opened=0;
    const failures=[];
    saving=dialog.inert=true;
    try {
      for (const row of batch) {
        const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
        try {
          await api.workspaceSchedules({action:"open",sessionId,projectId,folder,treeId,
            expected:{id,nextAt,remaining},due:nextAt<=Date.now(),returnToAgenda:true});
          pickedChats.delete(id);
          opened++;
        } catch (error) {failures.push(rowTitle(row)+" · "+readableError(error));}
      }
    } finally {saving=dialog.inert=false;}
    await load(["Opened "+opened+" of "+batch.length+" chats.",...failures].join(" "));
  }
  function makeRow(row,previous,terms,hasRun,displayAt,runNumber) {
    const li=document.createElement("li"), details=document.createElement("div");
    details.className="agenda-details";
    li.dataset.scheduleId=row.id;
    li.dataset.readiness=row.readiness;
    li.dataset.paused=String(!!row.paused);
    const location=node("small",row.label);
    location.title=row.location;
    const title=node("strong",row.title || "Untitled conversation");
    showHits(title,title.textContent,terms);
    const message=effectiveRun(row,runNumber)?.prompt ?? row.prompt;
    const prompt=node("p",message);
    prompt.className="schedule-prompt";
    const toggle=document.createElement("button");
    toggle.type="button";
    toggle.dataset.action="message";
    const expand=expanded=>{
      showHits(prompt,message,terms,!expanded);
      prompt.classList.toggle("expanded",expanded);
      toggle.setAttribute("aria-expanded",String(expanded));
      toggle.textContent=expanded ? "Show less" : "Show full message";
    };
    expand(!!previous?.querySelector(".schedule-prompt.expanded"));
    toggle.onclick=()=>expand(!prompt.classList.contains("expanded"));
    const next=document.createElement("time");
    next.dateTime=new Date(displayAt).toISOString();
    next.title=localFormat.format(displayAt);
    next.tabIndex=0;
    next.dataset.action="time";
    const repeat=!row.cron && row.remaining>1 ? " · every "+window.scheduleDuration(row.intervalMinutes) : "";
    const count=row.remaining===null ? "Until cancelled" : row.remaining+" run"+(row.remaining===1 ? "" : "s")+" remaining";
    const readiness=node("span","");
    readiness.className="agenda-readiness";
    const timing=document.createElement("div");
    timing.className="agenda-timing";
    timing.append(next,readiness);
    if (!row.paused && row.readiness==="closed") {
      const pick=document.createElement("input"), label=node("label","");
      pick.type="checkbox";
      pick.checked=pickedChats.has(row.id);
      pick.setAttribute("aria-label","Select "+title.textContent+" · "+next.title+" to open in a tab");
      pick.onchange=()=>{
        if (pick.checked) pickedChats.add(row.id);
        else pickedChats.delete(row.id);
        updatePicks();
      };
      if (runNumber && datesFor(row).length>1) {
        const scope=node("small","Linked chat · "+datesFor(row).length+" runs · one tab");
        pick.setAttribute("aria-description",scope.textContent);
        details.append(scope);
      }
      label.className="schedule-pick";
      label.prepend(pick);
      timing.append(label);
    }
    const meta=document.createElement("div");
    meta.className="agenda-meta";
    meta.append(location,node("small",count+repeat));
    details.append(title,prompt,toggle,meta);
    const effect=row.readiness==="closed" ? "Opens the chat and sends once when idle." :
      row.readiness==="busy" ? "Waits for the active turn, then sends once." : "Sends once when idle.";
    const consequence=node("small",(row.heldForReview ? "Held for inspection. " : "")+effect+" Skips other missed runs.");
    consequence.className="agenda-consequence";
    if (row.cron) {
      const rule=recurrence(row.cron);
      rule.open=!!previous?.querySelector(".agenda-cron[open]");
      details.append(rule);
    }
    const editButton=node("button",row.paused ? "Resume" : hasRun ? "Edit series" : "Edit");
    if (!row.paused && !hasRun) {
      editButton.setAttribute("aria-label","Edit follow-up");
      if (row.remaining===1 && !row.exceptions?.length) {
        const date=node("small",shortDay.format(displayAt));
        date.className="agenda-date";
        timing.append(date);
        editButton.setAttribute("aria-label","Edit follow-up · "+next.title);
      }
    }
    editButton.type="button";
    editButton.dataset.action="edit";
    editButton.onclick=async()=>{
      if (!row.paused) return edit(row,"edit");
      const ticket=revision;
      const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
      try {
        const proposal=await api.workspaceSchedules({action:"resumeTime",sessionId,projectId,folder,treeId,expected:{id,nextAt,remaining}});
        if (revision===ticket && editButton.isConnected) edit(row,"resume",proposal);
      } catch (error) {
        if (revision===ticket) await load(readableError(error),id,"edit");
      }
    };
    const open=node("button","Open chat");
    open.type="button";
    open.dataset.action="open";
    const run=node("button","Run now");
    run.type="button";
    run.dataset.action="run";
    run.dataset.due="true";
    run.title=consequence.textContent;
    run.setAttribute("aria-description",run.title);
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
    cancel.onclick=()=>{ menu.hidePopover(); edit(row,"cancel"); };
    if (!row.paused) {
      const pause=node("button","Pause follow-up");
      pause.type="button";
      pause.autofocus=true;
      pause.onclick=async()=>{
        if (saving) return;
        menu.hidePopover();
        saving=dialog.inert=true;
        const {id,nextAt,remaining,sessionId,projectId,folder,treeId}=row;
        let message;
        try {
          await api.workspaceSchedules({action:"pause",sessionId,projectId,folder,treeId,expected:{id,nextAt,remaining}});
          message="Paused. No further runs until you resume.";
        } catch (error) { message=readableError(error); }
        finally { saving=dialog.inert=false; }
        refresh.focus();
        await load(message);
      };
      menu.append(pause);
    } else {
      const revise=node("button","Edit while paused");
      revise.type="button";
      revise.onclick=()=>{menu.hidePopover();edit(row,"edit");};
      menu.append(revise);
    }
    menu.append(cancel);
    const actions=document.createElement("div");
    actions.className="agenda-actions";
    const delivery=document.createElement("div");
    delivery.className="agenda-delivery";
    const manageGroup=node("span","");
    delivery.append(run,consequence);
    manageGroup.className="agenda-manage";
    manageGroup.append(...snoozeControls(row),editButton,more,menu);
    actions.append(delivery,open,manageGroup);
    li.append(timing,details,actions);
    return li;
  }
  const second=at=>Math.floor(at/1000);
  const rowTitle=row=>row.title || row.label || "Untitled conversation";
  const moveStart=({id,nextAt,remaining,sessionId,projectId,folder,treeId},proposed)=>
    api.workspaceSchedules({action:"reschedule",sessionId,projectId,folder,treeId,
      expected:{id,nextAt,remaining},nextAt:proposed});
  const staggerHistory=[];
  const undoStagger=by("undoStagger");
  undoStagger.onclick=async()=>{
    if (saving || selected || !staggerHistory.length) return;
    const lastBatch=staggerHistory.pop();
    dialog.inert=saving=true;
    const skipped=[];
    let restored=0;
    try {
      for (const {row,original} of lastBatch) {
        // The schedule ID changes on every edit. The write also checks the
        // occurrence and remaining runs in case a worker has already started.
        if (original<=Date.now()) {skipped.push(rowTitle(row)+" (original start has passed)");continue;}
        try {await moveStart(row,original);restored++;}
        catch (error) {skipped.push(rowTitle(row)+" ("+readableError(error)+")");}
      }
    } finally {dialog.inert=saving=false;}
    undoStagger.hidden=true;
    refresh.focus();
    await load("Restored "+restored+(restored===1 ? " start." : " starts.")+(skipped.length ? " Skipped · "+skipped.join(", ") : ""));
  };
  function planStagger(group,active) {
    const review=by("scheduleStagger"), plan=by("staggerPlan"), gap=by("staggerGap"), apply=by("staggerApply");
    const keep=by("staggerKeep");
    const groupIds=new Set(group.map(row=>row.id));
    const all=active.filter(row=>second(row.nextAt)===second(group[0].nextAt));
    const hidden=all.filter(row=>!groupIds.has(row.id));
    const scope=by("staggerScope");
    scope.hidden=!hidden.length;
    if (hidden.length) {
      const expand=node("button","Review all "+all.length+" starts");
      expand.type="button";
      expand.onclick=()=>{
        const chosen=keep.value;
        review.close();
        planStagger(all,active);
        keep.value=chosen;
        keep.onchange();
      };
      scope.replaceChildren(group.length+" of "+all.length+" starts visible. The unchanged start will still overlap "+
        hidden.map(rowTitle).join(", ")+". ",expand);
    }
    const fixed=active.filter(row=>!groupIds.has(row.id));
    keep.replaceChildren(...group.map(row=>new Option(rowTitle(row)+" · "+row.label,row.id)));
    const exception=by("staggerException");
    let updates, moveFirst=false, generation=0;
    async function draw() {
      const ticket=++generation;
      apply.disabled=true;
      const interval=Number(gap.value)*60000;
      const first=group.find(row=>row.id===keep.value);
      const reserve=(row,times)=>times.map((nextAt,i)=>({...row,nextAt,run:i+1}));
      const busy=fixed.flatMap(row=>reserve(row,datesFor(row)));
      const neighbors=busy.filter(row=>datesFor(first).some(at=>Math.abs(row.nextAt-at)<interval));
      exception.hidden=!neighbors.length;
      if (neighbors.length) {
        const choice=node("button",moveFirst ? "Keep first at original time" : "Move whole group");
        choice.type="button";
        choice.onclick=()=>{moveFirst=!moveFirst;draw();exception.querySelector("button")?.focus();};
        exception.replaceChildren(moveFirst ? "All listed starts will move. " :
          "Keeping this series leaves "+neighbors.length+" run"+(neighbors.length===1 ? "" : "s")+
          " within "+gap.value+" min. ",choice);
        const groups=new Map();
        for (const other of neighbors) {
          if (!groups.has(other.nextAt)) groups.set(other.nextAt,[]);
          groups.get(other.nextAt).push(rowTitle(other)+" · Run "+other.run);
        }
        const ul=node("ul","");
        for (const [at,names] of [...groups].sort(([a],[b])=>a-b)) {
          const closest=datesFor(first).reduce((a,b)=>Math.abs(a-at)<Math.abs(b-at)?a:b);
          const link=node("button",localFormat.format(at)+" · "+distanceLabel(at,closest));
          link.type="button";
          link.onclick=()=>plan.firstElementChild?.scrollIntoView({block:"center"});
          const li=node("li","");li.append(link," "+names.join(", "));ul.append(li);
        }
        exception.append(ul);
      } else moveFirst=false;
      let nextAt=first.nextAt;
      plan.replaceChildren();
      const result=[];
      let incomplete=active.some(row=>!occurrences.has(row));
      for (const row of [first,...group.filter(other=>other!==first)]) {
        const index=result.length, blocked=new Set();
        let times=datesFor(row);
        if (index || moveFirst) {
          do {
            nextAt+=interval;
            if (row.cron && times.length>1) {
              // Moving a cron start does not shift the calendar rule.
              if (nextAt>=times[1]) {
                try {times=await plannedDates(row.cron,nextAt,row.remaining);}
                catch {incomplete=true;break;}
                if (ticket!==generation) return;
              } else times=[nextAt,...times.slice(1)];
            } else times=datesFor(row).map(at=>nextAt+(at-row.nextAt));
            const occupied=busy.filter(other=>times.some(at=>Math.abs(other.nextAt-at)<interval));
            if (!occupied.length) break;
            for (const other of occupied) blocked.add(other);
            // Do not skip calendar occurrences just to clear a later conflict.
            if (row.cron && occupied.some(other=>times.slice(1).some(at=>Math.abs(other.nextAt-at)<interval))) {
              incomplete=true;
              break;
            }
          } while (true);
        }
        busy.push(...reserve(row,times));
        const li=node("li",rowTitle(row));
        const location=node("small",row.label);
        location.title=row.location;
        li.append(location,node("strong",index || moveFirst ? localFormat.format(row.nextAt)+" → "+localFormat.format(nextAt)+
          " · +"+Math.round((nextAt-row.nextAt)/60000)+" min" : localFormat.format(nextAt)+" · unchanged"));
        for (const other of blocked)
          li.append(node("small","Reserved · "+localFormat.format(other.nextAt)+" · "+rowTitle(other)+" · Run "+other.run));
        plan.append(li);
        result.push({row,nextAt});
      }
      updates=result.filter(({row,nextAt})=>nextAt!==row.nextAt);
      by("staggerSummary").textContent=gap.value+" min gap · "+updates.length+" to move · "+(moveFirst?0:neighbors.length)+" unresolved"+(incomplete?" · Incomplete preview":"");
      apply.disabled=incomplete || !updates.length;
      if (incomplete) {
        plan.append(node("li","Cannot verify spacing for every repeat. Review calendar conflicts or refresh the agenda."));
        apply.textContent="Check recurring runs";
        return;
      }
      apply.textContent="Move "+updates.length+" follow-up"+(updates.length===1 ? "" : "s");
    }
    keep.onchange=gap.onchange=draw;
    review.oncancel=event=>{if(saving) event.preventDefault();};
    apply.onclick=async()=>{
      if (saving) return;
      review.inert=saving=true;
      const moved=[];
      let message;
      try {
        const {rows}=await api.workspaceSchedules({action:"list"});
        const current=rows.filter(item=>!item.paused);
        if (current.length!==active.length || active.some(row=>!current.some(c=>c.id===row.id &&
            c.nextAt===row.nextAt && c.remaining===row.remaining)) || group.some(row=>row.nextAt<=Date.now()))
          throw Error("The agenda changed. Review the times again.");
        for (const {row,nextAt} of updates) {
          const {id}=await moveStart(row,nextAt);
          moved.push({row:{...row,id,nextAt},original:row.nextAt});
        }
        message="Staggered starts. "+moved.length+" moved.";
      } catch (error) {
        message="Moved "+moved.length+" of "+updates.length+". "+readableError(error);
      } finally {review.inert=saving=false;}
      if (moved.length) {
        staggerHistory.push(moved);
        by("staggerMoved").open=false;
        if (staggerHistory.length>10) staggerHistory.shift();
      }
      review.close();
      refresh.focus();
      await load(message);
    };
    draw();
    review.showModal();
  }
  let latest;
  let suspendedRange, clockChoice={};
  function renderRows(message="",focusId,focusAction) {
      if (!latest || !dialog.open || selected) return;
      const {rows,unavailable}=latest;
      const activeFilters=Number(!!project.value)+Number(state.value!=="all")+Number(!!(from.value || to.value));
      const occurrence=by("scheduleOccurrence");
      filters.textContent=(activeFilters ? "Filters ("+activeFilters+")" : "Filters")+
        (occurrence.value==="next" ? "" : " · "+occurrence.selectedOptions[0].textContent);
      const now=Date.now(), overdue=filter.value==="overdue", attention=filter.value==="attention";
      const active=rows.filter(row=>!row.paused);
      showCounts(active.map(row=>row.nextAt),unavailable.length>0,now,rows.length);
      const blocked=active.filter(row=>row.nextAt<=now || row.readiness!=="ready");
      filter.options[2].textContent="Needs attention ("+blocked.length+")";
      const batch=staggerHistory.at(-1);
      undoStagger.hidden=!batch;
      const moved=by("staggerMoved");
      moved.hidden=!batch;
      if (batch) {
        moved.querySelector("summary").textContent="Show moved ("+batch.length+") · keep current filters";
        moved.querySelector("ol").replaceChildren(...batch.map(({row,original})=>
          node("li",rowTitle(row)+" · "+localFormat.format(original)+" → "+localFormat.format(row.nextAt))));
      }
      if (batch) {
        undoStagger.textContent="Undo staggered starts · "+batch.length+" from "+localFormat.format(batch[0].original);
        undoStagger.title=batch.map(({row})=>rowTitle(row)).join("\n");
      }
      const raw=query.value.trim().toLowerCase();
      const literal=by("scheduleLiteral")?.checked && by("scheduleLiteral").dataset.query===raw;
      const available=new Map();
      for (const row of rows) for (const at of datesFor(row)) {
        const dt=new Date(at), iso=localISO(dt);
        for (const term of [iso,dayFormat.format(dt),shortDay.format(dt),expandedDate.format(dt)])
          available.set(term.toLowerCase(),iso);
      }
      let phrase=raw, day;
      if (!literal) {
        const match=[...available.keys()].filter(term=>raw.includes(term)).sort((a,b)=>b.length-a.length)
          .find(term=>(" "+raw+" ").includes(" "+term+" "));
        if (match) {day=available.get(match);phrase=raw.replace(match," ").trim();}
      }
      const parsed=readScheduleClocks(phrase,literal), clocks=parsed.clocks;
      phrase=parsed.phrase;
      const identity=JSON.stringify([raw,from.value,to.value,literal]);
      if (clockChoice.identity!==identity) clockChoice={identity};
      const multiple=clocks.length>2 || parsed.list, range=clocks.length===2 && !parsed.list, exact=clocks.length===1 && clocks[0];
      if (parsed.list) clockChoice.list=true;
      const both=range && !!(from.value || to.value);
      const pending=multiple && !clockChoice.list || both && !clockChoice.source;
      const fields=[from.valueAsNumber/1000,to.valueAsNumber/1000+59];
      const typed=range && timeRange(clocks,clockChoice.alternate);
      const useTyped=range && clockChoice.source!=="fields";
      const [lo,hi]=useTyped ? [typed.lo,typed.hi] : fields;
      const clock=day || clocks.length || from.value || to.value;
      by("scheduleSearchRuns").hidden=!rows.length;
      const timeline=by("scheduleOccurrence").value==="timeline";
      const any=timeline || by("scheduleOccurrence").value==="any", matchesByRow=new Map();
      const conflictNote=by("scheduleTimeConflict");
      const insideWindow=at=>!pending && inWindow(at,lo,hi) &&
        (clockChoice.source!=="both" || inWindow(at,...fields)) &&
        (!exact && !multiple || clocks.some(c=>at>=seconds(c) && at<=seconds(c)+(c[3] ? 0 : 59)));
      const outside=!!exact && !inWindow(seconds(exact),...fields);
      conflictNote.hidden=!outside && !suspendedRange;
      if (!conflictNote.hidden) {
        const expand=node("button",outside ? "Search outside range" : "Restore time range");
        expand.type="button";
        expand.onclick=()=>{
          if (outside) {
            suspendedRange=[from.value,to.value];
            from.value=to.value="";
          } else {
            [from.value,to.value]=suspendedRange;
            suspendedRange=undefined;
          }
          renderRows();
        };
        conflictNote.replaceChildren(outside ? exact[0].trim()+" falls outside the From and To range." : "Time range paused.",expand);
      }
      const hint=by("scheduleHint"), invalid=/(?:^|\s)\d+:\d+/.test(phrase);
      if (hint.dataset.query!==raw) {
        hint.dataset.query=raw;
        hint.replaceChildren();
        if (raw.includes(":") || day) {
          const label=node("label"," Search as text"), box=document.createElement("input");
          box.type="checkbox";
          box.id="scheduleLiteral";
          box.dataset.query=raw;
          box.onchange=()=>renderRows();
          label.prepend(box);
          hint.append(label);
        }
      }
      const format=(at,precise=true)=>[Math.floor(at/3600),Math.floor(at/60)%60,...(precise?[at%60]:[])].map(n=>String(n).padStart(2,"0")).join(":");
      const choose=(where,label,update,pressed=false)=>{
        const button=node("button",label);
        button.type="button";
        button.setAttribute("aria-pressed",String(pressed));
        button.onclick=()=>{update();renderRows();};
        where.append(" ",button);
      };
      if (both || multiple && !parsed.list) {
        conflictNote.hidden=false;
        if (multiple) {
          conflictNote.replaceChildren(clocks.length+" times found. Choose how to search.");
          choose(conflictNote,"Match any time",()=>clockChoice.list=true,clockChoice.list);
          choose(conflictNote,"Use first two as range",()=>{
            query.value=[day,phrase,...clocks.slice(0,2).map(c=>c[0].trim())].filter(Boolean).join(" ");
          });
        } else {
          conflictNote.replaceChildren(clockChoice.source ? "Active time filter" : "Two ranges entered. Choose a time filter.");
          for (const [mode,label] of [["typed","Typed range"],["fields","From and To"],["both","Intersection"]])
            choose(conflictNote,label,()=>clockChoice.source=mode,clockChoice.source===mode);
        }
      }
      hint.querySelector("small")?.remove();
      const invalidSeconds=!literal && /(?:^|\s)((?:[01]?\d|2[0-3]):[0-5]\d):(\d+)(?=\s|$)/.exec(phrase);
      const dropSeconds=before=>{query.value=query.value.replace(before,before.slice(0,-before.split(":").at(-1).length-1));};
      if (invalidSeconds && !/^[0-5]\d$/.test(invalidSeconds[2])) {
        const label=node("small","Seconds ");
        label.append(node("mark",invalidSeconds[2])," must be 00–59.");
        const bad=invalidSeconds[1]+":"+invalidSeconds[2];
        choose(label,"Use "+invalidSeconds[1],()=>dropSeconds(bad));
        hint.prepend(label);
      } else if (invalid && !literal) hint.prepend(node("small","Use 00:00–23:59, for example 08:30. "));
      else if (parsed.list) {
        const label=node("small","Match any time");
        let offset=0;
        for (const clock of clocks) {
          const value=clock[0].trim(), start=raw.indexOf(value,offset);
          const edit=node("button",value);
          edit.type="button";
          edit.title="Edit "+value;
          edit.onclick=()=>{query.focus();query.setSelectionRange(start,start+value.length);};
          offset=start+value.length;
          label.append(" ",edit);
        }
        hint.prepend(label);
      }
      else if (range) {
        const label=node("small","Time range · "+format(typed.lo,!!clocks[0][3])+" to "+format(typed.hi,!!clocks[1][3])+" ");
        if (typed.other!==undefined) choose(label,"Start at "+format(typed.other,!!clocks[0][3]),()=>clockChoice.alternate=!clockChoice.alternate);
        hint.prepend(label);
      }
      hint.hidden=!hint.childNodes.length;
      const overnight=by("overnightRange");
      overnight.hidden=!(lo>hi);
      if (lo>hi) {
        const date=new Date(day+"T12:00:00");
        date.setDate(date.getDate()+1);
        const hm=n=>format(n,useTyped && !!(clocks[0][3] || clocks[1][3]));
        overnight.textContent="Overnight · "+(day || "Each day")+" "+hm(lo)+" to "+(day ? localISO(date) : "the next day")+" "+hm(hi);
      }
      const terms=phrase ? phrase.split(/\s+/) : [];
      const laterMatches=new Map(), nearMinute=new Set();
      function timeMatches(row) {
        if (!clock && !timeline) return true;
        const dates=datesFor(row);
        const hits=dates.flatMap((at,i)=>{
          const date=new Date(at);
          const second=(date.getHours()*60+date.getMinutes())*60+date.getSeconds();
          if (timeline && !matchesAgendaRun(row,effectiveRun(row,i+1)?.prompt,terms,phrase)) return [];
          const within=insideWindow(second);
          const starts=new Date(at);
          if (lo>hi && second<=hi) starts.setDate(starts.getDate()-1);
          if (exact?.[3] && (any || i===0) && (!day || localISO(starts)===day) && inWindow(second,...fields) &&
              (state.value==="all" || (row.paused ? "paused" : row.readiness)===state.value) &&
              Math.floor(second/60)===minutes(exact)) nearMinute.add(row.id+"-"+i);
          return (!day || localISO(starts)===day) && within ?
            [{run:i+1,at}] : [];
        });
        if (!any) {
          if (hits.length && hits[0].run>1) laterMatches.set(row,hits.length);
          return hits[0]?.run===1;
        }
        matchesByRow.set(row,hits);
        return !!hits.length;
      }
      const direct=(row,term)=>[row.title,row.prompt,row.label,...(row.exceptions || []).map(x=>x.prompt)].some(text=>has(text,term));
      // A standalone digit in a generated folder name must not make
      // "Bay 1" match every chat in the same project.
      const matches=row=>(!project.value || (row.projectId ?? "standalone")===project.value) &&
        terms.every(term=>direct(row,term) || (has(row.location,term) &&
          (!/^\d+$/.test(term) || terms.length===1 || row.location.toLowerCase().includes(phrase)))) && timeMatches(row);
      const scope=attention ? blocked : overdue ? active.filter(row=>row.nextAt<=now) : [...active,...rows.filter(row=>row.paused)];
      const candidates=scope.filter(matches), readiness=row=>row.paused ? "paused" : row.readiness;
      for (const option of state.options) {
        const label=readinessLabels[option.value] || "Paused";
        const count=candidates.filter(row=>readiness(row)===option.value).length;
        option.textContent=option.value==="all" ? "All chat states" : label+" ("+count+")";
      }
      const shown=candidates.filter(row=>state.value==="all" || readiness(row)===state.value);
      if (!shown.length && nearMinute.size) {
        const label=node("small","No exact second. ");
        choose(label,"Search "+format(seconds(exact),false)+" ("+nearMinute.size+")",()=>dropSeconds(exact.slice(1,4).join(":")));
        hint.prepend(label);
      }
      visibleClosed=shown.filter(row=>readiness(row)==="closed");
      eligibleClosed=rows.filter(row=>readiness(row)==="closed");
      for (const id of pickedChats) if (!eligibleClosed.some(row=>row.id===id)) pickedChats.delete(id);
      const count=[...laterMatches].reduce((n,[row,hits])=>n+(state.value==="all" || readiness(row)===state.value ? hits : 0),0);
      later.hidden=!!shown.length || !count;
      later.textContent="Show "+count+" later run"+(count===1 ? "" : "s")+" in this range";
      later.onclick=()=>{
        by("scheduleOccurrence").value="any";
        renderRows();
        list.querySelector(".agenda-occurrence")?.focus();
      };
      // Walk local minutes instead of adding 24 hours, including across clock changes.
      suggestedAt=undefined;
      if (!pending && (Number.isFinite(lo) || Number.isFinite(hi))) {
        const reserved=new Set(active.flatMap(row=>datesFor(row).map(at=>Math.floor(at/60000))));
        for (let t=Math.floor(now/60000)+1;t<=Math.floor(now/60000)+3*1440;t++) {
          const d=new Date(t*60000), m=d.getHours()*60+d.getMinutes();
          const second=m*60+(useTyped && Math.floor(lo/60)===m ? lo%60 : 0);
          const starts=new Date(d);
          if (lo>hi && second<=hi) starts.setDate(starts.getDate()-1);
          if ((!day || localISO(starts)===day) && insideWindow(second) && !reserved.has(t)) {
            suggestedAt=d.getTime()+second%60*1000;break;
          }
        }
      }
      if (phrase) {
        const rank=row=>[row.title,row.prompt].some(text=>text?.toLowerCase().includes(phrase)) ? 0 :
          terms.every(term=>direct(row,term)) ? 1 : 2;
        shown.sort((a,b)=>rank(a)-rank(b));
      }
      const pausedConflict=state.value==="paused" && (overdue || attention);
      conflict.hidden=!pausedConflict;
      if (pausedConflict) {
        const n=rows.filter(row=>row.paused && matches(row)).length;
        conflict.querySelector("span").textContent=overdue ? "Paused follow-ups cannot be overdue." :
          "Paused follow-ups are excluded from Needs attention.";
        clearTime.textContent=n ? "Show all paused ("+n+")" : "Clear time filter";
      }
      const focused=document.activeElement;
      const id=focusId ?? focused.closest("li")?.dataset.scheduleId;
      const kind=focusAction ?? (focused.closest(".agenda-menu") ? "more" : focused.dataset.action);
      const previous=new Map(Array.from(list.querySelectorAll("li"),li=>[li.dataset.scheduleId,li]));
      const sections=document.createDocumentFragment();
      const byStart=new Map(), activeCounts=new Map();
      for (const row of active) {
        const key=second(row.nextAt);
        activeCounts.set(key,(activeCounts.get(key) || 0)+1);
      }
      for (const row of shown) {
        const specific=terms.length && !matchesByRow.has(row) && row.exceptions?.filter(change=>
          terms.every(term=>has(change.prompt,term)) && !terms.every(term=>has(row.series?.prompt,term)));
        if (specific?.length) {
          const hits=specific.map(change=>({run:change.run,at:change.nextAt,excerpt:change.prompt}));
          matchesByRow.set(row,hits);
        }
        if (row.paused || row.nextAt<=now) continue;
        const key=second(row.nextAt);
        if (!byStart.has(key)) byStart.set(key,[]);
        byStart.get(key).push(row);
      }
      // Delivery actions operate on the overdue start. Keep later matches on their run buttons.
      const displayTime=row=>!row.paused && row.nextAt<=now ? row.nextAt : matchesByRow.get(row)?.[0]?.at ?? row.nextAt;
      if (any && clock) shown.sort((a,b)=>displayTime(a)-displayTime(b));
      const allRuns=any && (clock || timeline) ? active.flatMap(row=>datesFor(row).map(at=>({row,at}))) : [];
      let group, entries, lastLocation, locationId;
      const ordered=timeline ? shown.flatMap(row=>matchesByRow.get(row).map(hit=>({row,hit})))
        .sort((a,b)=>a.hit.at-b.hit.at) : shown.map(row=>({row}));
      const runSummary=by("scheduleRunSummary");
      runSummary.hidden=!timeline;
      runSummary.textContent=ordered.length+(ordered.length===1 ? " matching run" : " matching runs")+" · "+
        shown.length+(shown.length===1 ? " chat" : " chats")+" · "+rows.length+" schedules total";
      for (const {row,hit} of ordered) {
        // Differentiate today's overdue and upcoming runs, even on the same local date.
        const displayAt=hit?.at ?? displayTime(row);
        // A clock change can put two distinct offsets on the same local date.
        const date=new Date(displayAt);
        const key=(row.paused ? "paused" : displayAt<=now ? "overdue" : "next")+date.toDateString()+date.getTimezoneOffset();
        if (group!==key) {
          group=key;
          lastLocation=undefined;
          const section=document.createElement("section"), heading=document.createElement("h3");
          heading.id="scheduleDay"+sections.childElementCount;
          entries=document.createElement("ul");
          entries.setAttribute("aria-labelledby",heading.id);
          section.append(heading,entries);
          sections.append(section);
        }
        const hasRun=!!matchesByRow.get(row)?.length && (row.remaining!==1 || row.exceptions?.length);
        const li=makeRow(row,previous.get(row.id),terms,hasRun,displayAt,hit?.run);
        // Only coalesce adjacent locations. Sorting by folder would obscure the next run.
        const locationKey=JSON.stringify([row.projectId,row.folder,row.treeId,row.location,row.label]);
        const location=li.querySelector(".agenda-meta small");
        location.className="agenda-location";
        if (lastLocation!==locationKey) {
          location.id="agendaLocation"+sections.childElementCount+"-"+entries.childElementCount;
          locationId=location.id;
          li.prepend(location);
        } else {
          li.setAttribute("aria-describedby",locationId);
          location.remove();
        }
        lastLocation=locationKey;
        const detail=li.querySelector(".agenda-details");
        if (row.exceptions?.length && !timeline) detail.append(node("small","Individual edits · Run "+row.exceptions.map(x=>x.run).join(", ")));
        if (timeline && effectiveRun(row,hit.run)) {
          const info=document.createElement("details");
          info.className="schedule-edited";
          info.append(node("summary","Edited run "+hit.run+" · Show original"),
            node("small",localFormat.format(baseDates.get(row)?.[hit.run-1] ?? hit.at)+" · "+(row.series?.prompt ?? row.prompt)));
          detail.prepend(info);
        }
        if (displayAt!==row.nextAt) detail.append(node("small","Series starts "+localFormat.format(row.nextAt)));
        const matched=matchesByRow.get(row) || [];
        if (!timeline && hasRun && matched.length<datesFor(row).length) {
          const times=datesFor(row), related=node("details","");
          related.className="agenda-related";
          related.append(node("summary",matched.length+" of "+times.length+" runs in view · Show other times"));
          times.forEach((at,index)=>{
            const match=matched.some(hit=>hit.run===index+1);
            related.append(node(match ? "strong" : "div",localFormat.format(at)+(match ? " · Matched" : "")));
          });
          detail.append(related);
        }
        for (const {run,at,excerpt} of !hasRun ? [] : hit ? [hit] : matched) {
          const collisions=row.paused ? [] : allRuns.filter(other=>other.row.id!==row.id && second(other.at)===second(at));
          const link=node("button","Edit run "+run+" · "+localFormat.format(at)+(collisions.length ?
            " · Overlaps "+collisions.map(x=>rowTitle(x.row)).join(", ")+" · Check spacing" : ""));
          link.type="button";link.className="agenda-occurrence";
          link.onclick=()=>edit(row,"edit",undefined,run);
          if (excerpt) {
            link.append(" · ");
            const snippet=node("span","");
            showHits(snippet,excerpt,terms,true);
            link.append(snippet);
          }
          detail.append(link);
          if (row.paused && hasRun && run===matchesByRow.get(row)[0].run) {
            const series=node("button","Edit series");
            series.type="button";
            series.onclick=()=>edit(row,"edit");
            detail.append(series);
          }
        }
        if (phrase && terms.some(term=>!direct(row,term)))
          li.querySelector(".agenda-details").append(node("small","Location match · "+row.location));
        const simultaneous=byStart.get(second(row.nextAt));
        if (displayAt===row.nextAt && simultaneous?.[0]===row && activeCounts.get(second(row.nextAt))>1) {
          const count=activeCounts.get(second(row.nextAt));
          const label=count===simultaneous.length ? count+" at the same time" : simultaneous.length+" of "+count+" starts visible";
          const stagger=node("button",label+" · Preview staggered starts");
          stagger.className="agenda-stagger";
          stagger.type="button";
          stagger.onclick=()=>planStagger(simultaneous,active);
          li.prepend(stagger);
        }
        entries.append(li);
      }
      list.replaceChildren(sections);
      updatePicks();
      updateTimes();
      updatePreviews();
      if (id) {
        const row=Array.from(list.querySelectorAll("li")).find(li=>li.dataset.scheduleId===id);
        (Array.from(row?.querySelectorAll("[data-action]") || []).find(control=>control.dataset.action===kind) || refresh).focus();
      }
      const partial=by("workspaceScheduleUnavailable");
      partial.hidden=!unavailable.length;
      partial.querySelector("ul").replaceChildren(...unavailable.map(label=>node("li",label)));
      const filtered=!!(raw || activeFilters || attention || overdue);
      setEmptyAgenda(!rows.length && !unavailable.length && !filtered);
      by("scheduleClearFilters").hidden=!!shown.length || !filtered;
      const empty=scope.length || (filtered && !attention && !overdue) ? "No matches for these filters" : attention ? "No follow-ups need attention" : overdue ? "No overdue follow-ups" : unavailable.length ? "No follow-ups" : "No scheduled follow-ups";
      const suffix=unavailable.length ? " found in available conversations." : ".";
      status.textContent=[message,!shown.length && !pausedConflict && empty+suffix].filter(Boolean).join(" ");
      if (clock && any && rows.some(row=>row.remaining===null)) status.append(" Showing up to 3 dates per open-ended schedule.");
      if (rows.some(row=>!occurrences.has(row))) status.append(" Some dates could not be calculated. Only their next starts were checked.");
  }
  async function load(message="",focusId,focusAction) {
    if (selected) return;
    const ticket=++revision;
    clearTimeout(timer);
    try {
      if (!dialog.open) {
        const {times,partial}=await api.workspaceSchedules({action:"summary"});
        if (ticket===revision) showCounts(times,partial,Date.now());
        return;
      }
      const {rows,unavailable}=await api.workspaceSchedules({action:"list"});
      if (ticket!==revision || !dialog.open) return;
      await Promise.all(rows.map(async row=>{
        try {
          const times=await plannedDates(row.cron,row.series?.nextAt ?? row.nextAt,row.remaining,row.intervalMinutes);
          baseDates.set(row,times);
          occurrences.set(row,times.map((at,i)=>effectiveRun(row,i+1)?.nextAt ?? at));
        }
        catch { /* Use the known next start and surface the incomplete preview. */ }
      }));
      if (ticket!==revision || !dialog.open) return;
      latest={rows,unavailable};
      const old=project.value;
      const projects=new Map(rows.map(row=>[row.projectId ?? "standalone",row.projectName]));
      project.replaceChildren(new Option("All projects",""),...Array.from(projects,([id,name])=>new Option(name,id)));
      if (projects.has(old)) project.value=old;
      renderRows(message,focusId,focusAction);
    } catch (error) {
      if (ticket!==revision) return;
      if (dialog.open) status.textContent=readableError(error);
      else badge.hidden=true;
    }
  }
  function showList() {
    by("workspaceSchedulesHeading").textContent="Scheduled follow-ups";
    form.hidden=true;
    agenda.hidden=false;
    refresh.hidden=false;
    filter.hidden=false;
    selected=undefined;
  }
  function reconcile(latest,draft) {
    if (latest && latest.cron!==selected.cron && draft.changeRecurringTime) {
      status.textContent="The recurring rule changed elsewhere. Review the latest schedule before moving the series.";
      save.disabled=true;
      return false;
    }
    if (latest && !!latest.paused!==!!selected.paused) {
      status.textContent="The pause status changed elsewhere. Copy your edits, then reopen the updated schedule.";
      save.disabled=true;
      return false;
    }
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
    // Only the other writer's saved values are clean. The merged draft can
    // still include local edits, even if they match the original schedule.
    loadSaved({...selected,...latest});
    writeDraft(merged);
    if (!conflicts.childElementCount) return true;
    conflicts.hidden=false;
    fields.disabled=save.disabled=true;
    status.textContent="Choose which value to save for each changed field. Your other edits are preserved.";
    return false;
  }
  const readableError=error=>error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"");
  const schedulePrefix="codefactory.draft.";
  function draftSources() {
    return Object.keys(localStorage).flatMap(source=>{
      const match=source.startsWith(schedulePrefix) && source.slice(schedulePrefix.length).match(/^(.+)(\.scheduleNew(?:\.[a-f0-9-]{36})?)$/);
      return match ? [{key:match[1],suffix:match[2],source}] : [];
    });
  }
  function showForm(suffix) {
    dialog.close();
    if (suffix) manage.dataset.scheduleSuffix=suffix;
    manage.click();
    delete manage.dataset.scheduleSuffix;
  }
  const draftTime=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
  function recurrenceSummary(values) {
    const at=new Date(values.scheduleAt), kind=values.scheduleFrequency;
    if (!Number.isFinite(at.getTime())) return "Choose a start";
    if (kind==="once") return draftTime.format(at)+" · Once";
    if (kind==="open") return draftTime.format(at)+" · Until cancelled";
    const count=Number(values.scheduleCount), interval=Number(values.exactMinutes || Number(values.scheduleInterval)*Number(values.scheduleUnit || 1));
    const weekdays=kind==="weekdays", weekly=kind==="weekly";
    const label=weekdays ? "Weekdays" : weekly ? "Weekly" : "Every "+window.scheduleDuration(interval);
    if (weekdays) while ([0,6].includes(at.getDay())) at.setDate(at.getDate()+1);
    const start=draftTime.format(at);
    if (values.scheduleEnd) {
      const second=new Date(at);
      if (weekdays || weekly) {
        do {second.setDate(second.getDate()+(weekly ? 7 : 1));} while (weekdays && [0,6].includes(second.getDay()));
      } else second.setTime(+second+interval*60000);
      if (values.scheduleEnd<localISO(at)) return start+" · Last date is before the start";
      if (values.scheduleEnd<localISO(second)) return start+" · Last date excludes run 2";
    }
    if (!(Number.isInteger(count) && count>=2 && count<=10)) return start+" · Check run count";
    if (weekdays || weekly) {
      at.setSeconds(0,0);
      for (let i=1;i<count;i++) {
        do {at.setDate(at.getDate()+(weekly ? 7 : 1));} while (weekdays && [0,6].includes(at.getDay()));
      }
    } else if (Number.isInteger(interval) && interval>=1 && interval<=43200) at.setTime(at.getTime()+(count-1)*interval*60000);
    else return start+" · Check interval";
    return [start,count+" runs",label,"Final run · "+draftTime.format(at)].join(" · ");
  }
  function filterScheduleDrafts() {
    const terms=by("scheduleDraftSearch").value.trim().toLowerCase().split(/\s+/);
    const cards=[...drafts.querySelector("div").children];
    let visible=0;
    for (const card of cards) {
      card.hidden=!terms.every(term=>card.dataset.search.includes(term));
      if (!card.hidden) visible++;
      const peers=cards.filter(other=>other!==card && card.dataset.slot && card.dataset.slot===other.dataset.slot);
      const warning=card.querySelector(".schedule-overlap");
      warning.hidden=!peers.length;
      warning.textContent=peers.length ? "Same chat and start as "+peers.length+" other draft"+(peers.length===1 ? "" : "s")+" · Compare repeat rules before scheduling." : "";
    }
    by("scheduleDraftMatchCount").textContent=visible+" of "+cards.length+" unscheduled";
  }
  by("scheduleDraftSearch").oninput=filterScheduleDrafts;
  async function showDrafts() {
    drafts.hidden=true;
    const sources=draftSources(), keys=sources.map(entry=>entry.key);
    if (!keys.length) return;
    const rows=await api.listDrafts(keys,false);
    if (!dialog.open) return;
    const content=drafts.querySelector("div");
    content.replaceChildren();
    for (const {key,suffix,source} of sources) {
      const row=rows.find(row=>row.key===key);
      if (!row) continue;
      const {title,targetId}=row;
      const raw=localStorage.getItem(source);
      let values;
      try {values=JSON.parse(raw)?.values;} catch {continue;}
      if (!values) continue;
      const line=node("div",""), caption=node("span",title || "Untitled conversation");
      const recurrence=recurrenceSummary(values);
      line.dataset.search=[title,recurrence,values.schedulePrompt].join(" ").toLowerCase();
      const start=new Date(values.scheduleAt);
      if (values.scheduleFrequency==="weekdays") while ([0,6].includes(start.getDay())) start.setDate(start.getDate()+1);
      if (Number.isFinite(+start)) line.dataset.slot=JSON.stringify([key,+start]);
      const warning=node("small","");
      warning.className="schedule-overlap";
      caption.append(node("small",recurrence+" · "+zone),node("small",(values.schedulePrompt || "No message").slice(0,120)),warning);
      const repair=recurrence.includes(" · Last date");
      const resume=node("button",repair ? "Repair last date" : "Resume"), discard=node("button","Discard");
      resume.type=discard.type="button";
      const current=()=>{
        if (localStorage.getItem(source)===raw) return true;
        status.textContent="The draft changed. Review it again.";
        void showDrafts();return false;
      };
      resume.onclick=async()=>{
        if (!current()) return;
        try {
          await api.resumeDraft(targetId);
          if (dialog.open && !window.promptEdits.ready(key)) {
            const stop=new AbortController();
            await new Promise(resolve=>{
              const finish=()=>{clearTimeout(timer);stop.abort();resolve();};
              const timer=setTimeout(finish,10000);
              dialog.addEventListener("close",finish,{signal:stop.signal});
              document.addEventListener("draft-ready",event=>{if (event.detail===key) finish();},{signal:stop.signal});
            });
          }
          if (!dialog.open || !current()) return;
          if (!window.promptEdits.ready(key)) throw Error("The conversation is still loading. Resume again when ready.");
          if (manage.disabled || manage.hidden) throw Error("This conversation is unavailable for scheduling.");
          showForm(suffix);
          if (repair) lastDay.focus();
        } catch (error) {status.textContent=readableError(error);}
      };
      discard.onclick=()=>{
        if (!current()) return;
        if (discard.textContent==="Discard") {discard.textContent="Confirm discard";return;}
        localStorage.removeItem(source);
        line.remove();drafts.hidden=!content.childElementCount;
        filterScheduleDrafts();
        status.textContent="Unscheduled draft discarded.";
      };
      line.append(caption,resume,discard);content.append(line);
    }
    drafts.hidden=!content.childElementCount;
    filterScheduleDrafts();
  }
  function updateDestination() {
    create.disabled=manage.hidden || manage.disabled;
    create.textContent=manage.dataset.hasSchedule==="true" ? "Current follow-up" : "New follow-up";
    target.textContent=create.disabled ? "Select a saved conversation to schedule a follow-up." : "For · "+by("conversationTitle").textContent;
    target.title=target.textContent;
  }
  const destinationObserver=new MutationObserver(()=>{ if (dialog.open) updateDestination(); });
  destinationObserver.observe(manage,{attributes:true,attributeFilter:["hidden","disabled","data-has-schedule"]});
  destinationObserver.observe(by("conversationTitle"),{childList:true});
  function setEmptyAgenda(empty) {
    if (dialog.classList.contains("empty-agenda")===empty) return;
    dialog.classList.toggle("empty-agenda",empty);
    if (empty) {
      by("workspaceScheduleHelp").append(refresh);
      if (document.activeElement===query || document.activeElement===filter) create.focus();
    } else filter.closest("label").after(refresh);
  }
  function openAgenda(scope) {
    setEmptyAgenda(false);
    suspendedRange=undefined;
    by("scheduleDraftSearch").value="";
    by("scheduleEditReceipt").hidden=true;
    by("scheduleClearFilters").hidden=true;
    latest=undefined;
    suggestedAt=undefined;
    pickedChats.clear();
    visibleClosed=eligibleClosed=[];
    startChoice.hidden=true;
    updatePicks();
    later.hidden=true;
    conflict.hidden=true;
    // Undo belongs to this window, even after the agenda closes.
    undoStagger.hidden=true;
    query.value=project.value=from.value=to.value="";
    showFilters(false);
    filters.textContent="Filters";
    by("workspaceScheduleBody").scrollTop=0;
    by("scheduleOccurrence").value="next";
    by("staggerMoved").hidden=by("scheduleSearchRuns").hidden=true;
    state.value="all";
    updateDestination();
    filter.value=scope;
    showList();
    list.replaceChildren();
    by("workspaceScheduleUnavailable").hidden=true;
    status.textContent="Checking schedules…";
    dialog.showModal();
    void showDrafts().catch(error=>{status.textContent=readableError(error);});
    clearInterval(clock);
    clock=setInterval(updateTimes,1000*30);
    void load();
  }
  launch.onclick=()=>openAgenda("all");
  badge.onclick=()=>openAgenda("overdue");
  create.onclick=()=>{
    if (manage.hidden || manage.disabled) return;
    const saved=draftSources().find(entry=>entry.key===currentDraft);
    if (saved && manage.dataset.hasSchedule!=="true") {
      startChoice.hidden=false;
      by("scheduleAnother").onclick=()=>showForm(".scheduleNew."+crypto.randomUUID());
      by("scheduleResumeDraft").onclick=()=>showForm(saved.suffix);
      by("scheduleAnother").focus();
      return;
    }
    if (suggestedAt && suggestedAt>Date.now()) manage.dataset.suggestedAt=String(suggestedAt);
    showForm();
    delete manage.dataset.suggestedAt;
    if (suggestedAt && by("scheduleDraftStatus").hidden && !by("scheduleForm").hidden)
      by("scheduleStatus").textContent="Suggested from your agenda range · "+localFormat.format(suggestedAt)+". You can change the start.";
  };
  by("scheduleClearFilters").onclick=()=>{
    suspendedRange=undefined;
    query.value=project.value=from.value=to.value="";
    by("scheduleOccurrence").value="next";
    state.value=filter.value="all";
    showFilters(false);
    renderRows();
    (dialog.classList.contains("empty-agenda") ? create : query).focus();
  };
  by("scheduleReset").onclick=()=>{suspendedRange=undefined;from.value=to.value="";renderRows();};
  from.oninput=to.oninput=by("scheduleOccurrence").onchange=query.oninput=state.onchange=project.onchange=event=>{
    if (event?.target===from || event?.target===to) suspendedRange=undefined;
    clearTimeout(timer);
    renderRows();
  };
  filter.onchange=()=>void load();
  clearTime.onclick=()=>{
    filter.value="all";
    showFilters(true);
    state.focus();
    void load();
  };
  function leaveEditor(close) {
    if (close) return dialog.close();
    const id=selected?.id;
    showList();
    void load("",id,action==="cancel" ? "more" : action);
  }
  function requestLeave(close) {
    if (saving || unsaved.open) return;
    if (!selected || action!=="edit" || (conflicts.hidden && editValues().every((value,i)=>value===originalValues[i])))
      return leaveEditor(close);
    const fieldsChanged=["Message","Start time","Run count","Interval","Time rule","Scope","Individual edits"].filter((_,i)=>editValues()[i]!==originalValues[i]);
    const impact=singleRun() ? "Only run "+runChoice.value : runs.value ? runs.value+" affected run"+(runs.value==="1"?"":"s") : "All remaining runs";
    const warning=[by("scheduleOverlap").hidden ? "" : by("scheduleOverlap").querySelector("summary")?.textContent,
      preview.querySelector("#scheduleRepeatConflicts summary")?.textContent].filter(Boolean).join(" · ");
    const timeLabel=value=>Number.isFinite(new Date(value).getTime()) ? localFormat.format(new Date(value)) : "No valid time";
    const before=originalValues[0], after=prompt.value;
    let start=0;
    while (start<before.length && before[start]===after[start]) start++;
    const snippet=value=>(start>40 ? "…" : "")+value.slice(Math.max(start-40,0),start+140)+(value.length>start+140 ? "…" : "");
    by("scheduleUnsavedDetail").textContent=[
      selected.title || "Untitled conversation",!singleRun() && selected.exceptions?.length && exceptionSummary(),impact,
      fieldsChanged.join(", "),"Saved · "+timeLabel(originalValues[1]),fieldsChanged.includes("Message") && snippet(before),
      "Proposed · "+timeLabel(time.value),fieldsChanged.includes("Message") && (after.trim() ? snippet(after) : "Message is empty"),warning,
      save.disabled && "Keep editing to resolve the schedule changes, or discard your edits."
    ].filter(Boolean).join("\n");
    const resolve=by("scheduleResolve");
    resolve.hidden=!warning && conflicts.hidden;
    resolve.textContent=conflicts.hidden ? "Review spacing" : "Resolve conflicting edits";
    resolve.onclick=()=>{
      unsaved.close();
      (conflicts.querySelector("input:not(:checked)") || (conflicts.hidden ? gapChoice : time)).focus();
    };
    apply.disabled=save.disabled;
    by("scheduleDiscard").onclick=()=>{ unsaved.close(); leaveEditor(close); };
    apply.onclick=()=>{
      unsaved.close();
      // Use the ordinary form validation and conflict checks before closing.
      closeAfterSave=close;
      form.requestSubmit(save);
      closeAfterSave=false;
    };
    unsaved.showModal();
  }
  by("scheduleKeep").onclick=()=>{ unsaved.close(); lastField.focus(); };
  by("workspaceScheduleBack").onclick=()=>requestLeave(false);
  dialog.querySelector('form[method="dialog"]').onsubmit=event=>{
    event.preventDefault();
    requestLeave(true);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if (!selected || saving || save.disabled) return;
    const operation=action==="cancel" && event.submitter===pauseInstead ? "pause" : action;
    const closeOnSuccess=closeAfterSave;
    saving=form.inert=true;
    const closeButton=dialog.querySelector('form[method="dialog"] button');
    closeButton.disabled=true;
    try {
      for (let attempt=0;attempt<2;attempt++) {
        const draft=readDraft(), {id,nextAt,remaining,sessionId,projectId,folder,treeId}=selected;
        const result=await api.workspaceSchedules({action:operation,sessionId,projectId,folder,treeId,expected:{id,nextAt,remaining},...draft});
        if (result?.changed) {
          if (singleRun() || result.latest?.exceptions || selected.exceptions) {
            save.disabled=true;
            status.textContent="The series changed elsewhere. Copy your edit and reopen the run.";
            return;
          }
          if (!reconcile(result.latest,draft)) return;
          continue;
        }
        const message=operation==="pause" ? "Paused. No further runs until you resume." :
          action==="cancel" ? "Follow-up canceled." : action==="resume" ? "Resumed. Next run · "+localFormat.format(draft.nextAt) :
          selected.paused ? "Changes saved. This follow-up remains paused." : attempt ? "Follow-up updated with your edits and the latest schedule changes." : "Follow-up updated.";
        if (closeOnSuccess) return dialog.close();
        const receipt=by("scheduleEditReceipt");
        receipt.hidden=!singleRun();
        if (!receipt.hidden) {
          const run=Number(runChoice.value), title=selected.title;
          const link=node("button","Reopen run "+run);
          link.type="button";
          link.onclick=()=>{
            const row=latest?.rows.find(r=>r.sessionId===sessionId && r.projectId===projectId && r.folder===folder && r.treeId===treeId);
            if (row && datesFor(row)[run-1]===draft.nextAt && draftFor(row,run).prompt===draft.prompt.trim()) edit(row,"edit",undefined,run);
            else {link.disabled=true;receipt.append(" The series changed. Review the refreshed schedule.");}
          };
          receipt.replaceChildren("Updated "+title+" · Run "+run+" · "+localFormat.format(draft.nextAt),link);
        }
        showList();
        refresh.focus();
        await load(message);
        if (!receipt.hidden) by("workspaceScheduleBody").scrollTop=0;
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
  dialog.addEventListener("cancel",event=>{
    event.preventDefault();
    requestLeave(true);
  });
  dialog.addEventListener("beforetoggle",event=>{
    if (event.newState === "closed") {
      ++revision;
      clearTimeout(timer);
      clearInterval(clock);
      selected=undefined;
      queueMicrotask(refreshBadge);
    }
  });
  dialog.addEventListener("close",()=>{
    if (!dialog.open && filter.value==="overdue" && badge.hidden && document.activeElement===document.body) launch.focus();
  });
  new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting;
    refreshBadge();
  }).observe(launch);
  document.addEventListener("visibilitychange",refreshBadge);
  window.addEventListener("focus",refreshBadge);
  let openChats="";
  api.onMessage(message=>{
    if (message.type==="location") currentDraft=message.draftKey;
    if (Array.isArray(message.modelCatalog)) {
      models.clear();
      for (const model of message.modelCatalog) models.set(model.id,model.displayName || model.id);
      if (selected) updatePreview();
    }
    if (message.type==="conversationTabs") {
      const next=JSON.stringify([...message.tabs,...(message.otherTabs || [])].map(tab=>[tab.id,tab.sessionId,tab.running]));
      if (next===openChats) return;
      openChats=next;
      if (!dialog.open) return;
    }
    if ((message.type==="workspaceSchedulesChanged" || message.type==="conversationTabs") && !selected && !saving) {
      if (!dialog.open) return refreshBadge();
      clearTimeout(timer);
      timer=setTimeout(()=>void load(),100);
    } else if (message.type==="location") refreshBadge();
  });
})();
