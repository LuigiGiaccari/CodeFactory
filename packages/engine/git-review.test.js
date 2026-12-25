import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {git} from "./worktrees.js";
import {listProjectDiffGroups,listProjectDiffs,readProjectDiff,matchProjectHunk,projectDiffHunks} from "./git-review.js";

test("Git attachment refresh keeps the original range and context, refusing ambiguous or incomplete changes",()=>{
  const saved="@@ -9,2 +9,2 @@\n context\n-old\n+first";
  const updated="@@ -9,2 +12,3 @@\n context\n-old\n+second\n+third";
  const other="@@ -1 +1,4 @@\n-x\n+y\n+y\n+y\n+y";
  const diff=("diff --git a/file b/file\n"+other+"\n"+updated+"\n").replaceAll("\n","\r\n");
  assert.deepEqual(projectDiffHunks({diff}),[other,updated]);
  assert.equal(matchProjectHunk({diff},saved),updated);
  assert.equal(matchProjectHunk({diff:"@@ -0,0 +1,2 @@\n+one\n+two"},"@@ -0,0 +1,1 @@\n+one"),"@@ -0,0 +1,2 @@\n+one\n+two");
  for (const result of [{diff:other},{diff:updated.replace("-old","-different")},
      {diff:updated+"\n"+updated},{diff,truncated:true},{diff:""}])
    assert.throws(()=>matchProjectHunk(result,saved),/Choose the change again/);
});

test("the diff drawer can filter paths beyond the file tree summary limit",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-diff-groups-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await git(root,["init","-q"]);
  const names=Array.from({length:2001},(_,i)=>String(i).padStart(4,"0")+".txt");
  for (let i=0;i<names.length;i+=50)
    await Promise.all(names.slice(i,i+50).map(name=>fs.writeFile(path.join(root,name),"")));
  const summary=await listProjectDiffs(root);
  assert.equal(summary.truncated,true);
  assert.equal(summary.files.length,2000);
  const groups=await listProjectDiffGroups(root);
  assert.deepEqual(groups.untracked,names);
});

test("project diffs distinguish index, working tree and untracked changes within a project folder",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-project-diff-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await assert.rejects(listProjectDiffs(root),/Open a Git working tree/);
  await git(root,["init","-q"]);
  const project=path.join(root,"selected");
  await fs.mkdir(project);
  assert.deepEqual(await listProjectDiffs(project),{files:[],truncated:false});
  const name=process.platform==="win32" ? "file[0].txt" : "file:[0]\\notes.txt";
  const file=path.join(project,name);
  await fs.writeFile(path.join(root,"outside.txt"),"other project");
  await fs.writeFile(file,"index contents\n");
  await git(project,["--literal-pathspecs","add","--",name]);
  await fs.writeFile(file,"working contents\n");
  await fs.writeFile(path.join(project,"new file.txt"),"new contents\n");
  assert.deepEqual(await listProjectDiffs(project),{files:[{path:name,kind:"staged"},
    {path:name,kind:"unstaged"},{path:"new file.txt",kind:"untracked"}],truncated:false});
  const binary=process.platform==="win32" ? "image.bin" : "image\t1\n2.bin";
  await fs.writeFile(path.join(project,binary),Buffer.from([1,0,2]));
  await git(project,["add","--",binary]);
  const listing=await listProjectDiffGroups(project,undefined,{lineCounts:true});
  assert.deepEqual(listing.staged,[name,binary]);
  assert.deepEqual(listing.unstaged,[name]);
  assert.deepEqual(listing.untracked,["new file.txt"]);
  assert.deepEqual(listing.lineCounts,{
    staged:{[name]:{added:1,removed:0}},
    unstaged:{[name]:{added:1,removed:1}}
  });
  assert.match((await readProjectDiff(project,"staged",name)).diff,/\+index contents/);
  assert.deepEqual((await readProjectDiff(project,"staged",name)).workingChanges,[{first:1,count:1,replacement:1}]);
  const search=await readProjectDiff(project,"staged",name,undefined,{complete:true,workingLines:false});
  assert.equal(search.workingChanges,undefined);
  assert.match(search.diff,/\+index contents/);
  assert.match((await readProjectDiff(project,"unstaged",name)).diff,/-index contents\n\+working contents/);
  assert.match((await readProjectDiff(project,"untracked","new file.txt")).diff,/\+new contents/);
  await assert.rejects(readProjectDiff(project,"untracked","../outside.txt"),/relative file/);
  await assert.rejects(readProjectDiff(project,"untracked",name),/no longer available/);
  await fs.writeFile(path.join(project,"new file.txt"),"line\n".repeat(3000));
  const large=await readProjectDiff(project,"untracked","new file.txt");
  assert.equal(large.truncated,true);
  assert.equal(large.diff.split("\n").length,2000);
  assert.equal(large.lineCount,3001);
  assert.equal(large.revision,undefined);
  const expand=()=>readProjectDiff(project,"untracked","new file.txt",undefined,{expandedRevision:large.continuation});
  const full=await expand();
  assert.equal(full.diff.split("\n").length,3001);
  assert.equal(full.revision,large.continuation);
  await fs.writeFile(path.join(project,"new file.txt"),"line\n".repeat(2999)+"edit\n");
  const stale=await expand();
  assert.equal(stale.diff,large.diff);
  assert.notEqual(stale.continuation,large.continuation);
  assert.equal(stale.revision,undefined);
  const checked=await readProjectDiff(project,"untracked","new file.txt",undefined,{complete:true});
  assert.equal(checked.revision,stale.continuation);
  assert.ok(checked.diff.endsWith("+edit"));
  await fs.writeFile(path.join(project,"new file.txt"),"line\n".repeat(14000));
  assert.match((await expand()).notice,/64 KiB/);
  assert.equal((await readProjectDiff(project,"staged",binary)).revision,undefined);
  if (process.platform!=="win32") {
    const other="draft:\\\\name";
    await fs.writeFile(path.join(project,other),"literal file name");
    assert.match((await readProjectDiff(project,"untracked",other)).diff,/literal file name/);
  }
  await fs.unlink(file);
  assert.equal((await readProjectDiff(project,"staged",name)).workingChanges,null);
  assert.match((await readProjectDiff(project,"unstaged",name)).diff,/-index contents/);
});
