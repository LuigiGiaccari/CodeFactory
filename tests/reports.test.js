import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { productVersion, turnDiagnostics, writeReport } from "../packages/engine/reports.js";
import { recordProviderFailure, safeFallbackDecision } from "../packages/engine/fallback-diagnostics.js";
import { secondaryText } from "../packages/engine/suggestions.js";
import { fileTurnFailure, issueReporting, prepareIssue, publishIssue } from "../packages/engine/issues.js";
import { createEngine } from "../packages/engine/index.js";
import { readSession, withSession } from "../packages/engine/sessions.js";

test("the engine advertises the same release version as every packaged client",async () => {
  for (const name of ["package.json","apps/desktop/package.json","apps/editor/package.json"]) {
    const manifest = JSON.parse(await fs.readFile(new URL("../"+name,import.meta.url),"utf8"));
    assert.equal(productVersion,manifest.version,name);
  }
});

test("a statusless in-band provider error is identified in the session and default private report",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-transport-report-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const home=path.join(root,"data"), workspace=path.join(root,"repo"), profilePath=path.join(root,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  t.mock.method(globalThis,"fetch",async()=>Response.json({error:{message:"private-gateway-detail"}}));
  const engine=await createEngine({home,profilePath});
  let sessionId;
  await assert.rejects(engine.run({workspace,prompt:"Private user request."}),error=>{
    sessionId=error.sessionId;
    return error.name==="ProviderError";
  });
  const session=await readSession(home,workspace,sessionId);
  assert.equal(session.failure.transportReason,"provider_error");
  assert.equal(session.failure.responseHttpStatus,200);
  assert.equal(session.failure.httpStatus,undefined);
  assert.equal(session.failure.retryable,false);
  assert.equal(session.failure.visibleTextEmitted,false);
  const report=await engine.reportConversation({workspace,sessionId,description:"Provider request failed."});
  const serialized=await fs.readFile(report.path,"utf8");
  assert.deepEqual(JSON.parse(serialized).failure,session.failure);
  assert.doesNotMatch(serialized,/private-gateway-detail|Private user request/i);
});

for (const cancelled of [false,true]) {
  test(`an in-progress journal records the first failed call before terminal handling (caller cancelled=${cancelled})`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-first-failure-"));
    t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
    const home = path.join(dir,"data"), workspace = path.join(dir,"repo"), profilePath = path.join(dir,"profile.json");
    await fs.mkdir(workspace);
    const config = {version:1,connection:{baseURL:"http://localhost"},models:[{id:"private-primary"},{id:"private-backup"}],
      defaultProfile:"main",profiles:[{id:"main",pool:["private-primary","private-backup"],rules:[]}]};
    await fs.writeFile(profilePath,JSON.stringify(config));
    const engine = await createEngine({home,profilePath});
    const controller = new AbortController();
    let requests = 0, snapshot;
    t.mock.method(globalThis,"fetch",async () => {
      requests++;
      if (requests > 1) return Response.json({choices:[{message:{content:"Reply from backup."},finish_reason:"stop"}]});
      if (cancelled) {
        controller.abort();
        throw new DOMException("private abort text","AbortError");
      }
      const packets = [{choices:[{delta:{},finish_reason:"pause_turn"}]},
        {error:{status:503,type:"service_unavailable",message:"private-gateway-body"}}];
      return new Response(packets.map(p => "data: " + JSON.stringify(p) + "\n\n").join(""),
        {headers:{"content-type":"text/event-stream"}});
    });
    // Inspect the exact unpublished replacement left behind if the writer dies
    // between writing a failed-call ledger row and renaming its manifest.
    const rename = fs.rename.bind(fs);
    t.mock.method(fs,"rename",async (source,destination) => {
      if (!snapshot && destination.endsWith(".json") && destination.includes(path.sep+"sessions"+path.sep)) {
        const pending = JSON.parse(await fs.readFile(source,"utf8"));
        if (pending.outcome === "in_progress" && pending.ledger.at(-1)?.status === "failed") snapshot = pending;
      }
      return rename(source,destination);
    });
    const running = engine.run({workspace,prompt:"Private prompt.",toolsEnabled:false,signal:controller.signal});
    if (cancelled) await assert.rejects(running,{name:"AbortError"});
    else assert.equal((await running).text,"Reply from backup.");
    assert.ok(snapshot);
    assert.equal(requests,cancelled ? 1 : 2);
    const detail = cancelled
      ? {type:"caller_cancelled",visibleTextEmitted:false,retryable:false,fallbackDecision:{reason:"cancelled",remainingCandidates:1}}
      : {type:"provider",transportReason:"provider_error",httpStatus:503,responseHttpStatus:200,visibleTextEmitted:false,
        retryable:true,providerDetails:{type:"service_unavailable"},finishReason:"pause_turn"};
    assert.deepEqual(snapshot.ledger.at(-1).failure, detail);
    assert.deepEqual(snapshot.restartTurns.at(-1).lastFailedCompletion, detail);
    // Imported journals can bypass the serializer. The report must validate again.
    snapshot.restartTurns.at(-1).lastFailedCompletion = {...detail,stack:"private-trace",model:"private-model-id",
      providerDetails:{...detail.providerDetails,raw:"private-admin-token"}};
    const report = await writeReport({home,config,workspace,session:snapshot,cost:{calls:1},description:"Investigate interruption."});
    const serialized = await fs.readFile(report.path,"utf8");
    const diagnostic = JSON.parse(serialized);
    assert.equal(diagnostic.lastOutcome,"in_progress");
    assert.equal(diagnostic.failure,undefined);
    assert.equal(diagnostic.providerFailures,undefined);
    assert.deepEqual(diagnostic.lastFailedCompletion,detail);
    assert.doesNotMatch(serialized,/private-|Private prompt|localhost|Reply from backup/);
    const terminal = await readSession(home,workspace,snapshot.sessionId);
    const decided = cancelled ? {reason:"cancelled",remainingCandidates:1} : {reason:"next_candidate",remainingCandidates:1};
    assert.deepEqual(terminal.restartTurns.at(-1).lastFailedCompletion,{...detail,fallbackDecision:decided});
    assert.deepEqual(terminal.ledger[0].failure,{...detail,fallbackDecision:decided});
  });
}

test("untrusted last failed completion fields cannot disclose private strings or an earlier turn", () => {
  const turn = {lastFailedCompletion:{type:"provider",httpStatus:"503",responseHttpStatus:-1,retryable:"yes",
    visibleTextEmitted:"yes",transportReason:"private-reason",finishReason:"private-stop",providerDetails:{code:"private-code"},
    fallbackDecision:{reason:"private-backup",remainingCandidates:1},stack:"private-stack"}};
  const session = {outcome:"in_progress",restartTurns:[turn]};
  assert.deepEqual(turnDiagnostics(session).lastFailedCompletion,{type:"provider",finishReason:"other"});
  assert.equal(turnDiagnostics({...session,restartTurns:[turn,{}]}).lastFailedCompletion,undefined);
  assert.equal(turnDiagnostics({...session,restartTurns:[{lastFailedCompletion:{type:"private-type"}}]}).lastFailedCompletion,undefined);
});

test("private reports omit messages and tool output by default, redact explicit transcripts, and require reviewed contents for GitHub", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-report-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const config = {connection:{baseURL:"https://service.example.invalid/v1",headers:{"X-Deployment":"fixture-tenant"}},models:[{id:"synthetic-private-model"}],
    reporting:{githubRepository:"example/project"}};
  const session = {sessionId:"test-session",outcome:"failed",failure:{type:"provider",httpStatus:503,raw:"private service response"},
    messages:[{role:"user",content:"<thinking>user example</thinking> private prompt, api_key=synthetic-secret"},
      {role:"assistant",content:"<think>internal provider prefix</think>\nVisible answer."},{role:"tool",content:"private file contents"}]};
  const params = {home,config,session,cost:{calls:1},description:"synthetic-private-model errored at service.example.invalid fixture-tenant "+home};
  const saved = await writeReport(params);
  const text = await fs.readFile(saved.path,"utf8");
  for (const value of ["private prompt","private file contents","synthetic-private-model","service.example.invalid","synthetic-secret","fixture-tenant",JSON.stringify(home).slice(1,-1)]) assert.ok(!text.includes(value));
  assert.equal(JSON.parse(text).failure.httpStatus,503);
  const explicit = await writeReport({...params,includeTranscript:true});
  const withText = await fs.readFile(explicit.path,"utf8");
  const transcript = JSON.parse(withText).transcript;
  assert.match(transcript[0].text, /^<thinking>user example<\/thinking> private prompt/);
  assert.equal(transcript[1].text,"Visible answer.");
  assert.ok(!withText.includes("internal provider prefix") && !withText.includes("private service response"));
  assert.ok(!withText.includes("synthetic-secret") && !withText.includes("private file contents"));
  const preview = await prepareIssue(home,config,saved.reportId);
  let submissions = 0;
  const submit = async args => {
    submissions++;
    assert.ok(args.includes("github.com/example/project"));
    assert.equal(await fs.readFile(args.at(-1),"utf8"),preview.body);
    return "https://github.com/example/project/issues/42";
  };
  await assert.rejects(publishIssue(home,config,saved.reportId,"incorrect",submit),/Review/);
  assert.equal(submissions,0);
  const created = await publishIssue(home,config,saved.reportId,preview.previewId,submit);
  assert.equal(created.url,"https://github.com/example/project/issues/42");
  assert.deepEqual(await publishIssue(home,config,saved.reportId,preview.previewId,submit),created);
  assert.equal(submissions,1);
  const other = { ...config, reporting:{githubRepository:"example/elsewhere"} };
  await assert.rejects(publishIssue(home,other,saved.reportId,preview.previewId,submit),/Review/);
});

test("imported failure metadata only exposes recognized provider fields", () => {
  const failure = {type:"provider",httpStatus:400,retryable:false};
  const session = {outcome:"failed",failure};
  assert.deepEqual(turnDiagnostics(session).failure,failure);
  for (const unsafe of [
    {transportReason:"private/raw-response",visibleTextEmitted:"true",responseHttpStatus:"200"},
    {transportReason:{reason:"timeout"},visibleTextEmitted:1,responseHttpStatus:999,receivedToolCalls:true},
  ]) assert.deepEqual(turnDiagnostics({...session,failure:{...failure,...unsafe}}).failure,failure);
  const providerDetails = {code:"invalid_value",type:"synthetic-private-model",
    param:"/private/home/.config/profile.json",reason:"prompt ".repeat(12000),raw:"private response"};
  assert.deepEqual(turnDiagnostics({...session,failure:{...failure,providerDetails}}).failure,
    {...failure,providerDetails:{code:"invalid_value"}});
  assert.deepEqual(turnDiagnostics({...session,failure:{...failure,providerDetails:["private response"]}}).failure,failure);
});

test("fallback diagnostics expose only recognized decisions and integer candidate counts", () => {
  const valid = {reason:"fixed_model", remainingCandidates:0};
  assert.deepEqual(safeFallbackDecision({...valid, model:"private-model"}), valid);
  for (const reason of ["__proto__", "private-model", 0, null]) assert.equal(safeFallbackDecision({...valid,reason}), undefined);
  for (const count of [NaN, Infinity, -1, 1.5, 65536, "3", null]) {
    assert.equal(safeFallbackDecision({...valid,remainingCandidates:count}), undefined);
  }
  const decision = (outcome, type, fallbackDecision) =>
    turnDiagnostics({outcome, failure:{type,fallbackDecision}}).failure?.fallbackDecision;
  assert.deepEqual(decision("failed","provider",{...valid, message:"private"}), valid);
  assert.equal(decision("failed","failed",valid), undefined);
  assert.equal(decision("complete","provider",valid), undefined);
  const cancelled = {reason:"cancelled", remainingCandidates:2};
  assert.deepEqual(decision("cancelled","cancelled",cancelled), cancelled);
  assert.equal(decision("failed","provider",cancelled), undefined);
  assert.equal(decision("cancelled","cancelled",valid), undefined);
  const declined = {reason:"budget_declined", remainingCandidates:1};
  assert.deepEqual(decision("cancelled","cancelled",declined), declined);
  assert.equal(decision("failed","provider",declined), undefined);
});

test("recovered turns report their bounded, sanitized provider fallback history", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-fallback-report-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const turn = {};
  const error = {name:"ProviderError", transportReason:"stream_ended", visibleTextEmitted:false,
    responseHttpStatus:200, message:"private-message", model:"private-model"};
  const decision = {reason:"next_candidate", remainingCandidates:1, model:"private-model"};
  recordProviderFailure(turn, Error("private-message"), decision);
  recordProviderFailure(turn, {name:"AbortError"}, decision);
  recordProviderFailure(turn, error, {...decision,reason:"private-reason"});
  assert.deepEqual(turn, {});
  for (let count = 18; count >= 2; count--) {
    recordProviderFailure(turn, error, {...decision, remainingCandidates:count});
  }
  assert.equal(turn.providerFailures.length, 16);
  assert.equal(turn.providerFailures[0].fallbackDecision.remainingCandidates, 17);
  assert.equal(turn.earlierProviderFailuresOmitted, true);
  assert.ok(!JSON.stringify(turn).includes("private-"));

  // An imported journal can bypass recordProviderFailure, including its length limit.
  const dirty = {...turn.providerFailures.at(-1), fallbackDecision:decision, message:"private-message",
    model:"private-model", responseHttpStatus:600, transportReason:"private-reason", visibleTextEmitted:"yes"};
  const session = {sessionId:"example", outcome:"complete", messages:[], restartTurns:[{
    providerFailures:[...turn.providerFailures,dirty], earlierProviderFailuresOmitted:"private-marker"
  }]};
  const config = {connection:{baseURL:"https://service.example.invalid"},models:[]};
  const saved = await writeReport({home, config, session, cost:{calls:17}, description:"Recovered"});
  const text = await fs.readFile(saved.path, "utf8");
  const report = JSON.parse(text);
  assert.ok(!text.includes("private-"));
  assert.equal(report.failure, undefined);
  assert.equal(report.providerFailures.length, 16);
  assert.equal(report.earlierProviderFailuresOmitted, true);
  assert.deepEqual(report.providerFailures[0], {transportReason:"stream_ended", responseHttpStatus:200,
    visibleTextEmitted:false, fallbackDecision:{reason:"next_candidate", remainingCandidates:16}});
  assert.deepEqual(report.providerFailures.at(-1), {fallbackDecision:{reason:"next_candidate", remainingCandidates:1}});
  session.restartTurns.push({});
  assert.equal(turnDiagnostics(session).providerFailures, undefined);
  assert.equal(turnDiagnostics(session).earlierProviderFailuresOmitted, undefined);
});

test("large report previews keep the issue small and bind consented local files to the review", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-report-files-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const config = {connection:{baseURL:"https://service.example.invalid"},models:[]};
  const session = {sessionId:"example",messages:[
    {role:"user",content:"long transcript ".repeat(6000)},
    {role:"assistant",content:"api_key=synthetic-secret"},
    {role:"tool",content:"private tool result"}]};
  const input = {home,config,session,cost:{calls:1},description:"Investigate a long conversation."};
  const saved = await writeReport({...input,includeTranscript:true});
  const [preview,second] = await Promise.all([prepareIssue(home,config,saved.reportId),prepareIssue(home,config,saved.reportId)]);
  assert.deepEqual(preview,second);
  assert.deepEqual(preview.attachments.map(file => file.name),["diagnostics.json","conversation.txt"]);
  const [diagnostics,conversation] = preview.attachments;
  assert.equal(JSON.parse(await fs.readFile(diagnostics.path,"utf8")).transcript,undefined);
  const text = await fs.readFile(conversation.path,"utf8");
  assert.ok(text.includes(session.messages[0].content));
  assert.doesNotMatch(text,/synthetic-secret|private tool result/);
  assert.equal(Buffer.byteLength(text),conversation.bytes);
  assert.ok(preview.body.length < 500 && preview.body.includes(saved.reportId));
  assert.ok(!preview.body.includes(home) && !preview.body.includes("long transcript"));
  await fs.appendFile(conversation.path,"Additional context.\n");
  await assert.rejects(publishIssue(home,config,saved.reportId,preview.previewId,()=>assert.fail("stale confirmation")),
    {message:/Review/,definitelyUnsent:true});
  const refreshed = await prepareIssue(home,config,saved.reportId);
  assert.notEqual(refreshed.previewId,preview.previewId);
  let submissions = 0;
  const submit = async args => {
    submissions++;
    assert.equal(await fs.readFile(args.at(-1),"utf8"),refreshed.body);
    return "https://github.com/LuigiGiaccari/CodeFactory/issues/42";
  };
  const result = await publishIssue(home,config,saved.reportId,refreshed.previewId,submit);
  assert.deepEqual(result.attachments,refreshed.attachments);
  assert.deepEqual(await publishIssue(home,config,saved.reportId,refreshed.previewId,submit),result);
  assert.equal(submissions,1);
  const privateReport = await writeReport(input);
  const inline = await prepareIssue(home,config,privateReport.reportId);
  const files = await prepareIssue(home,config,privateReport.reportId,true);
  assert.equal(inline.attachments,undefined);
  assert.notEqual(files.previewId,inline.previewId);
  assert.deepEqual(files.attachments.map(file=>file.name),["diagnostics.json"]);
});

test("oversized diagnostics are split into individually readable uploadable UTF-8 parts", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-report-parts-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const config = {connection:{baseURL:"https://service.example.invalid"},models:[]};
  const saved = await writeReport({home,config,session:{sessionId:"old",messages:[]},cost:{calls:1},description:"Large historical report."});
  const record=JSON.parse(await fs.readFile(saved.path,"utf8"));
  record.details="🛠".repeat(5_000_002);
  await fs.writeFile(saved.path,JSON.stringify(record));
  const preview=await prepareIssue(home,config,saved.reportId);
  assert.deepEqual(preview.attachments.map(file=>file.name),["diagnostics-001.txt","diagnostics-002.txt"]);
  const parts=[];
  for (const file of preview.attachments) {
    assert.ok(file.bytes <= 20_000_000);
    parts.push(new TextDecoder("utf-8",{fatal:true}).decode(await fs.readFile(file.path)));
  }
  assert.deepEqual(JSON.parse(parts.join("")),record);
});

test("automatic reporting binds consent to a chat and repository, shares only failure metadata, and reuses the issue on retry", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-auto-issue-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home = path.join(tmp,"private"), workspace = path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const sessionId = await withSession(home,workspace,undefined,async (session,_root,save) => {
    session.messages.push({role:"user",content:"fixture-private-transcript"});
    await save();
    return session.sessionId;
  });
  const config = {reporting:{githubRepository:"example/project"}};
  const fields = {workspace,sessionId,failure:{type:"provider",httpStatus:503,message:"fixture-private-error"}};
  let submissions = 0;
  const fakeGitHub = async args => {
    submissions++;
    const body = await fs.readFile(args.at(-1),"utf8");
    assert.ok(body.includes("HTTP 503") && body.includes("CodeFactory"));
    for (const secret of [sessionId,workspace,fields.failure.message,"fixture-private-transcript"]) assert.ok(!body.includes(secret));
    return "https://github.com/example/project/issues/42";
  };
  assert.equal(await fileTurnFailure(home,config,fields,fakeGitHub),undefined);
  await assert.rejects(issueReporting(home,config,{...fields,repository:"example/other",enabled:true}),/Review/);
  await issueReporting(home,config,{...fields,repository:"example/project",enabled:true});
  const first = await fileTurnFailure(home,config,fields,fakeGitHub);
  assert.equal(first.url,"https://github.com/example/project/issues/42");
  assert.equal((await issueReporting(home,config,fields)).lastUrl,first.url);
  assert.deepEqual(await fileTurnFailure(home,config,fields,fakeGitHub),first);
  assert.equal(await fileTurnFailure(home,{reporting:{githubRepository:"example/other"}},fields,fakeGitHub),undefined);
  await issueReporting(home,config,{...fields,repository:"example/project",enabled:false});
  assert.equal(await fileTurnFailure(home,config,fields,fakeGitHub),undefined);
  assert.equal(submissions,1);
});

test("reports and secondary prompts redact private MCP environment values", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-report-mcp-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const reference = "CODEFACTORY_TEST_REPORT_CREDENTIAL";
  const previous = process.env[reference];
  process.env[reference] = "fixture-inherited-value";
  t.after(() => { if (previous === undefined) delete process.env[reference]; else process.env[reference] = previous; });
  const config = {connection:{baseURL:"https://service.example.invalid"},models:[],
    mcpServers:{"private-fixture":{env:{USER_TOKEN:"fixture-direct-value",VERBOSE:"1"},envFrom:{API_TOKEN:reference}}}};
  const echo = "fixture-direct-value / fixture-inherited-value";
  assert.equal(secondaryText(config,[])(echo),"[redacted] / [redacted]");
  assert.equal(secondaryText(config,[])("Version 1.12"),"Version 1.12");
  const session = {sessionId:"example",messages:[{role:"assistant",content:echo}]};
  const report = await writeReport({home,config,session,cost:{calls:1},description:"private-fixture "+reference,includeTranscript:true});
  const data = JSON.parse(await fs.readFile(report.path,"utf8"));
  assert.equal(data.description,"[redacted] [redacted]");
  assert.equal(data.transcript[0].text,"[redacted] / [redacted]");
});

test("a report redacts the default workspace, and sharing recovers only from a definitively refused submission", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-issue-retry-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const config = {connection:{baseURL:"https://service.example.invalid"},models:[],reporting:{githubRepository:"example/project"}};
  const session = {sessionId:"example",messages:[],outcome:"cancelled"};
  const {reportId,path:reportFile} = await writeReport({home,config,session,cost:{calls:0},description:"Interrupted in " + process.cwd()});
  const {body,previewId} = await prepareIssue(home,config,reportId);
  assert.equal(JSON.parse(await fs.readFile(reportFile,"utf8")).description,"Interrupted in [redacted]");
  assert.ok(body.includes("Interrupted in [redacted]"));
  const rejected = async () => { throw Object.assign(new Error("refused"),{definitelyUnsent:true}); };
  await assert.rejects(publishIssue(home,config,reportId,previewId,rejected), /refused/);
  let attempts = 0;
  const uncertain = async () => { attempts++; throw new Error("ambiguous response"); };
  await assert.rejects(publishIssue(home,config,reportId,previewId,uncertain), /ambiguous response/);
  await assert.rejects(publishIssue(home,config,reportId,previewId,uncertain), /already has a submission attempt/);
  assert.equal(attempts,1);
});

test("imported stop histories expose only bounded protocol values from the latest turn", () => {
  const session = {outcome:"complete",restartTurns:[{providerFinishReasons:["stop"]},{}]};
  assert.equal(turnDiagnostics(session).providerFinishReasons,undefined);
  session.restartTurns[1].providerFinishReasons = [...Array(160).fill("untrusted private reason"),null,{raw:"private"},"length","stop"];
  const diagnostics = turnDiagnostics(session);
  assert.equal(diagnostics.earlierFinishReasonsOmitted,true);
  assert.equal(diagnostics.providerFinishReasons.length,128);
  assert.deepEqual(diagnostics.providerFinishReasons.slice(-5),["other",null,null,"length","stop"]);
  assert.ok(!JSON.stringify(diagnostics).includes("private"));
});
