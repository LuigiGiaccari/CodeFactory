import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {git} from "./worktrees.js";
import {listProjectDiffGroups,listProjectDiffs,readProjectDiff,matchProjectHunk,projectDiffHunks,reviewChanges,reviewRevisions} from "./git-review.js";
import {estimateTokens} from "./context.js";

test("Git coverage distinguishes stages and only reviews selected, current changes",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-selection-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  const write=(name,body)=>fs.writeFile(path.join(root,name),body);
  await git(root,["init","-q"]);
  await write("both.txt","staged evidence\n");
  await git(root,["add","both.txt"]);
  await write("both.txt","unstaged evidence\n");
  const sourceLines=async kind=>(await readProjectDiff(root,kind,"both.txt",undefined,{sourceLength:true})).sourceLines;
  await write("both.txt","unstaged evidence\nextra line\n");
  assert.equal(await sourceLines("staged"),1);
  assert.equal(await sourceLines("unstaged"),2);
  await write("both.txt","unstaged evidence\n");
  await write(".env","do not send\n");
  await write("fresh.txt","sensitive text\n");
  const requests=[];
  const input={root,target:"uncommitted",model:"fixture",config:{models:[{id:"fixture"}]},
    clean:value=>value.replaceAll("sensitive text","[redacted]"),trackedCall:async (_type,request)=>{
      requests.push(request);
      return {text:'{"findings":[]}'};
    }};
  const preview=await reviewChanges({...input,preview:true});
  const inspect=async(index,line)=>(await reviewChanges({...input,preview:true,expandFile:preview.files[index].id,inspectLine:line})).files[index].location;
  assert.deepEqual((await inspect(0,1)).excerpt,["staged evidence"]);
  assert.deepEqual((await inspect(1,1)).excerpt,["unstaged evidence"]);
  assert.equal((await inspect(1,999)).total,1);
  assert.equal(await inspect(2,1),undefined);
  assert.deepEqual((await inspect(3,1)).excerpt,["[redacted]"]);
  assert.equal(preview.inputAllowance,8192-256);
  const small=await reviewChanges({...input,preview:true,config:{...input.config,compaction:{inputTokens:300}}});
  assert.equal(small.inputAllowance,44);
  assert.equal(small.files[0].limitReason,"Input token limit");
  assert.deepEqual(preview.files.map(file=>file.scope),["staged","unstaged","untracked","untracked"]);
  assert.deepEqual(preview.files.map(file=>[file.additions,file.deletions]),
    [[1,0],[1,1],[undefined,undefined],[1,0]]);
  assert.equal(preview.files[2].blocked,true);
  assert.equal(preview.files[2].selected,false);
  assert.match(preview.files[2].reason,/private/);
  assert.doesNotMatch(JSON.stringify(preview),/sensitive text|do not send|evidence/);
  const selection=[preview.files[0].id,preview.files[3].id];
  const chosen=await reviewChanges({...input,preview:true,selection});
  assert.equal(chosen.selected,2);
  assert.equal(chosen.coverage.reviewed,2);
  assert.ok(chosen.tokens<preview.tokens);
  assert.equal(requests.length,0);
  const run={...input,selection,revision:chosen.revision};
  const completed={};
  const result=await reviewChanges({...run,onReviewed:items=>{
    for (const {id,...receipt} of items) completed[id]=receipt;
  }});
  assert.deepEqual(result.coverage,chosen.coverage);
  assert.equal(requests.length,1);
  assert.equal(estimateTokens(requests[0].messages),chosen.tokens);
  const resume=()=>reviewChanges({...input,preview:true,selection,remaining:true,completed:JSON.parse(JSON.stringify(completed))});
  const remaining=await resume();
  assert.equal(remaining.coverage.hunks,0);
  assert.deepEqual(remaining.files[0].progress.reviewed,[0]);
  assert.match(requests[0].messages[1].content,/staged evidence/);
  assert.match(requests[0].messages[1].content,/redacted/);
  assert.doesNotMatch(requests[0].messages[1].content,/unstaged|sensitive text|do not send/);
  for (const invalid of [[],[selection[0],selection[0]],["../outside"],[preview.files[2].id],[preview.files[1].id]])
    await assert.rejects(reviewChanges({...run,selection:invalid}),/Refresh/);
  await write("fresh.txt","changed after preview\n");
  const updated=await resume();
  assert.equal(updated.coverage.hunks,1);
  assert.equal(updated.files[3].progress.changed,true);
  await assert.rejects(reviewChanges(run),/Refresh/);
  assert.equal(requests.length,1);
});

test("a second Git batch skips only previously reviewed hunks in the identical patch",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-batches-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  const file=path.join(root,"readings.txt");
  const lines=Array.from({length:350},(_,i)=>"Sensor "+i);
  await git(root,["init","-q"]);
  await fs.writeFile(file,lines.join("\n"));
  await git(root,["add","readings.txt"]);
  await fs.writeFile(file,lines.map((line,i)=>i%10 ? line : "Changed "+i).join("\n"));
  const options={root,target:"uncommitted",model:"fixture",config:{models:[{id:"fixture"}]},clean:x=>x};
  const initial=await reviewChanges({...options,preview:true});
  const {id,stamp,includedParts}=initial.files.find(file=>file.scope==="unstaged");
  const first=await reviewChanges({...options,priorityId:id,expandFile:id,preview:true});
  const firstFile=first.files.find(file=>file.id===id);
  assert.equal(firstFile.hunks,32);
  assert.equal(firstFile.aloneHunks,32);
  assert.equal(firstFile.aloneTokens,first.tokens);
  const beyond=first.files.find(file=>file.scope==="staged");
  assert.equal(beyond.limitReason,"32-hunk limit");
  const inspected=await reviewChanges({...options,priorityId:id,expandFile:beyond.id,preview:true});
  assert.equal(inspected.revision,first.revision);
  assert.ok(inspected.files.find(file=>file.id===beyond.id).aloneTokens>0);
  assert.ok(firstFile.parts[34].patch.includes("Changed 340"));
  const ids=first.files.map(file=>file.id);
  await assert.rejects(reviewChanges({...options,selection:ids,revision:first.revision}),/Refresh/);
  await reviewChanges({...options,selection:ids,priorityId:id,revision:first.revision,trackedCall:async (_type,request)=>{
    assert.equal(estimateTokens(request.messages),first.tokens);
    assert.ok(JSON.parse(request.messages[1].content).every(hunk=>hunk.scope==="unstaged"));
    return {text:'{"findings":[]}'};
  }});
  const input={...options,selection:[id],reviewedHunks:new Map([[id,{stamp,indexes:new Set(includedParts)}]])};
  const next=await reviewChanges({...input,preview:true});
  assert.equal(next.coverage.hunks,35-includedParts.length);
  assert.equal(next.coverage.partial,0);
  let calls=0;
  await reviewChanges({...input,revision:next.revision,trackedCall:async (_type,request)=>{
    calls++;
    const parts=JSON.parse(request.messages[1].content);
    assert.equal(parts.length,next.coverage.hunks);
    assert.equal(estimateTokens(request.messages),next.tokens);
    assert.ok(parts.every(item=>item.diff.includes("Changed ") && item.first>300));
    return {text:'{"findings":[]}'};
  }});
  assert.equal(calls,1);
  const choice={...input,expandFile:id,hunkSelection:{[id]:{stamp,excluded:[34]}}};
  const partial=await reviewChanges({...choice,preview:true});
  const row=partial.files.find(f=>f.id===id);
  assert.equal(row.reason,"individual selection");
  assert.equal(row.parts.length,next.coverage.hunks);
  assert.ok(row.parts.at(-1).text.includes("Changed 340"));
  assert.ok(partial.tokens<next.tokens);
  assert.ok(!row.includedParts.includes(34));
  await reviewChanges({...choice,revision:partial.revision,trackedCall:async (_type,request)=>{
    calls++;
    assert.equal(estimateTokens(request.messages),partial.tokens);
    assert.ok(!request.messages[1].content.includes("Changed 340"));
    return {text:'{"findings":[]}'};
  }});
  await fs.appendFile(file,"\nnew reading");
  const stale=await reviewChanges({...choice,preview:true});
  assert.equal(stale.selected,0);
  assert.equal(stale.files.find(f=>f.id===id).resetHunks,true);
  const keys=stale.files.find(f=>f.id===id).partKeys;
  assert.equal(keys[row.parts[0].index],row.parts[0].key);
  assert.notEqual(keys.at(-1),row.parts.at(-1).key);
  const readOnly=await reviewChanges({...options,preview:true,selection:[],expandFile:id});
  assert.equal(readOnly.tokens,0);
  assert.equal(readOnly.files.find(f=>f.id===id).selected,false);
  assert.ok(readOnly.files.find(f=>f.id===id).parts?.length>0);
  const refreshed=await reviewChanges({...options,preview:true,selection:[],snapshotIds:new Set([id])});
  assert.equal(refreshed.tokens,0);
  assert.equal(refreshed.files.find(f=>f.id===id).stamp,stale.files.find(f=>f.id===id).stamp);
  assert.notEqual(refreshed.files.find(f=>f.id===id).stamp,stamp);
  await assert.rejects(reviewChanges({...choice,revision:partial.revision,trackedCall:()=>calls++}),/Refresh/);
  assert.equal(calls,2);
  const changed=await reviewChanges({...input,preview:true});
  assert.equal(changed.coverage.partial,1);
  assert.equal(changed.files.find(file=>file.id===id).includedParts[0],0);
});

test("refresh preserves selected stages, detects edits and leaves new and restaged entries unchecked",async t=>{
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-refresh-")));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const root=path.join(tmp,"repo"),other=path.join(tmp,"other");
  for (const dir of [root,other]) {
    await fs.mkdir(dir);
    await git(dir,["init","-q"]);
    await fs.writeFile(path.join(dir,"both.txt"),"staged\n");
    await git(dir,["add","both.txt"]);
    await fs.writeFile(path.join(dir,"both.txt"),"unstaged\n");
    await fs.writeFile(path.join(dir,"move.txt"),"untracked\n");
  }
  const input={root,target:"uncommitted",model:"fixture",config:{models:[{id:"fixture"}]},clean:x=>x,
    trackedCall:()=>assert.fail("Refresh cannot start a review")};
  const first=await reviewChanges({...input,preview:true});
  const selection=first.files.slice(1).map(file=>file.id);
  const chosen=await reviewChanges({...input,preview:true,selection});
  assert.equal(chosen.selected,2);
  assert.equal(chosen.files[1].stamp,first.files[1].stamp);
  assert.equal((await reviewChanges({...input,preview:true,selection,root:other})).selected,0);
  await fs.writeFile(path.join(root,"both.txt"),"edited\n");
  await git(root,["add","move.txt"]);
  await fs.writeFile(path.join(root,"new.txt"),"new\n");
  const refreshed=await reviewChanges({...input,preview:true,selection});
  assert.deepEqual(refreshed.files.map(file=>[file.scope,file.path,file.selected]),[
    ["staged","both.txt",false],["staged","move.txt",false],["unstaged","both.txt",true],["untracked","new.txt",false]
  ]);
  assert.equal(refreshed.files[2].id,selection[0]);
  assert.notEqual(refreshed.files[2].stamp,chosen.files[1].stamp);
  assert.equal(refreshed.coverage.reviewed,1);
  assert.equal((await reviewChanges({...input,preview:true,selection:[]})).selected,0);
  await assert.rejects(reviewChanges({...input,selection,revision:refreshed.revision}),/Refresh/);
  await assert.rejects(reviewChanges({...input,selection,revision:chosen.revision}),/Refresh/);
});

test("branch preview shows partial coverage, oversized hunks and resolved revisions",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cf-review-branch-")));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  await git(root,["init","-q"]);
  const commit=async text=>{
    await fs.writeFile(path.join(root,"two.txt"),text);
    await git(root,["add","two.txt"]);
    await git(root,["-c","user.name=Tester","-c","user.email=tester@example.invalid","commit","-qm","fixture"]);
  };
  await commit("start\n"+"context\n".repeat(12)+"end\n");
  const base=(await git(root,["rev-parse","HEAD"])).trim();
  await commit("started\n"+"context\n".repeat(12)+"x".repeat(35000)+"\n");
  const head=(await git(root,["rev-parse","HEAD"])).trim();
  const input={root,model:"fixture",config:{models:[{id:"fixture"}]},clean:value=>value,preview:true};
  const preview=await reviewChanges({...input,target:"base",ref:base});
  const refs=await reviewRevisions(root,undefined,text=>text.replace("fixture","safe"));
  assert.ok(refs.some(row=>row.branch && row.sha===head));
  assert.ok(refs.some(row=>!row.branch && row.sha===base && row.subject==="safe"));
  assert.equal(preview.resolved,base);
  await assert.rejects(reviewChanges({...input,target:"commit",ref:"made-up-ref"}),/Could not resolve/);
  assert.equal(preview.base,base);
  assert.equal(preview.head,head);
  assert.equal(preview.coverage.partial,1);
  assert.equal(preview.files[0].hunks,1);
  assert.match(preview.files[0].reason,/context/);
  const none=await reviewChanges({...input,target:"commit",ref:"HEAD",selection:[]});
  assert.equal(none.files[0].scope,"commit");
  assert.equal(none.tokens,0);
  assert.equal(none.coverage.hunks,0);
  const otherRef=await reviewChanges({...input,target:"base",ref:"HEAD~1",selection:[preview.files[0].id]});
  assert.equal(otherRef.selected,0);
});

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
