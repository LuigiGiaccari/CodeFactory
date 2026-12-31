import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {promisify} from "node:util";
import {privateActions,memoryPrompt,memoryCall} from "../packages/engine/private-state.js";
import {organizeSession,readSession,withSession} from "../packages/engine/sessions.js";
import {summarizeCosts} from "../packages/engine/accounting.js";

async function setup(t) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-private-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(tmp,"a"),other=path.join(tmp,"b"),home=path.join(tmp,"data");
  await Promise.all([workspace,other].map(dir=>fs.mkdir(dir)));
  const config={models:[]};
  return {tmp,workspace,other,home,config,api:privateActions({home,config})};
}

test("undoing a removed decision restores its identity, apply mode and source without losing intervening notes",async t=>{
  const {workspace,home,api,config}=await setup(t);
  const decision={kind:"decision",text:"Keep the fixture data in the project folder.",key:"fixture-data"};
  const seed={workspace,sessionId:"example-source",index:3,items:[decision],onSave:()=>{}};
  await api.collectTurnMemory(seed);
  const [learned]=await api.listMemory({workspace});
  const saved=await api.updateMemory({workspace,...learned,applyMode:"always"});
  let undo;
  await api.removeMemory({workspace,...saved,offerUndo:restore=>{undo=restore;}});
  await api.collectTurnMemory(seed);
  assert.deepEqual(await api.listMemory({workspace}),[],"A removed decision stays suppressed before undo.");
  const peer=privateActions({home,config});
  const other=await peer.addMemory({workspace,scope:saved.scope,text:"Unrelated work in another window."});
  assert.deepEqual(await undo(),saved);
  assert.deepEqual(await peer.listMemory({workspace}),[saved,other]);
  await assert.rejects(undo(),/already exists/);
  await api.removeMemory({workspace,...saved,offerUndo:restore=>{undo=restore;}});
  const replacement=await peer.addMemory({workspace,scope:saved.scope,text:saved.text});
  await assert.rejects(undo(),/already exists/);
  assert.deepEqual(await api.listMemory({workspace}),[other,replacement]);
});

test("Markdown export round trips visible archived turns, code, whitespace and side questions",async t=>{
  const {workspace,other,api,home,tmp}=await setup(t);
  const rows=[...Array.from({length:132},(_,i)=>({role:"user",content:"Earlier turn "+i})),
    {role:"user",content:"\n  ## User\r\n~~~md\r\n## Assistant\r\n~~~\r\n\n"},
    {role:"assistant",content:" \r\n"},
    {role:"user",content:"Include the smoke tests.",steering:true},
    {role:"user",content:"Extra context?",sideQuestion:true},
    {role:"assistant",content:"A side reply.",sideQuestion:true},
    {role:"assistant",content:"An unclosed fence follows.\n```js\n  example()  "}];
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.title="Original title";
    session.messages=[...rows,{role:"tool",content:"hidden tool content"},{role:"system",content:"hidden system content"}];
    await save();
    return session.sessionId;
  });
  await organizeSession(home,workspace,{sessionId,action:"rename",title:"Compatibility notes"});
  const markdown=await api.exportConversation({workspace,sessionId});
  assert.ok(markdown.startsWith("# Compatibility notes\n"));
  assert.ok(markdown.includes(rows.at(-1).content));
  assert.doesNotMatch(markdown,/hidden (tool|system) content/);
  const file=path.join(tmp,"notes.md");
  await fs.writeFile(file,markdown);
  const imported=await api.importConversation({workspace:other,file});
  assert.equal(imported.skipped,0);
  assert.deepEqual((await readSession(home,other,imported.sessionId)).messages,rows);
});

test("native Markdown keeps message boundaries under LF and Windows line endings",async t=>{
  const {workspace,other,api,home,tmp}=await setup(t);
  const rows=[{role:"user",content:"Terminal progress ends in a carriage return\r"},
    {role:"assistant",content:"Reply with trailing spaces  "}];
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=rows;
    await save();
    return session.sessionId;
  });
  const markdown=await api.exportConversation({workspace,sessionId});
  for (const [platform,source] of [["LF",markdown],["CRLF",markdown.replaceAll("\n","\r\n")]]) {
    const file=path.join(tmp,platform+".md");
    await fs.writeFile(file,source);
    const imported=await api.importConversation({workspace:other,file});
    assert.deepEqual((await readSession(home,other,imported.sessionId)).messages,rows,platform);
  }
});

test("workspace notes follow registered worktrees even with a large Git listing",async t=>{
  const {tmp,workspace,other,api}=await setup(t);
  const linked=path.join(tmp,"linked");
  const git=(...args)=>promisify(execFile)("git",["-C",workspace,...args],{windowsHide:true});
  await git("init","--quiet");
  await git("-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qm","Initial","--allow-empty");
  await git("worktree","add","--quiet","--detach",linked);
  // A long lock reason produces a large listing without creating hundreds of checkouts.
  await git("worktree","lock","--reason","review ".repeat(2500),linked);
  const memory=workspace=>api.memoryFilePath({workspace,scope:"workspace"});
  const original=await memory(workspace);
  assert.equal(await memory(linked),original);
  await fs.copyFile(path.join(linked,".git"),path.join(other,".git"));
  assert.notEqual(await memory(other),original,"Copying the worktree pointer does not register a checkout");
});

test("private notes require trusted clone groups and reject stale edits",async t=>{
  const {workspace,other,api,home,config}=await setup(t);
  const git=promisify(execFile);
  for (const [dir,url] of [[workspace,"https://example.invalid/team/project.git"],[other,"git@example.invalid:team/project.git"]]) {
    await git("git",["init","--quiet",dir]);await git("git",["-C",dir,"remote","add","origin",url]);
  }
  const separate=await api.addMemory({workspace,scope:"workspace",text:"Separate note."});
  const projectFile = dir => api.memoryFilePath({workspace:dir,scope:"workspace"});
  assert.notEqual(await projectFile(workspace),await projectFile(other));
  assert.ok((await fs.readFile(await projectFile(workspace),"utf8")).includes(separate.text));
  assert.equal(await api.memoryFilePath({workspace,scope:"user"}),path.join(await fs.realpath(home),"memory","personal.md"));
  await assert.rejects(api.memoryFilePath({workspace,scope:"other"}),/Choose user or workspace memory/);
  assert.deepEqual(await api.listMemory({workspace:other}),[]);
  await api.removeMemory({workspace,scope:"workspace",id:separate.id});
  config.memory={sharedWorkspaces:{example:[workspace,other]}};
  assert.equal(await projectFile(workspace),await projectFile(other));
  const note=await api.addMemory({workspace,scope:"workspace",text:"Use whole metres."});
  assert.deepEqual(await api.listMemory({workspace:other}),[note]);
  assert.equal((await api.addMemory({workspace,scope:"workspace",text:note.text})).id,note.id);
  await api.updateMemory({workspace,...note,previousText:note.text,text:"Use millimetres."});
  await assert.rejects(api.removeMemory({workspace,...note,previousText:note.text}),/changed/);
  const data={home,config,workspace,prompt:"millimetres"};
  assert.match(await memoryPrompt(data),/millimetres/);
  await api.removeMemory({workspace,...note});
  assert.equal(await memoryPrompt(data),"");
  assert.deepEqual(await fs.readdir(workspace),[".git"]);
});

test("old JSON notes migrate to editable Markdown and recall leaves a neutral journal receipt",async t=>{
  const {workspace,other,api,home,config}=await setup(t);
  const data={home,config,workspace}, text="Synthetic scope note";
  const file=await api.memoryFilePath({workspace,scope:"workspace"});
  const legacy=file.slice(0,-3)+".json";
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(legacy,JSON.stringify([{id:"old",scope:"workspace",text,applyMode:"always"}]));
  assert.equal((await api.listMemory({workspace}))[0].id,"old");
  assert.ok((await fs.readFile(file,"utf8")).includes(text));
  assert.ok(!(await fs.readFile(legacy,"utf8")).includes(text));
  const found=await memoryCall({...data,call:{name:"recall_memory",arguments:'{"query":"scope"}'}});
  assert.ok(found.content.includes(text) && !found.persisted.includes(text));
  assert.deepEqual(await api.listMemory({workspace:other}),[]);
  const inside=privateActions({config,home:path.join(workspace,"state")});
  await assert.rejects(inside.addMemory({workspace,text}),/outside/);
  assert.deepEqual(await fs.readdir(workspace),[]);
});

test("overlapping memory writers preserve distinct notes, deduplicate identical saves and reject a stale edit",async t=>{
  const {workspace,other,api,home}=await setup(t);
  const run=promisify(execFile);
  const moduleUrl=new URL("../packages/engine/private-state.js",import.meta.url).href;
  const worker=`
    import {privateActions} from ${JSON.stringify(moduleUrl)};
    const [home,workspace,worker]=process.argv.slice(1);
    const api=privateActions({home,config:{}});
    const save=text=>api.addMemory({workspace,scope:"workspace",text});
    await Promise.all([...Array.from({length:8},(_,i)=>save("writer "+worker+" item "+i)),save("shared note")]);
  `;
  const writers=await Promise.allSettled(Array.from({length:4},(_,i)=>run(process.execPath,["--input-type=module","--eval",worker,home,workspace,String(i)])));
  for (const result of writers) if (result.status==="rejected") throw result.reason;
  const notes=await api.listMemory({workspace});
  assert.equal(notes.length,33);
  assert.equal(new Set(notes.map(note=>note.text)).size,33);
  assert.deepEqual(await api.listMemory({workspace:other}),[]);
  const note=notes.find(n=>n.text==="shared note");
  const edits=await Promise.allSettled(["new value","other new value"].map(text=>
    api.updateMemory({workspace,...note,previousText:note.text,text})));
  assert.equal(edits.filter(result=>result.status==="fulfilled").length,1);
  assert.match(edits.find(result=>result.status==="rejected").reason.message,/note has changed/i);
  assert.deepEqual((await fs.readdir(path.join(home,"memory"))).filter(name=>name.endsWith(".lock") || name.endsWith(".tmp")),[]);
});

test("overlapping local note changes publish together and preserve independent results",async t=>{
  const {workspace,api,home}=await setup(t);
  const scope={workspace,scope:"user"};
  const seed=await api.addMemory({...scope,text:"Original"});
  const file=path.join(home,"memory","personal.md");
  const realpath=fs.realpath, rename=fs.rename;
  const count=12, ready=Promise.withResolvers();
  let arrived=0, writes=0, fail=false;
  t.mock.method(fs,"realpath",async(name,...args)=>{
    const resolved=await realpath(name,...args);
    if (name===file && arrived<count) {
      if (++arrived===count) ready.resolve();
      await ready.promise;
    }
    return resolved;
  });
  t.mock.method(fs,"rename",(from,to)=>{
    if (to===file) {
      writes++;
      if (fail) throw Error("Publication failed");
    }
    return rename(from,to);
  });
  const newNotes=Array.from({length:count-2},(_,i)=>api.addMemory({...scope,text:"Note "+i}));
  const results=await Promise.allSettled([...newNotes,
    api.updateMemory({...scope,id:seed.id,previousText:"Original",text:"Revised"}),
    api.removeMemory({...scope,id:seed.id,previousText:"Stale"})]);
  assert.equal(writes,1);
  assert.equal(results.slice(0,-1).every(row=>row.status==="fulfilled"),true);
  assert.match(results.at(-1).reason.message,/note has changed/i);
  const saved=await api.listMemory(scope);
  assert.deepEqual(new Set(saved.map(note=>note.text)),new Set(results.slice(0,-1).map(row=>row.value.text)));
  fail=true;
  const failures=await Promise.allSettled(["A","B"].map(text=>api.addMemory({...scope,text})));
  assert.ok(failures.every(row=>row.status==="rejected" && /Publication failed/.test(row.reason.message)));
  assert.deepEqual(await api.listMemory(scope),saved);
  fail=false;
  assert.equal((await api.addMemory({...scope,text:"Retry"})).text,"Retry");
});

test("full memory stores return relevant live notes within the selected model's budget",async t=>{
  const {workspace,other,api,home,config}=await setup(t);
  config.models=[{id:"small",contextWindow:1280}];
  config.memory={maxTokens:"10%"};
  await api.addMemory({workspace,scope:"workspace",text:"Workspace seed."});
  await api.addMemory({workspace,scope:"user",text:"Personal seed."});
  const dir=path.join(home,"memory");
  const files=await fs.readdir(dir);
  for (const name of files) {
    const file=path.join(dir,name);
    const scope=name==="personal.md" ? "user" : "workspace";
    const entries=Array.from({length:998},(_,i)=>"Unrelated fixture note "+i);
    entries.push(scope+" keyneedle "+"字".repeat(220),scope+" keyneedle command");
    await fs.writeFile(file,entries.join("\n\n"));
  }
  assert.equal((await api.listMemory({workspace})).length,2000);
  await assert.rejects(api.addMemory({workspace,text:"one more"}),/Review existing notes/);
  const read=(query,root=workspace)=>memoryCall({home,workspace:root,config,model:"small",
    call:{name:"recall_memory",arguments:JSON.stringify({query})}});
  const found=await read("keyneedle");
  assert.match(found.content,/workspace keyneedle command/);
  assert.match(found.content,/user keyneedle command/);
  assert.doesNotMatch(found.content,/Unrelated|字/);
  assert.ok(Math.ceil(Buffer.byteLength(JSON.stringify(found.content))/4)<=128);
  assert.equal((await read("missingkeyword")).content,"No notes found.");
  assert.doesNotMatch((await read("keyneedle",other)).content,/workspace keyneedle/);
  const options={home,workspace,config,model:"small",prompt:"keyneedle"};
  const preview=await memoryPrompt(options);
  assert.match(preview,/workspace keyneedle command/);
  assert.doesNotMatch(preview,/Unrelated|字/);
  assert.ok(Math.ceil(Buffer.byteLength(JSON.stringify(preview))/4)<=128);
});

test("manual notes use meaningful words, explicit apply modes and the shared memory budget",async t=>{
  const {workspace,api,home,config}=await setup(t);
  const options={home,workspace,config,prompt:"Please rename the sidebar icons"};
  const note=await api.addMemory({workspace,text:"Please calibrate the spectrometers weekly."});
  assert.equal(note.applyMode,"relevant");
  assert.equal(await memoryPrompt(options),"");
  assert.match(await memoryPrompt({...options,prompt:"Inspect SPECTROMETERS"}),/calibrate/);
  const pinned=await api.addMemory({workspace,text:"Use HTTPS for GitHub.",applyMode:"always"});
  config.memory={maxTokens:28};
  const both=await memoryPrompt({...options,prompt:"Calibrate spectrometers"});
  assert.match(both,/HTTPS/);
  assert.doesNotMatch(both,/calibrate/);
  assert.equal((await memoryCall({...options,call:{name:"recall_memory",arguments:'{"query":"sidebar"}'}})).content,"No notes found.");
  await api.memorySettings({workspace,enabled:false});
  assert.equal(await memoryPrompt(options),"");
  await api.memorySettings({workspace,enabled:true});
  assert.match(await memoryPrompt(options),/HTTPS/);
  await api.updateMemory({workspace,id:pinned.id,applyMode:"relevant",previousApplyMode:"always"});
  assert.equal(await memoryPrompt(options),"");
  await assert.rejects(api.updateMemory({workspace,id:pinned.id,text:"Unexpected",previousApplyMode:"always"}),/changed/);
  await assert.rejects(api.removeMemory({workspace,scope:pinned.scope,id:pinned.id,previousApplyMode:"always"}),/changed/);
  await assert.rejects(api.addMemory({workspace,text:"Invalid mode",applyMode:"typo"}),/apply mode/);
  await assert.rejects(fs.access(path.join(home,"memory-context")),{code:"ENOENT"});
});

test("multi-conversation import is explicit, idempotent and preserves source, visible text and charges",async t=>{
  const {workspace,other,api,home,tmp}=await setup(t);
  const file=path.join(tmp,"history.json");
  const data={tasks:[{id:"one",title:"First",messages:[{role:"user",text:"One"}]},{
    id:"two",title:"Second",messages:[{role:"system",content:"hidden rule"},
      {role:"user",content:[{type:"text",text:"Question"},{type:"tool_result",content:"private result"}]},
      {role:"assistant",metrics:{inputTokens:12,outputTokens:6,cacheReadTokens:3,cost:.1},content:[{type:"thinking",text:"hidden thought"},{type:"text",text:"Answer"}]}]}]};
  const original=JSON.stringify(data);await fs.writeFile(file,original);
  assert.equal((await api.importConversation({workspace,file,preview:true})).choices.length,2);
  await assert.rejects(api.importConversation({workspace,file}),/task ID/);
  const args={workspace,file,task:"two"};
  const copies=await Promise.all([api.importConversation(args),api.importConversation(args)]);
  assert.equal(copies.filter(copy=>copy.imported).length,1);
  assert.equal(copies[0].sessionId,copies[1].sessionId);
  const id=copies[0].sessionId, record=await readSession(home,workspace,id);
  assert.deepEqual(record.messages,[{role:"user",content:"Question"},{role:"assistant",content:"Answer"}]);
  const totals=summarizeCosts(record.ledger);
  assert.equal(totals.tokens.cachedInputTokens,3); assert.equal(totals.currencies[0].total,.1);
  await withSession(home,workspace,id,async (s,_,save)=>{s.messages.push({role:"user",content:"Continue"});await save();});
  assert.equal((await api.importConversation(args)).imported,false);
  assert.equal((await readSession(home,workspace,id)).messages.at(-1).content,"Continue");
  await assert.rejects(readSession(home,other,id),/not found/);
  assert.equal(await fs.readFile(file,"utf8"),original);
});

test("imported call ledgers preserve cache reads, measured charges and recorded durations",async t=>{
  const {workspace,api,home,tmp}=await setup(t);
  const file=path.join(tmp,"calls.json");
  await fs.writeFile(file,JSON.stringify({
    messages:[{role:"assistant",content:"Finished the build."}],
    ledger:[
      {kind:"completion",model:"build",durationMs:714,usage:{inputTokens:12,cacheReadTokens:8,actualCost:0.03,currency:"eur"}},
      {kind:"completion",model:"check",durationMs:0,usage:{inputTokens:5,cachedInputTokens:0,cacheReadTokens:4},
        cost:{source:"estimated",amount:0.01,currency:"eur"}},
      {durationMs:-1,usage:{cacheReadTokens:-1,actualCost:-1,currency:"EUR"}},
    ],
  }));
  const {sessionId}=await api.importConversation({workspace,file});
  const {ledger}=await readSession(home,workspace,sessionId);
  assert.deepEqual(ledger.map(entry=>entry.durationMs),[714,0,undefined]);
  assert.deepEqual(ledger.map(entry=>entry.usage?.cachedInputTokens),[8,0,undefined]);
  assert.deepEqual(ledger[0].cost,{source:"measured",amount:0.03,currency:"EUR"});
  assert.deepEqual(ledger[1].cost,{source:"estimated",amount:0.01,currency:"EUR"});
  assert.equal(ledger[2].cost.source,"unknown");
});

test("each task listed by import opens its own conversation when IDs collide",async t=>{
  const {workspace,home,tmp,api}=await setup(t);
  const file=path.join(tmp,"tasks.json");
  const tasks=[{id:"1",title:"Explicit ID"},{title:"No ID"},{id:1,title:"Numeric ID"},
    {id:"task-2",title:"Named task"},{id:"unique",title:"Unique ID"}]
    .map(task=>({...task,messages:[{role:"user",content:task.title}]}));
  await fs.writeFile(file,JSON.stringify({tasks}));
  const {choices}=await api.importConversation({workspace,file,preview:true});
  assert.equal(choices.at(-1).id,"unique");
  for (const {id,title} of choices) {
    const {sessionId}=await api.importConversation({workspace,file,task:id});
    assert.equal((await readSession(home,workspace,sessionId)).messages[0].content,title);
  }
});

test("JSONL imports the same message format for one record and for several",async t=>{
  const {workspace,home,tmp,api}=await setup(t);
  const file=path.join(tmp,"history.jsonl");
  const rows=[{role:"user",content:"First request."},{role:"assistant",content:"Reply."}];
  for (const messages of [rows.slice(0,1),rows]) {
    await fs.writeFile(file,messages.map(row=>JSON.stringify(row)).join("\n")+"\n");
    const {sessionId}=await api.importConversation({workspace,file});
    assert.deepEqual((await readSession(home,workspace,sessionId)).messages,messages);
  }
});

test("Markdown preserves fenced speaker headings and imports reported totals from the export header",async t=>{
  const {workspace,home,tmp,api}=await setup(t);
  const file=path.join(tmp,"history.md");
  const table="| **Exported by** | Example client |\n| **Cost** | $0.0040 |\n| **Tokens in** | 12 |";
  const code=["~~~md","## User","~~~"].join("\n");
  await fs.writeFile(file,"# Test\n"+table+"\n## User\nQuestion\n## Example client\n"+code+"\n## Activity\nDiagnostic");
  const {sessionId}=await api.importConversation({workspace,file});
  const record=await readSession(home,workspace,sessionId);
  assert.deepEqual(record.messages.map(m=>m.content),["Question",code]);
  assert.equal(summarizeCosts(record.ledger).currencies[0].measured,.004);
  assert.equal(summarizeCosts(record.ledger).tokens.inputTokens,12);
  assert.equal(summarizeCosts(record.ledger).calls,0);
  await fs.writeFile(file,"# Test\n## You\nQuestion\n## Other speaker\nAnswer");
  assert.deepEqual((await api.importConversation({workspace,file,preview:true})).possibleSpeakers,["Other speaker"]);
  await assert.rejects(api.importConversation({workspace,file}),/speaker/);
  await assert.rejects(api.importConversation({workspace,file,speaker:"Other speker"}),/speaker/);
  assert.equal((await api.importConversation({workspace,file,speaker:"Other speaker"})).messageCount,2);
  const jsonFile=path.join(tmp,"history.json");
  await fs.writeFile(jsonFile,JSON.stringify({possibleSpeakers:["Builder"],messages:[{role:"assistant",content:"Ready."}]}));
  assert.deepEqual((await api.importConversation({workspace,file:jsonFile,preview:true})).possibleSpeakers,["Builder"]);
  assert.equal((await api.importConversation({workspace,file:jsonFile,speaker:"Builder"})).messageCount,1);
});

test("Markdown import separates speakers after an inline code span at the start of a line",async t=>{
  const {workspace,home,tmp,api}=await setup(t);
  const file=path.join(tmp,"inline-example.md");
  const question="Try this invocation:\n```npm test```";
  await fs.writeFile(file,"# Build\n## User\n"+question+"\n## Assistant\nThe tests passed.");
  const {sessionId}=await api.importConversation({workspace,file});
  assert.deepEqual((await readSession(home,workspace,sessionId)).messages,[
    {role:"user",content:question},{role:"assistant",content:"The tests passed."},
  ]);
});
