function createProjectDiffs(by, request, errorText) {
  const list = by("projectDiffList"), patch = by("projectDiffPatch"), status = by("projectDiffStatus");
  const refresh = by("projectDiffRefresh");
  const review = by("projectDiffReview"), raw = by("projectDiffRaw"), rawToggle = by("projectDiffRawToggle");
  const labels = {staged:"Staged", unstaged:"Unstaged", untracked:"Untracked"};
  const filter = by("projectDiffFilter"), kindFilter = by("projectDiffKind");
  const pages = by("projectDiffPages"), previous = by("projectDiffPrevious"), next = by("projectDiffNext");
  const pageSize = 100;
  let workspaceKey, selected, visible = false, generation = 0;
  let groups, matches = [], offset = 0;

  function report(message = "") {
    status.textContent = message;
  }

  function setRaw(expanded) {
    rawToggle.setAttribute("aria-expanded",String(expanded));
    raw.hidden = !expanded;
    review.hidden = expanded;
    patch.scrollTo(0,0);
  }
  rawToggle.onclick = () => setRaw(raw.hidden);

  function showDiff(diff) {
    const lines = diff.replace(/\n$/,"").split(/\r?\n/);
    const rows = document.createDocumentFragment();
    let inHunk = false;
    for (const line of lines) {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (range) {
        inHunk = true;
        const deletion = range[4] === "0";
        const first = Number(range[deletion ? 1 : 3]), count = Number(range[deletion ? 2 : 4] ?? 1);
        const heading = document.createElement("h3");
        heading.className = "diff-hunk";
        const label = count === 1 ? "Line" : "Lines";
        const numbers = count === 1 ? String(first) : first + "–" + (first + count - 1);
        heading.textContent = (deletion ? "Removed " + label.toLowerCase() : label) + " " + numbers;
        rows.append(heading);
      } else if (line.startsWith("diff --git ")) {
        inHunk = false;
      } else if (inHunk) {
        const row = document.createElement("div");
        if (/^[ +\-]/.test(line)) {
          row.className = "diff-code";
          if (line[0] === "+") row.classList.add("diff-add");
          if (line[0] === "-") row.classList.add("diff-remove");
          const sign = document.createElement("span"), code = document.createElement("code");
          sign.textContent = line[0];
          code.textContent = line.slice(1);
          row.append(sign,code);
        } else {
          row.className = "diff-note";
          row.textContent = line;
        }
        rows.append(row);
      }
    }
    if (diff && !rows.childElementCount) {
      // Binary changes, mode changes and combined diffs may have no unified text hunk.
      const metadata = diff.startsWith("diff --git ")
        ? lines.filter(line => !/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) : lines;
      const note = document.createElement("div");
      note.className = "diff-note";
      note.textContent = metadata.join("\n") || diff;
      rows.append(note);
    }
    raw.textContent = diff;
    review.replaceChildren(rows);
    patch.hidden = !diff;
    rawToggle.hidden = !diff;
    setRaw(false);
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
    groups = undefined;
    pages.hidden = true;
    filter.disabled = kindFilter.disabled = true;
    refresh.disabled = !workspaceKey;
    if (!visible || !workspaceKey) {
      report(visible ? "Open a project to view file diffs." : "");
      return;
    }
    report("Loading changes…");
    try {
      const result = await request({action:"projectDiffs",workspaceKey});
      if (current !== generation) return;
      groups = result;
      filter.disabled = kindFilter.disabled = false;
      filterChanges(true);
    } catch (error) {
      if (current === generation) report(errorText(error));
    }
  }

  function showPage(reloadPatch = false) {
    const rows = document.createDocumentFragment();
    let active;
    for (const {path,kind} of matches.slice(offset,offset+pageSize)) {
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
    list.replaceChildren(rows);
    pages.hidden = matches.length <= pageSize;
    previous.disabled = offset === 0;
    next.disabled = offset + pageSize >= matches.length;
    by("projectDiffPage").textContent = (offset+1) + "–" + Math.min(offset+pageSize,matches.length) + " of " + matches.length;
    if (!matches.length) {
      generation++;
      selected = undefined;
      showDiff("");
      report(filter.value || kindFilter.value !== "all" ? "No changes match these filters." : "No working tree or staged changes.");
    } else if (active && !reloadPatch) {
      active.setAttribute("aria-current","true");
    } else {
      void open(active || list.querySelector("button"));
    }
  }

  function filterChanges(reloadPatch = false) {
    if (!groups) return;
    const query = filter.value.toLowerCase();
    let total = 0;
    matches = [];
    for (const option of kindFilter.options) {
      const kind = option.value;
      if (kind === "all") continue;
      const paths = query ? groups[kind].filter(path => path.toLowerCase().includes(query)) : groups[kind];
      total += paths.length;
      option.textContent = labels[kind] + " (" + paths.length + ")";
      if (kindFilter.value === "all" || kindFilter.value === kind) {
        for (const path of paths) matches.push({path,kind});
      }
    }
    kindFilter.options[0].textContent = "All changes (" + total + ")";
    const index = selected ? matches.findIndex(item => item.path === selected.path && item.kind === selected.kind) : -1;
    offset = Math.floor(Math.max(0,index)/pageSize)*pageSize;
    showPage(reloadPatch);
  }
  filter.oninput = kindFilter.onchange = () => filterChanges();
  previous.onclick = () => { offset -= pageSize; showPage(); };
  next.onclick = () => { offset += pageSize; showPage(); };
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
      filter.value = "";
      kindFilter.value = "all";
      void reload();
    },
  };
}
