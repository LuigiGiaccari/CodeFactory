document.documentElement.dataset.theme = window.fileReview.initialTheme;
function showReplacement(comparison,content,selectHunk,selected = 0,revision = false,hasComment) {
  const by = id => document.getElementById(id);
  const {before,after,changes = []} = comparison;
  const container = by("replacement-diff");
  const picker = by("change-picker");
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
    picker.selectedIndex = selected;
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
  function showFull(full) {
    by("change-view").hidden = full;
    by("complete-proposal").hidden = !full;
    by("comparison-heading").textContent = full ? "Proposed contents" : heading;
    by("toggle-proposed").setAttribute("aria-pressed",String(full));
  }
  by("toggle-proposed").onclick = () => {
    const full = !by("change-view").hidden;
    showFull(full);
    selectHunk(full ? null : selected);
  };
  picker.replaceChildren();
  by("change-picker-label").hidden=changes.length<=1;
  if (!changes.length) return;
  if (changes.length>1) {
    for (const index of changes.keys()) {
      const {oldLines,newLines}=reviewHunk({comparison},index);
      const label="Change "+(index+1)+" · Old "+oldLines+" · New "+newLines;
      const option=new Option(label + (hasComment?.(index) ? " · Comment" : ""),String(index));
      option.dataset.label=label;
      picker.add(option);
    }
  }
  const added = changes.reduce((n,hunk)=>n+hunk.newEnd-hunk.newStart,0);
  const removed = changes.reduce((n,hunk)=>n+hunk.oldEnd-hunk.oldStart,0);
  by("line-counts").textContent = "+" + added + "  −" + removed;
  by("line-counts").setAttribute("aria-label",added + " lines added, " + removed + " lines removed");
  function goTo(index) {
    showFull(false);
    selected=index;
    page=0;
    render();
  }
  picker.onchange = () => goTo(picker.selectedIndex);
  picker.onkeydown = event => { if (event.key==="Escape") event.stopPropagation(); };
  by("previous-change").onclick = () => goTo(selected-1);
  by("next-change").onclick = () => goTo(selected+1);
  by("previous-page").onclick = () => { page--; render(); };
  by("next-page").onclick = () => { page++; render(); };
  render();
  return goTo;
}

function revisionComparison(change,comments) {
  const by = id => document.getElementById(id);
  const prior = change.previous, toggle = by("compare-previous");
  let workspaceIndex = 0, revisionIndex = 0, jump, goTo;
  function workspace(index) {
    if (index != null) workspaceIndex = index;
    comments.select(index);
  }
  function showWorkspace() {
    if (change.comparison) {
      goTo = showReplacement(change.comparison,change.content,workspace,workspaceIndex,false,comments.has);
    } else {
      by("replacement-review").hidden = true;
      by("contents").hidden = false;
      workspace(0);
    }
  }
  function openChange(index) {
    if (toggle.getAttribute("aria-pressed") === "true") toggle.click();
    if (goTo) goTo(index);
    else workspace(index);
  }
  showWorkspace();
  if (!prior) return openChange;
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
      link.onclick = () => { jump(comment.changeIndex); by("replacement-diff").focus(); };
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
      comments.select(null);
      jump = showReplacement(prior.diff,change.content,index => {
        if (index != null) revisionIndex = index;
      },revisionIndex,true);
    } else showWorkspace();
  };
  return openChange;
}

function reviewComments(change,openChange) {
  const by = id => document.getElementById(id);
  const comments = new Map();
  const field = by("hunk-note"), action = by("comment-hunk"), editor = by("hunk-fields");
  const general = by("revision-note"), request = by("request-revision"), send = by("send-revision");
  const entries = () => [...comments.entries()].sort(([a],[b]) => a-b).map(([index,text]) => ({index,text}));
  let selected = null;
  let lastNote = null;
  field.onfocus = () => { lastNote = selected; };
  general.onfocus = () => { lastNote = null; };
  function lengthHint(text,limit) {
    const excess = text.length - limit;
    return excess > 0 ? "Trim " + excess.toLocaleString("en-US") + (excess === 1 ? " character" : " characters") + " to send." : "";
  }
  function showLength(input,hint,limit) {
    const message = lengthHint(input.value,limit);
    input.setAttribute("aria-invalid",String(Boolean(message)));
    if (hint.textContent !== message) hint.textContent = message;
  }
  function refresh() {
    const option=by("change-picker").options[selected];
    if (option) option.textContent=option.dataset.label+(comments.has(selected) ? " · Comment" : "");
    const count = comments.size;
    by("comment-count").textContent = count ? count + (count === 1 ? " change comment" : " change comments") : "";
    action.disabled = count >= 8 && !comments.has(selected);
    action.textContent = action.disabled ? "8-comment limit reached" : "Comment on this change";
    showLength(field,by("hunk-length"),reviewLimits.change);
    showLength(general,by("revision-length"),reviewLimits.general);
    const tooLong = general.value.length > reviewLimits.general ||
      [...comments.values()].some(text => text.length > reviewLimits.change);
    send.disabled = tooLong || (!count && !general.value.trim());
    by("send-unsent").disabled = send.disabled;
    const summary = by("revision-summary");
    summary.hidden = !count;
    summary.replaceChildren();
    for (const {index,text} of entries()) {
      const item = document.createElement("li");
      const button=document.createElement("button");
      button.type="button";
      button.textContent = "Change " + (index+1) + " · " + (lengthHint(text,reviewLimits.change) || text.trim());
      button.onclick=()=>{
        editFeedback(false);
        openChange(index);
        field.focus();
      };
      item.append(button);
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
  const unsent = by("unsent-feedback");
  function confirmDecision(apply) {
    if (unsent.open) return;
    if (!comments.size && !general.value.trim()) return window.fileReview.decide(apply);
    const description = apply
      ? "Applying this proposal will discard your unsent comments."
      : "Send your feedback to request a revised proposal, or keep editing it.";
    by("unsent-description").textContent = send.disabled
      ? "Your feedback exceeds a character limit. Choose Keep reviewing to shorten it, or discard the feedback."
      : description;
    const discard = by("discard-unsent");
    discard.textContent = apply ? "Apply and discard comments" : "Discard feedback and decline";
    discard.onclick = () => window.fileReview.decide(apply);
    unsent.showModal();
  }
  function keepReviewing() {
    unsent.close();
    let index = comments.has(lastNote) ? lastNote : general.value.trim() ? null : comments.keys().next().value;
    if (send.disabled) {
      const oversized = entries().find(comment => comment.text.length > reviewLimits.change);
      index = general.value.length > reviewLimits.general ? null : oversized?.index;
    }
    if (index == null) editFeedback(true);
    else {
      editFeedback(false);
      openChange(index);
      field.focus();
    }
  }
  by("keep-reviewing").onclick = keepReviewing;
  unsent.oncancel = event => { event.preventDefault(); keepReviewing(); };
  by("send-unsent").onclick = send.onclick;
  by("decline").onclick = () => confirmDecision(false);
  by("accept").onclick = () => confirmDecision(true);
  window.fileReview.onCloseRequest(() => confirmDecision(false));
  return {select,has:index=>comments.has(index)};
}

window.fileReview.receive((change) => {
  const by = id => document.getElementById(id);
  const accept = by("accept");
  const decline = by("decline");
  accept.onclick = () => window.fileReview.decide(true);
  decline.onclick = () => window.fileReview.decide(false);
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
    const comments = reviewComments(change,index=>openChange(index));
    const openChange = revisionComparison(change,comments);
    if (change.diff) {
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
    } else if (!change.comparison) {
      by("contents").textContent = change.content;
    }
    by("file-review").hidden = false;
    accept.textContent = "Apply change";
  }
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !by("unsent-feedback").open) {
      event.preventDefault();
      if (by("revision-fields").hidden) decline.click();
      else by("cancel-revision").click();
    }
  });
  document.querySelector("footer").hidden = false;
  decline.focus();
});
