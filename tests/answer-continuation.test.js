import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

async function setup(t, respond, model = {}, {backups = [], ...profile} = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-answer-continuation-"));
  t.after(() => fs.rm(root, {recursive:true, force:true, maxRetries:3}));
  const home = path.join(root, "data"), workspace = path.join(root, "repo"), profilePath = path.join(root, "profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath, JSON.stringify({
    version:1, defaultProfile:"main", connection:{baseURL:"http://localhost"},
    models:[{id:"sample", ...model}, ...backups], profiles:[{id:"main", pool:["sample", ...backups.map(m => m.id)], rules:[]}],
    ...profile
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

for (const interrupted of [false,true]) {
  test(`an untouched suffix request can move to another eligible model after a transient failure (interrupted=${interrupted})`, async t => {
    const prefix = "Stored result: ", suffix = "three.";
    const {calls, run, saved, workspace} = await setup(t, n => {
      if (n === 1) return completion({tool_calls:[{id:"file",type:"function",
        function:{name:"write_file",arguments:JSON.stringify({path:"count.txt",content:"3"})}}]},"tool_calls");
      if (n === 2) return interrupted ? incompleteStream(prefix) : completion({content:prefix},"length");
      if (n === 3) return Response.json({error:{message:"private-transient-marker"}},{status:503});
      return completion({content:suffix},"stop");
    }, {}, {maxToolRounds:1,backups:[{id:"backup"},{id:"reserve"}]});
    let visible = "", writes = 0;
    const result = await run({prompt:"Write the count file and give me its result.",onText:text => { visible += text; },
      approveEdit() { writes++; return true; }});
    const recovered = interrupted ? "reserve" : "backup";
    assert.deepEqual(calls.map(c => c.model),["sample","sample",interrupted ? "backup" : "sample",recovered]);
    assert.ok(calls.slice(2).every(c => !c.tools && c.messages.at(-2).content.endsWith(prefix)));
    assert.deepEqual(calls[3].messages,calls[2].messages);
    assert.equal(writes,1);
    assert.equal(await fs.readFile(path.join(workspace,"count.txt"),"utf8"),"3");
    assert.equal(result.text,visible);
    assert.equal(visible,prefix + suffix);
    assert.equal(result.model,recovered);
    const session = await saved(result.sessionId), turn = session.restartTurns.at(-1);
    assert.deepEqual(session.messages.map(m => m.role),["user","assistant","tool","assistant"]);
    assert.equal(session.messages.at(-1).content,visible);
    assert.deepEqual(session.ledger.map(c => c.status),["success",interrupted ? "failed" : "success","failed","success"]);
    assert.equal(turn.providerFailures.at(-1).fallbackDecision.reason,"resume_with_backup");
    assert.doesNotMatch(JSON.stringify(turn.providerFailures),/private-transient-marker|Stored result/);
  });
}

for (const failure of ["unauthorized","nestedCredential","filtered","unexpectedTool"]) {
  test(`a terminal ${failure} on the suffix preserves the checkpoint and prevents further dispatch`, async t => {
    const {calls,run,saved} = await setup(t,n => {
      if (n === 1) return completion({content:"Saved prefix."},"length");
      if (failure === "unauthorized") return Response.json({error:{message:"Access denied."}},{status:403});
      if (failure === "nestedCredential") return Response.json({error:{type:"authentication_error",code:"invalid_api_key"}},{status:503});
      if (failure === "filtered") return completion({content:""},"content_filter");
      return completion({tool_calls:[{id:"forbidden",type:"function",function:{name:"write_file",arguments:"{}"}}]},"tool_calls");
    }, {}, {backups:[{id:"backup"}]});
    let id;
    await assert.rejects(run({toolsEnabled:false,prompt:"Give the result."}),error => { id=error.sessionId; return Boolean(id); });
    assert.deepEqual(calls.map(c => c.model),["sample","sample"]);
    const session = await saved(id);
    assert.deepEqual(session.messages.map(m=>m.role),["user","assistant"]);
    assert.equal(session.messages.at(-1).content,"Saved prefix.");
    assert.equal(session.failure.fallbackDecision.reason,"non_retryable");
  });
}

test("declining a budget increase saves the truncated reply without billing a continuation", async t => {
  const {calls, run, saved, engine, workspace} = await setup(t, () => completion({content:"Measured values: "}, "length"),
    {pricing:{currency:"USD", inputPerMillion:100000, outputPerMillion:0}});
  const {sessionId} = await engine.setConversationBudget({workspace, budget:{currency:"USD", amount:1}});
  let approvals = 0;
  await assert.rejects(run({sessionId, toolsEnabled:false, prompt:"Describe the result.", approveBudget:() => { approvals++; return false; }}),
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

test("a correction during approval of a suffix budget prevents the undispatched continuation", async t => {
  const {calls,run,engine,workspace,saved} = await setup(t,n => n === 1 ?
    completion({content:"Partial report."},"length") : completion({content:"Three."},"stop"),
  {pricing:{currency:"USD",inputPerMillion:100000,outputPerMillion:0}}, {backups:[{id:"backup"}]});
  const {sessionId} = await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}});
  let pending = [], approvals = 0;
  const result = await run({sessionId,prompt:"Describe everything.",toolsEnabled:false,
    steering:{pending:()=>pending,received:()=>{ pending=[]; }},
    approveBudget() { approvals++; pending=[{id:"one",text:"Only give the total."}]; return true; }});
  assert.equal(approvals,1);
  assert.equal(result.text,"Three.");
  assert.deepEqual(calls.map(c=>c.model),["sample","sample"]);
  assert.equal(calls[1].messages.at(-1).content,"Only give the total.");
  assert.equal((await saved(sessionId)).ledger.length,2);
});

for (const suffix of [false,true]) {
  test(`an explicit refusal is final even when output formatting could dispatch another model (suffix=${suffix})`, async t => {
    const refusal = "I cannot provide that.";
    const {calls,run,saved} = await setup(t,n => suffix && n === 1 ?
      completion({content:"Partial. "},"length") : completion({refusal},"length"), {}, {backups:[{id:"backup"}]});
    let sessionId;
    await assert.rejects(run({prompt:"Give me JSON.",toolsEnabled:false,
      outputFormat:{instruction:"Return JSON.",validationError:()=>"Expected an object."}}), error => {
      sessionId = error.sessionId;
      return error.code === "OUTPUT_SCHEMA_INVALID" && error.receivedRefusal;
    });
    assert.deepEqual(calls.map(c=>c.model),Array(suffix ? 2 : 1).fill("sample"));
    const session = await saved(sessionId);
    assert.equal(session.outcome,"failed");
    assert.equal(session.messages.at(-1).content,(suffix ? "Partial. " : "") + refusal);
  });
}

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

function incompleteStream(text, trailing = "") {
  const data = {choices:[{delta:{content:text}}]};
  return new Response("data: " + JSON.stringify(data) + "\n\n" + trailing,
    {headers:{"content-type":"text/event-stream"}});
}

test("a broken final stream after twelve tool rounds continues without repeating any reads", async t => {
  const prefix = "The final count is ", suffix = "20.";
  const {workspace, calls, run, saved} = await setup(t, n => {
    if (n <= 12) {
      const tool_calls = Array.from({length:n <= 8 ? 2 : 1}, (_, i) => ({
        id:`functions.read_file:${n}-${i}`, type:"function",
        function:{name:"read_file", arguments:JSON.stringify({path:"sample.txt"})},
      }));
      return completion({content:n === 1 ? "Checking the samples. " : "", tool_calls}, "tool_calls");
    }
    if (n === 13) return incompleteStream(prefix);
    return completion({content:suffix}, "stop");
  });
  await fs.writeFile(path.join(workspace, "sample.txt"), "synthetic observation");
  const result = await run({prompt:"Read the sample and summarize all observations.", approveRead:() => true});
  assert.equal(calls.length, 14);
  assert.equal(calls[12].tools, undefined);
  assert.equal(calls[13].tools, undefined);
  assert.equal(calls[13].model, calls[12].model);
  assert.ok(calls[13].messages.at(-2).content.endsWith(prefix));
  const session = await saved(result.sessionId);
  assert.equal(session.outcome, "complete");
  assert.equal(session.messages.filter(m => m.role === "tool").length, 20);
  assert.equal(session.messages.at(-1).content, prefix + suffix);
  assert.deepEqual(session.ledger.slice(-2).map(c => [c.status,c.finishReason]), [["failed",undefined],["success","stop"]]);
});

test("the stream keeps a complete terminal packet when the connection closes", async t => {
  const stop = "data: " + JSON.stringify({choices:[{delta:{content:"three."},finish_reason:"stop"}]});
  const endings = [stop, "data: [DONE]", stop + '\n\ndata: {"usage":'];
  const {run, calls} = await setup(t, n => incompleteStream("There are ", endings[n - 1]));
  const request = {prompt:"Count the entries.", toolsEnabled:false};
  assert.equal((await run(request)).text, "There are three.");
  assert.equal((await run(request)).text, "There are ");
  assert.equal((await run(request)).text, "There are three.");
  assert.equal(calls.length, 3);
});

test("an invalid final response preserves its streamed text without requesting a continuation", async t => {
  const {calls, run, saved} = await setup(t, () => incompleteStream("Three observations", "data: {bad json}\n\n"));
  let id;
  await assert.rejects(run({prompt:"Describe the observations.", toolsEnabled:false}), error => {
    id = error.sessionId;
    return /invalid JSON/.test(error.message);
  });
  const session = await saved(id);
  assert.equal(calls.length, 1);
  assert.equal(session.outcome, "failed");
  assert.equal(session.messages.at(-1).content, "Three observations");
});

test("an eligible backup recovers a stream cut inside a JSON event without repeating the primary's approved write", async t => {
  const prefix = "The saved count is ", suffix = "three.";
  const {calls, run, saved, workspace} = await setup(t, n => {
    if (n === 1) return completion({tool_calls:[{id:"write",type:"function",
      function:{name:"write_file",arguments:JSON.stringify({path:"count.txt",content:"3"})}}]}, "tool_calls");
    if (n === 2) return incompleteStream(prefix, 'data: {"choices":[{"delta":{"content":"thr');
    return completion({content:suffix}, "stop");
  }, {}, {maxToolRounds:1, backups:[{id:"backup"},{id:"reserve"}]});
  let approvals = 0, visible = "";
  const result = await run({prompt:"Write count.txt and tell me the count.",
    approveEdit:() => { approvals++; return true; }, onText:text => { visible += text; }});
  assert.equal(approvals, 1);
  assert.equal(await fs.readFile(path.join(workspace,"count.txt"),"utf8"), "3");
  assert.deepEqual(calls.map(c => c.model), ["sample","sample","backup"]);
  assert.ok(calls.slice(1).every(c => c.tools === undefined));
  assert.ok(calls[2].messages.at(-2).content.endsWith(prefix));
  assert.equal(visible, prefix + suffix);
  assert.equal(result.text, visible);
  assert.equal(result.model, "backup");
  assert.deepEqual(result.attempted, ["sample","backup"]);
  const session = await saved(result.sessionId);
  assert.equal(session.lastModel, "backup");
  assert.deepEqual(session.ledger.map(c => [c.model,c.status]), [["sample","success"],["sample","failed"],["backup","success"]]);
  assert.deepEqual(session.messages.map(m => m.role), ["user","assistant","tool","assistant"]);
  assert.equal(session.messages[1].toolCallModel, "sample");
  assert.equal(session.messages.at(-1).content, visible);
  const turn = session.restartTurns.at(-1);
  assert.equal(turn.metrics.model, "backup");
  assert.deepEqual(turn.providerFailures, [{transportReason:"stream_ended",responseHttpStatus:200,visibleTextEmitted:true,
    fallbackDecision:{reason:"resume_with_backup",remainingCandidates:2}}]);
});

test("a fixed selection permits one same-model suffix but prevents switching after an invalid response", async t => {
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) return incompleteStream("The count is ");
    if (n === 2) return completion({content:"three."}, "stop");
    return Response.json({choices:null});
  }, {}, {backups:[{id:"backup"}]});
  const result = await run({model:"sample",toolsEnabled:false,prompt:"What is the count?"});
  const turn = (await saved(result.sessionId)).restartTurns[0];
  assert.deepEqual(turn.providerFailures[0].fallbackDecision, {reason:"resume_same_model",remainingCandidates:0});
  assert.equal(result.text, "The count is three.");
  let id;
  await assert.rejects(run({model:"sample",toolsEnabled:false,prompt:"What is the total?"}),
    error => { id = error.sessionId; return Boolean(id); });
  assert.deepEqual(calls.map(c => c.model), ["sample","sample","sample"]);
  assert.deepEqual((await saved(id)).failure.fallbackDecision, {reason:"fixed_model",remainingCandidates:0});
});

test("a partial answer larger than every eligible model's input is saved without dispatching a backup", async t => {
  const prefix = "A measured value. ".repeat(1200);
  const {calls, run, saved} = await setup(t, () => incompleteStream(prefix),
    {maxInputTokens:1600}, {backups:[{id:"backup",maxInputTokens:1400}]});
  let id;
  await assert.rejects(run({toolsEnabled:false,prompt:"Give the measurements."}),
    error => { id = error.sessionId; return Boolean(id); });
  assert.deepEqual(calls.map(c => c.model), ["sample"]);
  const session = await saved(id);
  assert.equal(session.messages.at(-1).content, prefix);
  assert.equal(session.failure.transportReason, "stream_ended");
  const decision = {reason:"no_eligible_backup",remainingCandidates:1};
  assert.deepEqual(session.failure.fallbackDecision, decision);
  assert.deepEqual(session.restartTurns[0].providerFailures.map(f => f.fallbackDecision), [decision]);
});

for (const partial of [false,true]) {
  test(`declining a budget increase before a backup dispatch preserves its decision (partial=${partial})`, async t => {
    const pricing = {currency:"USD",inputPerMillion:100000,outputPerMillion:0};
    const usage = {prompt_tokens:12,completion_tokens:2};
    const prefix = "The measured value was ";
    const {calls, run, saved, engine, workspace} = await setup(t, () => partial
      ? incompleteStream(prefix,"data: " + JSON.stringify({choices:[],usage}) + "\n\n")
      : Response.json({error:{message:"private-provider-details"},usage},{status:503}),
    {pricing}, {backups:[{id:"backup",pricing}]});
    const {sessionId} = await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}});
    let approvals = 0;
    await assert.rejects(run({sessionId,prompt:"Give the measurement.",toolsEnabled:false,
      approveBudget:() => { approvals++; return false; }}), {code:"BUDGET_REACHED"});
    assert.equal(approvals, 1);
    assert.deepEqual(calls.map(c => c.model), ["sample"]);
    const session = await saved(sessionId);
    assert.equal(session.outcome, "cancelled");
    assert.deepEqual(session.messages.filter(m => m.role === "assistant").map(m => m.content), partial ? [prefix] : []);
    assert.deepEqual(session.ledger.map(c => [c.model,c.status,c.cost.amount]), [["sample","failed",1.2]]);
    assert.equal(session.restartTurns[0].metrics.model, "sample");
    const decision = {reason:"budget_declined",remainingCandidates:1};
    assert.deepEqual(session.failure.fallbackDecision, decision);
    assert.deepEqual(session.restartTurns[0].providerFailures.map(f => f.fallbackDecision), [decision]);
  });
}

test("cancelling while a backup awaits budget approval saves the prefix and records the undispatched recovery", async t => {
  const controller = new AbortController();
  const pricing = {currency:"USD",inputPerMillion:100000,outputPerMillion:0};
  const {calls, run, saved, engine, workspace} = await setup(t, () => incompleteStream("Visible prefix",
    "data: " + JSON.stringify({choices:[],usage:{prompt_tokens:12,completion_tokens:2}}) + "\n\n"),
  {pricing}, {backups:[{id:"backup",pricing}]});
  const {sessionId} = await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}});
  await assert.rejects(run({sessionId,prompt:"Describe the result.",toolsEnabled:false,signal:controller.signal,
    approveBudget() { controller.abort(); return true; }}), {name:"AbortError"});
  const session = await saved(sessionId);
  assert.deepEqual(calls.map(c => c.model), ["sample"]);
  assert.deepEqual(session.ledger.map(c => c.model), ["sample"]);
  assert.equal(session.restartTurns[0].metrics.model, "sample");
  assert.equal(session.messages.at(-1).content, "Visible prefix");
  const decision = {reason:"cancelled",remainingCandidates:1};
  assert.deepEqual(session.failure.fallbackDecision, decision);
  assert.deepEqual(session.restartTurns[0].providerFailures.map(f => f.fallbackDecision), [decision]);
});

test("an interrupted backup saves both visible spans once and accounts for the untried reserve", async t => {
  const {calls, run, saved} = await setup(t, n => incompleteStream(n === 1 ? "Visible " : "suffix"),
    {}, {backups:[{id:"backup"},{id:"reserve"}]});
  let id;
  await assert.rejects(run({toolsEnabled:false,prompt:"Describe the result."}), error => {
    id = error.sessionId;
    return Boolean(id);
  });
  assert.deepEqual(calls.map(c => c.model), ["sample","backup"]);
  const session = await saved(id);
  assert.equal(session.outcome, "failed");
  assert.deepEqual(session.ledger.map(c => [c.model,c.status]), [["sample","failed"],["backup","failed"]]);
  assert.deepEqual(session.messages.filter(m => m.role === "assistant").map(m => m.content), ["Visible suffix"]);
  assert.equal(session.restartTurns[0].metrics.model, "backup");
  const decisions = [{reason:"resume_with_backup",remainingCandidates:2},{reason:"continuation_failed",remainingCandidates:1}];
  assert.deepEqual(session.restartTurns[0].providerFailures.map(f => f.fallbackDecision), decisions);
  assert.deepEqual(session.failure.fallbackDecision, decisions[1]);
});

test("a tool-free malformed response can switch providers before any visible answer", async t => {
  const {calls, run, saved} = await setup(t, n => n === 1 ? Response.json({choices:null})
    : completion({content:"Three."}, "stop"), {}, {backups:[{id:"backup"}]});
  const result = await run({toolsEnabled:false,prompt:"Give the total."});
  assert.deepEqual(calls.map(c => c.model), ["sample","backup"]);
  assert.equal(result.text, "Three.");
  const failure = (await saved(result.sessionId)).restartTurns[0].providerFailures[0];
  assert.deepEqual(failure, {transportReason:"invalid_response",responseHttpStatus:200,visibleTextEmitted:false,
    fallbackDecision:{reason:"next_candidate",remainingCandidates:1}});
});

test("a complete unexpected tool call on a tool-free handoff is metered and diagnosed without execution", async t => {
  const {calls,run,saved,workspace} = await setup(t,() => completion({tool_calls:[{id:"unexpected",type:"function",
    function:{name:"write_file",arguments:JSON.stringify({path:"unexpected.md",content:"private-unrequested-edit"})}}]},"tool_calls"),
  {}, {backups:[{id:"reserve"}]});
  let id;
  await assert.rejects(run({toolsEnabled:false,prompt:"Return the count."}),error => { id=error.sessionId; return Boolean(id); });
  assert.deepEqual(calls.map(c=>c.model),["sample"]);
  const session=await saved(id);
  assert.equal(session.ledger[0].finishReason,"tool_calls");
  assert.equal(session.ledger[0].status,"success");
  assert.equal(session.failure.transportReason,"invalid_response");
  assert.deepEqual(session.failure.fallbackDecision,{reason:"non_retryable",remainingCandidates:1});
  assert.doesNotMatch(JSON.stringify(session),/private-unrequested-edit/);
  await assert.rejects(fs.stat(path.join(workspace,"unexpected.md")),{code:"ENOENT"});
});

for (const [label, response, visible] of [
  ["a content filter", () => completion({content:"Filtered answer."}, "content_filter"), ["Filtered answer."]],
  ["an authentication error", () => Response.json({error:{message:"private-provider-details",code:"private-code"}},{status:401}), []],
  ["unexpected native tool fragments", () => incompleteStream("", "data: " + JSON.stringify({
    choices:[{delta:{tool_calls:[{id:"private-call",function:{name:"private-tool",arguments:"private-arguments"}}]}}]}) + "\n\n"), []],
  ["malformed native tool fragments", () => Response.json({choices:[{message:{tool_calls:"private-call"}}]}), []],
]) {
  test(`a tool-free request stops after ${label} with an available backup`, async t => {
    const {calls, run, saved} = await setup(t, response, {}, {backups:[{id:"private-backup"}]});
    let id;
    await assert.rejects(run({toolsEnabled:false,prompt:"Give the result."}), error => {
      id = error.sessionId;
      return Boolean(id);
    });
    const session = await saved(id);
    assert.deepEqual(calls.map(c => c.model), ["sample"]);
    assert.deepEqual(session.messages.filter(m => m.role === "assistant").map(m => m.content), visible);
    assert.deepEqual(session.failure.fallbackDecision, {reason:"non_retryable",remainingCandidates:1});
    const diagnostics = JSON.stringify([session.failure,session.restartTurns[0].providerFailures]);
    assert.doesNotMatch(diagnostics, /private-|Give the result|Filtered answer/);
  });
}

test("steering supersedes a broken answer without dispatching its backup or continuation prompt", async t => {
  let pending = [];
  const {calls, run, saved} = await setup(t, n => {
    if (n === 1) {
      pending = [{id:"correction",text:"Just the total."}];
      return incompleteStream("There were three groups");
    }
    return completion({content:"Three."}, "stop");
  }, {}, {backups:[{id:"backup"}]});
  const result = await run({toolsEnabled:false,prompt:"Describe the groups.",
    steering:{pending:() => pending,received:() => { pending = []; }}});
  assert.deepEqual(calls.map(c => c.model), ["sample","sample"]);
  assert.equal(calls[1].messages.at(-1).content, "Just the total.");
  assert.equal(result.text, "Three.");
  const session = await saved(result.sessionId);
  assert.deepEqual(session.restartTurns[0].providerFailures[0].fallbackDecision, {reason:"user_steered",remainingCandidates:1});
  assert.equal(session.messages.filter(m => m.content === "There were three groups").length, 1);
});
