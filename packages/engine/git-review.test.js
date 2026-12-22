import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {git} from "./worktrees.js";
import {listProjectDiffGroups,listProjectDiffs,readProjectDiff} from "./git-review.js";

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
  assert.match((await readProjectDiff(project,"staged",name)).diff,/\+index contents/);
  assert.deepEqual((await readProjectDiff(project,"staged",name)).workingChanges,[{first:1,count:1,replacement:1}]);
  assert.match((await readProjectDiff(project,"unstaged",name)).diff,/-index contents\n\+working contents/);
  assert.match((await readProjectDiff(project,"untracked","new file.txt")).diff,/\+new contents/);
  await assert.rejects(readProjectDiff(project,"untracked","../outside.txt"),/relative file/);
  await assert.rejects(readProjectDiff(project,"untracked",name),/no longer available/);
  await fs.writeFile(path.join(project,"new file.txt"),"line\n".repeat(3000));
  const large=await readProjectDiff(project,"untracked","new file.txt");
  assert.equal(large.truncated,true);
  assert.equal(large.diff.split("\n").length,2000);
  if (process.platform!=="win32") {
    const other="draft:\\\\name";
    await fs.writeFile(path.join(project,other),"literal file name");
    assert.match((await readProjectDiff(project,"untracked",other)).diff,/literal file name/);
  }
  await fs.unlink(file);
  assert.equal((await readProjectDiff(project,"staged",name)).workingChanges,null);
  assert.match((await readProjectDiff(project,"unstaged",name)).diff,/-index contents/);
});
