import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { turnDiagnostics } from "../packages/engine/reports.js";
import { readSession } from "../packages/engine/sessions.js";

const privateMarker = "fixture-hidden-reasoning";
const prompt = "Use input.txt to write five separate Markdown plans.";
const files = Array.from({length:5}, (_,i) => ({path:`plan-${i+1}.md`,content:`Plan ${i+1}\n`}));

function reply(message, finish_reason = "stop", prompt_tokens = 20, completion_tokens = 10) {
  return Response.json({choices:[{message,finish_reason}],usage:{prompt_tokens,completion_tokens}});
}

function limited(finish = "length", output = 4096) {
  const packets = [{choices:[{delta:{content:"  ",reasoning_content:privateMarker}}]},
    {choices:[{delta:{},finish_reason:finish}]}, {choices:[],usage:{prompt_tokens:52568,completion_tokens:output}}];
  return new Response(packets.map(p => "data: " + JSON.stringify(p) + "\n\n").join("") + "data: [DONE]\n\n",
    {status:200,headers:{"content-type":"text/event-stream"}});
}

function tool(id, name, args) {
  return {id,type:"function",function:{name,arguments:JSON.stringify(args)}};
}

async function setup(t, respond, config = {}, budget = {currency:"USD",amount:1}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-empty-output-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(dir,"data"), workspace = path.join(dir,"repo"), profilePath = path.join(dir,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace,"input.txt"),"Evidence from disk.");
  const models = ["primary","backup","reserve"].map(id => ({id,contextWindow:200000}));
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},models,
    defaultProfile:"main",profiles:[{id:"main",pool:models.map(m => m.id),rules:[]}],...config}));
  const engine = await createEngine({home,profilePath});
  const scope = {workspace,...await engine.setConversationBudget({workspace,budget})};
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,{body}) => {
    assert.equal(new URL(url).hostname,"localhost");
    calls.push(JSON.parse(body));
    return respond(calls.length,calls.at(-1));
  });
  return {calls,workspace,run:options => engine.run({...scope,prompt,...options}),
    estimate:text => engine.estimateContext({...scope,prompt:text}),
    saved:() => readSession(home,workspace,scope.sessionId),
    async report() {
      const report = await engine.reportConversation({...scope,description:"Synthetic output-limit reproduction."});
      return JSON.parse(await fs.readFile(report.path,"utf8"));
    }};
}

test("Frontier regenerates an empty 4096-token response after eleven tool rounds and can deliver the files", async t => {
  const ids = [], writes = [];
  const f = await setup(t,(n,body) => {
    if (n <= 11) {
      const reads = Array.from({length:n <= 2 ? 3 : 2},(_,i) => {
        const id = "read-" + n + "-" + i;
        ids.push(id);
        return tool(id,"read_file",{path:"input.txt"});
      });
      return reply({tool_calls:reads},"tool_calls");
    }
    if (n === 12) return limited();
    if (n === 13) {
      assert.equal(body.max_completion_tokens,65536);
      assert.ok(body.tools.some(def => def.function.name === "write_file"));
      assert.deepEqual(body.messages.filter(m => m.role === "tool").map(m => m.tool_call_id),ids);
      assert.match(body.messages.at(-1).content,/output limit/);
      assert.doesNotMatch(JSON.stringify(body.messages),/exact last character|fixture-hidden-reasoning/);
      return reply({tool_calls:files.map((file,i) => tool("write-" + i,"write_file",file))},"tool_calls");
    }
    assert.equal(n,14);
    assert.equal(body.max_completion_tokens,undefined);
    assert.equal(body.tools,undefined);
    return reply({content:"Saved the five plans."});
  });
  let visible = "";
  const result = await f.run({approveEdit(change) { writes.push(change.path); return true; },onText(text) { visible += text; }});
  assert.equal(visible,"Saved the five plans.");
  assert.equal(result.text,visible);
  assert.deepEqual(f.calls.map(c => c.model),[...Array(12).fill("primary"),"backup","backup"]);
  assert.deepEqual(writes,files.map(file => file.path));
  for (const file of files) assert.equal(await fs.readFile(path.join(f.workspace,file.path),"utf8"),file.content);
  const session = await f.saved();
  assert.equal(session.restartTurns[0].metrics.toolCalls,29);
  assert.equal(session.ledger.length,14);
  assert.ok(session.ledger.every(row => row.status === "success"));
  assert.equal(session.ledger[11].usage.outputTokens,4096);
  assert.deepEqual(session.messages.filter(m => m.role === "assistant" && !m.tool_calls).map(m => m.content),[visible]);
  const report = await f.report();
  assert.deepEqual(report.emptyOutputLimits,[{finishReason:"length",responseHttpStatus:200,observedOutputTokens:4096,requestedOutputTokens:65536,
    fallbackDecision:{reason:"next_candidate",remainingCandidates:2}}]);
  assert.equal(report.providerFailures,undefined);
  assert.doesNotMatch(JSON.stringify([report,session]),/fixture-hidden-reasoning/);
});

test("an automatic retry sends the smaller backup's own output ceiling", async t => {
  const models = [
    {id:"primary",contextWindow:200000,maxOutputTokens:64000},
    {id:"backup",contextWindow:200000,maxOutputTokens:2048}
  ];
  const f = await setup(t,(n,body) => {
    if (n === 1) {
      assert.equal(body.model,"primary");
      assert.equal(body.max_completion_tokens,64000);
      return limited("length",4096);
    }
    assert.equal(n,2);
    assert.equal(body.model,"backup");
    assert.equal(body.max_completion_tokens,2048);
    return reply({content:"Recovered."});
  },{models,profiles:[{id:"main",pool:models.map(m => m.id),rules:[]}]});
  assert.equal((await f.run()).text,"Recovered.");
});

test("a pinned tool-free handoff retries max_tokens once and meters both empty completions", async t => {
  const f = await setup(t,(n,body) => {
    if (n === 1) return reply({tool_calls:[tool("sample","read_file",{path:"input.txt"})]},"tool_calls");
    assert.ok(n <= 3);
    assert.equal(body.tools,undefined);
    return limited("max_tokens",n === 2 ? 4096 : 8192);
  },{maxToolRounds:1});
  await assert.rejects(f.run({model:"primary"}),/output limit again/);
  const session = await f.saved();
  assert.deepEqual(f.calls.map(c => c.model),["primary","primary","primary"]);
  assert.equal(f.calls[2].max_completion_tokens,8192);
  assert.doesNotMatch(JSON.stringify(f.calls[2].messages),/exact last character|complete tool call now/);
  assert.equal(session.outcome,"failed");
  assert.equal(session.restartTurns[0].metrics.toolCalls,1);
  assert.deepEqual(session.ledger.map(c => [c.status,c.usage.outputTokens]),[["success",10],["success",4096],["success",8192]]);
  assert.ok(!session.messages.some(m => m.role === "assistant" && !m.tool_calls));
  const report = await f.report();
  assert.deepEqual(report.emptyOutputLimits,[
    {finishReason:"max_tokens",responseHttpStatus:200,observedOutputTokens:4096,
      fallbackDecision:{reason:"retry_empty_output",remainingCandidates:0}},
    {finishReason:"max_tokens",responseHttpStatus:200,observedOutputTokens:8192,requestedOutputTokens:8192,
      fallbackDecision:{reason:"empty_output_retry_exhausted",remainingCandidates:0}}]);
  assert.equal(report.providerFailures,undefined);
});

test("a steering correction after a blank output supersedes the undispatched retry", async t => {
  let pending = [];
  const note = {id:"clarification",text:"Change of plan. Answer only with the number."};
  const f = await setup(t,n => {
    if (n === 1) { pending = [note]; return limited(); }
    assert.equal(n,2);
    return reply({content:"Five."});
  });
  const result = await f.run({steering:{pending:() => pending,received() { pending = []; }}});
  assert.equal(result.text,"Five.");
  assert.deepEqual(f.calls.map(c => c.model),["primary","primary"]);
  assert.deepEqual(f.calls[1].messages,f.calls[0].messages.concat({role:"user",content:note.text}));
  assert.equal(f.calls[1].max_completion_tokens,65536);
  assert.equal((await f.report()).emptyOutputLimits[0].fallbackDecision.reason,"user_steered");
});

test("the budget gate can decline an empty-output retry before dispatch", async t => {
  const pricing = {currency:"USD",inputPerMillion:100,outputPerMillion:0};
  const f = await setup(t,() => limited(),{models:["primary","backup","reserve"].map(id => ({id,pricing}))});
  let asked = 0;
  await assert.rejects(f.run({approveBudget() { asked++; return false; }}),{code:"BUDGET_REACHED"});
  assert.equal(asked,1);
  assert.deepEqual(f.calls.map(c => c.model),["primary"]);
  assert.equal((await f.saved()).ledger[0].status,"success");
  const report = await f.report();
  assert.equal(report.lastOutcome,"cancelled");
  assert.deepEqual(report.emptyOutputLimits[0].fallbackDecision,{reason:"budget_declined",remainingCandidates:2});
});

test("steering during approval of a new budget cancels the prepared retry before the model request", async t => {
  const pricing = {currency:"USD",inputPerMillion:20,outputPerMillion:0};
  const f = await setup(t,n => n === 1 ? limited() : reply({content:"Three."}),
    {models:["primary","backup","reserve"].map(id => ({id,pricing}))});
  const note = {id:"new-question",text:"Change of plan. Count the inputs."};
  let pending = [], approvals = 0;
  const result = await f.run({approveBudget() { approvals++; pending = [note]; return true; },
    steering:{pending:() => pending,received() { pending = []; }}});
  assert.equal(approvals,1);
  assert.equal(result.text,"Three.");
  assert.deepEqual(f.calls.map(c => c.model),["primary","primary"]);
  assert.deepEqual(f.calls[1].messages,f.calls[0].messages.concat({role:"user",content:note.text}));
  assert.equal(f.calls[1].max_completion_tokens,65536);
  assert.deepEqual((await f.report()).emptyOutputLimits[0].fallbackDecision,{reason:"user_steered",remainingCandidates:2});
});

test("cancelling after a blank output is accounted stops the turn before regeneration", async t => {
  const controller = new AbortController();
  const f = await setup(t,() => limited());
  await assert.rejects(f.run({signal:controller.signal,onUsageChanged() { if (f.calls.length) controller.abort(); }}),{name:"AbortError"});
  assert.deepEqual(f.calls.map(c => c.model),["primary"]);
  const report = await f.report();
  assert.equal(report.lastOutcome,"cancelled");
  assert.deepEqual(report.emptyOutputLimits[0].fallbackDecision,{reason:"cancelled",remainingCandidates:2});
});

test("an empty retry cannot exceed a pinned model's input limit including the new instruction", async t => {
  const limit = 4096;
  const f = await setup(t,() => limited(),{models:[{id:"primary",maxInputTokens:limit},{id:"backup"},{id:"reserve"}]});
  const base = (await f.estimate(prompt)).estimatedTokens;
  const filled = prompt + ".".repeat((limit - base) * 4);
  await assert.rejects(f.run({model:"primary",prompt:filled}),/output limit/);
  assert.deepEqual(f.calls.map(c => c.model),["primary"]);
  assert.deepEqual((await f.report()).emptyOutputLimits[0].fallbackDecision,{reason:"no_eligible_backup",remainingCandidates:0});
});

test("an empty response and a clipped repair fall through to the last untried model without forwarding fragments", async t => {
  const f = await setup(t,n => {
    if (n === 1) return limited();
    if (n === 3) return reply({content:"Evidence recovered."});
    return reply({tool_calls:[{id:"discarded",type:"function",function:{name:"write_file",arguments:'{"path":"private-fragment'}}]},"length");
  });
  assert.equal((await f.run()).text,"Evidence recovered.");
  const report = await f.report();
  assert.equal(report.emptyOutputLimits[0].fallbackDecision.reason,"next_candidate");
  assert.equal(report.providerFailures[0].fallbackDecision.reason,"next_candidate");
  assert.deepEqual(f.calls.map(c => c.model),["primary","backup","reserve"]);
  assert.doesNotMatch(JSON.stringify([f.calls,report,await f.saved()]),/private-fragment/);
});

test("imported empty-output evidence is bounded and excludes untrusted fields", () => {
  const good = {finishReason:"length",responseHttpStatus:200,observedOutputTokens:4096,requestedOutputTokens:8192,
    fallbackDecision:{reason:"retry_empty_output",remainingCandidates:0}};
  const unsafe = {finishReason:"max_tokens",responseHttpStatus:701,requestedOutputTokens:"secret",observedOutputTokens:-3,
    fallbackDecision:{reason:"secret",remainingCandidates:1},model:"secret",text:"secret"};
  const data = [...Array(30).fill({...good,details:"secret"}),{finishReason:"secret"},unsafe];
  const diagnostics = turnDiagnostics({outcome:"in_progress",restartTurns:[{emptyOutputLimits:data}]});
  assert.equal(diagnostics.emptyOutputLimits.length,15);
  assert.deepEqual(diagnostics.emptyOutputLimits[0],good);
  assert.deepEqual(diagnostics.emptyOutputLimits.at(-1),{finishReason:"max_tokens"});
  assert.doesNotMatch(JSON.stringify(diagnostics),/secret/);
});

function clippedWrite(output) {
  return reply({tool_calls:[{id:"discarded",type:"function",
    function:{name:"write_file",arguments:'{"path":"discarded.txt","content":"discarded-fragment'}}]},"length",87577,output);
}

test("a resumed automatic turn keeps the successful backup's larger allowance across fresh tool rounds", async t => {
  const output = "ai_output/prompts/test-timestamp/";
  const plans = files.map(file => ({...file,path:output + file.path}));
  const index = {path:output + "index.md",content:"Five verified plans."};
  const f = await setup(t,(n,body) => {
    if (n === 1) return reply({content:"Earlier turn complete."});
    if (n <= 7) {
      const count = n === 2 ? 3 : n === 3 ? 2 : 1;
      return reply({tool_calls:Array.from({length:count},(_,i) => tool("sample-" + n + "-" + i,"read_file",{path:"input.txt"}))},"tool_calls");
    }
    if (n === 8) return limited();
    if (n === 9) {
      assert.equal(body.model,"backup");
      assert.equal(body.max_completion_tokens,65536);
      return reply({tool_calls:[index,...plans].map((file,i) => tool("write-" + i,"write_file",file))},"tool_calls",80988,7713);
    }
    if (n === 10) {
      assert.equal(body.model,"backup");
      if (body.max_completion_tokens !== 65536) return clippedWrite(4096);
      const receipts = body.messages.filter(m => m.role === "tool").slice(-6);
      assert.deepEqual(receipts.map(m => m.content),[index,...plans].map(file => "Wrote " + file.path));
      return reply({tool_calls:[tool("verify-index","read_file",{path:index.path})]},"tool_calls",87577,5100);
    }
    if (n === 11) {
      assert.equal(body.max_completion_tokens,65536);
      return reply({content:"Saved the index and five plans."});
    }
    assert.equal(n,12);
    assert.equal(body.max_completion_tokens,65536);
    return reply({content:"Fresh turn."});
  });
  const granted = [];
  await assert.rejects(fs.stat(path.join(f.workspace,output)),{code:"ENOENT"});
  await f.run({prompt:"Earlier question."});
  const result = await f.run({approveEdit(change) { granted.push(change.path); return true; }});
  assert.equal(result.text,"Saved the index and five plans.");
  assert.deepEqual(granted,[index.path,...plans.map(v => v.path)]);
  const session = await f.saved();
  assert.ok(session.ledger.every(row => row.status === "success"));
  assert.equal(session.restartTurns[1].metrics.toolCalls,16);
  for (const file of [...plans,index])
    assert.equal(await fs.readFile(path.join(f.workspace,file.path),"utf8"),file.content);
  assert.doesNotMatch(JSON.stringify(session),/discarded-fragment/);
  assert.equal((await f.run({prompt:"New unrelated task."})).text,"Fresh turn.");
});

test("one committed edit unlocks a second separate repair; a third clipping episode stops", async t => {
  const f = await setup(t,(n,body) => {
    if (n === 1) return limited();
    if (n === 2 || n === 4) {
      assert.equal(body.max_completion_tokens,n === 2 ? 65536 : 73728);
      return reply({tool_calls:[tool("written-" + n,"write_file",{path:n+".md",content:"Generated " + n})]},
        "tool_calls",80988,n === 2 ? 7713 : 10400);
    }
    assert.ok(n === 3 || n === 5);
    assert.equal(body.max_completion_tokens,n === 3 ? 65536 : 73728);
    return clippedWrite(body.max_completion_tokens);
  });
  const approvals = [];
  await assert.rejects(f.run({model:"primary",approveEdit(change) { approvals.push(change.path); return true; }}),/output limit again/);
  assert.deepEqual(approvals,["2.md","4.md"]);
  assert.deepEqual(f.calls.map(c => c.model),Array(5).fill("primary"));
  assert.equal(await fs.readFile(path.join(f.workspace,"2.md"),"utf8"),"Generated 2");
  assert.equal(await fs.readFile(path.join(f.workspace,"4.md"),"utf8"),"Generated 4");
  const report = await f.report();
  assert.deepEqual(report.providerFailures.map(e => e.fallbackDecision.reason),["retry_smaller_tool_call","tool_retry_exhausted"]);
  assert.equal(report.lastFailedCompletion.requestedOutputTokens,73728);
  assert.equal((await f.saved()).restartTurns[0].metrics.toolCalls,2);
});

test("invalid paths and contents, denied and unchanged writes do not authorize a second repair", async t => {
  const f = await setup(t,(n,body) => {
    if (n === 1) return limited();
    if (n === 2) return reply({tool_calls:[
      tool("bad-destination","write_file",{path:"../escaped.md",content:"bad"}),
      tool("bad-contents","write_file",{path:"malformed.md",content:{invalid:true}}),
      tool("no-approval","write_file",{path:"denied.md",content:"denied"}),
      tool("no-change","write_file",{path:"input.txt",content:"Evidence from disk."}),
    ]},"tool_calls",80988,7713);
    assert.equal(n,3);
    assert.equal(body.max_completion_tokens,65536);
    return clippedWrite(65536);
  });
  await assert.rejects(f.run({model:"primary",approveEdit(change) { return change.path === "input.txt"; }}),/output limit again/);
  assert.deepEqual((await fs.readdir(f.workspace)).sort(),["input.txt"]);
  const saved = await f.saved();
  assert.equal(saved.restartTurns[0].metrics.toolCalls,4);
  assert.deepEqual(saved.messages.filter(m => m.role === "tool").map(m => m.tool_call_id),["bad-destination","bad-contents","no-approval","no-change"]);
  const report = await f.report();
  assert.equal(report.providerFailures[0].fallbackDecision.reason,"tool_retry_exhausted");
});

test("an ordinary fallback candidate does not inherit another model's recovered allowance", async t => {
  const f = await setup(t,(n,body) => {
    if (n === 1) return limited("length",65536);
    if (n === 2) {
      assert.equal(body.max_completion_tokens,73728);
      return reply({tool_calls:[tool("read","read_file",{path:"input.txt"})]},"tool_calls",80988,7713);
    }
    if (n === 3) {
      assert.equal(body.model,"backup");
      assert.equal(body.max_completion_tokens,73728);
      return new Response("service unavailable",{status:503});
    }
    assert.equal(n,4);
    assert.notEqual(body.model,"backup");
    assert.equal(body.max_completion_tokens,65536);
    return reply({content:"Done."});
  });
  assert.equal((await f.run()).text,"Done.");
});

test("a steering correction clears an allowance earned by the preceding tool batch", async t => {
  let pending = [];
  const note = {id:"new-work",text:"Change of plan, answer briefly."};
  const f = await setup(t,(n,body) => {
    if (n === 1) return limited("length",65536);
    if (n === 2) {
      assert.equal(body.max_completion_tokens,73728);
      return reply({tool_calls:[tool("write","write_file",files[0])]},"tool_calls",80988,7713);
    }
    assert.equal(n,3);
    assert.equal(body.max_completion_tokens,65536);
    assert.equal(body.messages.at(-1).content,note.text);
    return reply({content:"Done."});
  });
  const result = await f.run({approveEdit() { pending = [note]; return true; },
    steering:{pending:() => pending,received() { pending = []; }}});
  assert.equal(result.text,"Done.");
});

test("the retained output allowance is clamped as fresh tool results consume measured headroom", async t => {
  const f = await setup(t,(n,body) => {
    if (n === 1) return limited();
    if (n === 2) {
      assert.equal(body.max_completion_tokens,65536);
      return reply({tool_calls:[tool("write","write_file",{path:"new.md",content:"x".repeat(8000)})]},
        "tool_calls",192000,7713);
    }
    assert.equal(n,3);
    assert.ok(body.max_completion_tokens > 0 && body.max_completion_tokens < 8000,body.max_completion_tokens);
    return reply({content:"Done."});
  });
  assert.equal((await f.run({approveEdit:() => true})).text,"Done.");
});

test("only file-capable Act main requests start at the large output budget", async t => {
  const cases = [
    {mode:"ask",write:false},
    {mode:"plan",write:true},
    {mode:"act",toolsEnabled:false,write:false},
    {mode:"act",model:"primary",write:true,limit:65536},
    {mode:"act",write:true,limit:65536},
  ];
  const f = await setup(t,(n,body) => {
    const expected = cases[n-1];
    assert.equal(body.tools?.some(def => def.function.name === "write_file") ?? false,expected.write);
    assert.equal(body.max_completion_tokens,expected.limit);
    return reply({content:"Done."});
  });
  for (const {mode,model,toolsEnabled} of cases) assert.equal((await f.run({mode,model,toolsEnabled})).text,"Done.");
});

test("a small writable model starts and retries at its physical output ceiling", async t => {
  const models = [{id:"small",contextWindow:200000,maxOutputTokens:6000}];
  const f = await setup(t,(n,body) => {
    assert.equal(body.max_completion_tokens,6000);
    if (n === 1) return limited("length",6000);
    assert.match(JSON.stringify(body.messages),/short, complete tool call/);
    return reply({content:"Done."});
  },{models,profiles:[{id:"main",pool:["small"],rules:[]}]});
  assert.equal((await f.run({model:"small"})).text,"Done.");
  assert.equal(f.calls.length,2);
});

test("a backup with no output headroom for the measured input is skipped without dispatch", async t => {
  const models = [{id:"primary",contextWindow:200000},{id:"tight",contextWindow:12000}];
  const f = await setup(t,n => n === 1 ? limited() : reply({content:"Done."}),
    {models,profiles:[{id:"main",pool:["primary","tight"],rules:[]}]});
  assert.equal((await f.run()).text,"Done.");
  assert.deepEqual(f.calls.map(c => [c.model,c.max_completion_tokens]),[["primary",65536],["primary",65536]]);
  assert.equal((await f.report()).emptyOutputLimits[0].fallbackDecision.reason,"retry_empty_output");
});

test("writable Act reserves input at the higher cache rate and limits output to remaining USD", async t => {
  const pricing = {currency:"USD",inputPerMillion:2,cacheReadPerMillion:0.2,cacheWritePerMillion:12,outputPerMillion:100};
  const models = [{id:"priced",contextWindow:200000,maxOutputTokens:64000,pricing}];
  const f = await setup(t,n => {
    if (n === 1) return Response.json({choices:[{message:{tool_calls:[tool("sample","read_file",{path:"input.txt"})]},finish_reason:"tool_calls"}],
      usage:{prompt_tokens:12000,completion_tokens:400,cost_usd:0.7}});
    return reply({content:"Done."});
  },{models,profiles:[{id:"main",pool:["priced"],rules:[]}]});
  const estimate = (await f.estimate(prompt)).estimatedTokens;
  const first = Math.floor(((1 - Math.ceil(estimate * 1.1) * 12 / 1000000) * 1000000) / 100);
  await f.run({model:"priced"});
  assert.equal(f.calls[0].max_completion_tokens,first);
  assert.ok(first > 0 && first < 10000);
  const next = f.calls[1].max_completion_tokens;
  assert.ok(next > 0 && next <= Math.floor((300000 - Math.ceil(12000 * 1.1) * 12) / 100),next);
});

test("a budget too small for writable input asks for an increase before spending", async t => {
  const pricing = {currency:"USD",inputPerMillion:20,cacheWritePerMillion:25,outputPerMillion:30};
  const models = [{id:"priced",maxOutputTokens:64000,pricing}];
  const f = await setup(t,() => reply({content:"Done."}),{models,profiles:[{id:"main",pool:["priced"],rules:[]}]},{currency:"USD",amount:0.001});
  const approvals = [];
  await assert.rejects(f.run({approveBudget:pause => { approvals.push(pause); return false; }}),{code:"BUDGET_REACHED"});
  assert.equal(f.calls.length,0);
  assert.equal(approvals[0].spent,0);
  assert.ok(approvals[0].next > 0.001);
  assert.equal((await f.run({approveBudget:() => true})).text,"Done.");
  assert.equal(f.calls.length,1);
  assert.ok(f.calls[0].max_completion_tokens > 0 && f.calls[0].max_completion_tokens < 64000);
});

test("different budget currencies do not invent conversion rates for a catalog ceiling", async t => {
  const pricing = {currency:"USD",inputPerMillion:5,outputPerMillion:25};
  const models = [{id:"priced",maxOutputTokens:64000,pricing}];
  const f = await setup(t,() => reply({content:"Done."}),{models,profiles:[{id:"main",pool:["priced"],rules:[]}]},{currency:"EUR",amount:0.001});
  await f.run({approveBudget() { assert.fail("unexpected cross-currency comparison"); }});
  assert.equal(f.calls[0].max_completion_tokens,64000);
});
