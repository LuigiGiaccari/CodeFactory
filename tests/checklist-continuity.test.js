import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { withSession } from "../packages/engine/sessions.js";
import { continuityNotes, reconcileChecklist, renderNotes } from "../packages/engine/continuity.js";

for (const strategy of ["basic","summary"]) test("reopening a conversation preserves Markdown task states after repeated "+strategy+" compactions", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-checklist-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"project"), home = path.join(tmp,"data"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,defaultProfile:"main",connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}],
    compaction:{strategy,inputTokens:2048}}));
  const packets = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    const packet=JSON.parse(body);
    packets.push(packet);
    const reply=packet.messages[0].content.startsWith("Summarize earlier") ?
      "Keep the syntax.\r\n* [ ] Wire the parser\r\n1. [X] Verify carriage returns\r\n+ [ ] Untracked task\r\n~~~md\r\n  - [ ] Wire the parser\r\n~~~" :
      packet.messages.at(-1).content==="Record progress" ? "* [X] Wire the parser" : "Recorded.";
    return Response.json({choices:[{message:{role:"assistant",content:reply}}]});
  });
  let engine = await createEngine({profilePath,home});
  const options = {workspace,model:"sample",toolsEnabled:false};
  const {sessionId} = await engine.run({...options,prompt:"Repair parsing and test it."});
  const run = prompt => engine.run({...options,sessionId,prompt});
  await run("Work list\n- [ ] Wire the parser\n- [ ] Verify carriage returns\n- [x] Record the input\n~~~md\n- [ ] Example text\n~~~");
  async function archive() {
    await withSession(home,workspace,sessionId,async (session,_root,save) => {
      for (let i=0;i<160;i++) session.messages.push({role:"user",content:"Inspect sample "+i},{role:"assistant",content:"Recorded."});
      await save();
    });
    const {compaction,compacted}=await engine.compact({workspace,sessionId});
    assert.ok(compacted);
    return compaction.summary;
  }
  const first = await archive();
  assert.match(first,/\[ \] Verify carriage returns/);
  await run("Record progress");
  const second = await archive();
  assert.match(second,/\[x\] Wire the parser/);
  assert.doesNotMatch(second,/^\* \[ \] Wire the parser/m);
  engine = await createEngine({profilePath,home});
  await run("Resume coding");
  const handoff = packets.at(-1).messages.find(item=>item.content.startsWith("Earlier conversation summary:")).content;
  assert.match(handoff,/\[x\] Wire the parser/);
  assert.match(handoff,/\[ \] Verify carriage returns/);
  assert.match(handoff,/\[x\] Record the input/);
  assert.doesNotMatch(handoff,/Example text|^\* \[ \] Wire the parser/m);
  if (strategy==="summary") {
    assert.ok(handoff.includes("Keep the syntax.\r\n* [x] Wire the parser\r\n1. [ ] Verify carriage returns\r\n+ [ ] Untracked task\r\n~~~md\r\n  - [ ] Wire the parser\r\n~~~"));
    assert.ok(second.length<=Math.floor(2048*0.8));
  }
});

test("a large checklist prioritizes unfinished tasks, keeps transcript references and fits the handoff budget", () => {
  assert.equal(renderNotes({Goal:[{number:1,text:"Legacy handoff"}]},190),"Goal [m1]: Legacy handoff");
  const longLabel = value => "long task: "+"a".repeat(220)+value+"b".repeat(220);
  const list = ["1. [ ] Check the parser","2. [x] Reopen the parser",
    ...Array.from({length:300},(_,i)=>"- [x] Complete stage "+i),
    "- [ ] "+longLabel("one"),"- [ ] "+longLabel("two")].join("\n");
  const initial = continuityNotes(null,[{role:"user",content:list}],0,1);
  const update = [{role:"assistant",content:"- [ ] Reopen the parser\n- [X] "+longLabel("two")},
    {role:"assistant",content:"- [x] Check the parser",sideQuestion:true},
    {role:"tool",content:"- [x] Check the parser"}];
  const notes = continuityNotes(initial,update,0,update.length,undefined,502);
  assert.equal(notes.Checklist.length,64);
  assert.deepEqual(notes.Checklist.filter(task=>task.labelHash).map(task=>task.done),[false,true]);
  assert.ok(notes.Checklist.some(task=>task.number===503 && !task.done && task.text==="Reopen the parser"));
  const summary = renderNotes(notes,190);
  assert.match(summary,/\[ \] Check the parser/);
  assert.match(summary,/More task entries in transcript m1–m503/);
  assert.ok(summary.length<=190);
});

test("a worker repeating a task with its message citation keeps one status across compactions", () => {
  const first=continuityNotes(null,[
    {role:"user",content:"- [ ] Correct the fallback\n- [ ] Document syntax\n- [ ] Document syntax [m1]"},
    {role:"assistant",content:"- [ ] Correct the fallback [m1]"},
  ],0,2);
  const next=continuityNotes(first,[{role:"assistant",content:
    "- [x] Correct the fallback\n- [x] Document syntax [m1]\n- [ ] Correct the fallback [Linux]\n- [ ] Correct the fallback [m99]"}],0,1,undefined,402);
  assert.deepEqual(next.Checklist.map(({text,done})=>[text,done]),[
    ["Document syntax",false],["Correct the fallback",true],["Document syntax [m1]",true],
    ["Correct the fallback [Linux]",false],["Correct the fallback [m99]",false],
  ]);
  const summary="- [ ] Correct the fallback [m1]\n- [ ] Document syntax\n- [ ] Document syntax [m1]\n- [x] Correct fallback [m1]\n- [x] Correct the fallback [m10]";
  assert.equal(reconcileChecklist(summary,next.Checklist),
    "- [x] Correct the fallback [m1]\n- [ ] Document syntax\n- [x] Document syntax [m1]\n- [x] Correct fallback [m1]\n- [x] Correct the fallback [m10]");
});

test("standalone checkbox lines from a model update the user's Markdown list", () => {
  const notes=continuityNotes(null,[
    {role:"user",content:"- [ ] Correct the fallback\n- [ ] Publish the migration note"},
    {role:"assistant",content:"Updated checklist\n[x] Correct the fallback\n[ ] Publish the migration note"},
  ],0,2);
  assert.deepEqual(notes.Checklist.map(({text,done})=>[text,done]),[
    ["Correct the fallback",true],["Publish the migration note",false],
  ]);
  assert.equal(reconcileChecklist("[ ] Correct the fallback\n~~~text\n[ ] Example task\n~~~",notes.Checklist),
    "[x] Correct the fallback\n~~~text\n[ ] Example task\n~~~");
});
