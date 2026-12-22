import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {createEngine} from "../packages/engine/index.js";
import {resumableFailureIndex} from "../packages/engine/modes.js";

test("continue from saved progress uses the selected route once and rejects a stale checkpoint", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-continue-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(dir,"repo"), home = path.join(dir,"home"), profilePath = path.join(dir,"profile.json");
  await fs.mkdir(workspace);
  const models = [{id:"pinned",contextWindow:32000},{id:"alternate",contextWindow:32000}];
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},models,
    defaultProfile:"default",profiles:[{id:"default",pool:["alternate","pinned"],rules:[]}]}));
  const engine = await createEngine({home,profilePath});
  const {sessionId} = await engine.setConversationBudget({workspace,mode:"act",budget:{currency:"USD",amount:5}});
  const base = {workspace,sessionId,mode:"act"};
  const answer=(message,finish_reason)=>Response.json({choices:[{message,finish_reason}]});
  let writes=0, calls=0;
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const request=JSON.parse(body);
    calls++;
    if (calls===1) return answer({tool_calls:[{id:"saved",type:"function",function:{name:"write_file",
      arguments:JSON.stringify({path:"done.txt",content:"Committed before the outage."})}}]},"tool_calls");
    if (request.model==="pinned") return Response.json({error:{code:"authentication_error"}},{status:401});
    assert.equal(request.model,"alternate");
    assert.ok(request.messages.some(m=>m.role==="tool" && m.tool_call_id==="saved"));
    return answer({content:"The saved work is complete."},"stop");
  });
  await assert.rejects(engine.run({...base,model:"pinned",prompt:"Save a file.",approveEdit(){writes++;return true;}}));
  const {resumableFailureIndex:resumeFailedTurn} = await engine.sessionState(base);
  assert.equal(resumeFailedTurn,0);
  const next = {...base,prompt:"Continue from the saved results.",resumeFailedTurn};
  await assert.rejects(engine.run({...next,attachments:[{type:"text",text:"unrelated draft"}]}),/interrupted task/);
  const result = await engine.run(next);
  assert.equal(result.text,"The saved work is complete.");
  assert.equal(writes,1);
  assert.equal(await fs.readFile(path.join(workspace,"done.txt"),"utf8"),"Committed before the outage.");
  const before = calls;
  await assert.rejects(engine.run(next),/conversation has changed/);
  assert.equal(calls,before);
});

test("a provider refusal is excluded from one-click task continuation", () => {
  const failed = {start:0,metrics:{outcome:"failed"}};
  for (const turn of [{...failed,providerFinishReasons:["content_filter"]},{...failed,lastFailedCompletion:{receivedRefusal:true}}]) {
    assert.equal(resumableFailureIndex({outcome:"failed",restartTurns:[turn]}),undefined);
  }
});
