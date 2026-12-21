import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { once } from "node:events";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";

test("retries a failed model, applies an approved tool, and resumes only in its workspace", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cf-session-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const one = path.join(tmp, "one");
  const two = path.join(tmp, "two");
  await Promise.all([one, two].map(dir => fs.mkdir(dir)));
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    seen.push(body);
    if (body.model === "first") { res.writeHead(503).end(); return; }
    const answered = body.messages.some(m => m.role === "tool");
    const message = answered ? { role: "assistant", content: "done" } : {
      role: "assistant", content: null,
      tool_calls: [{ id: "edit-1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "note.txt", content: "approved text" }) } }],
    };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ usage:{prompt_tokens:100,completion_tokens:10}, choices: [{ message, finish_reason: answered ? "stop" : "tool_calls" }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const profilePath = path.join(tmp, "profile.json");
  await fs.writeFile(profilePath, JSON.stringify({
    version: 1, connection: { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", stream: false },
    models: [{ id: "first" }, { id: "second",promptCache:"content-blocks",pricing:{currency:"USD",inputPerMillion:2,outputPerMillion:10} }],
    defaultProfile: "standard", profiles: [{ id: "standard", pool: ["first", "second"], rules: [] }],
  }));
  const engine = await createEngine({ profilePath, home: path.join(tmp, "data") });
  const chunks = [];
  const result = await engine.run({ workspace: one, prompt: "Write a note", approveEdit: async change => change.path === "note.txt", onText: text => chunks.push(text) });
  assert.deepEqual(result.attempted, ["first", "second"]);
  assert.equal(result.model, "second");
  assert.equal(result.text, "done");
  assert.equal(result.cost.calls, 3);
  assert.equal(result.cost.unknownCalls, 1);
  assert.equal(result.cost.currencies[0].estimated, 0.0006);
  assert.ok(seen[0].messages.every(message => typeof message.content === "string"));
  const cachedText = text => [{type:"text",text,cache_control:{type:"ephemeral"}}];
  assert.deepEqual(seen[1].messages.at(-1).content,cachedText("Write a note"));
  const step = seen[2].messages;
  assert.deepEqual(step.find(message => message.role === "user").content,cachedText("Write a note"));
  assert.equal(step.at(-2).content,null);
  assert.equal(step.at(-1).role,"tool");
  assert.deepEqual(step.at(-1).content[0].cache_control,{type:"ephemeral"});
  assert.equal(chunks.join(""), "done");
  assert.equal(await fs.readFile(path.join(one, "note.txt"), "utf8"), "approved text");
  const resumed = await engine.run({ workspace: one, prompt: "Continue", sessionId: result.sessionId });
  assert.equal(resumed.sessionId, result.sessionId);
  const cost = await engine.conversationCost({workspace:one,sessionId:result.sessionId});
  assert.equal(cost.calls, 5);
  assert.equal(cost.currencies[0].estimated, 0.0009);
  assert.deepEqual(cost, resumed.cost);
  assert.equal(seen.at(-1).messages.filter(m => m.role === "user").length, 2);
  assert.equal((await engine.sessions(one))[0].sessionId, result.sessionId);
  const transcript = await engine.conversationHistory({workspace:one,sessionId:result.sessionId});
  assert.deepEqual(transcript, [
    {role:"user", text:"Write a note"}, {role:"assistant", text:"done"},
    {role:"user", text:"Continue"}, {role:"assistant", text:"done"},
  ]);
  await assert.rejects(engine.conversationHistory({workspace:two,sessionId:result.sessionId}), /not found/);
  assert.deepEqual(await engine.sessions(two), []);
  await assert.rejects(engine.run({ workspace: two, prompt: "Continue", sessionId: result.sessionId }), /not found/);
});

test("switching models replays tool calls with matching portable IDs and preserves the original journal", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-tool-replay-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"repo"), home = path.join(tmp,"data"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace,"note.txt"),"saved evidence");
  await fs.writeFile(profilePath,JSON.stringify({
    version:1,connection:{baseURL:"http://localhost",stream:false},models:[{id:"first"},{id:"second"}],
    defaultProfile:"main",profiles:[{id:"main",pool:["first","second"],rules:[]}],
  }));
  const nativeId = "functions.read_file:0";
  const replayModels = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    const {model,messages} = JSON.parse(body);
    const assistant = messages.find(message => message.tool_calls);
    const call = assistant?.tool_calls[0];
    if (!call) {
      return Response.json({choices:[{message:{tool_calls:[{id:nativeId,type:"function",
        function:{name:"read_file",arguments:JSON.stringify({path:"note.txt"})}}]}}]});
    }
    const result = messages.find(message => message.role === "tool");
    replayModels.push(model);
    if ("toolCallModel" in assistant || result?.tool_call_id !== call.id ||
        (model === "first" ? call.id !== nativeId : !/^[a-zA-Z0-9_-]{1,64}$/.test(call.id)))
      return Response.json({error:{code:"invalid_value",param:"tool_call_id"}},{status:400});
    return Response.json({choices:[{message:{content:result.content}}]});
  });
  const engine = await createEngine({profilePath,home});
  const start = {workspace,model:"first",prompt:"Read note.txt."};
  const {sessionId} = await engine.run(start);
  const resumed = await createEngine({profilePath,home});
  const followup = {workspace,model:"second",sessionId,prompt:"What did the file contain?"};
  assert.equal((await resumed.run(followup)).text,"saved evidence");
  // Start a legacy journal with only one successful responder, then add a second.
  const legacy = await engine.run(start);
  await withSession(home,workspace,legacy.sessionId,async (session,_root,save) => {
    for (const message of session.messages) delete message.toolCallModel;
    await save();
  });
  const legacyFollowup = {...followup,sessionId:legacy.sessionId};
  for (const model of ["first","second","second"])
    assert.equal((await resumed.run({...legacyFollowup,model})).text,"saved evidence");
  assert.deepEqual(replayModels,["first","second","first","first","second","second"]);
  for (const id of [sessionId,legacy.sessionId]) {
    const stored = await readSession(home,workspace,id);
    assert.equal(stored.messages.find(message => message.tool_calls).tool_calls[0].id,nativeId);
    assert.equal(stored.messages.find(message => message.role === "tool").tool_call_id,nativeId);
  }

  const {messages} = await readSession(home,workspace,legacy.sessionId);
  for (const [scenario,model] of [["single","first"],["mixed","second"],["unknown","second"],
    ["archived aggregate","second"],["tail aggregate","second"],["partial","second"]]) {
    const archivedId = await withSession(home,workspace,undefined,async (session,_root,save) => {
      session.messages = messages;
      const completed = {kind:"completion",status:"success",model};
      session.ledger = Array.from({length:129},() => ({...completed}));
      // Checkpoints aggregate every call kind and status. A different model
      // there must stay ambiguous even when only one model appears in the tail.
      if (scenario === "mixed") session.ledger[0] = {kind:"classification",status:"failed",model:"first"};
      if (scenario === "unknown") delete session.ledger[0].model;
      if (scenario === "archived aggregate") session.ledger[0].kind = "import-total";
      if (scenario === "tail aggregate") session.ledger[128].kind = "import-total";
      if (scenario === "partial") session.partialCostHistory = true;
      await save();
      return session.sessionId;
    });
    const manifest = await readManifest(home,workspace,archivedId);
    assert.equal(manifest.ledgerCheckpoint.count,128,scenario);
    const answer = await resumed.run({...followup,sessionId:archivedId,model});
    assert.equal(answer.text,"saved evidence",scenario);
  }
});
