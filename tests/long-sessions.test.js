import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readActiveSession, readManifest, readSession, searchSessions, withActiveSession, withSession } from "../packages/engine/sessions.js";
import { summarizeCosts } from "../packages/engine/accounting.js";
import { restartActions } from "../packages/engine/restart.js";
import { compactContext, estimateTokens, projected } from "../packages/engine/context.js";
import { secondaryText, suggest } from "../packages/engine/suggestions.js";
import { expandJournal, historyPage, packJournal } from "../packages/engine/history.js";

test("workspace search returns literal title and visible message matches at their journal positions",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-search-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"home"),one=path.join(tmp,"one"),two=path.join(tmp,"two");
  await Promise.all([fs.mkdir(one),fs.mkdir(two)]);
  const seed=(workspace,title,messages)=>withSession(home,workspace,undefined,async(session,_root,save)=>{
    Object.assign(session,{title,messages});
    await save();
    return session.sessionId;
  });
  const messages=Array.from({length:132},()=>({role:"user",content:"Continue"}));
  messages[3]={role:"assistant",content:"x".repeat(90)+"Point [A]."+"y".repeat(90)};
  messages[128]={role:"tool",content:"[a]."};
  messages[129]={role:"system",content:"[a]."};
  messages[130]={role:"user",content:"Review [a]."};
  const archived=await seed(one,"Geometry",messages);
  const legacy=await seed(one,"Title [a].",[{role:"user",content:"Other text."}]);
  await seed(two,"Private [a].",[{role:"assistant",content:"[a]."}]);
  const result=await searchSessions(home,one,"[a].");
  assert.equal(result.truncated,false);
  assert.deepEqual(new Set(result.groups.map(g=>g.sessionId)),new Set([archived,legacy]));
  assert.equal(result.groups.find(g=>g.sessionId===legacy).titleMatch.match,"[a].");
  const hits=result.groups.find(g=>g.sessionId===archived).matches;
  assert.deepEqual(hits.map(hit=>[hit.index,hit.role]),[[130,"user"],[3,"assistant"]]);
  assert.equal(hits[1].snippet.match,"[A].");
  assert.ok(hits[1].snippet.prefix.startsWith("…") && hits[1].snippet.suffix.endsWith("…"));
  const common=await searchSessions(home,one,"Continue");
  assert.equal(common.truncated,true);
  assert.equal(common.groups[0].matches.length,60);
  await assert.rejects(searchSessions(home,one,"Geometry",AbortSignal.abort()),{name:"AbortError"});
});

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
  const initial=12000, initialCalls=1021;
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=Array.from({length:initial},(_,i)=>({role:i%2?"assistant":"user",
      content:i===0?"Keep the wire format unchanged.":"Observation "+i+" for the long conversation."}));
    session.ledger=Array.from({length:initialCalls},(_,i)=>({model:"sample",kind:"completion",usage:{inputTokens:2,outputTokens:1},
      cost:i%3===0 ? undefined : {source:i%2?"measured":"estimated",currency:i%5?"USD":"EUR",amount:0.00012345678901234}}));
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
  const fromDisk=[];
  const original=fs.readFile.bind(fs);
  t.mock.method(fs,"readFile",async(file,...args)=>{fromDisk.push(file);return original(file,...args);});
  const archiveReads=()=>fromDisk.filter(file=>file.includes("history-parts")).length;
  for (let turn=0;turn<4;turn++) {
    const engine=await createEngine({profilePath,home});
    fromDisk.length=0;
    const result=await engine.run({...fields,prompt:"Continue "+turn,toolsEnabled:false});
    if (turn>0) assert.ok(archiveReads()<5,"Resuming a compacted turn scanned archived history or costs");
    assert.equal(result.cost.calls,initialCalls+turn+1);
    assert.ok(estimateTokens(outgoing.at(-1).messages)<2048);
    assert.match(JSON.stringify(outgoing.at(-1).messages),/Keep the wire format unchanged/);
  }
  const last=await readManifest(home,workspace,id);
  assert.deepEqual(last.historyParts.messages.slice(0,first.historyParts.messages.length),first.historyParts.messages);
  const full=await readSession(home,workspace,id);
  assert.equal(full.messages.length,initial+8);
  assert.deepEqual(full.restartTurns.map(turn=>turn.start),[initial,initial+2,initial+4,initial+6]);
  const engine=await createEngine({profilePath,home});
  fromDisk.length=0;
  assert.ok((await engine.sessionState(fields)).compaction.count>0);
  const {display,partialHistory,...cost}=await engine.conversationCost(fields);
  assert.deepEqual(cost,summarizeCosts(full.ledger));
  assert.equal((await engine.conversationPage({...fields,limit:8})).entries.at(-1).index,initial+7);
  assert.ok(archiveReads()<5,"History listing scanned old pages");
  const earlier=await engine.conversationPage({...fields,before:3,limit:3});
  assert.equal(earlier.entries[0].text,"Keep the wire format unchanged.");
  assert.equal(earlier.before,null);
  await assert.rejects(engine.conversationPage({...fields,before:Infinity}),/valid history cursor/);
  await assert.rejects(engine.conversationPage({...fields,limit:201}),/valid history cursor/);
  const part=first.historyParts.messages[0].hash;
  await fs.writeFile(path.join(home,"history-parts",part.slice(0,2),part+".json"),"[]");
  await assert.rejects(engine.conversationPage({...fields,before:1}),/differs from its manifest/);
});

test("a compacted tool cycle retains its archived user request and absolute evidence after further compaction",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-tail-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const config={models:[{id:"sample"}],compaction:{strategy:"basic",inputTokens:1500}};
  const id=await withSession(home,workspace,null,async(session,_root,save)=>{
    session.messages=[{role:"user",content:"Keep the requested format."}];
    for (let i=0;i<200;i++) {
      session.messages.push({role:"assistant",content:null,tool_calls:[{id:"r"+i,type:"function",
        function:{name:"read_file",arguments:'{"path":"file.txt"}'}}]},
        {role:"tool",tool_call_id:"r"+i,content:"Read "+i});
    }
    session.compaction={covered:385,summary:"Keep the requested format.",strategy:"basic",count:1,
      evidence:{Goal:[{number:1,text:"Keep the requested format."}]}};
    await save(); return session.sessionId;
  });
  const active=await readActiveSession(home,workspace,id);
  assert.equal(active.messageOffset,384);
  assert.deepEqual(projected(active),projected(await readSession(home,workspace,id)));
  assert.equal(projected(active)[1].content,"Keep the requested format.");
  await withActiveSession(home,workspace,id,async(session,_root,save)=>{
    session.messages.push({role:"user",content:"Next step: check the latest result."});
    for (let i=0;i<100;i++) session.messages.push({role:"user",content:"Investigate observation "+i});
    assert.ok(await compactContext({config,session,model:"sample",reason:"manual",save}));
    assert.ok(session.compaction.evidence.Open.some(item=>item.number===402));
  });
  const full=await readSession(home,workspace,id);
  assert.equal(full.messages.length,502);
  assert.deepEqual(projected(await readActiveSession(home,workspace,id)),projected(full));
});

test("legacy archive manifests replay their ledger once and retain original instructions during migration",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-legacy-tail-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const messages=Array.from({length:350},(_,i)=>({role:i%2?"assistant":"user",content:i?"Observation "+i:"Keep the old format."}));
  const ledger=Array.from({length:300},(_,i)=>({kind:i?"completion":"import-total",
    usage:{inputTokens:i,outputTokens:1},cost:{source:"measured",currency:"USD",amount:0.0001}}));
  const record={messages,ledger,compaction:{covered:320,strategy:"basic",summary:"Prior work."}};
  const manifest=await packJournal(home,workspace,record);
  delete manifest.ledgerCheckpoint;
  for (const part of manifest.historyParts.messages) delete part.hasUser;
  const old=await expandJournal(home,manifest,["messages","ledger"],true);
  assert.deepEqual(old.ledger,ledger);
  assert.deepEqual(projected(old),projected(record));
  assert.match(projected(old)[0].content,/Keep the old format/);
  const next=await packJournal(home,workspace,old,manifest);
  const migrated=await expandJournal(home,next,["ledger"],true);
  assert.ok(migrated.ledger.length<128);
  assert.deepEqual(summarizeCosts(migrated.ledger,migrated.archivedCosts),summarizeCosts(ledger));
  assert.deepEqual(next.historyParts,manifest.historyParts);
});

test("reopening and forking a compacted turn preserves the active user and byte-sealed tool results",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-large-tools-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const config={models:[{id:"sample"}],compaction:{strategy:"basic",inputTokens:3000}};
  const request={role:"user",content:"Keep all offsets while reviewing the large files."};
  const initial=[{role:"user",content:"First request."},{role:"assistant",content:"Finished."},request];
  const expected=[...initial];
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=initial.slice();
    session.ledger=[{kind:"completion",usage:{inputTokens:12,outputTokens:2}}];
    await save(); return session.sessionId;
  });
  for (let reopen=0;reopen<3;reopen++) {
    await withActiveSession(home,workspace,sessionId,async(session,_root,save)=>{
      for (let i=0;i<4;i++) {
        const id="tool-"+reopen+"-"+i;
        const call={role:"assistant",tool_calls:[{id,type:"function",function:{name:"read_file",arguments:"{}"}}]};
        const result={role:"tool",tool_call_id:id,content:id+"x".repeat(300*1024)};
        session.messages.push(call,result); expected.push(call,result);
      }
      assert.ok(await compactContext({config,session,model:"sample",reason:"threshold",save}));
    });
    const active=await readActiveSession(home,workspace,sessionId);
    const full=await readSession(home,workspace,sessionId);
    assert.ok(active.messageOffset>0);
    const view=projected(active);
    assert.deepEqual(view,projected(full));
    assert.deepEqual(view[1],request);
    assert.deepEqual(view.slice(-2),expected.slice(-2));
  }
  await withActiveSession(home,workspace,sessionId,async(session,_root,save)=>{
    const start=session.messageOffset+session.messages.length;
    session.restartTurns=[{start,mode:"act"}];
    session.messages.push({role:"user",content:"Start the next task."});
    await save();
  });
  const {sessionId:fork}=await restartActions(home).restart({workspace,sessionId,turn:3});
  const copy=await readSession(home,workspace,fork);
  assert.deepEqual(copy.messages,expected);
  assert.deepEqual(copy.ledger,[]);
  assert.equal((await readSession(home,workspace,sessionId)).ledger.length,1);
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
