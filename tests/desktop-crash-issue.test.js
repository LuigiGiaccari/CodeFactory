import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareCrashIssue, prepareIssue, publishCrashIssue } from "../packages/engine/issues.js";

test("a sessionless crash shares only reviewed fields and retries reuse the issue receipt", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),"cf-crash-issue-"));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const id = randomUUID();
  const dir = path.join(home,"reports");
  await fs.mkdir(dir);
  const file = path.join(dir,id + ".json");
  const record = {
    formatVersion:1, product:"CodeFactory", kind:"desktop-crash", reportId:id,
    createdAt:"2026-01-19T00:00:00.000Z", version:"0.1.25", platform:"win32", architecture:"x64",
    processType:"renderer", reason:"crashed", exitCode:17,
    frames:["main.cjs:12:8","C:/Users/private-name/main.cjs:12:8","private-name.cjs:12:8"],
    debug:"private-name", description:"Window disappeared. api_key=synthetic-secret",
  };
  await fs.writeFile(file,JSON.stringify(record));
  const local = await prepareCrashIssue(home,undefined,id);
  assert.equal(local.repository,"LuigiGiaccari/CodeFactory");
  assert.match(local.title,/renderer.*crashed/);
  assert.match(local.body,/main\.cjs:12:8/);
  assert.match(local.body,/Window disappeared\. api_key=\[redacted\]/);
  assert.doesNotMatch(local.body,/private-name|synthetic-secret/);
  // Even the generic issue path in attachment mode cannot serialize a raw crash record.
  assert.deepEqual(await prepareIssue(home,undefined,id,true),local);

  const config = {reporting:{githubRepository:"example/private"}};
  const preview = await prepareCrashIssue(home,config,id);
  assert.notEqual(preview.previewId,local.previewId);
  const noSend = () => assert.fail("Unreviewed issue submitted");
  await assert.rejects(publishCrashIssue(home,config,id,local.previewId,noSend),{message:/Review/,definitelyUnsent:true});
  record.description = "It happened on launch.";
  await fs.writeFile(file,JSON.stringify(record));
  await assert.rejects(publishCrashIssue(home,config,id,preview.previewId,noSend),/Review/);
  const edited = await prepareCrashIssue(home,config,id);
  let submissions = 0;
  const submit = async args => {
    submissions++;
    assert.ok(args.includes("github.com/example/private"));
    assert.equal(await fs.readFile(args.at(-1),"utf8"),edited.body);
    return "https://github.com/example/private/issues/42";
  };
  const result = await publishCrashIssue(home,config,id,edited.previewId,submit);
  assert.deepEqual(result,{url:"https://github.com/example/private/issues/42"});
  assert.deepEqual(await publishCrashIssue(home,config,id,edited.previewId,submit),result);
  assert.equal(submissions,1);
  await fs.writeFile(file,JSON.stringify({...record, reason:"unreviewed raw error"}));
  await assert.rejects(prepareCrashIssue(home,config,id),/Invalid desktop crash report/);
});
