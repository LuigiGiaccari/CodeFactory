import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { estimateTokens } from "../packages/engine/context.js";
import { readSession, withSession } from "../packages/engine/sessions.js";

const roles = {planner:"review",coder:"code",smallWorker:"small",largeWorker:"bulk",longContext:"long"};
function call(name,args,id = name) {
  return {id,type:"function",function:{name,arguments:JSON.stringify(args)}};
}
function answer(choice) {
  return Response.json({answers:[{name:"route",type:"choice",choice,probabilities:[{value:choice,probability:.92}]}],
    usage:{prompt_tokens:7,completion_tokens:1}});
}
async function setup(t,respond,{cache = false,compaction} = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-decision-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home=path.join(tmp,"state"), workspace=path.join(tmp,"repo"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const pool=["code","small","review","bulk","long"];
  const rules=[{name:"worker",match:{worker:true},prefer:["small","bulk"]}];
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost/v1",stream:false},compaction,
    defaultProfile:"standard",models:pool.map(id=>({id,maxInputTokens:250000,images:true,...(cache && {promptCache:"content-blocks"})})),
    profiles:[{id:"standard",pool,rules},{id:"ordinary-small",pool:["small"],rules:[]},{id:"trial",pool,rules,
      decisionRouter:{model:"selector",path:"decisions",roles}}]}));
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url,{body})=>{
    const request=JSON.parse(body);
    requests.push(request);
    const result=await respond(request,url);
    return result instanceof Response ? result : Response.json({choices:[{message:result}],usage:{prompt_tokens:10,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,requests};
}

test("the alternate selector is opt-in, metered separately, and receives only the current user task",async t=>{
  let fail = false;
  const {engine,workspace,home,requests} = await setup(t,(request,url)=>{
    if (request.questions) {
      assert.equal(new URL(url).pathname,"/v1/decisions");
      return fail ? Response.json({error:{usage:{prompt_tokens:3,completion_tokens:0}}},{status:503}) : answer("planner");
    }
    return {content:"Done."};
  },{cache:true});
  const first=await engine.run({workspace,prompt:"old history sentinel"});
  const sessionId=first.sessionId;
  assert.deepEqual(requests.map(r=>r.model),["code"]);
  const options={workspace,sessionId,profile:"trial",prompt:"Please review this.",
    attachments:[{name:"context.txt",text:"attachment sentinel"}]};
  await engine.estimateContext(options);
  assert.equal(requests.length,1);
  assert.equal((await engine.run(options)).model,"review");
  assert.deepEqual(requests.map(r=>r.model),["code","selector","review"]);
  assert.equal(JSON.parse(requests[1].input).task,"Please review this.");
  assert.doesNotMatch(JSON.stringify(requests[1]),/old history sentinel|attachment sentinel/);
  const sent=requests.at(-1).messages;
  assert.match(JSON.stringify(sent),/attachment sentinel/);
  assert.match(JSON.stringify(sent),/cache_control/);
  assert.doesNotMatch(JSON.stringify(sent),/least expensive suitable role/);
  await engine.run({...options,prompt:"/model small Check the next file."});
  assert.equal(requests.length,4);
  assert.equal(requests.at(-1).model,"small");
  fail=true;
  assert.equal((await engine.run({...options,prompt:"What should we do about the next part?"})).model,"code");
  const {ledger}=await readSession(home,workspace,sessionId);
  assert.deepEqual(ledger.filter(row=>row.kind==="routing-decision").map(row=>[row.status,row.usage?.inputTokens]),
    [["success",7],["failed",3]]);
});

test("a paid routing decision pauses before dispatch and its preview contains the dispatched decision input",async t=>{
  const {engine,workspace,requests}=await setup(t,request=>request.questions ? answer("planner") :
    Response.json({choices:[{message:{content:"Done."}}],usage:{cost_usd:1}}));
  const {sessionId}=await engine.run({workspace,prompt:"Unrelated original conversation"});
  const scope={workspace,sessionId};
  await engine.setConversationBudget({...scope,budget:{currency:"USD",amount:1}});
  const options={...scope,profile:"trial",prompt:"Please review this.",attachments:[{name:"notes.txt",text:"attachment sentinel"}]};
  await assert.rejects(engine.run({...options,approveBudget:()=>false}),{code:"BUDGET_REACHED"});
  assert.equal(requests.length,1);
  assert.deepEqual((await engine.requestInsights(scope)).requests.map(row=>row.kind),["completion"]);
  const resumed=await engine.run({...options,approveBudget:pause=>{assert.equal(pause.spent,1);return true;}});
  assert.equal(resumed.model,"review");
  assert.deepEqual(requests.map(item=>item.model),["code","selector","review"]);
  const snapshots=(await engine.requestInsights(scope)).requests;
  assert.deepEqual(snapshots.map(row=>row.kind),["completion","routing-decision","completion"]);
  assert.equal(snapshots[1].model,"selector");
  assert.deepEqual(snapshots[1].sections.map(row=>row.text),[requests[1].input,JSON.stringify(requests[1].questions)]);
  assert.doesNotMatch(JSON.stringify(snapshots[1]),/Unrelated original conversation|attachment sentinel/);
});

test("a tool round rechecks the full input threshold and retries preserve the eligible order",async t=>{
  const {engine,workspace,requests}=await setup(t,request=>{
    if (request.questions) return answer("smallWorker");
    if (request.messages.at(-1).role==="user")
      return {tool_calls:[call("read_file",{path:"details.txt"})]};
    if (request.model==="code") return new Response("",{status:503});
    return {content:"Done."};
  });
  await fs.writeFile(path.join(workspace,"details.txt"),"Found details.\n".repeat(2200));
  const base={workspace,profile:"trial",prompt:"Review this. "};
  const preview=await engine.estimateContext(base);
  const prompt=base.prompt+"x".repeat((23000-preview.estimatedTokens)*4);
  assert.equal((await engine.estimateContext({...base,prompt})).estimatedTokens,23000);
  await engine.run({...base,prompt});
  assert.deepEqual(requests.map(request=>request.model),["selector","small","code","review"]);
  assert.equal(estimateTokens(requests[1].messages)+estimateTokens(requests[1].tools),23000);
  assert.ok(estimateTokens(requests[2].messages)+estimateTokens(requests[2].tools)<100000);
  assert.deepEqual(engine.route({profile:"trial",model:"small",estimatedTokens:100001}).candidates,["small"]);
  assert.ok(!engine.route({profile:"trial",estimatedTokens:100001}).candidates.includes("small"));
});

test("the trial withholds the small worker for dense text and uncounted media while preserving pins and ordinary routes",async t=>{
  const {engine,workspace,requests}=await setup(t,request=>request.questions ? answer("smallWorker") : {content:"Done."});
  const dense="漢☃‼{}\\".repeat(13000);
  const options={workspace,profile:"trial",prompt:dense,toolsEnabled:false};
  assert.ok((await engine.estimateContext(options)).estimatedTokens<100000);
  assert.equal((await engine.run(options)).model,"code");
  assert.ok(!requests.find(request=>request.questions).questions[0].choices.some(choice=>choice.value==="smallWorker"));
  const before=requests.length;
  assert.equal((await engine.run({...options,prompt:"/model small "+dense})).model,"small");
  assert.equal((await engine.run({...options,profile:"ordinary-small"})).model,"small");
  assert.equal((await engine.run({...options,prompt:"Review the image.",features:{hasImages:true}})).model,"code");
  assert.deepEqual(requests.slice(before).map(r=>r.model),["small","small","code"]);
});

test("workers choose once per operation, share identical decisions in flight, and withhold source excerpts",async t=>{
  const {engine,workspace,home,requests}=await setup(t,request=>{
    if (request.questions) return answer(JSON.parse(request.input).worker ? "planner" : "coder");
    const last=request.messages.at(-1);
    if (request.tools?.some(tool=>tool.function.name==="investigate")) {
      if (last.role==="tool") return {content:"Workers finished."};
      return {tool_calls:[call("investigate",{questions:["Trace the parser","Trace the parser"]}),
        call("consult_model",{task:"Explain the findings\nprivate excerpt sentinel"})]};
    }
    if (request.tools && last.role==="user") return {tool_calls:[call("read_file",{path:"sample.txt"})]};
    return {content:"Checked."};
  });
  await fs.writeFile(path.join(workspace,"sample.txt"),"repository data sentinel");
  const result=await engine.run({workspace,profile:"trial",prompt:"Check the repository."});
  const decisions=requests.filter(r=>r.questions);
  assert.deepEqual(decisions.map(r=>JSON.parse(r.input).task),["Check the repository.","Trace the parser","Explain the findings"]);
  assert.doesNotMatch(JSON.stringify(decisions),/private excerpt sentinel|repository data sentinel/);
  const {ledger}=await readSession(home,workspace,result.sessionId);
  assert.deepEqual(ledger.filter(entry=>entry.kind==="investigation").map(entry=>entry.model),Array(4).fill("review"));
  assert.equal(ledger.find(entry=>entry.kind==="consultation").model,"review");
  assert.equal(result.cost.calls,requests.length);
});

test("the conservative guard applies to real consultation input and growing investigation history",async t=>{
  const {engine,workspace,requests}=await setup(t,request=>{
    if (request.questions) return answer(JSON.parse(request.input).worker ? "smallWorker" : "coder");
    const last=request.messages.at(-1);
    if (request.tools?.some(tool=>tool.function.name==="investigate")) {
      if (last.role === "tool") return {content:"Finished."};
      return {tool_calls:[call("investigate",{questions:["Trace this."]}),call("consult_model",{task:"Explain the text\n"+"漢".repeat(35000)})]};
    }
    // Grow the worker's input until routing moves it to the larger model.
    if (request.tools && request.model==="small") return {tool_calls:[1,2,3].map(n=>call("read_file",{path:"notes.txt"},"r"+n))};
    return {content:"Done."};
  });
  await fs.writeFile(path.join(workspace,"notes.txt"),("漢".repeat(60)+"\n").repeat(100));
  const result=await engine.run({workspace,profile:"trial",prompt:"Investigate and summarize."});
  const work=requests.filter(r=>!r.questions && !r.tools?.some(tool=>tool.function.name==="investigate"));
  assert.deepEqual(work.map(r=>r.model),["small","small","small","bulk","bulk"]);
  assert.ok(work.every(r=>r.model!=="small" || Buffer.byteLength(JSON.stringify(r))<100000));
  assert.equal(result.cost.calls,requests.length);
});

test("oversized automatic summaries stay local, and an explicitly requested summarizer can run",async t=>{
  const {engine,workspace,home,requests}=await setup(t,request=>request.questions ? answer("coder") : {content:"Done."},
    {compaction:{strategy:"summary",summaryModel:"small",inputTokens:60000}});
  const seed = ()=>withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=Array.from({length:80},(_,i)=>({role:i%2 ? "assistant":"user",content:"\u0001".repeat(2200)}));
    await save();
    return session.sessionId;
  });
  const sessionId=await seed();
  const auto=await engine.run({workspace,sessionId,profile:"trial",prompt:"Next."});
  assert.equal(auto.compaction.strategy,"basic");
  const virtual=await engine.compact({workspace,sessionId:await seed(),model:"trial"});
  assert.equal(virtual.compaction.strategy,"basic");
  assert.ok(!requests.some(r=>r.model==="small"));
  const manual=await engine.compact({workspace,sessionId:await seed(),profile:"trial",model:"small"});
  assert.equal(manual.compaction.strategy,"summary");
  assert.equal(requests.at(-1).model,"small");
  assert.ok(Buffer.byteLength(JSON.stringify(requests.at(-1)))>100000);
});

test("schema repair rechecks its draft budget and honors an explicit turn model",async t=>{
  const {engine,workspace,requests}=await setup(t,request=>{
    if (request.questions) return answer("smallWorker");
    const repair=request.messages[0]?.content.startsWith("Reformat the supplied draft");
    return {content:repair ? "true" : "漢".repeat(35000)};
  });
  const outputFormat={instruction:"Return true.",validationError:text=>text==="true" ? undefined : "Expected true."};
  const options={workspace,profile:"trial",prompt:"Return the result.",outputFormat,toolsEnabled:false};
  assert.equal((await engine.run(options)).text,"true");
  assert.deepEqual(requests.map(r=>r.model),["selector","small","code"]);
  assert.ok(Buffer.byteLength(JSON.stringify(requests.at(-1)))>100000);
  assert.equal((await engine.run({...options,prompt:"/model small Return the result."})).text,"true");
  assert.deepEqual(requests.slice(3).map(r=>r.model),["small","small"]);
});
