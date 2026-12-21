import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { productVersion, turnDiagnostics, writeReport } from "../packages/engine/reports.js";
import { secondaryText } from "../packages/engine/suggestions.js";
import { fileTurnFailure, issueReporting, prepareIssue, publishIssue } from "../packages/engine/issues.js";
import { withSession } from "../packages/engine/sessions.js";

test("the engine advertises the same release version as every packaged client",async () => {
  for (const name of ["package.json","apps/desktop/package.json","apps/editor/package.json"]) {
    const manifest = JSON.parse(await fs.readFile(new URL("../"+name,import.meta.url),"utf8"));
    assert.equal(productVersion,manifest.version,name);
  }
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
  const providerDetails = {code:"invalid_value",type:"synthetic-private-model",
    param:"/private/home/.config/profile.json",reason:"prompt ".repeat(12000),raw:"private response"};
  assert.deepEqual(turnDiagnostics({...session,failure:{...failure,providerDetails}}).failure,
    {...failure,providerDetails:{code:"invalid_value"}});
  assert.deepEqual(turnDiagnostics({...session,failure:{...failure,providerDetails:["private response"]}}).failure,failure);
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
