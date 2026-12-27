import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import {setup} from "./package-fixture.js";
import fixture from "../../../tests/conversation-fixture.cjs";
import catalog from "../../../tests/scoped-edit-fixture.cjs";
import sample from "../../../tests/attachment-fixture.cjs";

const exec = promisify(execFile);

test("packaged CLI manages app guidance, project corrections and the learning setting",async t=>{
  const {workspace,json,run}=await setup(t);
  const folder=await workspace("memory levels"), other=await workspace("unrelated");
  const memory=(args,root=folder)=>json(["memory",...args,"--workspace",root]);
  assert.match((await memory(["app"])).text,/Ask supports inspection/);
  assert.equal((await memory(["learn-off"])).learnFromProjectErrors,false);
  assert.equal((await memory(["learn-on"])).learnFromProjectErrors,true);
  assert.equal((await memory(["collect-off"])).learnFromTurns,false);
  assert.equal((await memory(["collect-on"])).learnFromTurns,true);
  const learn=root=>json(["run","--workspace",root,"--prompt",fixture.prompts.preference]);
  const saved=await learn(folder);
  assert.deepEqual(saved.memoryOutcome.counts,{project:0,global:1});
  const [first]=saved.memoryUpdates;
  assert.equal((await memory(["view","--id",first.id])).text,fixture.prompts.preference);
  assert.equal(first.scope,"user");
  assert.equal((await memory(["view","--id",first.id],other)).text,fixture.prompts.preference);
  const file=await memory(["path","--scope","user"]);
  assert.match(file,/personal\.md$/);
  await fs.unlink(file);
  const removed=await learn(other);
  assert.equal(removed.memoryUpdates,undefined);
  assert.deepEqual(removed.memoryOutcome.reasons,["removed"]);
  const args=["run","--workspace",folder,"--prompt","Hello"];
  const plain=await run(args);
  assert.match(plain.err,/No new memory saved.*No eligible decision/);
  assert.doesNotMatch(plain.out,/memory saved/i);
  const stream=await run([...args,"--stream"]);
  const terminal=JSON.parse(stream.out.trimEnd().split(/\r?\n/).at(-1));
  assert.equal(terminal.type,"result");
  assert.deepEqual(terminal.memoryOutcome.reasons,["noMatch"]);
  const note=await memory(["add","--scope","project","--text","Use the fixture configuration"]);
  assert.equal((await memory(["list","--scope","workspace"]))[0].id,note.id);
  const lesson=await memory(["correct","--target","lint","--symptom","Configuration missing","--remedy","Restore fixture"]);
  assert.equal(lesson.status,"user-confirmed");
  assert.equal((await memory(["lessons"]))[0].evidence[0].kind,"correction");
  assert.deepEqual(await memory(["lessons"],other),[]);
  assert.equal((await memory(["correct","--id",lesson.id,"--remedy","Run fixture setup"])).remedy,"Run fixture setup");
  await memory(["forget","--id",lesson.id]);
  assert.deepEqual(await memory(["lessons"]),[]);
});

test("packaged sessions keeps multiline prompt titles in a single listing row",async t=>{
  const {workspace,run,json}=await setup(t);
  const root=await workspace("multiline session titles");
  const scope=["--workspace",root], prompt="Review this function:\r\n\treturn result;";
  const {sessionId}=await json(["run",...scope,"--stdin"],{input:prompt});
  const [record]=await json(["sessions",...scope]);
  assert.equal(record.title,prompt);
  const listing=await run(["sessions",...scope]);
  assert.equal(listing.code,0,listing.err);
  assert.equal(listing.out.trimEnd(),sessionId+"\tReview this function: return result;");
});

test("packaged interactive chat accepts another prompt after recoverable input and turn failures",async t=>{
  const {workspace,home,run,json,requests,profile}=await setup(t);
  const shim=path.join(home,"chat-terminal.cjs");
  await fs.writeFile(shim,"process.stdin.isTTY = true; process.stderr.isTTY = true;\n");
  const env={NODE_OPTIONS:"--require="+JSON.stringify(shim)};
  await t.test("project workflow expansion, editing, cancellation and send",async()=>{
    const root=await workspace("release workflow"), directory=path.join(root,".codefactory","workflows");
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,"release-check.md"),"Release $ARGUMENTS\nVerify tests.");
    assert.deepEqual(await json(["workflows","--workspace",root]),["release-check"]);
    const expanded=await json(["workflows","--workspace",root,"--prompt","/release-check v2 $&"]);
    assert.equal(expanded.draft,"Release v2 $&\nVerify tests.");
    const prior=requests.length;
    const result=await run(["chat","--workspace",root],{env,chatLines:["/release-check v1","/cancel","/release-check v2","/edit 2 Verify packages.","/send","/exit"]});
    assert.equal(result.code,0,result.err);
    assert.deepEqual(requests.slice(prior).map(request=>request.messages.at(-1).content),["Release v2\nVerify packages."]);
    const [{sessionId}]=await json(["sessions","--workspace",root]);
    const scope=["--workspace",root,"--session",sessionId];
    await json(["run",...scope,"--prompt","Keep the release label exactly: V2.","--no-tools"]);
    const compacted=await json(["compact",...scope,"--through-turn","1"]);
    assert.equal(compacted.compaction.covered,2);
    await json(["run",...scope,"--prompt","Continue.","--no-tools"]);
    assert.ok(requests.at(-1).messages.some(message=>message.content==="Keep the release label exactly: V2."));
  });
  await t.test("an edited workflow can be corrected after local validation rejects its send",async()=>{
    const root=await workspace("correct workflow draft"), directory=path.join(root,".codefactory","workflows");
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,"design.md"),"/model missing Draft the design.\nUse the selected language.");
    const prior=requests.length;
    const result=await run(["chat","--workspace",root],{env,chatLines:[
      "/design","/edit 2 Use Rust.","/send","/edit 1 /model standard Draft the design.","/send","/exit",
    ]});
    assert.equal(result.code,0,result.err);
    assert.match(result.err,/unknown.*model/i);
    assert.deepEqual(requests.slice(prior).map(request=>request.messages.at(-1).content),["Draft the design.\nUse Rust."]);
  });
  await t.test("a workflow recorded before a provider failure is sent only once",async()=>{
    const root=await workspace("accepted workflow draft"), directory=path.join(root,".codefactory","workflows");
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,"retry.md"),"provider failure");
    const prior=requests.length;
    const result=await run(["chat","--workspace",root],{env,chatLines:["/retry","/send","resume","/exit"]});
    assert.equal(result.code,0,result.err);
    assert.match(result.err,/HTTP 503/);
    assert.deepEqual(requests.slice(prior).map(request=>request.messages.at(-1).content),["provider failure","resume"]);
  });
  for (const [label,first,diagnostic] of [
    ["blank input","   "],["compact before starting","/compact",/conversation/i],
    ["execute before starting","/execute",/saved plan/i],["provider failure","provider failure",/HTTP 503/],
  ]) {
    await t.test(label,async()=>{
      const root=await workspace(label);
      const prior=requests.length;
      const result=await run(["chat","--workspace",root],{env,chatLines:[first,"resume","/exit"]});
      assert.equal(result.code,0,result.err);
      if (diagnostic) assert.match(result.out+result.err,diagnostic);
      else assert.doesNotMatch(result.err,/Provide a prompt/);
      assert.match(result.out,/continued/);
      const sessions=await json(["sessions","--workspace",root]);
      assert.equal(sessions.length,1);
      const expected=first==="provider failure"?[first,"resume"]:["resume"];
      assert.deepEqual(requests.slice(prior).map(body=>body.messages.at(-1).content),expected);
      const page=await json(["history","--workspace",root,"--session",sessions[0].sessionId]);
      assert.deepEqual(page.entries.filter(row=>row.role==="user").map(row=>row.text),expected);
    });
  }
  await t.test("manual compaction honors the chat model after turn-specific overrides",async()=>{
    const root=await workspace("compaction model"), config=JSON.parse(await fs.readFile(profile,"utf8"));
    config.models.push({id:"worker"});
    config.compaction={strategy:"summary",summaryModel:"worker"};
    const selectedProfile=path.join(home,"compaction-model.json");
    await fs.writeFile(selectedProfile,JSON.stringify(config));
    const prior=requests.length;
    const result=await run(["chat","--workspace",root,"--config",selectedProfile,"--model","standard"],
      {env,chatLines:["/model worker First step.","/model worker Second step.","/compact","resume","/exit"]});
    assert.equal(result.code,0,result.err);
    const turns=requests.slice(prior);
    assert.match(turns[2].messages[0].content,/^Summarize earlier/);
    assert.deepEqual(turns.map(body=>body.model),["worker","worker","standard","standard"]);
  });
  for (const available of [true,false]) {
    await t.test("captionless image on a "+(available?"successful":"failed")+" first turn",async()=>{
      const root=await workspace("image-"+available);
      await fs.writeFile(path.join(root,"swatch.png"),sample.png);
      const config=JSON.parse(await fs.readFile(profile,"utf8"));
      config.models.find(model=>model.id==="standard").images=available;
      config.models.find(model=>model.id==="unavailable").images=!available;
      config.profiles[0].pool=["standard","unavailable"];
      await fs.writeFile(profile,JSON.stringify(config));
      const prior=requests.length;
      const result=await run(["chat","--workspace",root,"--image","swatch.png"],{env,chatLines:["","resume","/exit"]});
      assert.equal(result.code,0,result.err);
      if (available) assert.ok(result.out.includes(sample.imageOnlyAnswer));
      else assert.match(result.err,/HTTP 503/);
      assert.match(result.out,/continued/);
      const turns=requests.slice(prior);
      assert.equal(turns.length,2);
      assert.ok(Array.isArray(turns[0].messages.at(-1).content));
      assert.equal(turns[1].messages.at(-1).content,"resume");
      assert.equal(turns[1].messages.some(message=>Array.isArray(message.content)),false);
    });
  }
});

test("packaged CLI uses scoped instructions, bounded reads and a reviewed exact edit",async t=>{
  const {workspace,profile,home,json}=await setup(t);
  const root=await workspace("catalog project");
  const userFile=path.join(home,"guidance.md");
  await catalog.seed(root,userFile);
  const config=JSON.parse(await fs.readFile(profile,"utf8"));
  config.rules={userFiles:[userFile]};
  await fs.writeFile(profile,JSON.stringify(config));
  const sources=await json(["rules","--workspace",root,"--path",catalog.target]);
  assert.deepEqual(sources.sources.map(source=>source.path),["User file 1","AGENTS.md","catalog/AGENTS.md"]);
  const args=["run","--workspace",root,"--prompt",catalog.prompt];
  assert.equal((await json(args)).text,catalog.declined);
  await catalog.verifyFile(root,catalog.before);
  assert.equal((await json([...args,"--approve-edits"])).text,catalog.accepted);
  await catalog.verifyFile(root,catalog.after);
});
const git = (root, ...args) => exec("git", ["-C", root, ...args], {windowsHide:true});

test("packaged CLI manages private conversation workflows across processes",async t=>{
  const {json, workspace, profile, home, requests} = await setup(t);
  const a = await workspace("conversation"), b = await workspace("other");
  const config = JSON.parse(await fs.readFile(profile,"utf8"));
  config.compaction={strategy:"basic",inputTokens:2048,threshold:0.9};
  await fs.writeFile(profile,JSON.stringify(config));
  const options = {env:{PATH:process.env.PATH}};
  const cli = (args, root=a, timeout) => json([...args,"--workspace",root],{...options,timeout});

  const first = await cli(["run","--mode","ask","--prompt",fixture.prompts.ask,"--approve-edits"]);
  await assert.rejects(fs.access(path.join(a,"workflow.txt")),{code:"ENOENT"});
  const session = ["--session",first.sessionId];
  assert.equal((await cli(["state",...session])).mode,"ask");
  await cli(["mode",...session,"--mode","plan"]);
  await cli(["run",...session,"--prompt",fixture.prompts.plan,"--approve-edits"]);
  const state = await cli(["state",...session]);
  assert.equal(state.mode,"plan");
  assert.equal(await fs.readFile(state.planPath,"utf8"),fixture.plan);
  assert.ok(path.relative(home,state.planPath).split(path.sep)[0] !== "..");
  const count = requests.length;
  await cli(["mode",...session,"--mode","act"]);
  assert.equal(requests.length,count);
  await assert.rejects(fs.access(path.join(a,"workflow.txt")),{code:"ENOENT"});
  await cli(["execute-plan",...session,"--approve-edits"]);
  assert.equal(await fs.readFile(path.join(a,"workflow.txt"),"utf8"),fixture.contents);

  await cli(["compact",...session]);
  assert.ok((await cli(["state",...session])).compactionCount>=1);
  const costs = await cli(["cost",...session]);
  const report = await cli(["report",...session,"--description","Check conversation workflows"]);
  const diagnostic=JSON.parse(await fs.readFile(report.path,"utf8"));
  assert.deepEqual(diagnostic.cost,costs);
  assert.equal(diagnostic.transcript,undefined);

  const user = await cli(["memory","add","--scope","user","--text",fixture.userNote,"--apply","always"]);
  const local = await cli(["memory","add","--scope","workspace","--text",fixture.workspaceNote]);
  assert.equal(local.applyMode,"relevant");
  assert.equal((await cli(["memory","edit","--scope","workspace","--id",local.id,"--apply","always"])).text,fixture.workspaceNote);
  assert.equal((await cli(["run","--prompt",fixture.prompts.remember])).text,fixture.userNote+" "+fixture.workspaceNote);
  assert.equal((await cli(["run","--prompt",fixture.prompts.remember],b)).text,fixture.userNote);
  await cli(["memory","remove","--scope","workspace","--id",local.id]);
  await cli(["memory","remove","--scope","user","--id",user.id]);
  assert.equal((await cli(["run","--prompt",fixture.prompts.remember])).text,"No fixture notes.");

  const selectedFile = path.join(home,"selected.json"), content = JSON.stringify(fixture.importFile());
  await fs.writeFile(selectedFile,content);
  const imported = await cli(["import","--file",selectedFile]);
  assert.equal(imported.imported,true);
  const sidePrompt = "How many colors did we consider?";
  const side=await cli(["run","--session",imported.sessionId,"--side-question","--prompt",sidePrompt]);
  const history=await cli(["history","--session",imported.sessionId]);
  assert.deepEqual(history.entries.filter(row=>row.sideQuestion).map(row=>row.text),[sidePrompt,side.text]);
  assert.equal((await cli(["run","--session",imported.sessionId,"--prompt",fixture.prompts.continue])).text,"Amber confirmed.");
  assert.ok(requests.at(-1).messages.every(row=>row.content!==sidePrompt));
  assert.equal(await fs.readFile(selectedFile,"utf8"),content);
  assert.equal((await cli(["sessions"],b)).some(row=>row.sessionId===imported.sessionId),false);

  await git(a,"init","-b","main");
  await git(a,"config","user.name","Example");
  await git(a,"config","user.email","dev@example.invalid");
  await git(a,"config","core.autocrlf","false");
  await fs.writeFile(path.join(a,"workflow.txt"),"from base\n");
  await git(a,"add","-A");
  await git(a,"commit","-m","Fixture base");
  const tree = await cli(["worktree","create","--title","Workflow task"]);
  const target=["--id",tree.id];
  assert.ok((await cli(["worktree","list"])).some(t=>t.id===tree.id));
  const isolated=await cli(["run","--prompt",fixture.prompts.write,"--approve-edits"],tree.workspace);
  assert.equal(await fs.readFile(path.join(a,"workflow.txt"),"utf8"),"from base\n");
  assert.equal(await fs.readFile(path.join(tree.workspace,"workflow.txt"),"utf8"),fixture.contents);
  assert.equal((await cli(["worktree","inspect",...target])).changed,true);
  // Applying and removing validate the checkout with multiple Git processes.
  await cli(["worktree","apply",...target,"--confirm",tree.id],a,60000);
  assert.equal(await fs.readFile(path.join(a,"workflow.txt"),"utf8"),fixture.contents);
  assert.equal((await git(a,"diff","--cached","--name-only")).stdout.trim(),"workflow.txt");
  await git(tree.workspace,"commit","-am","Save work");
  await cli(["worktree","remove",...target,"--confirm",tree.id],a,60000);
  assert.deepEqual(await cli(["worktree","list"]),[]);
  assert.ok((await cli(["sessions"])).some(row=>row.sessionId===isolated.sessionId));
});

test("packaged JSONL import retains measured currencies, cache counts and reported totals",async t=>{
  const {workspace,home,json,requests}=await setup(t);
  const root=await workspace("imported usage"), file=path.join(home,"usage.jsonl");
  const rows=[
    {role:"user",content:"Review the changes."},
    {role:"assistant",content:"Reviewed.",metrics:{
      inputTokens:80,outputTokens:20,totalTokens:115,cachedInputTokens:25,cacheWriteTokens:8,cost:0.21,currency:"EUR",
    }},
    {role:"user",content:"And the tests?"},
    {role:"assistant",content:"Passed.",metrics:{tokensIn:12,tokensOut:4,cacheReads:0,cost:0.05}},
  ];
  await fs.writeFile(file,rows.map(row=>JSON.stringify(row)).join("\n"));
  const scope=["--workspace",root];
  const {sessionId}=await json(["import",...scope,"--file",file]);
  const cost=await json(["cost",...scope,"--session",sessionId]);
  assert.deepEqual(cost.currencies.map(group=>[group.currency,group.measured]),[["EUR",0.21],["USD",0.05]]);
  assert.deepEqual(cost.tokens,{inputTokens:92,outputTokens:24,totalTokens:131,cachedInputTokens:25,cacheWriteTokens:8});
  assert.equal(cost.calls,2);
  assert.equal(requests.length,0);
});
