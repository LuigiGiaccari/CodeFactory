import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readSession, withSession } from "../packages/engine/sessions.js";
import { history } from "../apps/cli/suggestions.js";

test("the assistant retrieves citable dialogue from its workspace across archive boundaries",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-chat-evidence-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"primary"), other = path.join(tmp,"other"), home = path.join(tmp,"state");
  await Promise.all([fs.mkdir(workspace),fs.mkdir(other)]);
  const profilePath = path.join(tmp,"config.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,defaultProfile:"main",connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const phrase = "port [v2]", sample = "x".repeat(1450)+" chosen "+phrase+" for release.";
  const archived = await withSession(home,workspace,undefined,async (session,root,save) => {
    session.title = "Original decisions";
    session.messages = Array.from({length:126},()=>({role:"tool",content:"internal log "+phrase}));
    session.messages.push({role:"user",content:"What should ship?"},{role:"assistant",content:sample},
      {role:"user",sideQuestion:true,content:"private aside "+phrase},{role:"assistant",sideQuestion:true,content:"hidden decision"},
      {role:"user",content:"Implement it."});
    await save(); return session.sessionId;
  });
  const foreign = await withSession(home,other,undefined,async(session,root,save)=>{
    session.messages.push({role:"user",content:"foreign "+phrase}); await save(); return session.sessionId;
  });
  const calls = [], engine = await createEngine({home,profilePath});
  const lookup = (id,args) => ({id,type:"function",function:{name:"chat_evidence",arguments:JSON.stringify(args)}});
  t.mock.method(globalThis,"fetch",async (_,options)=>{
    const body = JSON.parse(options.body), pass = calls.push(body);
    const message = pass===1 ? {tool_calls:[lookup("search",{query:phrase})]} :
      pass===2 ? {tool_calls:[
        lookup("read",{query:phrase,sessionId:archived,index:127}),
        lookup("aside",{query:phrase,sessionId:archived,index:128}),
        lookup("foreign",{query:phrase,sessionId:foreign,index:0}),
      ]} : pass===4 ? {tool_calls:[lookup("declined",{query:phrase})]} : {content:"Done"};
    return Response.json({choices:[{message}],usage:{prompt_tokens:2,completion_tokens:2}});
  });
  const result = await engine.run({workspace,prompt:"Find "+phrase,actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false,conversations:true}});
  const hits = JSON.parse(calls[1].messages.at(-1).content);
  assert.equal(hits.matches.length,1);
  const {source} = hits.matches[0];
  assert.equal(source,"codefactory://chat/"+archived+"/127");
  const [detail,aside,cross] = calls[2].messages.slice(-3);
  const window = JSON.parse(detail.content);
  assert.deepEqual(window.messages.map(row=>row.index),[126,127,130]);
  assert.match(window.messages[1].text,/chosen port \[v2\]/);
  assert.match(aside.content,/Choose a message/);
  assert.match(cross.content,/not found in this workspace/);
  const saved = await readSession(home,workspace,result.sessionId);
  assert.doesNotMatch(JSON.stringify(saved.messages),/chosen port|private aside|internal log|hidden decision/);
  assert.equal((await history(engine,{workspace,source})).entries[0].text,sample);
  await assert.rejects(history(engine,{workspace:other,source}),/not found/);
  const approvals=[];
  await engine.run({workspace,prompt:"Ask before reading",actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},
    approveRead:proposal=>{approvals.push(proposal.tool); return false;}});
  assert.deepEqual(approvals,["chat_evidence"]);
  assert.match(calls[4].messages.at(-1).content,/did not approve this read/);
  await engine.memorySettings({workspace,enabled:false});
  await engine.run({workspace,prompt:"Offline memory"});
  assert(!calls.at(-1).tools.some(tool=>tool.function.name==="chat_evidence"));
});
