import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { estimateTokens } from "../packages/engine/context.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";

test("a reopened investigation retains compacted evidence for rewrites and limits automatic suggestions to visible dialogue",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-continuity-stress-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"project"),home=path.join(tmp,"data"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const task="Check the catalog fixture. Preserve the three-column format.";
  const firstNote="Use the amber workspace convention.";
  const nextNote="Use the indigo workspace convention.";
  const followup="Rerun the catalog check against the three-column fixture.";
  const pending="The next step is to rerun the catalog check.";
  const diagnostic="fixture-stderr-7c31";
  const modelLimit=4096;
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:["agent","summary","writer"].map(id=>({id,maxInputTokens:modelLimit})),
    profiles:[{id:"main",pool:["agent","summary","writer"],rules:[]}],defaultProfile:"main",
    compaction:{inputTokens:2048,threshold:0.8,strategy:"summary",summaryModel:"summary"}}));
  const packets=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const packet=JSON.parse(body);
    packets.push(packet);
    const last=packet.messages.at(-1);
    let message={role:"assistant",content:pending};
    if (packet.model==="agent" && last.content===task) {
      message={role:"assistant",tool_calls:[{id:"fixture-check",type:"function",function:{name:"run_command",
        arguments:JSON.stringify({command:"node",args:["-e","process.stderr.write('"+diagnostic+"');process.exitCode=19"]})}}]};
    } else if (packet.model==="summary") message.content="The catalog check is pending.";
    else if (packet.model==="writer") message.content=JSON.parse(last.content).draft
      ? followup : "The catalog check is outstanding.\n"+JSON.stringify({suggestion:followup});
    return Response.json({choices:[{message}],usage:{prompt_tokens:100,completion_tokens:10}});
  });
  const engine=await createEngine({profilePath,home});
  const note=await engine.addMemory({workspace,scope:"workspace",text:firstNote});
  const {sessionId}=await engine.run({workspace,prompt:task,model:"agent",approveCommand:()=>true});
  const scope={workspace,sessionId};
  assert.ok(packets.some(packet=>packet.messages.some(m=>m.role==="tool" && JSON.parse(m.content).exitCode===19)));
  await engine.updateMemory({workspace,...note,previousText:firstNote,text:nextNote});

  // Populate the durable journal without charging thousands of synthetic provider calls.
  async function appendObservations(round,count) {
    await withSession(home,workspace,sessionId,async(session,_root,save)=>{
      for (let i=0;i<count;i++) session.messages.push({role:"user",content:"Inspect fixture row "+round+"."+i+"."},
        {role:"assistant",content:"Recorded the row width."});
      await save();
    });
  }
  await appendObservations(1,2048);
  assert.ok((await readManifest(home,workspace,sessionId)).historyParts.messages.length>=32);
  const manual=await engine.compact(scope);
  assert.equal(manual.compacted,true);
  assert.match(manual.compaction.summary,/three-column/);
  assert.match(manual.compaction.summary,/exit code 19/i);
  await appendObservations(2,180);
  const resumed=await createEngine({profilePath,home});
  const result=await resumed.run({...scope,prompt:"What remains to verify?",model:"agent",toolsEnabled:false});
  assert.ok(result.compactionCount>manual.compactionCount);
  assert.equal(result.text,pending);
  const resumedPacket=packets.at(-1);
  assert.match(resumedPacket.messages[0].content,/amber workspace/);
  assert.doesNotMatch(JSON.stringify(resumedPacket),/indigo workspace/);
  assert.match(JSON.stringify(resumedPacket),/exit code 19/i);

  const before=await readSession(home,workspace,sessionId);
  const readFile=fs.readFile.bind(fs);
  let segmentReads=0;
  t.mock.method(fs,"readFile",async(file,...args)=>{
    if (String(file).includes("history-parts")) segmentReads++;
    return readFile(file,...args);
  });
  const callsBefore=packets.length;
  const draft="Verify it. API_KEY=fixture-preview-secret";
  for (const fields of [{draft},{followup:true}]) {
    const suggestion=await resumed.suggestPrompt({...scope,model:"writer",...fields});
    assert.equal(suggestion.suggestion,followup);
  }
  assert.ok(segmentReads<10,"Suggestion previews expanded the old archive");
  assert.equal(packets.length,callsBefore+2);
  const previews=packets.slice(callsBefore);
  for (const packet of previews) {
    const data=JSON.parse(packet.messages.at(-1).content);
    assert.ok(data.history.some(entry=>entry.text===pending && entry.message===before.messages.length));
    assert.ok(!packet.tools?.length);
  }
  const [rewrite,automatic]=previews.map(packet=>JSON.parse(packet.messages.at(-1).content));
  assert.match(rewrite.summary,/three-column/);
  assert.ok(rewrite.summary.includes(diagnostic));
  assert.equal(automatic.draft,"");
  assert.equal(automatic.summary,"");
  assert.ok(!JSON.stringify(previews[1]).includes(diagnostic));
  for (const packet of packets) {
    assert.ok(estimateTokens(packet.messages)+(packet.tools ? estimateTokens(packet.tools) : 0)<=modelLimit);
    if (packet.model!=="agent") assert.doesNotMatch(JSON.stringify(packet),/amber workspace|indigo workspace|fixture-preview-secret/);
  }
  const after=await readSession(home,workspace,sessionId);
  assert.deepEqual(after.messages,before.messages);
  assert.deepEqual(after.memoryCapture,before.memoryCapture);
  assert.deepEqual(after.compaction,before.compaction);
  assert.deepEqual(after.ledger.slice(0,-2),before.ledger);
  assert.deepEqual(after.ledger.slice(-2).map(entry=>entry.kind),["suggestion","suggestion"]);
  const page=await resumed.conversationPage({...scope,before:2,limit:2});
  assert.equal(page.entries[0].text,task);
  await resumed.run({workspace,prompt:"Start another catalog investigation.",model:"agent",toolsEnabled:false});
  assert.match(packets.at(-1).messages[0].content,/indigo workspace/);
  assert.doesNotMatch(packets.at(-1).messages[0].content,/amber workspace/);
});
