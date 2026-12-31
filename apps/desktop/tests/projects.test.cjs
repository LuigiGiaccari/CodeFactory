const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {createProject, projectById, extendProject, selectedFolders, availableFolder,
  workspaceIdentity, projectHome, projectSessions, searchProjectSessions, filedProjectHistory, reconnectProjectFolder,
  removeProjectFolder,undoProjectFolderRemoval} = require("../projects.cjs");

test("projects own their chat history across folders, including folders shared with other projects", async t => {
  const {createEngine} = await import("../../../packages/engine/index.js");
  const {listSessions,searchSessions,organizeSession} = await import("../../../packages/engine/sessions.js");
  const {worktreeActions} = await import("../../../packages/engine/worktrees.js");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-projects-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const shared = path.join(tmp,"shared"), other = path.join(tmp,"other"), globalHome = path.join(tmp,"data");
  await Promise.all([fs.mkdir(shared),fs.mkdir(other)]);
  const roots = await selectedFolders([shared,shared,other]);
  const research = createProject("Research",roots);
  const review = extendProject(createProject(" Review ",[roots[0]]),roots);
  assert.equal(review.name,"Review");
  assert.deepEqual(review.folders,roots);
  assert.equal(projectById({projects:[research,review]},review.id),review);
  assert.notEqual(workspaceIdentity(research,shared),workspaceIdentity(review,shared));
  assert.equal(workspaceIdentity(undefined,shared),shared);

  const profilePath = path.join(tmp,"profile.json"), transcript = path.join(tmp,"chat.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:8080/v1"},
    models:[{id:"sample"}],defaultProfile:"standard",profiles:[{id:"standard",pool:["sample"],rules:[]}]}));
  const engineFor = project => createEngine({profilePath,home:projectHome(globalHome,project),preferencesHome:globalHome});
  const [outside,first,second] = await Promise.all([undefined,research,review].map(engineFor));
  const permissions={read:true,edit:true,commands:false,mcp:false,web:false,conversations:false};
  await outside.setActPermissions({workspace:shared,scope:"defaults",permissions});
  await outside.setModelFavorite({workspace:shared,id:"sample",favorite:true});
  await first.addMemory({workspace:shared,scope:"user",text:"A personal note"});
  async function add(engine,workspace,title) {
    await fs.writeFile(transcript,JSON.stringify({title,messages:[{role:"user",content:title}]}));
    return engine.importConversation({workspace,file:transcript});
  }
  const standalone = await add(outside,shared,"Standalone");
  const imported = await add(first,shared,"Research in shared");
  await add(first,other,"Research in other");
  await add(second,shared,"Review in shared");
  assert.deepEqual(await first.favoriteModels({workspace:other}),["sample"]);
  assert.equal((await second.listMemory({workspace:other,scope:"user"}))[0].text,"A personal note");
  assert.deepEqual((await first.actPermissions({workspace:shared,sessionId:imported.sessionId})).current,permissions);
  const home = projectHome(globalHome,research);
  await organizeSession(home,shared,{sessionId:imported.sessionId,action:"pin"});
  const rows = await projectSessions(research,home,listSessions,worktreeActions({home}).worktrees);
  assert.equal(rows[0].sessionId,imported.sessionId);
  assert.equal(rows[0].pinned,true);
  assert.deepEqual(new Map(rows.map(row=>[row.title,row.folder])),new Map([
    ["Research in shared",roots[0]],["Research in other",roots[1]]]));
  const signal = new AbortController().signal;
  const search = query => searchProjectSessions(research,home,query,signal,searchSessions,worktreeActions({home}).worktrees);
  const found = await search("in");
  assert.equal(found.truncated,false);
  assert.deepEqual(found.rows.map(row=>[row.folder,row.snippet.match,row.index]),[
    [roots[0],"in",undefined],[roots[0],"in",0],[roots[1],"in",undefined],[roots[1],"in",0]
  ]);
  assert.deepEqual((await search("Review")).rows,[]);
  assert.deepEqual((await second.sessions(shared)).map(row=>row.title),["Review in shared"]);
  assert.deepEqual((await outside.sessions(shared)).map(row=>row.sessionId),[standalone.sessionId]);
  assert.equal((await (await engineFor(research)).sessions(shared))[0].sessionId,imported.sessionId);
  await fs.rmdir(shared);
  const offline = await search("Research");
  assert.deepEqual(offline.missing,[roots[0]]);
  assert.deepEqual([...new Set(offline.rows.map(row=>row.folder))],[roots[1]]);
  assert.equal(await availableFolder(research),roots[1]);
  await assert.rejects(availableFolder(research,roots[0]),/unavailable/);
  assert.deepEqual((await projectSessions(research,home,listSessions,worktreeActions({home}).worktrees)).map(row=>row.title),
    ["Research in other"]);
  const moved = path.join(tmp,"moved");
  await fs.mkdir(moved);
  const [replacement] = await selectedFolders([moved]);
  const reconnected = reconnectProjectFolder(research,roots[0],replacement);
  const {setWorkspaceStorageAliases} = await import("../../../packages/engine/workspace-storage.js");
  setWorkspaceStorageAliases(home,reconnected.folderIdentities);
  assert.equal(workspaceIdentity(reconnected,replacement),workspaceIdentity(research,roots[0]));
  const detached = removeProjectFolder(reconnected,replacement);
  assert.equal(detached.lastFolder,roots[1]);
  assert.deepEqual(detached.folders,[roots[1]]);
  assert.throws(()=>undoProjectFolderRemoval(detached,"stale"),/changed/);
  const restored = undoProjectFolderRemoval(detached,detached.removedFolder.token);
  assert.deepEqual(restored.folders,reconnected.folders);
  assert.equal(workspaceIdentity(restored,replacement),workspaceIdentity(research,roots[0]));
  const addedAgain = extendProject(detached,[replacement]);
  assert.equal(addedAgain.removedFolder,undefined);
  assert.equal(workspaceIdentity(addedAgain,replacement),workspaceIdentity(research,roots[0]));
  assert.deepEqual((await (await engineFor(reconnected)).sessions(replacement)).map(row=>row.sessionId),[imported.sessionId]);
  assert.throws(()=>reconnectProjectFolder(research,roots[0],roots[1]),/already in this project/);
  await fs.mkdir(shared);
  const extended = extendProject(reconnected,[roots[0]]);
  setWorkspaceStorageAliases(home,extended.folderIdentities);
  assert.notEqual(workspaceIdentity(extended,replacement),workspaceIdentity(extended,roots[0]));
  assert.deepEqual(await first.sessions(shared),[]);
  assert.deepEqual((await second.sessions(shared)).map(row=>row.title),["Review in shared"]);
  assert.deepEqual((await first.sessions(replacement)).map(row=>row.title),["Research in shared"]);
  // Registrations created before folder reconnection used just the source path.
  const task = await fs.mkdtemp(path.join(tmp,"task-"));
  const treeId = require("node:crypto").randomUUID();
  const taskSession = await add(first,task,"Task conversation");
  await fs.mkdir(path.join(home,"task-worktrees"),{recursive:true});
  await fs.writeFile(path.join(home,"task-worktrees",treeId+".json"),
    JSON.stringify({id:treeId,path:task,workspace:task,sourceWorkspace:roots[0]}));
  const afterMove = await projectSessions(extended,home,listSessions,worktreeActions({home}).worktrees);
  assert.deepEqual(afterMove.filter(row=>row.sessionId===taskSession.sessionId).map(row=>[row.folder,row.treeId]),[[replacement,treeId]]);
  const movedHit = await searchProjectSessions(extended,home,"Task conversation",signal,searchSessions,worktreeActions({home}).worktrees);
  assert.deepEqual(movedHit.rows.filter(row=>row.index===0).map(row=>[row.folder,row.treeId]),[[replacement,treeId]]);
  const visited = [];
  const scoped = scope => searchProjectSessions(extended,home,"Task",signal,async (...args) => {
    visited.push(args[1]);
    return searchSessions(...args);
  },worktreeActions({home}).worktrees,scope);
  assert.ok((await scoped({folder:replacement,treeId})).rows.length);
  assert.deepEqual(visited,[task]);
  await assert.rejects(scoped({folder:roots[0],treeId}),/unavailable/);
  await assert.rejects(scoped({folder:task}),/unavailable/);
  assert.deepEqual(visited,[task]);
});

test("all words can span a reply, but Same row retains only a single rendered table record", async t => {
  const {insertImportedSession,searchSessions}=await import("../../../packages/engine/sessions.js");
  const {replySearchBlocks}=require("../../editor/media/transcript.js");
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-rows-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,"home"), workspace=path.join(tmp,"project");
  await fs.mkdir(workspace);
  const content=["| Sensor | Name | Location |","| --- | --- | --- |",
    "| **170** | _West_ | Pier 8 |","| 1700 | West West | Pier 3 |"].join("\n");
  await insertImportedSession(home,workspace,"import",{title:"Readings",ledger:[],
    messages:[{role:"user",content:"Check 170 at Pier 3"},{role:"assistant",content}]});
  const find=async(query,sameRow)=>(await searchSessions(home,workspace,query,undefined,
    {replyBlocks:replySearchBlocks,wholeWord:true,allWords:true,sameRow})).groups;
  const alternatives=await find('"170" OR "1700" OR "999"',true);
  assert.deepEqual(alternatives[0].matches[0].snippet.rowKeys,["170","1700"]);
  assert.equal(alternatives[0].matches[0].snippet.occurrences,2);
  assert.deepEqual(await find('"17" OR "999"',true),[]);
  const [results]=await find("170 Pier 3",false);
  assert.equal(results.matches.length,2);
  assert.equal(results.matches.find(hit=>hit.index===1).snippet.splitRows,true);
  assert.deepEqual(await find("170 Pier 3",true),[]);
  const loose=await searchSessions(home,workspace,"170 Pier 3",undefined,
    {replyBlocks:replySearchBlocks,wholeWord:true,allWords:true,sameRow:true});
  assert.equal(loose.outsideTables,1);
  const [hit]=(await find("West Pier 8",true))[0].matches;
  assert.equal(hit.index,1);
  assert.match(hit.snippet.prefix+hit.snippet.match+hit.snippet.suffix,/^Name: West · Location: Pier 8 · Sensor: 170$/);
  const strict=await searchSessions(home,workspace,"1700",undefined,{replyBlocks:replySearchBlocks});
  const snippet=strict.groups[0].matches[0].snippet;
  assert.equal(snippet.prefix,"Sensor: ");
  assert.doesNotMatch(snippet.suffix,/Pier 8/);
  assert.equal((await find("West Pier",true))[0].matches[0].snippet.occurrences,2);
  const bound=await find('West "Pier 3"',true);
  assert.equal(bound[0].matches.length,1);
  assert.match(bound[0].matches[0].snippet.suffix,/Pier 3/);
  const turn=async query=>(await searchSessions(home,workspace,query,undefined,
    {replyBlocks:replySearchBlocks,matchIn:"turn"})).groups[0]?.matches[0].snippet;
  const exact=await turn("Pier 3");
  assert.equal(exact.exactPhrase,true);
  assert.equal(exact.exchange[1].field,"Row 2 · Location");
  assert.equal(exact.exchange[1].match,"Pier 3");
  const across=await turn("West 170");
  assert.equal(across.exchange[1].field,"Row 1 · Name");
  assert.equal(across.exchange[1].cells?.[0].field,"Row 1 · Sensor");
  assert.equal(await turn("Pier 3 or 9"),undefined);
  assert.equal((await turn('"Pier 3" OR "Pier 9"')).match,"Pier 3");
});

test("filing a chat under another project preserves its owner in the destination list and search", async t => {
  const {insertImportedSession,listSessions,organizeSession,searchSessions} = await import("../../../packages/engine/sessions.js");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-filing-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const folder = path.join(tmp,"shared"), home = path.join(tmp,"data");
  await fs.mkdir(folder);
  const owner = createProject("Research",[folder]), destination = createProject("Delivery",[folder]);
  // The same deterministic import ID can occur in two projects using the same folder.
  const record = {title:"Benchmark discussion",messages:[{role:"user",content:"Measure throughput"}],ledger:[]};
  const ownerHome = projectHome(home,owner);
  const {sessionId} = await insertImportedSession(ownerHome,folder,"import",record);
  await insertImportedSession(projectHome(home,destination),folder,"import",record);
  const filter=async(query,options)=>(await searchSessions(ownerHome,folder,query,undefined,options)).groups;
  assert.equal((await filter("discussion Benchmark")).length,0);
  assert.equal((await filter("discussion Benchmark",{titleWords:true}))[0].sessionId,sessionId);
  assert.equal((await filter("discussion bench",{titleWords:true,matchCase:true})).length,0);
  assert.equal((await filter("discussion bench",{titleWords:true,wholeWord:true})).length,0);
  assert.equal((await filter("through")).length,1);
  assert.equal((await filter("through",{wholeWord:true})).length,0);
  assert.equal((await filter("measure",{matchCase:true})).length,0);
  assert.equal((await filter("Measure",{matchCase:true,wholeWord:true})).length,1);
  await organizeSession(ownerHome,folder,{sessionId,action:"moveProject",destinationProjectId:destination.id});
  const locations = [{folder,workspace:folder,physical:folder}];
  const groups = await Promise.all([owner,destination].map(async project=>{
    const root = projectHome(home,project);
    const sessions = await projectSessions(project,root,listSessions,undefined,locations);
    return {id:project.id,home:root,locations,sessions,missing:[]};
  }));
  const target = filedProjectHistory(groups,destination.id);
  assert.deepEqual(new Set(target.sessions.map(row=>row.projectId)),new Set([owner.id,destination.id]));
  const search = (project,catalog)=>searchProjectSessions(project,projectHome(home,project),"throughput",new AbortController().signal,
    searchSessions,undefined,undefined,undefined,catalog);
  const result = await search(destination,target);
  assert.deepEqual(result.rows.map(row=>[row.projectId,row.sessionId]),[[owner.id,sessionId],[destination.id,sessionId]]);
  assert.equal(result.locations.length,1);
  const source = filedProjectHistory(groups,owner.id);
  assert.deepEqual(source.sessions,[]);
  assert.deepEqual((await search(owner,source)).rows,[]);
  await organizeSession(ownerHome,folder,{sessionId,action:"archive"});
  groups[0].sessions[0].archived=true;
  const archive=async project=>searchProjectSessions(project,projectHome(home,project),"throughput Measure",
    new AbortController().signal,searchSessions,undefined,{folder},undefined,filedProjectHistory(groups,project.id,true),
    {archivedOnly:true,wholeWord:true,allWords:true});
  assert.deepEqual((await archive(owner)).rows,[]);
  assert.deepEqual((await archive(destination)).rows.map(row=>[row.projectId,row.index]),[[owner.id,0]]);
});
