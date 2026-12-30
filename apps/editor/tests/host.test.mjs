import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../../../packages/engine/index.js";
import { createChatHost } from "../host.mjs";
import { organizeSession, readSession } from "../../../packages/engine/sessions.js";
import { git } from "../../../packages/engine/worktrees.js";
import hostFlow from "./host-flow.cjs";

test("conversation actions use the selected session and require confirmation before deleting it",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-conversation-actions-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"Reviewed the catalog."}}]}));
  const engine=await createEngine({profilePath,home});
  const prompt="Review the full catalog.\nFocus on duplicate entries.";
  const first=await engine.run({workspace,prompt}), second=await engine.run({workspace,prompt:"Unrelated conversation."});
  const events=[],copied=[],exported=[],confirmations=[];
  let confirmed=false,peerOpen=false;
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m),copyPrompt:text=>copied.push(text),saveTranscript:text=>{exported.push(text);return "review.md";},
    confirmAction:(question,detail)=>{confirmations.push({question,detail});return confirmed;},
    checkDeleteConversation:()=>{if(peerOpen) throw Error("Conversation open in another panel.");}});
  t.after(()=>host.cancel());
  const last=type=>events.findLast(event=>event.type===type);
  const send=(type,fields={})=>host.handle({type,conversationKey:last("ready")?.conversationKey,...fields});
  await send("ready");
  await send("resume",{sessionId:first.sessionId});
  const stale=last("ready").conversationKey;
  await send("resume",{sessionId:second.sessionId});
  const inbox=engine.inbox.bind(engine), destination={workspace,sessionId:first.sessionId};
  await send("sendMessage",{conversationKey:stale,ticket:"stale",to:first.sessionId,text:"Obsolete reply"});
  assert.deepEqual((await inbox(destination)).messages,[]);
  t.mock.method(engine,"inbox",async()=>{throw Error("Read timeout");},{times:1});
  await send("sendMessage",{ticket:"current",to:first.sessionId,text:"Reviewed."});
  assert.deepEqual(last("inbox"),{type:"inbox",ticket:"current",sent:true,refreshFailed:true});
  assert.deepEqual((await inbox(destination)).messages.map(note=>[note.from,note.text]),[[second.sessionId,"Reviewed."]]);
  for (const type of ["copyPrompt","renameChat","exportChat","deleteChat","forkLatest"]) await send(type,{conversationKey:stale,title:"Stale title"});
  assert.deepEqual([copied,exported,confirmations],[[],[],[]]);
  await send("resume",{sessionId:first.sessionId});
  await send("renameChat",{title:"Catalog review"});
  assert.equal(last("ready").sessions.find(item=>item.sessionId===first.sessionId).title,"Catalog review");
  assert.equal(last("notice").transient,true);
  await send("copyPrompt");
  assert.deepEqual(copied,[prompt]);
  assert.equal(last("notice").transient,true);
  await send("exportChat",{title:"Catalog review"});
  assert.ok(!last("notice").transient,"The saved file name should remain available");
  assert.ok(exported[0].startsWith("# Catalog review\n"));
  assert.ok(exported[0].includes(prompt) && exported[0].includes("Reviewed the catalog."));
  await send("deleteChat");
  assert.equal(confirmations.length,1);
  assert.match(confirmations[0].detail,/Catalog review/);
  assert.equal(host.activeSession(),first.sessionId);
  confirmed=peerOpen=true;
  await send("deleteChat");
  assert.match(last("error").message,/another panel/);
  assert.equal(host.activeSession(),first.sessionId);
  peerOpen=false;
  await send("deleteChat");
  assert.equal(host.activeSession(),undefined);
  assert.deepEqual(last("ready").sessions.map(s=>s.sessionId),[second.sessionId]);
  assert.ok(last("deletedChatDraft").draftKey.endsWith("."+first.sessionId));
  await send("resume",{sessionId:second.sessionId});
  await send("forkLatest");
  assert.notEqual(host.activeSession(),second.sessionId);
  assert.equal(last("workflowState").state.forkedFrom.sessionId,second.sessionId);
  assert.deepEqual(last("resumed").history.map(entry=>entry.text),["Unrelated conversation.","Reviewed the catalog."]);
});

test("importing an archived transcript keeps the current chat selected until the import is restored",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-archived-import-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"home"),workspace=path.join(tmp,"project"),file=path.join(tmp,"transcript.json"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const engine=await createEngine({profilePath,home});
  const transcript=title=>fs.writeFile(file,JSON.stringify({title,messages:[{role:"user",content:title}]}));
  await transcript("Open chat");
  const open=await engine.importConversation({workspace,file});
  await transcript("Archived import");
  const saved=await engine.importConversation({workspace,file});
  await engine.archiveConversation({workspace,sessionId:saved.sessionId});
  const events=[];
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    chooseTranscript:()=>file,post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:open.sessionId});
  await host.handle({type:"importChat"});
  assert.equal(host.activeSession(),open.sessionId);
  assert.match(events.at(-1).text,/Archived chats/);
  await organizeSession(home,workspace,{sessionId:saved.sessionId,action:"restore"});
  await host.handle({type:"importChat"});
  assert.equal(host.activeSession(),saved.sessionId);
  assert.equal((await engine.sessions(workspace)).length,2);
});

test("the archive dialog accepts one choice for the displayed chat and preserves its draft",async t=>{
  let records=["first","second"].map(sessionId=>({sessionId,title:sessionId}));
  const events=[],archived=[],deletedDrafts=[];
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>records,actPermissions:async()=>({current:{},defaults:{}}),
    run:async({sessionId})=>({sessionId,text:"Done."}),
    conversationHistory:async()=>[],archiveConversation:async({sessionId})=>{
      archived.push(sessionId);
      records=records.filter(row=>row.sessionId!==sessionId);
    },
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>"/workspace",getProfile:()=>"",
    themedChatRemoval:true,deleteConversationDraft:key=>deletedDrafts.push(key),post:m=>events.push(m)});
  t.after(()=>host.cancel());
  const send=(type,fields={})=>host.handle({type,conversationKey:events.findLast(m=>m.type==="ready")?.conversationKey,...fields});
  const ticket=()=>events.findLast(m=>m.type==="chooseChatRemoval").ticket;
  await send("ready");
  await send("resume",{sessionId:"first"});
  await send("deleteChat");
  const firstTicket=ticket();
  await send("resume",{sessionId:"second"});
  await send("resolveChatRemoval",{choice:"archive",ticket:firstTicket});
  await send("deleteChat");
  const beforeRun=ticket();
  await send("run",{prompt:"A scheduled follow-up"});
  assert.ok(events.some(m=>m.type==="dismissChatRemoval"));
  await send("resolveChatRemoval",{choice:"archive",ticket:beforeRun});
  await send("deleteChat");
  await send("resolveChatRemoval",{choice:"cancel",ticket:ticket()});
  await send("resolveChatRemoval",{choice:"archive",ticket:ticket()});
  await send("deleteChat",{removalChoice:"delete"});
  assert.equal(events.findLast(m=>m.type==="chooseChatRemoval").choice,"delete");
  await send("resolveChatRemoval",{choice:"archive",ticket:ticket()});
  assert.deepEqual(archived,[]);
  await send("deleteChat",{removalChoice:"archive"});
  await send("resolveChatRemoval",{choice:"archive",ticket:ticket()});
  assert.deepEqual(archived,["second"]);
  assert.deepEqual(deletedDrafts,[]);
  assert.equal(events.some(m=>m.type==="deletedChatDraft"),false);
  assert.equal(host.activeSession(),undefined);
  assert.deepEqual(events.findLast(m=>m.type==="ready").sessions.map(row=>row.sessionId),["first"]);
});

test("a run queued during deletion stays with its original conversation",async t=>{
  let records=[{sessionId:"original",title:"Original chat"}],confirm,remove;
  const runs=[], events=[],permissions={current:{},defaults:{}};
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>records,actPermissions:async()=>permissions,
    conversationHistory:async()=>[],deleteConversation:async()=>{await remove();records=[];},
    run:async({sessionId,prompt})=>{runs.push({sessionId,prompt});return {sessionId,text:"Done."};},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>"/workspace",getProfile:()=>"",
    confirmAction:()=>confirm(),post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:"original"});
  const key=()=>events.findLast(m=>m.type==="ready").conversationKey;
  const showing=Promise.withResolvers(),choice=Promise.withResolvers();
  confirm=()=>{showing.resolve();return choice.promise;};
  const deleting=host.handle({type:"deleteChat",conversationKey:key()});
  await showing.promise;
  const queued=host.handle({type:"run",queued:true,prompt:"Start in original",conversationKey:key()});
  choice.resolve(true);
  await Promise.all([deleting,queued]);
  assert.deepEqual(runs,[{sessionId:"original",prompt:"Start in original"}]);
  assert.equal(host.activeSession(),"original");
  const removing=Promise.withResolvers(),removed=Promise.withResolvers();
  confirm=()=>true;
  remove=()=>{removing.resolve();return removed.promise;};
  const origin=key(), deletingAgain=host.handle({type:"deleteChat",conversationKey:origin});
  await removing.promise;
  const delayed=host.handle({type:"run",queued:true,prompt:"Do not send elsewhere",conversationKey:origin});
  removed.resolve();
  await Promise.all([deletingAgain,delayed]);
  assert.equal(runs.length,1);
  assert.equal(host.activeSession(),undefined);
  assert.deepEqual(records,[]);
  assert.match(events.findLast(m=>m.type==="error").message,/conversation changed/);
});

test("mode changes publish the committed state without waiting for another session read",async t=>{
  const events=[], current={mode:"ask"}, saved={mode:"act",compactionCount:3};
  let reads=0;
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[{sessionId:"chat"}],
    actPermissions:async()=>({current:{},defaults:{}}),conversationHistory:async()=>[],
    sessionState:async()=>{reads++;return current;},
    setMode:async({mode,sessionId})=>{
      assert.equal(sessionId,"chat");
      assert.equal(mode,"act");
      return saved;
    },
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>"/workspace",getProfile:()=>"",
    getSelectedSession:()=>"chat",post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const state=()=>events.findLast(m=>m.type==="workflowState");
  assert.equal(state().state.mode,"ask");
  await host.handle({type:"setMode",conversationKey:state().conversationKey,mode:"act"});
  assert.deepEqual(state().state,saved);
  assert.equal(reads,1);
});

test("a model save at turn completion stays with its chat when another chat opens",async t=>{
  const events=[], writes=[], selected=new Map(), started=Promise.withResolvers(), completed=Promise.withResolvers();
  const records=["first","second"].map(sessionId=>({sessionId,title:sessionId}));
  const engine={
    models:()=>["chosen"],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>records,
    actPermissions:async()=>({current:{},defaults:{}}),conversationHistory:async()=>[],
    async run({sessionId}) {started.resolve();await completed.promise;return {sessionId,text:"Done."};},
    async conversationModel({sessionId,model}) {
      if (model!==undefined) {writes.push([sessionId,model]);selected.set(sessionId,model);}
      return selected.get(sessionId);
    },
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>"/workspace",getProfile:()=>"",
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:"first"});
  const run=host.handle({type:"run",queued:true,prompt:"Follow up",model:""});
  await started.promise;
  const key=events.findLast(m=>m.type==="running").conversationKey;
  const saving=host.handle({type:"setConversationModel",conversationKey:key,model:"chosen"});
  completed.resolve();
  await Promise.all([run,saving]);
  const switching=host.handle({type:"resume",sessionId:"second"});
  const stale=host.handle({type:"setConversationModel",conversationKey:key,model:""});
  await Promise.all([switching,stale]);
  assert.deepEqual(writes,[["first","chosen"]]);
  assert.equal(events.findLast(m=>m.type==="ready").sessionId,"second");
});

test("legacy Act drafts keep their own permissions through edits, restart and workspace selection",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-legacy-draft-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"home"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const engine=await createEngine({profilePath,home});
  const four={read:true,edit:true,commands:true,mcp:true}, five={...four,web:true};
  async function open(folder,stored) {
    const events=[];
    const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>folder,getProfile:()=>profilePath,
      getSetupPermissions:()=>stored,chooseWorkspace:()=>{folder=workspace;return true;},post:event=>events.push(event)});
    t.after(()=>host.cancel());
    const ready=()=>events.findLast(event=>event.type==="ready");
    await host.handle({type:"ready"});
    const save=async(permissions,previousPermissions)=>{
      await host.handle({type:"setActPermissions",scope:"conversation",conversationKey:ready().conversationKey,
        permissions,previousPermissions});
      return events.at(-1);
    };
    return {host,ready,save};
  }
  for (const grant of [false,true]) {
    const current={...four,web:grant,conversations:grant};
    await engine.setActPermissions({workspace,scope:"defaults",permissions:current});
    const draft=await open(workspace);
    for (const key of ["web","conversations"]) {
      const conflict=await draft.save(four,{...current,[key]:!grant});
      assert.match(conflict.message,/permissions changed/i);
    }
    const saved=await draft.save(five,{...four,web:grant});
    assert.equal(saved.type,"actPermissions",saved.message);
    assert.deepEqual(saved.current,{...five,conversations:grant});

    const setup=await open(), edited={...four,edit:false};
    assert.deepEqual((await setup.save(edited,four)).current,{...current,...edited});
    // Another window changes defaults before a five-switch Full Automatic edit.
    const changed={...five,conversations:!grant};
    await engine.setActPermissions({workspace,scope:"defaults",permissions:changed});
    const full=await setup.save(five,{...edited,web:grant});
    assert.deepEqual(full.current,{...five,conversations:grant});

    // A stored Ask every time or Full Automatic override also takes priority.
    const stored=grant ? five : {read:false,edit:false,commands:false,mcp:false,web:false};
    const expected={...stored,conversations:grant};
    const {host,ready}=await open(undefined,stored);
    assert.deepEqual(ready().actPermissions.current,expected);
    assert.equal(ready().actPermissions.inheritsDefaults,false);
    await host.handle({type:"chooseWorkspace"});
    const sessionId=ready().newDraftSessionId;
    assert.ok(sessionId);
    assert.deepEqual((await engine.actPermissions({workspace,sessionId,draftPermissions:changed})).current,expected);
  }
});

test("Act defaults survive restart and a private draft keeps its override through its first send",async t=>{
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-permissions-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const profilePath = path.join(tmp,"profile.json"), workspace = path.join(tmp,"project");
  const preferencesHome = path.join(tmp,"private"), home = path.join(preferencesHome,"project-data");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:["default","alternate"].map(id=>({id,pool:["sample"],rules:[]}))}));
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"Done."}}]}));
  const openEngine = () => createEngine({profilePath,home,preferencesHome});
  const events = [], full = {read:true,edit:true,commands:true,mcp:true,web:true,conversations:true};
  const initial = {...full,edit:false,commands:false,mcp:false,web:false,conversations:false}, manual = {...initial,read:false};
  const setupPermissions = new Map();
  let promptDrafts, selected, folder = workspace;
  const open = async()=>{
    const host = createChatHost({createEngine:openEngine,getProfile:()=>profilePath,getWorkspace:()=>folder,
      chooseWorkspace:()=>{folder=workspace;return true;},getSetupPermissions:key=>setupPermissions.get(key),
      setSetupPermissions:(key,value)=>value ? setupPermissions.set(key,value) : setupPermissions.delete(key),
      promptDrafts,savePromptDrafts:next=>{promptDrafts=next;},getSelectedSession:()=>selected,
      setSelectedSession:(_,id)=>{selected=id;},post:event=>events.push(event)});
    await host.handle({type:"ready"});
    return host;
  };
  const ready = () => events.findLast(event=>event.type==="ready");
  const permissions = (host,scope,value,previous,draftModel) => host.handle({type:"setActPermissions",scope,permissions:value,
    previousPermissions:previous,draftModel,conversationKey:ready().conversationKey});
  let host = await open();
  assert.deepEqual(ready().actPermissions.current,initial);
  assert.equal(ready().actPermissions.inheritsDefaults,true);
  await permissions(host,"defaults",full,initial);
  assert.deepEqual(events.at(-1).current,full);
  await host.handle({type:"setRoutingPreset",preset:"alternate",previousPreset:"",conversationKey:ready().conversationKey});
  assert.equal(events.at(-1).preset,"alternate");
  host.cancel();
  host = await open();
  assert.deepEqual(ready().actPermissions.current,full);
  assert.equal(ready().selectedPreset,"alternate");
  await host.handle({type:"run",prompt:"Create saved chat.",model:"sample"});
  const saved = ready().sessionId;
  assert.equal(ready().conversationModel,"sample");
  await host.handle({type:"new"});
  await permissions(host,"conversation",manual,full,"sample");
  const privateDraft = ready().newDraftSessionId;
  assert.ok(privateDraft);
  assert.deepEqual(ready().sessions.map(chat=>chat.sessionId),[saved]);
  host.cancel();
  host = await open();
  t.after(()=>host.cancel());
  assert.equal(ready().newDraftSessionId,privateDraft);
  assert.equal(ready().conversationModel,"sample");
  assert.deepEqual(ready().actPermissions.current,manual);
  assert.deepEqual(ready().actPermissions.defaults,full);
  await host.handle({type:"run",prompt:"Send only this draft."});
  assert.equal(ready().sessionId,privateDraft);
  assert.deepEqual(ready().actPermissions.current,manual);
  await host.handle({type:"new"});
  assert.deepEqual(ready().actPermissions.current,full);
  const peer = await openEngine();
  await peer.setActPermissions({workspace,scope:"defaults",permissions:initial});
  await host.handle({type:"run",prompt:"Honor a revocation in the other window."});
  assert.deepEqual(ready().actPermissions.current,initial);
  await host.handle({type:"new"});
  await peer.setActPermissions({workspace,scope:"defaults",permissions:full});
  await host.handle({type:"run",prompt:"Keep the displayed permissions."});
  assert.deepEqual(ready().actPermissions.current,initial);
  await peer.setActPermissions({workspace,scope:"defaults",permissions:initial});
  await host.handle({type:"new"});
  await peer.setActPermissions({workspace,scope:"defaults",permissions:full});
  await host.handle({type:"setConversationBudget",conversationKey:ready().conversationKey,budget:{currency:"USD",amount:2},previousBudget:null});
  const budgetDraft=ready().newDraftSessionId;
  assert.ok(budgetDraft);
  assert.deepEqual(ready().actPermissions.current,initial);
  await host.handle({type:"run",prompt:"Use the budgeted draft."});
  assert.equal(ready().sessionId,budgetDraft);
  const budgetedCost=events.findLast(event=>event.type==="cost").cost;
  assert.deepEqual(budgetedCost.budget,{currency:"USD",amount:2});
  assert.equal(budgetedCost.models[0].model,"sample");
  await host.handle({type:"resume",sessionId:saved});
  assert.equal(ready().conversationModel,"sample");
  assert.deepEqual(ready().actPermissions.current,full);
  await host.handle({type:"setConversationModel",conversationKey:ready().conversationKey,model:""});
  // An old renderer can offer its draft pin for migration after a newer panel chose Automatic.
  await host.handle({type:"setConversationModel",conversationKey:ready().conversationKey,model:"sample",onlyIfUnset:true});
  assert.equal(events.at(-1).model,"");
  host.cancel();
  host = await open();
  assert.equal(ready().conversationModel,"");
  assert.deepEqual(ready().actPermissions.current,full);
  await host.handle({type:"resume",sessionId:privateDraft});
  assert.deepEqual(ready().actPermissions.current,manual);
  host.cancel();
  folder=selected=undefined;
  host = await open();
  await permissions(host,"conversation",manual,full);
  host.cancel();
  host = await open();
  assert.deepEqual(ready().actPermissions.current,manual);
  await host.handle({type:"chooseWorkspace"});
  assert.equal(setupPermissions.size,0);
  assert.ok(ready().newDraftSessionId);
  assert.deepEqual(ready().actPermissions.current,manual);
  assert.deepEqual(ready().actPermissions.defaults,full);
  assert.equal(events.some(event=>event.type==="error"),false);
});

test("a stalled wand request reports its deadline once and the draft can be retried",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-wand-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"config.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const engine=await createEngine({profilePath,home}), events=[], entered=Promise.withResolvers();
  let stall=true;
  const draft="Follow up on 01234567-89ab-4cde-8123-456789abcdef.";
  t.mock.method(globalThis,"fetch",async(_url,{signal})=>{
    if (stall) {
      entered.resolve();
      await new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
    }
    return Response.json({choices:[{message:{content:draft}}]});
  });
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const conversationKey=events.findLast(m=>m.type==="ready").conversationKey;
  const rewrite=ticket=>host.handle({type:"suggest",draft,promptAction:"improve",ticket,conversationKey});
  t.mock.timers.enable({apis:["setTimeout"]});
  const first=rewrite(1);
  await entered.promise;
  t.mock.timers.tick(60000);
  t.mock.timers.reset();
  await first;
  const outcomes=events.filter(m=>m.type==="suggestion" && m.ticket===1);
  assert.equal(outcomes.length,1);
  assert.match(outcomes[0].error,/timed out/);
  stall=false;
  await rewrite(2);
  assert.equal(events.findLast(m=>m.type==="suggestion").text,draft);
});

test("a foreground turn preempts an automatic suggestion and accounts for its dispatched call",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-followup-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"config.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const entered=Promise.withResolvers(),events=[];
  let autoCalls=0;
  t.mock.method(globalThis,"fetch",async(_url,{body,signal})=>{
    const request=JSON.parse(body);
    if (request.messages[0].content.startsWith("Suggest a single short next message")) {
      autoCalls++;
      entered.resolve();
      if (autoCalls===1) await new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
    }
    return Response.json({choices:[{message:{content:"Continue checking the remaining rows."}}]});
  });
  const engine=await createEngine({profilePath,home});
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  const key=()=>events.findLast(m=>m.type==="ready").conversationKey;
  await host.handle({type:"ready"});
  await host.handle({type:"setFollowups",enabled:true,conversationKey:key()});
  await host.handle({type:"run",prompt:"Inspect the catalog."});
  const sessionId=events.findLast(m=>m.type==="ready").sessionId;
  assert.equal(await engine.followupPreference({workspace,sessionId}),true);
  const followup=host.handle({type:"suggest",followup:true,conversationKey:key(),ticket:1});
  await entered.promise;
  await host.handle({type:"run",prompt:"Keep both columns."});
  await followup;
  const session=await readSession(home,workspace,sessionId);
  assert.deepEqual(session.ledger.map(row=>[row.kind,row.status]),
    [["completion","success"],["suggestion","failed"],["completion","success"]]);
  assert.deepEqual(events.filter(m=>m.type==="suggestion").map(m=>m.text),[""]);
  assert.ok(!events.some(m=>m.type==="error"));
  // A second window has already appended another turn to this same chat.
  const otherWindow=await createEngine({profilePath,home});
  const later=await otherWindow.run({workspace,sessionId,prompt:"Update the third column."});
  assert.equal(later.replyIndex,5);
  assert.equal(later.work,undefined);
  await host.handle({type:"suggest",followup:true,conversationKey:key(),ticket:2});
  assert.deepEqual(events.at(-1),{type:"suggestion",conversationKey:key(),ticket:2,draft:undefined,text:""});
  const advanced=await readSession(home,workspace,sessionId);
  assert.equal(advanced.ledger.length,session.ledger.length+1);
  assert.equal(autoCalls,1);
  // Revoking consent from that other window also prevents a call after the next local turn.
  await host.handle({type:"run",prompt:"Keep the fourth column."});
  await engine.followupPreference({workspace,sessionId,enabled:false});
  await host.handle({type:"suggest",followup:true,conversationKey:key(),ticket:3});
  assert.equal(events.at(-1).type,"followupSetting");
  assert.equal(events.at(-1).enabled,false);
  assert.equal(autoCalls,1);
});

test("saved follow-ups survive a host restart and another window can dismiss a pending regeneration",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-followup-cache-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let requests=0;
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    let text="The catalog needs validation.";
    if (JSON.parse(body).messages[0].content.startsWith("Suggest a single short next message")) {
      if (++requests===2) { entered.resolve();await release.promise; }
      text=JSON.stringify({suggestion:"Validate the catalog."});
    }
    return Response.json({choices:[{message:{content:text},finish_reason:"stop"}]});
  });
  const settings={profilePath,home},engine=await createEngine(settings);
  const {sessionId,replyIndex}=await engine.run({workspace,prompt:"Inspect the catalog."});
  const input={workspace,sessionId,expectedReplyIndex:replyIndex,followup:true};
  assert.equal((await engine.suggestPrompt(input)).suggestion,"Validate the catalog.");
  const other=await createEngine(settings),events=[];
  const reopened=createChatHost({createEngine:async()=>other,getProfile:()=>profilePath,getWorkspace:()=>workspace,
    getSelectedSession:()=>sessionId,post:m=>events.push(m)});
  t.after(()=>reopened.cancel());
  await reopened.handle({type:"ready"});
  const ready=events.findLast(m=>m.type==="ready");
  assert.equal(ready.savedFollowup.text,"Validate the catalog.");
  assert.equal(ready.savedFollowup.model,"sample");
  assert.equal((await other.suggestPrompt(input)).suggestion,ready.savedFollowup.text);
  assert.equal(requests,1);
  const pending=engine.suggestPrompt({...input,regenerate:true});
  await entered.promise;
  try { await reopened.handle({type:"dismissFollowup",conversationKey:ready.conversationKey,replyIndex}); }
  finally { release.resolve(); }
  assert.equal((await pending).dismissed,true);
  assert.equal((await engine.suggestPrompt(input)).dismissed,true);
  assert.equal(requests,2);
  assert.equal((await other.suggestPrompt({...input,regenerate:true})).suggestion,"Validate the catalog.");
  assert.equal(requests,3);
});

test("a confirmed visible Git preview sends only its files and consumes both preview tickets",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-visible-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"home"), profilePath=path.join(tmp,"provider.json");
  await fs.mkdir(workspace);
  await git(workspace,["init","--quiet"]);
  await fs.writeFile(path.join(workspace,"shown.txt"),"Shown content only.\n");
  await fs.writeFile(path.join(workspace,"other.txt"),"Other content omitted.\n");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const sent=[], events=[];
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    sent.push(body);
    return Response.json({choices:[{message:{role:"assistant",content:'{"findings":[]}'},finish_reason:"stop"}],
      usage:{prompt_tokens:7,completion_tokens:2,cost_usd:0.01}});
  });
  const host=createChatHost({createEngine:()=>createEngine({profilePath,home}),getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const target={conversationKey:events.findLast(event=>event.type==="ready").conversationKey,target:"uncommitted"};
  await host.handle({type:"gitReviewPreview",...target,ticket:1});
  const all=events.findLast(event=>event.type==="gitReviewPreviewResult");
  assert.equal(all.selected,2);
  const selection=[all.files.find(file=>file.path==="shown.txt").id];
  await host.handle({type:"gitReviewPreview",...target,ticket:-1,selection,estimateOnly:true,confirmFor:1});
  assert.equal(events.at(-1).selected,1);
  assert.equal(sent.length,0);
  await host.handle({type:"gitReview",...target,ticket:2,previewTicket:-1});
  assert.match(sent.join(""),/Shown content only/);
  assert.doesNotMatch(sent.join(""),/Other content omitted/);
  await host.handle({type:"gitReview",...target,ticket:3,previewTicket:1});
  assert.equal(sent.length,1);
});

test("the first Git review exports each paid inference while verification is pending",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-usage-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"home"), profilePath=path.join(tmp,"provider.json");
  await fs.mkdir(workspace);
  await git(workspace,["init","--quiet"]);
  await fs.writeFile(path.join(workspace,"sample.txt"),"Test fixture.\n");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const instructions=JSON.parse(body).messages[0].content;
    let response={findings:[{hunk:0,line:1,message:"Verify this line."}]};
    if (instructions.startsWith("Verify each")) { started.resolve(); await release.promise; response={confirmed:[0]}; }
    return Response.json({choices:[{message:{role:"assistant",content:JSON.stringify(response)},finish_reason:"stop"}],
      usage:{prompt_tokens:7,completion_tokens:2,cost_usd:0.01}});
  });
  const events=[];
  let exported,selected;
  const host=createChatHost({createEngine:()=>createEngine({profilePath,home}),getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m),getSelectedSession:()=>selected,setSelectedSession:(_,id)=>{selected=id;},
    copyUsageSummary:text=>{exported=text;}});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const key=events.findLast(event=>event.type==="ready").conversationKey;
  const target={conversationKey:key,target:"uncommitted"};
  await host.handle({type:"gitReview",...target,ticket:1});
  assert.match(events.at(-1).error,/Refresh the Git preview/);
  await host.handle({type:"gitReviewPreview",...target,ticket:2});
  const preview=events.findLast(event=>event.type==="gitReviewPreviewResult");
  assert.equal(preview.coverage.hunks,1);
  assert.equal(selected,undefined);
  assert.doesNotMatch(JSON.stringify(preview),/Test fixture|revision/);
  // A read-only visible estimate must leave the original plan runnable.
  await host.handle({type:"gitReviewPreview",...target,selection:[preview.files[0].id],ticket:-1,estimateOnly:true});
  assert.equal(events.findLast(event=>event.type==="gitReviewPreviewResult").coverage.hunks,1);
  const review=host.handle({type:"gitReview",...target,previewTicket:2,ticket:3});
  try {
    await Promise.race([started.promise,review.then(()=>{throw Error("Review ended before verification: "+JSON.stringify(events.at(-1)));})]);
    assert.equal(events.findLast(event=>event.type==="usageChanged")?.conversationKey,key);
    await host.handle({type:"copyUsageSummary",conversationKey:key});
    assert.match(exported,/Provider calls: 1/);
    assert.match(exported,/diff-review/);
  } finally { release.resolve(); await review; }
  await host.handle({type:"copyUsageSummary",conversationKey:key});
  assert.match(exported,/Provider calls: 2/);
  assert.equal((exported.match(/diff-review/g) || []).length,2);
  assert.doesNotMatch(exported,/Test fixture|Verify this line/);
});

test("reopening an unsent project-action draft restores the same background jobs",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-action-reopen-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(path.join(workspace,".codefactory"),{recursive:true});
  await fs.writeFile(path.join(workspace,".codefactory","actions.json"),JSON.stringify({setup:{command:process.execPath,args:["--version"]}}));
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const events=[];
  let selected,promptDrafts;
  const api={createEngine:()=>createEngine({profilePath,home}),getWorkspace:()=>workspace,getProfile:()=>profilePath,
    get promptDrafts(){return promptDrafts;},savePromptDrafts:value=>{promptDrafts=value;},approveCommand:()=>true,
    post:m=>events.push(m),getSelectedSession:()=>selected,setSelectedSession:(_root,id)=>{selected=id;}};
  const ready=()=>events.findLast(m=>m.type==="ready");
  let host=createChatHost(api);
  await host.handle({type:"ready"});
  assert.equal(ready().hasJobSession,false);
  await host.handle({type:"startProjectAction",name:"Setup",workspace,conversationKey:ready().conversationKey});
  const job=events.findLast(m=>m.type==="projectActionResult");
  assert.ok(job?.id,job?.error);
  host.cancel();
  host=createChatHost(api);
  try {
    await host.handle({type:"ready"});
    assert.equal(ready().hasJobSession,true);
    assert.equal(ready().sessionId,undefined);
    assert.deepEqual(ready().sessions,[]);
    await host.handle({type:"jobList",id:job.id,ticket:1});
    assert.equal(events.findLast(m=>m.type==="jobs").output.id,job.id);
  } finally { host.cancel(); }
});

test("improving an unsent draft preserves its ledger through reopen and lists the chat only on send",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-prompt-draft-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"Review the build scripts."}}]}));
  const engine=await createEngine({profilePath,home}),events=[];
  let selected, promptDrafts;
  const api={createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    imageDrafts:true,get promptDrafts(){return promptDrafts;},savePromptDrafts:value=>{promptDrafts=value;},
    post:m=>events.push(m),getSelectedSession:()=>selected,setSelectedSession:(_root,id)=>{selected=id;}};
  const ready=()=>events.findLast(m=>m.type==="ready");
  const creator=createChatHost(api);
  t.after(()=>creator.cancel());
  await creator.handle({type:"ready"});
  await creator.handle({type:"suggest",draft:"Review this project.",promptAction:"improve",ticket:1,conversationKey:ready().conversationKey});
  assert.ok(selected);
  assert.deepEqual(await engine.sessions(workspace),[]);
  assert.equal(ready().sessionId,undefined);
  assert.equal((await engine.conversationCost({workspace,sessionId:selected})).calls,1);
  const remembered=selected;
  const draftKey=events.findLast(m=>m.type==="location").draftKey;
  // An older installation remembers the selected chat but has no draft index.
  promptDrafts=undefined;
  const first=createChatHost(api);
  t.after(()=>first.cancel());
  await first.handle({type:"ready"});
  assert.equal(ready().sessionId,undefined);
  assert.deepEqual(ready().sessions,[]);
  assert.equal(selected,remembered);
  await first.attachSelection({kind:"text",name:"notes.txt",text:"Keep these notes."},workspace);
  const other=await engine.run({workspace,prompt:"Another conversation."});
  await first.handle({type:"resume",sessionId:other.sessionId});
  assert.equal(ready().sessionId,other.sessionId);
  const parked=ready();
  await first.handle({type:"new"});
  assert.equal(events.findLast(m=>m.type==="location").draftKey,draftKey);
  assert.equal(parked.newDraftSessionId,remembered);
  assert.deepEqual(parked.attachmentDrafts,[]);
  assert.equal(events.findLast(m=>m.type==="attached").items[0].name,"notes.txt");
  await first.handle({type:"resume",sessionId:other.sessionId});
  const reopened=createChatHost(api);
  t.after(()=>reopened.cancel());
  await reopened.handle({type:"ready"});
  assert.equal(ready().sessionId,other.sessionId);
  // The selected conversation was removed while Desktop was closed.
  selected="ffffffff-ffff-4fff-8fff-ffffffffffff";
  await reopened.handle({type:"ready"});
  assert.equal(ready().sessionId,undefined);
  assert.equal(events.findLast(m=>m.type==="location").draftKey,draftKey);
  await reopened.handle({type:"new"});
  assert.equal(ready().sessionId,undefined);
  assert.deepEqual(ready().sessions.map(chat=>chat.sessionId),[other.sessionId]);
  assert.equal(events.findLast(m=>m.type==="location").draftKey,draftKey);
  assert.equal(selected,remembered);
  await reopened.handle({type:"run",prompt:"Review the build scripts."});
  assert.equal(ready().sessionId,remembered);
  assert.deepEqual(ready().sessions.map(chat=>chat.title),["Review the build scripts.","Another conversation."]);
  const session=await readSession(home,workspace,remembered);
  assert.deepEqual(session.ledger.map(call=>call.kind),["suggestion","completion"]);
  await reopened.handle({type:"new"});
  assert.equal(ready().sessionId,undefined);
  assert.ok(events.findLast(m=>m.type==="location").draftKey.endsWith(".new"));
});

test("an editor panel keeps its current chat on renderer refresh and restores its improved New draft",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-editor-prompt-draft-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const started=Promise.withResolvers(),reply=Promise.withResolvers();
  t.mock.method(globalThis,"fetch",async()=>{
    started.resolve();
    await reply.promise;
    return Response.json({choices:[{message:{content:"Inspect the source files."}}]});
  });
  const engine=await createEngine({profilePath,home}), events=[];
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  const last=type=>events.findLast(m=>m.type===type);
  await host.handle({type:"ready"});
  const firstTurn=host.handle({type:"run",prompt:"Existing chat."});
  await started.promise;
  const reloading=host.handle({type:"ready"});
  reply.resolve();
  await Promise.all([firstTurn,reloading]);
  const savedId=last("ready").sessionId;
  const expectedHistory=[["user","Existing chat."],["assistant","Inspect the source files."]];
  const restoredHistory=()=>last("resumed")?.history.map(entry=>[entry.role,entry.text]);
  assert.deepEqual(restoredHistory(),expectedHistory);
  await host.handle({type:"new"});
  await host.handle({type:"suggest",draft:"Read this project.",promptAction:"improve",ticket:1,conversationKey:last("ready").conversationKey});
  const improvedKey=last("location").draftKey;
  assert.ok(!improvedKey.endsWith(".new"));
  await host.handle({type:"resume",sessionId:savedId});
  events.length=0; // A reloaded webview starts with an empty transcript.
  await host.handle({type:"ready"});
  assert.equal(last("ready").sessionId,savedId);
  assert.deepEqual(restoredHistory(),expectedHistory);
  await host.handle({type:"new"});
  assert.equal(last("location").draftKey,improvedKey);
  assert.equal(last("ready").sessionId,undefined);
  events.length=0;
  await host.handle({type:"ready"});
  assert.equal(last("location").draftKey,improvedKey);
  assert.equal(last("ready").sessionId,undefined);
  assert.equal(last("resumed"),undefined);
});

test("a renderer reload respects a project's New selection and an editor workspace change",async t=>{
  for (const client of ["desktop","editor"]) await t.test(client,async t=>{
    const first=path.join(os.tmpdir(),"first"), second=path.join(os.tmpdir(),"second");
    let workspace=first, selected="chat";
    const events=[], lookups=[];
    const engine={
      models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],actPermissions:async()=>({current:{}}),
      sessions:async(root,id)=>{lookups.push([root,id]);return root===first ? [{sessionId:"chat"}] : [];},
      conversationHistory:async()=>[{role:"user",index:0,text:"First workspace"}],
    };
    const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>null,
      post:m=>events.push(m),...(client==="desktop" && {
        getSelectedSession:()=>selected,setSelectedSession:(_root,id)=>{selected=id;},
      })});
    t.after(()=>host.cancel());
    await host.handle({type:"ready"});
    if (client==="editor") await host.handle({type:"resume",sessionId:"chat"});
    assert.equal(host.activeSession(),"chat");
    events.length=lookups.length=0;
    if (client==="desktop") selected=undefined; // Another project sharing the folder has New selected.
    else workspace=second;
    await host.handle({type:"ready"});
    assert.equal(events.findLast(m=>m.type==="ready").sessionId,undefined);
    assert.ok(events.findLast(m=>m.type==="location").draftKey.endsWith(".new"));
    assert.equal(events.some(m=>m.type==="resumed"),false);
    assert.ok(lookups.every(([,id])=>id===undefined));
  });
});

test("chat host handles setup, write consent, failed runs, reporting and workspace-bound resume",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-editor-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await hostFlow.verifyHostFlow({createEngine,createChatHost,dir});
});

test("worktree previews skip superseded queued checks without dropping active work or the worktree list",async t=>{
  const started=Promise.withResolvers(), release=Promise.withResolvers(), calls=[], events=[];
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{},defaults:{}}),
    worktreeBase:async({title,baseRef})=>{
      calls.push(title);
      if (title==="Initial") {
        started.resolve();
        await release.promise;
      }
      return {base:baseRef,subject:title};
    },
    worktrees:async()=>{calls.push("List");return [];},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const preview=(ticket,title,baseRef="HEAD")=>host.handle({type:"treeBase",ticket,title,baseRef,details:true});
  const active=preview(1,"Initial");
  await started.promise;
  const queued=[host.handle({type:"trees"}),preview(2,"W"),preview(3,"Work"),preview(4,"Workflow","release")];
  release.resolve();
  await Promise.all([active,...queued]);
  assert.deepEqual(calls,["Initial","List","Workflow"]);
  assert.equal(events.filter(event=>event.type==="worktrees").length,1);
  assert.deepEqual(events.filter(event=>event.type==="treeBaseResult"),[
    {type:"treeBaseResult",ticket:1,base:"HEAD",subject:"Initial"},
    {type:"treeBaseResult",ticket:4,base:"release",subject:"Workflow"}
  ]);
});

test("MCP settings messages can only update the active profile in a trusted, current window", async t=>{
  const events=[], writes=[];
  let trusted=true;
  const settings={revision:"initial",servers:[]};
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{},defaults:{}}),
    mcpSettings:async()=>settings,
    setMcpServerEnabled:async input=>{writes.push(input);return settings;},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    post:m=>events.push(m),canManageProfile:()=>trusted});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const conversationKey=events.findLast(event=>event.type==="ready").conversationKey;
  await host.handle({type:"getMcpSettings",conversationKey,ticket:"load"});
  assert.deepEqual(events.at(-1),{type:"mcpSettings",conversationKey,ticket:"load",...settings});
  const toggle={type:"setMcpServerEnabled",conversationKey,ticket:"toggle",revision:"initial",name:"docs",enabled:false,
    profilePath:"from-renderer.json"};
  trusted=false;
  await host.handle(toggle);
  assert.match(events.at(-1).message,/trusted/);
  trusted=true;
  await host.handle(toggle);
  assert.deepEqual(writes,[{revision:"initial",name:"docs",enabled:false}]);
  await host.handle({type:"new"});
  await host.handle(toggle);
  assert.match(events.at(-1).message,/current conversation/);
  assert.equal(writes.length,1);
});

test("router settings only read and save priority in the active provider and trusted window",async t=>{
  const events=[], writes=[], workspace=os.tmpdir();
  const settings={defaultProfile:"fast",profiles:[{id:"fast",pool:["a","b"],priority:[],defaultOrder:["a","b"]}]};
  let trusted=true;
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{},defaults:{}}),
    routerSettings:async input=>{assert.deepEqual(input,{workspace});return settings;},
    saveRouterPriority:async input=>{writes.push(input);return settings;},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>null,
    post:m=>events.push(m),canManageProfile:()=>trusted});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const conversationKey=events.findLast(event=>event.type==="ready").conversationKey;
  await host.handle({type:"getRouterSettings",conversationKey,ticket:"load",workspace:"another"});
  assert.deepEqual(events.at(-1),{type:"routerSettings",conversationKey,ticket:"load",...settings});
  const order={profile:"fast",priority:["b"],previousPriority:[],subagentPriority:["a"],previousSubagentPriority:[]};
  const save={type:"saveRouterSettings",conversationKey,ticket:"save",...order,workspace:"another",profilePath:"other.json"};
  trusted=false;
  await host.handle(save);
  assert.match(events.at(-1).message,/trusted/);
  trusted=true;
  await host.handle(save);
  assert.deepEqual(writes,[{workspace,...order}]);
  await host.handle({type:"new"});
  await host.handle(save);
  assert.match(events.at(-1).message,/current conversation/);
  assert.equal(writes.length,1);
});

test("MCP connection tests use the host workspace and respect trust, cancellation and window lifetime",async t=>{
  const events=[], requests=[], workspace=os.tmpdir();
  let trusted=true, activeFolder=true, entered;
  const result={tools:[{name:"lookup",description:"Find a document."}],truncated:false};
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{},defaults:{}}),
    async testMcpConnection(input) {
      requests.push(input);
      if (entered) {
        entered.resolve();
        await new Promise(resolve=>input.signal.addEventListener("abort",resolve,{once:true}));
      }
      return result;
    },
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>workspace,getProfile:()=>null,
    post:m=>events.push(m),canManageProfile:()=>trusted,canAutoAct:()=>activeFolder});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const conversationKey=events.findLast(event=>event.type==="ready").conversationKey;
  const probe={type:"testMcpConnection",conversationKey,ticket:"probe",revision:"revision",name:"docs",
    workspace:"elsewhere",server:{command:"unconfigured"},profilePath:"other.json"};
  trusted=false;
  await host.handle(probe);
  assert.match(events.at(-1).message,/trusted workspace/);
  trusted=true;
  activeFolder=false;
  await host.handle(probe);
  assert.equal(requests.length,0);
  activeFolder=true;
  await host.handle(probe);
  assert.deepEqual(events.at(-1),{type:"mcpConnectionResult",conversationKey,ticket:"probe",...result});
  assert.deepEqual(requests[0],{workspace,revision:"revision",name:"docs",signal:requests[0].signal});
  assert.ok(requests[0].signal instanceof AbortSignal);
  entered=Promise.withResolvers();
  const pending=host.handle(probe);
  await entered.promise;
  await host.handle({type:"cancelMcpConnectionTest",conversationKey,ticket:"older"});
  assert.equal(requests.at(-1).signal.aborted,false);
  await host.handle({type:"cancelMcpConnectionTest",conversationKey,ticket:"probe"});
  await pending;
  assert.equal(requests.at(-1).signal.aborted,true);
  entered=Promise.withResolvers();
  const next=host.handle(probe);
  await entered.promise;
  host.cancel();
  await next;
  assert.equal(requests.at(-1).signal.aborted,true);
  assert.equal(events.filter(m=>m.type==="mcpConnectionResult").length,1);
});

test("a missing profile still exposes the remembered draft and a removed session falls back to New",async t=>{
  const events=[];
  let selected="old-chat", available=false;
  const engine={
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],
    actPermissions:async()=>({current:{}}),
  };
  const host=createChatHost({
    post:m=>events.push(m),getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    getSelectedSession:()=>selected,setSelectedSession:(_root,id)=>{selected=id;},
    createEngine:async()=>{
      if (!available) throw Object.assign(Error("Profile unavailable"),{code:"ENOENT"});
      return engine;
    },
  });
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  assert.match(events.find(m=>m.type==="location").draftKey,/\.old-chat$/);
  assert.match(events.at(-1).message,/Choose a provider profile/);
  available=true;
  await host.handle({type:"ready"});
  assert.equal(selected,undefined);
  assert.match(events.findLast(m=>m.type==="location").draftKey,/\.new$/);
  assert.equal(events.findLast(m=>m.type==="ready").sessionId,undefined);
});

test("the job monitor reads and cancels in its own conversation while a reply is pending", async t=>{
  const entered=Promise.withResolvers(), reply=Promise.withResolvers(), events=[];
  let outputReads=0, cancellations=0;
  const jobs=[{id:"old",state:"succeeded"},{id:"active",state:"running"}];
  const engine={
    actPermissions:async()=>({current:{read:true,edit:false,commands:false,mcp:false,web:false,conversations:false},defaults:{read:true,edit:false,commands:false,mcp:false,web:false,conversations:false}}),
    models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[{sessionId:"chat"}],
    conversationHistory:async()=>[],run:()=>{entered.resolve();return reply.promise;},
    jobs:async()=>jobs,
    jobOutput:async({id})=>{outputReads++; return {...jobs.find(j=>j.id===id),output:"build started"};},
    cancelJob:async({id,sessionId})=>{assert.equal(id,"active");assert.equal(sessionId,"chat");cancellations++;},
  };
  const host=createChatHost({createEngine:async()=>engine,getWorkspace:()=>os.tmpdir(),getProfile:()=>null,
    post:m=>events.push(m)});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  await host.handle({type:"resume",sessionId:"chat"});
  const pending=host.handle({type:"run",prompt:"Continue working"});
  await entered.promise;
  try {
    const workspaceKey=events.findLast(m=>m.type==="location").workspaceKey;
    const scope={monitorTicket:1,sessionId:"chat",workspaceKey};
    await host.handle({type:"jobList",...scope});
    assert.equal(events.at(-1).type,"jobMonitor");
    assert.equal(events.at(-1).id,"active");
    assert.equal(outputReads,0);
    await host.handle({type:"jobList",...scope,includeOutput:true});
    assert.equal(events.at(-1).output.output,"build started");
    await host.handle({type:"jobCancel",...scope,sessionId:"previous",id:"active"});
    assert.equal(events.at(-1).stale,true);
    await host.handle({type:"jobCancel",...scope,workspaceKey:"previous",id:"active"});
    assert.equal(events.at(-1).stale,true);
    assert.equal(cancellations,0);
    await host.handle({type:"jobCancel",...scope,id:"active"});
    assert.equal(cancellations,1);
  } finally {
    reply.resolve({text:"Done.",sessionId:"chat"});
    await pending;
  }
});
