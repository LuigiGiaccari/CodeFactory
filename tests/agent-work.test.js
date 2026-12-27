import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createEngine } from "../packages/engine/index.js";
import { readAccounting } from "../packages/engine/sessions.js";
import { estimateTokens } from "../packages/engine/context.js";
import { git } from "../packages/engine/worktrees.js";
import { createProjectConversation, projectContext, requestedRevision } from "../packages/engine/project-context.js";
import fixture from "./conversation-fixture.cjs";

async function setup(t, respond) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-agent-work-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"data"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const profile = fixture.profile(9999);
  profile.compaction.inputTokens = 24000;
  await fs.writeFile(profilePath,JSON.stringify(profile));
  t.mock.method(globalThis,"fetch",async(_url,{body,signal})=>{
    const message = await respond(JSON.parse(body),signal);
    return Response.json({choices:[{message}],usage:{prompt_tokens:4,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home};
}

function tools(...calls) {
  return {role:"assistant",content:null,tool_calls:calls.map(([name,args],i)=>({
    id:name+"-"+i,type:"function",function:{name,arguments:JSON.stringify(args)},
  }))};
}

test("an investigator follows a staged caller into a second repository and the parent can verify the handoff",async t=>{
  const approvals = [];
  let parentRounds = 0, workerRounds = 0;
  const repository = "repo1 (publisher)", revision = "origin/stage";
  const {workspace,home,engine} = await setup(t,request=>{
    const last = request.messages.at(-1);
    if (request.messages.some(message=>message.role === "user" && message.content === "Trace the writer")) {
      workerRounds++;
      const definitions = request.tools.map(tool=>tool.function);
      assert.deepEqual(definitions.map(tool=>tool.name).sort(),["project_read","project_search","read_file","search_workspace"]);
      assert.ok(definitions.every(tool=>tool.parameters.properties.revision));
      assert.match(request.messages[0].content,/repo1 \(publisher\)/);
      switch (workerRounds) {
        case 1: return tools(["search_workspace",{revision,query:"PublishRows"}]);
        case 2: assert.match(last.content,/caller.txt/); return tools(["read_file",{revision,path:"caller.txt"}]);
        case 3: assert.match(last.content,/PublishRows uses chunk writer/); return tools(["project_search",{repository,revision,query:"chunk writer"}]);
        case 4: assert.match(last.content,/writer.txt/); return tools(["project_read",{repository,revision,path:"writer.txt",startLine:2,endLine:2}]);
        default: assert.match(last.content,/existing multi-rank route/); return {content:"The staged publisher already has a multi-rank route."};
      }
    }
    parentRounds++;
    if (parentRounds === 1) return tools(["investigate",{questions:["Trace the writer"]}]);
    if (parentRounds === 2) assert.match(last.content,/existing|already has a multi-rank route/);
    if (parentRounds <= 13) {
      assert.ok(request.tools?.some(tool=>tool.function.name==="read_file"));
      return tools(["read_file",{path:"measurements.txt",startLine:parentRounds,endLine:parentRounds}]);
    }
    assert.match(last.content,/measurement 13/);
    return {content:"Verified the two repositories and measurement 13."};
  });
  const publisher = path.join(path.dirname(workspace),"publisher");
  await fs.mkdir(publisher);
  for (const [repo,file,body] of [[workspace,"caller.txt","PublishRows uses chunk writer"],[publisher,"writer.txt","chunk writer\nexisting multi-rank route\n"]]) {
    await git(repo,["init","-q"]);
    await fs.writeFile(path.join(repo,file),body);
    await git(repo,["add",file]);
    await git(repo,["-c","user.name=Test","-c","user.email=test@example.invalid","-c","commit.gpgSign=false","commit","-qm","staged version"]);
    await git(repo,["update-ref","refs/remotes/origin/stage","HEAD"]);
    await fs.writeFile(path.join(repo,file),"different working copy");
  }
  await fs.writeFile(path.join(workspace,"measurements.txt"),Array.from({length:13},(_,i)=>"measurement "+(i+1)).join("\n"));
  const sessionId = await createProjectConversation({home,preferencesHome:home,workspace,folders:[publisher]});
  await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:{read:false,edit:false,commands:false,mcp:false,web:false}});
  const result = await engine.run({workspace,sessionId,prompt:"Investigate publication",
    approveRead:entry=>{ approvals.push(entry); return true; }});
  assert.match(result.text,/Verified the two repositories/);
  assert.equal(workerRounds,5);
  assert.deepEqual(approvals.filter(entry=>entry.arguments.revision).map(entry=>entry.workspace),[workspace,workspace,publisher,publisher]);
  assert.equal(await fs.readFile(path.join(publisher,"writer.txt"),"utf8"),"different working copy");
});

test("a missing secondary folder is searched at the requested revision and source reaches the model before its proposal",async t=>{
  const repository = "repo1 (publisher)", folder = "native/io";
  const approvals = [], edits = [];
  let commit, round = 0;
  const {workspace,home,engine} = await setup(t,request=>{
    round++;
    if (round === 1) return tools(["project_search",{repository,folder,query:"compression"}],
      ["write_file",{path:"proposal.md",content:"Add parallel compression."}]);
    if (round === 2) {
      const [search,write] = request.messages.slice(-2);
      assert.match(search.content,/Searched repo1 \(publisher\) at origin\/stage/);
      assert.ok(search.content.includes(commit));
      assert.match(search.content,/pool\.compressChunks/);
      assert.match(search.content,/requireSingleFilter/);
      assert.match(write.content,/next round/);
      return tools(["write_file",{path:"proposal.md",content:"Overlap the existing worker pool with writes. Keep the single filter."}]);
    }
    return {content:"Wrote the proposal."};
  });
  const publisher = path.join(path.dirname(workspace),"publisher");
  await fs.mkdir(path.join(publisher,folder),{recursive:true});
  await git(publisher,["init","-q"]);
  for (const [file,source] of [["reader.js","// compression\nrequireSingleFilter();"],["writer.js","// compression\npool.compressChunks();"]])
    await fs.writeFile(path.join(publisher,folder,file),source);
  await git(publisher,["add","."]);
  await git(publisher,["-c","user.name=Test","-c","user.email=test@example.invalid","-c","commit.gpgSign=false","commit","-qm","writer and reader"]);
  commit = (await git(publisher,["rev-parse","HEAD"])).trim();
  await git(publisher,["update-ref","refs/remotes/origin/stage",commit]);
  await fs.rename(path.join(publisher,folder),path.join(publisher,"elsewhere"));
  const sessionId = await createProjectConversation({home,preferencesHome:home,workspace,folders:[publisher]});
  await engine.setActPermissions({workspace,sessionId,scope:"conversation",permissions:{read:false,edit:false,commands:false,mcp:false,web:false}});
  await engine.run({workspace,sessionId,prompt:"First fetch latest origin/stage. Propose an optimization for the publisher.",
    approveRead:entry=>{ approvals.push(entry); return true; },approveEdit:entry=>{ edits.push(entry.content); return true; }});
  assert.deepEqual(approvals.map(entry=>[entry.tool,entry.arguments.revision]),[
    ["project_search",undefined],["project_search","origin/stage"],["project_read",commit],["project_read",commit]]);
  assert.ok(approvals.every(entry=>entry.workspace===publisher));
  assert.deepEqual(edits,["Overlap the existing worker pool with writes. Keep the single filter."]);
  assert.equal(await fs.readFile(path.join(workspace,"proposal.md"),"utf8"),edits[0]);
});

test("secondary search recovery uses a single requested ref and leaves comparisons explicit",()=>{
  const refs = "refs/remotes/upstream/stage\nrefs/tags/release/2026.1\nrefs/heads/stable\n";
  assert.equal(requestedRevision("First fetch latest upstream/stage. Read its implementation.",refs),"upstream/stage");
  assert.equal(requestedRevision("Inspect tag 'release/2026.1'.",refs),"release/2026.1");
  assert.equal(requestedRevision("Inspect commit 34ae315.",refs),"34ae315");
  assert.equal(requestedRevision("Compare upstream/stage and stable.",refs),undefined);
  assert.equal(requestedRevision("Find a stable implementation.",refs),undefined);
  assert.equal(requestedRevision("Read from stable.",refs),"stable");
  assert.equal(requestedRevision("Inspect the checked-out project.",refs),undefined);
});

test("secondary recovery respects explicit revisions, empty results, scope and denied source reads",async t=>{
  const {workspace,home} = await setup(t,()=>{ throw Error("No provider requests expected"); });
  const library = path.join(path.dirname(workspace),"library");
  await fs.mkdir(path.join(library,"src"),{recursive:true});
  await git(library,["init","-q"]);
  await fs.writeFile(path.join(library,"src","library.js"),"// marker\nprivateImplementation();");
  await git(library,["add","."]);
  await git(library,["-c","user.name=Test","-c","user.email=test@example.invalid","-c","commit.gpgSign=false","commit","-qm","library"]);
  await git(library,["update-ref","refs/remotes/upstream/stable","HEAD"]);
  await fs.rename(path.join(library,"src"),path.join(library,"checkout"));
  const project = projectContext([library],home,home);
  const args = {repository:"repo1 (library)",folder:"src",query:"marker"};
  const searches = [], reads = [];
  const recovery = {prompt:"Compare upstream/stable and origin/other",canRead:true,inspect};
  function invoke(name,args) {
    return project.invoke({name,arguments:JSON.stringify(args)},{rules:{enabled:false}},undefined,recovery);
  }
  function inspect(name,args) {
    if (name === "project_read") {
      reads.push(args);
      return {content:"Read declined.",readDeclined:true};
    }
    searches.push(args);
    return invoke(name,args);
  }
  await assert.rejects(invoke("project_search",args),/user's intended revision/);
  assert.equal(searches.length,0);
  const denied = await invoke("project_search",{...args,revision:"upstream/stable"});
  assert.match(denied.content,/Read declined/);
  assert.doesNotMatch(denied.content,/privateImplementation/);
  assert.equal(reads.length,1);
  assert.match(reads[0].revision,/^[a-f0-9]{40,64}$/);
  recovery.prompt = "Inspect upstream/stable";
  recovery.canRead = false;
  assert.match((await invoke("project_search",args)).content,/cannot open source/);
  assert.match((await invoke("project_search",{...args,query:"absent"})).content,/No matches/);
  assert.equal(reads.length,1);
  await assert.rejects(invoke("project_search",{...args,folder:"../outside"}),/inside the workspace/);
  await assert.rejects(invoke("project_search",{...args,repository:"repo2 (outside)"}),/Choose a secondary/);
  assert.equal(searches.length,2);
});

test("a large investigation batch returns bounded evidence to the parent",async t=>{
  let summary = false;
  const {workspace,engine}=await setup(t,request=>{
    const last = request.messages.at(-1);
    if (last.content === "Gather measurements")
      return tools(["investigate",{questions:["Inspect the samples"]}]);
    if (last.content === "Inspect the samples")
      return tools(...Array.from({length:25},(_,i)=>["read_file",{path:"samples.txt",startLine:i+1,endLine:i+1}]));
    if (!request.tools?.length) {
      const history = request.messages.map(message=>message.content).join("\n");
      assert.match(history,/sample-24/);
      assert.doesNotMatch(history,/sample-25/);
      summary = true;
      return {content:"Observed 24 samples."};
    }
    const [report] = JSON.parse(last.content);
    assert.equal(report.status,"completed");
    assert.equal(report.inspections,24);
    assert.match(report.answer,/Observed 24 samples/);
    return {content:"Verified the samples."};
  });
  await fs.writeFile(path.join(workspace,"samples.txt"),Array.from({length:25},(_,i)=>"sample-"+(i+1)).join("\n"));
  const result=await engine.run({workspace,prompt:"Gather measurements"});
  assert.equal(result.text,"Verified the samples.");
  assert.ok(summary);
});

test("custom agents intersect their tool list with the current mode and delegate only scoped inspections",async t=>{
  const sent=new Map(),reports=new Map(),workerTools=new Map();
  const {workspace,engine}=await setup(t,({messages,tools:available=[]})=>{
    const prompt=messages.findLast(message=>message.role==="user").content;
    const last=messages.at(-1), names=available.map(tool=>tool.function.name).sort();
    if (prompt.startsWith("worker-")) {
      workerTools.set(prompt,names);
      if (prompt==="worker-reason") return {content:"Conclusion from the supplied question."};
      if (last.role==="user") return tools(["read_file",{path:"note.txt"}]);
      return {content:last.content};
    }
    if (last.role==="user") {
      sent.set(prompt,available);
      if (prompt==="tool-free") return {content:"Ready."};
      return tools(["write_file",{path:"change.txt",content:"Applied."}],["investigate",{questions:["worker-"+prompt]}]);
    }
    reports.set(prompt,messages.slice(-2).map(message=>message.content));
    return {content:"Ready."};
  });
  const folder=path.join(workspace,".github","agents");
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(workspace,"note.txt"),"Workspace material");
  const agentId=name=>"workspace:.github/agents/"+name+".md";
  for (const [name,field] of [
    ["reviewer","tools: [read, search, github/pull_request_read]"],
    ["engineer","tools:\n  - read\n  - search\n  - edit\n  - execute"],
    ["exact","tools: [search_workspace]"],
    ["empty","tools: []"],
  ]) await fs.writeFile(path.join(folder,name+".md"),"---\nname: "+name+"\n"+field+"\n---\nReview the task.");
  const catalog=await engine.customizationCatalog({workspace,mode:"act"});
  const permits=(name,tool)=>sent.get(name).some(entry=>entry.function.name===tool);
  for (const [agent,mode,prompt] of [["reviewer","act","review"],["engineer","act","edit"],["engineer","ask","ask"],
    ["exact","act","exact"],["empty","act","empty"],["empty","act","reason"],["empty","act","tool-free"]]) {
    const input={workspace,mode,prompt,customizations:{agent:agentId(agent)},toolsEnabled:prompt!=="tool-free",approveEdit:()=>true};
    const estimate=await engine.estimateContext(input);
    await engine.run(input);
    const defs=sent.get(prompt);
    assert.equal(estimate.toolTokens,defs.length ? estimateTokens(defs) : 0);
    if (prompt==="tool-free") {
      assert.equal(defs.length,0);
      continue;
    }
    if (mode==="act") assert.deepEqual(catalog.find(item=>item.id===agentId(agent)).effectiveTools.sort(),defs.map(d=>d.function.name).sort());
    assert.ok(permits(prompt,"investigate") && permits(prompt,"consult_model"));
    assert.equal(permits(prompt,"write_file"),prompt==="edit");
    const [editResult,investigation]=reports.get(prompt);
    if (prompt==="edit") assert.equal(await fs.readFile(path.join(workspace,"change.txt"),"utf8"),"Applied.");
    else assert.match(editResult,/selected agent cannot use this tool/);
    const report=JSON.parse(investigation)[0], names=workerTools.get("worker-"+prompt);
    if (agent==="empty") {
      assert.deepEqual(names,[]);
      assert.equal(report.status,prompt==="reason" ? "completed" : "failed");
      if (prompt==="reason") assert.match(report.answer,/Conclusion from the supplied question/);
    } else if (agent==="exact") {
      assert.deepEqual(names,["search_workspace"]);
      assert.equal(report.inspections,0);
      assert.match(report.answer,/only the listed read tools/);
    } else {
      assert.deepEqual(names,["read_file","search_workspace"]);
      assert.equal(report.inspections,1);
      assert.match(report.answer,/Workspace material/);
    }
  }
  assert.equal(permits("edit","run_command"),true);
  assert.equal(permits("review","run_command"),false);
  assert.equal(permits("review","use_mcp_tool"),false);
  assert.equal(permits("review","github/pull_request_read"),false);
});

test("resource toggles persist per workspace and only loaded skills produce activity",async t=>{
  const requests=[];
  const {workspace,engine,home}=await setup(t,request=>{
    requests.push(request);
    return {content:"Done."};
  });
  const agent="workspace:.github/agents/qa.md", skill="workspace:.github/skills/first.md", second="workspace:.github/skills/second.md";
  async function define(root,id,body) {
    const file=path.join(root,id.split(":")[1]);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,body);
  }
  const agentBody="Review the changes.", skillBody="Check unicode ✓ and line endings.";
  await define(workspace,agent,"---\ntools: [read]\n---\n"+agentBody);
  await define(workspace,skill,skillBody);
  const set=(kind,enabled,id)=>engine.setCustomizationEnabled({workspace,kind,id,enabled});
  const events=[];
  const onActivity=event=>events.push(event);
  const selection={agent,skills:[skill]};
  const input={workspace,prompt:"Start",customizations:selection,onActivity};
  const result=await engine.run(input);
  const tokens=Math.ceil(Buffer.byteLength(skillBody)/4);
  const loaded=[{id:skill,name:"first",tokens}];
  assert.deepEqual(result.loadedSkills,loaded);
  assert.deepEqual(events.filter(e=>e.phase==="skillsLoaded").map(e=>e.skills),[loaded]);
  assert.match(requests.at(-1).messages[0].content,/Check unicode/);
  assert.match(requests.at(-1).messages[0].content,/Review the changes/);
  assert.ok(!requests.at(-1).tools.some(tool=>tool.function.name==="write_file"));
  const {sessionId}=result;
  await Promise.all([set("skill",false),set("agent",false,agent)]);
  await define(workspace,second,"Another skill");
  const resumed=await createEngine({profilePath:path.join(path.dirname(home),"profile.json"),home});
  const rows=await resumed.customizationCatalog({workspace});
  for (const id of [agent,skill,second]) {
    const row=rows.find(item=>item.id===id);
    assert.equal(row.enabled,false);
    assert.equal(row.disabled,false);
    assert.ok(row.tokens>0);
  }
  assert.equal(rows.find(item=>item.id===skill).tokens,tokens);
  events.length=0;
  const next={workspace,sessionId,prompt:"Again",onActivity};
  assert.deepEqual((await resumed.run(next)).loadedSkills,[]);
  assert.deepEqual(await resumed.customizationSelection({workspace,sessionId}),selection);
  assert.ok(!events.some(e=>e.phase==="skillsLoaded"));
  assert.doesNotMatch(requests.at(-1).messages[0].content,/Check unicode|Review the changes/);
  assert.ok(requests.at(-1).tools.some(tool=>tool.function.name==="write_file"));
  const other=path.join(path.dirname(home),"other-repo");
  await define(other,skill,skillBody);
  assert.equal((await resumed.customizationCatalog({workspace:other})).find(item=>item.id===skill).enabled,true);
  await set("skill",true,skill);
  events.length=0;
  const estimate=await resumed.estimateContext(next);
  assert.ok(estimate.breakdown.find(row=>row.label==="Skills & agents")?.tokens>0);
  assert.deepEqual(events,[]);
  assert.deepEqual((await resumed.run(next)).loadedSkills,loaded);
  assert.match(requests.at(-1).messages[0].content,/Check unicode/);
  await set("skill",false);
  assert.deepEqual((await resumed.run(next)).loadedSkills,[]);
  await set("skill",true);
  assert.deepEqual((await resumed.run(next)).loadedSkills,loaded);
  await assert.rejects(set("agent",true,skill),/Choose an entry/);
});

test("delegate separate read-only questions concurrently and account for every investigator request",async t=>{
  let arrived=0, release;
  const both = new Promise(resolve=>{release=resolve;});
  const approvals=[];
  const {workspace,home,engine}=await setup(t,async ({messages,tools:available})=>{
    const last=messages.at(-1), prompt=messages.findLast(message=>message.role==="user").content;
    if (prompt==="Check both") {
      if (last.role==="user") return tools(["investigate",{questions:["alpha","beta"]}]);
      const reports=JSON.parse(last.content);
      assert.deepEqual(reports.map(item=>[item.question,item.status,item.calls,item.inspections]),
        [["alpha","completed",2,1],["beta","completed",2,1]]);
      assert.match(reports[0].answer,/alpha evidence/);
      assert.match(reports[1].answer,/did not approve/);
      return {content:"Findings received."};
    }
    assert.deepEqual(available.map(tool=>tool.function.name).sort(),["read_file","search_workspace"]);
    assert.ok(!messages.some(message=>message.content==="Check both"));
    if (last.role==="user") {
      if (++arrived===2) release();
      await Promise.race([both,delay(1500,undefined,{ref:false}).then(()=>{throw Error("Investigations did not overlap");})]);
      return tools(["write_file",{path:"forbidden",content:"changed"}],["read_file",{path:prompt+".txt"}]);
    }
    assert.match(messages.at(-2).content,/only the listed read tools/);
    return {content:last.content};
  });
  await fs.writeFile(path.join(workspace,"alpha.txt"),"alpha evidence");
  let prompting=false, peak=0;
  const active = new Set(), events = [];
  const result=await engine.run({workspace,prompt:"Check both",
    onSubagent:event=>{
      events.push(event);
      if (event.status === "running") active.add(event.id);
      else active.delete(event.id);
      peak = Math.max(peak,active.size);
    },
    actPermissions:{read:false,edit:true,commands:true,mcp:true,web:true},
    approveRead:async ({arguments:args})=>{
      assert.equal(prompting,false);
      prompting=true;
      approvals.push(args.path);
      await delay(10);
      prompting=false;
      return args.path==="alpha.txt";
    }});
  assert.equal(result.text,"Findings received.");
  assert.deepEqual(approvals.sort(),["alpha.txt","beta.txt"]);
  await assert.rejects(fs.stat(path.join(workspace,"forbidden")),{code:"ENOENT"});
  const {ledger}=await readAccounting(home,workspace,result.sessionId);
  assert.equal(ledger.filter(entry=>entry.kind==="investigation").length,4);
  assert.equal(result.cost.calls,6);
  assert.equal(result.cost.tokens.inputTokens,24);
  assert.equal(peak,2);
  assert.equal(active.size,0);
  const owner = {workspace,sessionId:result.sessionId};
  const [{index:start,subagents}] = (await engine.conversationPage(owner)).entries;
  assert.deepEqual(subagents.map(agent=>agent.title),["alpha","beta"]);
  for (const agent of subagents) {
    assert.equal(agent.model,"sample");
    assert.equal(agent.callerModel,"sample");
    assert.equal(agent.status,"completed");
    assert.ok(agent.finishedAt >= agent.startedAt);
    const messages = await engine.subagentConversation({...owner,start,id:agent.id});
    assert.deepEqual(messages,events.filter(event=>event.id===agent.id && event.message).map(event=>event.message));
    assert.deepEqual(messages.map(message=>message.role),["Task","Model","Tool call","Tool result","Tool call","Tool result","Assistant"]);
    assert.ok(messages.some(message=>message.text.includes(agent.title+".txt")));
    assert.ok(!JSON.stringify(messages).includes("forbidden"),"Denied tool arguments stay private");
  }
  await assert.rejects(engine.subagentConversation({...owner,start:start+1,id:subagents[0].id}),/unavailable/);
});

test("Ask, Plan and Act can delegate isolated work on a single model",async t=>{
  const {workspace,engine}=await setup(t,async ({messages,tools:available})=>{
    const last=messages.at(-1), prompt=messages.findLast(message=>message.role==="user").content;
    if (prompt==="Check module boundaries") {
      if (last.role==="user") {
        const names=available.map(tool=>tool.function.name);
        assert.ok(names.includes("investigate") && names.includes("consult_model"));
        return tools(["investigate",{questions:["Trace this module"]}],["consult_model",{task:"Assess this excerpt"}]);
      }
      assert.equal(JSON.parse(messages.at(-2).content)[0].answer,"See module.js:1");
      const report=JSON.parse(last.content);
      assert.equal(report.model,"sample");
      assert.equal(report.truncated,true);
      assert.ok(report.text.length<=4000);
      return {content:"Reviewed both findings."};
    }
    assert.ok(!JSON.stringify(messages).includes("Check module boundaries"));
    if (prompt==="Trace this module") {
      assert.deepEqual(available.map(tool=>tool.function.name).sort(),["read_file","search_workspace"]);
      if (last.role==="user") return tools(["read_file",{path:"module.js"}]);
      assert.match(last.content,/export const version/);
      return {content:"See module.js:1"};
    }
    assert.equal(prompt,"Assess this excerpt");
    assert.equal(available,undefined);
    return {content:"Summary ".repeat(600)+"END"};
  });
  await fs.writeFile(path.join(workspace,"module.js"),"export const version = 1;");
  for (const mode of ["ask","plan","act"]) {
    const result=await engine.run({workspace,mode,prompt:"Check module boundaries"});
    assert.equal(result.text,"Reviewed both findings.");
    assert.equal(result.cost.calls,5);
    const owner = {workspace,sessionId:result.sessionId};
    const [{index:start,subagents}] = (await engine.conversationPage(owner)).entries;
    const consultation = subagents.find(agent=>agent.kind==="Consultation");
    const messages = await engine.subagentConversation({...owner,start,id:consultation.id});
    assert.ok(messages.at(-1).text.endsWith("END"),"Inspection retains the complete reply returned by the worker");
  }
});

test("cancelling the parent stops both active investigators and releases the session",async t=>{
  const controller=new AbortController();
  let arrived=0;
  const {workspace,engine}=await setup(t,async ({messages},signal)=>{
    const prompt=messages.at(-1).content;
    if (prompt==="Stop both") return tools(["investigate",{questions:["first","second"]}]);
    if (prompt==="Resume") return {content:"Ready."};
    if (++arrived===2) controller.abort(Error("Stopped by parent"));
    await delay(5000,undefined,{signal});
    return {content:"Unexpected continuation."};
  });
  await assert.rejects(engine.run({workspace,prompt:"Stop both",signal:controller.signal}));
  assert.equal(arrived,2);
  const [session]=await engine.sessions(workspace);
  const {entries} = await engine.conversationPage({workspace,sessionId:session.sessionId});
  assert.deepEqual(entries[0].subagents.map(agent=>agent.status),["cancelled","cancelled"]);
  assert.equal((await engine.run({workspace,sessionId:session.sessionId,prompt:"Resume"})).text,"Ready.");
});

test("side-question sub-agents reopen at the parent journal index with private text filtered",async t=>{
  const {workspace,engine}=await setup(t,({messages})=>{
    const last=messages.at(-1);
    if (last.content==="Ask the reviewer") return tools(["consult_model",{task:"Read the excerpt."}]);
    if (last.content==="Read the excerpt.") return {content:"<thinking>private scratch</thinking>Visible finding. access_token=hidden-value"};
    return {content:"Ready."};
  });
  const parent=await engine.run({workspace,prompt:"Start"});
  const owner={workspace,sessionId:parent.sessionId};
  const compacted=await engine.compact({...owner,throughTurn:1});
  assert.ok(compacted.compacted);
  for (let i=0;i<2;i++) {
    const result=await engine.run({...owner,prompt:"Ask the reviewer",sideQuestion:true});
    assert.equal(result.compactionCount,compacted.compactionCount);
    assert.deepEqual(result.compaction,compacted.compaction);
    const {entries}=await engine.conversationPage(owner);
    const turn=entries.find(entry=>entry.index===result.userMessageIndex);
    assert.ok(turn.sideQuestion);
    const messages=await engine.subagentConversation({...owner,start:turn.index,id:turn.subagents[0].id});
    assert.match(messages.at(-1).text,/Visible finding/);
    assert.doesNotMatch(JSON.stringify(messages),/private scratch|hidden-value/);
    assert.equal(entries.filter(entry=>entry.subagents).length,i+1);
    const other=await engine.run({workspace,prompt:"Start"});
    await assert.rejects(engine.subagentConversation({workspace,sessionId:other.sessionId,start:turn.index,id:turn.subagents[0].id}),/unavailable/);
  }
});

test("worker updates and saved exchanges redact each captured and recalled private note",async t=>{
  const first = 'Board "A" meets on Fridays.', second = "Ship the striped crate.", recalled = "Orchard orchard shipment timing.";
  const task = "Check "+first+"\n"+second+"\n"+recalled, events = [];
  const {workspace,engine}=await setup(t,({messages})=>{
    const last = messages.at(-1), prompt = messages.findLast(message=>message.role==="user").content;
    if (prompt === "Start") return {content:"Ready."};
    if (prompt === "Follow up") {
      if (last.role === "user") {
        assert.ok(messages.some(message=>message.content?.includes(first+"\n"+second)));
        assert.ok(!messages.some(message=>message.content?.includes(recalled)));
        return tools(["recall_memory",{query:"orchard"}]);
      }
      if (last.tool_call_id === "recall_memory-0") {
        assert.ok(last.content.includes(recalled));
        return tools(["investigate",{questions:[task]}]);
      }
      return {content:"Complete."};
    }
    assert.equal(prompt,task);
    if (last.role === "user") return tools(["search_workspace",{query:first}],["read_file",{path:"evidence.txt"}]);
    return {content:"Checked "+second+" and "+recalled};
  });
  await engine.addMemory({workspace,scope:"user",text:first+"\n"+second,applyMode:"always"});
  const {sessionId} = await engine.run({workspace,prompt:"Start"});
  await engine.addMemory({workspace,scope:"workspace",text:recalled});
  await fs.writeFile(path.join(workspace,"evidence.txt"),"Evidence from "+recalled);
  const owner = {workspace,sessionId};
  const result = await engine.run({...owner,prompt:"Follow up",onSubagent:event=>events.push(event)});
  const {entries} = await engine.conversationPage(owner);
  const [agent] = entries.find(entry=>entry.index===result.userMessageIndex).subagents;
  const messages = await engine.subagentConversation({...owner,start:result.userMessageIndex,id:agent.id});
  assert.equal(agent.title,"Check [private memory]");
  assert.deepEqual(messages,events.flatMap(event=>event.message ? [event.message] : []));
  assert.ok(messages.some(message=>message.role==="Tool result" && message.text.includes("Evidence from [private memory]")));
  assert.ok(messages.some(message=>message.role==="Assistant" && message.text.includes("Checked [private memory]")));
  assert.doesNotMatch(JSON.stringify({agent,events,messages}),/meets on Fridays|striped crate|shipment timing/);
});

test("investigations receive a scoped question without private project lesson text",async t=>{
  const remedy="Use the private atlas normalization setting.", prompt="Check the atlas fixtures.";
  const investigators=[];
  const {workspace,engine}=await setup(t,request=>{
    const last=request.messages.at(-1);
    if (last.content===prompt) {
      assert.ok(request.messages[0].content.includes(remedy));
      return tools(["investigate",{questions:["Inspect the atlas tests. "+remedy]}]);
    }
    if (last.role==="user") {
      investigators.push(request);
      return {content:"Inspected the tests."};
    }
    return {content:"Done."};
  });
  await engine.correctProjectLesson({workspace,target:"Atlas packaging",symptom:"Wrong atlas size",remedy,confirmed:true});
  await engine.run({workspace,prompt});
  assert.equal(investigators.length,1);
  assert.ok(investigators[0].messages.at(-1).content.includes("Inspect the atlas tests."));
  assert.ok(!JSON.stringify(investigators[0]).includes(remedy));
});

test("an agent starts a job once, reads its observed exit, and cannot access it in another chat",async t=>{
  const args=["-e","setTimeout(()=>{console.log('finished-test');process.exitCode=7;},100)"];
  const approvals=[], starts=[];
  let jobId;
  const {workspace,engine}=await setup(t,async ({messages,tools:available})=>{
    const request=messages.findLast(message=>message.role==="user").content, last=messages.at(-1);
    if (request==="Read only") {
      assert.ok(!available.some(tool=>["start_job","cancel_job"].includes(tool.function.name)));
      if (last.role==="user") return tools(["load_app_skill",{name:"background-jobs"}]);
      if (last.tool_call_id.startsWith("load_app_skill")) {
        assert.match(JSON.parse(last.content).instructions,/list_jobs/);
        return tools(["list_jobs",{}]);
      }
      if (last.tool_call_id.startsWith("list_jobs")) return tools(["job_output",{id:JSON.parse(last.content).jobs[0].id}]);
      assert.equal(JSON.parse(last.content).exitCode,7);
      assert.match(JSON.parse(last.content).output,/finished-test/);
      return {content:"Read only."};
    }
    if (request==="Other chat") {
      if (last.role==="user") return tools(["job_output",{id:jobId}]);
      assert.match(last.content,/not found in this conversation/);
      return {content:"Isolated."};
    }
    if (last.role==="user") return tools(["start_job",{command:process.execPath,args}]);
    if (last.tool_call_id.startsWith("start_job")) {
      jobId=JSON.parse(last.content).id;
      return tools(["list_jobs",{}],["job_output",{id:jobId,waitSeconds:30}],["job_output",{id:jobId}]);
    }
    assert.equal(JSON.parse(messages.at(-3).content).jobs[0].id,jobId);
    const report=JSON.parse(last.content);
    assert.deepEqual([report.state,report.exitCode],["failed",7]);
    assert.match(report.output,/finished-test/);
    return {content:"Observed failed check."};
  });
  const result=await engine.run({workspace,prompt:"Run a long test",onJobStarted:event=>starts.push(event),approveCommand:proposal=>{
    approvals.push(proposal);
    return proposal.command===process.execPath && JSON.stringify(proposal.args)===JSON.stringify(args);
  }});
  assert.equal(result.text,"Observed failed check.");
  assert.equal(approvals.length,1);
  assert.equal(result.work.commands.length,1);
  assert.equal(result.work.commands[0].jobId,jobId);
  assert.equal(starts.length,1);
  assert.equal(starts[0].sessionId,result.sessionId);
  assert.equal(starts[0].job.id,jobId);
  assert.deepEqual(starts[0].job.args,args);
  const [savedJob]=await engine.jobs({workspace,sessionId:result.sessionId});
  assert.equal(savedJob.turnStart,result.userMessageIndex);
  assert.deepEqual(result.work.commands[0].args,args);
  assert.equal(result.work.commands[0].exitCode,7);
  assert.match(result.work.commands[0].stdout,/finished-test/);
  assert.equal((await engine.jobOutput({workspace,sessionId:result.sessionId,id:jobId})).exitCode,7);
  assert.equal((await engine.run({workspace,prompt:"Other chat"})).text,"Isolated.");
  const inspected=await engine.run({workspace,sessionId:result.sessionId,prompt:"Read only",mode:"ask"});
  assert.deepEqual(inspected.loadedSkills.map(item=>item.name),["Manage background jobs"]);
});

test("model cancellation uses a distinct command approval for the selected job",async t=>{
  let jobId;
  const {workspace,engine}=await setup(t,async ({messages})=>{
    const prompt=messages.findLast(message=>message.role==="user").content,last=messages.at(-1);
    if (last.role==="user") {
      if (prompt==="Start") return tools(["start_job",{command:process.execPath,args:["-e","setTimeout(()=>{},60000)"]}]);
      return tools(["cancel_job",{id:jobId}]);
    }
    if (prompt==="Start") jobId=JSON.parse(last.content).id;
    else if (prompt==="Decline") assert.match(last.content,/did not approve cancelling/);
    else assert.equal(JSON.parse(last.content).state,"cancelled");
    return {content:"Done."};
  });
  const first=await engine.run({workspace,prompt:"Start",approveCommand:p=>p.command===process.execPath});
  const session={workspace,sessionId:first.sessionId};
  t.after(()=>engine.cancelJob({...session,id:jobId}).catch(()=>{}));
  await engine.run({...session,prompt:"Decline",approveCommand:()=>false});
  assert.equal((await engine.jobStatus({...session,id:jobId})).state,"running");
  await engine.run({...session,prompt:"Cancel",approveCommand:p=>
    p.command==="Cancel background job" && p.args[0]===jobId && p.args[1]===process.execPath});
  assert.equal((await engine.jobStatus({...session,id:jobId})).state,"cancelled");
});
