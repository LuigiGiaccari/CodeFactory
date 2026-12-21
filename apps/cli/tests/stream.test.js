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
