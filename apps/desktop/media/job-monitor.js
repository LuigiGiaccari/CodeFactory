(() => {
  const api = window.codefactory;
  const by = id => document.getElementById(id);
  const toggle = by("jobMonitorToggle"), panel = by("jobMonitorPanel");
  const select = by("jobMonitorSelect"), output = by("jobMonitorOutput"), cancel = by("jobMonitorCancel");
  const reuse = by("jobMonitorReuse");
  const search = by("jobLogSearch"), query = by("jobLogQuery"), excerpt = by("jobLogExcerpt");
  let savedLog, matchIndex = 0, matchCount = 0;
  const active = item => item && (item.state === "running" || item.state === "starting");
  const labels = {starting:"Starting",running:"Running",succeeded:"Passed",failed:"Failed",
    cancelled:"Cancelled",interrupted:"Interrupted"};
  let items = [], selectedId, workspaceKey, sessionId, timer, ticket = 0, cancelling;

  function duration(item) {
    const end = active(item) ? Date.now() : Date.parse(item.updatedAt);
    const seconds = Math.max(0, Math.floor((end - Date.parse(item.startedAt)) / 1000));
    return seconds >= 60 ? Math.floor(seconds/60) + "m " + seconds%60 + "s" : seconds + "s";
  }
  function status(item) {
    let text = labels[item.state] || item.state;
    if (item.exitCode!=null) text += " · exit " + item.exitCode;
    else if (item.signal) text += " · " + item.signal;
    return text;
  }
  function latestJob() {
    // A long-running build may finish after a job that started more recently.
    return items.find(active) || items.reduce((last,item)=>!last || item.updatedAt>last.updatedAt ? item : last,undefined);
  }
  function updateToggle() {
    const running = items.filter(active);
    const item = latestJob();
    toggle.hidden = !item;
    if (!item) return;
    const label = running.length > 1 ? running.length + " jobs running" :
      active(item) ? "Job " + item.state : status(item);
    toggle.textContent = label + (active(item) ? " · " + duration(item) : "");
    toggle.dataset.state = item.state;
    toggle.title = "Background jobs · " + formatJobCommand(item);
    toggle.setAttribute("aria-label","Background jobs · " + label);
  }
  function closePanel() {
    clearSearch();
    panel.hidden = true;
    toggle.setAttribute("aria-expanded","false");
    selectedId = undefined;
    reuse.hidden = true;
    by("jobMonitorCommand").textContent = "";
    select.hidden = true;
    output.textContent = "";
    output.removeAttribute("data-job");
  }
  function reset() {
    clearTimeout(timer);
    ++ticket;
    items = [];
    delete by("jobs").dataset.inspectedJob;
    sessionId = cancelling = undefined;
    closePanel();
    toggle.hidden = true;
    select.replaceChildren();
  }
  function request(action="jobList") {
    clearTimeout(timer);
    if (!workspaceKey || !sessionId) return;
    api.postMessage({type:action,monitorTicket:++ticket,workspaceKey,sessionId,
      id:selectedId,includeOutput:!panel.hidden,includeRetainedLog:!search.hidden && !savedLog});
  }
  function clearSearch() {
    savedLog = undefined;
    matchIndex = matchCount = 0;
    query.value = "";
    search.hidden = excerpt.hidden = true;
    output.hidden = by("jobMonitorFind").hidden = false;
    excerpt.replaceChildren();
    by("jobLogCoverage").textContent = by("jobLogCount").textContent = "";
  }
  function findMatches() {
    const word = query.value;
    const count = by("jobLogCount"), next = by("jobLogNext");
    next.disabled = true;
    matchCount = 0;
    excerpt.replaceChildren();
    if (!savedLog || !word) {
      count.textContent = savedLog ? "Enter text to find a match." : "Loading saved output…";
      return;
    }
    const literal = word.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    const pattern = new RegExp(literal,"gi");
    for (const part of savedLog.parts) {
      for (const match of part.matchAll(pattern)) {
        if (matchCount++ !== matchIndex) continue;
        const start = Math.max(0,match.index-600), end = match.index+match[0].length;
        const mark = document.createElement("mark");
        mark.textContent = match[0];
        excerpt.append((start ? "…" : "") + part.slice(start,match.index),mark,
          part.slice(end,end+600) + (end+600 < part.length ? "…" : ""));
        excerpt.scrollTop = mark.getBoundingClientRect().top-excerpt.getBoundingClientRect().top-excerpt.clientHeight/2;
      }
    }
    count.textContent = matchCount ? "Match "+(matchIndex+1)+" of "+matchCount : "No matches in saved output.";
    next.disabled = matchCount < 2;
  }
  function find() {
    if (!selectedId) return;
    if (search.hidden) {
      search.hidden = excerpt.hidden = false;
      output.hidden = by("jobMonitorFind").hidden = true;
      findMatches();
      request();
    }
    query.focus();
  }
  function live() {
    clearSearch();
    output.scrollTop = output.scrollHeight;
    by("jobMonitorFind").focus();
    request();
  }
  function moveMatch(step) {
    if (!matchCount) return;
    matchIndex = (matchIndex+step+matchCount)%matchCount;
    findMatches();
  }
  by("jobMonitorFind").onclick = find;
  by("jobLogLive").onclick = live;
  by("jobLogNext").onclick = () => moveMatch(1);
  query.oninput = () => { matchIndex=0; findMatches(); };
  query.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1); }
  };
  function renderPanel(message) {
    const job = message.output;
    if (!job) return;
    if (selectedId && job.id !== selectedId) clearSearch();
    selectedId = job.id;
    select.hidden = items.length < 2;
    // Keep an open native selection menu stable while the output updates.
    for (const [index,item] of items.entries()) {
      const option = select.options[index] || select.appendChild(document.createElement("option"));
      const label = formatJobCommand(item) + " · " + (labels[item.state] || item.state);
      if (option.value !== item.id) option.value = item.id;
      if (option.text !== label) option.text = label;
    }
    select.options.length = items.length;
    select.value = job.id;
    by("jobMonitorCommand").textContent = formatJobCommand(job);
    by("jobMonitorFolder").textContent = job.folder ? "Working folder: " + job.folder : "";
    const state = status(job);
    if (by("jobMonitorState").textContent !== state) by("jobMonitorState").textContent = state;
    cancel.hidden = !active(job);
    reuse.hidden = active(job);
    cancel.disabled = cancelling === job.id;
    if (!search.hidden && job.log && !savedLog) {
      savedLog = job.log;
      by("jobLogCoverage").textContent = savedLog.tailOnly ? "This older job saved only its final output." :
        savedLog.omittedBytes ? "First and last 512 KiB saved · "+savedLog.omittedBytes.toLocaleString()+" intervening bytes omitted." :
        active(job) ? "Searching a snapshot of the running job." : "Complete saved output.";
      findMatches();
    }
    const text = [job.truncated && "[Earlier output omitted]",job.output,job.error].filter(Boolean).join("\n")
      || (active(job) ? "Waiting for output…" : "No output.");
    if (output.textContent !== text || output.dataset.job !== job.id) {
      const follow = output.dataset.job !== job.id || output.scrollHeight-output.scrollTop-output.clientHeight < 12;
      void renderOutputLinks(output,text,job.folder);
      output.dataset.job = job.id;
      if (follow) output.scrollTop = output.scrollHeight;
    }
  }
  function close() {
    closePanel();
    toggle.focus();
    request();
  }
  function openPanel(id,searchLog=false) {
    clearSearch();
    selectedId = id;
    if (selectedId) by("jobs").dataset.inspectedJob = selectedId;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded","true");
    by("jobMonitorState").textContent = "Loading…";
    cancel.hidden = true;
    if (searchLog) find();
    else { by("jobMonitorClose").focus(); request(); }
  }
  toggle.onclick = () => {
    if (!panel.hidden) return close();
    openPanel(latestJob()?.id);
  };
  by("jobFindInOutput").onclick = () => {
    const id = by("jobList").value;
    if (!id) return;
    by("jobsDialog").close();
    openPanel(id,true);
  };
  by("jobMonitorClose").onclick = close;
  panel.addEventListener("keydown",event=>{
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") { event.preventDefault(); find(); }
    if (event.key === "Escape") { event.preventDefault(); search.hidden ? close() : live(); }
  });
  select.onchange = () => {
    clearSearch();
    selectedId = select.value;
    by("jobs").dataset.inspectedJob = selectedId;
    reuse.hidden = true;
    cancel.disabled = true;
    request();
  };
  cancel.onclick = () => {
    cancelling = selectedId;
    cancel.disabled = true;
    request("jobCancel");
  };
  // Discover jobs started from another window when returning to this one.
  window.addEventListener("focus",()=>{ if (!cancelling) request(); });
  api.onMessage(message=>{
    if (message.type === "clear") reset();
    if (message.type === "location" && workspaceKey !== message.workspaceKey) {
      reset();
      workspaceKey = message.workspaceKey;
    }
    if (message.type === "ready") {
      if (sessionId !== message.sessionId) reset();
      sessionId = message.sessionId;
      if (!cancelling) request();
    }
    if (message.type === "jobs" && message.sessionId === sessionId && !cancelling) request();
    if (message.type !== "jobMonitor" || message.ticket !== ticket) return;
    cancelling = undefined;
    if (message.stale) return;
    if (message.error) {
      if (!panel.hidden) by("jobMonitorState").textContent = message.error;
    } else {
      items = message.items;
      updateToggle();
      if (!items.length) closePanel();
      if (!panel.hidden) renderPanel(message);
    }
    if (items.some(active) || (!panel.hidden && message.error))
      timer = setTimeout(request,message.error ? 4000 : 1000);
  });
})();
