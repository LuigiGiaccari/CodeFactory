import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { normalizeProfile } from "../packages/engine/profile.js";
import { readSession, withSession } from "../packages/engine/sessions.js";
import fixture from "./conversation-fixture.cjs";

async function setup(t, respond) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-titles-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"repo"), home = path.join(tmp,"history"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config = fixture.profile(80);
  config.models.push({id:"namer"});
  config.conversationTitle = {model:"namer"};
  await fs.writeFile(profilePath,JSON.stringify(config));
  const requests = [];
  t.mock.method(globalThis,"fetch",async (_, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    const result = body.model === "namer" ? await respond(body) : "The answer.";
    if (result instanceof Response) return result;
    return Response.json({choices:[{message:{content:result},finish_reason:"stop"}],usage:{prompt_tokens:2,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,requests};
}

test("the configured title model gets only the scrubbed opening draft and is billed once",async t => {
  const {engine,home,workspace,requests} = await setup(t,() => '"sample Following up on: Printer queue retries"');
  const prompt = "Fix printer queue retries using api_key=fixture-credential";
  const activity = [];
  const result = await engine.run({workspace,prompt,onActivity:event=>activity.push(event)});
  assert.equal(activity.at(-1).phase,"naming");
  assert.equal(result.lastTurn.model,"sample");
  const sessionId = result.sessionId;
  assert.equal(result.text,"The answer.");
  assert.deepEqual(requests.map(call=>call.model),["sample","namer"]);
  assert.equal(requests[1].tools,undefined);
  assert.deepEqual(JSON.parse(requests[1].messages.at(-1).content),{request:"Fix printer queue retries using api_key=[redacted]"});
  const [sidebar] = await engine.sessions(workspace);
  assert.equal(sidebar.title,"Printer queue retries");
  assert.equal(sidebar.replyModel,"sample");
  assert.deepEqual((await readSession(home,workspace,sessionId)).ledger.map(call=>call.kind),["completion","conversation-title"]);
  await engine.run({workspace,sessionId,prompt:"Next question"});
  assert.deepEqual(requests.map(call=>call.model),["sample","namer","sample"]);
  assert.equal((await engine.sessions(workspace))[0].title,"Printer queue retries");
});

test("a rename during title generation wins and pre-named conversations skip the request",async t => {
  let rename;
  const {engine,home,workspace,requests} = await setup(t,async () => {
    const [{sessionId}] = await engine.sessions(workspace);
    rename = engine.renameConversation({workspace,sessionId,title:"Following up on: My chosen title"});
    await rename;
    return "Generated title";
  });
  await engine.run({workspace,prompt:"First question"});
  await rename;
  assert.equal((await engine.sessions(workspace))[0].title,"Following up on: My chosen title");
  const sessionId = await withSession(home,workspace,undefined,async (session,_root,save) => {
    await save();
    return session.sessionId;
  });
  await engine.renameConversation({workspace,sessionId,title:"My project notes"});
  await engine.run({workspace,sessionId,prompt:"Second question"});
  assert.equal((await engine.sessions(workspace)).find(row=>row.sessionId === sessionId).title,"My project notes");
  assert.deepEqual(requests.map(call=>call.model),["sample","namer","sample"]);
});

test("provider failures and unusable titles preserve the first reply and its prompt title",async t => {
  const responses = [new Response("",{status:503}),"Line one\nLine two"];
  const {engine,workspace,home} = await setup(t,()=>responses.shift());
  for (const prompt of ["A topic","Another topic"]) {
    const result = await engine.run({workspace,prompt});
    const session = await readSession(home,workspace,result.sessionId);
    assert.equal(result.text,"The answer.");
    assert.equal(session.outcome,"complete");
    assert.equal(session.title,prompt);
    assert.equal(session.ledger.at(-1).status,prompt === "A topic" ? "failed" : "success");
  }
  assert.deepEqual(responses,[]);
  assert.throws(()=>normalizeProfile({...fixture.profile(80),conversationTitle:{model:"absent"}}),/unknown conversation title model/);
});
