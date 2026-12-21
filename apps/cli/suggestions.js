export function suggest(engine,values,signal) {
  return engine.suggestPrompt({workspace:values.workspace,sessionId:values.session,draft:values.prompt,
    model:values.model,profile:values.profile,signal});
}

export function history(engine,values) {
  if (values.source !== undefined) {
    const match = /^codefactory:\/\/chat\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(0|[1-9]\d*)$/i.exec(values.source);
    if (!match || !Number.isSafeInteger(Number(match[2])+1) || values.session || values.before !== undefined || values.limit !== undefined)
      throw Error("Use history --source <conversation link> in its original workspace.");
    return engine.conversationPage({workspace:values.workspace,sessionId:match[1],before:Number(match[2])+1,limit:1})
      .then(page => {
        if (page.entries[0]?.index !== Number(match[2])) throw Error("The cited message is unavailable.");
        return page;
      });
  }
  return engine.conversationPage({workspace:values.workspace,sessionId:values.session,
    ...(values.before!==undefined && {before:Number(values.before)}),
    ...(values.limit!==undefined && {limit:Number(values.limit)})});
}
