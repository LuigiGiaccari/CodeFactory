import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { createProjectConversation, projectContext } from "../packages/engine/project-context.js";
import { setWorkspaceStorageAliases } from "../packages/engine/workspace-storage.js";
import { acknowledgeAttention, listSessions, preferenceStem, readManifest, withSession } from "../packages/engine/sessions.js";
import projects from "../apps/desktop/projects.cjs";

test("selected repositories survive resume with scoped guidance, read approvals and versioned review", async t => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-chat-")));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"primary"), library = path.join(tmp,"library"), home = path.join(tmp,"history");
  await Promise.all([fs.mkdir(workspace),fs.mkdir(path.join(library,"src"),{recursive:true})]);
  await fs.writeFile(path.join(library,"src","README.md"),"library marker");
  await fs.writeFile(path.join(library,"src","AGENTS.md"),"Use library conventions.");
  const profilePath = path.join(tmp,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const sessionId = await createProjectConversation({home,preferencesHome:home,workspace,folders:[library]});
  const choice = {workspace,sessionId};
  const approvals = [], requests = [];
  function call(id,name,args) { return {id,type:"function",function:{name,arguments:JSON.stringify(args)}}; }
  t.mock.method(globalThis,"fetch",async (_,options) => {
    const body = JSON.parse(options.body), pass = requests.push(body);
    const name = "repo1 (library)";
    const response = pass === 1 ? {tool_calls:[
      call("search","project_search",{repository:name,query:"library marker",folder:"src"}),
      call("read","project_read",{repository:name,path:"src/README.md"}),
      call("escape","project_read",{repository:name,path:"../outside"}),
      call("foreign","project_read",{repository:"unselected",path:"private.txt"}),
    ]} : {content:"Done."};
    return Response.json({choices:[{message:response}],usage:{prompt_tokens:2,completion_tokens:2}});
  });
  const engine = await createEngine({profilePath,home});
  const permissions={read:false,edit:false,commands:false,mcp:false,web:false};
  await engine.setActPermissions({...choice,scope:"conversation",permissions});
  await engine.run({...choice,prompt:"Compare the library",approveRead:async entry => { approvals.push(entry); return true; }});
  const results = requests[1].messages.filter(message => message.role === "tool").map(message => message.content);
  assert.match(results[0],/src\/README.md/);
  assert.match(results[1],/library marker[\s\S]*Use library conventions/);
  assert.match(results[2],/Tool failed/);
  assert.match(results[3],/Tool failed/);
  assert(approvals.every(entry=>entry.workspace === library));
  assert.equal(approvals.length,3);
  const resumed = await createEngine({profilePath,home});
  assert.deepEqual((await resumed.sessionState(choice)).projectRoots,[library]);
  assert.equal((await readManifest(home,workspace,sessionId)).title,"Compare the library");
  const entries = () => listSessions(home,workspace,undefined,true);
  const [first] = await entries();
  assert.equal(first.outcome,"complete");
  assert.equal(first.reviewed,false);
  await acknowledgeAttention(home,workspace,first);
  assert.equal((await entries())[0].reviewed,true);
  const undoFirst = () => acknowledgeAttention(home,workspace,{...first,action:"returnToReview"});
  await undoFirst();
  assert.equal((await entries())[0].reviewed,false);
  await acknowledgeAttention(home,workspace,first);
  await resumed.suggestPrompt({...choice,draft:"Check the library"});
  const [afterSuggestion] = await entries();
  assert.equal(afterSuggestion.reviewed,true,"A metered suggestion reopened a reviewed result");
  await resumed.setMode({...choice,mode:"ask"});
  await acknowledgeAttention(home,workspace,first);
  assert.equal((await entries())[0].reviewed,true);
  await resumed.run({...choice,prompt:"Summarize"});
  const [newer] = await entries();
  assert.equal(newer.reviewed,false);
  await assert.rejects(acknowledgeAttention(home,workspace,first),/changed/);
  await acknowledgeAttention(home,workspace,newer);
  await assert.rejects(undoFirst(),/changed/);
  assert.equal((await entries())[0].reviewed,true,"A stale Undo must not change the new result");
  await resumed.run({workspace,prompt:"Independent session"});
  assert(!requests.at(-1).tools.some(tool => tool.function.name.startsWith("project_")));
  const point = (await resumed.restartPoints({...choice,includeIndices:true})).find(item=>item.turn===2);
  const fork = await resumed.restart({...choice,turn:2});
  const state = await resumed.sessionState({workspace,sessionId:fork.sessionId});
  assert.deepEqual(state.projectRoots,[library]);
  assert.deepEqual(state.forkedFrom,{sessionId,turn:2,index:point.index});
});

test("project defaults share notes across primary folders, freeze saved roots, and isolate standalone chats", async t => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-defaults-")));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(temp,"settings"), a = path.join(temp,"a"), b = path.join(temp,"b");
  await Promise.all([fs.mkdir(a),fs.mkdir(b)]);
  const profilePath = path.join(temp,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const requests = [];
  t.mock.method(globalThis,"fetch",async (_,options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({choices:[{message:{content:"Done"}}],usage:{prompt_tokens:2,completion_tokens:2}});
  });
  const settings = {profilePath,preferencesHome:home,home:path.join(home,"project-one"),projectMemory:true};
  const project = await createEngine({...settings,defaultProjectRoots:async root => [root===a ? b : a]});
  const {draftSessionId} = await project.setActPermissions({workspace:b,scope:"conversation",draftMode:"ask",
    permissions:(await project.actPermissions({workspace:b})).current});
  const draft = await project.setMode({workspace:b,sessionId:draftSessionId,mode:"act"});
  assert.deepEqual(draft.projectRoots,[a]);
  assert.equal((await readManifest(settings.home,b,draftSessionId)).projectRoots,undefined);
  await project.addMemory({workspace:a,scope:"project",text:"The spindle tolerance is 11 mm."});
  assert.equal(await project.memoryFilePath({workspace:b,scope:"project"}),
    await fs.realpath(path.join(settings.home,"memory","project.md")));
  assert.notEqual(await project.memoryFilePath({workspace:a,scope:"workspace"}),await project.memoryFilePath({workspace:b,scope:"workspace"}));
  assert.deepEqual((await project.listMemory({workspace:b})).map(note=>note.scope),["project"]);
  const first = await project.run({workspace:b,prompt:"Report the tolerance."});
  const body = () => requests.at(-1);
  assert.match(JSON.stringify(body().messages),/spindle tolerance/);
  assert.ok(body().tools.some(tool=>tool.function.name==="project_read"));
  assert.deepEqual((await project.sessionState({workspace:b,sessionId:first.sessionId})).projectRoots,[a]);
  const reopened = await createEngine({...settings,defaultProjectRoots:async () => []});
  await reopened.run({workspace:b,sessionId:first.sessionId,prompt:"Review again."});
  assert.ok(body().tools.some(tool=>tool.function.name==="project_read"));
  for (const options of [{...settings,home:path.join(home,"project-two")},{profilePath,home}]) {
    const independent = await createEngine(options);
    assert.deepEqual(await independent.listMemory({workspace:b}),[]);
    await independent.run({workspace:b,prompt:"Report the tolerance."});
    assert.doesNotMatch(JSON.stringify(body().messages),/spindle tolerance/);
    assert.ok(!body().tools.some(tool=>tool.function.name==="project_read"));
  }
});

test("legacy reviews survive metadata saves and later results stay distinct when the clock repeats or moves back", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-version-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home = path.join(tmp,"private"), workspace = path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const instant = Date.UTC(2030,0,1);
  t.mock.timers.enable({apis:["Date"],now:instant});
  const id = await withSession(home,workspace,undefined,async (session,_root,save) => {
    session.messages.push({role:"user",content:"Review this"},{role:"assistant",content:"First result"});
    session.outcome="complete";
    await save();
    return session.sessionId;
  });
  const stem = await preferenceStem(home,workspace,id);
  const legacy = await readManifest(home,workspace,id);
  delete legacy.attentionAt;
  await fs.writeFile(stem+".json",JSON.stringify(legacy));
  await fs.writeFile(stem+".reviewed",legacy.updatedAt);
  const review = async () => (await listSessions(home,workspace,undefined,true))[0];
  await withSession(home,workspace,id,async (session,_root,save) => { session.mode="plan"; await save(); });
  let current = await review();
  assert.equal(current.reviewed,true);
  assert.equal(current.updatedAt,legacy.updatedAt);
  for (const now of [instant,instant-5000]) {
    t.mock.timers.setTime(now);
    await withSession(home,workspace,id,async (session,_root,save) => {
      session.messages.push({role:"user",content:"Continue"},{role:"assistant",content:"Next result"});
      await save();
    });
    const next = await review();
    assert.ok(next.updatedAt > current.updatedAt);
    assert.equal(next.reviewed,false);
    assert.equal((await listSessions(home,workspace))[0].updatedAt,new Date(now).toISOString());
    await assert.rejects(acknowledgeAttention(home,workspace,current),/changed/);
    await acknowledgeAttention(home,workspace,next);
    current=next;
  }
});

test("a delayed review from another window cannot overwrite acknowledgement of a newer result", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-overlap-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,"private"), workspace=path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const answer = id => withSession(home,workspace,id,async (session,_root,save) => {
    session.messages.push({role:"user",content:"Continue"},{role:"assistant",content:"Done"});
    session.outcome="complete";
    await save();
    return session.sessionId;
  });
  const id=await answer(), marker=(await preferenceStem(home,workspace,id))+".reviewed";
  const review = async () => acknowledgeAttention(home,workspace,(await listSessions(home,workspace,undefined,true))[0]);
  const pending=Promise.withResolvers(), release=Promise.withResolvers(), queued=Promise.withResolvers();
  const rename=fs.rename, open=fs.open;
  let delayed=false;
  t.mock.method(fs,"rename",async (from,to) => {
    if (to===marker && !delayed) {
      delayed=true;
      pending.resolve();
      await release.promise;
    }
    return rename(from,to);
  });
  t.mock.method(fs,"open",async (file,...options) => {
    try { return await open(file,...options); }
    catch (error) { if (file===marker+".lock" && error.code==="EEXIST") queued.resolve(); throw error; }
  });
  const earlier=review();
  let later;
  try {
    await pending.promise;
    await answer(id);
    later=review();
    await Promise.race([later,queued.promise]);
  } finally { release.resolve(); }
  await Promise.all([earlier,later]);
  assert.equal((await listSessions(home,workspace,undefined,true))[0].reviewed,true);
});

test("reconnecting a project folder preserves the selected repository when another folder takes its old path", async t => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-reconnect-")));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(tmp,"state"), primary = path.join(tmp,"primary"), library = path.join(tmp,"library");
  const moved = path.join(tmp,"library-moved"), project = projects.createProject("Sources",[primary,library]);
  await Promise.all([fs.mkdir(primary),fs.mkdir(library)]);
  await fs.writeFile(path.join(library,"version.txt"),"original library");
  const start = () => createProjectConversation({home,preferencesHome:home,workspace:primary,folders:[library]});
  const first = await start();
  await fs.rename(library,moved);
  const reconnected = projects.reconnectProjectFolder(project,library,moved);
  await fs.mkdir(library);
  await fs.writeFile(path.join(library,"version.txt"),"another library");
  const extended = projects.extendProject(reconnected,[library]);
  setWorkspaceStorageAliases(home,extended.folderIdentities);
  t.after(() => setWorkspaceStorageAliases(home));
  const second = await start();
  async function read(id) {
    const manifest = await readManifest(home,primary,id);
    const context = projectContext(manifest.projectRoots,home,home);
    const repository = context.tools[0].function.parameters.properties.repository.enum[0];
    return (await context.invoke({name:"project_read",arguments:JSON.stringify({repository,path:"version.txt"})},{})).content;
  }
  assert.match(await read(first),/original library/);
  assert.match(await read(second),/another library/);
});
