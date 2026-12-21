function createProjectDiffs(by, request, errorText) {
  const list = by("projectDiffList"), patch = by("projectDiffPatch"), status = by("projectDiffStatus");
  const refresh = by("projectDiffRefresh");
  const labels = {staged:"Staged", unstaged:"Unstaged", untracked:"Untracked"};
  let workspaceKey, selected, visible = false, generation = 0, listNotice = "";

  function report(message = "") {
    status.textContent = [listNotice, message].filter(Boolean).join(" ");
  }

  function showDiff(diff) {
    const rows = document.createDocumentFragment();
    let inHunk = false;
    for (const line of diff.match(/[^\n]*\n|[^\n]+$/g) || []) {
      const row = document.createElement("span");
      if (line.startsWith("@@")) {
        inHunk = true;
        row.className = "diff-hunk";
      } else if (line.startsWith("diff --git ")) inHunk = false;
      else if (inHunk && line.startsWith("+")) row.className = "diff-add";
      else if (inHunk && line.startsWith("-")) row.className = "diff-remove";
      row.textContent = line;
      rows.append(row);
    }
    patch.replaceChildren(rows);
    patch.hidden = !diff;
  }

  async function open(button) {
    const current = ++generation;
    list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
    button.setAttribute("aria-current","true");
    const {path,kind} = button.dataset;
    selected = {path,kind};
    showDiff("");
    report("Loading diff…");
    try {
      const result = await request({action:"projectDiff",workspaceKey,path,kind});
      if (current !== generation) return;
      showDiff(result.diff);
      const detail = result.notice || (!result.diff && "No diff available for this change.");
      report([detail,result.truncated && "Diff truncated."].filter(Boolean).join(" "));
    } catch (error) {
      if (current === generation) report(errorText(error));
    }
  }

  async function reload() {
    const current = ++generation;
    list.replaceChildren();
    showDiff("");
    listNotice = "";
    refresh.disabled = !workspaceKey;
    if (!visible || !workspaceKey) {
      report(visible ? "Open a project to view file diffs." : "");
      return;
    }
    report("Loading changes…");
    try {
      const {files,truncated} = await request({action:"projectDiffs",workspaceKey});
      if (current !== generation) return;
      if (!files.length) {
        selected = undefined;
        report("No working tree or staged changes.");
        return;
      }
      const rows = document.createDocumentFragment();
      let active;
      for (const {path,kind} of files) {
        const row = document.createElement("li"), button = document.createElement("button");
        const filename = document.createElement("span"), category = document.createElement("small");
        filename.textContent = path;
        category.textContent = labels[kind];
        button.type = "button";
        button.dataset.path = path;
        button.dataset.kind = kind;
        button.setAttribute("aria-controls",patch.id);
        button.append(filename,category);
        button.onclick = () => open(button);
        row.append(button);
        rows.append(row);
        if (selected?.path === path && selected.kind === kind) active = button;
      }
      list.append(rows);
      if (truncated) listNotice = "Showing the first " + files.length + " changes.";
      void open(active || list.querySelector("button"));
    } catch (error) {
      if (current === generation) report(errorText(error));
    }
  }

  refresh.onclick = reload;
  return {
    setVisible(value) {
      if (visible === value) return;
      visible = value;
      void reload();
    },
    setWorkspace(key) {
      if (workspaceKey === key) return;
      workspaceKey = key;
      selected = undefined;
      void reload();
    },
  };
}