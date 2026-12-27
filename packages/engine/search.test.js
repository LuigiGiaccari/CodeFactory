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
async function search(root, query, mode, filters = {}) {
  return JSON.parse(await searchWorkspace({ query, mode, ...filters }, root));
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

test("desktop search options preserve source offsets across pages and respect Unicode identifier boundaries",async t=>{
  const {root}=await fixture(t);
  await write(root,"choices.txt","Worker, workerPool, éworker, worker_1, $worker, worker. WORKER\r\n[a+b]");
  const find=async(query,options)=>JSON.parse(await searchWorkspace({query},root,undefined,{previewLocations:true,...options}));
  const options={matchCase:false,wholeWord:true,pageSize:2};
  const first=await find("worker",options);
  assert.deepEqual(first.matches.map(hit=>hit.column),[1,49]);
  const second=await find("worker",{...options,cursor:first.nextCursor});
  assert.deepEqual(second.matches.map(hit=>hit.column),[57]);
  assert.equal(second.nextCursor,undefined);
  assert.deepEqual((await find("worker",{wholeWord:true})).matches.map(hit=>hit.column),[49]);
  assert.deepEqual((await find("[A+B]",options)).matches.map(hit=>hit.line),[2]);
});

test("path search accepts native relative paths while text search keeps separators literal", async t => {
  const { root } = await fixture(t);
  const native = path.join("lib","widget.ts");
  await write(root,"lib/widget.ts","export const widget = 1;");
  await write(root,"notes.txt",String.raw`lib\widget.ts`);
  for (const query of [native,"."+path.sep+native,"./lib/widget.ts"])
    assert.deepEqual((await search(root,query,"path")).matches,[{path:"lib/widget.ts"}]);
  assert.deepEqual((await search(root,String.raw`lib\widget.ts`,"text")).matches.map(hit=>hit.path),["notes.txt"]);
  assert.deepEqual((await search(root,"lib/widget.ts","text")).matches,[]);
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
  for (const folder of ["../private-settings", "/private", "C:\\private", ".local", "nested/dist", "linked", "nested-checkout"])
    await assert.rejects(search(root, privateData, "text", { folder }), /folder|nested checkout/);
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
  const scoped = await search(root, "find-me", "text", { folder: "project", fileGlob: "*.CACHE" });
  assert.deepEqual(scoped.matches.map(match => match.path).sort(), ["project/keep.cache","project/tracked.cache"]);
  const searchFile = selectedPath => searchWorkspace({query:"find-me"},sub,undefined,{previewLocations:true,selectedPath});
  await assert.rejects(searchFile("ignore.cache"),/non-ignored/);
  assert.deepEqual(JSON.parse(await searchFile("tracked.cache")).matches.map(match => match.path),["tracked.cache"]);
  await write(sub, "[one]/a.js", "find-me");
  await write(sub, "o/b.js", "find-me");
  assert.deepEqual((await search(sub, "find-me", "text", { folder: "[one]" })).matches.map(m => m.path), ["[one]/a.js"]);
});

test("folder and filename glob narrow both modes before results are collected", async t => {
  const { root } = await fixture(t);
  for (const name of ["top.c", "src/a.c", "src/lib/b.C", "src/misc/ab.c", "src/misc/a.h", "other/lib/d.c"])
    await write(root, name, "find this");
  const filters = { folder: "./src/", fileGlob: "?.c" };
  for (const [mode, query] of [["text", "find this"], ["path", ".c"]]) {
    const result = await search(root, query, mode, filters);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.matches.map(m => m.path).sort(), ["src/a.c", "src/lib/b.C"]);
  }
});

test("exact symbol occurrences displace earlier substring hits even after the result limit", async t => {
  const { root } = await fixture(t);
  const prefix = "module.$valueExtended " + "x".repeat(90);
  await write(root, "source.js", [...Array(55).fill("module.$valueExtended"), prefix + " module.$value();"].join("\n"));
  const result = await search(root, "module.$value");
  assert.equal(result.truncated, true);
  assert.equal(result.matches.length, 50);
  assert.equal(result.matches[0].line, 56);
  assert.ok(result.matches[0].text.endsWith(" module.$value();"));
  assert.ok(!result.matches[0].text.includes("Extended"));
  assert.equal(result.matches.at(-1).line, 49);
});

test("path search prefers exact filenames and stems over directory and substring hits", async t => {
  const { root } = await fixture(t);
  for (const name of ["prefixMesh.js", "mesh-docs/start.md", "lib/Mesh.js", "tools/mesh"])
    await write(root, name, "");
  const result = await search(root, "MESH", "path");
  assert.deepEqual(result.matches.slice(0, 2), [{ path:"tools/mesh" }, { path:"lib/Mesh.js" }]);
  assert.equal(result.matches.length, 4);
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
  for (const fileGlob of ["", null, "dir/*.js", "..\\*.js", "a".repeat(257)])
    await assert.rejects(search(root, "a", "path", { fileGlob }), /filename glob/);
});

test("desktop filename lists filter once and capture bounded line anchors for refresh",async t=>{
  const {root}=await fixture(t);
  await write(root,"choices.ts","before\r\nneedle\r\nafter");
  await write(root,"choices.js","needle");
  await write(root,"choices.md","needle");
  const find=async fileGlob=>JSON.parse(await searchWorkspace({query:"needle",fileGlob},root,undefined,{previewLocations:true}));
  const {matches}=await find("*.js, *.ts, choices.js");
  assert.deepEqual(matches.map(m=>m.path).sort(),["choices.js","choices.ts"]);
  assert.deepEqual(matches.find(m=>m.path.endsWith(".ts")).anchor,{text:"needle",before:"before",after:"after"});
  await assert.rejects(find("*.js,,*.ts"),/empty patterns/);
  await write(root,"east/urgent.js","needle");
  await write(root,"west/urgent.js","needle");
  const filtered=await find("*.js, !east/urg*.js");
  assert.deepEqual(filtered.excludedPaths,["east/urgent.js"]);
  assert.deepEqual(filtered.matches.map(m=>m.path).sort(),["choices.js","west/urgent.js"]);
  await assert.rejects(find("!../hidden"),/workspace-relative/);
});
