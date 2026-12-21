import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../packages/engine/index.js";
import { readSession } from "../packages/engine/sessions.js";
import { createProjectConversation } from "../packages/engine/project-context.js";
import fixture from "./attachment-fixture.cjs";

async function setup(t,respond,{visionInputLimit,configure}={}) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-view-image-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"state"), workspace=path.join(tmp,"project"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config={version:1,
    connection:{baseURL:"http://127.0.0.1:9999/v1",stream:false},
    models:[{id:"text"},{id:"sight",images:true,maxInputTokens:visionInputLimit},{id:"backup",images:true,maxInputTokens:visionInputLimit}],
    profiles:[{id:"auto",pool:["text","sight","backup"],rules:[]}],defaultProfile:"auto"};
  configure?.(config);
  await fs.writeFile(profilePath,JSON.stringify(config));
  const requests=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    requests.push(request);
    const reply=await respond(request,requests.length);
    if (reply instanceof Response) return reply;
    return Response.json({choices:[{message:{role:"assistant",...reply},finish_reason:reply.tool_calls?"tool_calls":"stop"}]});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,requests,tmp};
}

function call(name,args,id) {
  return {type:"function",id,function:{name,arguments:JSON.stringify(args)}};
}
const view = (name,id="image") => call("view_image",{path:name},id);
const ask = (...calls) => ({content:null,tool_calls:calls});

test("a run inspects its generated screenshot, falls back only to vision models, and persists just the receipt",async t=>{
  const encoded=fixture.png.toString("base64"),args=["-e","require('node:fs').copyFileSync('reference.png','rendered.png')"];
  const {workspace,home,engine,requests}=await setup(t,(_request,sequence)=>{
    if (sequence===1) return ask(call("run_command",{command:process.execPath,args},"render"));
    if (sequence===2) return ask(view("rendered.png"),call("read_file",{path:"note.txt"},"note"));
    if (sequence===3) return Response.json({error:{message:"busy"}},{status:503});
    if (sequence===4) return {...ask(call("read_file",{path:"note.txt"},"inspect-note")),content:encoded};
    return {content:sequence===5 ? "Saw the screenshot. "+encoded : "Done."};
  });
  await fs.writeFile(path.join(workspace,"reference.png"),fixture.png);
  await fs.writeFile(path.join(workspace,"note.txt"),"Test output");
  const approvals=[];
  const result=await engine.run({workspace,prompt:"Render and inspect",mode:"act",
    actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},
    approveCommand:proposal=>proposal.command===process.execPath,
    approveRead:proposal=>{approvals.push([proposal.tool,proposal.arguments.path]);return true;}});
  const renderReceipt=requests[1].messages.find(message=>message.tool_call_id==="render").content;
  assert.match(renderReceipt,/"exitCode":0/,renderReceipt);
  assert.deepEqual(await fs.readFile(path.join(workspace,"rendered.png")),fixture.png);
  assert.deepEqual(approvals,[["view_image","rendered.png"],["read_file","note.txt"],["read_file","note.txt"]]);
  assert.deepEqual(requests.map(r=>r.model),["text","text","sight","backup","backup"]);
  for (const request of requests.slice(2,4)) {
    const messages=request.messages;
    assert.deepEqual(messages.slice(-3,-1).map(m=>[m.role,m.tool_call_id]),[["tool","image"],["tool","note"]]);
    assert.deepEqual(messages.at(-1),{role:"user",content:[
      {type:"text",text:"Workspace image returned by view_image: rendered.png (2×1)"},
      {type:"image_url",image_url:{url:"data:image/png;base64,"+encoded}}]});
  }
  const prefix=requests[3].messages;
  assert.deepEqual(requests[4].messages.slice(0,prefix.length),prefix);
  assert.equal(requests[4].messages.at(-1).tool_call_id,"inspect-note");
  const saved=JSON.stringify(await readSession(home,workspace,result.sessionId));
  assert.match(saved,/Opened workspace image rendered\.png/);
  assert.ok(!saved.includes(encoded));
  const insights=JSON.stringify((await engine.requestInsights({workspace,sessionId:result.sessionId})).requests);
  assert.match(insights,/rendered\.png/);
  assert.ok(!insights.includes(encoded) && !insights.includes("data:image/"));
  await engine.run({workspace,sessionId:result.sessionId,prompt:"Continue"});
  assert.ok(!JSON.stringify(requests.at(-1)).includes(encoded));
});

test("compaction keeps images from older tool groups beside the summary and newer images with their replies",async t=>{
  const {workspace,engine,requests}=await setup(t,(_request,sequence)=>{
    if (sequence===1) return ask(view("first.png","first"),call("read_file",{path:"long.txt"},"long"));
    if (sequence===2) return ask(view("second.png","second"));
    if (sequence===3) return Response.json({error:{code:"context_length_exceeded",message:"Context length exceeded."}},{status:400});
    return {content:"Finished."};
  });
  await fs.writeFile(path.join(workspace,"first.png"),fixture.png);
  await fs.writeFile(path.join(workspace,"second.png"),fixture.png);
  await fs.writeFile(path.join(workspace,"long.txt"),"Long tool result. ".repeat(600));
  await engine.run({workspace,prompt:"Compare both images.",model:"sight"});
  const before=requests[2].messages;
  assert.deepEqual(before.slice(0,requests[1].messages.length),requests[1].messages);
  const after=requests[3].messages;
  const summary=after.findIndex(m=>typeof m.content==="string" && m.content.startsWith("Earlier conversation summary:"));
  assert.ok(summary>=0);
  assert.match(after[summary+1].content[0].text,/first\.png/);
  assert.equal(after.at(-2).tool_call_id,"second");
  assert.match(after.at(-1).content[0].text,/second\.png/);
});

test("denied reads, outside paths, file aliases and invalid images never send pixels",async t=>{
  const paths=["denied.png","../outside.png","alias.png","invalid.png",".git/data.png","linked/hidden.png"];
  const {workspace,engine,requests,tmp}=await setup(t,(_request,sequence)=>sequence===1
    ? ask(...paths.map((name,i)=>view(name,"read-"+i))) : {content:"Finished."});
  const outside=path.join(tmp,"outside.png");
  const external=path.join(tmp,"external");
  await fs.mkdir(external);
  await fs.writeFile(path.join(external,"hidden.png"),fixture.png);
  await fs.symlink(external,path.join(workspace,"linked"),process.platform==="win32" ? "junction" : "dir");
  await fs.writeFile(outside,fixture.png);
  await fs.link(outside,path.join(workspace,"alias.png"));
  await fs.writeFile(path.join(workspace,"denied.png"),fixture.png);
  await fs.writeFile(path.join(workspace,"invalid.png"),"example");
  await engine.run({workspace,prompt:"Inspect",mode:"act",
    actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},
    approveRead:proposal=>proposal.arguments.path!=="denied.png"});
  const replies=requests[1].messages.filter(message=>message.role==="tool").map(message=>message.content);
  assert.match(replies[0],/did not approve/);
  assert.match(replies[1],/outside/);
  assert.match(replies[2],/without aliases/);
  assert.match(replies[3],/intact/);
  assert.match(replies[4],/outside/);
  assert.match(replies[5],/without symbolic links/);
  assert.equal(requests[1].model,"text");
  assert.ok(!JSON.stringify(requests).includes(fixture.png.toString("base64")));
});

test("a side question can inspect the primary screenshot in a multi-folder project without reading a secondary root",async t=>{
  const {workspace,engine,home,requests,tmp}=await setup(t,(_request,sequence)=>sequence===2
    ? ask(call("view_image",{repository:"repo1 (secondary)",path:"sample.png"},"foreign"),view("sample.png"))
    : {content:"Done."});
  const secondary=path.join(tmp,"secondary");
  await fs.mkdir(secondary);
  await fs.writeFile(path.join(workspace,"sample.png"),fixture.png);
  const sessionId=await createProjectConversation({home,preferencesHome:home,workspace,folders:[secondary]});
  const ctx={workspace,sessionId};
  await engine.run({...ctx,prompt:"Start."});
  await engine.run({...ctx,prompt:"Inspect the primary screenshot.",sideQuestion:true});
  const body=requests[2];
  assert.match(body.messages.find(m=>m.tool_call_id==="foreign").content,/primary workspace/);
  assert.equal(body.model,"sight");
  assert.equal(body.messages.at(-1).content[1].image_url.url,"data:image/png;base64,"+fixture.png.toString("base64"));
  const saved=await readSession(home,workspace,sessionId);
  assert.equal(saved.messages.at(-1).sideQuestion,true);
  assert.ok(!JSON.stringify(saved).includes("Opened workspace image"));
});

test("the image read explains a vision input limit and keeps a text-only request when no candidate fits",async t=>{
  const {workspace,engine,requests}=await setup(t,(_request,sequence)=>sequence===1 ? ask(view("sample.png")) : {content:"Done."},
    {visionInputLimit:100});
  await fs.writeFile(path.join(workspace,"sample.png"),fixture.png);
  await engine.run({workspace,prompt:"Inspect."});
  assert.match(requests[1].messages.at(-1).content,/image-capable route's input limit/);
  assert.equal(requests[1].model,"text");
  assert.ok(!JSON.stringify(requests).includes(fixture.png.toString("base64")));
});

test("an explicitly selected text model cannot request or receive screenshot bytes",async t=>{
  const {workspace,engine,requests}=await setup(t,(_request,sequence)=>sequence===1 ? ask(view("sample.png")) : {content:"Done."});
  await fs.writeFile(path.join(workspace,"sample.png"),fixture.png);
  await engine.run({workspace,prompt:"Inspect",mode:"ask",model:"text"});
  assert.deepEqual(requests.map(r=>r.model),["text","text"]);
  assert.ok(requests.every(r=>!r.tools.some(tool=>tool.function.name==="view_image")));
  assert.match(requests[1].messages.at(-1).content,/No eligible image-capable model/);
  assert.ok(!JSON.stringify(requests).includes(fixture.png.toString("base64")));
});

test("Frontier decisions and model directives preserve screenshot eligibility on every dispatch",async t=>{
  for (const smallOnly of [false,true]) await t.test(smallOnly ? "only the small worker supports images" : "two eligible vision models",async t=>{
    const encoded=fixture.png.toString("base64");
    const {workspace,engine,requests}=await setup(t,request=>{
      if (request.questions) return Response.json({answers:[{name:"route",type:"choice",choice:"planner",
        probabilities:[{value:"planner",probability:.92}]}]});
      const last=request.messages.at(-1);
      if (last.role==="user" && typeof last.content==="string") return ask(view("rendered.png"));
      if (request.model==="sight") return Response.json({error:{message:"busy"}},{status:503});
      return {content:"Done."};
    },{configure:config=>{
      config.models.push({id:"planner"},{id:"small",images:true});
      if (smallOnly) for (const model of config.models) model.images=model.id==="small";
      const group=config.profiles[0];
      group.pool=["text","planner","small","sight","backup"];
      group.decisionRouter={model:"selector",path:"decisions",roles:{
        planner:"planner",coder:"text",smallWorker:"small",largeWorker:"backup",longContext:"sight"}};
    }});
    await fs.writeFile(path.join(workspace,"rendered.png"),fixture.png);
    await engine.run({workspace,prompt:"What should we do about the next part?"});
    assert.deepEqual(requests.map(r=>r.model),smallOnly ? ["selector","planner","planner"] : ["selector","planner","sight","backup"]);
    assert.equal(requests[1].tools.some(tool=>tool.function.name==="view_image"),!smallOnly);
    for (const r of requests) assert.equal(JSON.stringify(r).includes(encoded),["sight","backup"].includes(r.model));

    requests.length=0;
    await engine.run({workspace,model:"small",prompt:"/model text Inspect the screenshot."});
    assert.deepEqual(requests.map(r=>r.model),["text","text"]);
    assert.ok(!JSON.stringify(requests).includes(encoded));
    assert.ok(!requests[0].tools.some(tool=>tool.function.name==="view_image"));

    requests.length=0;
    await engine.run({workspace,model:"text",prompt:"/model small Inspect the screenshot."});
    assert.deepEqual(requests.map(r=>r.model),["small","small"]);
    assert.ok(JSON.stringify(requests[1].messages.at(-1)).includes(encoded));
  });
});
