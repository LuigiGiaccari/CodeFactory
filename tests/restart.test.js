import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {captureEdit,restartActions} from "../packages/engine/restart.js";
import {workspaceCall,lockEdit} from "../packages/engine/workspace.js";
import {listSessions,readSession,withSession,withSuggestionSession} from "../packages/engine/sessions.js";
import {createEngine} from "../packages/engine/index.js";

async function fixture(t) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"restart-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,"private"), workspace=path.join(tmp,"project");
  await fs.mkdir(workspace);
  const api=restartActions(home);
  const sessionId=await withSession(home,workspace,undefined,async (session,_root,save)=>{
    session.messages=[{role:"user",content:"Old turn"},{role:"assistant",content:"Old response"},{role:"user",content:"Change the project"}];
    session.ledger=[{kind:"completion"}];
    session.restartTurns=[{start:2,mode:"act"}];
    await save();
    return session.sessionId;
  });
  const context={workspace,sessionId,turn:2};
  const write=(name,content)=>withSession(home,workspace,sessionId,async (session,root,save)=>{
    const call={name:"write_file",arguments:JSON.stringify({path:name,content})};
    return workspaceCall(call,root,()=>true,undefined,undefined,
      edit=>captureEdit({home,root,session,start:2,save,recordChange:()=>{}},edit));
  });
  return {api,home,workspace,sessionId,context,write};
}

test("forking from the latest message preserves the whole conversation and starts independent accounting",async t=>{
  const {api,workspace,home,sessionId}=await fixture(t);
  await withSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.messages.push({role:"assistant",content:"Latest answer"});
    source.mode="ask";
    source.conversationModel="model-a";
    source.actPermissions={terminal:false};
    await save();
  });
  const source=await readSession(home,workspace,sessionId);
  const fork=await api.forkLatest({workspace,sessionId});
  assert.notEqual(fork.sessionId,sessionId);
  const child=await readSession(home,workspace,fork.sessionId);
  assert.deepEqual(child.messages,source.messages);
  assert.deepEqual(child.ledger,[]);
  assert.deepEqual(child.forkedFrom,{sessionId,turn:2,index:2});
  assert.equal(child.mode,source.mode);
  assert.equal(child.conversationModel,source.conversationModel);
  assert.deepEqual(child.actPermissions,source.actPermissions);
  await withSession(home,workspace,fork.sessionId,async (session,_root,save)=>{
    session.messages.push({role:"user",content:"A new direction"});
    await save();
  });
  assert.deepEqual(await readSession(home,workspace,sessionId),source);
});

test("sidebar line counts include only edits recorded by this conversation",async t=>{
  const {api,workspace,home,sessionId,write}=await fixture(t);
  await fs.writeFile(path.join(workspace,"file"),"old\nkept\nend\n");
  await write("file","new\nkept\nlast\n");
  await write("another","one\ntwo\n");
  const [row]=await listSessions(home,workspace);
  assert.deepEqual(row.lineChanges,{added:4,removed:2});
  const fork=await api.forkLatest({workspace,sessionId});
  assert.equal((await listSessions(home,workspace)).find(row=>row.sessionId===fork.sessionId).lineChanges,undefined);
  await fs.writeFile(path.join(workspace,"binary"),Buffer.from([0,1,2]));
  await write("binary","text");
  assert.equal((await listSessions(home,workspace)).find(row=>row.sessionId===sessionId).lineChanges,undefined);
});

test("restart restores repeated changes and removes created files only after review",async t=>{
  const {api,workspace,home,context,sessionId,write}=await fixture(t);
  const file=path.join(workspace,"existing"), created=path.join(workspace,"created");
  const original=Buffer.from("\uFEFFbefore\r\nlast");
  await fs.writeFile(file,original);
  await write("existing","intermediate");
  await write("existing","final");
  await write("created","new file");
  const snapshot=await readSession(home,workspace,sessionId);
  const preview=await api.previewRestart(context);
  assert.deepEqual(preview.files.map(f=>[f.path,f.action,f.conflict]),[["existing","restore",false],["created","remove",false]]);
  await assert.rejects(api.restart({...context,restore:true}),/preview/);
  const keep=await api.restart(context);
  assert.deepEqual(keep.restored,[]);
  assert.equal(await fs.readFile(created,"utf8"),"new file");
  await fs.writeFile(created,"external change");
  await assert.rejects(api.restart({...context,restore:true,revision:preview.revision}),/review/i);
  assert.equal(await fs.readFile(file,"utf8"),"final");
  await fs.writeFile(created,"new file");
  const fork=await api.restart({...context,restore:true,revision:(await api.previewRestart(context)).revision});
  assert.deepEqual(await fs.readFile(file),original);
  await assert.rejects(fs.stat(created),{code:"ENOENT"});
  const child=await readSession(home,workspace,fork.sessionId);
  assert.deepEqual(child.messages,snapshot.messages.slice(0,2));
  assert.equal(child.ledger.length,0);
  assert.deepEqual(await readSession(home,workspace,sessionId),snapshot);
  assert.equal(fork.prompt,"Change the project");
});

test("a metered follow-up can finish between restart review and restore",async t=>{
  const {api,workspace,home,context,sessionId,write}=await fixture(t);
  await write("created","new file");
  await withSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.messages.push({role:"assistant",content:"Created the file."});
    await save();
  });
  const profilePath=path.join(home,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"fixture"}],profiles:[{id:"test",pool:["fixture"],rules:[]}],defaultProfile:"test"}));
  const engine=await createEngine({home,profilePath});
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:'{"suggestion":"Review the file."}'}}],
    usage:{prompt_tokens:120,completion_tokens:10}}));
  const preview=await api.previewRestart(context);
  const result=await engine.suggestPrompt({workspace,sessionId,followup:true,expectedReplyIndex:3});
  assert.equal(result.suggestion,"Review the file.");
  assert.equal((await readSession(home,workspace,sessionId)).ledger.at(-1).kind,"suggestion");
  assert.deepEqual((await api.restart({...context,restore:true,revision:preview.revision})).restored,["created"]);
});

test("a new conversation turn invalidates an earlier restore review even with unchanged files",async t=>{
  const {api,workspace,home,context,sessionId,write}=await fixture(t);
  await write("created","new file");
  const preview=await api.previewRestart(context);
  await withSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.messages.push({role:"user",content:"Continue from this work."});
    await save();
  });
  await assert.rejects(api.restart({...context,restore:true,revision:preview.revision}),/preview changed/);
  assert.equal(await fs.readFile(path.join(workspace,"created"),"utf8"),"new file");
});

test("reviewed restores survive background suggestion accounting but require a new review when fork inputs change",async t=>{
  const {api,workspace,home,context,sessionId,write}=await fixture(t);
  await write("created","change");
  const initial=await api.previewRestart(context);
  await withSuggestionSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.ledger.push({kind:"suggestion",status:"cancelled"});
    await save();
  });
  assert.deepEqual((await api.restart({...context,restore:true,revision:initial.revision})).restored,["created"]);
  for (const change of [
    source=>{ source.messages[1].content="Revised earlier response"; },
    source=>{ source.restartTurns[0].draft="Revised prompt"; },
    source=>{ source.messages.push({role:"user",content:"Another turn"}); }
  ]) {
    const next=await api.previewRestart(context);
    await withSession(home,workspace,sessionId,async (source,_root,save)=>{
      change(source);
      await save();
    });
    await assert.rejects(api.restart({...context,restore:true,revision:next.revision}),/review/i);
  }
});

test("missing checkpoints and intervening edits permit a transcript fork without unsafe file restore",async t=>{
  const {api,workspace,home,context,sessionId,write}=await fixture(t);
  const legacy={...context,turn:1};
  const review=await api.previewRestart(legacy);
  assert.equal(review.canRestore,false);
  assert.equal((await api.restart(legacy)).prompt,"Old turn");
  await write("created","our edit");
  await fs.writeFile(path.join(workspace,"created"),"external work");
  await write("created","another edit");
  const gap=await api.previewRestart(context);
  assert.deepEqual(gap.unavailable,["created"]);
  await assert.rejects(api.restart({...context,restore:true,revision:gap.revision}),/restore|review/i);
  await withSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.checkpointEdits[0].root="original-worktree";
    await save();
  });
  assert.equal((await api.previewRestart(context)).canRestore,false);
  assert.equal(await fs.readFile(path.join(workspace,"created"),"utf8"),"another edit");
});

test("a selective restart changes only the reviewed eligible paths",async t=>{
  const {api,home,workspace,context,sessionId,write}=await fixture(t);
  const existing=path.join(workspace,"existing");
  await fs.writeFile(existing,"before"); await write("existing","after");
  for (const name of ["created","keep","conflict","unknown","satisfied"]) await write(name,"captured");
  await fs.writeFile(path.join(workspace,"conflict"),"independent edit");
  await fs.unlink(path.join(workspace,"satisfied"));
  await withSession(home,workspace,sessionId,async (source,_root,save)=>{
    source.checkpointEdits.push({...source.checkpointEdits.find(edit=>edit.path==="unknown"),pending:true});
    await save();
  });
  const preview=await api.previewRestart(context), args={...context,restore:true,revision:preview.revision};
  assert.equal(preview.canRestore,false);
  assert.deepEqual(preview.files.filter(file=>file.selectable).map(file=>file.path),["existing","created","keep"]);
  for (const selectedPaths of [[],null,["existing","existing"],["existing","conflict"],["unknown"],["satisfied"],["other"],["../keep"],"existing"])
    await assert.rejects(api.restart({...args,selectedPaths}),/select|unavailable/i);
  await assert.rejects(api.restart(args),/review/i);
  await fs.writeFile(existing,"external");
  await assert.rejects(api.restart({...args,selectedPaths:["created","existing"]}),/review/i);
  assert.equal(await fs.readFile(path.join(workspace,"created"),"utf8"),"captured");
  await fs.writeFile(existing,"after");
  const release=await lockEdit(path.join(workspace,"keep"));
  try {
    const fork=await api.restart({...args,selectedPaths:["created","existing"]});
    assert.deepEqual(fork.restored,["existing","created"]);
  } finally { await release(); }
  assert.equal(await fs.readFile(existing,"utf8"),"before");
  await assert.rejects(fs.stat(path.join(workspace,"created")),{code:"ENOENT"});
  for (const name of ["keep","unknown"]) assert.equal(await fs.readFile(path.join(workspace,name),"utf8"),"captured");
  assert.equal(await fs.readFile(path.join(workspace,"conflict"),"utf8"),"independent edit");
});

test("a competing writer blocks a multi-file restore before it modifies any target",async t=>{
  const {api,workspace,context,write}=await fixture(t);
  const a=path.join(workspace,"a"), b=path.join(workspace,"b");
  await write("a","first");
  await write("b","second");
  const {revision}=await api.previewRestart(context);
  const unlock=await lockEdit(b);
  try { await assert.rejects(api.restart({...context,restore:true,revision}),/another edit/i); }
  finally { await unlock(); }
  assert.equal(await fs.readFile(a,"utf8"),"first");
  assert.equal(await fs.readFile(b,"utf8"),"second");
  assert.deepEqual((await api.restart({...context,restore:true,revision})).restored,["a","b"]);
});

test("reviewing an interrupted restore skips satisfied files and finishes remaining files",async t=>{
  const {api,workspace,context,write}=await fixture(t);
  const first=path.join(workspace,"first");
  await fs.writeFile(first,"baseline");
  await write("first","revised");
  await write("second","added");
  const initial=await api.previewRestart(context);
  await fs.writeFile(first,"baseline");
  const partial=await api.previewRestart(context);
  assert.notEqual(initial.revision,partial.revision);
  assert.equal(partial.canRestore,true);
  assert.deepEqual(partial.files.map(file=>file.alreadyRestored),[true,false]);
  const stat=await fs.stat(first);
  await assert.rejects(api.restart({...context,restore:true,revision:initial.revision}),/preview/);
  assert.deepEqual((await api.restart({...context,restore:true,revision:partial.revision})).restored,["second"]);
  assert.equal((await fs.stat(first)).ctimeMs,stat.ctimeMs);
  const done=await api.previewRestart(context);
  assert.ok(done.files.every(file=>file.alreadyRestored));
});

test("a write failure during a reviewed multi-file restore rolls back the earlier file",async t=>{
  const {api,workspace,context,write}=await fixture(t);
  const a=path.join(workspace,"a"), b=path.join(workspace,"b");
  await fs.writeFile(a,"original A");
  await fs.writeFile(b,"original B");
  await write("a","edited A");
  await write("b","edited B");
  const {revision}=await api.previewRestart(context);
  const rename=fs.rename;
  const fault=t.mock.method(fs,"rename",function(from,to){
    if (to===b) throw Object.assign(Error("Cannot publish second file"),{code:"EACCES"});
    return rename(from,to);
  });
  try { await assert.rejects(api.restart({...context,restore:true,revision}),/second file/); }
  finally { fault.mock.restore(); }
  assert.equal(await fs.readFile(a,"utf8"),"edited A");
  assert.equal(await fs.readFile(b,"utf8"),"edited B");
  assert.deepEqual((await fs.readdir(workspace)).sort(),["a","b"]);
  assert.equal((await api.previewRestart(context)).revision,revision);
});
