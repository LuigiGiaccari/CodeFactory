import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {createEngine} from "../packages/engine/index.js";
import fixture from "./conversation-fixture.cjs";

test("decision citations and memory traces follow the live evidence across chats, edits and deletion",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-app-knowledge-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"repo"),profilePath=path.join(tmp,"profile.json");
  const profile=fixture.profile(80);
  delete profile.compaction;
  await Promise.all([fs.mkdir(workspace),fs.writeFile(profilePath,JSON.stringify(profile))]);
  const prefs=path.join(tmp,"preferences");
  const client=id=>createEngine({profilePath,preferencesHome:prefs,home:path.join(tmp,id),projectMemory:true});
  const engine=await client("alpha"),other=await client("beta");
  const why="Why did we choose SQLite?",trace="Where is the metric preference saved?";
  const decision="Let's use SQLite for the offline cache.",preference="I prefer using metric units.";
  let matches,source;
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body),last=request.messages.at(-1),prompt=request.messages.findLast(row=>row.role==="user").content;
    const call=(name,args)=>({tool_calls:[{id:name,type:"function",function:{name,arguments:JSON.stringify(args)}}]});
    let message={content:"Understood."};
    if (prompt===why || prompt===trace) {
      if (last.role==="user") {
        assert.doesNotMatch(request.messages[0].content,/Start with a distinctive literal phrase|Quote the matching note exactly/);
        message=call("load_app_skill",{name:prompt===why ? "find-decisions" : "trace-memory"});
      } else if (last.tool_call_id==="load_app_skill") {
        assert.match(JSON.parse(last.content).instructions,prompt===why ? /chat_evidence/ : /includeSource/);
        message=prompt===why ? call("chat_evidence",{query:"SQLite"}) : call("recall_memory",{query:"metric",includeSource:true});
      } else if (prompt===why) {
        const evidence=JSON.parse(last.content);
        if (evidence.matches) {
          const hit=evidence.matches[0];
          message=call("chat_evidence",{query:"SQLite",sessionId:hit.sessionId,index:hit.index});
        } else {
          assert.ok(evidence.messages.some(row=>row.role==="user" && row.text===decision));
          source=evidence.source;
          message={content:"SQLite was chosen for the offline cache. [Original exchange]("+source+")"};
        }
      } else matches=JSON.parse(last.content).matches;
    }
    return Response.json({choices:[{message,finish_reason:message.tool_calls ? "tool_calls" : "stop"}]});
  });
  const run=(client,prompt,fields)=>client.run({workspace,prompt,mode:"ask",...fields});
  const original=await run(engine,decision);
  await run(engine,why);
  assert.equal(source,"codefactory://chat/"+original.sessionId+"/"+original.userMessageIndex);
  const learned=await run(engine,preference);
  const note=learned.memoryUpdates.find(row=>row.scope==="user");
  const file=await engine.memoryFilePath({workspace,scope:"user"});
  const traced=await run(engine,trace);
  assert.deepEqual(traced.loadedSkills.map(item=>item.name),["Trace a memory"]);
  assert.deepEqual(matches,[{text:note.text,scope:"user",file,source:"codefactory://chat/"+note.origin.sessionId+"/"+note.origin.index}]);
  await run(other,trace);
  assert.deepEqual(matches,[{text:note.text,scope:"user",file,sourceInOtherFolder:true}]);
  await fs.writeFile(file,(await fs.readFile(file,"utf8")).replace(note.text,"Use metric dimensions in reviews."));
  await run(engine,trace,{sessionId:traced.sessionId});
  assert.equal(matches[0].text,"Use metric dimensions in reviews.");
  await fs.writeFile(file,"");
  await run(engine,trace,{sessionId:traced.sessionId});
  assert.deepEqual(matches,[]);
  await engine.addMemory({workspace,scope:"project",text:"Use metric fixtures in this project."});
  await run(engine,trace);
  assert.deepEqual(matches,[{text:"Use metric fixtures in this project.",scope:"project",file:await engine.memoryFilePath({workspace,scope:"project"})}]);
});
