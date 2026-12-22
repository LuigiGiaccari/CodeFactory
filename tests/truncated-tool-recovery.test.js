import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

const sonnet = "fixture/sonnet", opus = "fixture/opus", backup = "fixture/backup";
const pool = [sonnet, backup, "fixture/reserve-one", "fixture/reserve-two", opus];

function tool(id, name, args) {
  return {id, type:"function", function:{name, arguments:JSON.stringify(args)}};
}

function write(id, file, content) {
  return tool(id, "write_file", {path:file, content});
}

function completion(message, finish, input, output) {
  return Response.json({choices:[{message, finish_reason:finish}],
    usage:{prompt_tokens:input, completion_tokens:output}});
}

function truncatedBatch(marker = "unfinished-fragment", inputTokens = 73) {
  const completeSibling = write("discard-whole", "discarded.txt", "Unapproved whole sibling");
  const fragment = '{"path":"partial.txt","content":"' + marker;
  const packets = [
    {choices:[{delta:{tool_calls:[{index:0, ...completeSibling},
      {index:1, id:"discard-fragment", type:"function", function:{name:"write_file", arguments:fragment}}]}}]},
    {choices:[{delta:{tool_calls:[{index:1, function:{arguments:" x".repeat(3960)}}]}}]},
    {choices:[{delta:{}, finish_reason:"length"}]},
    {choices:[], usage:{prompt_tokens:inputTokens, completion_tokens:4096}},
  ];
  return new Response(packets.map(p => "data: " + JSON.stringify(p) + "\n\n").join("") + "data: [DONE]\n\n",
    {status:200, headers:{"content-type":"text/event-stream"}});
}

function firstRound() {
  return completion({tool_calls:[tool("observed", "read_file", {path:"input.txt"}),
    write("committed", "prior.txt", "Previously accepted")]}, "tool_calls", 21, 17);
}

async function setup(t, respond, modelConfig = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-clipped-tools-"));
  t.after(() => fs.rm(root, {recursive:true, force:true, maxRetries:3}));
  const home = path.join(root, "home"), workspace = path.join(root, "workspace");
  const profilePath = path.join(root, "profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "input.txt"), "Recorded fixture observation");
  await fs.writeFile(profilePath, JSON.stringify({
    version:1, defaultProfile:"frontier-fixture", connection:{baseURL:"http://localhost"},
    models:pool.map(id => ({...modelConfig,id})), profiles:[{id:"frontier-fixture", pool, rules:[]}],
  }));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).hostname, "localhost");
    requests.push(JSON.parse(init.body));
    return respond(requests.length,requests.at(-1));
  });
  const engine = await createEngine({profilePath, home});
  const reviews = [];
  return {
    requests, reviews,
    async run(model, {allow = () => true, prompt = "Read the fixture, write prior.txt, then save result.txt."} = {}) {
      return engine.run({workspace, model, prompt,
        approveEdit(change) { reviews.push(change.path); return allow(change); }});
    },
    read:file => fs.readFile(path.join(workspace,file), "utf8"),
    saved:id => readSession(home, workspace, id),
    async report(sessionId) {
      const receipt = await engine.reportConversation({workspace, sessionId, description:"Synthetic last-round recovery.", includeTranscript:true});
      return JSON.parse(await fs.readFile(receipt.path, "utf8"));
    },
  };
}

function checkRepairRequest(body) {
  assert.ok(body.tools.some(def => def.function.name === "write_file"));
  const receipts = body.messages.filter(m => m.role === "tool");
  assert.deepEqual(receipts.map(m => m.tool_call_id), ["observed", "committed"]);
  assert.match(receipts[0].content, /Recorded fixture observation/);
  const history = JSON.stringify(body.messages);
  assert.match(history, /smaller|shorter|one (?:small |complete )?tool/i);
  assert.doesNotMatch(history, /discard-whole|discard-fragment|discarded\.txt|partial\.txt|unfinished-fragment/);
}

test("a pinned retry gets past a 4096-token provider default and writes all five requested files", async t => {
  const files = Array.from({length:5}, (_,i) => ({
    path:`plan-${i+1}.md`, content:`# Implementation plan ${i+1}\n\nUse the recorded observation from input.txt.\n`
  }));
  const allowance = body => body.max_tokens ?? body.max_completion_tokens;
  const f = await setup(t,(n,body) => {
    if (n <= 10) {
      const count = n <= 4 ? 2 : 1;
      const reads = Array.from({length:count}, (_,i) => tool(`read-${n}-${i}`,"read_file",{path:"input.txt"}));
      return completion({tool_calls:reads},"tool_calls",50000+n*500,90);
    }
    if (n === 11 || n === 12) {
      // Rewording alone cannot recover this response. The provider clips
      // again unless the serialized request actually raises the allowance.
      if ((allowance(body) ?? 4096) < 8192) return truncatedBatch("unfinished-fragment",121521);
      const writes = files.map((file,i) => write(`write-${i}`,file.path,file.content));
      return completion({tool_calls:writes},"tool_calls",121591,5000);
    }
    assert.equal(n,13);
    return completion({content:"Saved the five plans."},"stop",125000,8);
  },{contextWindow:1000000});
  const result = await f.run(opus,{prompt:"Use input.txt to write five implementation plans as separate Markdown files."});
  assert.deepEqual(f.requests.map(body => body.model),Array(13).fill(opus));
  assert.ok(f.requests.slice(0,11).every(body => allowance(body) === undefined));
  assert.equal(allowance(f.requests[11]),8192);
  assert.equal(allowance(f.requests[12]),undefined);
  assert.deepEqual(f.reviews,files.map(file => file.path));
  for (const file of files) assert.equal(await f.read(file.path),file.content);
  const saved = await f.saved(result.sessionId);
  assert.equal(saved.outcome,"complete");
  assert.equal(saved.restartTurns[0].metrics.toolCalls,19);
  assert.equal(saved.ledger.filter(row => row.status === "failed").length,1);
  assert.match(JSON.stringify(f.requests[6].messages),/6 tool rounds remain/i);
});

const selections = [
  {label:"Frontier switches to its next eligible candidate", model:"frontier-fixture",
    first:sonnet, repair:backup, remaining:4, reason:"next_candidate"},
  {label:"a pinned Opus retries only the selected model", model:opus,
    first:opus, repair:opus, remaining:0, reason:"retry_smaller_tool_call"},
];

for (const {label, model, first, repair, remaining, reason} of selections) {
  test(label + " after a 4096-token tool batch is clipped", async t => {
    const f = await setup(t, n => {
      if (n === 1) return firstRound();
      if (n === 2) return truncatedBatch();
      if (n === 3) return completion({tool_calls:[write("new-write", "result.txt", "Complete fixture output\n")]},
        "tool_calls", 94, 13);
      assert.equal(n, 4, "unexpected extra provider request");
      return completion({content:"Saved the fixture."}, "stop", 115, 4);
    });
    const result = await f.run(model);
    assert.deepEqual(f.requests.map(r => r.model), [first, first, repair, repair]);
    checkRepairRequest(f.requests[2]);
    assert.deepEqual(f.reviews, ["prior.txt", "result.txt"]);
    assert.equal(await f.read("prior.txt"), "Previously accepted");
    assert.equal(await f.read("result.txt"), "Complete fixture output\n");
    for (const file of ["discarded.txt", "partial.txt"]) await assert.rejects(f.read(file), {code:"ENOENT"});
    assert.equal(result.text, "Saved the fixture.");
    assert.equal(result.cost.calls, 4);
    const session = await f.saved(result.sessionId);
    assert.equal(session.outcome, "complete");
    assert.deepEqual(session.messages.filter(m => m.role === "tool").map(m => m.tool_call_id),
      ["observed", "committed", "new-write"]);
    assert.doesNotMatch(JSON.stringify(session.messages), /discard-whole|discard-fragment|unfinished-fragment/);
    assert.deepEqual(session.ledger.map(c => [c.status, c.usage.inputTokens, c.usage.outputTokens]),
      [["success",21,17], ["failed",73,4096], ["success",94,13], ["success",115,4]]);
    const failed = session.ledger[1];
    assert.equal(failed.finishReason, "length");
    assert.equal(failed.failure.responseHttpStatus, 200);
    assert.equal(failed.failure.transportReason, "tool_output_truncated");
    assert.deepEqual(failed.failure.fallbackDecision, {reason, remainingCandidates:remaining});
  });
}

test("a second truncated tool batch ends the repair without executing either batch", async t => {
  const f = await setup(t, n => {
    if (n === 1) return firstRound();
    assert.ok(n <= 3, "a clipped repair triggered a third generation attempt");
    return truncatedBatch();
  });
  let id;
  await assert.rejects(f.run("frontier-fixture"), err => {
    id = err.sessionId;
    assert.equal(err.transportReason, "tool_output_truncated");
    assert.match(err.message, /output limit/i);
    assert.equal(err.lastTurn.outcome, "failed");
    return Boolean(id);
  });
  assert.deepEqual(f.requests.map(r => r.model), [sonnet, sonnet, backup]);
  assert.deepEqual(f.reviews, ["prior.txt"]);
  assert.equal(await f.read("prior.txt"), "Previously accepted");
  for (const name of ["result.txt", "discarded.txt", "partial.txt"]) await assert.rejects(f.read(name), {code:"ENOENT"});
  const session = await f.saved(id);
  assert.equal(session.outcome, "failed");
  assert.deepEqual(session.ledger.map(c => [c.status, c.usage.outputTokens]),
    [["success",17], ["failed",4096], ["failed",4096]]);
  assert.deepEqual(session.messages.filter(m => m.role === "tool").map(m => m.tool_call_id), ["observed", "committed"]);
  assert.equal(session.failure.transportReason, "tool_output_truncated");
});

test("declining the retried tool request leaves the proposed file absent", async t => {
  const f = await setup(t, n => {
    if (n === 1) return firstRound();
    if (n === 2) return truncatedBatch();
    if (n === 3) return completion({tool_calls:[write("review-me", "result.txt", "Requires approval")]}, "tool_calls", 90, 14);
    assert.equal(n, 4);
    return completion({content:"The edit was declined."}, "stop", 110, 5);
  });
  const result = await f.run(opus, {allow:change => change.path === "prior.txt"});
  checkRepairRequest(f.requests[2]);
  assert.match(f.requests[3].messages.find(m => m.tool_call_id === "review-me").content, /did not approve/);
  assert.deepEqual(f.reviews, ["prior.txt", "result.txt"]);
  assert.equal(await f.read("prior.txt"), "Previously accepted");
  for (const name of ["result.txt", "discarded.txt", "partial.txt"]) await assert.rejects(f.read(name), {code:"ENOENT"});
  assert.equal(result.text, "The edit was declined.");
});


test("Frontier spends its last tool round on a fresh write after 11 rounds and 22 completed reads", async t => {
  const clippedMarker = "fixture-clipped-private-content";
  const readIds = Array.from({length:22}, (_, i) => "sample-read-" + (i + 1));
  const f = await setup(t, n => {
    if (n <= 11) {
      const pair = readIds.slice(2 * (n - 1), 2 * n);
      return completion({tool_calls:pair.map(id => tool(id, "read_file", {path:"input.txt"}))}, "tool_calls", 50, 8);
    }
    if (n === 12) return truncatedBatch(clippedMarker);
    if (n === 13) return completion({tool_calls:[write("final-write", "result.txt", "Saved on the final round\n")]},
      "tool_calls", 120, 12);
    assert.equal(n, 14, "unexpected model call after final handoff");
    return completion({content:"The result was saved."}, "stop", 144, 5);
  });
  const result = await f.run("frontier-fixture", {prompt:"Read the fixture samples and save result.txt."});
  assert.deepEqual(f.requests.map(body => body.model), [...Array(12).fill(sonnet), backup, backup]);
  for (const body of [f.requests[11], f.requests[12]]) {
    assert.ok(body.tools.some(def => def.function.name === "write_file"));
    assert.deepEqual(body.messages.filter(m => m.role === "tool").map(m => m.tool_call_id), readIds);
  }
  assert.ok(!JSON.stringify(f.requests[12].messages).includes(clippedMarker));
  assert.equal(f.requests[13].tools, undefined);
  assert.match(JSON.stringify(f.requests[13].messages), /Tool output for final-write/);
  assert.deepEqual(f.reviews, ["result.txt"]);
  assert.equal(await f.read("result.txt"), "Saved on the final round\n");
  for (const file of ["discarded.txt","partial.txt"]) await assert.rejects(f.read(file), {code:"ENOENT"});

  const session = await f.saved(result.sessionId);
  assert.equal(session.outcome, "complete");
  assert.equal(session.restartTurns[0].metrics.toolCalls, 23);
  assert.deepEqual(session.messages.filter(m => m.role === "tool").map(m => m.tool_call_id), [...readIds, "final-write"]);
  assert.equal(session.messages.at(-1).content, "The result was saved.");
  assert.equal(session.ledger.length, 14);
  assert.deepEqual(session.ledger.slice(11).map(c => [c.status,c.finishReason,c.usage.outputTokens]),
    [["failed","length",4096],["success","tool_calls",12],["success","stop",5]]);
  const report = await f.report(result.sessionId);
  assert.equal(report.lastOutcome, "complete");
  assert.equal(report.toolCalls, 23);
  assert.equal(report.providerFailures[0].transportReason, "tool_output_truncated");
  assert.deepEqual(report.providerFailures[0].fallbackDecision, {reason:"next_candidate",remainingCandidates:4});
  assert.ok(!JSON.stringify(report).includes(clippedMarker));
});
