const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {listDirectory, previewFile, findFiles, findText} = require("../workspace-files.cjs");

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-tree-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const workspace = path.join(tmp,"project"), other = path.join(tmp,"other");
  await fs.mkdir(workspace);
  await fs.mkdir(other);
  return {workspace,other};
}

test("directories list one level, sorted folders first, with scope-relative paths", async t => {
  const {workspace,other} = await fixture(t);
  await fs.mkdir(path.join(workspace,"src"));
  await fs.mkdir(path.join(workspace,".git"));
  await fs.writeFile(path.join(workspace,"src","index.js"),"export const n = 1;\n");
  await fs.writeFile(path.join(workspace,"readme.md"),"");
  await fs.writeFile(path.join(workspace,".gitignore"),"build\n");
  await fs.writeFile(path.join(other,"readme.md"),"another worktree");
  const root = await listDirectory(workspace);
  assert.equal(root.truncated,false);
  assert.equal(root.entries[0].name,"src");
  assert.deepEqual(root.entries.map(e => e.path).sort(),[".gitignore","readme.md","src"]);
  assert.deepEqual(await listDirectory(workspace,"src"),{path:"src",truncated:false,nextCursor:null,
    entries:[{name:"index.js",path:"src/index.js",kind:"file"}]});
  assert.equal((await previewFile(workspace,"readme.md")).text,"");
  assert.equal((await previewFile(other,"readme.md")).text,"another worktree");
  await assert.rejects(listDirectory(workspace,"readme.md"),/folder/);
  await assert.rejects(previewFile(workspace,"src"),/regular workspace file/);
  await fs.unlink(path.join(workspace,"readme.md"));
  await assert.rejects(previewFile(workspace,"readme.md"),/no longer exists/);
});

test("Quick Open ranks filenames, accepts scoped paths and line numbers, and skips aliases", async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  const find = query => findFiles(workspace,query,searchWorkspace);
  await Promise.all(["src","tests"].map(dir => fs.mkdir(path.join(workspace,dir))));
  for (const file of ["src/total.js","tests/total.js","tests/total.js.old"])
    await fs.writeFile(path.join(workspace,file),"sample");
  const external = path.join(other,"external-total.js");
  await fs.writeFile(external,"external");
  await fs.link(external,path.join(workspace,"alias-total.js"));
  const result = await find("TOTAL.js:42");
  assert.equal(result.line,42);
  assert.deepEqual(result.paths.slice(0,2).sort(),["src/total.js","tests/total.js"]);
  assert.deepEqual(result.paths.slice(2),["tests/total.js.old"]);
  assert.deepEqual((await find("src\\total.js:8")).paths,["src/total.js"]);
  assert.deepEqual((await find("src/")).paths,["src/total.js"]);
  for (const query of ["../","/absolute",".git/config","total.js:0","total.js:-2","total.js:2:3"]) await assert.rejects(find(query));
});

test("Quick Open can open a root filename when the checkout cannot be searched", async t => {
  const {workspace} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  await fs.writeFile(path.join(workspace,".git"),"gitdir: missing-worktree-metadata\n");
  await fs.writeFile(path.join(workspace,"notes.txt"),"local notes\n");
  const found = await findFiles(workspace,"notes.txt:1",searchWorkspace);
  assert.deepEqual(found,{paths:["notes.txt"],line:1,truncated:true});
  await assert.rejects(findFiles(workspace,"absent",searchWorkspace));
});

test("content results return previewable lines in the active workspace and skip aliases", async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  await fs.writeFile(path.join(workspace,"tasks.js"),"const first = true;\nrunTask(first);\n");
  await fs.writeFile(path.join(other,"tasks.js"),"runTask(other);\n");
  await fs.link(path.join(other,"tasks.js"),path.join(workspace,"alias.js"));
  const found = await findText(workspace,"runTask",searchWorkspace);
  assert.deepEqual(found,{matches:[{path:"tasks.js",line:2,column:1,snippetOffset:0,text:"runTask(first);"}],truncated:false});
  await assert.rejects(findText(workspace,"runTask",searchWorkspace,AbortSignal.abort()),/abort/i);
});

test("preview bounds bytes, handles UTF-8 boundaries and rejects binary or invalid text", async t => {
  const {workspace} = await fixture(t);
  const ref = "example.txt", file = path.join(workspace,ref);
  const text = "const example = '🙂';\r\n";
  await fs.writeFile(file,text);
  assert.deepEqual(await previewFile(workspace,ref),{path:ref,text,size:Buffer.byteLength(text),truncated:false});
  const prefix = "x".repeat(65535);
  await fs.writeFile(file,prefix+"🙂more");
  const preview = await previewFile(workspace,ref);
  assert.equal(preview.text,prefix);
  assert.equal(preview.size,65543);
  assert.equal(preview.truncated,true);
  for (const invalid of [Buffer.from("one\0two"),Buffer.from([0xff]),Buffer.from([0xf0,0x9f])]) {
    await fs.writeFile(file,invalid);
    await assert.rejects(previewFile(workspace,ref),/UTF-8 text files/);
  }
});

test("Find in files returns previewable literal matches with exact source and snippet columns",async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  const prefix = "x".repeat(90) + " bookkeeper ";
  await fs.writeFile(path.join(workspace,"report.txt"),"header\r" + prefix + "book confirmed\r\n");
  const external = path.join(other,"external.txt");
  await fs.writeFile(external,"book");
  await fs.link(external,path.join(workspace,"alias.txt"));
  await fs.writeFile(path.join(workspace,".hidden.txt"),"book");
  await fs.writeFile(path.join(workspace,"binary.dat"),"book\u0003");
  const {matches,truncated} = await findText(workspace,"book",searchWorkspace);
  assert.equal(truncated,false);
  assert.equal(matches.length,1);
  assert.deepEqual(matches[0],{path:"report.txt",line:2,column:prefix.length+1,
    text:prefix.slice(-80) + "book confirmed",snippetOffset:80});
  await assert.rejects(findText(workspace,"x\ny",searchWorkspace),/single-line literal/);
});

test("a recorded change opens a bounded range with absolute line numbers for attachments",async t => {
  const {workspace} = await fixture(t);
  const {readText} = await import("../../../packages/engine/text-file.js");
  const {selectionFromPreview} = await import("../../../packages/engine/attachments.js");
  const ref = "large.txt", needle = "line 30000";
  await fs.writeFile(path.join(workspace,ref),Array.from({length:30030},(_,i)=>`line ${i+1}\r\n`).join(""));
  const page = await previewFile(workspace,ref,30000,readText);
  assert.equal(page.firstLine,29980);
  assert.equal(page.truncated,true);
  const start = page.text.indexOf(needle);
  const excerpt = selectionFromPreview(ref,page.text,start,start+needle.length,page.firstLine);
  assert.equal(excerpt.startLine,30000);
  assert.equal(excerpt.text,needle);
  const beyond = await previewFile(workspace,ref,90000,readText);
  assert.ok(beyond.text.startsWith("line 1\r\n"));
});

test("Quick Open reaches a short line next to a line exceeding the range budget", async t => {
  const {workspace} = await fixture(t);
  const {readText} = await import("../../../packages/engine/text-file.js");
  const ref = "generated.txt";
  const large = "x".repeat(512 * 1024);
  for (const lines of [[large,"target","end"], ["heading","target",large]]) {
    await fs.writeFile(path.join(workspace,ref),lines.join("\r\n"));
    const preview = await previewFile(workspace,ref,2,readText);
    assert.equal(preview.firstLine,2);
    assert.equal(preview.text,"target\r\n");
    assert.equal(preview.truncated,true);
  }
});

test("tree actions reject traversal, metadata and aliased paths",async t => {
  const {workspace,other} = await fixture(t);
  await fs.writeFile(path.join(other,"outside.txt"),"outside");
  await fs.symlink(other,path.join(workspace,"link"),process.platform==="win32"?"junction":"dir");
  assert.deepEqual((await listDirectory(workspace)).entries,[]);
  await assert.rejects(listDirectory(workspace,"link"),/Linked paths/);
  await assert.rejects(previewFile(workspace,"link/outside.txt"),/Linked paths/);
  await fs.link(path.join(other,"outside.txt"),path.join(workspace,"alias"));
  await assert.rejects(previewFile(workspace,"alias"),/without aliases/);
  for (const ref of [".git/config",".GIT/index","src/../other","/absolute","C:/drive","src\\..\\secrets","x:stream","./foo","a//b"]) {
    await assert.rejects(previewFile(workspace,ref),/inside the current workspace/);
    await assert.rejects(listDirectory(workspace,ref),/inside the current workspace/);
  }
  await assert.rejects(listDirectory(undefined),/Choose a workspace/);
  await assert.rejects(previewFile(workspace,""),/inside the current workspace/);
});

test("large directories page through every accessible entry and reject stale cursors", async t => {
  const {workspace,other} = await fixture(t);
  for (let group = 0; group < 11; group++) {
    await Promise.all(Array.from({length:50},(_,i) => {
      const name = "item"+(group*50+i);
      return fs.writeFile(path.join(workspace,name),name);
    }));
  }
  await fs.mkdir(path.join(workspace,".git"));
  await fs.symlink(other,path.join(workspace,"link"),process.platform==="win32"?"junction":"dir");
  const first = await listDirectory(workspace);
  assert.equal(first.entries.length,500);
  assert.equal(first.truncated,true);
  assert.equal(typeof first.nextCursor,"string");
  await assert.rejects(listDirectory(other,"",first.nextCursor),/Refresh/);
  await assert.rejects(listDirectory(workspace,"link",first.nextCursor),/Refresh/);
  await assert.rejects(listDirectory(workspace,"","invalid"),/Refresh/);
  const last = await listDirectory(workspace,"",first.nextCursor);
  assert.equal(last.entries.length,50);
  assert.equal(last.truncated,false);
  assert.equal(last.nextCursor,null);
  const paths = [...first.entries,...last.entries].map(entry => entry.path);
  assert.deepEqual(new Set(paths),new Set(Array.from({length:550},(_,i) => "item"+i)));
  assert.equal((await previewFile(workspace,last.entries[0].path)).text,last.entries[0].path);
  await assert.rejects(listDirectory(workspace,"",first.nextCursor),/Refresh/);
  const changed = await listDirectory(workspace);
  await fs.writeFile(path.join(workspace,"new-child"),"");
  await fs.utimes(workspace,new Date("2020-01-02"),new Date("2020-01-02"));
  await assert.rejects(listDirectory(workspace,"",changed.nextCursor),/folder changed/);
});
