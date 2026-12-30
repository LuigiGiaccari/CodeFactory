import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {setup} from "./package-fixture.js";

test("packaged CLI delivers a note to a busy conversation and isolates a second writer's cancellation",async t=>{
  const {workspace,home,profile,json,run,fail,requests,stream}=await setup(t);
  const root=await workspace("parallel"), other=await workspace("another project");
  const config=JSON.parse(await fs.readFile(profile,"utf8"));
  config.connection.timeoutMs=45000;
  await fs.writeFile(profile,JSON.stringify(config));
  const cli=(args,options)=>json([...args,"--workspace",root],options);
  // All three commands share the installed launcher. A failed start must not
  // trigger teardown while another process is still using it.
  const starts=await Promise.allSettled([
    cli(["run","--prompt","First channel."]),cli(["run","--prompt","Second channel."]),
    json(["run","--workspace",other,"--prompt","Third channel."]),
  ]);
  const failed=starts.find(result=>result.status==="rejected");
  if (failed) throw failed.reason;
  const [a,b,foreign]=starts.map(result=>result.value);
  const recipient=["--session",a.sessionId], sender=["--session",b.sessionId];
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  stream.hold=()=>{ entered.resolve(); return release.promise; };
  const held=cli(["run",...recipient,"--prompt","Wait for the other conversation."],{timeout:50000});
  const note="The independent build passed.";
  try {
    await Promise.race([entered.promise,held.then(()=>{throw Error("The recipient terminated before the concurrent scenario");})]);
    await cli(["run",...sender,"--prompt","Additional independent work."]);
    const sent=await cli(["message","send",...sender,"--to",a.sessionId,"--text",note]);
    const inbox=await cli(["message","inbox",...recipient]);
    assert.deepEqual(inbox.messages.map(m=>[m.id,m.text]),[[sent.id,note]]);
    await fail(["message","send",...sender,"--workspace",root,"--to",foreign.sessionId,"--text","Unsent"],/not found/i);
    // Exercise the same Ctrl+C handling as the interactive terminal approval tests.
    const shim=path.join(home,"concurrent-terminal.cjs");
    await fs.writeFile(shim,"process.stdin.isTTY = true; process.stderr.isTTY = true;\n");
    const cancelled=await run(["run","--workspace",root,...sender,"--prompt","request edit"],{
      env:{NODE_OPTIONS:"--require="+JSON.stringify(shim)},cancelAtPrompt:"Approve [y/N]",
    });
    assert.equal(cancelled.code,130,cancelled.err);
    await assert.rejects(fs.stat(path.join(root,"note.txt")),{code:"ENOENT"});
    assert.equal(JSON.stringify(requests).includes(note),false);
  } finally { release.resolve(); await held; }
  const report=async session=>{
    const {path:file}=await cli(["report",...session,"--description","Check isolated outcomes"]);
    return JSON.parse(await fs.readFile(file,"utf8"));
  };
  assert.equal((await report(sender)).lastOutcome,"cancelled");
  assert.equal((await report(recipient)).lastOutcome,"complete");
  const next="Take the new note into account.";
  await cli(["run",...recipient,"--prompt",next]);
  const delivered=requests.at(-1).messages;
  assert.ok(delivered.at(-1).content.includes(note));
  assert.ok(!JSON.stringify(delivered).includes("Additional independent work."));
  await cli(["run",...recipient,"--prompt","Continue the recipient."]);
  const resumed=requests.at(-1).messages;
  assert.equal(resumed.filter(m=>m.content?.includes(note)).length,1);
  assert.equal(resumed.at(-1).content,"Continue the recipient.");
  assert.equal((await cli(["restart","preview",...recipient,"--turn","3"])).prompt,next);
  await cli(["run",...sender,"--prompt","Continue sender after cancellation."]);
  assert.ok(!JSON.stringify(requests.at(-1).messages).includes(note));
});
