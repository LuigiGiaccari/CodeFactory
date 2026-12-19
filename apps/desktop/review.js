document.documentElement.dataset.theme = window.fileReview.initialTheme;
window.fileReview.receive((change) => {
  const by = id => document.getElementById(id);
  const accept = by("accept");
  if (change.kind === "command") {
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
    if (event.key === "Escape") decline.click();
  });
  document.querySelector("footer").hidden = false;
  decline.focus();
});
