import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import images from "./attachment-fixture.cjs";

const pool = ["code","review","small","bulk","long"];
const roles = {planner:"review",coder:"code",smallWorker:"small",largeWorker:"bulk",longContext:"long"};
function tool(name,args) {
  return {tool_calls:[{id:name,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
}

async function setup(t,respond,{decision=false,reviewCapacity,allowContextOverflow=false,compaction}={}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-operation-model-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"repo"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace,"sample.png"),images.png);
  await fs.writeFile(path.join(workspace,"note.txt"),"Test fixture.");
  const rules = [{name:"investigation",match:{worker:true},prefer:["small","bulk"]}];
  const group = {id:"auto",pool,rules,allowContextOverflow};
  if (decision) group.decisionRouter={model:"selector",path:"decisions",roles};
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost/v1",stream:false},compaction,
    defaultProfile:"auto",models:pool.map(id=>({id,images:true,maxInputTokens:id==="review" ? reviewCapacity : undefined})),profiles:[group]}));
  const requests=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    requests.push(request);
    const answer=respond(request,requests.length);
    return answer instanceof Response ? answer : Response.json({choices:[{message:answer}]});
  });
  return {engine:await createEngine({profilePath,home:path.join(tmp,"state")}),workspace,requests};
}

test("a workspace image and subsequent tool round stay with the vision-capable decision winner",async t=>{
  const {engine,workspace,requests}=await setup(t,(request,n)=>{
    if (request.questions) return Response.json({answers:[{name:"route",type:"choice",choice:"planner",
      probabilities:[{value:"planner",probability:.94}]}]});
    if (n===2) return tool("view_image",{path:"sample.png"});
    if (n===3) return tool("read_file",{path:"note.txt"});
    return {content:"Done."};
  },{decision:true});
  await engine.run({workspace,prompt:"What should we do about the next part?"});
  assert.deepEqual(requests.map(r=>r.model),["selector","review","review","review"]);
  for (const r of requests.slice(2)) assert.ok(r.messages.some(m=>Array.isArray(m.content) &&
    m.content.some(part=>part.image_url?.url==="data:image/png;base64,"+images.png.toString("base64"))));
});

test("image inspection reuses a successful fallback for this turn and the next turn honors saved priorities",async t=>{
  const {engine,workspace,requests}=await setup(t,(_request,n)=>{
    if (n===1) return new Response("",{status:503});
    if (n===2) return tool("view_image",{path:"sample.png"});
    return {content:"Done."};
  });
  await engine.saveRouterPriority({workspace,profile:"auto",priority:["small","bulk","review","code"],previousPriority:[]});
  const input={workspace,features:{disabledModels:["small"],failedModels:["bulk"]}};
  const {sessionId} = await engine.run({...input,prompt:"Inspect the picture."});
  assert.deepEqual(requests.map(r=>r.model),["review","code","code"]);
  await engine.run({...input,sessionId,prompt:"Continue."});
  assert.equal(requests.at(-1).model,"review");
});

test("a read after view_image in the same tool batch can make the working vision model ineligible",async t=>{
  const {engine,workspace,requests}=await setup(t,(_request,n)=>{
    if (n===1) return {tool_calls:[...tool("view_image",{path:"sample.png"}).tool_calls,
      ...tool("read_file",{path:"note.txt"}).tool_calls]};
    return {content:"Done."};
  },{reviewCapacity:6000});
  await engine.saveRouterPriority({workspace,profile:"auto",priority:["review","code"],previousPriority:[]});
  await fs.writeFile(path.join(workspace,"note.txt"),"Long read result.\n".repeat(2200));
  await engine.run({workspace,prompt:"Inspect the picture and the note."});
  assert.deepEqual(requests.map(r=>r.model),["review","code"]);
  assert.ok(requests[1].messages.some(m=>Array.isArray(m.content) && m.content.some(part=>part.type==="image_url")));
  assert.match(JSON.stringify(requests[1].messages),/Long read result/);
});

test("ordinary investigators keep a successful fallback across reads and start independent questions fresh",async t=>{
  const workers=[];
  let delegations=0;
  const {engine,workspace}=await setup(t,request=>{
    if (request.tools?.some(entry=>entry.function.name==="investigate")) {
      if (++delegations===1) return tool("investigate",{questions:["Trace the first entry."]});
      if (delegations===2) return tool("investigate",{questions:["Trace the second entry."]});
      return {content:"Done."};
    }
    workers.push(request);
    if (workers.length===1) return new Response("",{status:503});
    if (workers.length===2) return tool("read_file",{path:"note.txt"});
    return {content:"Checked."};
  });
  await engine.run({workspace,prompt:"Check both entries."});
  assert.deepEqual(workers.map(r=>r.model),["small","bulk","bulk","small"]);
  assert.match(JSON.stringify(workers[2].messages.at(-1)),/Test fixture/);
});

test("a tool continuation can fail back to a recovered provider without repeating the tool",async t=>{
  const {engine,workspace,requests}=await setup(t,(_request,n)=>{
    if (n===1 || n===3) return new Response("",{status:503});
    if (n===2) return tool("read_file",{path:"note.txt"});
    return {content:"Recovered using the existing read."};
  });
  const result=await engine.run({workspace,prompt:"Read the note.",
    features:{disabledModels:["small","bulk","long"]}});
  assert.deepEqual(requests.map(r=>r.model),["code","review","review","code"]);
  const replies=requests.at(-1).messages.filter(m=>m.role==="tool");
  assert.equal(replies.length,1);
  assert.match(replies[0].content,/Test fixture/);
  assert.equal(result.text,"Recovered using the existing read.");
});

test("an empty provider answer cannot complete a turn when its fallback no longer fits",async t=>{
  const {engine,workspace,requests}=await setup(t,(_request,n)=>n===1
    ? tool("read_file",{path:"nested/detail.txt"}) : {content:""},
    {reviewCapacity:3500,compaction:{strategy:"basic"}});
  const nested=path.join(workspace,"nested");
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested,"detail.txt"),"Test fixture.");
  await fs.writeFile(path.join(nested,"AGENTS.md"),"Use the documented field definitions.\n".repeat(500));
  await assert.rejects(engine.run({workspace,prompt:"Inspect the detail file.",
    features:{disabledModels:["small","bulk","long"]}}),/no text or tool calls/i);
  assert.deepEqual(requests.map(r=>r.model),["code","code"]);
});

test("successive working models preserve the configured fallback order across tool rounds",async t=>{
  const {engine,workspace,requests}=await setup(t,(_request,n)=>{
    if ([1,3,4,6].includes(n)) return new Response("",{status:503});
    if ([2,5].includes(n)) return tool("read_file",{path:"note.txt"});
    return {content:"Done."};
  });
  const result=await engine.run({workspace,prompt:"Inspect the note.",features:{disabledModels:["bulk","long"]}});
  assert.deepEqual(requests.map(r=>r.model),["code","review","review","code","small","small","code"]);
  assert.equal(result.model,"code");
});

test("ordinary tool rounds recheck hard capacity after compaction",async t=>{
  for (const scenario of [
    {name:"a fitting fallback",expected:"code"},
    {name:"a fitting fallback with overflow enabled",allowContextOverflow:true,expected:"code"},
    {name:"an automatic overflow route when no model fits",allowContextOverflow:true,onlyReview:true,expected:"review"},
    {name:"a pin that cannot fit",allowContextOverflow:true,pin:true},
    {name:"a soft compaction budget below physical capacity",reviewCapacity:16000,expected:"review"},
  ]) await t.test(scenario.name,async t=>{
    const {engine,workspace,requests}=await setup(t,(_request,n)=>n===1
      ? tool("read_file",{path:"nested/detail.txt"}) : {content:"Done."},
      {reviewCapacity:scenario.reviewCapacity ?? 3500,allowContextOverflow:scenario.allowContextOverflow,
        compaction:{strategy:"basic",inputTokens:2200}});
    await engine.saveRouterPriority({workspace,profile:"auto",priority:["review","code"],previousPriority:[]});
    const nested=path.join(workspace,"nested");
    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested,"detail.txt"),"Long read result.\n".repeat(2200));
    // The newly active scoped instructions alone no longer fit the small model.
    // Retaining a shorter excerpt of the tool result cannot resolve that limit.
    await fs.writeFile(path.join(nested,"AGENTS.md"),"Use the documented field definitions.\n".repeat(500));
    const task=engine.run({workspace,prompt:"Inspect the detail file.",model:scenario.pin ? "review" : undefined,
      features:scenario.onlyReview ? {disabledModels:pool.filter(id=>id!=="review")} : {}});
    if (scenario.expected) {
      assert.equal((await task).model,scenario.expected);
      assert.deepEqual(requests.map(r=>r.model),["review",scenario.expected]);
    } else {
      await assert.rejects(task,/input limit|context limit/i);
      assert.deepEqual(requests.map(r=>r.model),["review"]);
    }
  });
});
