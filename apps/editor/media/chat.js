(() => {
  const editor = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;
  const transport = editor || window.codefactory;
  const by = (id) => document.getElementById(id);
  const post = (type, rest = {}) => transport.postMessage({ type, ...rest });
  const prompt = by("prompt"),
    chat = by("chat"),
    status = by("status");
  let reply,
    draftKey,
    locked = false;
  function row(label, text) {
    const article = document.createElement("article");
    const title = document.createElement("b");
    title.textContent = label;
    const body = document.createElement("span");
    body.textContent = text || "";
    article.append(title, body);
    chat.append(article);
    chat.scrollTop = chat.scrollHeight;
    return body;
  }
  function lock(value) {
    locked = value;
    for (const id of [
      "setup",
      "new",
      "attach",
      "presets",
      "models",
      "sessions",
      "chooseWorkspace",
      "send",
      "report",
    ])
      by(id).disabled = value;
    by("cancel").disabled = !value;
  }
  const receive = (m) => {
    if (!m || typeof m !== "object") return;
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
    } else if (m.type === "location") {
      by("location").textContent = m.workspace;
      if (draftKey !== m.workspaceKey) {
        draftKey = m.workspaceKey;
        prompt.value = editor
          ? editor.getState()?.[draftKey] || ""
          : localStorage.getItem("codefactory.draft." + draftKey) || "";
      }
    } else if (m.type === "running") {
      lock(true);
      reply = row("CodeFactory", "");
      status.textContent = "Working…";
    } else if (m.type === "delta") {
      if (reply) reply.append(document.createTextNode(m.text));
      chat.scrollTop = chat.scrollHeight;
    } else if (m.type === "finished") {
      lock(false);
      status.textContent = "";
    } else if (m.type === "clear") {
      chat.replaceChildren();
      reply = undefined;
      for (const id of ["reportDialog","issueDialog"]) if (by(id).open) by(id).close();
      status.textContent = "";
      by("attachment").textContent = "";
      by("sessions").value = "";
      by("report").hidden = true;
      by("showReport").hidden = true;
      by("previewIssue").hidden = true;
      by("openIssue").hidden = true;
      by("cost").textContent = "";
    } else if (m.type === "resumed") {
      for (const entry of m.history || []) row(entry.role === "user" ? "You" : "CodeFactory", entry.text);
      status.textContent = "Conversation selected. The next message will continue it.";
      by("sessions").value = m.sessionId;
      by("report").hidden = false;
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
    } else if (m.type === "attached") by("attachment").textContent = m.name;
    else if (m.type === "error") {
      lock(false);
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
    if (!draftKey) return;
    if (editor) editor.setState({ ...editor.getState(), [draftKey]: prompt.value });
    else localStorage.setItem("codefactory.draft." + draftKey, prompt.value);
  };
  document.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const text = prompt.value.trim();
    if (!text || locked) return;
    row("You", text);
    prompt.value = "";
    prompt.oninput();
    lock(true);
    post("run", { prompt: text, model: by("models").value, profile: by("presets").value });
  };
  post("ready");
})();
