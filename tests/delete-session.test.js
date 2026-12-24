import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deleteSession, insertImportedSession, listSessions, organizeSession, preferenceStem, readSession,
  searchSessions, withSession } from "../packages/engine/sessions.js";

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-delete-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,"home"), workspace=path.join(tmp,"project"), other=path.join(tmp,"other");
  await Promise.all([fs.mkdir(workspace),fs.mkdir(other)]);
  const record={title:"Imported",messages:Array.from({length:260},(_,i)=>({role:"user",content:"Message "+i})),ledger:[]};
  const add=(root=workspace,key="import")=>insertImportedSession(home,root,key,record);
  const {sessionId}=await add();
  const stem=await preferenceStem(home,workspace,sessionId);
  const folder=kind=>path.join(home,kind,path.basename(path.dirname(stem)),sessionId);
  return {home,workspace,other,record,add,sessionId,stem,folder};
}

test("archive and restore preserve the transcript and its pin within the original workspace",async t=>{
  const {home,workspace,other,add,sessionId}=await fixture(t);
  await add(other);
  const original=await readSession(home,workspace,sessionId);
  const organize=action=>organizeSession(home,workspace,{sessionId,action});
  await organize("pin");
  await organize("archive");
  assert.deepEqual(await listSessions(home,workspace),[]);
  assert.deepEqual((await searchSessions(home,workspace,"Imported")).groups,[]);
  assert.equal((await listSessions(home,other))[0].sessionId,sessionId);
  const [archived]=await listSessions(home,workspace,undefined,true,undefined,{includeArchived:true});
  assert.equal(archived.archived,true);
  assert.equal(archived.pinned,true);
  await organize("restore");
  assert.deepEqual(await readSession(home,workspace,sessionId),original);
  assert.equal((await listSessions(home,workspace))[0].pinned,true);
});

for (const archivedOnly of [false,true]) test(`subsequent search pages refresh archive membership, titles and pins (archivedOnly=${archivedOnly})`,async t=>{
  const {home,workspace,sessionId,add}=await fixture(t);
  const second=await add(workspace,"other chat");
  if (archivedOnly) {
    for (const id of [sessionId,second.sessionId]) await organizeSession(home,workspace,{sessionId:id,action:"archive"});
  }
  const first=await searchSessions(home,workspace,"Message",undefined,{paged:true,archivedOnly});
  const removed=first.groups[0].sessionId;
  const retained=removed===sessionId ? second.sessionId : sessionId;
  assert.equal(first.groups[0].matches.length,60);
  await organizeSession(home,workspace,{sessionId:removed,action:archivedOnly?"restore":"archive"});
  await organizeSession(home,workspace,{sessionId:retained,action:"rename",title:"Message collection"});
  await organizeSession(home,workspace,{sessionId:retained,action:"pin"});
  const more=await searchSessions(home,workspace,"Message",undefined,{paged:true,archivedOnly,cursor:first.nextCursor});
  assert.deepEqual(more.groups.map(group=>group.sessionId),[retained]);
  const [group]=more.groups;
  assert.equal(group.title,"Message collection");
  assert.equal(group.titleMatch.match,"Message");
  assert.equal(group.pinned,true);
  assert.equal(group.matches[0].index,259);
  assert.equal(group.matches.length,59);
});

test("queue searches apply session membership before the page limit and across continuations",async t=>{
  const {home,workspace,sessionId,add}=await fixture(t);
  await add(workspace,"other chat");
  const pages=cursor=>searchSessions(home,workspace,"Message",undefined,{paged:true,cursor,includeSession:row=>row.sessionId===sessionId});
  const indices=[];
  let page;
  do {
    page=await pages(page?.nextCursor);
    assert.deepEqual(page.groups.map(row=>row.sessionId),[sessionId]);
    indices.push(...page.groups[0].matches.map(hit=>hit.index));
  } while (page.nextCursor);
  assert.deepEqual(indices,Array.from({length:260},(_,i)=>259-i));
});

test("filing survives a journal save and remains scoped to the original conversation",async t=>{
  const {home,workspace,other,add,sessionId}=await fixture(t);
  await add(other);
  const organize = options=>organizeSession(home,workspace,{sessionId,...options});
  const row = async ()=>(await listSessions(home,workspace))[0];
  const project = randomUUID();
  await organize({action:"moveProject",destinationProjectId:project});
  await organize({action:"moveSection",section:"  Later  "});
  await withSession(home,workspace,sessionId,async (_session,_root,save)=>save());
  assert.equal((await row()).section,"Later");
  assert.equal((await row()).sidebarProjectId,project);
  const search = includeSession=>searchSessions(home,workspace,"Message",undefined,{includeSession});
  const [hit] = (await search(row=>row.sidebarProjectId === project)).groups;
  assert.equal(hit.section,"Later");
  assert.deepEqual((await search(row=>row.sidebarProjectId !== project)).groups,[]);
  assert.equal((await listSessions(home,other))[0].sidebarProjectId,undefined);
  await organize({action:"moveProject",destinationProjectId:null});
  assert.equal((await row()).sidebarProjectId,null);
  assert.equal((await row()).section,undefined);
  await assert.rejects(organize({action:"moveProject",destinationProjectId:"bad"}),/project/);
  await assert.rejects(organize({action:"moveSection",section:"two\nlines"}),/section name/);
});

test("deletion removes only this workspace's conversation records, including deterministic import preferences",async t=>{
  const {home,workspace,other,record,add,sessionId,stem,folder}=await fixture(t);
  await assert.rejects(deleteSession(home,other,sessionId),/not found/i);
  await assert.rejects(deleteSession(home,workspace,"../"+sessionId),/valid session ID/);
  assert.equal((await add(other)).sessionId,sessionId);
  const {sessionId:retained}=await add(workspace,"retained");
  await fs.writeFile(path.join(workspace,"work.txt"),"preserve");
  for (const suffix of ["title","pin","archived","reviewed","sidebar","followup","followup-1","issue-reporting","schedule"])
    await fs.writeFile(stem+"."+suffix,"old");
  for (const kind of ["plans","mail"]) {
    await fs.mkdir(folder(kind),{recursive:true});
    await fs.writeFile(path.join(folder(kind),"record"),"old");
  }
  await deleteSession(home,workspace,sessionId);
  await assert.rejects(readSession(home,workspace,sessionId),/not found in this workspace/);
  assert.deepEqual((await listSessions(home,workspace)).map(row=>row.sessionId),[retained]);
  assert.deepEqual((await readSession(home,other,sessionId)).messages,record.messages);
  assert.deepEqual((await readSession(home,workspace,retained)).messages,record.messages);
  assert.equal(await fs.readFile(path.join(workspace,"work.txt"),"utf8"),"preserve");
  assert.equal((await fs.readdir(path.dirname(stem))).some(name=>name.startsWith(sessionId)),false);
  for (const kind of ["plans","mail"]) await assert.rejects(fs.access(folder(kind)),{code:"ENOENT"});
  assert.equal((await add()).imported,true);
  assert.equal((await listSessions(home,workspace)).find(row=>row.sessionId===sessionId).title,"Imported");
});

test("a writer or live job prevents deletion; completed job logs leave with their chat",async t=>{
  const {home,workspace,sessionId,folder}=await fixture(t);
  await withSession(home,workspace,sessionId,()=>assert.rejects(deleteSession(home,workspace,sessionId),/edited by another client/));
  const id=randomUUID(), job=path.join(folder("jobs"),id), now=new Date().toISOString();
  await fs.mkdir(job,{recursive:true});
  await fs.writeFile(path.join(job,"request.json"),JSON.stringify({id,command:"test",args:[],startedAt:now}));
  await assert.rejects(deleteSession(home,workspace,sessionId),/background jobs/);
  assert.equal((await readSession(home,workspace,sessionId)).sessionId,sessionId);
  await fs.writeFile(path.join(job,"state.json"),JSON.stringify({state:"succeeded",updatedAt:now,exitCode:0}));
  await deleteSession(home,workspace,sessionId);
  await assert.rejects(fs.access(folder("jobs")),{code:"ENOENT"});
});

test("deletion refuses a private directory redirected into workspace files",async t=>{
  const {home,workspace,sessionId,folder}=await fixture(t);
  const plan=folder("plans");
  await fs.mkdir(path.dirname(plan),{recursive:true});
  await fs.writeFile(path.join(workspace,"PLAN.md"),"Workspace plan");
  await fs.symlink(workspace,plan,process.platform==="win32" ? "junction" : "dir");
  await assert.rejects(deleteSession(home,workspace,sessionId),/outside this workspace|redirected directory/);
  assert.equal((await readSession(home,workspace,sessionId)).sessionId,sessionId);
  assert.equal(await fs.readFile(path.join(workspace,"PLAN.md"),"utf8"),"Workspace plan");
});

test("deleting during list or search skips the vanished journal",async t=>{
  const {home,workspace,sessionId,stem,add}=await fixture(t);
  const {sessionId:retained}=await add(workspace,"retained");
  const originalOpen=fs.open, originalRead=fs.readFile;
  const open=t.mock.method(fs,"open",async(file,flags,...rest)=>{
    if (file===stem+".json" && flags==="r") {
      open.mock.restore();
      await deleteSession(home,workspace,sessionId);
    }
    return originalOpen(file,flags,...rest);
  });
  assert.deepEqual((await listSessions(home,workspace)).map(row=>row.sessionId),[retained]);
  await add();
  const read=t.mock.method(fs,"readFile",async(file,...rest)=>{
    if (file===stem+".json") {
      read.mock.restore();
      await deleteSession(home,workspace,sessionId);
    }
    return originalRead(file,...rest);
  });
  assert.deepEqual((await searchSessions(home,workspace,"Imported")).groups.map(row=>row.sessionId),[retained]);
});

test("an interrupted delete restores staged records; a concurrent rename cannot restore an orphaned title",async t=>{
  const {home,workspace,sessionId,stem,folder}=await fixture(t);
  await organizeSession(home,workspace,{sessionId,action:"rename",title:"Keep this title"});
  await fs.mkdir(folder("plans"),{recursive:true});
  await fs.writeFile(path.join(folder("plans"),"PLAN.md"),"Keep this plan");
  const rename=fs.rename;
  const fault=t.mock.method(fs,"rename",async(from,to)=>{
    if (from===stem+".json") throw Error("Injected manifest move failure");
    return rename(from,to);
  });
  await assert.rejects(deleteSession(home,workspace,sessionId),/Injected/);
  fault.mock.restore();
  assert.equal((await listSessions(home,workspace))[0].title,"Keep this title");
  assert.equal(await fs.readFile(path.join(folder("plans"),"PLAN.md"),"utf8"),"Keep this plan");

  const moving=Promise.withResolvers(), resume=Promise.withResolvers();
  t.mock.method(fs,"rename",async(from,to)=>{
    if (from===stem+".json") { moving.resolve(); await resume.promise; }
    return rename(from,to);
  });
  const deleting=deleteSession(home,workspace,sessionId);
  await moving.promise;
  const renaming=assert.rejects(organizeSession(home,workspace,{sessionId,action:"rename",title:"Late title"}),/not found/i);
  resume.resolve();
  await Promise.all([deleting,renaming]);
  await assert.rejects(fs.access(stem+".title"),{code:"ENOENT"});
});
