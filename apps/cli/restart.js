export function manageRestart(engine,action,values) {
  const args={workspace:values.workspace,sessionId:values.session};
  if (!args.sessionId) throw Error("Select a conversation with --session.");
  if (action==="list") return engine.restartPoints(args);
  const turn=Number(values.turn);
  if (action==="preview") return engine.previewRestart({...args,turn});
  if (action==="fork") return engine.restart({...args,turn,restore:values.restore===true,revision:values.revision});
  throw Error("Choose restart list, preview or fork.");
}
