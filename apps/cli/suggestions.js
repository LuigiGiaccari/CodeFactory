export function suggest(engine,values) {
  return engine.suggestPrompt({workspace:values.workspace,sessionId:values.session,draft:values.prompt,
    model:values.model,profile:values.profile});
}

export function history(engine,values) {
  return engine.conversationPage({workspace:values.workspace,sessionId:values.session,
    ...(values.before!==undefined && {before:Number(values.before)}),
    ...(values.limit!==undefined && {limit:Number(values.limit)})});
}
