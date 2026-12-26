import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { estimateTokens } from "../packages/engine/context.js";
import { readManifest } from "../packages/engine/sessions.js";
import imageFixture from "./attachment-fixture.cjs";

test("cold automatic, aliased and pinned routes use their model's input capacity for memory",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-route-memory-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(tmp,"repo"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"small",contextWindow:2048,maxOutputTokens:1024},{id:"input-only",maxInputTokens:512}],
    profiles:[{id:"default",modelId:"automatic-small",pool:["small"],rules:[]},{id:"other",pool:["input-only"],rules:[]}],
    aliases:{exact:{previous:"automatic-small"}},memory:{maxTokens:"10%"}}));
  const engine=await createEngine({profilePath,home}),packets=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    packets.push(JSON.parse(body));
    return Response.json({choices:[{message:{content:"Ready."}}]});
  });
  for (let i=0;i<30;i++) await engine.addMemory({workspace,text:"Remember row "+i+" "+ "x".repeat(90)});
  const draft={workspace,prompt:"Which row?",toolsEnabled:false};
  for (const [selection,model,limit] of [[{},"small",102],[{model:"small"},"small",102],
    [{model:"previous"},"small",102],[{profile:"other"},"input-only",51]]) {
    const calls=packets.length;
    const preview=await engine.estimateContext({...draft,...selection});
    assert.equal(preview.overBudget,false);
    assert.equal(preview.inputLimit,model === "small" ? 1024 : 512);
    assert.equal(preview.contextWindow,model === "small" ? 2048 : null);
    assert.equal(packets.length,calls);
    await engine.run({...draft,...selection});
    assert.equal(packets.length,calls+1);
    const sent=packets.at(-1);
    assert.equal(sent.model,model);
    assert.match(sent.messages[0].content,/Remember row/);
    const prefix=engine.appMemoryGuide+"\n\n";
    assert.ok(sent.messages[0].content.startsWith(prefix));
    assert.ok(estimateTokens(sent.messages[0].content.slice(prefix.length))<=limit);
    assert.equal(estimateTokens(sent.messages),preview.estimatedTokens);
  }
  await assert.rejects(engine.estimateContext({...draft,model:"unconfigured"}),/Unknown model/);
  const oversized=await engine.estimateContext({...draft,prompt:"x".repeat(6000)});
  assert.equal(oversized.overBudget,true);
});

test("the read-only draft estimate includes the context used to route and send each turn",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-estimate-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"data"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(path.join(workspace,"src"),{recursive:true});
  await fs.writeFile(path.join(workspace,"src","AGENTS.md"),"Keep the existing return type.");
  await fs.writeFile(path.join(workspace,"src","sum.js"),"export const sum = (a,b) => a+b;");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"small",maxInputTokens:250},{id:"large",maxInputTokens:5000,images:true}],
    profiles:[{id:"default",pool:["small","large"],rules:[]},
      {id:"overflow",pool:["small"],rules:[],allowContextOverflow:true}]}));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    calls.push(JSON.parse(body));
    return Response.json({choices:[{message:{content:"The function adds its two arguments."}}]});
  });
  const engine = await createEngine({profilePath,home});
  await engine.addMemory({workspace,scope:"workspace",text:"Prefer numeric examples.",applyMode:"always"});
  const input = {workspace,prompt:"Explain this function.",mode:"ask",
    attachments:[await engine.readSelection(workspace,"src/sum.js",1,1)]};
  const preview = await engine.estimateContext(input);
  const rows = new Map(preview.breakdown.map(row => [row.label,row.tokens]));
  assert.ok(rows.get("Instruction files") > 0);
  assert.ok(rows.get("App memory") > 0);
  assert.ok(rows.get("Memory") > 0);
  assert.equal(rows.get("Tool definitions"),preview.toolTokens);
  assert.ok(rows.get("Attachment 1 · src/sum.js") > 0);
  const large = {kind:"text",name:"diagnostics.log",text:"error\t404\r\n".repeat(3000)};
  const expanded = await engine.estimateContext({...input,attachments:[...input.attachments,large]});
  assert.equal(expanded.breakdown[0].label,"Attachment 2 · diagnostics.log");
  assert.equal(expanded.breakdown[0].attachmentIndex,1,"Sorted cost rows retain their position in the draft");
  assert.equal(expanded.breakdown.reduce((sum,row) => sum + row.tokens,0),expanded.estimatedTokens);
  assert.equal(expanded.overBudget,true);
  assert.deepEqual((await engine.estimateContext(input)).breakdown,preview.breakdown);
  const crop={kind:"image",name:"Preview region.png",bytes:imageFixture.png};
  const pair=await engine.estimateContext({...input,attachments:[crop,{...crop,caption:"Second crop"}]});
  const crops=pair.breakdown.filter(row=>row.label.includes(crop.name));
  assert.deepEqual(crops.map(r=>r.label),["Attachment 2 · Preview region.png","Attachment 1 · Preview region.png"]);
  assert.ok(crops.every(row=>row.tokens>=pair.imageTokens/2));
  assert.equal(pair.breakdown.reduce((sum,row)=>sum+row.tokens,0),pair.estimatedTokens);
  assert.equal(calls.length,0);
  const imageInput = {...input,features:{hasImages:true}};
  const incompatible = await engine.estimateContext({...imageInput,model:"large",prompt:"/model small Describe the image."});
  assert.equal(incompatible.model,undefined);
  assert.equal(incompatible.requestedModel,"small");
  const compatible = await engine.estimateContext({...imageInput,model:"small",prompt:"Use large to describe the image."});
  assert.equal(compatible.model,"large");
  assert.equal(compatible.requestedModel,"large");
  assert.equal(preview.overBudget,false);
  assert.equal((await engine.estimateContext({...input,profile:"overflow"})).overBudget,true);
  assert.ok(preview.estimatedTokens>250 && preview.toolTokens>0);
  assert.deepEqual(await engine.sessions(workspace),[]);
  await assert.rejects(fs.access(path.join(home,"memory-context")),{code:"ENOENT"});
  const activity = [];
  const first = await engine.run({...input,onActivity:event=>activity.push(event)});
  assert.deepEqual(calls.map(call=>call.model),["large"]);
  const actual = calls[0];
  assert.match(actual.messages[0].content,/Keep the existing return type/);
  assert.match(actual.messages[0].content,/Prefer numeric examples/);
  assert.equal(preview.estimatedTokens,estimateTokens(actual.messages)+estimateTokens(actual.tools));
  assert.ok(activity.some(event=>event.phase==="generation" && event.model==="large"));
  assert.equal(first.lastTurn.toolCalls,0);
  assert.ok(first.lastTurn.elapsedMs>=first.lastTurn.firstTextMs);
  const followup = {workspace,sessionId:first.sessionId,mode:"act",prompt:"Give an example."};
  const before = await readManifest(home,workspace,first.sessionId);
  const estimate = await engine.estimateContext(followup);
  assert.ok(estimate.breakdown.some(row => row.label === "Conversation history" && row.tokens > 0));
  assert.deepEqual(await readManifest(home,workspace,first.sessionId),before);
  assert.equal(calls.length,1);
  await engine.run(followup);
  assert.equal(estimate.estimatedTokens,estimateTokens(calls[1].messages)+estimateTokens(calls[1].tools));
});
