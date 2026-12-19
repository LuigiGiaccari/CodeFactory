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
