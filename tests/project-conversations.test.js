import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { createProjectConversation } from "../packages/engine/project-context.js";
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
});
