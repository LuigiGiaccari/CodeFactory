import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { packJournal } from "../packages/engine/history.js";
import { deleteSession, readManifest, readSession, withSession } from "../packages/engine/sessions.js";

async function setup(t, count = 0) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"cf-failed-save-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(dir,"data"), workspace = path.join(dir,"repo"), profilePath = path.join(dir,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost"},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}]}));
  const engine = await createEngine({home,profilePath});
  const sessionId = await withSession(home,workspace,undefined,async (session,_root,save) => {
    session.ledger = Array.from({length:count}, () => ({kind:"completion",status:"success",model:"sample",usage:null}));
    await save();
    return session.sessionId;
  });
  return {engine,home,workspace,profilePath,sessionId};
}

// Capture a real manifest and real, fully written pending file immediately before
// rename. Restoring those bytes into this isolated fixture reproduces the durable
// filesystem state of a writer that exited at that instruction boundary.
async function stagedFailure(t, count = 0, cancel = false) {
  const fixture = await setup(t,count);
  const {engine,home,workspace,sessionId} = fixture;
  const controller = new AbortController();
  t.mock.method(globalThis,"fetch",async () => {
    if (cancel) controller.abort();
    return Response.json({error:{code:"invalid_api_key",message:"private-provider-body"}},{status:401});
  });
  let stage;
  const rename = fs.rename.bind(fs);
  t.mock.method(fs,"rename",async (pending,file) => {
    if (pending.endsWith(".failed.tmp") && path.basename(file) === sessionId+".json") {
      stage = {pending,file,base:await fs.readFile(file),next:await fs.readFile(pending)};
      const live = await readSession(home,workspace,sessionId);
      assert.equal(live.outcome,"in_progress");
      assert.equal(live.ledger.length,count);
    }
    return rename(pending,file);
  });
  await assert.rejects(engine.run({workspace,sessionId,prompt:"Private prompt.",toolsEnabled:false,signal:controller.signal}));
  assert.ok(stage);
  await fs.writeFile(stage.file,stage.base);
  await fs.writeFile(stage.pending,stage.next);
  return {...fixture,...stage};
}

// Older writers sealed a failed request even while its routing decision was pending.
async function sealedFailure(t) {
  const stage = await stagedFailure(t,127);
  const next = JSON.parse(stage.next);
  Object.assign(next,await packJournal(stage.home,stage.workspace,{ledger:next.ledger}));
  stage.next = Buffer.from(JSON.stringify(next));
  await fs.writeFile(stage.pending,stage.next);
  return stage;
}

test("recovery seals a full ledger tail if routing was interrupted before the decision", async t => {
  const {home,workspace,sessionId,next} = await stagedFailure(t,127);
  const unpublished = JSON.parse(next);
  assert.equal(unpublished.ledger.length,128);
  assert.equal(unpublished.ledger.at(-1).failure.httpStatus,401);
  const recovered = await readManifest(home,workspace,sessionId);
  assert.equal(recovered.outcome,"failed");
  assert.deepEqual(recovered.ledger,[]);
  assert.equal(recovered.ledgerCheckpoint.count,128);
  assert.equal(recovered.ledgerCheckpoint.costs.failedCalls,1);
  assert.deepEqual((await readSession(home,workspace,sessionId)).ledger,unpublished.ledger);
});

test("a report recovers a failed accounting save across ledger rotation and retains it on the next write", async t => {
  const {engine,home,workspace,sessionId,pending,file} = await sealedFailure(t);
  const unpublished = JSON.parse(await fs.readFile(pending,"utf8"));
  assert.deepEqual(unpublished.ledger,[]);
  assert.equal(unpublished.historyParts.ledger.at(-1).count,128);
  const receipt = await engine.reportConversation({workspace,sessionId,description:"Interrupted desktop turn."});
  const text = await fs.readFile(receipt.path,"utf8"), report = JSON.parse(text);
  assert.equal(report.lastOutcome,"failed");
  assert.equal(report.cost.calls,128);
  assert.equal(report.lastFailedCompletion.httpStatus,401);
  assert.equal(report.lastFailedCompletion.fallbackDecision,undefined);
  assert.deepEqual(report.failure.providerDetails,{code:"invalid_api_key"});
  assert.doesNotMatch(text,/private-provider-body|Private prompt|localhost/);
  const recovered = JSON.parse(await fs.readFile(file,"utf8"));
  assert.equal(recovered.restartTurns.at(-1).endIndex,0);
  assert.equal(recovered.restartTurns.at(-1).metrics.endedAt,unpublished.updatedAt);
  assert.equal(recovered.journalGeneration,undefined);
  await assert.rejects(fs.access(pending),{code:"ENOENT"});
  await withSession(home,workspace,sessionId,async (session,_root,save) => {
    assert.equal(session.ledger.at(-1).failure.httpStatus,401);
    session.title = "Renamed after recovery";
    await save();
  });
  assert.equal((await readSession(home,workspace,sessionId)).ledger.length,128);
  const {inferences}=await engine.requestInsights({workspace,sessionId});
  assert.ok(Number.isSafeInteger(inferences.at(-1).durationMs) && inferences.at(-1).durationMs>=0);
  assert.ok(inferences.slice(0,-1).every(call=>!Object.hasOwn(call,"durationMs")));
});

test("a subsequent writer finalizes a staged caller cancellation before starting its changes", async t => {
  const {home,workspace,sessionId} = await stagedFailure(t,0,true);
  await withSession(home,workspace,sessionId,async (session,_root,save) => {
    assert.equal(session.outcome,"cancelled");
    assert.equal(session.failure.type,"cancelled");
    assert.equal(session.ledger[0].failure.type,"caller_cancelled");
    assert.deepEqual(session.failure.fallbackDecision,{reason:"cancelled",remainingCandidates:0});
    session.title = "Continued";
    await save();
  });
  assert.equal((await readManifest(home,workspace,sessionId)).title,"Continued");
});

test("a report recovers the requested and observed output of a clipped retry before its accounting rename", async t => {
  const {engine,home,workspace,sessionId} = await setup(t);
  const requested = [];
  t.mock.method(globalThis,"fetch",async (_url,request) => {
    requested.push(JSON.parse(request.body).max_completion_tokens);
    return Response.json({choices:[{finish_reason:"length",message:{tool_calls:[
      {id:"incomplete",type:"function",function:{name:"write_file",arguments:'{"path":"private-tool-fragment'}},
    ]}}],usage:{prompt_tokens:16000,completion_tokens:4096}});
  });
  let stage;
  const rename = fs.rename.bind(fs);
  t.mock.method(fs,"rename",async (pending,file) => {
    if (pending.endsWith(".failed.tmp") && requested.length === 2) {
      stage = {pending,file,base:await fs.readFile(file),next:await fs.readFile(pending)};
    }
    return rename(pending,file);
  });
  await assert.rejects(engine.run({workspace,sessionId,model:"sample",prompt:"Save a test document."}), {transportReason:"tool_output_truncated"});
  assert.deepEqual(requested,[65536,65536]);
  assert.ok(stage);
  await fs.writeFile(stage.file,stage.base);
  await fs.writeFile(stage.pending,stage.next);
  const receipt = await engine.reportConversation({workspace,sessionId,description:"Interrupted during a clipped retry."});
  const raw = await fs.readFile(receipt.path,"utf8"), report = JSON.parse(raw);
  assert.equal(report.lastFailedCompletion.requestedOutputTokens,65536);
  assert.equal(report.lastFailedCompletion.observedOutputTokens,4096);
  assert.equal(report.lastFailedCompletion.finishReason,"length");
  assert.doesNotMatch(raw,/private-tool-fragment/);
  const session = await readSession(home,workspace,sessionId);
  assert.deepEqual(session.ledger.map(row => [row.failure.requestedOutputTokens,row.failure.observedOutputTokens]),
    [[65536,4096],[65536,4096]]);
});

for (const invalid of ["partial","wrong parent","wrong ledger","missing segment"]) {
  test(`an uncommitted failed save with ${invalid} leaves the published generation usable`, async t => {
    const {home,workspace,sessionId,pending,next,base} = invalid === "missing segment" ? await sealedFailure(t) : await stagedFailure(t);
    const candidate = JSON.parse(next);
    if (invalid === "wrong parent") candidate.failedSaveParent = candidate.journalGeneration;
    if (invalid === "wrong ledger") candidate.ledger.at(-1).status = "success";
    if (invalid === "missing segment") candidate.historyParts.ledger[0].hash = "0".repeat(64);
    await fs.writeFile(pending,invalid === "partial" ? '{"sessionId":' : JSON.stringify(candidate));
    assert.deepEqual(await readManifest(home,workspace,sessionId),JSON.parse(base));
    await assert.rejects(fs.access(pending),{code:"ENOENT"});
    await withSession(home,workspace,sessionId,async (session,_root,save) => { session.title = "Newer"; await save(); });
    assert.equal((await readManifest(home,workspace,sessionId)).title,"Newer");
  });
}

test("a stale pending file cannot supersede a later generation with the same turn and ledger length", async t => {
  const {home,workspace,sessionId,pending,next,base} = await stagedFailure(t);
  await fs.unlink(pending);
  await withSession(home,workspace,sessionId,async (session,_root,save) => { session.title = "Newer"; await save(); });
  await fs.writeFile(pending,next);
  const later = await readManifest(home,workspace,sessionId);
  assert.notEqual(later.journalGeneration,JSON.parse(base).journalGeneration);
  assert.equal(later.title,"Newer");
  assert.equal(later.ledger.length,0);
  assert.equal(later.outcome,"in_progress");
});

test("only failed accounting is recovered from a stage containing unrelated changes", async t => {
  const {home,workspace,sessionId,pending,next,base} = await sealedFailure(t);
  const committed = JSON.parse(base), staged = JSON.parse(next);
  staged.actPermissions = {read:true,edit:true,commands:true};
  staged.projectRoots = ["unapproved-root"];
  staged.title = "Unpublished rename";
  staged.spendingBudget = {currency:"USD",amount:12345};
  staged.restartTurns.at(-1).rulePaths = ["unapproved-rule"];
  staged.restartTurns.at(-1).providerFinishReasons = ["unpublished-private-string"];
  staged.ledgerCheckpoint.costs = {calls:999999};
  await fs.writeFile(pending,JSON.stringify(staged));
  const recovered = await readManifest(home,workspace,sessionId);
  assert.equal(recovered.outcome,"failed");
  for (const field of ["actPermissions","projectRoots","title","spendingBudget"]) {
    assert.deepEqual(recovered[field],committed[field],field);
  }
  assert.equal(recovered.restartTurns.at(-1).rulePaths,undefined);
  assert.deepEqual(recovered.restartTurns.at(-1).providerFinishReasons,[null]);
  assert.deepEqual(recovered.ledgerCheckpoint,JSON.parse(next).ledgerCheckpoint);
});

for (const cancel of [false,true]) {
  test(`an already published failed call is terminalized only after the writer is gone (caller cancelled=${cancel})`, async t => {
    const {engine,home,workspace,sessionId,pending,file,next} = await stagedFailure(t,127,cancel);
    const published = JSON.parse(next);
    published.updatedAt = "2024-01-02T03:04:05.678Z";
    await fs.writeFile(file,JSON.stringify(published));
    await fs.unlink(pending);
    const lock = await fs.open(file+".lock","wx");
    try {
      const current = await readManifest(home,workspace,sessionId);
      assert.equal(current.outcome,"in_progress");
      assert.equal(current.restartTurns.at(-1).lastFailedCompletion.type,cancel ? "caller_cancelled" : "provider");
    } finally { await lock.close(); await fs.unlink(file+".lock"); }
    const receipt = await engine.reportConversation({workspace,sessionId,description:"Interrupted desktop turn."});
    const report = JSON.parse(await fs.readFile(receipt.path,"utf8"));
    assert.equal(report.lastOutcome,cancel ? "cancelled" : "failed");
    assert.equal(report.failure.type,cancel ? "cancelled" : "failed");
    assert.equal(report.failure.interruptedAfterFailedCall,true);
    assert.equal(report.lastFailedCompletion.type,cancel ? "caller_cancelled" : "provider");
    assert.deepEqual(report.lastFailedCompletion.fallbackDecision,cancel ? {reason:"cancelled",remainingCandidates:0} : undefined);
    assert.equal(report.providerFailures,undefined);
    assert.equal(report.cost.calls,128);
    const stored = JSON.parse(await fs.readFile(file,"utf8"));
    assert.equal(stored.failedSaveParent,undefined);
    assert.equal(stored.restartTurns.at(-1).endIndex,0);
    assert.equal(stored.restartTurns.at(-1).metrics.endedAt,published.updatedAt);
    assert.notEqual(stored.attentionAt,published.updatedAt);
    assert.equal(stored.attentionAt,stored.updatedAt);
  });
}

test("deleting an unopened interrupted chat removes only its owned failed stages", async t => {
  const {home,workspace,sessionId,pending,file} = await stagedFailure(t);
  const stale = file+".01234567-89ab-cdef-0123-456789abcdef.failed.tmp";
  const interruptedPublish = file+".fedcba98-7654-3210-fedc-ba9876543210.tmp";
  const unrelated = file+".unrelated.tmp";
  await fs.writeFile(interruptedPublish,"interrupted terminal journal publication");
  await fs.writeFile(stale,"older failed-call checkpoint");
  await fs.writeFile(unrelated,"unrelated file");
  await deleteSession(home,workspace,sessionId);
  for (const path of [file,pending,stale,interruptedPublish]) await assert.rejects(fs.access(path),{code:"ENOENT"});
  assert.equal(await fs.readFile(unrelated,"utf8"),"unrelated file");
});

test("Windows recovers after a real process exit at failed-call publication", {skip:process.platform !== "win32",timeout:20000}, async t => {
  const {home,workspace,profilePath,sessionId} = await setup(t);
  const script = `
    import fs from "node:fs/promises";
    import {createEngine} from ${JSON.stringify(new URL("../packages/engine/index.js",import.meta.url).href)};
    const [home,workspace,profilePath,sessionId] = process.argv.slice(1);
    globalThis.fetch = async () => Response.json({error:{code:"invalid_api_key"}},{status:401});
    const rename = fs.rename.bind(fs);
    fs.rename = async (source,dest) => {
      if (!source.endsWith(".failed.tmp")) return rename(source,dest);
      process.send("pending");
      setInterval(()=>{},1000);
      await new Promise(()=>{});
    };
    const engine = await createEngine({home,profilePath});
    await engine.run({workspace,sessionId,prompt:"First question.",toolsEnabled:false});
  `;
  const child = spawn(process.execPath,["--input-type=module","-e",script,home,workspace,profilePath,sessionId],
    {windowsHide:true,stdio:["ignore","ignore","inherit","ipc"]});
  const exit = once(child,"exit");
  try {
    assert.deepEqual(await Promise.race([once(child,"message"),exit.then(()=>{throw Error("Writer exited early");})]),["pending",undefined]);
    const live = await readManifest(home,workspace,sessionId);
    assert.equal(live.outcome,"in_progress");
    assert.equal(live.ledger.length,0);
    await assert.rejects(withSession(home,workspace,sessionId,()=>assert.fail("live writer was displaced")),{code:"SESSION_BUSY"});
  } finally { child.kill("SIGKILL"); await exit; }
  const recovered = await readManifest(home,workspace,sessionId);
  assert.equal(recovered.outcome,"failed");
  assert.equal(recovered.ledger.length,1);
  assert.equal(recovered.failure.httpStatus,401);
});
