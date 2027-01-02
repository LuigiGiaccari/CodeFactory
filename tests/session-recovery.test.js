import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { listSessions, organizeSession, readSession, searchSessions, withSession } from "../packages/engine/sessions.js";
import { createEngine } from "../packages/engine/index.js";

test("a damaged journal cannot block healthy conversations in the same workspace", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-damaged-journal-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home = path.join(tmp,"state"), workspace = path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const healthy = await withSession(home,workspace,undefined,async (session,_root,save) => {
    session.title = "Visible after restart";
    await save();
    return session.sessionId;
  });
  const [scope] = await fs.readdir(path.join(home,"sessions"));
  const dir = path.join(home,"sessions",scope);
  const damaged = "12345678-0000-4000-8000-000000000001";
  for (const contents of [Buffer.alloc(171999), '{"sessionId":', "null", "{}"]) {
    await fs.writeFile(path.join(dir,damaged+".json"),contents);
    const invalid = [];
    const rows = await listSessions(home,workspace,undefined,true,undefined,{
      includeArchived:true,onInvalidSession:id => invalid.push(id)
    });
    assert.deepEqual(invalid,[damaged]);
    assert.deepEqual(rows.map(row => row.sessionId),[healthy]);
  }
  assert.equal((await searchSessions(home,workspace,"Visible")).groups[0].sessionId,healthy);
});

test("resuming an interrupted tool batch pairs reused call IDs with the correct assistant message",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-interrupted-tools-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,"data"), workspace=path.join(tmp,"project"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,defaultProfile:"main",connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const engine=await createEngine({home,profilePath});
  const call=(id,name,args)=>({id,type:"function",function:{name,arguments:JSON.stringify(args)}});
  const repeat=call("call-1","write_file",{path:"note.txt",content:"draft"});
  const id=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=[{role:"user",content:"First request."},{role:"assistant",content:null,tool_calls:[repeat]},
      {role:"tool",tool_call_id:repeat.id,content:"Declined."},{role:"assistant",content:"Finished."}];
    await save();
    return session.sessionId;
  });
  const scope={workspace,sessionId:id};
  let resumed;
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const {messages}=JSON.parse(body);
    const message = messages.at(-1).content==="Second request." ? {role:"assistant",content:null,tool_calls:[
      call("read","read_file",{path:"missing.txt"}),repeat]} : {role:"assistant",content:"Resumed."};
    if (!message.tool_calls) resumed=messages;
    return Response.json({choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}]});
  });
  const controller=new AbortController();
  await assert.rejects(engine.run({...scope,prompt:"Second request.",signal:controller.signal,
    approveEdit:()=>{controller.abort();return true;}}),{name:"AbortError"});
  const saved=await readSession(home,workspace,id);
  assert.deepEqual(saved.messages.slice(-2).map(row=>[row.role,row.tool_call_id]),[["tool","read"],["tool","call-1"]]);
  assert.match(saved.messages.at(-1).content,/Interrupted/);

  // Old journals can already contain later turns after the missing reply.
  await withSession(home,workspace,id,async(session,_root,save)=>{
    session.messages.pop();
    session.messages.push({role:"user",content:"Earlier retry."});
    await save();
  });
  assert.equal((await engine.run({...scope,prompt:"Resume."})).text,"Resumed.");
  const batch=resumed.findLastIndex(row=>row.tool_calls);
  assert.deepEqual(resumed.slice(batch+1,batch+4).map(row=>[row.role,row.tool_call_id]),
    [["tool","read"],["tool","call-1"],["user",undefined]]);
  assert.match(resumed[batch+2].content,/Interrupted/);
  // Repair the provider view without moving the indices used by existing history links.
  const journal=await readSession(home,workspace,id);
  assert.equal(journal.messages[saved.messages.length-1].content,"Earlier retry.");
});

test("overlapping edits to the same conversation cannot lose a turn; an error releases the lock", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-session-lock-"));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const home = path.join(root,"state");
  const project = path.join(root,"project");
  await fs.mkdir(project);
  const sessionId = await withSession(home,project,undefined,async (session,_workspace,save) => {
    session.title = "Original";
    await save();
    return session.sessionId;
  });
  let release, acquired;
  const started = new Promise(resolve => { acquired = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const first = withSession(home,project,sessionId,async (session,_workspace,save) => {
    acquired(); await paused; session.title = "Updated"; await save();
    throw new Error("Intentional interruption");
  });
  await started;
  try {
    assert.equal((await readSession(home,project,sessionId)).title, "Original");
    await assert.rejects(withSession(home,project,sessionId,() => assert.fail("second writer acquired lock")), /in use/);
  } finally { release(); }
  await assert.rejects(first, /Intentional interruption/);
  await withSession(home,project,sessionId,async session => assert.equal(session.title,"Updated"));
  assert.deepEqual((await listSessions(home,project)).map(row => row.sessionId), [sessionId]);
});

test("Windows releases the conversation lock when its writer exits during a turn",
  {skip:process.platform !== "win32",timeout:20000},async t => {
    const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-interrupted-writer-"));
    t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
    const home=path.join(root,"state"),project=path.join(root,"project");
    await fs.mkdir(project);
    const script = `
      import {withSession} from ${JSON.stringify(new URL("../packages/engine/sessions.js",import.meta.url).href)};
      await withSession(process.argv[1],process.argv[2],undefined,async (session,_workspace,save) => {
        session.outcome="in_progress";
        session.messages.push({role:"user",content:"Keep this request."});
        await save();
        process.send(session.sessionId);
        // Keep the suspended session reachable until the parent terminates this writer.
        await new Promise(resolve=>process.once("message",resolve));
      });
    `;
    const child=spawn(process.execPath,["--input-type=module","-e",script,home,project],{
      windowsHide:true,stdio:["ignore","ignore","inherit","ipc"],
    });
    const exited=once(child,"exit");
    let id;
    try {
      [id]=await Promise.race([once(child,"message"),exited.then(()=>{throw Error("Writer exited before saving.");})]);
      await assert.rejects(withSession(home,project,id,()=>assert.fail("live writer was displaced")),{code:"SESSION_BUSY"});
    } finally { child.kill("SIGKILL"); await exited; }
    await withSession(home,project,id,async session=>{
      assert.equal(session.outcome,"in_progress");
      assert.deepEqual(session.messages,[{role:"user",content:"Keep this request."}]);
    });
  });

test("workspace titles and pins survive a concurrent turn and remain independently searchable",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-organize-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const home = path.join(tmp,"state"), project = path.join(tmp,"project"), other = path.join(tmp,"other");
  await Promise.all([fs.mkdir(project),fs.mkdir(other)]);
  const id = await withSession(home,project,undefined,async(session,_root,save) => {
    session.title = "Original";
    session.messages = [{role:"user",content:"Find this message later."}];
    await save();
    return session.sessionId;
  });
  const organize = (action,title) => organizeSession(home,project,{sessionId:id,action,title});
  await withSession(home,project,id,async(session,_root,save) => {
    await Promise.all([organize("pin"),organize("rename","  Invoice audit  ")]);
    session.messages.push({role:"assistant",content:"Completed."});
    await save();
  });
  const [saved] = await listSessions(home,project);
  assert.equal(saved.pinned,true);
  assert.equal(saved.title,"Invoice audit");
  assert.equal((await searchSessions(home,project,"invoice")).groups[0].sessionId,id);
  assert.equal((await searchSessions(home,project,"this message")).groups[0].title,saved.title);
  assert.equal((await searchSessions(home,project,"Original")).groups.length,0);
  await assert.rejects(organizeSession(home,other,{sessionId:id,action:"pin"}),/not found/i);
  await assert.rejects(organize("rename","  "),/Enter a title/);
  await organize("unpin");
  await organize("unpin");
  const [recent] = await listSessions(home,project);
  assert.deepEqual(recent,{sessionId:id,title:saved.title,updatedAt:saved.updatedAt});
  assert.equal((await readSession(home,project,id)).messages.length,2);
});

async function holdWindowsReader(file) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$reader=[IO.File]::Open($env:CF_TEST_JOURNAL,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)",
    "try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $reader.Dispose() }",
  ].join("\n");
  const child = spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
    {env:{...process.env,CF_TEST_JOURNAL:file},windowsHide:true,stdio:["pipe","pipe","inherit"]});
  const output = createInterface({input:child.stdout});
  const exited = once(child,"exit");
  try {
    const [ready] = await Promise.race([once(output,"line"),exited]);
    assert.equal(ready,"ready","Reader failed to open the journal.");
  } catch (error) { child.kill(); throw error; }
  return async () => { child.stdin.end(); await exited; };
}

test("Windows readers can briefly hold the journal during metering without losing a turn or repeating a request",
  {skip:process.platform !== "win32",timeout:20000},async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-journal-reader-"));
    t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
    const home = path.join(root,"data"), workspace = path.join(root,"project"), profilePath = path.join(root,"profile.json");
    await fs.mkdir(workspace);
    await fs.writeFile(profilePath,JSON.stringify({version:1,defaultProfile:"main",connection:{baseURL:"http://localhost",stream:false},
      models:[{id:"sample"}],profiles:[{id:"main",pool:["sample"],rules:[]}]}));
    const engine = await createEngine({home,profilePath});
    const id = await withSession(home,workspace,undefined,async (session,_workspace,save) => {
      await save(); return session.sessionId;
    });
    const [scope] = await fs.readdir(path.join(home,"sessions"));
    const dir = path.join(home,"sessions",scope), file = path.join(dir,id+".json");

    let release, previous, sharingDenials = 0, requests = 0;
    const rename = fs.rename.bind(fs);
    t.mock.method(fs,"rename",async (source,dest) => {
      try { return await rename(source,dest); }
      catch (error) {
        // Release only after a real failed Windows rename. No delay or
        // scheduler assumption determines whether this exercises the retry.
        if (release && dest === file && error.code === "EPERM") {
          sharingDenials++;
          assert.deepEqual(JSON.parse(await fs.readFile(file,"utf8")),previous);
          await release(); release=undefined;
        }
        throw error;
      }
    });
    t.mock.method(globalThis,"fetch",async () => {
      requests++;
      previous=JSON.parse(await fs.readFile(file,"utf8"));
      release=await holdWindowsReader(file);
      return Response.json({choices:[{message:{content:"Ready."}}],usage:{prompt_tokens:2,completion_tokens:1}});
    });
    try {
      const result = await engine.run({workspace,sessionId:id,prompt:"Start.",toolsEnabled:false});
      assert.equal(result.cost.calls,1);
      assert.equal(requests,1);
      assert.equal(sharingDenials,1);
      const saved = await readSession(home,workspace,id);
      assert.equal(saved.outcome,"complete");
      assert.equal(saved.ledger.length,1);
      assert.equal(saved.messages.at(-1).content,"Ready.");

      // A persistent denial must surface and leave the prior journal intact.
      const held = await holdWindowsReader(file);
      try {
        await assert.rejects(withSession(home,workspace,id,async (session,_workspace,save) => {
          session.title="Should not persist"; await save();
        }),{code:"EPERM",syscall:"rename"});
        assert.deepEqual(await readSession(home,workspace,id),saved);
        assert.deepEqual(await fs.readdir(dir),[id+".json"]);
      } finally { await held(); }
    } finally { if (release) await release(); }
  });
