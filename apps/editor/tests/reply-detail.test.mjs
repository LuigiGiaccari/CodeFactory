import assert from "node:assert/strict";
import test from "node:test";
import { createChatHost } from "../host.mjs";

async function reopen(responseDetail) {
  const messages = [];
  const engine = {
    responseDetail,
    sessions:async () => [{sessionId:"saved"}],
    conversationPage:async () => ({entries:[{role:"assistant",index:1,text:"Saved report."}],before:null}),
    models:() => [], modelCatalog:() => [], favoriteModels:async () => [], actPermissions:async () => ({current:{}}),
  };
  const host = createChatHost({createEngine:async () => engine, getWorkspace:() => process.cwd(),
    getProfile:() => undefined, getSelectedSession:() => "saved", post:message => messages.push(message)});
  try { await host.handle({type:"ready"}); }
  finally { host.cancel(); }
  return messages;
}

test("the first resumed history page has its saved response detail before the rest of the settings", async () => {
  for (const value of ["compact","default","detailed"]) {
    const messages = await reopen(async () => value);
    const settings = messages.filter(message => ["resumed","ready"].includes(message.type));
    assert.deepEqual(settings.map(message => [message.type,message.responseDetail]), [["resumed",value],["ready",value]]);
  }
});

test("an unreadable response preference still allows the saved transcript to open", async () => {
  const messages = await reopen(async () => { throw Error("Cannot read the response preference."); });
  assert.equal(messages.find(message => message.type==="resumed")?.history[0].text,"Saved report.");
  assert.match(messages.find(message => message.type==="error")?.message,/Cannot read the response preference/);
});
