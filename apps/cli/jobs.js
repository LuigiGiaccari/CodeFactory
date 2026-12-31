export function jobCommand(engine,action,values,approveCommand) {
  const scope={workspace:values.workspace,sessionId:values.session};
  if (action==="actions") return engine.projectActions(scope);
  if (action==="action") {
    if (values["no-tools"]) throw Error("Workspace tools are disabled for this command.");
    return engine.startProjectAction({...scope,name:values.title,mode:values.mode,approveCommand});
  }
  if (!values.session) throw Error("Select the conversation that owns this job.");
  if (action === "start") {
    if (values["no-tools"]) throw Error("Workspace tools are disabled for this command.");
    return engine.startJob({...scope,command:values.command,args:values.arg ?? [],approveCommand});
  }
  if (action === "list") return engine.jobs(scope);
  const selection={...scope,id:values.id};
  if (action === "status") return engine.jobStatus(selection);
  if (action === "output") return engine.jobOutput(selection);
  if (action === "evidence" || action === "compare") {
    if (values["no-tools"]) throw Error("Workspace tools are disabled for this command.");
    return engine.jobEvidence({...selection,compare:action==="compare"});
  }
  if (action === "cancel") return engine.cancelJob(selection);
  throw Error("Choose job start, list, status, output, evidence, compare or cancel.");
}
