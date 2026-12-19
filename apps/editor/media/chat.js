(() => {
  const editor = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;
  const transport = editor || window.codefactory;
  const by = (id) => document.getElementById(id);
  const post = (type, rest = {}) => transport.postMessage({ type, ...rest });
  const workflow = workflowUI(by,post);
  const context = attachmentControls(by,post);
  const actions = conversationActions(by,post);
  let before;
  by("earlier").onclick=()=>{by("earlier").disabled=true;post("historyPage",{before});};
  const prompt = by("prompt"),
    chat = by("chat"),
    status = by("status");
  const transcript = !editor && window.createDesktopTranscript?.(chat);
  let reply,
    draftKey,
    locked = false;
  let estimateTimer, ticket = 0, submittedAt, turn;
  const clock = () => performance.now();
  function estimateDraft() {
    const current = ++ticket;
    if (estimateTimer) clearTimeout(estimateTimer);
    by("contextEstimate").textContent = "";
    if (locked || !draftKey || !prompt.value.trim()) return;
    estimateTimer = setTimeout(() => post("estimateContext",{ticket:current,prompt:prompt.value,
      model:by("models").value,profile:by("presets").value}),300);
  }
  by("models").onchange = by("presets").onchange = estimateDraft;
  function showMetrics(metrics, firstShownMs) {
    const seconds = ms => (ms/1000).toFixed(2)+" s";
    const outcome = {complete:"Completed",failed:"Failed",cancelled:"Cancelled"}[metrics.outcome];
    const first = firstShownMs != null ? "first text shown in "+seconds(firstShownMs)
      : metrics.firstTextMs != null ? "first output in "+seconds(metrics.firstTextMs) : "";
    by("turnActivity").textContent = [outcome,metrics.model,seconds(metrics.elapsedMs)+" total",first,
      metrics.toolCalls+" tool call"+(metrics.toolCalls===1?"":"s")].filter(Boolean).join(" · ");
  }
  function showPhase(event) {
    const tools = {search_workspace:"Searching files",read_file:"Reading a file",
      write_file:"Writing a file",replace_text:"Editing a file",run_command:"Running a command",
      editor_context:"Checking editor context",recall_memory:"Reading memory",save_memory:"Saving memory"};
    const labels = {preparing:"Preparing context",classification:"Choosing a model",compaction:"Compacting context",
      approval:"Waiting for approval",generation:event.retry?"Retrying with the model":"Generating an answer",
      tool:tools[event.tool] || "Running a tool"};
    by("turnActivity").textContent = [event.model,labels[event.phase]].filter(Boolean).join(" · ");
  }
  function row(label, text,prepend=false) {
    if (transcript) return transcript.row(label, text, prepend);
    const article = document.createElement("article");
    const title = document.createElement("b");
    title.textContent = label;
    const body = document.createElement("span");
    body.textContent = text || "";
    article.append(title, body);
    if (prepend) chat.prepend(article);
    else {chat.append(article);chat.scrollTop = chat.scrollHeight;}
    return body;
  }
  function finishReply() {
    if (transcript && reply) {
      transcript.update(reply);
      reply = undefined;
    }
  }
  function lock(value) {
    locked = value;
    for (const id of [
      "setup",
      "new",
      "attach",
      "attachImage","attachSelection","editorContext","reviewAttachments",
      "presets",
      "models",
      "sessions",
      "chooseWorkspace",
      "send",
      "report",
      "mode","memory","trees","importChat","compact","executePlan","showPlan","rules","restart","suggest","earlier",
    ])
      by(id).disabled = value;
    by("cancel").disabled = !value;
  }
  const receive = (m) => {
    if (!m || typeof m !== "object") return;
    workflow(m);
    context(m);
    actions(m);
    if (["workflowState","attached","memories"].includes(m.type)) estimateDraft();
    if (m.type === "contextEstimate" && m.ticket===ticket && !locked) {
      const estimate = by("contextEstimate");
      estimate.textContent = m.unavailable ? "Context estimate unavailable" :
        m.estimatedTokens.toLocaleString()+" estimated input tokens"+(m.overBudget?" · exceeds available model context":"");
      estimate.title = m.unavailable ? "" : "Includes "+m.toolTokens+" tool-definition tokens and "+m.imageTokens+" image tokens.";
    }
    if (m.type === "workflowState" && !locked && m.state?.lastTurn) showMetrics(m.state.lastTurn);
    if (m.type === "ready") {
      const current = by("models").value;
      by("models").replaceChildren(new Option("Automatic model", ""));
      for (const model of m.models) by("models").add(new Option(model, model));
      if (m.models.includes(current)) by("models").value = current;
      const preset = by("presets").value;
      by("presets").replaceChildren(new Option("Default routing profile", ""));
      for (const id of m.presets) by("presets").add(new Option(id, id));
      if (m.presets.includes(preset)) by("presets").value = preset;
      by("sessions").replaceChildren(new Option("Conversations", ""));
      for (const s of m.sessions) by("sessions").add(new Option(s.title || s.sessionId, s.sessionId));
      if (m.sessionId) by("sessions").value = m.sessionId;
      by("report").hidden = !m.sessionId;
      by("compact").hidden = !m.sessionId;
      estimateDraft();
    } else if (m.type === "location") {
      by("location").textContent = m.workspace;
      if (draftKey !== m.workspaceKey) {
        draftKey = m.workspaceKey;
        prompt.value = editor
          ? editor.getState()?.[draftKey] || ""
          : (transport.secondary ? sessionStorage : localStorage).getItem("codefactory.draft." + draftKey) || "";
      }
    } else if (m.type === "running") {
      lock(true);
      estimateDraft();
      turn = {start:submittedAt ?? clock(),toolCalls:0};
      submittedAt = undefined;
      reply = row("CodeFactory", "");
      status.textContent = "";
      showPhase({phase:"preparing"});
    } else if (m.type === "turnActivity" && turn) {
      turn.model = m.model;
      turn.toolCalls = m.toolCalls;
      showPhase(m);
    } else if (m.type === "delta") {
      if (reply && transcript) transcript.update(reply, m.text);
      else if (reply) {
        reply.append(document.createTextNode(m.text));
        chat.scrollTop = chat.scrollHeight;
      }
      if (turn && m.text) turn.firstShownMs ??= clock()-turn.start;
    } else if (m.type === "finished") {
      finishReply();
      lock(false);
      status.textContent = "";
      if (turn) showMetrics({...turn,...m.metrics,outcome:m.outcome,elapsedMs:clock()-turn.start},turn.firstShownMs);
      turn = undefined;
      estimateDraft();
      if (chat.childElementCount>120) post("historyPage");
    } else if (m.type === "clear") {
      chat.replaceChildren();
      before=null;by("earlier").hidden=true;
      reply = undefined;
      turn = submittedAt = undefined;
      by("turnActivity").textContent = "";
      estimateDraft();
      for (const id of ["reportDialog","issueDialog"]) if (by(id).open) by(id).close();
      status.textContent = "";
      by("attachment").textContent = "";
      by("sessions").value = "";
      by("report").hidden = true;
      by("compact").hidden = true;
      by("showReport").hidden = true;
      by("previewIssue").hidden = true;
      by("openIssue").hidden = true;
      by("cost").textContent = "";
    } else if (m.type === "resumed") {
      for (const entry of m.history || []) row(entry.role === "user" ? "You" : "CodeFactory", entry.text);
      before=m.before;by("earlier").hidden=before==null;by("earlier").disabled=false;
      status.textContent = "Conversation selected. The next message will continue it.";
      by("sessions").value = m.sessionId;
      by("report").hidden = false;
    } else if (m.type === "historyPage") {
      // The next prompt may already be visible while the previous turn's
      // automatic refresh is in flight. Its completion requests a fresh page.
      if (!m.prepend && locked) return;
      const height=chat.scrollHeight;
      if (!m.prepend) chat.replaceChildren();
      for (const entry of m.prepend?[...m.entries].reverse():m.entries)
        row(entry.role==="user"?"You":"CodeFactory",entry.text,m.prepend);
      if(m.prepend) chat.scrollTop+=chat.scrollHeight-height;
      before=m.before;by("earlier").hidden=before==null;by("earlier").disabled=false;
    } else if (m.type === "cost") {
      by("cost").textContent = "Conversation cost: " + m.cost.display;
    } else if (m.type === "reported") {
      status.textContent = "Saved local report: " + m.path;
      by("showReport").hidden = false;
      by("previewIssue").hidden = false;
      by("openIssue").hidden = true;
    } else if (m.type === "issuePreview") {
      by("issueTitle").value = m.title;
      by("issueBody").value = m.body;
      by("issueDestination").textContent = "Repository: " + m.repository;
      by("issueDialog").showModal();
    } else if (m.type === "issuePublished") {
      status.textContent = m.url;
      by("openIssue").hidden = false;
      by("previewIssue").hidden = true;
    } else if (m.type === "attachmentRetry") {
      if (!prompt.value) {prompt.value=m.prompt;prompt.oninput();}
    } else if (m.type === "attached") by("attachment").textContent = m.name;
    else if (m.type === "error") {
      if (!m.background) {
        finishReply();
        lock(false);
      }
      status.textContent = m.message;
    }
  };
  if (editor) window.addEventListener("message", (e) => receive(e.data));
  else transport.onMessage(receive);
  for (const id of [
    "setup",
    "new",
    "attach",
    "chooseWorkspace",
    "cancel",
    "showReport",
    "previewIssue",
    "openIssue",
  ])
    by(id).onclick = () => post(id);
  by("issueDialog").oncancel = () => post("cancelIssue");
  by("cancelIssue").onclick = () => {
    by("issueDialog").close();
    post("cancelIssue");
  };
  by("publishIssue").onclick = () => {
    by("issueDialog").close();
    post("publishIssue", { confirmed: true });
  };
  by("report").onclick = () => {
    by("reportForm").reset();
    by("reportDialog").showModal();
    by("description").focus();
  };
  by("dismissReport").onclick = () => by("reportDialog").close();
  by("reportForm").onsubmit = (e) => {
    e.preventDefault();
    const description = by("description").value.trim();
    if (!description) return;
    post("report", { description, includeTranscript: by("includeTranscript").checked });
    by("reportDialog").close();
  };
  by("sessions").onchange = (e) => {
    if (e.target.value) post("resume", { sessionId: e.target.value });
  };
  prompt.oninput = () => {
    estimateDraft();
    if (!draftKey) return;
    if (editor) editor.setState({ ...editor.getState(), [draftKey]: prompt.value });
    else (transport.secondary ? sessionStorage : localStorage).setItem("codefactory.draft." + draftKey, prompt.value);
  };
  prompt.form.onsubmit = (e) => {
    e.preventDefault();
    const text = prompt.value.trim();
    if (!text || locked) return;
    submittedAt = clock();
    row("You", text);
    prompt.value = "";
    prompt.oninput();
    lock(true);
    post("run", { prompt: text, model: by("models").value, profile: by("presets").value });
  };
  post("ready");
})();

function workflowUI(by,post) {
  let notes=[];
  const open=id=>{if(!by(id).open) by(id).showModal();};
  const click=(id,fn)=>{by(id).onclick=fn;};
  const selectedNote=()=>notes.find(entry=>entry.id===by("memoryList").value);
  const resetNote=()=>{
    const note=selectedNote();
    by("memoryText").value=note?.text || "";
    by("memoryScope").value=note?.scope || "user";
    by("memoryScope").disabled=!!note;
    by("memoryRemove").disabled=!note;
  };
  by("mode").onchange=()=>post("setMode",{mode:by("mode").value});
  for (const id of ["memory","compact","importChat"]) click(id,()=>post(id));
  const treeActions=["treeUse","treeApply","treeRemove","treePublish"];
  click("trees",()=>{
    by("treeList").replaceChildren();
    for (const id of treeActions) by(id).disabled=true;
    by("treesDialog").querySelector("[role=status]").textContent="Loading worktrees…";
    open("treesDialog");
    post("trees");
  });
  function loadRules() {
    by("ruleSources").replaceChildren();
    by("rulesDialog").querySelector("[role=status]").textContent="Loading instructions…";
    post("rules",{path:by("rulesPath").value.trim()});
  }
  click("rules",()=>{
    by("rulesPath").value="";
    open("rulesDialog");
    loadRules();
  });
  click("lookupRules",loadRules);
  click("closeRules",()=>by("rulesDialog").close());
  click("executePlan",()=>post("executePlan",{model:by("models").value,profile:by("presets").value}));
  click("showPlan",()=>post("readPlan"));
  click("editPlan",()=>{
    by("planEdit").value=by("planText").textContent;
    by("planEdit").hidden=by("savePlan").hidden=false;
    by("planText").hidden=by("editPlan").hidden=true;
    by("planEdit").focus();
  });
  click("savePlan",()=>post("savePlan",{text:by("planEdit").value,previousText:by("planText").textContent}));
  click("closePlan",()=>by("planDialog").close());
  click("closeMemory",()=>by("memoryDialog").close());
  click("closeTrees",()=>by("treesDialog").close());
  by("memoryList").onchange=resetNote;
  by("memoryEnabled").onchange=()=>post("memorySetting",{enabled:by("memoryEnabled").checked});
  for (const id of ["memorySave","memoryRemove"]) click(id,()=>post(id,{
    id:selectedNote()?.id,previousText:selectedNote()?.text,text:by("memoryText").value,scope:by("memoryScope").value}));
  for (const id of ["treeCreate","treeUse","treePrimary","treeApply","treeRemove","treePublish"])
    click(id,()=>post(id,{id:by("treeList").value,title:by("treeTitle").value,baseRef:by("treeBase").value.trim()}));
  click("importChoice",()=>{const task=by("importList").value;by("importDialog").close();post("importChoice",{task,speaker:by("importSpeaker").value});});
  click("cancelImport",()=>by("importDialog").close());
  return m=>{
    if (m.type==="workflowState") {
      by("mode").value=m.state.mode;
      by("showPlan").hidden=by("executePlan").hidden=!m.state.planPath;
      by("workflowState").textContent=[m.tree,m.state.compactionCount ? "Compactions: "+m.state.compactionCount : ""].filter(Boolean).join(" · ");
    } else if (m.type==="ruleSources") {
      if (!by("rulesDialog").open) return;
      by("ruleSources").replaceChildren(...m.sources.map(source=>{
        const item=document.createElement("li");
        item.textContent=source.path+" · "+(source.kind==="user"?"Personal":source.scope==="."?"Workspace root":source.scope);
        return item;
      }));
      by("rulesDialog").querySelector("[role=status]").textContent=m.truncated?"Instruction budget reached.":m.sources.length?"":"No instructions apply to this path.";
    } else if (m.type==="plan") {
      by("planText").textContent=m.text;
      by("planEdit").hidden=by("savePlan").hidden=true;
      by("planText").hidden=by("editPlan").hidden=false;
      by("planDialog").querySelector("[role=status]").textContent="";
      open("planDialog");
    }
    else if (m.type==="memories") {
      notes=m.entries;
      by("memoryList").replaceChildren(new Option("New note",""),...notes.map(n=>new Option(n.scope+" · "+n.text.slice(0,80),n.id)));
      by("memoryEnabled").checked=m.settings.enabled;
      resetNote();open("memoryDialog");by("memoryDialog").querySelector("[role=status]").textContent="";
    } else if (m.type==="worktrees") {
      if (!by("treesDialog").open) return;
      by("treeList").replaceChildren(...m.items.map(item=>new Option(item.branch,item.id)));
      if (m.active) by("treeList").value=m.active;
      for (const id of treeActions) by(id).disabled=!m.items.length;
      by("treesDialog").querySelector("[role=status]").textContent=m.notice||"";
    } else if (m.type==="importChoices") {
      by("importList").replaceChildren(...m.choices.map(item=>new Option(item.title,item.id)));
      by("speakerLabel").hidden=!m.possibleSpeakers.length;
      by("importSpeaker").replaceChildren(...m.possibleSpeakers.map(name=>new Option(name,name)));
      open("importDialog");
    } else if (m.type==="notice") by("status").textContent=m.text;
    else if (m.type==="error") {
      const output=document.querySelector("dialog[open] [role=status]");
      if (output) output.textContent=m.message;
    }
  };
}
