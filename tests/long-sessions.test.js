import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";
import { compactContext, estimateTokens, projected } from "../packages/engine/context.js";
import { secondaryText, suggest } from "../packages/engine/suggestions.js";
import { historyPage } from "../packages/engine/history.js";

test("large discussion entries page without splitting or skipping their contents",async()=>{
  const content="x".repeat(600000);
  const record={messages:[{role:"user",content},{role:"assistant",content}]};
  const first=await historyPage("",record,{});
  assert.deepEqual(first,{entries:[{role:"assistant",index:1,text:content}],before:1});
  assert.deepEqual(await historyPage("",record,{before:first.before}),{entries:[{role:"user",index:0,text:content}],before:null});
});

test("very long history migrates once and repeated resume preserves indices, accounting and immutable prefixes",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-archive-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config={version:1,connection:{baseURL:"http://localhost",stream:false},defaultProfile:"main",
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}],compaction:{strategy:"basic",inputTokens:2048,threshold:0.9}};
  await fs.writeFile(profilePath,JSON.stringify(config));
  const initial=12000;
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=Array.from({length:initial},(_,i)=>({role:i%2?"assistant":"user",
      content:i===0?"Keep the wire format unchanged.":"Observation "+i+" for the long conversation."}));
    session.ledger=Array.from({length:150},()=>({model:"sample",kind:"completion",usage:{inputTokens:2,outputTokens:1}}));
    await save(); return session.sessionId;
  });
  const first=await readManifest(home,workspace,id);
  assert.ok(first.messages.length<128 && first.historyParts.messages.length>90);
  const outgoing=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    outgoing.push(JSON.parse(body));
    return Response.json({choices:[{message:{content:"Continue the investigation."}}],usage:{prompt_tokens:2,completion_tokens:1}});
  });
  const fields={workspace,sessionId:id};
  for (let turn=0;turn<3;turn++) {
    const engine=await createEngine({profilePath,home});
    const result=await engine.run({...fields,prompt:"Continue "+turn,toolsEnabled:false});
    assert.equal(result.cost.calls,151+turn);
    assert.ok(estimateTokens(outgoing.at(-1).messages)<2048);
    assert.match(JSON.stringify(outgoing.at(-1).messages),/Keep the wire format unchanged/);
  }
  const last=await readManifest(home,workspace,id);
  assert.deepEqual(last.historyParts.messages.slice(0,first.historyParts.messages.length),first.historyParts.messages);
  assert.equal((await readSession(home,workspace,id)).messages.length,initial+6);
  const engine=await createEngine({profilePath,home});
  const fromDisk=[];
  const original=fs.readFile.bind(fs);
  t.mock.method(fs,"readFile",async(file,...args)=>{fromDisk.push(file);return original(file,...args);});
  assert.ok((await engine.sessionState(fields)).compaction.count>0);
  assert.equal((await engine.conversationCost(fields)).calls,153);
  assert.equal((await engine.conversationPage({...fields,limit:8})).entries.at(-1).index,initial+5);
  assert.ok(fromDisk.filter(file=>file.includes("history-parts")).length<5,"History listing scanned old pages");
  const earlier=await engine.conversationPage({...fields,before:3,limit:3});
  assert.equal(earlier.entries[0].text,"Keep the wire format unchanged.");
  assert.equal(earlier.before,null);
  await assert.rejects(engine.conversationPage({...fields,before:Infinity}),/valid history cursor/);
  await assert.rejects(engine.conversationPage({...fields,limit:201}),/valid history cursor/);
  const part=first.historyParts.messages[0].hash;
  await fs.writeFile(path.join(home,"history-parts",part.slice(0,2),part+".json"),"[]");
  await assert.rejects(engine.conversationPage({...fields,before:1}),/differs from its manifest/);
});

test("successive provider outages retain verbatim goals, source positions and decisions within a bounded projection",async()=>{
  const config={models:[{id:"m"}],compaction:{inputTokens:2048}};
  const session={messages:[{role:"user",content:"Preserve both output columns."},{role:"assistant",content:"Decision: use the schema fixture."}]};
  const failure=Object.assign(Error("Unavailable"),{name:"ProviderError"});
  for (let batch=0;batch<6;batch++) {
    for (let i=0;i<150;i++) session.messages.push({role:"user",content:"Check row "+i},{role:"assistant",content:"Checked "+i});
    await compactContext({config,session,model:"m",reason:"threshold",trackedCall:async()=>{throw failure;},save:async()=>{}});
    assert.equal(session.compaction.count,batch+1);
    assert.equal(session.compaction.strategy,"basic");
    assert.match(session.compaction.summary,/Goal \[m1\]: Preserve both output columns/);
    assert.match(session.compaction.summary,/Decision \[m2\]: Decision: use the schema fixture/);
    assert.ok(estimateTokens(projected(session))<1500);
  }
});

test("suggestions honor model fallback, remove private text and reject tool-only answers without executing them",async()=>{
  const config={connection:{baseURL:"http://localhost"},models:[{id:"a"},{id:"b"}],
    profiles:[{id:"main",pool:["a","b"],rules:[]}],defaultProfile:"main"};
  const secret="private instruction example";
  const session={mode:"ask",messages:[{role:"user",content:secret}],ledger:[]};
  const original=structuredClone(session);
  const calls=[];
  const result=await suggest({config,session,input:{draft:"Check API_KEY=fixture-credential"},
    clean:secondaryText(config,[secret]),trackedCall:async(kind,options)=>{
      calls.push({kind,...options});
      if (options.model==="a") return {toolCalls:[{name:"write_file"}]};
      return {text:"Confirm the expected input. "+secret};
    }});
  assert.deepEqual(calls.map(c=>[c.kind,c.model]),[["suggestion","a"],["suggestion","b"]]);
  assert.ok(calls.every(c=>!c.tools && !JSON.stringify(c.messages).includes(secret) && !JSON.stringify(c.messages).includes("fixture-credential")));
  assert.equal(result.suggestion,"Confirm the expected input. [private instruction]");
  assert.deepEqual(session,original);
});
