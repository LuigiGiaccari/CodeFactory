import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { once } from "node:events";
import { createEngine } from "../packages/engine/index.js";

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
