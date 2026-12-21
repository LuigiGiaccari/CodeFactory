import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {setup} from "./package-fixture.js";
import quality from "../../../tests/quality-fixture.cjs";

test("interrupting a packaged CLI suggestion cancels the provider call",async t=>{
  const {workspace,home,run,stream} = await setup(t);
  const root = await workspace("interrupted suggestion");
  const shim = path.join(home,"interrupt.cjs");
  // Emit the same process event on Windows and POSIX after the request starts.
  await fs.writeFile(shim,[
    "const fetch = globalThis.fetch;",
    "globalThis.fetch = (...args) => {",
    "  const response = fetch(...args);",
    "  setImmediate(() => process.emit('SIGINT'));",
    "  return response;",
    "};"
  ].join("\n"));
  stream.reply = () => ({choices:[{message:{role:"assistant",content:"Review the build logs."},finish_reason:"stop"}]});
  const result = await run(["suggest","--workspace",root,"--prompt","Review the build.","--json"],{
    env:{NODE_OPTIONS:"--require="+JSON.stringify(shim)}
  });
  assert.equal(result.code,130,result.err);
  assert.equal(result.out,"");
  assert.match(result.err,/cancelled/i);
});

test("packaged CLI resumes and pages a long session, compacts it and previews a metered draft",async t=>{
  const {workspace,home,json,profile} = await setup(t);
  const root = await workspace("catalog history");
  const config = JSON.parse(await fs.readFile(profile,"utf8"));
  config.compaction={strategy:"summary",inputTokens:2048,threshold:0.9};
  await fs.writeFile(profile,JSON.stringify(config));
  const {id,file} = await quality.seed(home,root);
  const cli = (...args) => json([...args,"--workspace",root,"--session",id]);
  const recent = await cli("history","--limit","5");
  assert.equal(recent.entries.at(-1).index,quality.count-1);
  assert.equal((await cli("history","--limit","5","--before",String(recent.before))).entries.at(-1).index,recent.before-1);
  const compact = await cli("compact");
  assert.equal(compact.compaction.strategy,"summary");
  assert.match(compact.compaction.summary,/comet manifest/);
  assert.equal(compact.cost.calls,1);
  const updated = JSON.parse(await fs.readFile(file,"utf8"));
  assert.ok(updated.historyParts.messages.length>1);
  const preview = await cli("suggest","--prompt",quality.draft);
  assert.equal(preview.suggestion,quality.suggestion);
  assert.equal(preview.cost.calls,2);
  assert.deepEqual(await cli("history","--limit","5"),recent);
  assert.equal((await cli("cost")).calls,2);
  assert.equal((await cli("history","--before","1")).entries[0].text,quality.constraint);
});
