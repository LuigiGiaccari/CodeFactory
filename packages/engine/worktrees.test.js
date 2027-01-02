import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withWorktreeRun, worktreeActions } from "./worktrees.js";
import { acknowledgeAttention, followupPreference, insertImportedSession, listSessions, organizeSession, readSession, replyFollowup, withSession } from "./sessions.js";
import { issueReporting } from "./issues.js";
import { mailActions } from "./mail.js";
import { jobActions } from "./jobs.js";
import { setTimeout as delay } from "node:timers/promises";
import { workspaceStorageKey } from "./workspace-storage.js";

const exec = promisify(execFile);
const git = async (dir, ...args) => (await exec("git",["-C",dir,...args],{windowsHide:true})).stdout.trim();
async function project(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(),"cf-trees-"));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:5}));
  const root = path.join(parent,"project");
  const sub = path.join(root,"src");
  const home = path.join(parent,"home");
  await fs.mkdir(sub,{recursive:true});
  await git(root,"init","-b","main");
  await git(root,"config","core.autocrlf","false");
  await git(root,"config","user.name","Example");
  await git(root,"config","user.email","dev@example.invalid");
  await fs.writeFile(path.join(root,".gitignore"),"*.tmp\n");
  await fs.writeFile(path.join(sub,"value.txt"),"original\n");
  await git(root,"add","-A");
  await git(root,"commit","-m","Initial fixture");
  return {root,sub,home,api:worktreeActions({home,config:{worktrees:{branchPrefix:"reviewer"}}})};
}

test("overlap review distinguishes matching copies, unmanaged checkout and private files",async t=>{
  const {root,api}=await project(t);
  const a=await api.createWorktree({workspace:root,title:"East"});
  const b=await api.createWorktree({workspace:root,title:"West"});
  const inspect=primary=>api.worktreeOverlaps({workspace:root,id:a.id,details:true,primary});
  for(const tree of [a,b]) {
    await fs.writeFile(path.join(tree.workspace,"src/value.txt"),"revision\n");
    await fs.writeFile(path.join(tree.workspace,".env"),"PRIVATE_TEXT\n");
  }
  const peers=await inspect(false);
  assert.equal(peers.checked,1);
  assert.equal(peers.overlaps.find(row=>row.file==="src/value.txt").kind,"Matching edits");
  assert.doesNotMatch(JSON.stringify(peers),/PRIVATE_TEXT/);
  assert.equal((await inspect(true)).overlaps.length,0);
  await fs.writeFile(path.join(root,"src/value.txt"),"primary\n");
  const comparison=await inspect(true);
  assert.equal(comparison.overlaps[0].kind,"Overlapping lines");
  assert.match(comparison.overlaps[0].comparison.right.view,/\+primary/);
});

test("managed task overlap distinguishes original line ranges and insertion points",async t=>{
  const {root,sub,api}=await project(t);
  await fs.writeFile(path.join(sub,"value.txt"),"first\nmiddle\nlast\n");
  await git(root,"commit","-qam","Shared lines");
  const a=await api.createWorktree({workspace:root,title:"First"});
  const b=await api.createWorktree({workspace:root,title:"Second"});
  await fs.writeFile(path.join(a.path,"src/value.txt"),"FIRST\nmiddle\nlast\n");
  await fs.writeFile(path.join(b.path,"src/value.txt"),"first\nmiddle\nLAST\n");
  const inspect=()=>api.worktreeOverlaps({workspace:root,id:a.id});
  assert.deepEqual((await inspect()).overlaps,[{file:"src/value.txt",branch:b.branch,chats:[],kind:"Separate hunks"}]);
  await fs.writeFile(path.join(b.path,"src/value.txt"),"changed\nmiddle\nlast\n");
  assert.equal((await inspect()).overlaps[0].kind,"Overlapping lines");
});

test("a failed project action compares with the last passing action across conversations",async t=>{
  const {root,home}=await project(t),jobs=jobActions(home);
  const start=async (title,script)=>{
    const sessionId=await withSession(home,root,undefined,async(session,_root,save)=>{
      session.title=title; await save(); return session.sessionId;
    });
    const job=await jobs.startJob({workspace:root,sessionId,name:"Verify",command:"node",args:["-e",script],approveCommand:()=>true});
    const scope={workspace:root,sessionId,id:job.id};
    for (let i=0;i<200;i++) {
      if (["failed","succeeded"].includes((await jobs.jobStatus(scope)).state)) return scope;
      await delay(50);
    }
    assert.fail("Fixture action did not finish");
  };
  const success=await start("First check","console.log('all passed')");
  assert.equal((await jobs.jobEvidence(success)).status,"Passed on current changes");
  await fs.writeFile(path.join(root,"src/value.txt"),"revision two\n");
  assert.deepEqual((await jobs.jobEvidence(success)).changes,["src/value.txt"]);
  const failed=await start("Second check","require('node:fs').appendFileSync('src/value.txt','changed while running'); console.error('Error: parser failed'); process.exitCode=1");
  const result=await jobs.jobEvidence({...failed,compare:true});
  assert.equal(result.status,"Workspace changed during this run");
  assert.equal(result.baselineOutput.trim(),"all passed");
  assert.match(result.comparison,/all passed/);
  assert.match(result.comparison,/Error: parser failed/);
  assert.ok(result.comparison.includes(success.id));
});

test("worktree source preview validates typed references and rejects a moved base",async t=>{
  const {root,sub,api}=await project(t);
  assert.equal(await fs.realpath(await api.checkoutRoot({workspace:sub})),await fs.realpath(root));
  await fs.writeFile(path.join(root,"new.txt"),"add");
  await git(root,"add","new.txt");
  await fs.writeFile(path.join(sub,"value.txt"),"changed");
  await fs.writeFile(path.join(root,"pending.txt"),"keep");
  const preview=await api.worktreeBase({workspace:sub,details:true});
  assert.equal(preview.base,await git(root,"rev-parse","HEAD"));
  assert.equal(preview.subject,"Initial fixture");
  assert.deepEqual([preview.staged,preview.unstaged,preview.untracked],[1,1,1]);
  assert.deepEqual(preview.sources,[{kind:"unstaged",path:"value.txt"}]);
  const ancestor=await api.worktreeBase({workspace:sub,baseRef:"HEAD~1"});
  assert.match(ancestor.error,/no parent/);
  assert.equal(preview.branches[0].name,"main");
  assert.equal(preview.branches[0].subject,"Initial fixture");
  const invalid=await api.worktreeBase({workspace:root,baseRef:"main-missing"});
  assert.match(invalid.error,/no local commit/);
  await git(root,"commit","-m","Newer source");
  await assert.rejects(api.createWorktree({workspace:root,expectedBase:preview.base}),/base commit changed/);
  assert.equal((await api.worktrees({workspace:root})).length,0);
  const empty=path.join(root,"empty");
  await fs.mkdir(empty);
  await git(empty,"init","-b","main");
  assert.match((await api.worktreeBase({workspace:empty,details:true})).error,/initial commit/);
});

test("isolated task follows the selected subfolder and applies committed, pending and untracked changes",async t=>{
  const {root,sub,api}=await project(t);
  await fs.writeFile(path.join(root,"unrelated.txt"),"keep");
  await git(root,"add","unrelated.txt");
  const input={workspace:sub,title:"Fix the value"};
  const {destination}=await api.worktreeBase(input);
  await assert.rejects(fs.stat(destination.path),{code:"ENOENT"});
  const tree=await api.createWorktree({...input,suffix:destination.suffix});
  assert.equal(tree.path,destination.path);
  assert.equal(tree.branch,destination.branch);
  const conflict=await api.worktreeBase({...input,suffix:destination.suffix});
  assert.match(conflict.error,/already exists/);
  const sel={workspace:sub,id:tree.id};
  assert.match(tree.branch,/^reviewer\/fix-the-value-[a-f0-9]{8}$/);
  assert.equal(tree.workspace,path.join(tree.path,"src"));
  assert.equal((await api.worktrees({workspace:sub}))[0].id,tree.id);
  assert.equal((await api.inspectWorktree(sel)).changed,false);
  await assert.rejects(fs.access(path.join(tree.path,"unrelated.txt")),{code:"ENOENT"});
  await fs.writeFile(path.join(tree.workspace,"value.txt"),"committed\n");
  await git(tree.path,"commit","-am","Task change");
  await fs.writeFile(path.join(tree.workspace,"more.txt"),"untracked\n");
  await fs.writeFile(path.join(tree.workspace,"ignored.tmp"),"private\n");
  const lstat=fs.lstat;
  const watch=t.mock.method(fs,"lstat",(file,...args)=>{
    assert.notEqual(file,path.join(tree.workspace,"ignored.tmp"),"Apply preview inspected an ignored file");
    return lstat(file,...args);
  });
  let applyPreview;
  try { applyPreview=await api.inspectWorktree({...sel,purpose:"apply"}); }
  finally { watch.mock.restore(); }
  assert.deepEqual(applyPreview.files,["src/more.txt","src/value.txt"]);
  assert.equal(applyPreview.changed,true);
  assert.equal(applyPreview.removalRevision,undefined);
  await assert.rejects(api.applyWorktree({workspace:root,id:tree.id}),/another workspace/);
  assert.equal((await api.applyWorktree(sel)).applied,true);
  assert.equal(await git(root,"diff","--cached","--name-only"),"src/more.txt\nsrc/value.txt\nunrelated.txt");
  assert.equal(await fs.readFile(path.join(sub,"value.txt"),"utf8"),"committed\n");
  assert.equal(await fs.readFile(path.join(sub,"more.txt"),"utf8"),"untracked\n");
  await assert.rejects(fs.access(path.join(sub,"ignored.tmp")),{code:"ENOENT"});
  assert.equal(await git(tree.path,"diff","--cached","--name-only"),"");
  await assert.rejects(api.removeWorktree(sel),/local files/);
  const preview=await api.inspectWorktree(sel);
  assert.ok(preview.removalFiles.includes("src/ignored.tmp"));
  await fs.writeFile(path.join(tree.workspace,"ignored.tmp"),"user edits during confirmation");
  await assert.rejects(api.removeWorktree({...sel,discard:true,removalRevision:preview.removalRevision}),/changed during confirmation/);
  assert.equal(await fs.readFile(path.join(tree.workspace,"ignored.tmp"),"utf8"),"user edits during confirmation");
  await assert.rejects(api.publishWorktree({...sel,title:"Prepare task",confirmed:false}),/Confirm/);
  const removed=await api.removeWorktree({...sel,discard:true});
  assert.equal(removed.branchKept,true);
  assert.ok(await git(root,"rev-parse","--verify","refs/heads/"+tree.branch));
  assert.deepEqual(await api.worktrees({workspace:sub}),[]);
});

test("applying a task preserves nested filenames when Git displays colored patches without prefixes",async t=>{
  const {root,sub,api}=await project(t);
  await git(root,"config","diff.noprefix","true");
  await git(root,"config","color.diff","always");
  const tree=await api.createWorktree({workspace:sub});
  await fs.writeFile(path.join(tree.workspace,"value.txt"),"updated\n");
  await fs.writeFile(path.join(tree.workspace,"new file.txt"),"added\n");
  const progress=[];
  const result=await api.applyWorktree({workspace:sub,id:tree.id,onProgress:message=>progress.push(message)});
  assert.deepEqual(progress,["Checking for overlapping changes in the primary workspace…","Checking and staging changes in the primary workspace…"]);
  assert.equal(result.applied,true);
  assert.equal(await fs.readFile(path.join(sub,"value.txt"),"utf8"),"updated\n");
  assert.equal(await fs.readFile(path.join(sub,"new file.txt"),"utf8"),"added\n");
  assert.deepEqual((await git(root,"diff","--cached","--name-only")).split("\n"),["src/new file.txt","src/value.txt"]);
});

test("overlapping edits and diverging commits refuse before staging anything",async t=>{
  const {root,sub,api}=await project(t);
  const tree=await api.createWorktree({workspace:sub});
  await fs.writeFile(path.join(tree.workspace,"value.txt"),"task content\n");
  await fs.writeFile(path.join(tree.workspace,"fresh.txt"),"new");
  await fs.writeFile(path.join(sub,"value.txt"),"my content\n");
  const sel={workspace:sub,id:tree.id};
  await assert.rejects(api.applyWorktree(sel),/overlaps/);
  await git(root,"mv","src/value.txt","src/renamed.txt");
  await assert.rejects(api.applyWorktree(sel),/overlaps/);
  await git(root,"mv","src/renamed.txt","src/value.txt");
  await git(root,"add","src/value.txt");
  await fs.writeFile(path.join(sub,"value.txt"),"original\n");
  assert.equal(await git(root,"diff","--name-only","HEAD"),"");
  await assert.rejects(api.applyWorktree(sel),/overlaps/);
  assert.equal(await git(root,"show",":src/value.txt"),"my content");
  assert.equal(await fs.readFile(path.join(sub,"value.txt"),"utf8"),"original\n");
  await fs.writeFile(path.join(sub,"value.txt"),"my content\n");
  await git(root,"commit","-am","Other change");
  await assert.rejects(api.applyWorktree(sel));
  assert.equal(await git(root,"status","--porcelain"),"");
  assert.equal(await fs.readFile(path.join(sub,"value.txt"),"utf8"),"my content\n");
  await assert.rejects(fs.access(path.join(sub,"fresh.txt")),{code:"ENOENT"});
});

test("applying to a diverged primary merges independent edits and recognizes an already applied task",async t=>{
  const {root,sub,api}=await project(t);
  const file=path.join(sub,"value.txt"), base="one\ntwo\nthree\nfour\nfive\nsix\n";
  await fs.writeFile(file,base);
  await git(root,"commit","-am","Shared contents");
  const tree=await api.createWorktree({workspace:sub});
  const sel={workspace:sub,id:tree.id};
  await fs.writeFile(path.join(tree.workspace,"value.txt"),base.replace("two","task"));
  await fs.writeFile(file,base.replace("four","primary"));
  await git(root,"commit","-am","Primary edit in patch context");

  const progress=[];
  assert.equal((await api.applyWorktree({...sel,onProgress:message=>progress.push(message)})).applied,true);
  assert.deepEqual(progress,["Checking for overlapping changes in the primary workspace…","Merging changes with the current primary commit…",
    "Checking and staging changes in the primary workspace…"]);
  const expected=base.replace("two","task").replace("four","primary");
  assert.equal(await fs.readFile(file,"utf8"),expected);
  assert.equal(await git(root,"show",":src/value.txt"),expected.trimEnd());
  await git(root,"commit","-m","Applied work");
  assert.equal((await api.applyWorktree(sel)).applied,false);
  assert.equal(await git(root,"status","--porcelain"),"");
});

test("applying a submodule update respects the primary checkout's configured untracked-file handling",async t=>{
  const {root,api}=await project(t);
  const module=path.join(root,"module");
  await git(root,"init","module");
  await fs.writeFile(path.join(module,"code"),"initial");
  await git(module,"add","code");
  await git(module,"-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qm","Initial module");
  await fs.writeFile(path.join(root,".gitmodules"),'[submodule "module"]\npath = module\nurl = ./module\n');
  await git(root,"add",".gitmodules","module");
  await git(root,"commit","-qm","Register module");
  await git(root,"config","submodule.module.update","none");
  const tree=await api.createWorktree({workspace:root});
  const sel={workspace:root,id:tree.id}, taskModule=path.join(tree.path,"module");
  await git(tree.path,"clone","--local",module,taskModule);
  await fs.writeFile(path.join(taskModule,"code"),"updated");
  await git(taskModule,"-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qam","Update module");
  const tip=await git(taskModule,"rev-parse","HEAD");
  const scratch=path.join(module,"local.txt");
  await fs.writeFile(scratch,"keep");
  await git(root,"config","submodule.module.ignore","none");
  await assert.rejects(api.applyWorktree(sel),/overlaps/);
  await git(root,"config","submodule.module.ignore","untracked");
  assert.equal((await api.applyWorktree(sel)).applied,true);
  assert.equal(await git(root,"rev-parse",":module"),tip);
  assert.equal(await fs.readFile(scratch,"utf8"),"keep");
});

test("running conversation excludes management and released lock permits clean removal",async t=>{
  const {root,sub,home,api}=await project(t);
  const tree=await api.createWorktree({workspace:sub,title:"Clean task"});
  const sel={workspace:sub,id:tree.id};
  await withWorktreeRun(home,tree.workspace,async()=>{
    await assert.rejects(api.removeWorktree(sel),/busy/);
    await assert.rejects(api.applyWorktree(sel),/busy/);
  });
  const saved = await withSession(home,tree.workspace,undefined,async (session,_root,save) => {
    session.title="Worktree conversation";
    session.messages=Array.from({length:300},(_,i)=>({role:"user",content:"Observation "+i}));
    session.messages[299]={role:"assistant",content:"Review complete."};
    session.outcome="complete";
    await save();
    return session.sessionId;
  });
  const config={reporting:{githubRepository:"example/fixture"}};
  const source={workspace:tree.workspace,sessionId:saved};
  await acknowledgeAttention(home,tree.workspace,(await listSessions(home,tree.workspace,undefined,true))[0]);
  await organizeSession(home,tree.workspace,{sessionId:saved,action:"archive"});
  const suggestion=await replyFollowup(home,{...source,replyIndex:299},{text:"Review the changes."});
  await followupPreference(home,{...source,enabled:false});
  await issueReporting(home,config,{...source,enabled:true,repository:"example/fixture"});
  assert.deepEqual(await listSessions(home,sub),[]);
  assert.equal((await api.applyWorktree(sel)).applied,false);
  const removed=await api.removeWorktree(sel);
  assert.equal(removed.branchKept,false);
  const transferred=await readSession(home,sub,saved);
  assert.equal(transferred.title,"Worktree conversation");
  assert.equal(transferred.messages.length,300);
  assert.equal(transferred.messages[129].content,"Observation 129");
  const destination={workspace:sub,sessionId:saved};
  assert.deepEqual(await listSessions(home,sub),[]);
  await organizeSession(home,sub,{sessionId:saved,action:"restore"});
  assert.equal((await listSessions(home,sub,undefined,true))[0].reviewed,true);
  assert.deepEqual(await replyFollowup(home,{...destination,replyIndex:299}),suggestion);
  assert.equal(await followupPreference(home,destination),false);
  assert.equal((await issueReporting(home,config,destination)).enabled,true);
  assert.equal((await issueReporting(home,{reporting:{githubRepository:"example/other"}},destination)).enabled,false);
  await assert.rejects(git(root,"rev-parse","--verify","refs/heads/"+tree.branch));
});

test("worktree removal retains conversation preferences only on their owning conversation",async t=>{
  const {sub,home,api}=await project(t);
  const tree=await api.createWorktree({workspace:sub,title:"Conversation preferences"});
  const record={title:"Imported",messages:[{role:"user",content:"Imported prompt"},{role:"assistant",content:"Imported reply"}],ledger:[]};
  const {sessionId}=await insertImportedSession(home,tree.workspace,"same-transcript",record);
  const source={workspace:tree.workspace,sessionId}, destination={workspace:sub,sessionId};
  const repository="example/fixture", config={reporting:{githubRepository:repository}};
  await replyFollowup(home,{...source,replyIndex:1},{dismissed:true});
  await followupPreference(home,{...source,enabled:false});
  await issueReporting(home,config,{...source,repository,enabled:true});
  await organizeSession(home,tree.workspace,{sessionId,action:"pin"});
  const link=fs.link, open=fs.open, queued=Promise.withResolvers();
  let lock, importer;
  const observe=t.mock.method(fs,"open",async(file,...args)=>{
    try { return await open(file,...args); }
    catch (error) {
      if (file===lock && error.code==="EEXIST") queued.resolve();
      throw error;
    }
  });
  const fault=t.mock.method(fs,"link",async(from,to)=>{
    if (path.basename(from)===sessionId+".json") {
      lock=to+".lock";
      importer=insertImportedSession(home,sub,"same-transcript",record);
      await Promise.race([queued.promise,importer.then(()=>assert.fail("Import overtook the handoff"))]);
      throw Error("Interrupted handoff");
    }
    return link(from,to);
  });
  try { await assert.rejects(api.removeWorktree({workspace:sub,id:tree.id}),/Interrupted handoff/); }
  finally { fault.mock.restore(); observe.mock.restore(); }
  const {sessionId:other}=await importer;
  assert.equal(other,sessionId);
  assert.equal(await replyFollowup(home,{...destination,replyIndex:1}),undefined);
  assert.equal((await listSessions(home,sub))[0].pinned,undefined);
  assert.equal((await issueReporting(home,config,destination)).enabled,false);
  await withSession(home,sub,other,async(session,_root,save)=>{
    session.messages.push({role:"user",content:"Separate update"});
    await save();
  });
  await assert.rejects(api.removeWorktree({workspace:sub,id:tree.id}),/different conversation/);
  assert.equal(await replyFollowup(home,{...destination,replyIndex:1}),undefined);
  assert.equal((await listSessions(home,sub))[0].pinned,undefined);
  assert.equal(await followupPreference(home,destination),true);
  assert.equal((await issueReporting(home,config,destination)).enabled,false);
  assert.equal((await readSession(home,sub,other)).messages.at(-1).content,"Separate update");
});

test("parallel worktree conversations retain their messages and finished jobs in the primary workspace",async t=>{
  const {sub,home,api}=await project(t);
  const tree=await api.createWorktree({workspace:sub,title:"Parallel tasks"});
  const workspace=tree.workspace, selection={workspace:sub,id:tree.id};
  const sessions=await Promise.all(["Build","Review"].map(title=>withWorktreeRun(home,workspace,()=>
    withSession(home,workspace,undefined,async(session,_root,save)=>{
      session.title=title; await save(); return session.sessionId;
    }))));
  // Hold worker startup beyond the launcher's initial polling window.
  const gate=path.join(home,"allow-job-start"), delayedWorker=path.join(home,"delayed-worker.mjs");
  await fs.writeFile(delayedWorker,[
    "import fs from 'node:fs';",
    "import {setTimeout as delay} from 'node:timers/promises';",
    "const until=Date.now()+60000;",
    "while (!fs.existsSync("+JSON.stringify(gate)+")) { if (Date.now()>until) throw Error('Startup gate timed out'); await delay(50); }",
    "await import("+JSON.stringify(new URL("./job-worker.js",import.meta.url).href)+");"
  ].join("\n"));
  const mail=mailActions(home), jobs=jobActions(home,undefined,delayedWorker);
  const scope={workspace,sessionId:sessions[0]};
  await organizeSession(home,workspace,{sessionId:sessions[0],action:"rename",title:"Nightly build"});
  await organizeSession(home,workspace,{sessionId:sessions[0],action:"pin"});
  const original=await mail.sendMessage({...scope,to:sessions[1],text:"The build is running."});
  const response=await mail.sendMessage({workspace,sessionId:sessions[1],to:sessions[0],text:"Thanks!",replyId:original.id});
  const reply=(await mail.inbox(scope)).messages.find(note=>note.id===response.id);
  assert.deepEqual(reply.reply,{id:original.id,text:original.text});
  const {id,state}=await jobs.startJob({...scope,command:"node",args:["-e","console.log('early warning'+'x'.repeat(40000)); setTimeout(()=>console.log('finished'),120000)"],approveCommand:()=>true});
  try {
    assert.equal(state,"starting");
    await assert.rejects(api.removeWorktree(selection),/busy/);
    await fs.writeFile(gate,"go");
    for (let i=0;i<200 && !(await jobs.jobOutput({...scope,id})).truncated;i++) await delay(50);
    assert.equal((await jobs.jobStatus({...scope,id})).state,"running");
    await assert.rejects(api.removeWorktree(selection),/busy/);
    await jobs.cancelJob({...scope,id});
    for (let i=0;i<80 && (await fs.readdir(path.join(home,"task-worktrees"))).some(n=>n.startsWith(tree.id+".run-"));i++)
      await delay(50);
    await api.removeWorktree(selection);
    const retained = (await listSessions(home,sub)).find(item=>item.sessionId===sessions[0]);
    assert.equal(retained.title,"Nightly build");
    assert.equal(retained.pinned,true);
    assert.equal((await jobs.jobStatus({...scope,workspace:sub,id})).state,"cancelled");
    const output=await jobs.jobOutput({...scope,workspace:sub,id,includeRetainedLog:true});
    assert.ok(!output.output.includes("early warning"));
    assert.ok(output.log.parts[0].startsWith("early warning"));
    const inbox=await mail.inbox({workspace:sub,sessionId:sessions[1]});
    assert.equal(inbox.messages[0].text,"The build is running.");
  } finally {
    await fs.writeFile(gate,"go");
    await jobs.cancelJob({...scope,id}).catch(()=>{});
  }
});

test("daily cleanup honors retention, open workspaces, branch ownership and ignored local data", async t => {
  const {root,sub,home,api}=await project(t);
  const tree=await api.createWorktree({workspace:sub,title:"Idle task"});
  const manual=path.join(path.dirname(root),"manual");
  await git(root,"worktree","add","--detach",manual,"HEAD");
  const day=86400000;
  let time=Date.now();
  const gc=worktreeActions({home,config:{worktrees:{keepDays:7}},now:()=>time});
  // Inspection, Apply and active conversations all need this exclusive management lock to be free.
  const lock=path.join(home,"task-worktrees",tree.id+".lock");
  const opens=t.mock.method(fs,"open");
  const tookLock=()=>opens.mock.calls.some(call=>call.arguments[0]===lock);
  assert.equal((await gc.cleanupWorktrees()).skipped,1);
  assert.equal(tookLock(),false,"Maintenance locked a newly created worktree");
  time+=8*day;
  const disabled=worktreeActions({home,config:{worktrees:{keepDays:0}},now:()=>time});
  assert.deepEqual((await disabled.cleanupWorktrees()).removed,[]);
  assert.equal((await gc.cleanupWorktrees({openWorkspaces:[tree.workspace]})).skipped,1);
  assert.equal(tookLock(),false,"Maintenance locked an open worktree");
  assert.deepEqual((await gc.cleanupWorktrees()).removed,[]);
  time+=day;
  await fs.writeFile(path.join(tree.path,"output.tmp"),"keep");
  assert.equal((await gc.cleanupWorktrees()).skipped,1);
  time+=day;
  assert.equal(tookLock(),true,"Cleanup must lock before inspecting an eligible checkout");
  opens.mock.restore();
  await fs.rm(path.join(tree.path,"output.tmp"));
  await git(root,"config","--unset","branch."+tree.branch+".codefactoryWorktree");
  assert.equal((await gc.cleanupWorktrees()).skipped,1);
  time+=day;
  await git(root,"config","branch."+tree.branch+".codefactoryWorktree",tree.id);
  const dir = path.join(home,"sessions",workspaceStorageKey(home,await fs.realpath(tree.workspace)));
  await fs.mkdir(dir,{recursive:true});
  const damaged = path.join(dir,"12345678-0000-4000-8000-000000000001.json");
  await fs.writeFile(damaged,Buffer.alloc(128));
  assert.equal((await gc.cleanupWorktrees()).skipped,1);
  await fs.unlink(damaged);
  time+=day;
  assert.deepEqual((await gc.cleanupWorktrees()).removed,[tree.id]);
  assert.deepEqual(await api.worktrees({workspace:sub}),[]);
  assert.ok((await fs.stat(manual)).isDirectory());
});

test("configured local base and explicit remote-tracking base leave the source checkout intact", async t => {
  const {root,sub,home}=await project(t);
  const earlier=await git(root,"rev-parse","HEAD");
  await git(root,"update-ref","refs/remotes/origin/stable",earlier);
  await fs.writeFile(path.join(sub,"value.txt"),"current\n");
  await git(root,"commit","-am","Advance fixture");
  const api=worktreeActions({home,config:{worktrees:{baseRef:"origin/stable"}}});
  const tree=await api.createWorktree({workspace:sub,title:"Alternate base"});
  assert.equal(tree.base,earlier);
  assert.equal(await git(tree.path,"rev-parse","HEAD"),earlier);
  assert.equal(await fs.readFile(path.join(tree.workspace,"value.txt"),"utf8"),"original\n");
  assert.equal(await fs.readFile(path.join(sub,"value.txt"),"utf8"),"current\n");
  const override=await api.createWorktree({workspace:sub,title:"Override base",baseRef:"main"});
  assert.equal(override.base,await git(root,"rev-parse","HEAD"));
  await assert.rejects(api.createWorktree({workspace:sub,baseRef:"unknown-reference"}),/no local commit/);
});
