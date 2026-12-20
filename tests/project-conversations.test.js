import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { createProjectConversation, projectContext } from "../packages/engine/project-context.js";
import { setWorkspaceStorageAliases } from "../packages/engine/workspace-storage.js";
import { acknowledgeAttention, listSessions, readManifest } from "../packages/engine/sessions.js";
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
  assert.equal(projects.attentionItems([first],[])[0].status,"Ready for review");
  await acknowledgeAttention(home,workspace,first);
  assert.deepEqual(projects.attentionItems(await entries(),[]),[]);
  await resumed.run({...choice,prompt:"Summarize"});
  const [newer] = await entries();
  assert.equal(newer.reviewed,false);
  await assert.rejects(acknowledgeAttention(home,workspace,first),/changed/);
  const live = {sessionId,title:"Compare the library",status:"Approval needed",updatedAt:newer.updatedAt};
  assert.deepEqual(projects.attentionItems([newer],[live]),[live]);
  await resumed.run({workspace,prompt:"Independent session"});
  assert(!requests.at(-1).tools.some(tool => tool.function.name.startsWith("project_")));
  const point = (await resumed.restartPoints({...choice,includeIndices:true})).find(item=>item.turn===2);
  const fork = await resumed.restart({...choice,turn:2});
  const state = await resumed.sessionState({workspace,sessionId:fork.sessionId});
  assert.deepEqual(state.projectRoots,[library]);
  assert.deepEqual(state.forkedFrom,{sessionId,turn:2,index:point.index});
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
