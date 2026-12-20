(() => {
  const editor = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;
  const transport = editor || window.codefactory;
  const by = (id) => document.getElementById(id);
  const post = (type, rest = {}) => transport.postMessage({ type, ...rest });
  const workflow = workflowUI(by,post);
  const plans = planControls(by,post,readDraft,saveDraft);
  const context = attachmentControls(by,post);
  const actions = conversationActions(by,post);
  const suggestions = suggestionControls(by,post);
  const models = modelPicker(by, post, () => { updateSend(); estimateDraft(); });
  const permissions = actPermissionControls(by, post);
  const mcpSettings = mcpServerControls(by, post, estimateDraft);
  const routerSettings = routerSettingsControls(by, post, estimateDraft);
  let before;
  by("earlier").onclick=()=>{by("earlier").disabled=true;post("historyPage",{before});};
  const prompt = by("prompt"),
    chat = by("chat"),
    status = by("status");
  const transcript = !editor && window.createDesktopTranscript?.(chat);
  let runningKey, activeSide = false, savedSession = false, held = true, waiting = [], replyHasText = false;
  by("sideQuestion").onchange = () => estimateDraft();
  function writeWaiting() {
    if (draftKey) saveDraft(draftKey+".pending",waiting.length ? JSON.stringify(waiting) : "");
    drawWaiting();
  }
  function drawWaiting() {
    by("sideLabel").hidden = !savedSession || locked;
    by("steerTurn").hidden = !runningKey || activeSide;
    by("queueTurn").hidden = !runningKey;
    by("queueTurn").disabled = by("steerTurn").disabled = !prompt.value.trim() || waiting.length >= 20;
    const list = by("pendingTurns");
    list.hidden = !waiting.length;
    list.replaceChildren(...waiting.map((item,index) => {
      const li = document.createElement("li"), label = document.createElement("span");
      const liveSteer = item.kind==="steer" && !!runningKey && item.turnKey===runningKey;
      const state = liveSteer ? "Steering pending" : held ? "Held" : "Queued";
      label.textContent = state + " · " + item.text.slice(0,120);
      label.title = item.text;
      li.append(label);
      function action(text,click) {
        const button = document.createElement("button");
        button.type = "button"; button.textContent = text; button.onclick = click; li.append(button);
      }
      if (!locked && index===0) action("Send next",() => startNext(true));
      if (!liveSteer) action("Remove",() => { waiting = waiting.filter(other => other.id!==item.id); writeWaiting(); });
      return li;
    }));
  }
  function enqueueInput(kind) {
    const text = prompt.value.trim();
    if (!runningKey || !text || waiting.length>=20 || kind==="steer" && activeSide) return;
    const item = {id:crypto.randomUUID(),kind,text,turnKey:runningKey};
    waiting.push(item);
    if (waiting.length===1) held = false;
    writeWaiting();
    if (kind==="steer") post("steer",{conversationKey:runningKey,id:item.id,text});
    prompt.value = ""; prompt.oninput();
  }
  by("steerTurn").onclick = () => enqueueInput("steer");
  by("queueTurn").onclick = () => enqueueInput("queue");
  function startNext(explicit) {
    if (locked || !waiting.length || !explicit && held) return;
    const item = waiting[0];
    if (!explicit && item.kind==="steer") return;
    if (submit(item.text,false,{queued:true})) {
      waiting.shift();
      held = false;
      writeWaiting();
    }
  }
  let historyGap;
  function focusSearchHit(index,gapBefore,sessionId) {
    const target = chat.querySelector('article[data-message-index="'+index+'"]');
    if (!target) return;
    if (gapBefore != null) {
      historyGap = document.createElement("button");
      historyGap.type = "button";
      historyGap.className = "history-gap";
      historyGap.textContent = "Load messages between these turns";
      historyGap.dataset.before = gapBefore;
      historyGap.onclick = () => {
        if (historyGap.getAttribute("aria-busy") === "true") return;
        historyGap.setAttribute("aria-busy","true");
        post("historyPage",{before:Number(historyGap.dataset.before),gapAfter:index});
      };
      target.after(historyGap);
    }
    target.dispatchEvent(new CustomEvent("focus-search-result",{bubbles:true,detail:{sessionId,index}}));
  }
  let reply,
    draftKey,
    locked = false;
  let setupIncomplete = !editor && !!by("setupActions");
  let imageRoutes, imageNames = [], hasMissingAttachments = false;
  const imagePastePending = editor ? undefined : window.createImagePaste?.(by,updateSend);
  function incompatibleImages() {
    if (!imageNames.length || !imageRoutes) return false;
    const model = by("models").value;
    return model ? !imageRoutes.models.includes(model) : !imageRoutes.profiles.includes(by("presets").value);
  }
  function updateSend() {
    drawWaiting();
    suggestions.updateButtons(locked || setupIncomplete);
    const incompatible = incompatibleImages();
    const warning = by("imageCompatibility");
    if (warning) {
      warning.hidden = !incompatible;
      if (incompatible) {
        by("imageCompatibilityHint").textContent = imageRoutes.models.length
          ? (by("models").value ? "This model" : "This routing profile") + " cannot accept images."
          : "This provider profile has no image-capable model. Change the provider profile in Settings or remove the images.";
        by("chooseImageModel").hidden = !imageRoutes.models.length;
      }
    }
    by("send").disabled = locked || setupIncomplete || !!imagePastePending?.() || incompatible ||
      hasMissingAttachments || (imageNames.length > 0 && !imageRoutes);
  }
  const retryButton=by("editRetry"), retryFallback=retryButton.parentElement;
  let failedMessage="", failedIndex="", failedSide=false, outgoingRow;
  function placeRetry() {
    let target=failedMessage && outgoingRow?.isConnected ? outgoingRow : null;
    if (!target && failedMessage && /^\d+$/.test(failedIndex)) {
      target=chat.querySelector('article[data-message-index="'+failedIndex+'"]');
    }
    const parent=target || retryFallback;
    if (parent && retryButton.parentElement!==parent) parent.append(retryButton);
    retryButton.hidden=!failedMessage;
  }
  function readDraft(key) {
    if (editor) return editor.getState()?.[key] || "";
    const storage=transport.secondary ? sessionStorage : localStorage;
    return storage.getItem("codefactory.draft."+key) || "";
  }
  function saveDraft(key,text) {
    if (!key) return;
    if (editor) {
      const state={...editor.getState()};
      if (text) state[key]=text;
      else delete state[key];
      editor.setState(state);
    } else {
      const storage=transport.secondary ? sessionStorage : localStorage;
      if (text) storage.setItem("codefactory.draft."+key,text);
      else storage.removeItem("codefactory.draft."+key);
    }
  }
  function selectDraft(location) {
    if (draftKey===location.draftKey) return placeRetry();
    // Older versions saved a single draft per workspace. Give it to the
    // unsent conversation once, since its original session is unknown.
    const newKey=location.workspaceKey+".new";
    const legacy=readDraft(location.workspaceKey);
    if (legacy && !readDraft(newKey)) saveDraft(newKey,legacy);
    if (legacy) saveDraft(location.workspaceKey,"");
    if (draftKey && location.firstWorkspace && !readDraft(location.draftKey)) {
      saveDraft(location.draftKey,prompt.value);
      saveDraft(draftKey,"");
      post("adoptSetupAttachments",{draftKey:location.draftKey});
    }
    if (draftKey && location.adoptFrom===draftKey) {
      saveDraft(location.draftKey,prompt.value);
      saveDraft(draftKey,"");
      saveDraft(location.draftKey+".failed",failedMessage);
      saveDraft(location.draftKey+".failedSide",failedSide ? "1" : "");
      saveDraft(draftKey+".failedSide","");
      saveDraft(draftKey+".failed","");
      saveDraft(location.draftKey+".failedIndex",failedIndex);
      saveDraft(draftKey+".failedIndex","");
    } else {
      prompt.value=readDraft(location.draftKey);
      failedMessage=readDraft(location.draftKey+".failed");
      failedSide=readDraft(location.draftKey+".failedSide")==="1";
      failedIndex=readDraft(location.draftKey+".failedIndex");
    }
    if (location.adoptFrom === draftKey && waiting.length) {
      saveDraft(draftKey+".pending","");
      saveDraft(location.draftKey+".pending",JSON.stringify(waiting));
    } else {
      try { waiting=JSON.parse(readDraft(location.draftKey+".pending") || "[]"); } catch { waiting=[]; }
      if (!Array.isArray(waiting)) waiting=[];
      held=true;
    }
    draftKey=location.draftKey;
    drawWaiting();
    placeRetry();
  }
  const jumpLatest = by("jumpLatest");
  const awayFromLatest = () => chat.scrollHeight - chat.clientHeight - chat.scrollTop > 32;
  const showLatest = () => {
    chat.scrollTop = chat.scrollHeight;
    jumpLatest.hidden = true;
  };
  chat.onscroll = () => { jumpLatest.hidden = !awayFromLatest(); };
  jumpLatest.onclick = () => {
    showLatest();
    chat.focus({preventScroll:true});
  };
  let estimateTimer, ticket = 0, submittedAt, turn;
  const clock = () => performance.now();
  function estimateDraft() {
    const current = ++ticket;
    if (estimateTimer) clearTimeout(estimateTimer);
    by("contextEstimate").textContent = "";
    if (locked || !draftKey || hasMissingAttachments || (!prompt.value.trim() && !imageNames.length)) return;
    estimateTimer = setTimeout(() => post("estimateContext",{ticket:current,prompt:prompt.value,sideQuestion:by("sideQuestion").checked,
      model:by("models").value,profile:by("presets").value}),300);
  }
  by("presets").onchange = () => { updateSend(); estimateDraft(); };
  function showMetrics(metrics, firstShownMs) {
    const seconds = ms => (ms/1000).toFixed(2)+" s";
    const outcome = {complete:"Completed",failed:"Failed",cancelled:"Cancelled"}[metrics.outcome];
    const first = firstShownMs != null ? "first text shown in "+seconds(firstShownMs)
      : metrics.firstTextMs != null ? "first output in "+seconds(metrics.firstTextMs) : "";
    by("turnActivity").textContent = [outcome,metrics.model,seconds(metrics.elapsedMs)+" total",first,
      metrics.toolCalls+" tool call"+(metrics.toolCalls===1?"":"s")].filter(Boolean).join(" · ");
  }
  function showPhase(event) {
    const tools = {search_workspace:"Searching files",web_search:"Searching the web",read_file:"Reading a file",
      write_file:"Writing a file",replace_text:"Editing a file",run_command:"Running a command",
      editor_context:"Checking editor context",recall_memory:"Reading memory",save_memory:"Saving memory"};
    const labels = {preparing:"Preparing context",classification:"Choosing a model",compaction:"Compacting context",
      approval:"Waiting for approval",generation:event.retry?"Retrying with the model":"Generating an answer",
      tool:tools[event.tool] || "Running a tool"};
    by("turnActivity").textContent = [event.model,labels[event.phase]].filter(Boolean).join(" · ");
  }
  function row(label, text, prepend=false,index,work,sideQuestion=false) {
    if (transcript) {
      const result = transcript.row(label, text, prepend, index, work);
      if (sideQuestion) (prepend ? chat.firstElementChild : chat.lastElementChild)?.querySelector(".turn-author")?.append(" · Side question");
      return result;
    }
    const article = document.createElement("article");
    if (Number.isSafeInteger(index)) article.dataset.messageIndex=String(index);
    const title = document.createElement("b");
    title.textContent = label + (sideQuestion ? " · Side question" : "");
    const body = document.createElement(label === "You" ? "span" : "div");
    let renderer;
    if (label === "You") body.textContent = text || "";
    else {
      body.className = "reply-markdown";
      renderer = markdownReply(body);
      if (text) renderer.append(text, true);
    }
    article.append(title, body);
    if (prepend) chat.prepend(article);
    else chat.append(article);
    return renderer;
  }
  function finishReply(work, index) {
    if (!reply) return;
    const follow = !awayFromLatest();
    if (transcript) reply.finish(work,index);
    else reply.append("", true);
    reply = undefined;
    if (follow) showLatest();
  }
  function lock(value) {
    locked = value;
    if (historyGap) historyGap.disabled = value;
    for (const id of [
      "setup",
      "new",
      "attach",
      "attachImage","attachSelection","editorContext",
      "presets",
      "models","actPermissions",
      "sessions",
      "chooseWorkspace",
      "send","editRetry",
      "report",
      "mode","memory","trees","importChat","compact","executePlan","showPlan","rules","restart","earlier",
    ])
      by(id).disabled = value;
    (by("attachmentChips") || by("reviewAttachments")).disabled = value;
    by("cancel").disabled = !value;
    updateSend();
  }
  const receive = (m) => {
    if (!m || typeof m !== "object") return;
    if (routerSettings(m) || mcpSettings(m) || plans(m)) return;
    workflow(m);
    permissions(m);
    context(m);
    actions(m);
    suggestions.receive(m);
    models(m);
    if (!editor && (m.type === "attached" || m.type === "clear")) {
      if (m.type === "clear") imageRoutes = undefined;
      const items = m.items || [];
      imageNames = items.filter(item => item.kind === "image").map(item => item.name);
      hasMissingAttachments = items.some(item => item.kind === "missing");
      updateSend();
    }
    if (["workflowState","attached","memories"].includes(m.type)) estimateDraft();
    if (m.type === "contextEstimate" && m.ticket===ticket && !locked) {
      const estimate = by("contextEstimate");
      estimate.textContent = m.unavailable ? "Context estimate unavailable" :
        m.estimatedTokens.toLocaleString()+" estimated input tokens"+(m.overBudget?" · exceeds available model context":"");
      estimate.title = m.unavailable ? "" : "Includes "+m.toolTokens+" tool-definition tokens and "+m.imageTokens+" image tokens.";
    }
    if (m.type === "workflowState" && !locked && m.state?.lastTurn) showMetrics(m.state.lastTurn);
    if (m.type === "desktopSetup" && !editor) {
      setupIncomplete = !m.profileName || !m.workspace;
      updateSend();
    } else if (m.type === "ready") {
      savedSession = !!m.sessionId;
      const preset = by("presets").value;
      by("presets").replaceChildren(new Option("Default routing profile", ""));
      for (const id of m.presets) by("presets").add(new Option(id, id));
      if (m.presets.includes(preset)) by("presets").value = preset;
      imageRoutes = m.imageRoutes;
      updateSend();
      by("sessions").replaceChildren(new Option("Conversations", ""));
      for (const s of m.sessions) by("sessions").add(new Option(s.title || s.sessionId, s.sessionId));
      if (m.sessionId) by("sessions").value = m.sessionId;
      by("report").hidden = !m.sessionId;
      by("compact").hidden = !m.sessionId;
      estimateDraft();
    } else if (m.type === "location") {
      by("location").textContent = m.workspace;
      selectDraft(m);
      updateSend();
    } else if (m.type === "running") {
      runningKey = m.conversationKey;
      activeSide = m.sideQuestion === true;
      replyHasText = false;
      lock(true);
      estimateDraft();
      turn = {start:submittedAt ?? clock(),toolCalls:0};
      submittedAt = undefined;
      const follow = !awayFromLatest();
      reply = row("CodeFactory", "",false,undefined,undefined,activeSide);
      if (follow) showLatest();
      status.textContent = "";
      showPhase({phase:"preparing"});
    } else if (m.type === "turnActivity" && turn) {
      turn.model = m.model;
      turn.toolCalls = m.toolCalls;
      showPhase(m);
    } else if (m.type === "steeringReceived" && runningKey===m.conversationKey) {
      if (replyHasText) finishReply();
      else chat.lastElementChild?.remove();
      for (const item of m.items) {
        waiting = waiting.filter(other => other.id!==item.id);
        row("You",item.text);
      }
      reply = row("CodeFactory","");
      replyHasText = false;
      writeWaiting();
    } else if (m.type === "runSettled" && runningKey===m.conversationKey) {
      runningKey = undefined;
      if (m.outcome !== "complete" || waiting.some(item => item.kind==="steer")) held = true;
      for (const item of waiting) item.kind = "queue";
      writeWaiting();
      startNext(false);
    } else if (m.type === "delta") {
      if (m.text) replyHasText = true;
      const follow = !awayFromLatest();
      reply?.append(m.text);
      if (follow) showLatest();
      if (turn && m.text) turn.firstShownMs ??= clock()-turn.start;
    } else if (m.type === "finished") {
      finishReply(m.work,m.replyIndex);
      lock(false);
      status.textContent = "";
      if (turn) showMetrics({...turn,...m.metrics,outcome:m.outcome,elapsedMs:clock()-turn.start},turn.firstShownMs);
      turn = undefined;
      estimateDraft();
      if (chat.childElementCount>120) post("historyPage");
    } else if (m.type === "clear") {
      runningKey=undefined; savedSession=false; by("sideQuestion").checked=false;
      outgoingRow=undefined;
      if (retryFallback && retryButton.parentElement!==retryFallback) retryFallback.append(retryButton);
      retryButton.hidden=true;
      chat.replaceChildren();
      historyGap = undefined;
      jumpLatest.hidden = true;
      before=null;by("earlier").hidden=true;
      reply = undefined;
      turn = submittedAt = undefined;
      by("turnActivity").textContent = "";
      estimateDraft();
      for (const id of ["reportDialog","issueDialog","retryDialog"]) if (by(id).open) by(id).close();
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
      for (const entry of m.history || []) row(entry.role === "user" ? "You" : "CodeFactory", entry.text,false,entry.index,entry.work,entry.sideQuestion);
      showLatest();
      before=m.before;by("earlier").hidden=before==null;by("earlier").disabled=false;
      status.textContent = "Conversation selected. The next message will continue it.";
      if (Number.isSafeInteger(m.focusIndex)) focusSearchHit(m.focusIndex,m.gapBefore,m.sessionId);
      by("sessions").value = m.sessionId;
      by("report").hidden = false;
    } else if (m.type === "historyPage") {
      if (m.gapAfter != null) {
        if (!historyGap?.isConnected) return;
        const next = historyGap.nextSibling;
        for (const entry of m.entries) {
          if (entry.index <= m.gapAfter) continue;
          row(entry.role==="user"?"You":"CodeFactory",entry.text,false,entry.index,entry.work,entry.sideQuestion);
          chat.insertBefore(chat.lastElementChild,next);
        }
        if (m.before == null || m.before <= m.gapAfter+1) {
          if (document.activeElement === historyGap) historyGap.previousElementSibling?.focus({preventScroll:true});
          historyGap.remove();
          historyGap = undefined;
        } else {
          historyGap.dataset.before = m.before;
          historyGap.removeAttribute("aria-busy");
        }
        placeRetry();
        return;
      }
      // The next prompt may already be visible while the previous turn's
      // automatic refresh is in flight. Its completion requests a fresh page.
      if (!m.prepend && (locked || awayFromLatest())) return;
      const height=chat.scrollHeight;
      const previousTop=chat.scrollTop;
      const retryFocused=document.activeElement===retryButton;
      if (!m.prepend) chat.replaceChildren();
      for (const entry of m.prepend?[...m.entries].reverse():m.entries)
        row(entry.role==="user"?"You":"CodeFactory",entry.text,m.prepend,entry.index,entry.work,entry.sideQuestion);
      placeRetry();
      if (retryFocused) retryButton.focus({preventScroll:true});
      if (m.prepend) chat.scrollTop = previousTop + chat.scrollHeight - height;
      else showLatest();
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
    } else if (m.type === "sendFailed") {
      failedSide=m.sideQuestion===true;
      failedMessage=m.prompt;
      failedIndex=Number.isSafeInteger(m.index) ? String(m.index) : "";
      if (draftKey) {
        saveDraft(draftKey+".failed",failedMessage);
        saveDraft(draftKey+".failedSide",failedSide ? "1" : "");
        saveDraft(draftKey+".failedIndex",failedIndex);
      }
      placeRetry();
      if (!prompt.value) {prompt.value=m.prompt;by("sideQuestion").checked=failedSide;prompt.oninput();}
    } else if (m.type === "error") {
      if (!m.background) {
        historyGap?.removeAttribute("aria-busy");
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
    suggestions.invalidate();
    updateSend();
    saveDraft(draftKey,prompt.value);
    estimateDraft();
  };
  function submit(text,clearComposer,{queued=false}={}) {
    if ((!text && !imageNames.length) || (queued ? locked || setupIncomplete : by("send").disabled)) return false;
    const sideQuestion = !queued && savedSession && by("sideQuestion").checked;
    if (sideQuestion) by("sideQuestion").checked=false;
    submittedAt = clock();
    row("You", text || imageNames.map(name => "Image: "+name).join("\n"),false,undefined,undefined,sideQuestion);
    outgoingRow=chat.lastElementChild;
    showLatest();
    failedMessage="";
    failedIndex="";
    failedSide=false;
    if (draftKey) {
      saveDraft(draftKey+".failed","");
      saveDraft(draftKey+".failedSide","");
      saveDraft(draftKey+".failedIndex","");
    }
    placeRetry();
    if (clearComposer) {
      prompt.value="";
      prompt.oninput();
    }
    lock(true);
    post("run", { prompt: text, model: by("models").value, profile: by("presets").value,...(sideQuestion && {sideQuestion}),...(queued && {queued}) });
    return true;
  }
  prompt.form.onsubmit = (e) => {
    e.preventDefault();
    submit(prompt.value.trim(),true);
  };
  by("editRetry").onclick=()=>{
    if (!failedMessage || locked) return;
    if (prompt.value && prompt.value!==failedMessage) {
      by("retryText").value=failedMessage;
      by("retryDialog").showModal();
      by("retryText").focus();
    } else {
      prompt.value=failedMessage;
      by("sideQuestion").checked=failedSide;
      prompt.oninput();
      prompt.focus();
    }
  };
  by("closeRetry").onclick=()=>by("retryDialog").close();
  by("sendRetry").onclick=()=>{
    const text=by("retryText").value.trim();
    if (!text) return by("retryText").focus();
    by("retryDialog").close();
    by("sideQuestion").checked=failedSide;
    submit(text,false);
    prompt.focus();
  };
  post("ready");
})();

function workflowUI(by,post) {
  const memory=memoryControls(by,post);
  const open=id=>{if(!by(id).open) by(id).showModal();};
  const click=(id,fn)=>{by(id).onclick=fn;};
  by("mode").onchange=()=>post("setMode",{mode:by("mode").value});
  for (const id of ["compact","importChat"]) click(id,()=>post(id));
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
  click("closeTrees",()=>by("treesDialog").close());
  for (const id of ["treeCreate","treeUse","treePrimary","treeApply","treeRemove","treePublish"])
    click(id,()=>post(id,{id:by("treeList").value,title:by("treeTitle").value,baseRef:by("treeBase").value.trim()}));
  click("importChoice",()=>{const task=by("importList").value;by("importDialog").close();post("importChoice",{task,speaker:by("importSpeaker").value});});
  click("cancelImport",()=>by("importDialog").close());
  return m=>{
    if (memory(m)) return;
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
