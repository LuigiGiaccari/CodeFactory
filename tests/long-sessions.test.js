import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { listSessions, organizeSession, readActiveSession, readManifest, readSession, searchSessions, withActiveSession, withSession } from "../packages/engine/sessions.js";
import { summarizeCosts } from "../packages/engine/accounting.js";
import { restartActions } from "../packages/engine/restart.js";
import { compactContext, estimateTokens, projected } from "../packages/engine/context.js";
import { secondaryText, suggest } from "../packages/engine/suggestions.js";
import { expandJournal, historyPage, inferencePage, openingPrompt, packJournal, promptExchange, promptHistory, reviewResultPreview, saveTurnWork } from "../packages/engine/history.js";

test("search keeps numeric terms distinct, budgets both speakers and indexes each command stream",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-reading-search-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  await withSession(home,workspace,undefined,async(session,root,save)=>{
    session.messages=[
      {role:"user",content:"Check sensor 1"},{role:"assistant",content:"Checkpoint 1 · pressure seal"},
      {role:"user",content:"Check sensor 21"},{role:"assistant",content:"Checkpoint 21 · pressure seal"}
    ];
    session.restartTurns=[{start:0,endIndex:1},{start:2,endIndex:3}];
    await saveTurnWork(home,root,session,{files:[],commands:[
      {command:"check-release",args:[],exitCode:20,stderr:"Pier 31\r\nPier 37",stdout:"Pier 2"},
      {command:"test-pressure",args:[],exitCode:2,stderr:"Pier 3"}
    ]});
    await save();
  });
  const matches=async(query,matchIn,exactNumbers=true)=>(await searchSessions(home,workspace,query,undefined,{
    matchIn,exactNumbers,replyBlocks:text=>[text]
  })).groups.flatMap(group=>group.matches);
  assert.equal((await matches("sens 1","turn",false)).length,2);
  const exchanges=await matches("sens 1 pressure seal","turn");
  assert.deepEqual(exchanges.map(match=>match.index),[0]);
  assert.deepEqual(exchanges[0].snippet.exchange.map(part=>part.match),["sens","pressure"]);
  assert.equal((await matches("sensor 2","user")).length,0);
  assert.equal((await matches("Pier 3","work"))[0].snippet.occurrences,undefined);
  const hits=(await matches("pier","work"))[0].snippet;
  assert.equal(hits.occurrences,4);
  assert.equal(hits.suffix," 31");
  const [status]=await matches("exit 2","work",false);
  assert.equal(status.snippet.command,"Command 2 · test-pressure · status");
  assert.equal(status.snippet.match,"Exit 2");
  assert.equal(status.snippet.occurrences,undefined);
  assert.deepEqual(hits.streams.map(s=>[s.commandIndex,s.stream,s.first,s.count]),
    [[0,"stderr",0,2],[0,"stdout",2,1],[1,"stderr",3,1]]);
});

test("quoted numbers in a row, alternatives and numbered turn ranking retain their scopes",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-search-phrases-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  await withSession(home,workspace,undefined,async(session,root,save)=>{
    session.messages=[2,3,4,12,20].flatMap(number=>[
      {role:"user",content:"Check sensor "+number},
      {role:"assistant",content:"Confirm the last calibration date."}
    ]);
    session.messages.push({role:"user",content:"List stations"},{role:"assistant",content:"Station data"});
    await save();
  });
  const replyBlocks=(text,rows)=>{
    if (text!=="Station data") return [text];
    rows.push(1,1,2,2);
    return ["Harbor","Pier 1","Harbor","Pier 13"];
  };
  const search=async(query,options={matchIn:"turn"})=>(await searchSessions(home,workspace,query,undefined,{
    ...options,replyBlocks
  })).groups.flatMap(group=>group.matches);
  const hits=await search('sensor 2 "last calibration"');
  assert.equal(hits.length,3);
  assert.deepEqual(hits.filter(hit=>hit.snippet.exactPhrase).map(hit=>hit.index),[0]);
  const alternatives=await search('"sensor 2" OR "sensor 3" OR "sensor 4"');
  assert.deepEqual(alternatives.map(hit=>hit.index).sort(),[0,2,4]);
  const query='Harbor "Pier 1"',options={sameRow:true,allWords:true};
  const [single]=await search('"Pier 1"',options);
  assert.equal(single.snippet.match,"Pier 1");
  assert.equal(single.snippet.occurrences,undefined);
  const [exact]=await search(query,options);
  assert.equal(exact.snippet.occurrences,undefined);
  assert.match(exact.snippet.suffix,/Pier 1\b/);
  assert.deepEqual(await search("Harbor Pier 1",options),[exact]);
  assert.equal((await search("Harbor Pier 1",{...options,numberPrefixes:true}))[0].snippet.occurrences,2);
  assert.deepEqual(await search("1 or 13",options),[]);
  const [either]=await search('"1" OR "13"',options);
  assert.equal(either.snippet.match,"1");
  assert.equal(either.snippet.occurrences,2);
  const [prefix]=await search(query,{...options,numberPrefixes:true});
  assert.equal(prefix.snippet.occurrences,2);
});

test("review previews read only the current result and its first failed command",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-preview-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const id=await withSession(home,workspace,undefined,async(session,root,save)=>{
    session.outcome="failed";
    session.messages=[{role:"user",content:"Run tests"},{role:"assistant",content:"<think>private</think>One test failed."}];
    session.restartTurns=[{start:0,endIndex:1}];
    await saveTurnWork(home,root,session,{files:[{path:"a"},{path:"b"}],commands:[
      {command:"prepare",args:[],exitCode:0},{command:"watch",args:[],cancelled:true,exitCode:9},
      {command:"test",args:["a b"],exitCode:1,stdout:"private",stderr:"details"},
      {command:"retry",args:[],timedOut:true}
    ]});
    await save();
    return session.sessionId;
  });
  const search=async(query,matchIn)=> (await searchSessions(home,workspace,query,undefined,{
    matchIn,replyBlocks:text=>[text.replace(/<think>.*?<\/think>/g,"")]
  })).groups.flatMap(group=>group.matches);
  const [turn]=await search("Run failed","turn");
  assert.deepEqual(turn.snippet.exchange.map(item=>item.index),[0,1]);
  assert.deepEqual(await search("Run private","turn"),[]);
  assert.deepEqual(await search("details","assistant"),[]);
  const [output]=await search("details","work");
  assert.match(output.snippet.command,/Command 3 .*test .*stderr .*line 1/);
  assert.equal(output.index,1);
  assert.equal((await search("a b","work"))[0].snippet.match,"a b");
  const manifest=await readManifest(home,workspace,id);
  const revision=manifest.attentionAt;
  manifest.updatedAt="later metadata change";
  assert.deepEqual(await reviewResultPreview(home,manifest,revision),{
    reply:"One test failed.",fileCount:2,truncated:false,failure:{command:'test "a b"',reason:"Exit 1"}});
  const inspected=await reviewResultPreview(home,manifest,revision,{showOutput:true});
  const counts=await reviewResultPreview(home,manifest,revision,{countFailures:true});
  assert.equal(counts.failureCount,2);
  assert.equal(counts.failures,undefined);
  assert.equal(counts.failure.output,undefined);
  assert.deepEqual(inspected.failures.map(item=>item.reason),["Exit 1","Timed out"]);
  assert.match(inspected.failures[1].output,/No output/);
  const changes=await reviewResultPreview(home,manifest,revision,{showFiles:true});
  assert.deepEqual(changes.files,[{path:"a",diffs:[]},{path:"b",diffs:[]}]);
  assert.equal(changes.failure.output,undefined);
  assert.equal(inspected.failure.output,"details\nprivate");
  await assert.rejects(reviewResultPreview(home,manifest,"stale",{showOutput:true}),/conversation changed/);
  await assert.rejects(reviewResultPreview(home,manifest,"stale"),/conversation changed/);
  await assert.rejects(reviewResultPreview(home,{...manifest,outcome:"in_progress"},revision),/conversation changed/);
  manifest.messages.push({role:"user",content:"Retry"},{role:"assistant",content:"private",tool_calls:[{}]});
  assert.deepEqual(await reviewResultPreview(home,manifest,revision),{reply:"",fileCount:0,truncated:false});
  manifest.messages.push({role:"assistant",content:"a".repeat(12001)});
  assert.deepEqual(await reviewResultPreview(home,manifest,revision),{reply:"a".repeat(12000),fileCount:0,truncated:true});
});

test("original exchanges use journal positions across parts and omit attachments, tool output and thinking",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-exchange-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const prompt={role:"user",content:"Same question"};
  const manifest=await packJournal(home,workspace,{messages:[
    {...prompt,content:prompt.content+"\nPrivate attachment"},
    {role:"assistant",content:"Working",tool_calls:[{}]},
    ...Array.from({length:256},()=>({role:"tool",content:"raw data"})),
    {role:"assistant",content:"<think>private</think>First answer"},prompt,prompt,
    {role:"assistant",content:"Third answer"},
  ],restartTurns:[{start:0,attachments:{promptLength:prompt.content.length}}]});
  const {messageIndexes,promptNumbers}=await promptHistory(home,manifest);
  assert.deepEqual(promptNumbers,[3,2,1]);
  assert.deepEqual(messageIndexes,[260,259,0]);
  const search=async(query,before)=>(await promptHistory(home,manifest,before,query)).replySnippets;
  assert.deepEqual(await search("ANSWER"),["Third answer","","First answer"]);
  assert.deepEqual(await search("answer",260),["","First answer"]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"answer FIRST",true,true)).replySnippets,["","","First answer"]);
  const across=async query=>(await promptHistory(home,manifest,undefined,query,true,true,true)).replySnippets;
  assert.deepEqual(await across("question first"),["","","First answer"]);
  const split=await promptHistory(home,manifest,undefined,"question answer",true,true);
  assert.equal(split.splitMatches,2);
  assert.deepEqual(split.replySnippets,["","",""],"Split hits require opting in");
  for (const term of ["question private","third first","question work"]) {
    const miss=await promptHistory(home,manifest,undefined,term,true,true);
    assert.equal(miss.splitMatches,undefined,"Never count hidden material or another exchange");
  }
  assert.deepEqual(await across("question third first"),["","",""]);
  assert.deepEqual(await across("question private"),["","",""]);
  assert.deepEqual(await across("question work"),["","",""]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"third first",false,true)).replySnippets,["","",""]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"ANS first",true,true)).replySnippets,["","",""]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"ANS first",false,true)).replySnippets,["","","First answer"]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"ans",true)).replySnippets,["","",""]);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"ANSWER",true)).replySnippets,["Third answer","","First answer"]);
  assert.equal((await promptExchange(home,manifest,0,true)).replyIndex,258);
  assert.deepEqual((await promptHistory(home,manifest,undefined,"answer")).promptNumbers,[3,2,1]);
  assert.deepEqual((await promptHistory(home,manifest,260,"answer")).promptNumbers,[2,1]);
  for (const query of ["private","raw data","Working"]) assert.deepEqual(await search(query),["","",""]);
  assert.deepEqual(await promptExchange(home,manifest,0),{prompt:prompt.content,reply:"First answer",truncated:false});
  assert.deepEqual(await promptExchange(home,manifest,259),{prompt:prompt.content});
  assert.equal((await promptExchange(home,manifest,260)).reply,"Third answer");
  for (const index of [-1,1,100,262]) await assert.rejects(promptExchange(home,manifest,index),/saved prompt/);
});

test("copy recovers the first main prompt from archived and legacy conversations",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-opening-prompt-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const prompt="Check the build.\nKeep this line.";
  const messages=[
    ...Array.from({length:128},()=>({role:"tool",content:"tool output"})),
    {role:"user",sideQuestion:true,content:"Aside"},
    {role:"user",steering:true,content:"Steering"},
    {role:"user",content:prompt+"\n\nAttachment: notes.txt\nattachment body"},
    ...Array.from({length:130},()=>({role:"user",content:"Later turn"})),
  ];
  const manifest=await packJournal(home,workspace,{messages,
    restartTurns:[{start:130,attachments:{promptLength:prompt.length}}]});
  assert.equal(await openingPrompt(home,manifest),prompt);
  const recent=await promptHistory(home,manifest);
  assert.deepEqual(recent.prompts,Array(20).fill("Later turn"));
  const older=await promptHistory(home,manifest,131);
  assert.deepEqual(older,{prompts:[prompt,"Steering","Aside"],messageIndexes:[130,129,128],before:null,promptNumbers:[3,2,1]});
  assert.equal((await promptHistory(home,manifest,recent.before)).before,recent.before-20);
  assert.equal(await openingPrompt(home,{messages:[{role:"user",content:"Legacy prompt"}]}),"Legacy prompt");
  assert.equal(await openingPrompt(home,{messages:[{role:"user",content:"Prompt + private mail"}],
    restartTurns:[{start:0,draft:"Prompt"}]}),"Prompt");
  await assert.rejects(openingPrompt(home,{messages:[]}),/no opening prompt/);
  await assert.rejects(openingPrompt(home,{messages:[{role:"user",content:"Image: a.png"}],
    restartTurns:[{start:0,attachments:{promptLength:0}}]}),/no prompt text/);
});

test("history keeps quoted mail visible and marks the original prompt for copying",async ()=>{
  const prompt="Review this.";
  const text=prompt+"\n\nNotes sent by other conversations (quoted for context):\n[]";
  const page=await historyPage(null,{messages:[{role:"user",content:text}],restartTurns:[{start:0,draft:prompt}]},{});
  assert.equal(page.entries[0].text,text);
  assert.equal(page.entries[0].promptLength,prompt.length);
});

test("failed-call pages preserve ledger positions across successes and page boundaries",async ()=>{
  const ledger=Array.from({length:304},(_,index)=>({status:index%2 ? "failed" : "success",model:"review"}));
  const first=await inferencePage(null,{ledger},undefined,{});
  const older=await inferencePage(null,{ledger},first.before,{});
  assert.equal(first.inferences.length,100);
  assert.equal(older.before,null);
  assert.deepEqual([...older.inferences,...first.inferences].map(call=>call.index),
    Array.from({length:152},(_,index)=>2*(index+1)));
});

test("usage insights page archived calls and export full accounting without transcript or preview data",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-usage-pages-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"data"),workspace=path.join(tmp,"workspace"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"main",models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const engine=await createEngine({home,profilePath});
  const draft=await engine.conversationUsageSummary({workspace});
  assert.equal(draft.startedAt,null);
  assert.deepEqual(draft.inferences,[]);
  assert.equal(draft.cost.calls,0);
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=[{role:"user",content:"personal prompt"}];
    session.ledger=[{kind:"import-total",usage:{totalTokens:13}},...Array.from({length:212},(_,i)=>({
      kind:"completion",model:i%2?"a":"b",status:i%3?"success":"failed",durationMs:i%2 ? undefined : i,
      ...(i===0 && {failure:{type:"provider",httpStatus:429,providerDetails:{code:"rate_limit_exceeded",message:"personal prompt"},
        headers:{authorization:"personal prompt"},transportReason:"personal prompt"}}),usage:{
        inputTokens:80+i,cachedInputTokens:20,cacheWriteTokens:10,outputTokens:30
      },cost:{source:"measured",amount:0,currency:"USD"}
    }))];
    await save();
    return session.sessionId;
  });
  const scope={workspace,sessionId};
  const newest=await engine.requestInsights(scope);
  assert.ok(Number.isFinite(Date.parse(newest.startedAt)));
  assert.deepEqual(newest.inferences.map(call=>call.index),Array.from({length:100},(_,i)=>i+114));
  const middle=await engine.requestInsights({...scope,before:newest.before});
  assert.equal(newest.cost.failedCalls,71);
  const b=await engine.requestInsights({...scope,model:"b"});
  const olderB=await engine.requestInsights({...scope,model:"b",before:b.before});
  assert.equal(olderB.before,null);
  assert.equal(b.inferences.length,100);
  assert.deepEqual([...olderB.inferences,...b.inferences].map(call=>call.index),Array.from({length:106},(_,i)=>2*i+2));
  const failed=await engine.requestInsights({...scope,failures:{model:"b"}});
  assert.deepEqual(await engine.requestInsights({...scope,model:"b",failures:true}),failed);
  assert.equal(failed.before,null);
  assert.deepEqual(failed.inferences.map(call=>call.index),Array.from({length:36},(_,index)=>2+6*index));
  const oldest=await engine.requestInsights({...scope,before:middle.before});
  assert.equal(oldest.before,null);
  assert.equal(oldest.inferences.length,12);
  const exported=await engine.conversationUsageSummary(scope);
  assert.equal(exported.startedAt,newest.startedAt);
  assert.deepEqual(exported.inferences,[...oldest.inferences,...middle.inferences,...newest.inferences]);
  assert.equal(exported.inferences[0].model,"b");
  assert.equal(exported.inferences[0].status,"failed");
  assert.deepEqual(exported.inferences[0].failure,{type:"provider",httpStatus:429,providerDetails:{code:"rate_limit_exceeded"}});
  assert.equal(exported.inferences[0].failureSummary,"HTTP 429 · rate_limit_exceeded");
  assert.equal(failed.inferences[1].failureSummary,"No failure details were recorded for this call.");
  assert.deepEqual(exported.inferences[0].tokenMix,{
    read:20,write:10,input:50,output:30,unclassified:0,incompleteCalls:0,inputReported:true
  });
  assert.equal(exported.cost.importedTotals,true);
  assert.equal(exported.cost.calls,212);
  assert.equal(exported.cost.currencies[0].measuredCalls,212);
  const single=await engine.conversationUsageSummary({...scope,filter:{callIndex:2}});
  assert.deepEqual(single.inferences,[exported.inferences[0]]);
  assert.equal(single.cost.calls,1);
  assert.equal(single.cost.tokens.inputTokens,80);
  assert.doesNotMatch(JSON.stringify(single),/personal prompt/);
  const unavailable=await engine.conversationUsageSummary({...scope,filter:{callIndex:1}});
  assert.deepEqual(unavailable.inferences,[]);
  assert.equal(unavailable.cost.calls,0);
  const filtered=await engine.conversationUsageSummary({...scope,filter:{model:"b",order:"tokens"}});
  assert.deepEqual(filtered.inferences,[...b.inferences,...olderB.inferences].sort((a,b)=>b.index-a.index));
  assert.equal(filtered.cost.calls,106);
  assert.equal(filtered.cost.failedCalls,36);
  const allB=await engine.requestInsights({...scope,model:"b",includeTotals:true});
  assert.deepEqual(allB.inferences,b.inferences);
  assert.equal(allB.before,b.before);
  assert.equal(allB.matchingTotals.calls,106);
  assert.equal(allB.matchingTotals.failed,36);
  assert.equal(allB.matchingTotals.tokens,106*(110+105));
  assert.equal(allB.matchingTotals.durationMs,106*105);
  assert.equal(allB.matchingTotals.medianMs,105);
  const untimed=await engine.requestInsights({...scope,model:"a",includeTotals:true});
  assert.equal(untimed.matchingTotals.missingDuration,106);
  assert.equal(untimed.matchingTotals.medianMs,undefined);
  const chosen=await engine.conversationUsageSummary({...scope,filter:{markedCalls:[212,2,4]}});
  assert.deepEqual(chosen.inferences.map(call=>call.index),[2,4,212]);
  assert.equal(chosen.cost.calls,3);
  assert.equal((await engine.requestInsights({...scope,model:"b",order:"tokens",failures:true,includeTotals:true})).matchingTotals.calls,36);
  const errors=await engine.conversationUsageSummary({...scope,filter:{model:"b",failures:true}});
  assert.deepEqual(errors.inferences,failed.inferences);
  assert.equal(errors.cost.calls,36);
  assert.doesNotMatch(JSON.stringify(filtered),/personal prompt/);
  assert.doesNotMatch(JSON.stringify(exported),/personal prompt/);
  await assert.rejects(engine.requestInsights({...scope,before:214}),/valid inference history cursor/);
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{delete session.startedAt; await save();});
  assert.equal((await engine.requestInsights(scope)).startedAt,null);
});

test("ranked history scans archived calls, separates currencies and pages tied scores through an append",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-ranked-history-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const ledger=Array.from({length:265},(_,i)=>({
    model:i%2 ? "other" : "sample",status:i%3 ? "success" : "failed",
    durationMs:i===0 ? 9000 : 20,usage:{inputTokens:i===2 ? 80 : 6,outputTokens:3},
    cost:{currency:i===1 ? "EUR" : "USD",amount:i===1 ? 50 : i===3 ? 20 : 2,source:"estimated"}
  }));
  ledger.push({kind:"import-total",durationMs:99999},{model:"sample",status:"failed"});
  const manifest=await packJournal(home,workspace,{ledger});
  const byDuration=before=>inferencePage(home,manifest,before,true,"sample","duration");
  const first=await byDuration();
  assert.equal(first.rankedCount,45);
  assert.equal(first.inferences[0].index,1);
  manifest.ledger.push({model:"sample",status:"failed",durationMs:19});
  const next=await byDuration(first.before);
  assert.equal(next.rankedCount,45);
  assert.equal(next.rankStart,11);
  const target=next.inferences[6];
  const found=await byDuration({upper:first.before.upper,score:target.durationMs,index:target.index,seek:true});
  assert.equal(found.rankStart,11);
  assert.deepEqual(found.inferences,next.inferences);
  const previous=await byDuration(found.rankPrevious);
  assert.equal(previous.rankStart,1);
  assert.deepEqual(previous.inferences,first.inferences);
  assert.deepEqual((await byDuration(previous.before)).inferences,next.inferences);
  const last=await byDuration({upper:first.before.upper,score:20,index:7,seek:true});
  assert.equal(last.rankStart,41);
  assert.equal(last.inferences.at(-1).index,7);
  assert.equal(last.before,null);
  assert.equal((await byDuration(last.rankPrevious)).rankStart,31);
  assert.deepEqual(next.inferences.map(call=>call.index),Array.from({length:10},(_,i)=>211-i*6));
  for (const [order,index] of [["cost:USD",4],["cost:EUR",2],["tokens",3]]) {
    const ranked=await inferencePage(home,manifest,undefined,false,undefined,order);
    assert.equal(ranked.inferences[0].index,index);
  }
});

test("filtering archived and unattributed models skips irrelevant segments and reads older indexes without model hints",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-model-history-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const ledger=[{kind:"import-total",model:"old"},{model:"old"}, {model:"",status:"failed"},
    ...Array.from({length:253},()=>({model:"current"})),{model:"current"}];
  const manifest=await packJournal(home,workspace,{ledger});
  const parts=manifest.historyParts.ledger;
  assert.deepEqual(parts[1].models,["current"]);
  delete parts[0].models;
  const readFile=fs.readFile.bind(fs);
  const read=t.mock.method(fs,"readFile",readFile);
  const old=await inferencePage(home,manifest,undefined,false,"old");
  assert.deepEqual(old.inferences.map(call=>call.index),[2]);
  assert.equal(old.before,null);
  assert.equal(read.mock.callCount(),1);
  const unknown=await inferencePage(home,manifest,undefined,true,null);
  assert.deepEqual(unknown.inferences.map(({index,model})=>({index,model})),[{index:3,model:null}]);
});

test("reopening a legacy chat hides provider reasoning and preserves user text and citation indices",async()=>{
  const literal="<think>Explain this markup.</think>";
  const session={messages:[{role:"user",content:literal},{role:"assistant",content:"<thinking>unfinished"},
    {role:"assistant",content:"<think>discarded</think>\nChecked the export."}]};
  assert.deepEqual((await historyPage("",session,{})).entries,[
    {index:0,role:"user",text:literal},{index:2,role:"assistant",text:"Checked the export."}]);
});

test("the sidebar reads bounded headers across large sessions and recognizes legacy manifests and aliases",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-sidebar-scale-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const ids=[];
  const title='A "quoted",\nUnicode 雪 title.';
  for (let i=0;i<16;i++) {
    ids.push(await withSession(home,workspace,undefined,async(session,_root,save)=>{
      session.title=title+i;
      session.messages=[{role:"user",content:"z".repeat(120000)}];
      await save(); return session.sessionId;
    }));
  }
  await organizeSession(home,workspace,{sessionId:ids[1],action:"rename",title:"A new title"});
  await organizeSession(home,workspace,{sessionId:ids[1],action:"pin"});
  const [scope]=await fs.readdir(path.join(home,"sessions"));
  const legacy=path.join(home,"sessions",scope,ids[0]+".json");
  const old=JSON.parse(await fs.readFile(legacy,"utf8"));
  old.title="雪".repeat(700);
  // Mimic a pre-header, single-line journal whose multibyte title crosses 1 KiB.
  await fs.writeFile(legacy,JSON.stringify(old));
  const open=fs.open.bind(fs);
  let headerBytes=0, fullReads=0;
  t.mock.method(fs,"open",async(...args)=>{
    const handle=await open(...args);
    const read=handle.read.bind(handle),readFile=handle.readFile.bind(handle);
    handle.read=async(...fields)=>{
      const result=await read(...fields); headerBytes+=result.bytesRead; return result;
    };
    handle.readFile=(...fields)=>{fullReads++;return readFile(...fields);};
    return handle;
  });
  const items=await listSessions(home,workspace);
  assert.equal(items.length,ids.length);
  assert.equal(headerBytes,ids.length*1024);
  assert.equal(fullReads,1);
  assert.equal(items.find(i=>i.sessionId===ids[0]).title,old.title);
  assert.equal(items.find(i=>i.sessionId===ids[1]).pinned,true);
  assert.equal(items.find(i=>i.sessionId===ids[1]).title,"A new title");
  assert.equal(items.find(i=>i.sessionId===ids[15]).title,title+15);
});

test("paging tool-heavy archives skips invisible blocks and retains stopped work and absolute cursors",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-page-tools-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const work={files:[{path:"test.txt"}],commands:[]};
  const stoppedIndex=700;
  const id=await withSession(home,workspace,undefined,async(session,root,save)=>{
    session.messages=[{role:"user",content:"Trace this tool run."}];
    session.restartTurns=[{start:0,metrics:{outcome:"cancelled"}}];
    for (let i=1;i<=1800;i++) {
      session.messages.push(i%2 ? {role:"assistant",content:null,tool_calls:[]} : {role:"tool",content:"private tool output "+i});
      if (i===stoppedIndex) await saveTurnWork(home,root,session,work);
    }
    session.messages.push({role:"assistant",content:"Trace complete."});
    await save();return session.sessionId;
  });
  const manifest=await readManifest(home,workspace,id);
  const original=fs.readFile.bind(fs);
  let segmentReads=0;
  t.mock.method(fs,"readFile",async(file,...args)=>{
    if (file.includes("history-parts")) segmentReads++;
    return original(file,...args);
  });
  const newest=await historyPage(home,manifest,{limit:2});
  assert.deepEqual(newest.entries.map(entry=>entry.index),[stoppedIndex,1801]);
  assert.equal(newest.entries[0].text,"Turn stopped.");
  assert.deepEqual(newest.entries[0].work,work);
  assert.equal(newest.before,stoppedIndex);
  assert.equal(segmentReads,2); // First visible segment plus review evidence.
  assert.deepEqual((await historyPage(home,manifest,{before:newest.before})).entries.map(entry=>entry.index),[0]);
  segmentReads=0;
  const search=await searchSessions(home,workspace,"trace");
  assert.deepEqual(search.groups[0].matches.map(hit=>hit.index),[1801,0]);
  assert.equal(segmentReads,1);
  for (const part of manifest.historyParts.messages) delete part.hasVisibleText;
  assert.deepEqual(await historyPage(home,manifest,{limit:2}),newest);
});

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
  const source=async (matchIn,options={})=>(await searchSessions(home,one,"[a].",undefined,{matchIn,...options})).groups
    .map(group=>[group.sessionId,!!group.titleMatch,group.matches.map(hit=>hit.index)]);
  assert.deepEqual(await source("title"),[[legacy,true,[]]]);
  assert.deepEqual(await source("assistant"),[[archived,false,[3]]]);
  assert.deepEqual(await source("user"),[[archived,false,[130]]]);
  assert.deepEqual(await source("title",{includeSession:row=>row.sessionId===archived}),[]);
  assert.deepEqual(await source("user",{includeSession:row=>row.sessionId===legacy}),[]);
  const terms=query=>searchSessions(home,one,query,undefined,{messageWords:true,matchIn:"assistant",replyBlocks:text=>[text]});
  assert.deepEqual((await terms("[a]. point")).groups.flatMap(row=>row.matches.map(hit=>hit.index)),[3]);
  assert.deepEqual((await terms("Review point")).groups,[]);
  const common=await searchSessions(home,one,"Continue");
  const numbered=await searchSessions(home,one,"[a].",undefined,{replyBlocks:text=>[text]});
  assert.deepEqual(numbered.groups.find(group=>group.sessionId===archived).matches.map(hit=>hit.turn),[128,3]);
  assert.equal(common.truncated,true);
  assert.equal(common.groups[0].matches.length,60);
  const firstPage=await searchSessions(home,one,"Continue",undefined,{paged:true});
  await withSession(home,one,archived,async(session,_root,save)=>{
    session.messages.push({role:"user",content:"Continue from a newer turn."});
    await save();
  });
  const expected=messages.map((row,index)=>row.content==="Continue" ? index : -1).filter(index=>index>=0).reverse();
  const indices=firstPage.groups[0].matches.map(hit=>hit.index);
  let cursor=firstPage.nextCursor;
  while (cursor) {
    const next=await searchSessions(home,one,"Continue",undefined,{paged:true,cursor});
    indices.push(...next.groups.flatMap(group=>group.matches.map(hit=>hit.index)));
    cursor=next.nextCursor;
  }
  assert.deepEqual(indices,expected);
  await organizeSession(home,one,{sessionId:archived,action:"archive"});
  assert.deepEqual(await source("assistant",{archivedOnly:true}),[[archived,false,[3]]]);
  const archivedHits=query=>searchSessions(home,one,query,undefined,{archivedOnly:true});
  assert.deepEqual((await searchSessions(home,one,"[a].")).groups.map(g=>g.sessionId),[legacy]);
  assert.deepEqual((await archivedHits("[a].")).groups.map(g=>[g.sessionId,g.matches.length]),[[archived,2]]);
  assert.equal((await archivedHits("geometry")).groups[0].titleMatch.match,"Geometry");
  await organizeSession(home,one,{sessionId:archived,action:"restore"});
  assert.deepEqual((await archivedHits("geometry")).groups,[]);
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
  const {display,partialHistory,budget,...cost}=await engine.conversationCost({...fields,includeModels:true});
  assert.deepEqual(budget,{currency:"USD",amount:5});
  assert.deepEqual(cost,summarizeCosts(full.ledger));
  assert.equal((await engine.conversationCost(fields)).models,undefined);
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
  const ledger=Array.from({length:300},(_,i)=>({kind:i?"completion":"import-total",model:i%2?"first":"second",
    usage:{inputTokens:i,outputTokens:1},cost:{source:"measured",currency:"USD",amount:0.0001}}));
  const record={messages,ledger,compaction:{covered:320,strategy:"basic",summary:"Prior work."}};
  const manifest=await packJournal(home,workspace,record);
  delete manifest.ledgerCheckpoint.costs.models;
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

test("old aggregate checkpoints recover zero-cost sources from the sealed ledger",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-legacy-cost-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"workspace"),home=path.join(tmp,"data");
  await fs.mkdir(workspace);
  const ledger=Array.from({length:129},(_,i)=>({kind:i ? "completion" : "import-total",model:"first",
    cost:{source:i ? "measured" : "estimated",currency:"USD",amount:0}}));
  const manifest=await packJournal(home,workspace,{messages:[],ledger});
  const costs=manifest.ledgerCheckpoint.costs;
  for (const row of [costs,...costs.models]) delete row.currencies[0].importedSources;
  const old=await expandJournal(home,manifest,["ledger"],true);
  const next=await packJournal(home,workspace,old,manifest);
  const migrated=await expandJournal(home,next,["ledger"],true);
  assert.equal(migrated.ledger.length,1);
  assert.deepEqual(summarizeCosts(migrated.ledger,migrated.archivedCosts),summarizeCosts(ledger));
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

test("failure filters retain status totals, missing data and currency coverage across pages",async()=>{
  const ledger=Array.from({length:110},()=>({model:"sample",status:"failed",failure:{type:"provider",httpStatus:429},
    cost:{source:"measured",amount:1,currency:"USD"},usage:{inputTokens:0,outputTokens:0}}));
  ledger.push({status:"failed",model:"sample",failure:{type:"caller_cancelled"}},
    {status:"failed",model:"sample"},{status:"failed",model:"other",failure:{type:"provider",httpStatus:503}});
  const page=(cause,before)=>inferencePage(null,{ledger},before,true,"sample",undefined,true,cause);
  const first=await page("providers");
  assert.equal(first.inferences.length,100);
  assert.equal(first.matchingTotals.calls,110);
  assert.equal(first.matchingTotals.missingTokens,0);
  assert.equal(first.matchingTotals.costs[0].amount,110);
  assert.deepEqual(Object.fromEntries(first.failureGroups.map(row=>[row.key,row.calls])),{unknown:1,cancelled:1,"HTTP 429":110});
  assert.equal((await page("HTTP 429",first.before)).inferences.length,10);
  const cancelled=await page("cancelled");
  assert.equal(cancelled.matchingTotals.unpriced,1);
  assert.equal(cancelled.matchingTotals.missingTokens,1);
  assert.deepEqual((await page("unknown")).inferences.map(row=>row.index),[112]);
});

test("transcript previews restrict clean and round-trip copies to confirmed turns",async t=>{
  const {inspectConversation,exportConversation}=await import("../packages/engine/transcript.js");
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-transcript-range-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"data"),workspace=path.join(tmp,"project");
  await fs.mkdir(workspace);
  const sessionId=await withSession(home,workspace,undefined,async(session,root,save)=>{
    session.messages=["one","first","two","second","three","third"].map((content,index)=>({role:index%2 ? "assistant" : "user",content}));
    await save();
    return session.sessionId;
  });
  const {turns,revision}=await inspectConversation(home,{workspace,sessionId});
  assert.deepEqual(turns.map(turn=>turn.prompt),["one","two","three"]);
  const request={workspace,sessionId,title:"Range",range:{from:2,to:2,revision}};
  const clean=await exportConversation(home,{...request,clean:true});
  assert.equal(clean,"# Range\n\n## User\n\ntwo\n\n## Assistant\n\nsecond\n");
  const native=await exportConversation(home,request);
  assert.match(native,/<!-- CodeFactory transcript /);
  assert.doesNotMatch(native,/first|third/);
  await assert.rejects(exportConversation(home,{...request,range:{...request.range,revision:"stale"}}),/changed/);
});
