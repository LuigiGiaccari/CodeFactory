import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {setup} from "./package-fixture.js";

function events(run, status, code) {
  assert.equal(run.code, code, run.err);
  const rows = run.out.trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.type === "result"), [rows.at(-1)]);
  assert.equal(rows.at(-1).status, status);
  return rows;
}

test("installed CLI emits live tool and text events and one terminal result", async t => {
  const {workspace, run, stream, home} = await setup(t);
  const root = await workspace("progress");
  const args = ["run", "--stream", "--workspace", root];
  const progress = Promise.withResolvers();
  stream.reply = async body => {
    if (body.messages.at(-1).role === "tool") await progress.promise;
  };
  const recorded = await run([...args, "--prompt", "request edit", "--approve-edits"], {
    onStdout(stdout) {
      const complete = stdout.split("\n").slice(0, -1).map(line => JSON.parse(line));
      if (complete.some(row => row.type === "activity" && row.tool === "write_file")) progress.resolve();
    }
  });
  const rows = events(recorded, "succeeded", 0);
  assert.deepEqual(rows.filter(row => row.type === "activity").map(row => row.phase), ["generation","tool","generation"]);
  assert.equal(rows.filter(row => row.type === "text").map(row => row.text).join(""), rows.at(-1).text);
  assert.ok(rows.at(-1).sessionId);
  assert.equal(await fs.readFile(path.join(root, "note.txt"), "utf8"), "approved fixture content\n");

  let sawFirstChunkLive = false;
  const streamed = await run([...args, "--prompt", "stream"], {
    onStdout(stdout) {
      if (!stream.sentTail && stdout.includes('"type":"text","text":"first "')) {
        sawFirstChunkLive = true;
        stream.finish();
      }
    }
  });
  assert.ok(sawFirstChunkLive, "the first text event must arrive before the second provider chunk");
  assert.equal(events(streamed, "succeeded", 0).at(-1).text, "first second");

  const failed = events(await run([...args, "--prompt", "provider failure"]), "failed", 1).at(-1);
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.sessionId);
  assert.match(failed.error, /503/);
  assert.doesNotMatch(failed.error, /synthetic-private-diagnostic/);
  events(await run([...args, "--unknown"]), "failed", 1);
  events(await run(["run","--model","--stream"]), "failed", 1);
  events(await run([...args, "--json"]), "failed", 1);
  const shim = path.join(home, "terminal.cjs");
  await fs.writeFile(shim, "process.stdin.isTTY = true; process.stderr.isTTY = true;\n");
  await fs.unlink(path.join(root,"note.txt"));
  const cancelled = await run([...args, "--prompt", "request edit"], {
    env:{NODE_OPTIONS:"--require="+JSON.stringify(shim)}, cancelAtPrompt:"Approve [y/N]"
  });
  assert.equal(events(cancelled, "cancelled", 130).at(-1).exitCode, 130);
  await assert.rejects(fs.stat(path.join(root, "note.txt")), {code:"ENOENT"});
});

test("plain CLI hides tool commentary and preserves the complete streamed answer",async t=>{
  const {workspace,run,stream}=await setup(t);
  const root=await workspace("concise");
  const args=["run","--workspace",root,"--prompt","stream"];
  stream.reply=body=>{
    if (body.messages.at(-1).role==="user")
      return {choices:[{finish_reason:"tool_calls",message:{content:"Checking the file.",tool_calls:[{
        id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'},
      }]}}]};
  };
  await fs.writeFile(path.join(root,"note.txt"),"Test data.");
  const plain=await run(args);
  assert.equal(plain.code,0,plain.err);
  assert.equal(plain.out.trimEnd(),"first second");
  assert.doesNotMatch(plain.err,/Checking the file/);
  stream.sentTail=false;
  const machine=events(await run([...args,"--stream"],{
    onStdout(stdout) { if (stdout.includes('"text":"first "')) stream.finish(); },
  }),"succeeded",0);
  assert.deepEqual(machine.filter(row=>row.type==="text").map(row=>row.text),["Checking the file.","first ","second"]);
  stream.reply=undefined;
  stream.sentTail=false;
  let live=false;
  const noTools=await run([...args,"--no-tools"],{onStdout(stdout) {
    if (!stream.sentTail && stdout==="first ") { live=true; stream.finish(); }
  }});
  assert.equal(noTools.code,0,noTools.err);
  assert.equal(noTools.out.trimEnd(),"first second");
  assert.ok(live);
});

test("installed CLI lists, toggles, selects and reports loaded resources",async t=>{
  const {workspace,run,json,fail,requests}=await setup(t);
  const root=await workspace("resources");
  const skill="workspace:.github/skills/first.md", agent="workspace:.github/agents/qa.md";
  for (const [id,body] of [[skill,"Check the color palette."],[agent,"Review all figures."]]) {
    const file=path.join(root,id.split(":")[1]);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,body);
  }
  const scope=["--workspace",root], args=["run",...scope,"--prompt","Check figures"];
  const skills=await json(["skills","list",...scope]);
  const entry=skills.find(item=>item.id===skill);
  assert.deepEqual(skills.filter(item=>item.scope==="builtin" && item.onDemand).map(item=>item.name).sort(),
    ["Find a past decision","Manage background jobs","Scheduled follow-ups","Trace a memory"]);
  assert.match((await run(["skills","list",...scope])).out,/Trace a memory.*on demand/);
  assert.equal(entry.id,skill);
  assert.equal(entry.enabled,true);
  assert.equal(entry.tokens,6);
  const listing=await run(["agents","list",...scope]);
  assert.equal(listing.code,0,listing.err);
  assert.match(listing.out,/qa\.md.*on.*tokens/);
  const first=events(await run([...args,"--agent",agent,"--skill",skill,"--stream"]),"succeeded",0);
  const loaded=[{id:skill,name:"first",tokens:6}];
  assert.deepEqual(first.find(row=>row.phase==="skillsLoaded").skills,loaded);
  assert.deepEqual(first.at(-1).loadedSkills,loaded);
  assert.match(requests.at(-1).messages[0].content,/Review all figures/);
  const resume=[...args,"--session",first.at(-1).sessionId];
  await json(["skills","off","--id",skill,...scope]);
  assert.equal((await json(["skills","list",...scope])).find(item=>item.id===skill).enabled,false);
  assert.deepEqual((await json(resume)).loadedSkills,[]);
  assert.doesNotMatch(requests.at(-1).messages[0].content,/Check the color palette/);
  await json(["skills","on","--all",...scope]);
  const plain=await run(resume);
  assert.equal(plain.code,0,plain.err);
  assert.match(plain.err,/Loaded skills: "first"/);
  assert.doesNotMatch(plain.out,/Loaded skills/);
  assert.deepEqual((await json([...resume,"--clear-customizations"])).loadedSkills,[]);
  assert.doesNotMatch(requests.at(-1).messages[0].content,/Review all figures|Check the color palette/);
  await fail(["skills","off",...scope],/--id or .*--all/);
  await fail(["skills","off","--all","--id",skill,...scope],/--id or .*--all/);
});

test("schema streams emit the validated value and omit unvalidated text events", async t => {
  const {workspace, run, stream} = await setup(t);
  const root = await workspace("schema progress"), file = path.join(root, "value.json");
  await fs.writeFile(file, '{"type":"object","required":["count"]}');
  const args = ["run","--stream","--workspace",root,"--output-schema",file,"--prompt","count"];
  let answer = '{"count":2}';
  stream.reply = () => ({choices:[{message:{role:"assistant",content:answer},finish_reason:"stop"}]});
  const valid = events(await run(args), "succeeded", 0);
  assert.deepEqual(valid.at(-1).value,{count:2});
  assert.ok(valid.every(row => row.type !== "text"));
  answer = "unvalidated draft";
  const invalid = events(await run(args), "failed", 4);
  assert.equal(invalid.at(-1).exitCode, 4);
  assert.doesNotMatch(JSON.stringify(invalid), /unvalidated draft/);
});

test("a batch caller can inspect, raise and remove its conversation budget", async t => {
  const {workspace, json, run, requests} = await setup(t);
  const root = await workspace("conversation budget");
  const first = await json(["run","--workspace",root,"--prompt","First call"]);
  const context = ["--workspace",root,"--session",first.sessionId];
  const cost = ["cost",...context];
  const next = ["run",...context,"--stream","--prompt","Second call"];
  const limited = await json([...cost,"--budget","USD 0.001"]);
  assert.deepEqual(limited.budget,{currency:"USD",amount:0.001});
  const count = requests.length;
  assert.match(events(await run(next),"failed",1).at(-1).error,/budget reached/i);
  assert.equal(requests.length,count);
  assert.equal((await json(cost)).calls,first.cost.calls);
  await json([...cost,"--budget","USD 5.00"]);
  events(await run(next),"succeeded",0);
  assert.equal(requests.length,count+1);
  assert.equal((await json([...cost,"--budget","off"])).budget,undefined);
});
