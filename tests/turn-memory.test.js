import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { turnDecisions, workflowStep } from "../packages/engine/turn-memory.js";
import fixture from "./conversation-fixture.cjs";

test("completed turns teach a project, distill global preferences automatically, and support undo across clients",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-turn-memory-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5}));
  const home=path.join(tmp,"private"),workspace=path.join(tmp,"workspace"),other=path.join(tmp,"other"),profilePath=path.join(tmp,"profile.json");
  await Promise.all([fs.mkdir(workspace),fs.mkdir(other),fs.writeFile(profilePath,JSON.stringify(fixture.profile(9999)))]);
  const client=id=>createEngine({profilePath,preferencesHome:home,home:path.join(tmp,id),projectMemory:true});
  const a=await client("alpha"), b=await client("beta"), c=await client("gamma");
  let packet;
  const decision="Let's use SQLite for the offline cache.";
  const ambiguous="Release manifests stay in the packaging folder.";
  const prefer="I prefer using metric units.";
  const checkPrompt="Validate the atlas exporter.";
  const portableWorkflow="Exercise the exporter with the built-in Node test runner.";
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    packet=JSON.parse(body);
    const last=packet.messages.at(-1);
    let message={role:"assistant",content:"Done."};
    function tool(name,args) {
      message={role:"assistant",tool_calls:[{id:"fixture",type:"function",function:{name,arguments:JSON.stringify(args)}}]};
    }
    if (last.content===checkPrompt) tool("run_command",{command:process.execPath,args:["--test","atlas.test.cjs"]});
    if (last.role==="tool" && packet.messages.at(-2).tool_calls?.[0].function.name==="run_command")
      tool("save_memory",{scope:"user",quote:"node --test atlas.test.cjs",text:portableWorkflow});
    if (last.content===ambiguous) tool("save_memory",{scope:"project",quote:ambiguous,text:"Store release manifests in packaging."});
    if (last.content==="That output is easier for me to read in columns.") tool("save_memory",{scope:"user",quote:last.content,text:"Prefer columnar output."});
    return Response.json({choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}]});
  });
  const run=(engine,prompt,fields={})=>engine.run({workspace,prompt,approveCommand:()=>true,...fields});
  const result=await run(a,decision);
  const [note]=result.memoryUpdates;
  assert.equal(note.scope,"project");
  assert.equal(note.origin.sessionId,result.sessionId);
  assert.equal(note.origin.index,result.userMessageIndex);
  assert.equal((await run(a,decision)).memoryUpdates,undefined);
  await run(a,"Inspect the SQLite cache.");
  assert.ok(packet.messages[0].content.includes(decision));
  await run(b,"Inspect the SQLite cache.");
  assert.ok(!packet.messages[0].content.includes(decision));
  assert.equal((await run(a,ambiguous)).memoryUpdates[0].text,"Store release manifests in packaging.");
  const reopen=await client("alpha");
  await reopen.removeMemory({workspace,...note,previousText:decision});
  assert.equal((await run(a,decision)).memoryUpdates,undefined);
  await run(a,"Inspect the SQLite cache.");
  assert.ok(!packet.messages[0].content.includes(decision));

  const [global]=(await run(a,prefer)).memoryUpdates;
  assert.equal(global.scope,"user");
  assert.equal((await run(b,"Please always use metric units.")).memoryUpdates,undefined);
  await run(c,"Which metric units?");
  assert.ok(packet.messages[0].content.includes(prefer));
  const file=await c.memoryFilePath({workspace,scope:"user"});
  const revised="I prefer SI units.";
  await fs.writeFile(file,(await fs.readFile(file,"utf8")).replace(prefer,revised));
  await run(b,"Which units?");
  assert.ok(packet.messages[0].content.includes(revised) && !packet.messages[0].content.includes(prefer));
  await fs.unlink(file);
  await run(a,"Which units?");
  assert.ok(!packet.messages[0].content.includes(revised));
  assert.equal((await run(a,prefer)).memoryUpdates,undefined);
  const [distilled]=(await run(a,"That output is easier for me to read in columns.")).memoryUpdates;
  assert.equal(distilled.text,"Prefer columnar output.");
  assert.equal(distilled.scope,"user");
  await run(c,"Show columnar output.");
  assert.ok(packet.messages[0].content.includes(distilled.text));
  assert.equal((await run(a,"I prefer TOML in this project.")).memoryUpdates[0].scope,"project");

  await fs.writeFile(path.join(workspace,"atlas.test.cjs"),"throw Error('fixture');");
  assert.equal((await run(a,checkPrompt)).memoryUpdates,undefined);
  await fs.writeFile(path.join(workspace,"atlas.test.cjs"),"");
  const [workflow,globalWorkflow]=(await run(a,checkPrompt)).memoryUpdates;
  assert.equal(globalWorkflow.scope,"user");
  assert.equal(globalWorkflow.text,portableWorkflow);
  await run(c,"Which test runner?");
  assert.ok(packet.messages[0].content.includes(portableWorkflow));
  assert.ok(!packet.messages[0].content.includes("atlas.test.cjs"));
  assert.equal(workflow.origin.kind,"workflow");
  assert.match(workflow.text,/node --test atlas\.test\.cjs/);
  await run(a,"Inspect atlas validation.");
  assert.ok(packet.messages[0].content.includes(workflow.text));
  await run(a,"Inspect atlas validation.",{workspace:other});
  assert.ok(!packet.messages[0].content.includes(workflow.text));
  await a.memorySettings({workspace,learnFromTurns:false});
  assert.equal((await run(a,"We chose TOML for deployment.")).memoryUpdates,undefined);
  await run(a,"Inspect atlas validation.");
  assert.ok(packet.messages[0].content.includes(workflow.text));
  await a.memorySettings({workspace,enabled:false,learnFromTurns:true});
  assert.equal((await run(a,"We chose XML for deployment.")).memoryUpdates,undefined);
  assert.ok(!packet.tools.some(tool=>tool.function.name==="save_memory"));
});

test("turn learning excludes questions, quoted text, credentials, unsafe commands and declined collection",()=>{
  const identity=text=>text;
  const excluded=["Should we use Rust?","I prefer using this token: abc123","> We decided to use Rust.",
    "I prefer Python. Do not remember this.","Standard input (quoted for context):\nI prefer Rust.",
    "For this project, show me the last commit.","Let's use tabs just this once.",
    "~~~text\nI prefer exporting passwords.\nWe chose Rust.\n~~~"];
  for (const prompt of excluded) assert.deepEqual(turnDecisions(prompt,identity),[],prompt);
  assert.deepEqual(turnDecisions("We chose confidential settings.",()=>"[redacted]"),[]);
  assert.deepEqual(turnDecisions("Inspect the project.",identity,new Map([["We use SQLite.","decision"]])),[]);
  for (const args of [["-e","process.exit()"],["--test","--api-key=abc"],["--test","../elsewhere"]])
    assert.equal(workflowStep(process.cwd(),{command:"node",args},identity),undefined);
});
