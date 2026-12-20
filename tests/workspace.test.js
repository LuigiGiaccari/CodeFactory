import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { workspaceCall } from "../packages/engine/workspace.js";

test("refuses traversal, denied edits, and files changed while confirming", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-edits-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = (target, approve) => workspaceCall({ name: "write_file", arguments: JSON.stringify({ path: target, content: "proposed" }) }, root, approve);
  await assert.rejects(write("../outside.txt", () => true));
  assert.match(await write("file.txt", () => false), /did not approve/);
  await assert.rejects(fs.stat(path.join(root, "file.txt")), { code: "ENOENT" });
  await assert.rejects(write("file.txt", async () => { await fs.writeFile(path.join(root, "file.txt"), "concurrent"); return true; }), /changed/);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "concurrent");
});

test("full replacement preview belongs to the reviewed original and handles a binary original", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-compare-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const target = path.join(root,"record");
  const call = {name:"write_file",arguments:JSON.stringify({path:"record",content:"new\n"})};
  await fs.writeFile(target,"old\r\n");
  await assert.rejects(workspaceCall(call,root,async (proposal,compare) => {
    const preview = await compare();
    assert.equal(preview.before.join(""),"old\r\n");
    assert.equal(preview.after.join(""),proposal.content);
    await fs.writeFile(target,"external edit");
    return true;
  }),/changed during approval/);
  assert.equal(await fs.readFile(target,"utf8"),"external edit");
  const binary = Buffer.from([0,255,1]);
  await fs.writeFile(target,binary);
  assert.match(await workspaceCall(call,root,async (_proposal,compare) => {
    assert.match((await compare()).notice,/UTF-8/);
    return false;
  }),/did not approve/);
  assert.deepEqual(await fs.readFile(target),binary);
});
