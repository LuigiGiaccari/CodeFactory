const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {treeOperation, listDirectory, previewFile, previewForDisplay, displayDocument, documentResponse, findFiles, findText, searchRepositories, findInRepositories,
  attachmentRange,attachmentSource,discoverDiffRepositories,diffRepositoryRoot,searchExcerpt} = require("../workspace-files.cjs");

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-tree-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const workspace = path.join(tmp,"project"), other = path.join(tmp,"other");
  await fs.mkdir(workspace);
  await fs.mkdir(other);
  return {workspace,other};
}

test("document origins serve current files and workspace assets within the preview limit", async t => {
  const {workspace} = await fixture(t);
  await fs.writeFile(path.join(workspace,"report.HTML"),"<h1>Report</h1>");
  await fs.writeFile(path.join(workspace,"report.css"),"h1 {color:teal}");
  await fs.writeFile(path.join(workspace,"notes.txt"),"Notes");
  const file = await previewForDisplay(workspace,"report.HTML");
  const doc = displayDocument(workspace,file,true);
  const load = (name,document=doc) => documentResponse(document,new URL(name,document.display.url));
  assert.equal(doc.display.kind,"html");
  assert.equal(await (await load(doc.display.url)).text(),file.text);
  assert.match((await load("report.css")).headers.get("Content-Type"),/^text\/css/);
  assert.equal((await load("notes.txt")).status,404);
  assert.equal((await load("report.css",displayDocument(workspace,file,false))).status,404);
  await fs.appendFile(path.join(workspace,"report.HTML")," changed");
  assert.equal((await load(doc.display.url)).status,409);
  await fs.writeFile(path.join(workspace,"large.png"),"");
  await fs.truncate(path.join(workspace,"large.png"),16 * 1024 * 1024 + 1);
  await assert.rejects(previewForDisplay(workspace,"large.png"),/16 MiB/);
});

test("checking file destinations is non-mutating and committing checks for conflicts again", async t => {
  const {workspace}=await fixture(t);
  await fs.mkdir(path.join(workspace,"west"));
  await fs.writeFile(path.join(workspace,"config.json"),"original");
  const source={ref:"config.json",directory:false};
  const move={command:"move",ref:"west",directory:true,name:"config.json",source};
  const dest=path.join(workspace,"west","config.json");
  const check=request=>treeOperation(workspace,{...request,checkOnly:true},{});
  for (const command of ["move","copy","newFile","newFolder"]) await check({...move,command});
  await check({...source,command:"rename",name:"other.json"});
  await assert.rejects(fs.stat(dest),{code:"ENOENT"});
  await assert.rejects(check({...move,name:"../outside"}),/valid file/);
  await assert.rejects(check({...source,command:"delete"}),/destination/);
  await fs.writeFile(dest,"other");
  await assert.rejects(check(move),/already exists/);
  await assert.rejects(treeOperation(workspace,move,{}),/already exists/);
  assert.equal(await fs.readFile(dest,"utf8"),"other");
  assert.equal(await fs.readFile(path.join(workspace,"config.json"),"utf8"),"original");
});

test("new files preview only missing folders and reject stale paths or linked parents",async t=>{
  const {workspace,other}=await fixture(t);
  const run=request=>treeOperation(workspace,{command:"newFile",directory:true,ref:"",...request},{});
  const name="east/metrics/daily.json", check=()=>run({name,checkOnly:true});
  const first=await check();
  assert.deepEqual(first.folders,["east","east/metrics"]);
  assert.deepEqual(await fs.readdir(workspace),[]);
  await fs.mkdir(path.join(workspace,"east"));
  await assert.rejects(run({name,...first}),/destination changed/);
  await run({name,...await check()});
  assert.equal(await fs.readFile(path.join(workspace,name),"utf8"),"");
  await assert.rejects(check(),/already exists/);
  for (const bad of ["/file","../file","east/../file","east/.git/config","east//file"])
    await assert.rejects(run({name:bad,checkOnly:true}),/valid file path/);
  await fs.symlink(other,path.join(workspace,"east","link"),"junction");
  await assert.rejects(run({name:"east/link/x/a.js",checkOnly:true}),/Linked/);
  const preview=await run({command:"inspectTrash",ref:"east"});
  assert.deepEqual(preview,{paths:[name],partial:true});
});

test("a suggested duplicate avoids existing copies and never reserves the filename",async t=>{
  const {workspace}=await fixture(t);
  for (const name of ["sample.js","sample-copy.js"]) await fs.writeFile(path.join(workspace,name),name);
  const source={ref:"sample.js",directory:false};
  const run=options=>treeOperation(workspace,{command:"copy",ref:"",directory:true,source,name:source.ref,...options},{});
  const {suggestion}=await run({checkOnly:true,suggestCopy:true});
  assert.equal(suggestion,"sample-copy-2.js");
  await fs.writeFile(path.join(workspace,suggestion),"taken",{flag:"wx"});
  await assert.rejects(run({name:suggestion}),/already exists/);
  assert.equal(await fs.readFile(path.join(workspace,suggestion),"utf8"),"taken");
});

test("existing case alone can change on a verified Windows file",{skip:process.platform!=="win32"},async t=>{
  const {workspace}=await fixture(t);
  await fs.writeFile(path.join(workspace,"sample.js"),"data");
  const run=checkOnly=>treeOperation(workspace,{command:"rename",ref:"sample.js",directory:false,name:"Sample.js",checkOnly},{});
  await run(true);
  await run(false);
  assert.deepEqual(await fs.readdir(workspace),["Sample.js"]);
});

test("file search honors exclusions after inclusive patterns and accepts exclusions alone",async t=>{
  const {workspace}=await fixture(t);
  const {searchWorkspace}=await import("../../../packages/engine/search.js");
  const paths=async fileGlob=>(await findText(workspace,"alarm",searchWorkspace,undefined,undefined,{fileGlob})).matches.map(m=>m.path).sort();
  for (const name of ["a.js","b.js","c.ts"]) await fs.writeFile(path.join(workspace,name),"alarm");
  assert.deepEqual(await paths("*.js, !b.js"),["a.js"]);
  assert.deepEqual(await paths("!b.js, *.js, *.ts"),["a.js","c.ts"]);
  assert.deepEqual(await paths("!*.js"),["c.ts"]);
  await assert.rejects(paths("*.js, !"),/after !/);
});

test("successful moves report workspace-relative paths and the exact file revisions",async t=>{
  const {workspace}=await fixture(t);
  await fs.mkdir(path.join(workspace,"east"));
  await fs.mkdir(path.join(workspace,"west"));
  await fs.writeFile(path.join(workspace,"east","config.json"),"original");
  const first=await previewFile(workspace,"east/config.json");
  const request={command:"rename",ref:first.path,directory:false,name:"buoy.json"};
  assert.equal(await treeOperation(workspace,{...request,checkOnly:true},{}),undefined);
  const rename=await treeOperation(workspace,request,{});
  const second=await previewFile(workspace,"east/buoy.json");
  assert.deepEqual(rename,{from:first.path,to:second.path,directory:false,before:first.revision,after:second.revision});
  const move=await treeOperation(workspace,{command:"move",ref:"west",directory:true,name:"dock",source:{ref:"east",directory:true}},{});
  assert.deepEqual(move,{from:"east",to:"west/dock",directory:true});
  const moved=await treeOperation(workspace,{command:"move",ref:"",directory:true,name:"root.json",source:{ref:"west/dock/buoy.json",directory:false}},{});
  assert.equal(moved.to,"root.json");
  assert.equal((await previewFile(workspace,moved.to)).text,"original");
});

test("diff discovery finds checkouts two levels deep and rejects linked, missing and out-of-scope roots", async t => {
  const {workspace,other} = await fixture(t);
  const link=process.platform==="win32" ? "junction" : "dir";
  for (const root of [other,...["North","team/South","team/group/deep","North/sub"].map(ref=>path.join(workspace,ref))]) {
    await fs.mkdir(path.join(root,".git"),{recursive:true});
    await fs.writeFile(path.join(root,".git","HEAD"),"ref: refs/heads/main\n");
  }
  await fs.symlink(other,path.join(workspace,"alias"),link);
  await fs.mkdir(path.join(workspace,"metadata"));
  await fs.symlink(path.join(other,".git"),path.join(workspace,"metadata",".git"),link);
  await fs.mkdir(path.join(workspace,"external"));
  await fs.writeFile(path.join(workspace,"external",".git"),"gitdir: "+path.join(other,".git"));
  assert.deepEqual(await discoverDiffRepositories(workspace),{repositories:["North","team/South"],limited:false});
  assert.equal(await diffRepositoryRoot(workspace,"team/South"),await fs.realpath(path.join(workspace,"team","South")));
  for (const ref of ["",other,"../other","alias","metadata","external","team/group/deep","team/.git"])
    await assert.rejects(diffRepositoryRoot(workspace,ref));
  await fs.rename(path.join(workspace,"North"),path.join(workspace,"West"));
  await fs.symlink(other,path.join(workspace,"North"),link);
  await assert.rejects(diffRepositoryRoot(workspace,"North"),/Linked/);
  await assert.rejects(discoverDiffRepositories(workspace,AbortSignal.abort()),{name:"AbortError"});
});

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
  for (const relative of ["./src/total.js:8",".\\src\\total.js:8"]) {
    assert.deepEqual(await find(relative),{paths:["src/total.js"],line:8,truncated:false});
  }
  assert.deepEqual((await find("src/")).paths,["src/total.js"]);
  assert.deepEqual(await find("src/total.js:2:3"),{paths:["src/total.js"],line:2,column:3,truncated:false});
  assert.deepEqual(await find("src/total.js:13-14"),{paths:["src/total.js"],line:13,endLine:14,truncated:false});
  assert.equal((await find("src/total.js:100-355")).endLine,355);
  for (const range of ["1-","0-3","5-4","1-257","2-4:3","3--4","3-3.5","3-9007199254740992"])
    await assert.rejects(find("src/total.js:"+range));
  const absolute=path.join(workspace,"src","total.js");
  assert.deepEqual(await find(absolute+":42:3"),{paths:["src/total.js"],matchPath:"src/total.js",line:42,column:3,truncated:false});
  assert.deepEqual(await find('"'+absolute+'"'),await find(absolute));
  assert.deepEqual(await find('"'+absolute+'":42:3'),await find(absolute+":42:3"));
  await assert.rejects(find(external+":42:3"),/outside/);
  await assert.rejects(find(path.join(workspace,"absent","total.js")),/No file exists/);
  const folders=searchRepositories(workspace,[other]).map(entry=>({...entry,root:entry.repository || workspace}));
  const second=path.join(other,"scoped.js");
  await fs.writeFile(second,"sample");
  const found=await findInRepositories({action:"find",query:second+":42:3",repository:""},folders,searchWorkspace,new AbortController().signal,async()=>{});
  assert.deepEqual(found.files.map(f=>[f.repository,f.path]),[[other,"scoped.js"]]);
  assert.deepEqual([found.line,found.column],[42,3]);
  for (const query of ["../","/absolute",".git/config","total.js:0","total.js:-2","total.js:2:0","total.js:2:3:4"]) await assert.rejects(find(query));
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
  const {revision}=await previewFile(workspace,"tasks.js");
  assert.deepEqual(found,{matches:[{path:"tasks.js",line:2,column:1,snippetOffset:0,text:"runTask(first);",revision,
    anchor:{text:"runTask(first);",before:"const first = true;",after:""}}],truncated:false});
  await assert.rejects(findText(workspace,"runTask",searchWorkspace,AbortSignal.abort()),/abort/i);
});

test("chat repository search distinguishes identical paths, respects authorized roots and scopes large-file selections", async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  const roots = [workspace,other].map(root => path.join(root,"shared"));
  const missing = path.join(other,"disconnected");
  const folders = searchRepositories(roots[0],[roots[1],missing]).map(entry => ({...entry,root:entry.repository || roots[0]}));
  assert.deepEqual(folders.map(entry => entry.repositoryLabel),["project/shared","other/shared","disconnected"]);
  const run = (request,signal = new AbortController().signal) =>
    findInRepositories(request,folders,searchWorkspace,signal,root => fs.stat(root));
  for (const root of roots) {
    await fs.mkdir(path.join(root,"src"),{recursive:true});
    await fs.writeFile(path.join(root,"src","example.ts"),"// marker\n");
    await fs.writeFile(path.join(root,"src","large.ts"),"marker\n"+"x\n".repeat(265000));
  }
  const quick = await run({action:"find",allRepositories:true,query:"example.ts:1"});
  assert.deepEqual(quick.files,folders.slice(0,2).map(({repository,repositoryLabel}) => ({path:"src/example.ts",repository,repositoryLabel})));
  assert.equal(quick.line,1);
  assert.deepEqual(quick.unavailable,["disconnected"]);
  const ref = await run({action:"find",query:"other/shared::src/example.ts:13-14"});
  assert.deepEqual(ref.files,[{path:"src/example.ts",repository:roots[1],repositoryLabel:"other/shared"}]);
  assert.deepEqual([ref.line,ref.endLine],[13,14]);
  await assert.rejects(run({action:"find",query:"unknown::src/example.ts:13-14"}),/available chat folder/);
  await assert.rejects(run({action:"find",query:"other/shared::../src/example.ts:13-14"}),/inside/);
  const request = {action:"findText",query:"marker",folder:"src",fileGlob:"*.ts"};
  const combined = await run({...request,allRepositories:true});
  assert.deepEqual(combined.matches.map(({path,line,repository}) => [repository,path,line]),
    [["","src/example.ts",1],[roots[1],"src/example.ts",1]]);
  assert.deepEqual(combined.skippedFiles.map(({repository,path})=>[repository,path]),[["","src/large.ts"],[roots[1],"src/large.ts"]]);
  const one = await run({action:"findText",query:"marker",repository:roots[1],selectedPath:"src/large.ts"});
  assert.deepEqual(one.matches.map(({repository,path,line}) => [repository,path,line]),[[roots[1],"src/large.ts",1]]);
  await assert.rejects(run({...request,repository:other}),/from this conversation/);
  await assert.rejects(run({...request,allRepositories:true,selectedPath:"src/large.ts"}),/from this conversation/);
  await assert.rejects(run({...request,allRepositories:true},AbortSignal.abort()),/abort/i);
});

test("repository labels remain usable as relative selection paths for drive roots and duplicate drive suffixes", async () => {
  const {selectionFromPreview} = await import("../../../packages/engine/attachments.js");
  const folders = searchRepositories("C:/shared",["D:/shared","E:/","/"]);
  assert.deepEqual(folders.map(entry=>entry.repositoryLabel),["Drive C/shared","Drive D/shared","Drive E","Filesystem root"]);
  for (const {repositoryLabel} of folders) {
    const name=repositoryLabel+"/example.ts";
    assert.equal(selectionFromPreview(name,"test",0,4).name,name);
  }
});

test("paged text search keeps repository, filter and column across batch boundaries", async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  const roots = searchRepositories(workspace,[other]).map(item=>({...item,root:item.repository || workspace}));
  const term = "signal", request = {action:"findText",query:term,allRepositories:true,folder:"src",fileGlob:"*.ts"};
  const signal = new AbortController().signal;
  for (const root of [workspace,other]) {
    await fs.mkdir(path.join(root,"src"));
    await fs.writeFile(path.join(root,"src","excluded.txt"),term);
  }
  await fs.writeFile(path.join(workspace,"src","sample.ts"),(term+" ").repeat(50));
  const second = path.join(other,"src","sample.ts");
  await fs.writeFile(second,"// Header\r\n" + (term+" ").repeat(55)+"\r\n"+term);
  const run = cursor => findInRepositories(request,roots,searchWorkspace,signal,root=>fs.stat(root),cursor);
  const first = await run();
  assert.equal(first.matches.length,50);
  assert.ok(first.matches.every(match=>match.repository===""));
  const next = await run(first.nextCursor);
  assert.ok(next.matches.every(match=>match.repository===other && match.line===2));
  assert.equal(next.matches.length,50);
  const last = await run(next.nextCursor);
  assert.deepEqual(last.matches.map(match=>[match.line,match.column]),[[2,351],[2,358],[2,365],[2,372],[2,379],[3,1]]);
  assert.equal(last.nextCursor,undefined);
  assert.equal(last.truncated,false);
  await fs.appendFile(second,".");
  await assert.rejects(run(next.nextCursor),/changed/);
});

test("preview bounds bytes, handles UTF-8 boundaries and rejects binary or invalid text", async t => {
  const {workspace} = await fixture(t);
  const ref = "example.txt", file = path.join(workspace,ref);
  const text = "const example = '🙂';\r\n";
  await fs.writeFile(file,text);
  const {revision,...contents} = await previewFile(workspace,ref);
  assert.ok(revision);
  assert.deepEqual(contents,{path:ref,text,size:Buffer.byteLength(text),truncated:false});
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
  assert.deepEqual(matches.map(match=>match.column),[prefix.indexOf("book")+1,prefix.length+1]);
  assert.deepEqual(matches[1],{path:"report.txt",line:2,column:prefix.length+1,revision:(await previewFile(workspace,"report.txt")).revision,
    text:prefix.slice(-80) + "book confirmed",snippetOffset:80,anchor:{text:prefix+"book confirmed",before:"header",after:""}});
  await assert.rejects(findText(workspace,"x\ny",searchWorkspace),/single-line literal/);
});

test("search excerpts preserve full lines, source ranges and original file versions",async t=>{
  const {workspace}=await fixture(t);
  const {searchWorkspace}=await import("../../../packages/engine/search.js");
  const {selectionFromPreview}=await import("../../../packages/engine/attachments.js");
  const {readTextPage}=await import("../../../packages/engine/text-file.js");
  const name="sample.js", file=path.join(workspace,name), hit="marker"+"x".repeat(220);
  await fs.writeFile(file,"heading\r\n"+hit+"\r\nlast");
  const [match]=(await findText(workspace,"marker",searchWorkspace)).matches;
  assert.ok(match.text.length<hit.length);
  const excerpt=range=>searchExcerpt(workspace,{...match,startLine:2,endLine:6,...range},readTextPage,selectionFromPreview,"Project");
  const item=await excerpt();
  assert.equal(item.name,"Project/"+name);
  assert.deepEqual([item.startLine,item.endLine,item.text],[2,3,hit+"\r\nlast"]);
  assert.deepEqual(await attachmentSource(workspace,item,readTextPage),{text:item.text});
  const single=await excerpt({endLine:2});
  assert.equal(single.text,hit+"\r\n");
  assert.deepEqual(await attachmentSource(workspace,single,readTextPage),{text:single.text});
  await assert.rejects(excerpt({path:"../sample.js"}),/inside the current workspace/);
  await assert.rejects(excerpt({endLine:258}),/256 lines/);
  await fs.writeFile(file,"changed\r\n"+hit+"\r\nlast");
  await assert.rejects(excerpt(),/changed since the search/);
  await fs.writeFile(file,"a".repeat(65536)+"marker");
  const [long]=(await findText(workspace,"marker",searchWorkspace)).matches;
  await assert.rejects(excerpt({...long,startLine:1,endLine:1}),/64 KiB/);
  await fs.writeFile(file,"a\n".repeat(270000)+hit+"\n");
  const [late]=(await findText(workspace,"marker",searchWorkspace,undefined,name)).matches;
  const bounded=await excerpt({...late,startLine:late.line-1,endLine:late.line+2});
  assert.equal(bounded.text,"a\n"+hit+"\n");
  assert.deepEqual([bounded.startLine,bounded.endLine],[270000,270001]);
});

test("a recorded change opens a bounded range with absolute line numbers for attachments",async t => {
  const {workspace} = await fixture(t);
  const {readTextPage} = await import("../../../packages/engine/text-file.js");
  const {selectionFromPreview} = await import("../../../packages/engine/attachments.js");
  const ref = "large.txt", needle = "line 30000";
  await fs.writeFile(path.join(workspace,ref),Array.from({length:30030},(_,i)=>`line ${i+1}\r\n`).join(""));
  const page = await previewFile(workspace,ref,30000,readTextPage);
  assert.equal(page.firstLine,29980);
  assert.equal(page.lastLine,30030);
  assert.equal(page.hasNext,false);
  assert.equal(page.truncated,true);
  const start = page.text.indexOf(needle);
  const excerpt = selectionFromPreview(ref,page.text,start,start+needle.length,page.firstLine);
  assert.equal(excerpt.startLine,30000);
  assert.equal(excerpt.text,needle);
  const beyond = await previewFile(workspace,ref,90000,readTextPage);
  assert.ok(beyond.text.startsWith("line 1\r\n"));
});

test("attachment comparison rereads the selected columns, including a partial CRLF range",async t=>{
  const {workspace}=await fixture(t);
  const ref="reading.txt", file=path.join(workspace,ref);
  const text="Heading\r\nmargin = 0.12\r\nend and more\r\n";
  await fs.writeFile(file,text.replace("0.12","0.25"));
  const start=text.indexOf("margin"), end=text.indexOf(" and more");
  const sourceRange=attachmentRange({path:ref,text},start,end);
  const item={kind:"selection",startLine:2,endLine:3,sourceRange};
  assert.equal((await attachmentSource(workspace,item)).text,"margin = 0.25\r\nend");
  const needle={...item,text:"margin = 0.25\r\nend"};
  const moved="margin = 0.25\r\nend and more\r\n";
  await fs.writeFile(file,"Heading\r\nInserted\r\n"+moved+moved);
  assert.deepEqual((await attachmentSource(workspace,needle,undefined,undefined,true)).matches,[3,5]);
  await fs.writeFile(file,"Heading\r\nabbreviated\r\n");
  await assert.rejects(attachmentSource(workspace,item),/no longer/);
  await assert.rejects(attachmentSource(workspace,{sourcePath:"../reading.txt"}),/inside/);
});

test("Quick Open reaches a short line next to a line exceeding the range budget", async t => {
  const {workspace} = await fixture(t);
  const {readTextPage} = await import("../../../packages/engine/text-file.js");
  const ref = "generated.txt";
  const large = "x".repeat(512 * 1024);
  for (const lines of [[large,"target","end"], ["heading","target",large]]) {
    await fs.writeFile(path.join(workspace,ref),lines.join("\r\n"));
    const preview = await previewFile(workspace,ref,2,readTextPage);
    assert.ok(preview.firstLine <= 2 && preview.lastLine >= 2);
    assert.equal(preview.text.split("\r\n")[2-preview.firstLine],"target");
    assert.equal(preview.truncated,true);
  }
});

test("large-file content searches explain omissions and honor scope, cancellation and read limits",async t => {
  const {workspace,other} = await fixture(t);
  const {searchWorkspace} = await import("../../../packages/engine/search.js");
  const ref = "catalog.txt", marker = "reviewReleaseHandoff";
  const search = (file,signal) => findText(workspace,marker,searchWorkspace,signal,file);
  const rows = Array.from({length:4200},(_,i) => i === 899 ? marker : "a".repeat(155));
  const data = rows.join("\r\n");
  await fs.writeFile(path.join(workspace,ref),data);
  await fs.writeFile(path.join(workspace,".private"),data);
  await fs.writeFile(path.join(other,"external"),data);
  await fs.link(path.join(other,"external"),path.join(workspace,"alias"));
  const all = await search();
  assert.deepEqual(all.matches,[]);
  assert.equal(all.skippedCount,1);
  assert.deepEqual(all.skippedPaths,[ref]);
  const selected = await search(ref);
  assert.deepEqual(selected.matches.map(m => [m.path,m.line,m.column]),[[ref,900,1]]);
  assert.equal(selected.throughLine,4200);
  assert.equal(selected.truncated,false);
  for (const unsafe of [".private","alias","../other/external"]) await assert.rejects(search(unsafe));
  await assert.rejects(search(ref,AbortSignal.abort()),/abort/i);
  await fs.writeFile(path.join(workspace,ref),("x".repeat(1023)+"\n").repeat(8192)+marker);
  const partial = await search(ref);
  assert.deepEqual(partial.matches,[]);
  assert.equal(partial.byteLimited,true);
  assert.equal(partial.throughLine,8192);
});

test("large previews page in absolute complete lines and identify the final partial page",async t => {
  const {workspace} = await fixture(t);
  const {readTextPage} = await import("../../../packages/engine/text-file.js");
  const ref = "catalog.txt", lines = Array.from({length:1090},(_,i) => "Line "+(i+1)+" "+ "a".repeat(80));
  await fs.writeFile(path.join(workspace,ref),lines.join("\r\n")+"\r\n");
  const read = page => previewFile(workspace,ref,900,readTextPage,page);
  const anchor = await read();
  assert.deepEqual([anchor.firstLine,anchor.lastLine,anchor.hasNext],[880,1007,true]);
  const last = await read({startLine:1008,endLine:1135});
  assert.deepEqual([last.firstLine,last.lastLine,last.hasNext],[1008,1090,false]);
  assert.equal(last.text,lines.slice(1007).join("\r\n")+"\r\n");
  const back = await read({startLine:880,endLine:1007});
  assert.deepEqual(back,anchor);
  assert.equal((await read({startLine:1,endLine:256})).lastLine,256);
  await assert.rejects(read({startLine:1,endLine:257}),/256 lines/);

  const wide = "q".repeat(280 * 1024);
  await fs.writeFile(path.join(workspace,ref),[wide,wide,wide].join("\r\n"));
  const bounded = await read({startLine:1,endLine:128});
  assert.deepEqual([bounded.firstLine,bounded.lastLine,bounded.hasNext],[1,1,true]);
  assert.equal(bounded.text,wide+"\r\n");
  const previous = await read({startLine:1,endLine:2,alignEnd:true});
  assert.deepEqual([previous.firstLine,previous.lastLine,previous.hasNext],[2,2,true]);
  assert.equal(previous.text,wide+"\r\n");
  await fs.writeFile(path.join(workspace,ref),"q".repeat(524290));
  await assert.rejects(read({startLine:1,endLine:128}),/Line 1 exceeds the 512 KiB preview limit/);
  await fs.appendFile(path.join(workspace,ref),"\nshort target\n");
  const target = await previewFile(workspace,ref,2,readTextPage);
  assert.deepEqual([target.firstLine,target.lastLine,target.text],[2,2,"short target\n"]);
});

test("refreshing a shortened large file recovers when its visible page no longer exists",async t => {
  const {workspace} = await fixture(t);
  const {readTextPage} = await import("../../../packages/engine/text-file.js");
  const ref = "catalog.txt", file = path.join(workspace,ref);
  const row = value => value.padEnd(180,".") + "\n";
  await fs.writeFile(file,row("Original").repeat(1200));
  const original = await previewFile(workspace,ref,900,readTextPage);
  const page = {startLine:original.firstLine,endLine:original.lastLine,refresh:true};
  await fs.writeFile(file,row("Updated").repeat(1100));
  const retained = await previewFile(workspace,ref,900,readTextPage,page);
  assert.equal(retained.firstLine,880);
  assert.ok(retained.text.startsWith("Updated"));
  await fs.writeFile(file,row("Shortened").repeat(500));
  const refreshed = await previewFile(workspace,ref,900,readTextPage,page);
  assert.equal(refreshed.firstLine,1);
  assert.ok(refreshed.text.startsWith("Shortened"));
  assert.match(refreshed.rangeNotice,/previous page/i);
  await assert.rejects(previewFile(workspace,ref,900,readTextPage,{startLine:880,endLine:1007}),/beyond the end/);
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
