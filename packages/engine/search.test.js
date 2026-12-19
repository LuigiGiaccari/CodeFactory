import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { searchWorkspace } from "./search.js";

const exec = promisify(execFile);
async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cf-search-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(tmp, "workspace");
  await fs.mkdir(root);
  return { tmp, root };
}
async function write(root, name, data) {
  const file = path.join(root, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
}
async function search(root, query, mode) {
  return JSON.parse(await searchWorkspace({ query, mode }, root));
}

test("literal text yields relative paths, line numbers and snippets; path search ignores case", async t => {
  const { root } = await fixture(t);
  await write(root, "lib/Total.js", "first\r\ncalculate a.+[b] here\r\n");
  await write(root, "lib/decoy.js", "calculate axb here\n");
  assert.deepEqual(await search(root, "a.+[b]"), {
    matches: [{ path: "lib/Total.js", line: 2, text: "calculate a.+[b] here" }], truncated: false,
  });
  assert.deepEqual(await search(root, "LIB/tOTal", "path"), { matches: [{ path: "lib/Total.js" }], truncated: false });
  assert.deepEqual(await search(root, "totally absent"), { matches: [], truncated: false });
});

test("search skips hidden data, dependencies, nested checkouts, binary and oversized content, and external links", async t => {
  const { tmp, root } = await fixture(t);
  const privateDir = path.join(tmp, "private-settings");
  const privateData = "synthetic-private-value";
  await write(privateDir, "profile.json", privateData);
  await fs.symlink(privateDir, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  for (const name of [".env", ".local/file", "DEP/node_modules/file", "build/file", "nested/dist/file", "nested-checkout/file"])
    await write(root, name, privateData);
  await write(root, "nested-checkout/.git", "private checkout");
  await write(root, "invalid.txt", Buffer.concat([Buffer.from(privateData), Buffer.from([255])]));
  await write(root, "binary.txt", privateData + "\0");
  await write(root, "large.txt", privateData + "x".repeat(512 * 1024));
  assert.deepEqual(await search(root, privateData), { matches: [], truncated: false });
  assert.deepEqual((await search(root, "profile", "path")).matches, []);
});

test("uses Git visibility and confines a subdirectory workspace to its own files", async t => {
  const { root } = await fixture(t);
  const sub = path.join(root, "project");
  await exec("git", ["init", "--quiet", root]);
  await write(root, ".gitignore", "*.cache\n");
  await write(root, "project/.gitignore", "!keep.cache\n");
  for (const file of ["outside.js", "project/untracked.js", "project/ignore.cache", "project/keep.cache", "project/tracked.cache"])
    await write(root, file, "find-me");
  await exec("git", ["-C", root, "add", "--force", "--", "project/tracked.cache"]);
  const result = await search(sub, "find-me");
  assert.equal(result.truncated, false);
  assert.deepEqual(result.matches.map(match => match.path).sort(), ["keep.cache","tracked.cache","untracked.js"]);
});

test("caps matches and snippets and accepts cancellation on an empty workspace", async t => {
  const { root } = await fixture(t);
  const cancelled = new AbortController();
  cancelled.abort(new Error("Search cancelled"));
  await assert.rejects(searchWorkspace({ query: "sample" }, root, cancelled.signal), /Search cancelled/);
  const longLine = "x".repeat(300) + "sample" + "y".repeat(300);
  await write(root, "many.txt", Array(51).fill(longLine).join("\n"));
  const result = await search(root, "sample");
  assert.equal(result.truncated, true);
  assert.equal(result.matches.length, 50);
  assert.equal(result.matches[49].line, 50);
  assert.equal(result.matches[0].text, "x".repeat(80) + "sample" + "y".repeat(80));
});

test("rejects empty, multiline, oversized and unsupported search inputs", async t => {
  const { root } = await fixture(t);
  for (const query of ["", " ", null, 2, "one\ntwo", "foo\0bar", "a".repeat(257)])
    await assert.rejects(searchWorkspace({ query }, root), /single-line literal/);
  await assert.rejects(searchWorkspace({ query: "a", mode: "invalid" }, root), /text or path/);
});
