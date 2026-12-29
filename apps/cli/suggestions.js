import { conversationReference } from "../../packages/engine/chat-evidence.js";

export function suggest(engine,values,signal) {
  return engine.suggestPrompt({workspace:values.workspace,sessionId:values.session,draft:values.prompt,
    model:values.model,profile:values.profile,signal});
}

export function history(engine,values) {
  if (values.source !== undefined) {
    const reference=conversationReference(values.source);
    if (!reference || values.session || values.before !== undefined || values.limit !== undefined)
      throw Error("Use history --source <conversation link> in its original workspace.");
    return engine.conversationPage({workspace:values.workspace,sessionId:reference.sessionId,
      ...(reference.before !== undefined && {before:reference.before,limit:1})})
      .then(page => {
        if (reference.before !== undefined && page.entries[0]?.index !== reference.before-1) throw Error("The cited message is unavailable.");
        return page;
      });
  }
  return engine.conversationPage({workspace:values.workspace,sessionId:values.session,
    ...(values.before!==undefined && {before:Number(values.before)}),
    ...(values.limit!==undefined && {limit:Number(values.limit)})});
}
