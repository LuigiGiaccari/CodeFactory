// Each window keeps its own workspace trails. Recorded diffs belong to a
// conversation; live file locations stay available across chats in the folder.
function createFileHistory(back,forward,restore) {
  const workspaces = new Map();
  let workspace, session, trail;
  let roots=new Set();
  function target(step) {
    if (!trail) return;
    let i = trail.index + (step < 0 && !trail.visible ? 0 : step);
    for (; i >= 0 && i < trail.entries.length; i += step) {
      const location = trail.entries[i];
      if ((!location.file || location.session === session) && (!location.repository || roots.has(location.repository))) return i;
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
    if (workspace !== key) {
      workspace = key;
      trail = workspaces.get(key) || {entries:[],index:-1};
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
    const current = trail.entries[trail.index];
    if (location !== current) {
      trail.entries.splice(trail.index+1);
      if (current && current.path === location.path && (current.repository || "") === (location.repository || "") && current.file === location.file &&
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
  return {scope,visit,hide,repositories(values) { roots=new Set(values); update(); }};
}

if (typeof module !== "undefined") module.exports = {createFileHistory};
