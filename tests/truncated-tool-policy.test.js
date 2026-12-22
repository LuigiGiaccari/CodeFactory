import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { estimateTokens } from "../packages/engine/context.js";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";

const privateFragment = "abandoned-argument-fragment";
function clipped(content = "", extraUsage = {}) {
  const delta = {content, tool_calls:[{index:0,id:"discarded-id",type:"function",
    function:{name:"write_file",arguments:'{"path":"discarded.txt","content":"' + privateFragment}}]};
  const packet = {choices:[{delta,finish_reason:"length"}],usage:{prompt_tokens:12,completion_tokens:4096,...extraUsage}};
  return new Response("data: "+JSON.stringify(packet)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
}

function answer(content) {
  return Response.json({choices:[{message:{content},finish_reason:"stop"}]});
}

async function setup(t, respond, {models = [{id:"primary"},{id:"backup"}], group = {}} = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-truncated-policy-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(dir,"data"), workspace = path.join(dir,"repo"), profilePath = path.join(dir,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},models,
    defaultProfile:"main",profiles:[{id:"main",pool:models.map(m => m.id),rules:[],...group}]}));
  const engine = await createEngine({home,profilePath});
  const {sessionId} = await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}});
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    calls.push(JSON.parse(body));
    return respond(calls.length);
  });
  const scope = {workspace,sessionId};
  return {calls,workspace,estimate:prompt => engine.estimateContext({...scope,prompt}),
    run:options => engine.run({...scope,...options}),saved:() => readSession(home,workspace,sessionId)};
}

// Make the original request fit the limit precisely. Adding a private retry
// instruction changes eligibility without requiring a giant or timing-dependent fixture.
async function promptAtLimit(estimate, limit) {
  const prompt = "Prepare the note using the working data.";
  const base = (await estimate(prompt)).estimatedTokens;
  assert.ok(base < limit);
  const text = prompt + ".".repeat((limit-base)*4);
  assert.equal((await estimate(text)).estimatedTokens,limit);
  return text;
}

test("a tool retry accounts for its instruction when choosing among initially eligible models", async t => {
  const limit = 4096;
  const models = [{id:"primary"},{id:"context-limited",maxInputTokens:limit},{id:"policy-limited"},{id:"backup"}];
  const {estimate,calls,run,saved} = await setup(t,n => n === 1 ? clipped() : answer("Finished."),{
    models,group:{automaticInputLimits:{"policy-limited":limit}}});
  const result = await run({prompt:await promptAtLimit(estimate,limit)});
  assert.equal(result.text,"Finished.");
  assert.deepEqual(calls.map(c => c.model),["primary","backup"]);
  assert.ok(estimateTokens(calls[0].messages)+estimateTokens(calls[0].tools) <= limit);
  assert.ok(estimateTokens(calls[1].messages)+estimateTokens(calls[1].tools) > limit);
  assert.doesNotMatch(JSON.stringify(calls[1]),/discarded-id|discarded\.txt|abandoned-argument-fragment/);
  const session = await saved();
  assert.deepEqual(session.restartTurns[0].providerFailures[0].fallbackDecision,{reason:"next_candidate",remainingCandidates:3});
});

test("a same-model recovery is not sent when the augmented request exceeds its context", async t => {
  const limit = 4096;
  const {estimate,calls,run,saved} = await setup(t,() => clipped(),{models:[{id:"primary",maxInputTokens:limit}]});
  await assert.rejects(run({model:"primary",prompt:await promptAtLimit(estimate,limit)}));
  assert.deepEqual(calls.map(c => c.model),["primary"]);
  const session = await saved();
  assert.equal(session.ledger.length,1);
  assert.deepEqual(session.failure.fallbackDecision,{reason:"no_eligible_backup",remainingCandidates:0});
});

for (const cancel of [false,true]) {
  test(`a budget gate before a smaller tool request records the undispatched retry (caller cancelled=${cancel})`, async t => {
    const controller = new AbortController();
    const pricing = {currency:"USD",inputPerMillion:1,outputPerMillion:5};
    const {calls,run,saved,workspace} = await setup(t,() => clipped("",{cost_usd:1.2}),{
      models:[{id:"primary",pricing},{id:"backup",pricing}]});
    let budgetPrompts = 0, editPrompts = 0;
    await assert.rejects(run({prompt:"Create the note.",signal:controller.signal,
      approveEdit() { editPrompts++; return true; },
      approveBudget() { budgetPrompts++; if (cancel) controller.abort(); return false; }}),
      cancel ? {name:"AbortError"} : {code:"BUDGET_REACHED"});
    assert.equal(budgetPrompts,1);
    assert.equal(editPrompts,0);
    assert.deepEqual(calls.map(c => c.model),["primary"]);
    const session = await saved();
    assert.equal(session.outcome,"cancelled");
    assert.deepEqual(session.ledger.map(c => [c.model,c.status,c.cost.amount]),[["primary","failed",1.2]]);
    assert.equal(session.restartTurns[0].metrics.model,"primary");
    assert.deepEqual(session.restartTurns[0].providerFailures.map(f => f.fallbackDecision),
      [{reason:cancel ? "cancelled" : "budget_declined",remainingCandidates:1}]);
    assert.doesNotMatch(JSON.stringify(session),/discarded\.txt|abandoned-argument-fragment/);
    await assert.rejects(fs.access(path.join(workspace,"discarded.txt")),{code:"ENOENT"});
  });
}

test("a queued user correction supersedes the clipped request without including its tool fragments", async t => {
  let pending = [];
  const note = {id:"clarification",text:"Change of plan. Reply briefly with the count."};
  const {calls,run,saved} = await setup(t,n => {
    if (n === 1) { pending = [note]; return clipped(); }
    return answer("Three.");
  });
  const received = [];
  const result = await run({prompt:"Create the note.",steering:{pending:() => pending,
    received(items) { received.push(...items); pending = []; }}});
  assert.equal(result.text,"Three.");
  assert.deepEqual(received,[note]);
  assert.equal(calls.length,2);
  assert.equal(calls[1].messages.at(-1).content,note.text);
  assert.deepEqual(calls[1].messages,calls[0].messages.concat({role:"user",content:note.text}));
  assert.doesNotMatch(JSON.stringify(calls[1]),/discarded-id|abandoned-argument-fragment/);
  const session = await saved();
  assert.equal(session.outcome,"complete");
  assert.deepEqual(session.messages.map(m => m.content),["Create the note.",note.text,"Three."]);
  assert.equal(session.restartTurns[0].providerFailures[0].fallbackDecision.reason,"user_steered");
});

test("visible text preceding a clipped native request is delivered once without replaying or dispatching it", async t => {
  const prefix = "I found three groups.";
  const {calls,run,saved,workspace} = await setup(t,() => clipped(prefix));
  let visible = "", editPrompts = 0;
  await assert.rejects(run({prompt:"Create the note.",onText:text => { visible += text; },
    approveEdit() { editPrompts++; return true; }}));
  assert.equal(visible,prefix);
  assert.equal(editPrompts,0);
  assert.equal(calls.length,1);
  const session = await saved();
  assert.equal(session.outcome,"failed");
  assert.equal(session.restartTurns[0].lastFailedCompletion.visibleTextEmitted,true);
  assert.doesNotMatch(JSON.stringify(session),/discarded-id|abandoned-argument-fragment/);
  await assert.rejects(fs.access(path.join(workspace,"discarded.txt")),{code:"ENOENT"});
});
