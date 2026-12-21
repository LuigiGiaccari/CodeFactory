import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

async function setup(t, respond, model = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-answer-continuation-"));
  t.after(() => fs.rm(root, {recursive:true, force:true, maxRetries:3}));
  const home = path.join(root, "data"), workspace = path.join(root, "repo"), profilePath = path.join(root, "profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath, JSON.stringify({
    version:1, defaultProfile:"main", connection:{baseURL:"http://localhost"},
    models:[{id:"sample", ...model}], profiles:[{id:"main", pool:["sample"], rules:[]}]
  }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, {body}) => {
    calls.push(JSON.parse(body));
    return respond(calls.length);
  });
  const engine = await createEngine({profilePath, home});
  return {engine, workspace, calls, run:options => engine.run({workspace, ...options}), saved:id => readSession(home, workspace, id)};
}

function completion(message, finishReason, outputTokens = 2) {
  return Response.json({choices:[{message, finish_reason:finishReason}],
    usage:{prompt_tokens:12, completion_tokens:outputTokens}});
}

test("a streamed truncated reply continues at its Markdown boundary without repeating earlier tool work", async t => {
  const prefix = "Data from the file:\n\n```text\nfirst", suffix = " line\n  second line\n```\n";
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) return completion({tool_calls:[{id:"write", type:"function",
      function:{name:"write_file", arguments:JSON.stringify({path:"data.txt", content:"recorded"})}}]}, "tool_calls");
    if (n === 2) {
      const packets = [{choices:[{delta:{content:prefix}}]},
        {choices:[{delta:{}, finish_reason:"length"}], usage:{prompt_tokens:12, completion_tokens:4096}}];
      return new Response(packets.map(p => "data: " + JSON.stringify(p) + "\n\n").join("") + "data: [DONE]\n\n",
        {headers:{"content-type":"text/event-stream"}});
    }
    return completion({content:suffix}, "stop", 7);
  });
  let writes = 0, visible = "";
  const result = await run({prompt:"Write data.txt and quote the result.",
    approveEdit:() => { writes++; return true; }, onText:text => { visible += text; }});
  assert.equal(writes, 1);
  assert.equal(calls.length, 3);
  assert.ok(calls[1].messages.some(m => m.role === "tool" && m.tool_call_id === "write"));
  assert.ok(calls[2].messages.some(m => m.role === "assistant" && m.content?.includes(prefix)));
  assert.equal(calls[2].tools?.length ?? 0, 0);
  assert.equal(visible, prefix + suffix);
  assert.equal(result.text, visible);
  const session = await saved(result.sessionId);
  assert.equal(session.outcome, "complete");
  assert.deepEqual(session.messages.map(m => m.role), ["user", "assistant", "tool", "assistant"]);
  assert.equal(session.messages.at(-1).content, visible);
  assert.deepEqual(session.ledger.map(c => c.usage.outputTokens), [2, 4096, 7]);
});

test("repeated output truncation ends the turn with the accumulated partial reply", async t => {
  const {calls, run, saved} = await setup(t, n => {
    if (n > 2) throw Error("Unexpected third completion");
    return completion({content:`Part ${n}. `}, "length");
  });
  let id;
  await assert.rejects(run({prompt:"Describe the result."}), error => { id = error.sessionId; return Boolean(id); });
  assert.equal(calls.length, 2);
  const session = await saved(id);
  assert.equal(session.outcome, "failed");
  assert.deepEqual(session.messages.map(m => m.role), ["user", "assistant"]);
  assert.equal(session.messages.at(-1).content, calls.map((_call, i) => `Part ${i+1}. `).join(""));
  assert.equal(session.ledger.length, calls.length);
});

test("a filtered provider answer does not continue or complete the conversation", async t => {
  const {calls, run, saved} = await setup(t, () => completion({content:"Partial answer."}, "content_filter"));
  let id;
  await assert.rejects(run({prompt:"Describe the result."}), error => { id = error.sessionId; return Boolean(id); });
  assert.equal(calls.length, 1);
  assert.equal((await saved(id)).outcome, "failed");
});

test("an ordinary stop at 4096 output tokens completes in one call", async t => {
  const {calls, run, saved} = await setup(t, () => completion({content:"Finished."}, "stop", 4096));
  const result = await run({prompt:"Describe the result."});
  assert.equal(calls.length, 1);
  assert.equal(result.text, "Finished.");
  assert.equal((await saved(result.sessionId)).outcome, "complete");
});

test("declining a budget increase saves the truncated reply without billing a continuation", async t => {
  const {calls, run, saved, engine, workspace} = await setup(t, () => completion({content:"Measured values: "}, "length"),
    {pricing:{currency:"USD", inputPerMillion:100000, outputPerMillion:0}});
  const {sessionId} = await engine.setConversationBudget({workspace, budget:{currency:"USD", amount:1}});
  let approvals = 0;
  await assert.rejects(run({sessionId, prompt:"Describe the result.", approveBudget:() => { approvals++; return false; }}),
    {code:"BUDGET_REACHED"});
  assert.equal(approvals, 1);
  assert.equal(calls.length, 1);
  const session = await saved(sessionId);
  assert.equal(session.outcome, "cancelled");
  assert.equal(session.messages.at(-1).content, "Measured values: ");
  assert.equal(session.ledger.length, 1);
  assert.equal(session.ledger[0].cost.amount, 1.2);
});

test("a broken continuation stream saves the visible suffix and accounts for its failed call once", async t => {
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) return completion({content:"A partial"}, "length");
    const packet = {choices:[{delta:{content:" sentence"}}], usage:{prompt_tokens:18, completion_tokens:1}};
    return new Response("data: " + JSON.stringify(packet) + "\n\n", {headers:{"content-type":"text/event-stream"}});
  });
  let id, visible = "";
  await assert.rejects(run({prompt:"Describe the result.", onText:text => { visible += text; }}), error => {
    id = error.sessionId;
    return /stream ended early/i.test(error.message);
  });
  assert.equal(calls.length, 2);
  assert.equal(visible, "A partial sentence");
  const session = await saved(id);
  assert.equal(session.outcome, "failed");
  assert.deepEqual(session.messages.map(m => m.role), ["user", "assistant"]);
  assert.equal(session.messages.at(-1).content, visible);
  assert.deepEqual(session.ledger.map(c => [c.status, c.usage.outputTokens]), [["success", 2], ["failed", 1]]);
});

test("a queued user correction takes precedence over an automatic continuation", async t => {
  let pending = [];
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) {
      pending = [{id:"clarify", text:"Just give me the total."}];
      return completion({content:"The first group"}, "length");
    }
    return completion({content:"The total is 12."}, "stop");
  });
  const result = await run({prompt:"Describe each group.", steering:{pending:() => pending, received:() => { pending = []; }}});
  assert.equal(calls.length, 2);
  assert.equal(calls[1].messages.at(-1).content, "Just give me the total.");
  assert.equal(result.text, "The total is 12.");
  const session = await saved(result.sessionId);
  assert.equal(session.outcome, "complete");
  assert.deepEqual(session.messages.map(m => m.content), ["Describe each group.", "The first group", "Just give me the total.", "The total is 12."]);
});

test("a cancelled side-question continuation saves its partial reply and leaves the parent resumable", async t => {
  const controller = new AbortController();
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) return completion({content:"Primary answer."}, "stop");
    if (n === 2) return completion({content:"Partial side"}, "length");
    if (n === 3) return completion({content:" explanation"}, "stop");
    return completion({content:"Resumed primary answer."}, "stop");
  });
  const {sessionId} = await run({prompt:"Start the primary task."});
  await assert.rejects(run({sessionId, sideQuestion:true, prompt:"A side question.", signal:controller.signal,
    onText(text) { if (text === " explanation") controller.abort(); }}), error => {
    assert.equal(error.sessionId, sessionId);
    assert.equal(error.userMessageIndex, 2);
    assert.equal(error.replyIndex, 3);
    return error.lastTurn?.outcome === "cancelled";
  });
  const session = await saved(sessionId);
  assert.equal(session.outcome, "complete");
  assert.deepEqual(session.restartTurns[0].providerFinishReasons, ["stop"]);
  assert.deepEqual(session.messages.filter(m=>m.sideQuestion).map(m=>m.content), ["A side question.", "Partial side explanation"]);
  assert.equal(session.messages[3].turnEnd.outcome, "cancelled");
  assert.equal(calls[2].tools, undefined);
  assert.deepEqual(session.ledger.map(c=>c.status), ["success", "success", "failed"]);
  const resumed = await run({sessionId, prompt:"Resume the primary task."});
  assert.equal(resumed.text, "Resumed primary answer.");
  assert.equal(calls.length, 4);
  assert.doesNotMatch(JSON.stringify(calls[3].messages), /side question|Partial side|cut off/);
});
