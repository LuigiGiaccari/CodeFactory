export const management = new Set(["mode","state","plan","compact","memory","worktree","import","rules"]);

export async function manage(engine,command,action,v,signal) {
  const context={workspace:v.workspace,sessionId:v.session};
  if (command==="rules") return engine.effectiveRules({...context,paths:v.path});
  if (["mode","state","plan","compact"].includes(command) && !v.session)
    throw new Error("Select a saved conversation with --session.");
  if (command==="mode") return engine.setMode({...context,mode:v.mode});
  if (command==="state") return engine.sessionState(context);
  if (command==="plan") return engine.readPlan(context);
  if (command==="compact") return engine.compact({...context,profile:v.profile,model:v.model,signal,
    throughTurn:v["through-turn"]===undefined ? undefined : Number(v["through-turn"])});
  if (command==="import") return engine.importConversation({...context,file:v.file,task:v.task,speaker:v.speaker,preview:v.list});
  if (command==="memory") {
    const args={...context,id:v.id,scope:v.scope,text:v.text};
    if (action==="list") return engine.listMemory(args);
    if (action==="add") return engine.addMemory(args);
    if (action==="edit") return engine.updateMemory(args);
    if (action==="remove") return engine.removeMemory(args);
    if (["on","off","settings"].includes(action)) return engine.memorySettings({...context,enabled:action==="settings"?undefined:action==="on"});
    throw new Error("Choose a memory action from --help.");
  }
  const args={...context,id:v.id,title:v.title,body:v.body,baseRef:v.base};
  if (action==="list") return engine.worktrees(args);
  if (action==="create") return engine.createWorktree(args);
  if (action==="inspect") return engine.inspectWorktree(args);
  if (action==="preview") return engine.previewWorktree(args);
  if (action==="apply") return engine.applyWorktree(args);
  if (action==="remove") {
    if ((v.discard || v["delete-branch"]) && (!v.id || v.confirm!==v.id)) throw new Error("Confirm the selected worktree ID.");
    return engine.removeWorktree({...args,discard:v.discard===true,deleteBranch:v["delete-branch"]===true,removalRevision:v.revision});
  }
  if (action==="publish" && v.id && v.confirm===v.id) return engine.publishWorktree({...args,previewRevision:v.revision,confirmed:true});
  throw new Error("Choose a worktree action from --help. Publishing requires --confirm <id>.");
}
