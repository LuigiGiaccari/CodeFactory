document.documentElement.dataset.theme = window.fileReview.initialTheme;
window.fileReview.receive((change) => {
  if (change.kind === "command") {
    document.title = "Review command";
    document.getElementById("filename").textContent = "Run this command?";
    document.getElementById("contents").hidden = true;
    document.getElementById("directory").textContent = change.workspace;
    document.getElementById("executable").textContent = JSON.stringify(change.command);
    document.getElementById("arguments").textContent = JSON.stringify(change.args, null, 2);
    document.getElementById("command-review").hidden = false;
    const decline = document.getElementById("decline");
    decline.onclick = () => window.fileReview.decideCommand(false);
    document.getElementById("run").onclick = () => window.fileReview.decideCommand(true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") decline.click();
    });
    decline.focus();
    return;
  }
  document.getElementById("filename").textContent = change.path;
  document.getElementById("contents").textContent = change.diff || change.content;
  if (change.diff) {
    document.title = "Review changes";
    document.getElementById("full-file").hidden = false;
    document.getElementById("proposed").textContent = change.content;
  }
});
