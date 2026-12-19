function conversationActions(by,post) {
  const click=(id,fn)=>{by(id).onclick=fn;};
  const menu = by("conversationActions");
  if (menu) menu.onclick = event => {
    if (event.target.closest("button")) menu.hidePopover();
  };
  const say=(dialog,text)=>{by(dialog).querySelector("[role=status]").textContent=text;};
  const draft=text=>{by("prompt").value=text; by("prompt").oninput(); by("prompt").focus();};
  const dialogs=["jobsDialog","restartDialog","suggestDialog","mailDialog"];
  let review, suggestion, jobTimer, mailCursor, running=false, jobTicket=0, jobPending=false;
  for (const [button,dialog] of [["closeJobs","jobsDialog"],["closeRestart","restartDialog"],
    ["closeSuggestion","suggestDialog"],["closeMail","mailDialog"]]) click(button,()=>by(dialog).close());
  click("parallel",()=>post("parallel"));
  function preview() {
    review=undefined;
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    by("restoreDiff").textContent="";
    if (by("restartTurn").value) post("previewRestart",{turn:Number(by("restartTurn").value)});
  }
  click("restart",()=>{
    by("restartTurn").replaceChildren();
    preview(); say("restartDialog","Loading messages…"); by("restartDialog").showModal(); post("restartPoints");
  });
  by("restartTurn").onchange=preview;
  for (const [id,restore] of [["forkKeep",false],["forkRestore",true]]) click(id,()=>{
    if (!review) return;
    by("forkKeep").disabled=by("forkRestore").disabled=true;
    post("fork",{turn:review.turn,restore,revision:review.revision});
  });
  click("suggest",()=>{
    suggestion=undefined;
    by("suggestionText").textContent="";
    by("useSuggestion").disabled=true;
    by("suggestDialog").showModal();
    say("suggestDialog","Preparing a suggestion…");
    post("suggest",{draft:by("prompt").value,model:by("models").value,profile:by("presets").value});
  });
  click("useSuggestion",()=>{
    if (!suggestion) return;
    if (by("prompt").value!==suggestion.draft) {say("suggestDialog","Your draft changed. Request a fresh suggestion.");return;}
    by("suggestDialog").close(); draft(suggestion.text);
  });
  function jobControls(pending) {
    jobPending=pending;
    by("jobRefresh").disabled=by("jobList").disabled=pending;
    by("jobStart").disabled=running||pending;
    by("jobCancel").disabled=pending||!["running","starting"].includes(by("jobState").textContent);
  }
  function requestJobs() {
    if (!jobPending && by("jobsDialog").open) post("jobList",{ticket:++jobTicket,id:by("jobList").value});
  }
  click("jobs",()=>{
    jobControls(false);by("jobsDialog").showModal(); say("jobsDialog","Loading jobs…"); requestJobs();
  });
  by("jobsDialog").onclose=()=>clearTimeout(jobTimer);
  click("jobRefresh",requestJobs);
  by("jobList").onchange=requestJobs;
  click("jobStart",()=>{
    let args;
    try { args=JSON.parse(by("jobArgs").value||"[]"); }
    catch { say("jobsDialog","Enter arguments as a JSON array of strings.");return; }
    if (!Array.isArray(args)||args.some(arg=>typeof arg!=="string")) {say("jobsDialog","Enter arguments as a JSON array of strings.");return;}
    clearTimeout(jobTimer);
    jobControls(true); say("jobsDialog","Waiting for command review…");
    post("jobStart",{ticket:++jobTicket,command:by("jobCommand").value,args});
  });
  click("jobCancel",()=>{clearTimeout(jobTimer);jobControls(true);post("jobCancel",{ticket:++jobTicket,id:by("jobList").value});});
  click("mail",()=>{by("mailDialog").showModal();say("mailDialog","Loading messages…");post("inbox");});
  click("refreshMail",()=>post("inbox"));
  click("olderMail",()=>post("inbox",{before:mailCursor}));
  click("sendMail",()=>post("sendMessage",{to:by("recipient").value,text:by("mailText").value}));
  return m=>{
    if (m.type==="running" || m.type==="finished") {
      running=m.type==="running";by("jobStart").disabled=running||jobPending;
    } else if (m.type==="ready") {
      for (const id of ["restart","jobs","mail"]) by(id).hidden=!m.sessionId;
    } else if (m.type==="clear") {
      for (const dialog of dialogs) if (by(dialog).open) by(dialog).close();
      for (const id of ["restart","jobs","mail"]) by(id).hidden=true;
      by("mailText").value=""; review=suggestion=undefined;
    } else if (m.type==="restartPoints" && by("restartDialog").open) {
      by("restartTurn").replaceChildren(...m.points.map(p=>new Option(p.turn+". "+p.text.slice(0,120),String(p.turn))));
      say("restartDialog",m.points.length?"":"No earlier user messages.");preview();
    } else if (m.type==="restartReview" && by("restartDialog").open && Number(by("restartTurn").value)===m.turn) {
      review=m;
      by("restoreDiff").textContent=m.files.map(f=>[f.action+" "+f.path+(f.conflict?" (changed since edit)":""),f.diff].join("\n")).concat(m.unavailable).join("\n\n");
      say("restartDialog",m.files.length?"Review each file before restoring.":"No recorded file changes to restore.");
      by("forkKeep").disabled=false; by("forkRestore").disabled=!m.canRestore||!m.files.length;
    } else if (m.type==="restartDraft") {draft(m.prompt);}
    else if (m.type==="suggestion" && by("suggestDialog").open) {
      suggestion=m; by("suggestionText").textContent=m.text; by("useSuggestion").disabled=false; say("suggestDialog","");
    } else if (m.type==="jobs" && m.ticket===jobTicket && by("jobsDialog").open) {
      clearTimeout(jobTimer);
      by("jobList").replaceChildren(...m.items.map(item=>new Option(item.command+" · "+item.state+" · "+item.id.slice(0,8),item.id)));
      if (m.id) by("jobList").value=m.id;
      const item=m.items.find(j=>j.id===m.id);
      by("jobState").textContent=m.output?.state || item?.state || "";
      by("jobOutput").textContent=(m.output?.truncated?"[Earlier output omitted]\n":"")+(m.output?.output || "");
      jobControls(false);say("jobsDialog",m.items.length?"":"No background jobs.");
      if (m.items.some(j=>["running","starting"].includes(j.state))) jobTimer=setTimeout(requestJobs,1500);
    } else if (m.type==="inbox" && by("mailDialog").open) {
      const selected=by("recipient").value;
      by("recipient").replaceChildren(...m.recipients.map(s=>new Option((s.title||"Conversation")+" · "+s.sessionId.slice(0,8),s.sessionId)));
      if (m.recipients.some(s=>s.sessionId===selected)) by("recipient").value=selected;
      by("sendMail").disabled=!m.recipients.length;
      if (!m.older) by("inbox").replaceChildren();
      for (const note of m.messages) {
        const row=document.createElement("article");
        const from=m.recipients.find(s=>s.sessionId===note.from);
        const label=document.createElement("b");label.textContent=(from?.title||note.from)+" · "+note.sentAt;
        const body=document.createElement("span");body.textContent=note.text;
        row.append(label,body);by("inbox").append(row);
      }
      mailCursor=m.before;by("olderMail").hidden=!mailCursor;
      if (m.sent) by("mailText").value="";
      say("mailDialog",m.sent?"Message sent.":by("inbox").childElementCount?"":"No messages received.");
    } else if (m.type==="error") {
      if (m.ticket===jobTicket) jobControls(false);
      if (review && by("restartDialog").open) preview();
    }
  };
}
