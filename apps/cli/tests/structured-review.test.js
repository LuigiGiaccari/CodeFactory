import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./package-fixture.js";

const text = content => ({choices:[{message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:100,completion_tokens:10}});

test("schema validation accepts JSON primitives and refuses changed decimal values", async t => {
  const {workspace,extracted} = await setup(t);
  const {readOutputSchema} = await import(pathToFileURL(path.join(extracted,"apps/cli/output-schema.js")));
  const root = await workspace("primitive"), file = path.join(root,"any.json");
  await fs.writeFile(file,"true");
  const format = await readOutputSchema(file);
  for (const json of ['""', "null", "false", "0", "-0.00e200", "-1.0", "1.230e5", "1.2e-6", "0.00123000"])
    assert.equal(format.validationError(json),undefined,json);
  for (const json of ["1e999", "1e-9999", "9007199254740993", '{"result":1.00000000000000001}'])
    assert.match(format.validationError(json),/precision/,json);
  await fs.writeFile(file,'{"const":9007199254740993}');
  await assert.rejects(readOutputSchema(file),/precision/);
});

test("installed CLI emits only validated JSON, repairs without replaying edits, and distinguishes validation failure", async t => {
  const {workspace, run, json, requests, stream} = await setup(t);
  const root = await workspace("schema"), file = path.join(root,"shape.json");
  const schema = {$schema:"https://json-schema.org/draft/2020-12/schema",type:"object",properties:{count:{$ref:"#/$defs/count"}},
    required:["count"],additionalProperties:false,$defs:{count:{type:"integer",minimum:1}}};
  await fs.writeFile(file,JSON.stringify(schema));
  let repaired = '{"count":2}';
  stream.reply = body => {
    if (body.messages[0].content.startsWith("Reformat the supplied draft")) return text(repaired);
    if (body.messages.at(-1).content === "already-valid") return text('{"count":3}');
    if (body.messages.at(-1).role === "tool") return text('{"count":0}');
  };
  const args = ["run","--workspace",root,"--output-schema",file,"--prompt"];
  const valid = await run([...args,"already-valid"]);
  assert.equal(valid.code,0,valid.err);
  assert.deepEqual(JSON.parse(valid.out),{count:3});
  assert.equal(requests.length,1);
  assert.match(requests[0].messages[0].content,/2020-12/);
  const fixed = await run([...args,"request edit","--approve-edits","--json"]);
  assert.equal(fixed.code,0,fixed.err);
  assert.deepEqual(JSON.parse(fixed.out),{count:2});
  assert.equal(requests.length,4);
  const repair = requests.at(-1);
  assert.equal(repair.tools,undefined);
  assert.deepEqual(repair.messages.map(item=>item.role),["system","user"]);
  assert.deepEqual(JSON.parse(repair.messages[1].content).draft,'{"count":0}');
  assert.doesNotMatch(JSON.stringify(repair),/request edit|write_file|note\.txt/);
  assert.equal(await fs.readFile(path.join(root,"note.txt"),"utf8"),"approved fixture content\n");
  const sessions = await json(["sessions","--workspace",root]);
  const sessionId = sessions.find(s=>s.title==="request edit").sessionId;
  assert.equal((await json(["cost","--workspace",root,"--session",sessionId])).calls,3);
  assert.ok((await json(["history","--workspace",root,"--session",sessionId])).entries.some(row=>row.text==='{"count":2}'));
  repaired = '{"count":false}';
  const failure = await run([...args,"try-again"]);
  assert.equal(failure.out,"");
  assert.equal(failure.code,4,failure.err);
  assert.match(failure.err,/schema validation failed/i);
  assert.equal(requests.length,6);
  await fs.writeFile(file,JSON.stringify({$ref:"https://example.invalid/unresolved-schema"}));
  const invalid = await run([...args,"bad-schema"]);
  assert.equal(invalid.code,1);
  assert.match(invalid.err,/Invalid output schema/);
  assert.equal(requests.length,6);
});

test("installed CLI checks only recorded diff excerpts with a metered second model and bounded verification", async t => {
  const {workspace, run, json, fail, requests, stream, profile} = await setup(t);
  const root = await workspace("review"), target = path.join(root,"note.txt");
  const ctx = ["--workspace",root], args = ["run",...ctx,"--prompt","request edit","--approve-edits"];
  let malformed = false;
  stream.reply = body => {
    if (body.messages[0].content.startsWith("Reformat the supplied draft")) return text("null");
    if (body.model !== "reviewer") return;
    if (body.messages[0].content.startsWith("Review the recorded diff")) {
      return text(malformed ? "?" : JSON.stringify({findings:["note.txt drops the existing greeting.","A speculative issue."]}));
    }
    return text(JSON.stringify({confirmed:[0]}));
  };
  const config = JSON.parse(await fs.readFile(profile,"utf8"));
  config.models.push({id:"reviewer"});
  await fs.writeFile(profile,JSON.stringify(config));
  await fail([...args,"--review-model","missing-model"],/Unknown diff review model/);
  await fs.writeFile(target,"Hello\npassword=secretvalue12345\n");
  assert.equal((await json(args)).diffReview,undefined);
  config.diffReview = {model:"reviewer"};
  await fs.writeFile(profile,JSON.stringify(config));
  await fs.writeFile(target,"Hello\npassword=secretvalue12345\n");
  const result = await json(args);
  assert.equal(result.diffReview.status,"complete");
  assert.deepEqual(result.diffReview.findings,["note.txt drops the existing greeting."]);
  assert.match(result.text,/No shell changes included/);
  assert.doesNotMatch(result.text,/speculative/);
  assert.equal(result.cost.calls,4);
  const review = requests.filter(r=>r.model==="reviewer");
  assert.equal(review.length,2);
  for (const body of review) {
    assert.equal(body.tools,undefined);
    assert.equal(body.messages.length,2);
    assert.doesNotMatch(JSON.stringify(body),/secretvalue12345|request edit|write_file/);
    assert.match(body.messages[1].content,/-Hello/);
  }
  await fs.writeFile(target,"Hello\n");
  const same = await json([...args,"--review-model","standard"]);
  assert.equal(same.diffReview.status,"skipped");
  assert.match(same.diffReview.text,/also wrote/);
  const count = requests.filter(r=>r.model==="reviewer").length;
  assert.equal(count,2);
  await fs.writeFile(target,"different\n");
  malformed = true;
  const incomplete = await json(args);
  assert.equal(incomplete.diffReview.status,"incomplete");
  assert.equal(requests.filter(r=>r.model==="reviewer").length,count+1);
  await fs.writeFile(target,"Hello\n");
  malformed = false;
  const file = path.join(root,"nullable.json");
  await fs.writeFile(file,'{"type":"null"}');
  const combined = await run([...args,"--output-schema",file]);
  assert.equal(combined.code,0,combined.err);
  assert.equal(combined.out.trim(),"null");
  assert.match(combined.err,/note.txt drops the existing greeting/);
});
