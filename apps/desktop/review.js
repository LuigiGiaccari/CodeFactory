document.documentElement.dataset.theme = window.fileReview.initialTheme;
function showReplacement(comparison,content,selectHunk,selected = 0,revision = false) {
  const by = id => document.getElementById(id);
  const {before,after,changes = []} = comparison;
  const container = by("replacement-diff");
  let page = 0;
  const heading = revision ? "Previous proposal → Revised proposal" : "Changes";
  const pageSize = 100;
  const note = comparison.notice || (comparison.grouped ? "Large rewrite grouped as one change." :
    !changes.length ? (revision ? "The two proposals are identical." : "The proposed file is identical to the current file.") : "");
  const ending = text => text.endsWith("\r\n") ? "CRLF" : text.endsWith("\r") ? "CR" : text.endsWith("\n") ? "LF" : "";
  const endings = new Set((before || []).map(ending));
  for (const line of after || []) endings.add(ending(line));
  endings.delete("");
  function cell(parent,name,text) {
    const span = document.createElement("span");
    span.className = name;
    span.textContent = text;
    parent.append(span);
  }
  function row(parent,oldIndex,newIndex,kind,text) {
    const line = document.createElement("div");
    line.className = "diff-line " + kind;
    cell(line,"lineno",oldIndex == null ? "" : oldIndex+1);
    cell(line,"lineno",newIndex == null ? "" : newIndex+1);
    cell(line,"sign",kind === "removed" ? "−" : kind === "added" ? "+" : "");
    const code = document.createElement("code");
    const eol = ending(text);
    if (text.startsWith("\uFEFF")) cell(code,"line-annotation","BOM ");
    code.append(text.replace(/^\uFEFF/,"").replace(/(?:\r\n|\n|\r)$/,""));
    if (kind !== "context" && (!eol || endings.size > 1)) cell(code,"line-annotation",eol || "No final newline");
    line.append(code);
    parent.append(line);
  }
  function render() {
    const {oldStart,oldEnd,newStart,newEnd} = changes[selected];
    const preceding = Math.min(2,oldStart-(changes[selected-1]?.oldEnd ?? 0));
    const following = Math.min(2,(changes[selected+1]?.oldStart ?? before.length)-oldEnd);
    const removed = oldEnd-oldStart, added = newEnd-newStart;
    const total = preceding+removed+added+following;
    const fragment = document.createDocumentFragment();
    const header = document.createElement("div");
    header.className = "diff-line diff-labels";
    cell(header,"lineno","Old"); cell(header,"lineno","New");
    fragment.append(header);
    for (let i=page*pageSize;i<Math.min(total,(page+1)*pageSize);i++) {
      const offset = i-preceding;
      if (offset < 0) row(fragment,oldStart+offset,newStart+offset,"context",before[oldStart+offset]);
      else if (offset < removed) row(fragment,oldStart+offset,null,"removed",before[oldStart+offset]);
      else if (offset < removed+added) row(fragment,null,newStart+offset-removed,"added",after[newStart+offset-removed]);
      else {
        const tail = offset-removed-added;
        row(fragment,oldEnd+tail,newEnd+tail,"context",before[oldEnd+tail]);
      }
    }
    container.replaceChildren(fragment);
    container.scrollTop = container.scrollLeft = 0;
    by("change-position").textContent = "Change " + (selected+1) + " of " + changes.length;
    by("previous-change").disabled = selected === 0;
    by("next-change").disabled = selected === changes.length-1;
    by("diff-pages").hidden = total <= pageSize;
    by("page-position").textContent = "Rows " + (page*pageSize+1) + "–" + Math.min(total,(page+1)*pageSize) + " of " + total;
    by("previous-page").disabled = page === 0;
    by("next-page").disabled = (page+1)*pageSize >= total;
    selectHunk(selected);
  }
  by("replacement-review").hidden = false;
  by("contents").hidden = true;
  by("comparison-note").hidden = !note;
  by("comparison-note").textContent = note;
  by("change-navigation").hidden = container.hidden = !changes.length;
  by("diff-pages").hidden = true;
  by("change-view").hidden = false;
  by("complete-proposal").hidden = true;
  by("comparison-heading").textContent = heading;
  by("line-counts").textContent = "";
  by("line-counts").removeAttribute("aria-label");
  by("toggle-proposed").setAttribute("aria-pressed","false");
  by("toggle-proposed").textContent = revision ? "Full revised file" : "Full proposed file";
  by("complete-proposal").textContent = content;
  by("toggle-proposed").onclick = event => {
    const full = !by("change-view").hidden;
    by("change-view").hidden = full;
    by("complete-proposal").hidden = !full;
    by("comparison-heading").textContent = full ? "Proposed contents" : heading;
    event.currentTarget.setAttribute("aria-pressed",String(full));
    selectHunk(full ? null : selected);
  };
  if (!changes.length) return;
  const added = changes.reduce((n,hunk)=>n+hunk.newEnd-hunk.newStart,0);
  const removed = changes.reduce((n,hunk)=>n+hunk.oldEnd-hunk.oldStart,0);
  by("line-counts").textContent = "+" + added + "  −" + removed;
  by("line-counts").setAttribute("aria-label",added + " lines added, " + removed + " lines removed");
  by("previous-change").onclick = () => { selected--; page = 0; render(); };
  by("next-change").onclick = () => { selected++; page = 0; render(); };
  by("previous-page").onclick = () => { page--; render(); };
  by("next-page").onclick = () => { page++; render(); };
  render();
  return index => {
    if (by("change-view").hidden) by("toggle-proposed").click();
    selected = index; page = 0; render();
    container.focus();
  };
}

function revisionComparison(change,selectWorkspaceHunk) {
  const by = id => document.getElementById(id);
  const prior = change.previous, toggle = by("compare-previous");
  let workspaceIndex = 0, revisionIndex = 0, jump;
  function workspace(index) {
    if (index != null) workspaceIndex = index;
    selectWorkspaceHunk(index);
  }
  if (!prior) return workspace;
  toggle.hidden = false;
  by("previous-general").hidden = !prior.general;
  by("previous-general").textContent = prior.general;
  for (const comment of prior.comments) {
    const item = document.createElement("article");
    const header = document.createElement("div");
    header.className = "prior-comment-header";
    const location = document.createElement("span");
    location.textContent = "Previous lines " + comment.newLines;
    if (!comment.count) location.textContent = "Previous deletion · old lines " + comment.oldLines;
    const status = document.createElement("strong");
    status.textContent = comment.status + (comment.line && comment.last ? " · revised " +
      (comment.line === comment.last ? "line " + comment.line : "lines " + comment.line + "–" + comment.last) : "");
    header.append(location,status);
    if (comment.changeIndex != null && prior.diff.changes.length > 1) {
      const link = document.createElement("button");
      link.type = "button";
      link.textContent = "Show change " + (comment.changeIndex+1);
      link.onclick = () => jump(comment.changeIndex);
      header.append(link);
    }
    const text = document.createElement("p");
    text.textContent = comment.text;
    const code = document.createElement("code");
    code.textContent = comment.excerpt.split("\n").find(line => line.startsWith("+ ")) || comment.excerpt;
    item.append(header,text,code);
    by("previous-comments").append(item);
  }
  by("previous-file").ontoggle = event => {
    if (event.currentTarget.open) event.currentTarget.querySelector("pre").textContent = prior.content;
  };
  toggle.onclick = () => {
    const compare = toggle.getAttribute("aria-pressed") !== "true";
    toggle.setAttribute("aria-pressed",String(compare));
    toggle.textContent = compare ? "Back to workspace comparison" : "Compare with previous proposal";
    by("previous-feedback").hidden = by("previous-file").hidden = !compare;
    by("full-file").hidden = compare || !change.diff;
    if (compare) {
      selectWorkspaceHunk(null);
      jump = showReplacement(prior.diff,change.content,index => {
        if (index != null) revisionIndex = index;
      },revisionIndex,true);
    } else if (change.comparison) {
      showReplacement(change.comparison,change.content,workspace,workspaceIndex);
    } else {
      by("replacement-review").hidden = true;
      by("contents").hidden = false;
      workspace(0);
    }
  };
  return workspace;
}

function reviewComments(change) {
  const by = id => document.getElementById(id);
  const comments = new Map();
  const field = by("hunk-note"), action = by("comment-hunk"), editor = by("hunk-fields");
  const general = by("revision-note"), request = by("request-revision"), send = by("send-revision");
  const entries = () => [...comments.entries()].sort(([a],[b]) => a-b).map(([index,text]) => ({index,text:text.trim()}));
  let selected = null;
  function refresh() {
    const count = comments.size;
    by("comment-count").textContent = count ? count + (count === 1 ? " change comment" : " change comments") : "";
    action.disabled = count >= 8 && !comments.has(selected);
    action.textContent = action.disabled ? "8-comment limit reached" : "Comment on this change";
    send.disabled = !count && !general.value.trim();
    const summary = by("revision-summary");
    summary.hidden = !count;
    summary.replaceChildren();
    for (const {index,text} of entries()) {
      const item = document.createElement("li");
      item.textContent = "Change " + (index+1) + " · " + text;
      summary.append(item);
    }
  }
  function showEditor(open) {
    action.hidden = open;
    editor.hidden = !open;
  }
  function select(index) {
    const anchor = reviewHunk(change,index);
    by("hunk-feedback").hidden = !anchor;
    selected = index;
    if (!anchor) return;
    by("hunk-label").textContent = "Comment on this change · Old lines " + anchor.oldLines + " · New lines " + anchor.newLines;
    field.value = comments.get(index) || "";
    showEditor(comments.has(index));
    refresh();
  }
  action.onclick = () => { showEditor(true); field.focus(); };
  field.oninput = () => {
    if (field.value.trim()) comments.set(selected,field.value);
    else comments.delete(selected);
    refresh();
  };
  by("remove-hunk-note").onclick = () => {
    comments.delete(selected);
    select(selected);
    action.focus();
  };
  field.onkeydown = event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (!field.value.trim()) { showEditor(false); action.focus(); }
      else request.focus();
    }
  };
  function editFeedback(open) {
    by("revision-fields").hidden = !open;
    request.hidden = by("decline").hidden = by("accept").hidden = by("comment-count").hidden = open;
    (open ? general : request).focus();
  }
  request.hidden = false;
  request.onclick = () => editFeedback(true);
  by("cancel-revision").onclick = () => editFeedback(false);
  general.oninput = refresh;
  send.onclick = () => {
    if (!send.disabled) window.fileReview.requestChanges(general.value.trim(),entries());
  };
  return select;
}

window.fileReview.receive((change) => {
  const by = id => document.getElementById(id);
  const accept = by("accept");
  if (change.kind === "tool") {
    document.title = by("filename").textContent = change.title;
    by("tool-details").textContent = JSON.stringify(change.proposal,null,2);
    by("tool-details").hidden = false;
    accept.textContent = "Allow once";
  } else if (change.kind === "command") {
    document.title = "Review command";
    by("filename").textContent = "Run this command?";
    by("directory").textContent = change.workspace;
    by("executable").textContent = JSON.stringify(change.command);
    by("arguments").textContent = JSON.stringify(change.args, null, 2);
    by("command-review").hidden = false;
    accept.textContent = "Run once";
  } else {
    document.title = "Review file change";
    by("filename").textContent = change.path;
    by("file-operation").textContent = change.diff ? "Edit file" : change.exists ? "Replace entire file" : "Create file";
    const selectHunk = revisionComparison(change,reviewComments(change));
    selectHunk(0);
    if (change.comparison) {
      showReplacement(change.comparison,change.content,selectHunk);
    } else if (change.diff) {
      const contents = by("contents");
      for (const [index, line] of change.diff.split("\n").entries()) {
        const row = document.createElement("span");
        if (line.startsWith("+")) row.className = "diff-added";
        if (line.startsWith("-")) row.className = "diff-removed";
        row.textContent = line;
        if (index) contents.append("\n");
        contents.append(row);
      }
      by("full-file").hidden = false;
      by("proposed").textContent = change.content;
    } else {
      by("contents").textContent = change.content;
    }
    by("file-review").hidden = false;
    accept.textContent = "Apply change";
  }
  const decline = by("decline");
  decline.onclick = () => window.fileReview.decide(false);
  accept.onclick = () => window.fileReview.decide(true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (by("revision-fields").hidden) decline.click();
      else by("cancel-revision").click();
    }
  });
  document.querySelector("footer").hidden = false;
  decline.focus();
});
