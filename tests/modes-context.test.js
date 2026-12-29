import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";
import { compactContext, estimateTokens, projected } from "../packages/engine/context.js";
import { excerpt } from "../packages/engine/continuity.js";

async function setup(t, respond, compaction, profileOptions = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-mode-context-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"data"), file = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const calls = [];
  const server = http.createServer(async (req,res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    const body = JSON.parse(payload);
    calls.push(body);
    const reply = respond(body);
    res.setHeader("content-type","application/json");
    if (reply.error) { res.writeHead(reply.status || 400).end(JSON.stringify(reply)); return; }
    res.end(JSON.stringify({choices:[{message:reply}],usage:{prompt_tokens:4,completion_tokens:2}}));
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await fs.writeFile(file,JSON.stringify({version:1,defaultProfile:"main",connection:{
    baseURL:"http://127.0.0.1:"+server.address().port,stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}],compaction,...profileOptions}));
  return {workspace, home, calls, engine:await createEngine({profilePath:file,home})};
}

test("automatic routing moves to the next model when tool output crosses an input cost threshold", async t => {
  const {workspace,calls,engine} = await setup(t,body => body.messages.at(-1).role === "tool"
    ? {content:"finished"}
    : {tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"data.txt"}'}}]},
    undefined, {models:[{id:"small"},{id:"large"}],profiles:[{
      id:"main",pool:["small","large"],rules:[],automaticInputLimits:{small:3000}
    }]});
  await fs.writeFile(path.join(workspace,"data.txt"),"x".repeat(16000));
  const result = await engine.run({workspace,prompt:"Read data.txt"});
  assert.deepEqual(calls.map(call=>call.model),["small","large"]);
  assert.deepEqual(result.attempted,["small","large"]);
});

test("short follow-ups resume on a smaller model after an oversized previous user turn", async t => {
  const {workspace,home,engine,calls} = await setup(t,()=>({content:"Ready."}),{strategy:"basic"},
    {models:[{id:"sample",maxInputTokens:4096}]});
  const previous = "Review these observations. "+"sample row\n".repeat(4000);
  const next = "Verify the remaining row.";
  for (const withTool of [false,true]) {
    const id = await withSession(home,workspace,undefined,async(session,_root,save)=>{
      session.messages = Array.from({length:300},(_,i)=>({role:i%2?"assistant":"user",content:"Observation "+i}));
      session.messages.push({role:"user",content:previous});
      if (withTool) session.messages.push({role:"assistant",tool_calls:[{id:"r",type:"function",
        function:{name:"read_file",arguments:'{"path":"sample.txt"}'}}]},
        {role:"tool",tool_call_id:"r",content:"sample row"});
      session.messages.push({role:"assistant",content:"Recorded."});
      await save();
      return session.sessionId;
    });
    const result = await engine.run({workspace,sessionId:id,prompt:next,model:"sample",toolsEnabled:false});
    assert.equal(result.text,"Ready.");
    assert.equal(calls.at(-1).messages.at(-1).content,next);
    assert.ok(estimateTokens(calls.at(-1).messages)<=4096);
    assert.ok((await readSession(home,workspace,id)).messages.some(message=>message.content===previous));
  }
});

test("separate tool cycles can each recover from an unreported context limit", async t => {
  const read = index => ({tool_calls:[{id:"file-"+index,type:"function",
    function:{name:"read_file",arguments:JSON.stringify({path:index+".txt"})}}]});
  let rejections=0;
  const {workspace,home,engine,calls}=await setup(t,body=>{
    const last=body.messages.at(-1);
    if (last.role==="user") return read(0);
    if (estimateTokens(body.messages)+estimateTokens(body.tools)>8192) {
      rejections++;
      return {error:{code:"context_length_exceeded",message:"test limit"}};
    }
    return last.tool_call_id==="file-0" ? read(1) : {content:"Verified both endings."};
  },{strategy:"basic"});
  const contents=["first","second"].map(label=>label+"\n"+"data ".repeat(12000)+"\nend "+label);
  for (const [i,content] of contents.entries()) await fs.writeFile(path.join(workspace,i+".txt"),content);
  const result=await engine.run({workspace,prompt:"Inspect both files and verify their endings."});
  assert.equal(result.text,"Verified both endings.");
  assert.equal(result.compactionCount,2);
  assert.equal(rejections,2);
  assert.equal(calls.length,5);
  assert.match(calls.at(-1).messages.at(-1).content,/end second$/);
  const full=await readSession(home,workspace,result.sessionId);
  assert.deepEqual(full.messages.filter(message=>message.role==="tool").map(message=>message.content),contents);
});

test("a capped automatic route resumes a long journal and compacts new tool results within its cap", async t => {
  const cap=4096;
  const {workspace,home,engine,calls}=await setup(t,body=>body.messages.at(-1).role==="tool" ? {content:"Done."} :
    {tool_calls:[{id:"latest",type:"function",function:{name:"read_file",arguments:'{"path":"latest.txt"}'}}]},
    {strategy:"basic"},{profiles:[{id:"main",pool:["sample"],rules:[],automaticInputLimits:{sample:cap}}]});
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=Array.from({length:1200},(_,i)=>({role:i%2?"assistant":"user",content:"Observation "+i}));
    await save();
    return session.sessionId;
  });
  const content="row data\n".repeat(9000)+"END";
  await fs.writeFile(path.join(workspace,"latest.txt"),content);
  const fields={workspace,sessionId:id,prompt:"Read the latest file."};
  const preview=await engine.estimateContext(fields);
  assert.equal(preview.model,"sample");
  assert.equal(preview.inputLimit,cap);
  assert.equal(preview.overBudget,true);
  assert.equal(calls.length,0);
  const result=await engine.run(fields);
  assert.equal(result.text,"Done.");
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>estimateTokens(call.messages)+estimateTokens(call.tools)<=cap));
  assert.match(calls.at(-1).messages.at(-1).content,/END$/);
  const full=await readSession(home,workspace,id);
  assert.equal(full.messages.findLast(message=>message.role==="tool").content,content);
});

test("resuming dense history respects the routing preset's token estimate multiplier", async t=>{
  const {workspace,home,engine,calls}=await setup(t,()=>({content:"Ready."}),{strategy:"basic"},
    {models:[{id:"sample",maxInputTokens:8192}],profiles:[{id:"main",pool:["sample"],contextMultiplier:4,rules:[]}]});
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=Array.from({length:400},(_,i)=>({role:i%2?"assistant":"user",content:"測試".repeat(60)}));
    await save();
    return session.sessionId;
  });
  const result=await engine.run({workspace,sessionId:id,prompt:"Continue.",toolsEnabled:false});
  assert.equal(result.text,"Ready.");
  assert.ok(estimateTokens(calls[0].messages)*4<=8192);
});

test("an optimistic routing estimate still compacts tool output at the provider's declared window",async t=>{
  const capacity=8192;
  const {workspace,engine,calls}=await setup(t,body=>{
    if (body.messages.at(-1).role==="user")
      return {tool_calls:[{id:"r",type:"function",function:{name:"read_file",arguments:'{"path":"rows.txt"}'}}]};
    if (estimateTokens(body.messages)+estimateTokens(body.tools)>capacity)
      return {error:{code:"context_length_exceeded",message:"test limit"}};
    return {content:"Read all rows."};
  },{strategy:"basic"},{models:[{id:"sample",maxInputTokens:capacity}],
    profiles:[{id:"main",pool:["sample"],contextMultiplier:0.5,rules:[]}]});
  await fs.writeFile(path.join(workspace,"rows.txt"),"x".repeat(35000));
  assert.equal((await engine.run({workspace,prompt:"Read the rows."})).text,"Read all rows.");
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>estimateTokens(call.messages)+estimateTokens(call.tools)<=capacity));
});

test("Act permissions snapshot defaults for new tasks and keep previous tasks' own settings",async t => {
  const {workspace,home,engine} = await setup(t,() => ({content:"ok"}));
  const initial = {read:true,edit:false,commands:false,mcp:false,web:false,conversations:false};
  const full = {read:true,edit:true,commands:true,mcp:true,web:true,conversations:true};
  const manual = {read:false,edit:false,commands:false,mcp:false,web:false,conversations:false};
  const set = (scope,permissions,options={}) => engine.setActPermissions({workspace,scope,permissions,...options});
  assert.deepEqual(await engine.actPermissions({workspace}),{defaults:initial,current:initial});
  const old = await engine.run({workspace,mode:"ask",prompt:"First turn"});
  await withSession(home,workspace,old.sessionId,async (session,root,save) => {
    delete session.actPermissions; // A session written by an earlier release.
    await save();
  });
  assert.deepEqual(await set("defaults",full,{sessionId:old.sessionId,previousPermissions:initial}),{defaults:full,current:initial});
  const inherited = await engine.run({workspace,prompt:"Start in Plan",mode:"plan"});
  const draft = await set("conversation",manual);
  assert.deepEqual(draft,{current:manual,defaults:full});
  const suggested = await engine.suggestPrompt({workspace,draft:"Start with a suggestion",actPermissions:draft.current});
  assert.deepEqual(await engine.actPermissions({workspace,sessionId:suggested.sessionId}),{current:manual,defaults:full});
  await assert.rejects(set("defaults",manual,{previousPermissions:initial}),/changed/);
  await set("defaults",initial,{previousPermissions:full});
  assert.deepEqual(await engine.actPermissions({workspace,sessionId:inherited.sessionId}),{current:full,defaults:initial});
  await assert.rejects(engine.run({workspace,sessionId:inherited.sessionId,prompt:"Resume",actPermissions:initial}),/existing conversation/);
  await assert.rejects(set("conversation",manual,{sessionId:inherited.sessionId,previousPermissions:initial}),/changed/);
  assert.deepEqual(await set("conversation",manual,{sessionId:inherited.sessionId,previousPermissions:full}),{current:manual,defaults:initial});
  assert.deepEqual((await readSession(home,workspace,inherited.sessionId)).actPermissions,manual);
  for (const invalid of [{read:true},{...initial,mcp:1},{...initial,web:null},{...initial,shell:true},null]) {
    await assert.rejects(set("conversation",invalid),/require a boolean/);
  }
});

test("stored five-action Full Automatic includes conversation reads and honors an explicit revocation",async t=>{
  const {workspace,home,engine}=await setup(t,()=>({content:"ok"}));
  const all={read:true,edit:true,commands:true,mcp:true,web:true};
  const {sessionId}=await engine.run({workspace,prompt:"Start"});
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{session.actPermissions=all;await save();});
  assert.equal((await engine.actPermissions({workspace,sessionId})).current.conversations,true);
  await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:{...all,conversations:false}});
  const updated=await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:all});
  assert.equal(updated.current.conversations,false);
});

test("legacy four-switch settings start with manual web search and preserve later Web grants",async t => {
  const {workspace,home,engine} = await setup(t,() => ({content:"ok"}));
  const allFour={read:true,edit:true,commands:true,mcp:true};
  const allowWeb={...allFour,web:true};
  const settingsDir=path.join(home,"settings");
  await fs.mkdir(settingsDir,{recursive:true});
  await fs.writeFile(path.join(settingsDir,"act-permissions.json"),JSON.stringify(allFour));
  const {sessionId} = await engine.run({workspace,prompt:"Start"});
  await withSession(home,workspace,sessionId,async (session,root,save) => {
    session.actPermissions={...allFour};
    await save();
  });
  const legacy={...allFour,web:false,conversations:false};
  assert.deepEqual(await engine.actPermissions({workspace,sessionId}),{current:legacy,defaults:legacy});
  const set = (scope,permissions,previousPermissions) => engine.setActPermissions({workspace,sessionId,scope,permissions,previousPermissions});
  await set("defaults",allowWeb,allFour);
  await set("conversation",allowWeb,legacy);
  const change={...allFour,commands:false};
  await set("defaults",change,allFour);
  await set("conversation",change,allFour);
  const kept={...change,web:true,conversations:false};
  assert.deepEqual(await engine.actPermissions({workspace,sessionId}),{current:kept,defaults:kept});
  await assert.rejects(set("conversation",allFour,allFour),/permissions changed/);
  await assert.rejects(set("defaults",allowWeb,{...kept,web:false}),/permissions changed/);
});

test("Act read, edit and command permissions are enforced independently at dispatch",async t => {
  const fixture = await setup(t,body => {
    if (body.messages.at(-1).role === "tool") {
      const lastAssistant = body.messages.findLastIndex(message => message.role === "assistant");
      return {content:body.messages.slice(lastAssistant+1).map(message => message.content).join("\n")};
    }
    const calls = [
      ["read_file",{path:"source.txt"}],["search_workspace",{query:"needle"}],["editor_context",{}],
      ["write_file",{path:"result.txt",content:"saved"}],["run_command",{command:process.execPath,args:["-e",
        "require('node:fs').copyFileSync(process.argv[1],process.argv[2])",externalSource,externalCopy]}],
    ];
    return {tool_calls:calls.map(([name,args],i) =>
      ({id:"call-"+body.messages.length+"-"+i,type:"function",function:{name,arguments:JSON.stringify(args)}}))};
  });
  const {engine,workspace} = fixture;
  const externalSource = path.join(path.dirname(workspace),"external source.txt");
  const externalCopy = path.join(path.dirname(workspace),"external copy.txt");
  await fs.writeFile(externalSource,"host file outside the workspace");
  await fs.writeFile(path.join(workspace,"source.txt"),"needle");
  let editorReads = 0;
  const editorTools = { definitions:[{type:"function",function:{name:"editor_context",parameters:{type:"object"}}}],
    invoke:() => { editorReads++; return "Editor result"; }};
  const manual = {read:false,edit:false,commands:false,mcp:false};
  const reads = [];
  const denied = await engine.run({workspace,prompt:"Inspect",editorTools,actPermissions:manual,approveRead:proposal => {
    reads.push(proposal);
    return proposal.tool === "read_file";
  }});
  assert.deepEqual(reads.map(read => read.tool),["read_file","search_workspace","editor_context"]);
  assert.deepEqual(reads[0],{tool:"read_file",arguments:{path:"source.txt"},workspace:await fs.realpath(workspace)});
  assert.match(denied.text,/needle/);
  assert.equal(denied.text.match(/did not approve this read/g).length,2);
  assert.match(denied.text,/did not approve this edit/);
  assert.match(denied.text,/did not approve this command/);
  assert.equal(editorReads,0);
  const sessionId = denied.sessionId;
  await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:{...manual,read:true,edit:true,commands:true}});
  const guards = [];
  const blocked = await engine.run({workspace,sessionId,prompt:"Inspect again",editorTools,
    allowAutoEdit(proposal) { guards.push(proposal.path); return false; },
    allowAutoCommand(proposal) { guards.push(proposal.command); return false; }});
  assert.deepEqual(guards,["result.txt",process.execPath]);
  assert.match(blocked.text,/did not approve this edit/);
  assert.match(blocked.text,/did not approve this command/);
  assert.equal(editorReads,1);
  await assert.rejects(fs.access(path.join(workspace,"result.txt")),{code:"ENOENT"});
  await assert.rejects(fs.access(externalCopy),{code:"ENOENT"});
  const allowed = await engine.run({workspace,sessionId,prompt:"Run them",editorTools});
  assert.equal(await fs.readFile(path.join(workspace,"result.txt"),"utf8"),"saved");
  assert.match(allowed.text,/Wrote result.txt/);
  assert.match(allowed.text,/"exitCode":0/);
  assert.equal(await fs.readFile(externalCopy,"utf8"),"host file outside the workspace");
  const request = fixture.calls.findLast(body => body.messages.at(-1).role === "user");
  assert.match(request.messages.find(message => message.role === "system").content,/use a command with absolute paths/i);
  assert.match(request.tools.find(tool => tool.function.name === "run_command").function.description,/other local drives/);
  assert.match(allowed.text,/Editor result/);
  assert.equal(editorReads,2);
});

test("Act sends an approved web query once and enforces approval, mode and cancellation before fetch",async t => {
  const query = "example topic";
  const {workspace,engine,calls} = await setup(t,body => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return {content:last.content};
    return {tool_calls:[{id:"search-"+body.messages.length,type:"function",function:{name:"web_search",
      arguments:JSON.stringify({query:last.content === "Invalid" ? "" : query})}}]};
  });
  const fetchCalls=[];
  const originalFetch=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,options) => {
    const endpoint = new URL(url);
    if (endpoint.hostname === "127.0.0.1") return originalFetch(url,options);
    assert.equal(endpoint.hostname,"html.duckduckgo.com");
    fetchCalls.push(endpoint.searchParams.get("q"));
    return new Response('<div class="result"><a class="result__a" href="https://example.org/one">One result</a><a class="result__snippet">Sample snippet.</a></div>',
      {headers:{"content-type":"text/html"}});
  });
  await engine.estimateContext({workspace,prompt:"Draft"});
  const denied=await engine.run({workspace,prompt:"Manual by default"});
  assert.match(denied.text,/did not approve this web search/);
  assert.ok(calls[0].tools.some(tool=>tool.function.name==="web_search"));
  const context={workspace,sessionId:denied.sessionId};
  const lookup=(prompt,options={})=>engine.run({...context,prompt,...options});
  let reviews=0;
  const approveWeb = proposal => {
    reviews++;
    assert.deepEqual(proposal,{query,provider:"DuckDuckGo",workspace});
    return true;
  };
  await lookup("Invalid",{approveWeb});
  assert.equal(reviews,0);
  for (const mode of ["ask","plan"]) {
    const first=calls.length;
    await lookup("Try searching",{approveWeb,mode});
    assert.ok(!calls[first].tools.some(tool => tool.function.name === "web_search"));
  }
  await assert.rejects(lookup("Try searching",{approveWeb,mode:"act",toolsEnabled:false}),/unsupported tool use/);
  assert.equal(reviews,0);
  assert.deepEqual(fetchCalls,[]);
  assert.match((await lookup("Ask first",{approveWeb})).text,/One result/);
  assert.equal(reviews,1);
  const permissions={read:false,edit:false,commands:false,mcp:false,web:true};
  await engine.setActPermissions({...context,scope:"conversation",permissions});
  assert.match((await lookup("Host veto",{approveWeb,allowAutoWeb:()=>1})).text,/did not approve this web search/);
  await lookup("Automatic",{approveWeb});
  assert.equal(reviews,1);
  assert.deepEqual(fetchCalls,[query,query]);
  const controller = new AbortController();
  await assert.rejects(lookup("Cancel",{signal:controller.signal,allowAutoWeb:() => {
    controller.abort(); return true;
  }}),{name:"AbortError"});
  assert.equal(fetchCalls.length,2);
});

test("Act gates MCP independently and a context estimate never starts a server",async t => {
  const script = fileURLToPath(new URL("./mcp-fixture.cjs",import.meta.url));
  const mcpServers = {fixture:{command:process.execPath,args:[script],env:{MCP_FIXTURE_LOG:"server.log"}}};
  const {workspace,engine,calls} = await setup(t,body => {
    const last = body.messages.at(-1);
    if (last.role === "tool") return {content:last.content};
    if (last.content === "No tools") return {content:"ok"};
    return {tool_calls:[{id:"mcp-"+body.messages.length,type:"function",function:{name:"use_mcp_tool",
      arguments:JSON.stringify({server:"fixture",tool:"echo",arguments:{message:"echoed"}})}}]};
  },undefined,{mcpServers});
  const log = path.join(workspace,"server.log");
  await engine.estimateContext({workspace,prompt:"Draft"});
  const initial = await engine.run({workspace,prompt:"Denied"});
  assert.match(initial.text,/did not approve the MCP connect/);
  const sessionId = initial.sessionId;
  const full = {read:true,edit:true,commands:true,mcp:true};
  await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:full});
  const guards = [];
  const guard = proposal => { guards.push(proposal.kind); return false; };
  assert.match((await engine.run({workspace,sessionId,prompt:"Blocked",allowAutoMcp:guard})).text,/did not approve/);
  assert.deepEqual(guards,["connect"]);
  for (const mode of ["ask","plan"]) {
    const start = calls.length;
    const result = await engine.run({workspace,sessionId,mode,prompt:"Try MCP"});
    assert.match(result.text,/Unknown workspace tool/);
    assert.ok(!calls[start].tools.some(tool => tool.function.name === "use_mcp_tool"));
  }
  await engine.run({workspace,sessionId,mode:"act",prompt:"No tools",toolsEnabled:false});
  assert.equal(calls.at(-1).tools,undefined);
  await assert.rejects(fs.access(log),{code:"ENOENT"});
  const allowed = await engine.run({workspace,sessionId,prompt:"Call MCP"});
  assert.match(allowed.text,/echoed/);
  assert.match(await fs.readFile(log,"utf8"),/tools\/call/);
});

test("modes guard tool dispatch, persist the private plan, and execute only an explicitly reviewed plan",async t => {
  const {workspace,engine,calls} = await setup(t,body => {
    const msg = body.messages.at(-1), prompt = msg.content;
    if (msg.role === "tool" || prompt.startsWith("Execute the following reviewed plan.")) return {content:prompt};
    const name = prompt === "command" ? "run_command" : "write_file";
    const args = name === "run_command" ? {command:"node",args:["--version"]} : {path:prompt,content:"# Initial proposal"};
    return {tool_calls:[{id:"id-"+body.messages.length,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
  });
  let approvals = 0;
  const input = {workspace, approveEdit:() => { approvals++; return true; }, approveCommand:() => { approvals++; return true; }};
  const first = await engine.run({...input, prompt:"README.md",mode:"ask"});
  const sessionId = first.sessionId;
  assert.match(first.text,/read-only/);
  assert.ok(!calls[0].tools.some(tool => tool.function.name === "write_file"));
  assert.match((await engine.run({...input,sessionId,prompt:"command"})).text,/read-only/);
  assert.match((await engine.run({...input,sessionId,prompt:"src.js",mode:"plan"})).text,/only Markdown/);
  assert.equal(approvals,0);
  const projectNote = await engine.run({...input,sessionId,prompt:"README.md"});
  assert.equal(await fs.readFile(path.join(workspace,"README.md"),"utf8"),"# Initial proposal");
  assert.equal(projectNote.planPath,null);
  const companion = await engine.run({...input,sessionId,prompt:"plan/implementation.md"});
  assert.equal(companion.planPath,null);
  await assert.rejects(engine.run({...input,sessionId,executePlan:true}),/Save a private Markdown plan/);
  const plan = await engine.run({...input,sessionId,prompt:"PLAN.md"});
  assert.equal(approvals,3);
  assert.equal(plan.mode,"plan");
  assert.equal(await engine.readPlan({workspace,sessionId}),"# Initial proposal");
  assert.deepEqual(await fs.readdir(workspace),["README.md"]);
  assert.equal(await fs.readFile(path.join(path.dirname(plan.planPath),"implementation.md"),"utf8"),"# Initial proposal");
  await fs.writeFile(plan.planPath,"# External edit");
  await assert.rejects(engine.savePlan({workspace,sessionId,text:"stale edit",previousText:"# Initial proposal"}),/changed/);
  assert.equal(await engine.savePlan({workspace,sessionId,text:"# Reviewed changes",previousText:"# External edit"}),"# Reviewed changes");
  const count = calls.length;
  await engine.setMode({workspace,sessionId,mode:"act"});
  assert.equal(calls.length,count);
  assert.equal((await engine.sessionState({workspace,sessionId})).mode,"act");
  const result = await engine.run({...input,sessionId,executePlan:true});
  assert.match(result.text,/# Reviewed changes/);
  assert.doesNotMatch(result.text,/Initial proposal/);
});

test("editing a plan and switching mode in a compacted chat leave archived history and costs intact",async t => {
  const {workspace,home,engine}=await setup(t,body=>{
    const last=body.messages.at(-1);
    if (last.role==="tool") return {content:"Plan saved."};
    if (last.content.startsWith("Execute the following reviewed plan")) return {content:last.content};
    return {tool_calls:[{id:"plan",type:"function",function:{name:"write_file",
      arguments:JSON.stringify({path:"PLAN.md",content:"- [ ] Verify the parser"})}}]};
  }, {strategy:"basic",inputTokens:2048});
  const {sessionId}=await engine.run({workspace,prompt:"Plan the work",mode:"plan",approveEdit:()=>true});
  const scope={workspace,sessionId};
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{
    for (let i=0;i<1536;i++) session.messages.push({role:"user",content:"Inspect row "+i},{role:"assistant",content:"Checked."});
    for (let i=0;i<384;i++) session.ledger.push({model:"sample",kind:"completion",usage:{inputTokens:4,outputTokens:2}});
    await save();
  });
  assert.ok((await engine.compact(scope)).compacted);
  const before=await readManifest(home,workspace,sessionId);
  const original=fs.readFile.bind(fs);
  let archiveReads=0;
  t.mock.method(fs,"readFile",async(file,...args)=>{
    if (String(file).includes("history-parts")) archiveReads++;
    return original(file,...args);
  });
  const saved=await engine.savePlan({...scope,text:"- [x] Verify the parser",previousText:"- [ ] Verify the parser"});
  const planReads=archiveReads;
  archiveReads=0;
  await engine.setMode({...scope,mode:"act"});
  t.diagnostic(`Archive reads: plan edit ${planReads}, mode switch ${archiveReads}.`);
  assert.ok(planReads<5 && archiveReads<5,`Plan edit read ${planReads} archive parts and mode switch read ${archiveReads}`);
  assert.equal(await engine.readPlan(scope),saved);
  const after=await readManifest(home,workspace,sessionId);
  assert.equal(after.mode,"act");
  for (const key of ["historyParts","ledgerCheckpoint","messages","ledger","compaction","restartTurns","attentionAt"])
    assert.deepEqual(after[key],before[key],key);
  const executed=await engine.run({...scope,executePlan:true});
  assert.match(executed.text,/\[x\] Verify the parser/);
  assert.doesNotMatch(executed.text,/\[ \] Verify the parser/);
});

test("automatic summaries are counted, survive restart, and leave the full history available", async t => {
  const {workspace, home, engine, calls} = await setup(t,body => {
    if (body.messages[0].role === "system" && body.messages[0].content.startsWith("Summarize earlier"))
      return {content:"Remember the earlier decision."};
    return {content:"Completed the turn."};
  }, {strategy:"summary",inputTokens:1500,threshold:0.9});
  const long = "original detail ".repeat(440);
  const first = await engine.run({workspace,prompt:long,toolsEnabled:false});
  const sessionId = first.sessionId;
  const next = await engine.run({workspace,sessionId,prompt:"Continue.",toolsEnabled:false});
  assert.equal(next.compactionCount,1);
  assert.equal(next.compaction.strategy,"summary");
  assert.ok(next.compaction.beforeTokens > next.compaction.afterTokens);
  assert.ok(!JSON.stringify(calls.at(-1).messages).includes(long));
  assert.ok(JSON.stringify(calls.at(-1).messages).includes("Remember the earlier decision."));
  assert.equal(next.cost.calls,3);
  assert.equal((await readSession(home,workspace,sessionId)).ledger[1].kind,"compaction");
  assert.equal((await engine.conversationHistory({workspace,sessionId}))[0].text,long);
  assert.deepEqual((await engine.sessionState({workspace,sessionId})).compaction,next.compaction);
});

test("manual summary uses the requested model for that operation and reports a failed pin",async t => {
  let unavailable = true;
  const {workspace,engine,calls,home} = await setup(t,request =>
    request.model === "review" && unavailable ? {error:{code:"unavailable"},status:503} : {content:"Finished."},
    {strategy:"summary",summaryModel:"usual"},{
      models:[{id:"sample"},{id:"usual"},{id:"review",displayName:"Review XL"}]
    });
  const {sessionId} = await engine.run({workspace,prompt:"First turn."});
  const scope = {workspace,sessionId};
  await engine.run({...scope,prompt:"Second turn."});
  await assert.rejects(engine.compact({...scope,model:"Review XL"}),/503/);
  assert.equal((await engine.sessionState(scope)).compactionCount,0);
  unavailable = false;
  const result = await engine.compact({...scope,model:"Review XL"});
  assert.equal(result.compaction.strategy,"summary");
  await engine.run({...scope,prompt:"Continue."});
  assert.deepEqual(calls.map(request=>request.model),["sample","sample","review","review","sample"]);
  const ledger = (await readSession(home,workspace,sessionId)).ledger;
  assert.deepEqual(ledger.filter(entry=>entry.kind==="compaction").map(entry=>entry.status),["failed","success"]);
});

test("an automatic turn can use the next model when the first model rejects the context", async t => {
  const firstReply="Earlier observations. ".repeat(120);
  const {workspace,calls,engine}=await setup(t,body=>body.model==="small"
    ? {status:400,error:{code:"context_length_exceeded"}}
    : {content:body.messages.at(-1).content==="Start a new conversation." ? firstReply : "Finished."},
    {strategy:"basic"},{models:[{id:"small"},{id:"large"}],profiles:[{id:"main",pool:["small","large"],rules:[]}]});
  const result=await engine.run({workspace,prompt:"Start a new conversation."});
  assert.equal(result.text,firstReply);
  assert.deepEqual(result.attempted,["small","large"]);
  assert.equal(result.cost.calls,2);
  assert.deepEqual(calls.map(body=>body.model),["small","large"]);

  const resumed=await engine.run({workspace,sessionId:result.sessionId,prompt:"Continue."});
  assert.equal(resumed.text,"Finished.");
  assert.equal(resumed.compaction.reason,"overflow");
  assert.deepEqual(calls.slice(2).map(body=>body.model),["small","small","large"]);

  await assert.rejects(engine.run({workspace,prompt:"Use the selected model only.",model:"small"}),/HTTP 400/);
  assert.deepEqual(calls.slice(5).map(body=>body.model),["small"]);
});

test("a failed provider turn saves its structured rejection in troubleshooting and private reports", async t => {
  const prompt = "Private conversation about tomorrow's build.";
  const providerMessage = "The tool_use.id does not match the required format at /private/logs/build.log.";
  const {workspace,home,engine} = await setup(t,() => ({status:400,error:{
    type:"invalid_request_error",code:"invalid_value",param:"messages.1.content.0.tool_use.id",message:providerMessage,
  }}));
  let sessionId;
  await assert.rejects(engine.run({workspace,prompt}), error => {
    sessionId = error.sessionId;
    return error.status === 400;
  });
  const scope = {workspace,sessionId};
  const manifest = await readManifest(home,workspace,sessionId);
  const {providerDetails} = manifest.failure;
  assert.equal(providerDetails.code,"invalid_value");
  assert.equal(providerDetails.param,"messages.1.content.0.tool_use.id");
  assert.equal(providerDetails.type,"invalid_request_error");
  assert.ok(!JSON.stringify(manifest).includes(providerMessage));
  const {diagnostics} = await engine.troubleshooting(scope);
  assert.deepEqual(diagnostics.failure.providerDetails,providerDetails);
  const report = await engine.reportConversation({...scope,description:"Provider rejected the turn."});
  const text = await fs.readFile(report.path,"utf8");
  const record = JSON.parse(text);
  assert.deepEqual(record.failure,diagnostics.failure);
  assert.ok(!("transcript" in record));
  for (const secret of [prompt,providerMessage]) assert.ok(!text.includes(secret));
});

test("context overflow retries once with a smaller projection; failed summaries use basic compaction",async t => {
  let overflow = 0;
  const {workspace,engine} = await setup(t,body => {
    if (body.messages[0].content.startsWith("Summarize earlier")) return {error:{code:"unavailable"},status:503};
    if (body.messages.at(-1).content === "overflow" && overflow++ === 0)
      return {error:{code:"context_length_exceeded",message:"test limit"}};
    return {content:body.messages.at(-1).content === "first observations" ? "earlier investigation ".repeat(120) : "ok"};
  });
  const {sessionId} = await engine.run({workspace,prompt:"first observations"});
  const resumed = await engine.run({workspace,sessionId,prompt:"overflow"});
  assert.equal(overflow,2);
  assert.equal(resumed.compaction.reason,"overflow");
  assert.equal(resumed.compaction.strategy,"basic");
  assert.equal(resumed.cost.calls,3);
  await engine.run({workspace,sessionId,prompt:"later observations ".repeat(50)});
  const manual = await engine.compact({workspace,sessionId});
  assert.equal(manual.compacted,true);
  assert.equal(manual.compaction.strategy,"basic");
  assert.equal(manual.cost.calls,5);
  assert.equal(manual.compactionCount,2);
});

test("a long tool sequence compacts between complete tool cycles and retains the user's request", async () => {
  const session = {messages:[{role:"user",content:"Review these files."}]};
  for (let i=0; i<5; i++) session.messages.push(
    {role:"assistant",tool_calls:[{id:String(i),function:{name:"read_file",arguments:"{}"}}]},
    {role:"tool",tool_call_id:String(i),content:"text ".repeat(500)});
  const transcript = structuredClone(session.messages);
  const config = {models:[{id:"sample"}],compaction:{strategy:"basic",inputTokens:500}};
  assert.ok(await compactContext({config,session,model:"sample",reason:"threshold",save:async()=>{}}));
  const view = projected(session);
  assert.deepEqual(view[1],transcript[0]);
  assert.deepEqual(view.at(-1),transcript.at(-1));
  for (const [i,m] of view.entries()) if (m.role === "tool") assert.equal(view[i-1].tool_calls[0].id,m.tool_call_id);
  assert.deepEqual(session.messages,transcript);
});

for (const knownWindow of [true,false]) {
  test("a large parallel tool batch finishes and preserves original results with "+(knownWindow?"a declared":"an unreported")+" model window",async t=>{
    const window=8192;
    const input="Keep the file format. Report both endings.";
    const contents=[0,1].map(i=>"Start "+i+"\n"+'中😀\\"'.repeat(28000)+"\nEnding "+i);
    let rejected=0, summaries=0;
    const {workspace,home,engine}=await setup(t,body=>{
      if (body.messages[0].content?.startsWith("Summarize earlier")) {
        summaries++;
        return {content:"Keep the requested format [m1]."};
      }
      if (body.messages.at(-1).role==="user")
        return {tool_calls:contents.map((_,i)=>({id:"read-"+i,type:"function",
          function:{name:"read_file",arguments:JSON.stringify({path:i+".txt"})}}))};
      const size=estimateTokens(body.messages)+estimateTokens(body.tools);
      if (size>window) {
        rejected++;
        return {error:{code:"context_length_exceeded",message:"test limit"}};
      }
      assert.equal(body.messages.at(-3).tool_calls.length,2);
      assert.ok(body.messages.some(message=>message.role==="user" && message.content===input));
      for (const [i,result] of body.messages.slice(-2).entries()) {
        assert.equal(result.tool_call_id,"read-"+i);
        assert.ok(result.content.startsWith("Start "+i));
        assert.ok(result.content.includes("tool output omitted"));
        assert.ok(result.content.endsWith("Ending "+i));
        assert.ok(result.content.isWellFormed());
      }
      return {content:"Both endings verified."};
    },knownWindow?{strategy:"summary"}:{strategy:"basic"},{models:[knownWindow?{id:"sample",maxInputTokens:window}:{id:"sample"}]});
    for (const [i,content] of contents.entries()) await fs.writeFile(path.join(workspace,i+".txt"),content);
    const result=await engine.run({workspace,prompt:input});
    assert.equal(result.text,"Both endings verified.");
    assert.equal(rejected,knownWindow?0:1);
    assert.equal(summaries,knownWindow?1:0);
    const full=await readSession(home,workspace,result.sessionId);
    assert.deepEqual(full.messages.filter(m=>m.role==="tool").map(m=>m.content),contents);
  });
}

test("repeated fallback compaction retains paths, a changed decision and command evidence",async()=>{
  const config={models:[{id:"sample"}],compaction:{inputTokens:2048}};
  const session={messages:[
    {role:"user",content:"Review the import path. Preserve lib/config.schema.json and version 3.2.1."},
    {role:"assistant",tool_calls:[{id:"cmd",function:{name:"run_command",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"cmd",content:JSON.stringify({exitCode:1,stdout:"",stderr:"Failure in parser.test.js:17"})},
    {role:"user",content:"Actually, use fixtures/types.v2.json instead."},
  ]};
  for (let round=0;round<4;round++) {
    for (let i=0;i<200;i++) session.messages.push({role:"user",content:"Inspect observation "+i},
      {role:"assistant",content:"Read "+i+"."});
    assert.ok(await compactContext({config,session,model:"sample",reason:"threshold",
      trackedCall:async()=>{throw Object.assign(Error("test outage"),{name:"ProviderError"});},save:async()=>{}}));
    const summary=session.compaction.summary;
    assert.match(summary,/Constraint \[m1\]: Preserve lib\/config\.schema\.json and version 3\.2\.1\./);
    assert.match(summary,/Check \[m3\]: Command exit code 1: Failure in parser\.test\.js:17/);
    assert.match(summary,/Decision \[m4\]: Actually, use fixtures\/types\.v2\.json instead\./);
  }
});

test("summary requests fit the selected summary model including Unicode, JSON escapes and instructions",async()=>{
  const sample="😀🧪 first line\n最後の行 🧪😀";
  for (let limit=0;limit<=sample.length;limit++) {
    const text=excerpt(sample,limit);
    assert.ok(text.isWellFormed() && text.length<=limit);
  }
  for (const capacity of [64,256]) {
    const config={models:[{id:"main"},{id:"lite",maxInputTokens:capacity}],
      compaction:{inputTokens:2048,summaryModel:"lite"}};
    const session={messages:Array.from({length:400},(_,i)=>({role:i%2?"assistant":"user",
      content:(i%2?"Decision: ":"Preserve: ")+"測\u0007😀".repeat(90)}))};
    let calls=0;
    await compactContext({config,session,model:"main",reason:"manual",save:async()=>{},
      trackedCall:async(_kind,request)=>{
        calls++;
        assert.equal(request.model,"lite");
        assert.ok(estimateTokens(request.messages)<=capacity);
        assert.ok(request.messages[1].content.isWellFormed());
        return {text:"Keep the fixture constraint [m1]."};
      }});
    assert.equal(calls,capacity===64?0:1);
    assert.equal(session.compaction.strategy,capacity===64?"basic":"summary");
  }
});

test("a second compaction can shrink live tool output at an unchanged archive boundary without persisting it",async()=>{
  const receipt={role:"tool",tool_call_id:"r",content:"Private memory lookup completed."};
  const session={messages:[{role:"user",content:"Review these notes."},
    {role:"assistant",tool_calls:[{id:"r",function:{name:"recall_memory",arguments:"{}"}}]},receipt],
    compaction:{covered:1,count:1,strategy:"basic",summary:"Review the notes.",evidence:{Goal:[{number:1,text:"Review the notes."}]}}};
  const config={models:[{id:"main",maxInputTokens:1200}]};
  const live={...receipt,content:"private-fixture\n"+"測".repeat(20000)+"\nend of notes"};
  const resolve=m=>m===receipt?live:m;
  assert.ok(await compactContext({config,session,model:"main",reason:"overflow",resolve,reservedTokens:350,save:async()=>{}}));
  assert.equal(session.compaction.covered,1);
  const view=projected(session,session.compaction,resolve);
  assert.ok(estimateTokens(view)+350<=1200);
  assert.match(view.at(-1).content,/private-fixture[\s\S]*omitted[\s\S]*end of notes/);
  assert.ok(!JSON.stringify(session).includes("private-fixture"));
  assert.deepEqual(projected(session).at(-1),receipt);
  session.messages.push({role:"user",content:"New task."},{role:"assistant",tool_calls:[{id:"r2",function:{name:"read_file",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"r2",content:"a".repeat(4000)});
  assert.equal(projected(session).at(-1),session.messages.at(-1));
});

test("private memory tool payloads and private tool parse failures stay out of transcripts, summaries, and reports",async t => {
  const marker = "unused-private-memory-fixture";
  const {workspace,engine,home,calls} = await setup(t,body => {
    const last = body.messages.at(-1);
    if (body.messages[0].content.startsWith("Summarize earlier")) return {content:"Earlier workflow."};
    if (last.role === "tool" || last.content === "Continue.") return {content:"Finished."};
    const lookup = last.content === "Find the note.";
    return {tool_calls:[{id:"private-"+body.messages.length,type:"function",
      function:{name:lookup?"recall_memory":"save_memory",arguments:lookup?JSON.stringify({query:marker}):marker}}]};
  });
  await engine.addMemory({workspace,scope:"workspace",text:marker});
  const {sessionId} = await engine.run({workspace,prompt:"Find the note."});
  assert.ok(calls.at(-1).messages.at(-1).content.includes(marker));
  await engine.run({workspace,sessionId,prompt:"Propose a note.",mode:"ask"});
  await engine.run({workspace,sessionId,prompt:"Continue."});
  const manual = await engine.compact({workspace,sessionId});
  assert.equal(manual.compacted,true);
  assert.ok(calls.at(-1).messages[0].content.startsWith("Summarize earlier"));
  assert.ok(!JSON.stringify(calls.at(-1)).includes(marker));
  assert.ok(!JSON.stringify(await readSession(home,workspace,sessionId)).includes(marker));
  const report = await engine.reportConversation({workspace,sessionId,description:"Check the run.",includeTranscript:true});
  assert.ok(!(await fs.readFile(report.path,"utf8")).includes(marker));
});
