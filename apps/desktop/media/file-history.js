// Only live primary-workspace files follow a tree operation. A recorded diff
// remains a description of the file as it was during that conversation turn.
function movedFilePath(path,{from,to,directory}) {
  if (path===from || (directory && path?.startsWith(from+"/"))) return to+path.slice(from.length);
  return path;
}
function relocateFileLocation(location,change) {
  if (!location || location.file || (location.repository||"")!==(change.repository||"")) return false;
  const path=movedFilePath(location.path,change);
  if (path===location.path) return false;
  location.path=path;
  if (change.before && location.revision===change.before) {
    location.revision=change.after;
    if (location.page) location.page.revision=change.after;
    for (const position of location.pagePositions?.values() || []) {
      if (position.revision===change.before) position.revision=change.after;
    }
  }
  return true;
}

// Each window keeps its own workspace trails. Recorded diffs belong to a
// conversation; live file locations stay available across chats in the folder.
function createFileHistory(back,forward,restore) {
  const workspaces = new Map();
  const recentLimit = 10;
  let workspace, session, trail;
  let roots=new Set();
  const allowed = location => !location.repository || roots.has(location.repository);
  const repository = location => location.repository || "";
  const sameFile = (a,b) => a.path === b.path && repository(a) === repository(b);
  function target(step) {
    if (!trail) return;
    let i = trail.index + (step < 0 && !trail.visible ? 0 : step);
    for (; i >= 0 && i < trail.entries.length; i += step) {
      const location = trail.entries[i];
      if ((!location.file || location.session === session) && allowed(location)) return i;
    }
  }
  function update() {
    for (const [button,step] of [[back,-1],[forward,1]]) {
      const i = target(step);
      button.disabled = i === undefined;
      const label = button.getAttribute("aria-label");
      button.title = button.disabled ? label : label + " · " + trail.entries[i].path;
    }
  }
  function move(step) {
    const i = target(step);
    if (i === undefined) return;
    trail.index = i;
    trail.visible = true;
    update();
    restore(trail.entries[i]);
  }
  back.onclick = () => move(-1);
  forward.onclick = () => move(1);
  function scope(key,id) {
    if (workspace !== key || session !== id) roots.clear();
    if (workspace !== key) {
      workspace = key;
      trail = workspaces.get(key) || {entries:[],index:-1,recent:[]};
      trail.visible = false;
      workspaces.delete(key);
      if (key) workspaces.set(key,trail);
      if (workspaces.size > 8) workspaces.delete(workspaces.keys().next().value);
    }
    session = id;
    update();
  }
  function visit(location) {
    if (!trail || !workspace) return;
    if (!location.file) {
      const recent = [location,...trail.recent.filter(item => !sameFile(item,location))];
      // Browsing in one repository should leave other folders' recent files reachable.
      const oldest = recent.filter(item => repository(item) === repository(location))[recentLimit];
      if (oldest) recent.splice(recent.indexOf(oldest),1);
      trail.recent = recent.slice(0,50);
    }
    const current = trail.entries[trail.index];
    if (location !== current) {
      trail.entries.splice(trail.index+1);
      if (current && sameFile(current,location) && current.file === location.file &&
          current.atLine === location.atLine && current.start === location.start && current.end === location.end &&
          current.turn === location.turn && current.session === location.session) trail.entries.pop();
      trail.entries.push(location);
      if (trail.entries.length > 50) trail.entries.shift();
      trail.index = trail.entries.length-1;
    }
    trail.visible = true;
    update();
  }
  function hide() {
    if (trail) trail.visible = false;
    update();
  }
  function recent(scope = "*") {
    return (trail?.recent || []).filter(item =>
      allowed(item) && (scope === "*" || repository(item) === scope)).slice(0,recentLimit);
  }
  function relocate(change) {
    if (!trail) return;
    for (const entry of [...trail.entries,...trail.recent]) relocateFileLocation(entry,change);
    trail.recent=trail.recent.filter((entry,i,list)=>i===list.findIndex(other=>sameFile(entry,other)));
    update();
  }
  return {scope,visit,hide,recent,relocate,
    repositories(values) { roots=new Set(values); update(); }};
}

if (typeof module !== "undefined") module.exports = {createFileHistory};
