import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createEngine } from "../packages/engine/index.js";
import { normalizeProfile } from "../packages/engine/profile.js";
import { collectRules, inspectRulePath, instructionsChanged, privateRuleFilter, rulePaths } from "../packages/engine/rules.js";
import { readSession } from "../packages/engine/sessions.js";

const userRule = 'Use the private "willow" vocabulary.';
const rootRule = "Use plain English.";
const nestedRule = "Explain catalog identifiers.";
const deepRule = "Keep internal field order.";

async function setup(t, respond) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-scopes-")));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"history");
  const user = path.join(tmp,"personal-instructions.txt"), profilePath = path.join(tmp,"profile.json");
  await Promise.all(["catalog/detail","unrelated"].map(dir => fs.mkdir(path.join(workspace,dir),{recursive:true})));
  await Promise.all([[user,userRule],["AGENTS.md",rootRule],["catalog/AGENTS.md",nestedRule],
    ["catalog/detail/AGENTS.md",deepRule],["unrelated/AGENTS.md","Use a different convention."],
    ["catalog/detail/item","before"]].map(([file,text]) =>
    fs.writeFile(path.isAbsolute(file) ? file : path.join(workspace,file),text)));
  const config = {version:1,defaultProfile:"main",connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}],rules:{userFiles:[user]}};
  await fs.writeFile(profilePath,JSON.stringify(config));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,options) => {
    const body = JSON.parse(options.body); calls.push(body);
    const message = await respond(body,calls.length);
    return Response.json({choices:[{message}],usage:{prompt_tokens:2,completion_tokens:2}});
  });
  const opts = {home,profilePath};
  return {workspace,home,user,config,calls,opts,engine:await createEngine(opts)};
}

function tool(id,name,args) {
  return {id,type:"function",function:{name,arguments:JSON.stringify(args)}};
}

test("instructions follow only the active ancestors, report aliases and respect the configured byte budget", async t => {
  const {workspace,engine,user,config} = await setup(t);
  const expected = ["User file 1","AGENTS.md","catalog/AGENTS.md","catalog/detail/AGENTS.md"];
  const paths = ["catalog/detail/item","catalog"];
  const info = await engine.effectiveRules({workspace,paths});
  assert.deepEqual(info.sources.map(s=>s.path),expected);
  assert.deepEqual(info.sources.map(s=>s.scope),["*",".","catalog","catalog/detail"]);
  assert.equal(info.truncated,false);
  assert.deepEqual((await engine.effectiveRules({workspace})).sources.map(s=>s.path),expected.slice(0,2));
  for (const marker of [user, userRule, rootRule]) assert.ok(!JSON.stringify(info).includes(marker));
  const full = await collectRules({root:workspace,paths,config});
  const positions = [userRule,rootRule,nestedRule,deepRule].map(rule=>full.prompt.indexOf(rule));
  assert.ok(positions.every((p,i)=> p >= 0 && (i === 0 || p > positions[i-1])));
  assert.ok(!full.prompt.includes("different convention"));
  await fs.writeFile(path.join(workspace,"AGENTS.md"),"文".repeat(30000));
  const clipped = await collectRules({root:workspace,paths,config:{rules:{maxTokens:125}}});
  assert.ok(clipped.truncated && Buffer.byteLength(clipped.prompt) <= 500);
  assert.ok(!clipped.prompt.includes("�") && clipped.prompt.includes(deepRule));
  const tiny = await collectRules({root:workspace,paths,config:{rules:{maxTokens:1}}});
  assert.throws(()=>instructionsChanged(tiny,tiny,paths[0]),/budget/);
  const off = await collectRules({root:workspace,paths,config:{rules:{maxTokens:0}}});
  assert.equal(instructionsChanged(off,off,paths[0]),false);
  assert.equal(off.prompt,"");
  assert.throws(()=>rulePaths(["../outside"]),/inside/);
  assert.throws(()=>rulePaths([user]),/relative/);
  for (const rules of [{userFiles:["./local"]},{userFiles:user},{maxTokens:1e10},{enabled:"true"},{execute:true}])
    assert.throws(()=>normalizeProfile({...config,rules}),/Invalid profile/);
  await assert.rejects(collectRules({root:workspace,config:{rules:{userFiles:[path.join(workspace,"AGENTS.md")]}}}),/outside/);
});

test("linked directories, hard-linked instruction files and binary inputs do not supply instruction text",async t => {
  const {workspace,config,user} = await setup(t);
  await fs.rm(path.join(workspace,"catalog/detail/AGENTS.md"));
  await fs.link(user,path.join(workspace,"catalog/detail/AGENTS.md"));
  await fs.writeFile(path.join(workspace,"catalog/AGENTS.md"),Buffer.from([0,31,255]));
  await fs.symlink(path.dirname(workspace),path.join(workspace,"linked-dir"),process.platform === "win32" ? "junction" : "dir");
  const rules = await collectRules({config,root:workspace,paths:["catalog/detail/item","linked-dir/project/catalog/detail"]});
  assert.deepEqual(rules.sources.map(s=>s.path),["AGENTS.md"]);
  assert.ok(!rules.prompt.includes(userRule));
});

test("the first completion applies instructions scoped to selected source paths", async t => {
  const {workspace,engine,calls} = await setup(t, () => ({content:"Reviewed."}));
  const selection = {kind:"selection",name:"catalog/detail/item",startLine:1,endLine:1,text:"before"};
  const attachments = [selection, {kind:"text",name:"unrelated/notes",text:"A note."}];
  await engine.run({workspace,mode:"ask",prompt:"Explain these lines.",attachments});
  assert.equal(calls.length,1);
  assert.ok(calls[0].messages[0].content.includes(nestedRule));
  assert.ok(calls[0].messages[0].content.includes(deepRule));
  assert.ok(!calls[0].messages[0].content.includes("different convention"));
  await engine.run({workspace,mode:"ask",prompt:"Read both scopes.",paths:["unrelated"],attachments});
  assert.ok(calls[1].messages[0].content.includes("different convention"));
  assert.ok(calls[1].messages[0].content.includes(deepRule));
  await engine.run({workspace,prompt:"Explain the text only.",toolsEnabled:false,attachments});
  assert.ok(!calls[2].messages[0].content.includes(rootRule));
  assert.ok(!calls[2].messages[0].content.includes(deepRule));
});

test("the model sees new scoped instructions before a blind edit, even in a read and edit batch",async t => {
  const file = "catalog/detail/item";
  const edit = tool("edit","replace_text",{path:file,oldText:"before",newText:"after"});
  const {workspace,engine,calls,opts,home,user,config} = await setup(t,(body,turn) => {
    if (turn === 1) return {tool_calls:[tool("read","read_file",{path:file}),edit]};
    if (turn === 2) return {tool_calls:[{...edit,id:"edit-again"}]};
    if (body.messages[0].content.startsWith("Summarize earlier")) return {content:"Completed the edit."};
    return {content:"Reviewed. " + userRule};
  });
  let approvals = 0;
  const result = await engine.run({workspace,prompt:"Fix the record.",approveEdit:() => {approvals++; return true;}});
  assert.equal(approvals,1);
  assert.equal(await fs.readFile(path.join(workspace,file),"utf8"),"after");
  assert.ok(!calls[0].messages[0].content.includes(nestedRule));
  assert.match(calls[1].messages.at(-1).content,/submit a fresh edit/);
  assert.ok(calls[1].messages[0].content.includes(deepRule));
  assert.ok(result.text.includes(userRule));
  const sessionId = result.sessionId, resumed = await createEngine(opts);
  assert.deepEqual((await resumed.effectiveRules({workspace,sessionId})).sources.map(s=>s.scope),["*",".","catalog","catalog/detail"]);
  await fs.writeFile(path.join(workspace,"catalog/AGENTS.md"),"New catalog instructions.");
  await resumed.run({workspace,sessionId,prompt:"Continue."});
  assert.ok(calls.at(-1).messages[0].content.includes("New catalog instructions."));
  assert.ok(!calls.at(-1).messages[0].content.includes(nestedRule));
  assert.equal((await resumed.compact({workspace,sessionId})).compacted,true);
  assert.ok(calls.at(-1).messages[0].content.startsWith("Summarize earlier"));
  assert.ok(!JSON.stringify(calls.at(-1)).includes("willow"));
  await fs.writeFile(user,"Use the updated private instructions.");
  const report = await resumed.reportConversation({workspace,sessionId,includeTranscript:true,description:"Check the edit."});
  const stored = JSON.stringify(await readSession(home,workspace,sessionId));
  assert.ok(!stored.includes("willow") && !stored.includes(nestedRule) && !stored.includes(user));
  assert.ok(!(await fs.readFile(report.path,"utf8")).includes("willow"));
  // A genuinely fresh CLI process resumes the compacted conversation with
  // the disk profile, the revised user file and the previous nested scope.
  let reopened;
  const server = http.createServer(async (req,res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    reopened = JSON.parse(data);
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({choices:[{message:{content:"Ready."}}]}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve=>server.close(resolve)); });
  config.connection.baseURL = "http://127.0.0.1:" + server.address().port;
  await fs.writeFile(opts.profilePath,JSON.stringify(config));
  const cli = fileURLToPath(new URL("../apps/cli/main.js",import.meta.url));
  const proc = await promisify(execFile)(process.execPath,[cli,"run","--workspace",workspace,"--session",sessionId,
    "--prompt","Resume after compaction.","--config",opts.profilePath,"--json"],{env:{...process.env,CODEFACTORY_HOME:home}});
  assert.equal(JSON.parse(proc.stdout).sessionId,sessionId);
  assert.ok(reopened.messages[0].content.includes("updated private instructions"));
  assert.ok(reopened.messages[0].content.includes(deepRule));
});

test("an instruction change during approval invalidates the previously reviewed edit",async t => {
  const file = "catalog/detail/item";
  const {workspace,engine,calls} = await setup(t,(_body,turn) => turn === 1 ?
    {tool_calls:[tool("write","write_file",{path:file,content:"wrong"})]} : {content:"Stopped."});
  await engine.run({workspace,paths:[file],prompt:"Update.",approveEdit:async () => {
    await fs.writeFile(path.join(workspace,"catalog/detail/AGENTS.md"),"A new instruction.");
    return true;
  }});
  assert.equal(await fs.readFile(path.join(workspace,file),"utf8"),"before");
  assert.match(calls[1].messages.at(-1).content,/submit a fresh edit/);
});

test("report filtering preserves normal short words while matching private literal punctuation", () => {
  const filter = privateRuleFilter(["x","a.b[0]"]);
  assert.equal(filter("max x height\nx\nUse a.b[0]"),"max x height\n[private instruction]\nUse [private instruction]");
});

test("disabling workspace tools sends personal instructions alone, even for an explicitly selected subtree",async t => {
  const {workspace,engine,calls} = await setup(t,()=>({content:"Ready."}));
  await engine.run({workspace,prompt:"Start.",toolsEnabled:false,paths:["catalog/detail/item"]});
  const body = calls[0];
  assert.ok(body.messages[0].content.includes(userRule));
  assert.ok(!body.tools?.length);
  for (const note of [rootRule,nestedRule,deepRule]) assert.ok(!body.messages[0].content.includes(note));
});

test("Plan mode reviews nested rules for .markdown, and escaped private tool arguments stay ephemeral",async t => {
  const file = "catalog/detail/notes.markdown";
  const {workspace,engine,calls,home,user} = await setup(t,(_body,turn) => turn < 3 ?
    {tool_calls:[tool("edit-"+turn,"write_file",{path:file,content:userRule})]} : {content:"Done."});
  let approvals = 0;
  const {sessionId} = await engine.run({workspace,mode:"plan",prompt:"Propose a note.",approveEdit:() => { approvals++; return false; }});
  assert.equal(approvals,1);
  assert.match(calls[1].messages.at(-1).content,/submit a fresh edit/);
  assert.ok(calls[1].messages[0].content.includes(deepRule));
  const saved = await readSession(home,workspace,sessionId);
  const proposals = saved.messages.flatMap(m => m.tool_calls || []);
  assert.deepEqual(proposals.map(c=>c.function.arguments),["{}","{}"]);
  const report = await engine.reportConversation({workspace,sessionId,includeTranscript:true,description:"Report " + userRule + " from " + user});
  const raw = await fs.readFile(report.path,"utf8");
  assert.ok(!raw.includes("willow") && !raw.includes("personal-instructions.txt"));
});

test("instruction lookup resolves copied references, honors literal names, and reports blocked parents",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-lookup-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"read me.txt");
  await fs.writeFile(file,"hello");
  assert.equal((await inspectRulePath(root,'"'+file+'":2:3')).name,"read me.txt");
  assert.equal((await inspectRulePath(root,"read me.txt#L2")).name,"read me.txt");
  await fs.writeFile(file+"#L2","literal");
  assert.equal((await inspectRulePath(root,"read me.txt#L2")).name,"read me.txt#L2");
  assert.equal((await inspectRulePath(root,"read me.txt/child")).blocked,"read me.txt");
  await assert.rejects(inspectRulePath(root,'"../outside#L9"'),/workspace/);
});
