import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, withSession } from "../packages/engine/sessions.js";
import { normalizeProfile } from "../packages/engine/profile.js";
import attachmentFixture from "./attachment-fixture.cjs";

async function fixture(t, respond, settings={}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-input-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home = path.join(tmp,"home"), workspace = path.join(tmp,"repo"), profilePath = path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    models:[{id:"sample"}],defaultProfile:"main",profiles:[{id:"main",pool:["sample"],rules:[]}],...settings}));
  const calls = [];
  t.mock.method(globalThis,"fetch",async (_url,{body}) => {
    const request = JSON.parse(body);
    calls.push(request);
    const reply=respond(request,calls.length);
    if (reply instanceof Response) return reply;
    return Response.json({choices:[{message:reply}],usage:{prompt_tokens:11,completion_tokens:2}});
  });
  return {engine:await createEngine({profilePath,home}),workspace,home,calls};
}

function toolCall(id,name,args) {
  return {id,type:"function",function:{name,arguments:JSON.stringify(args)}};
}

test("up to four independent reads overlap, with ordered replies and a write barrier",{timeout:15000},async t=>{
  const names=["one","two","three","four","five"];
  const reads=names.map(name=>name==="four"
    ? toolCall(name,"search_workspace",{query:name,mode:"path"}) : toolCall(name,"read_file",{path:name}));
  const write=toolCall("write","write_file",{path:"one",content:"revised"});
  const reread=toolCall("again","read_file",{path:"one"});
  const {engine,workspace,calls}=await fixture(t,(_request,n)=>n===1
    ? {tool_calls:[...reads,write,reread]} : {content:"Done"});
  await Promise.all(names.map(name=>fs.writeFile(path.join(workspace,name),name)));
  const waiting=Promise.withResolvers(), proceed=Promise.withResolvers();
  const slow=path.join(workspace,"one"), fast=path.join(workspace,"two");
  let blocked=false,started=0;
  const open=fs.open.bind(fs);
  t.mock.method(fs,"open",async(file,flags,...rest)=>{
    if (flags==="r" && file===slow && !blocked) {
      blocked=true;
      await proceed.promise;
    }
    if (flags==="r" && file===fast) waiting.resolve();
    return open(file,flags,...rest);
  });
  const run=engine.run({workspace,prompt:"Compare and edit",approveEdit:()=>true,
    onActivity:event=>{if (event.phase==="tool") started++;}});
  try {
    await waiting.promise;
    assert.equal(started,4);
  } finally { proceed.resolve(); }
  await run;
  const replies=calls[1].messages.filter(message=>message.role==="tool");
  assert.deepEqual(replies.map(message=>message.tool_call_id),[...names,"write","again"]);
  const contents=replies.map(message=>message.content);
  assert.match(contents[3],/four/);
  assert.deepEqual([...contents.slice(0,3),...contents.slice(4)],["one","two","three","five","Wrote one","revised"]);
});

test("tool commentary and the final reply keep separate live and saved message boundaries",async t=>{
  const {engine,workspace}=await fixture(t,(_request,n)=>n===1
    ? {content:"Checking the file.",tool_calls:[toolCall("read","read_file",{path:"note.txt"})]}
    : {content:"The file is ready."});
  await fs.writeFile(path.join(workspace,"note.txt"),"Ready");
  const events=[];
  const result=await engine.run({workspace,prompt:"Check note.txt",onText:text=>events.push(text),
    onToolCommentary:index=>events.push(index)});
  const page=await engine.conversationPage({workspace,sessionId:result.sessionId});
  assert.deepEqual(events,["Checking the file.",1,"The file is ready."]);
  assert.deepEqual(page.entries.map(({index,text,thinking})=>[index,text,!!thinking]),
    [[0,"Check note.txt",false],[1,"Checking the file.",true],[3,"The file is ready.",false]]);
});

test("a stopped read-only turn keeps its terminal marker after tool commentary when reopened",async t => {
  const {engine,workspace} = await fixture(t,()=>({
    content:"Checking the file.",tool_calls:[toolCall("read","read_file",{path:"note.txt"})]
  }));
  await fs.writeFile(path.join(workspace,"note.txt"),"Found.");
  const controller = new AbortController();
  let rounds = 0, sessionId;
  await assert.rejects(engine.run({workspace,prompt:"Check note.txt",signal:controller.signal,
    onActivity:event=>{if (event.phase === "generation" && ++rounds === 2) controller.abort();}}),error=>{
    sessionId = error.sessionId;
    return error.name === "AbortError";
  });
  const {entries} = await engine.conversationPage({workspace,sessionId});
  assert.deepEqual(entries.map(row=>row.text),["Check note.txt","Checking the file.","Turn stopped."]);
  assert.deepEqual(entries.map(row=>row.turnEnd?.outcome),[undefined,undefined,"cancelled"]);
  assert.deepEqual(entries.at(-1).work.timeline.map(event=>event.kind),["update","read"]);
  assert.equal(entries.at(-1).work.timeline[1].target,"note.txt");
  const markdown = await engine.exportConversation({workspace,sessionId});
  assert.match(markdown,/## Assistant\n\nTurn stopped\.\n$/);
  assert.doesNotMatch(markdown,/Found\./);
  const file = path.join(workspace,"stopped.md");
  await fs.writeFile(file,markdown);
  const imported = await engine.importConversation({workspace,file});
  const copy = await engine.conversationPage({workspace,sessionId:imported.sessionId});
  assert.deepEqual(copy.entries.map(row=>row.text),entries.map(row=>row.text));
});

test("Act continues a progress-only reply through an approved tool call and reports the result",async t=>{
  const progress="I’m pulling the current full snapshot—timestamp, all recent jobs, pending queue positions, and dependency blockers.";
  const {engine,workspace,home,calls}=await fixture(t,(request,n)=>{
    if (n===1) return {content:progress};
    if (n===2) return {tool_calls:[toolCall("read-jobs","read_file",{path:"jobs.txt"})]};
    assert.ok(JSON.stringify(request.messages).includes(report));
    return {content:report};
  },{maxToolRounds:1});
  const report="Job 42 is running on worker-7.";
  await fs.writeFile(path.join(workspace,"jobs.txt"),report);
  const approvals=[];
  const result=await engine.run({workspace,mode:"act",prompt:"Read jobs.txt and show my active jobs.",
    actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},
    approveRead:proposal=>{approvals.push(proposal.arguments.path);return true;}});
  assert.deepEqual(approvals,["jobs.txt"]);
  assert.deepEqual(calls.map(request=>!!request.tools),[true,true,false]);
  assert.equal(result.text,report);
  const saved=await readManifest(home,workspace,result.sessionId);
  assert.equal(saved.messages.at(-1).content,report);
  assert.equal(saved.outcome,"complete");
  assert.equal(saved.restartTurns.at(-1).metrics.toolCalls,1);
  assert.equal(result.cost.calls,3);
});

test("Act fails the turn if its one continuation again promises work without doing it",async t=>{
  const {engine,workspace,home,calls}=await fixture(t,(_request,n)=>{
    assert.ok(n<=2,"Only one continuation is allowed");
    return {content:"Let me just run the command."};
  });
  let sessionId;
  await assert.rejects(engine.run({workspace,mode:"act",prompt:"Read jobs.txt and show my active jobs."}),error=>{
    sessionId=error.sessionId;
    return Boolean(sessionId);
  });
  assert.equal(calls.length,2);
  const saved=await readManifest(home,workspace,sessionId);
  assert.equal(saved.outcome,"failed");
  assert.equal(saved.restartTurns.at(-1).metrics.outcome,"failed");
  assert.equal(saved.restartTurns.at(-1).metrics.toolCalls,0);
});

test("Act accepts direct answers, clarifying questions and conditional offers without a retry",async t=>{
  const exchanges=[
    ["Show the queue status.","Job 42 is queued."],
    ["Show the queue status.","Which queue should I check?"],
    ["Show the queue status.","I’ll check the queue if you provide its name."],
    ["Check the operating system.","I’m running Windows 11."],
    ["Show this exact text: I’ll check the queue now.","I’ll check the queue now."],
    ["Translate the status update into English.","I’ll check the queue now."],
  ];
  const {engine,workspace,calls}=await fixture(t,(_request,n)=>({content:exchanges[n-1][1]}));
  for (const [prompt,reply] of exchanges) {
    const result=await engine.run({workspace,mode:"act",prompt});
    assert.equal(result.text,reply);
    assert.equal(result.lastTurn.outcome,"complete");
  }
  assert.equal(calls.length,exchanges.length);
});

test("Act reports unfinished work when a progress update arrives after the last tool round",async t=>{
  const {engine,workspace,calls}=await fixture(t,(_request,n)=>n===1
    ? {tool_calls:[toolCall("read","read_file",{path:"jobs.txt"})]} : {content:"I’ll check if the job is running."},
    {maxToolRounds:1});
  await fs.writeFile(path.join(workspace,"jobs.txt"),"RUN");
  await assert.rejects(engine.run({workspace,prompt:"Read jobs.txt and report the job state."}),/tool round limit/i);
  assert.deepEqual(calls.map(request=>!!request.tools),[true,false]);
});

test("Act returns a verbatim tool result even when the file contains a first-person progress update",async t=>{
  const contents="I’ll check the queue now.";
  const {engine,workspace,home,calls}=await fixture(t,(request,n)=>{
    if (n===1) return {tool_calls:[toolCall("read-status","read_file",{path:"status.txt"})]};
    if (n===2) assert.ok(JSON.stringify(request.messages).includes(contents));
    return {content:contents};
  },{maxToolRounds:1});
  await fs.writeFile(path.join(workspace,"status.txt"),contents+"\n");
  const result=await engine.run({workspace,prompt:"Read status.txt and return its contents verbatim."});
  assert.equal(result.text,contents);
  assert.equal(result.lastTurn.outcome,"complete");
  assert.equal((await readManifest(home,workspace,result.sessionId)).messages.at(-1).content,contents);
  assert.equal(calls.length,2);
  await assert.rejects(engine.run({workspace,sessionId:result.sessionId,prompt:"Check the queue status again."}),
    /announced an action twice/);
  assert.equal(calls.length,4);
});

test("manual read approvals stay sequential across adjacent reads",async t=>{
  const reads=["a","b"].map(name=>toolCall(name,"read_file",{path:name}));
  const {engine,workspace,calls}=await fixture(t,(_request,n)=>n===1 ? {tool_calls:reads} : {content:"Done"});
  await fs.writeFile(path.join(workspace,"a"),"allowed");
  let active=0,peak=0;
  await engine.run({workspace,prompt:"Review reads",actPermissions:{read:false,edit:false,commands:false,mcp:false},
    approveRead:async proposal=>{
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      return proposal.arguments.path==="a";
    }});
  assert.equal(peak,1);
  assert.deepEqual(calls[1].messages.filter(m=>m.role==="tool").map(m=>m.content),["allowed","The user did not approve this read."]);
});

test("external edits, deletions and recreations are reported once across resumed turns",async t=>{
  const write=toolCall("write","write_file",{path:"tracked.txt",content:"initial"});
  const {engine,workspace,home,calls}=await fixture(t,(request,n)=>{
    if (n===1 || request.messages.at(-1).content==="Rewrite") return {tool_calls:[write]};
    return {content:"Done"};
  });
  const {sessionId}=await engine.run({workspace,prompt:"Create file",approveEdit:()=>true});
  const context={workspace,sessionId}, target=path.join(workspace,"tracked.txt");
  const reopened=await createEngine({home,profilePath:path.join(path.dirname(home),"profile.json")});
  const notice=async (prompt,options={})=>{
    await reopened.run({...context,prompt,...options});
    return calls.at(-1).messages.findLast(m=>m.role==="user").content;
  };
  await fs.writeFile(target,"external contents must stay local");
  const open=fs.open.bind(fs);
  let fingerprintReads=0;
  t.mock.method(fs,"open",async(file,flags,...rest)=>{
    if (file===target && flags==="r") fingerprintReads++;
    return open(file,flags,...rest);
  });
  await Promise.all(["P","Pr","Pre"].map(prompt=>reopened.estimateContext({...context,prompt})));
  assert.equal(fingerprintReads,1);
  assert.doesNotMatch(await notice("Tools disabled",{toolsEnabled:false}),/tracked\.txt/);
  const changed=await notice("After external edit");
  assert.match(changed,/"path":"tracked\.txt","status":"changed"/);
  assert.doesNotMatch(changed,/contents must stay local/);
  assert.equal(fingerprintReads,1);
  assert.doesNotMatch(await notice("Unchanged"),/tracked\.txt/);
  await fs.unlink(target);
  assert.match(await notice("After delete"),/"status":"deleted"/);
  assert.doesNotMatch(await notice("Still deleted"),/tracked\.txt/);
  await fs.writeFile(target,"external contents must stay local");
  assert.match(await notice("Recreated"),/"status":"changed"/);
  await notice("Rewrite",{approveEdit:()=>true});
  assert.doesNotMatch(await notice("Assistant wrote it"),/tracked\.txt/);
  const other=path.join(path.dirname(home),"elsewhere.txt");
  await fs.writeFile(other,"private linked contents");
  await fs.unlink(target);
  await fs.link(other,target);
  const readsBeforeLink=fingerprintReads;
  assert.match(await notice("Replaced by hard link"),/"status":"unavailable"/);
  await fs.writeFile(other,"updated in another folder");
  assert.doesNotMatch(await notice("Still linked"),/tracked\.txt/);
  assert.equal(fingerprintReads,readsBeforeLink);
  await fs.unlink(target);
  await fs.mkdir(target);
  assert.doesNotMatch(await notice("Now a directory"),/tracked\.txt/);
});

test("workspace changes reach only the live user turn and preserve the preceding wire prefix",async t=>{
  for (const promptCache of [undefined,"content-blocks"]) await t.test(promptCache ?? "ordinary",async t=>{
    const write=toolCall("write","write_file",{path:"tracked.txt",content:"original"});
    let writing=true;
    const {engine,workspace,home,calls}=await fixture(t,request=>{
      if(request.model==="picker") return {content:'{"category":"general","deliberate":false}'};
      if(writing){writing=false;return {tool_calls:[write]};}
      return {content:"Done."};
    },{models:[{id:"sample",images:true,promptCache},{id:"picker"}],
      profiles:[{id:"main",pool:["sample"],rules:[{name:"general",category:"general",prefer:["sample"]}],
        classifier:{enabled:true,model:"picker",timeoutMs:1000,maxChars:2000,categories:{general:"General requests"}}}]});
    const {sessionId}=await engine.run({workspace,model:"sample",prompt:"Create the file.",approveEdit:()=>true});
    // Branch at identical history to compare the requests before and after a filesystem change.
    const checkpoint=await readManifest(home,workspace,sessionId);
    const baselineId=await withSession(home,workspace,undefined,async(branch,_root,save)=>{
      branch.messages=structuredClone(checkpoint.messages);
      branch.checkpointEdits=structuredClone(checkpoint.checkpointEdits);
      await save();
      return branch.sessionId;
    });
    const imagePath=path.join(workspace,"sample.png");
    await fs.writeFile(imagePath,attachmentFixture.png);
    const options={workspace,prompt:"Describe the image.",attachments:[await engine.readImage(imagePath)]};
    await engine.run({...options,sessionId:baselineId});
    const baseline=calls.at(-1);
    const target=path.join(workspace,"tracked.txt");
    await fs.writeFile(target,"on-disk contents must stay local");
    const estimate=await engine.estimateContext({...options,sessionId});
    assert.ok(estimate.breakdown.some(row=>row.label==="Workspace changes" && row.tokens>0));
    assert.equal(estimate.breakdown.reduce((sum,row)=>sum+row.tokens,0),estimate.estimatedTokens);
    await engine.run({...options,sessionId});
    const sent=calls.at(-1);
    assert.deepEqual(sent.messages.slice(0,-1),baseline.messages.slice(0,-1));
    assert.deepEqual(sent.tools,baseline.tools);
    const text=sent.messages.at(-1).content[0].text;
    assert.match(text,/"path":"tracked\.txt","status":"changed"/);
    assert.equal(sent.messages.at(-1).content[1].type,"image_url");
    assert.doesNotMatch(text,/on-disk contents must stay local/);
    assert.doesNotMatch(JSON.stringify(calls.filter(call=>call.model==="picker")),/Workspace changes|tracked\.txt/);
    assert.ok(calls.filter(call=>call.model==="picker").length>=2);
    assert.doesNotMatch(JSON.stringify((await readManifest(home,workspace,sessionId)).messages),/Workspace changes|on-disk contents must stay local/);
    await fs.unlink(target);
    await engine.run({workspace,sessionId,prompt:"/model sample Continue."});
    const continued=calls.at(-1).messages;
    const current=continued.at(-1).content;
    assert.match(typeof current==="string" ? current : current[0].text,/^Continue\.\n\nWorkspace changes[\s\S]*"status":"deleted"/);
    assert.doesNotMatch(JSON.stringify(continued.slice(0,-1)),/Workspace changes|on-disk contents must stay local/);
  });
});

test("Act warns before tool rounds run out and can still write the requested file after steering",async t=>{
  let pending=[];
  const correction="Use corrected.txt for the requested file.";
  const {engine,workspace,home,calls}=await fixture(t,(_request,n)=>{
    if (n===1) return {tool_calls:[toolCall("read","read_file",{path:"source.txt"})]};
    if (n===2) {
      pending=[{id:"correct",text:correction}];
      return {tool_calls:[toolCall("superseded","write_file",{path:"first.txt",content:"obsolete"})]};
    }
    if (n===3) return {tool_calls:[toolCall("write","write_file",{path:"corrected.txt",content:"delivered"})]};
    return {content:"Created corrected.txt."};
  },{maxToolRounds:3});
  await fs.writeFile(path.join(workspace,"source.txt"),"source");
  let approvals=0;
  const {sessionId}=await engine.run({workspace,mode:"act",prompt:"Read the source and create first.txt.",
    steering:{pending:()=>pending,received(){pending=[];}},approveEdit:()=>{approvals++;return true;}});
  assert.deepEqual(calls.map(request=>!!request.tools),[true,true,true,false]);
  assert.deepEqual(calls[0].messages[0],calls[1].messages[0]);
  assert.equal(calls[1].messages.at(-2).tool_call_id,"read");
  assert.match(calls[1].messages.at(-1).content,/two tool rounds remain.*creating requested files/i);
  assert.match(calls[2].messages[0].content,/one tool round remains/i);
  assert.equal(calls[2].messages.at(-1).content,correction);
  for (const index of [0,3]) assert.doesNotMatch(JSON.stringify(calls[index].messages),/tool rounds? remain/i);
  assert.equal(approvals,1);
  assert.equal(await fs.readFile(path.join(workspace,"corrected.txt"),"utf8"),"delivered");
  await assert.rejects(fs.access(path.join(workspace,"first.txt")),{code:"ENOENT"});
  const saved=await readManifest(home,workspace,sessionId);
  assert.doesNotMatch(JSON.stringify(saved.messages),/tool rounds? remain/i);
});

test("a completed investigation respects an explicitly configured parent round limit",async t=>{
  let finalTools;
  const {workspace,engine}=await fixture(t,request=>{
    const last=request.messages.at(-1);
    if (request.tools?.some(tool=>tool.function.name==="investigate"))
      return {tool_calls:[toolCall("task","investigate",{questions:["Trace the module"]})]};
    if (last.content==="Trace the module") return {tool_calls:[toolCall("module","read_file",{path:"source.txt"})]};
    if (last.role==="tool") return {content:"Observed source."};
    finalTools=request.tools;
    return {content:"Verified the module."};
  },{maxToolRounds:1});
  await fs.writeFile(path.join(workspace,"source.txt"),"module");
  const result=await engine.run({workspace,prompt:"Inspect the code."});
  assert.equal(result.text,"Verified the module.");
  assert.equal(finalTools,undefined);
});

test("the last approved tool round is reported and saved, including with a longer coding profile",async t=>{
  for (const limit of [12,16]) await t.test("round limit "+limit,async t=>{
    const {engine,workspace,home,calls}=await fixture(t,(request,n)=>{
      if (request.tools) return {tool_calls:[{id:"read-"+n,type:"function",function:{
        name:"read_file",arguments:JSON.stringify({path:"example.txt",startLine:n,endLine:n}),
      }}]};
      // Bedrock rejects native tool history when the final request omits tool definitions.
      if (request.messages.some(message=>message.role==="tool" || message.tool_calls || message.tool_call_id))
        return Response.json({error:{message:"Tool configuration is required for tool use and tool results."}},{status:400});
      const observations=JSON.stringify(request.messages).match(/result \d+/g) ?? [];
      assert.deepEqual(observations,rows);
      assert.match(request.messages[0].content,/Leave save status to that receipt/);
      return {content:"Observed "+observations.at(-1)+"\n\nMemory notes: none were saved, because no memory tool was available in this session."};
    },limit===12 ? {} : {maxToolRounds:limit});
    const rows=Array.from({length:limit},(_,i)=>"result "+(i+1));
    await fs.writeFile(path.join(workspace,"example.txt"),rows.join("\n"));
    let approvals=0;
    let visible="";
    const result=await engine.run({workspace,prompt:"Read each line and report the last observation."+
      (limit===12 ? "\nWe chose SQLite for the offline cache." : ""),onText:text=>{visible+=text;},
      actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},approveRead:()=>{approvals++;return true;}});
    assert.equal(approvals,limit);
    assert.equal(calls.length,limit+1);
    assert.equal(calls.at(-1).tools,undefined);
    assert.match(result.text.trimEnd(),new RegExp("result "+limit+"$"));
    assert.doesNotMatch(visible,/no memory tool|Memory notes:/i);
    assert.equal(result.memoryOutcome.status,limit===12 ? "saved" : "skipped");
    if (limit===12) assert.equal(result.memoryUpdates[0].text,"We chose SQLite for the offline cache.");
    else assert.deepEqual(result.memoryOutcome.reasons,["noMatch"]);
    const saved=await readManifest(home,workspace,result.sessionId);
    assert.equal(saved.outcome,"complete");
    assert.deepEqual(saved.restartTurns.at(-1).memoryOutcome,result.memoryOutcome);
    const history=await engine.conversationPage({workspace,sessionId:result.sessionId});
    assert.deepEqual(history.entries.at(-1).memoryOutcome,result.memoryOutcome);
    const callIds=rows.map((_,i)=>"read-"+(i+1));
    assert.deepEqual(saved.messages.flatMap(message=>(message.tool_calls ?? []).map(call=>call.id)),callIds);
    const results=saved.messages.filter(message=>message.role==="tool");
    assert.deepEqual(results.map(message=>message.tool_call_id),callIds);
    assert.deepEqual(results.map(message=>message.content.trim()),rows);
    assert.equal(saved.messages.at(-1).content,result.text);
    assert.equal(result.cost.calls,calls.length);
  });
});

test("turn-specific output instructions follow the reusable system prefix, including the final tool-free round",async t=>{
  for (const promptCache of [undefined,"content-blocks"]) await t.test(promptCache ?? "ordinary",async t=>{
    const {engine,workspace,calls}=await fixture(t,(_request,n)=>n===1
      ? {tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'}}]}
      : {content:"Done."},{maxToolRounds:1,models:[{id:"sample",promptCache}]});
    await fs.writeFile(path.join(workspace,"AGENTS.md"),"Keep the default return type.");
    await fs.writeFile(path.join(workspace,"note.txt"),"Observation");
    const run=(responseDetail,instruction,sessionId)=>engine.run({workspace,sessionId,mode:"ask",prompt:"Read the note.",
      responseDetail,outputFormat:{instruction,validationError:()=>undefined}});
    const {sessionId}=await run("compact","Output format A");
    await run("detailed","Output format B",sessionId);
    assert.deepEqual(calls.map(call=>!!call.tools),[true,false,true]);
    assert.deepEqual(calls[0].tools,calls[2].tools);
    for (const call of calls) {
      assert.equal(call.messages[0].role,"system");
      assert.equal(call.messages.filter(m=>m.role==="system").length,1);
      assert.ok(!("systemSuffix" in call));
    }
    const [opening,final,other]=calls.map(call=>call.messages[0].content);
    assert.deepEqual(opening,final);
    if (promptCache) {
      assert.deepEqual(opening[0],other[0]);
      assert.match(opening[0].text,/read-only inspection/);
      assert.match(opening[0].text,/Keep the default return type/);
      assert.deepEqual(opening[0].cache_control,{type:"ephemeral"});
      assert.match(opening[1].text,/Answer concisely[\s\S]*Output format A/);
      assert.match(other[1].text,/detailed answer[\s\S]*Output format B/);
      assert.ok(!opening[1].cache_control);
      for (const call of calls) assert.ok(JSON.stringify(call).split('"cache_control"').length-1<=3);
    } else {
      const stable=opening.split("\n\nAnswer concisely.")[0];
      assert.match(stable,/read-only inspection/);
      assert.match(stable,/Keep the default return type/);
      assert.ok(other.startsWith(stable+"\n\nGive a detailed answer"));
      assert.ok(opening.endsWith("Output format A") && other.endsWith("Output format B"));
    }
  });
});

test("a tool-free turn caches the app guide and user history and leaves output instructions unmarked",async t=>{
  const {engine,workspace,calls}=await fixture(t,()=>({content:"Done."}),{models:[{id:"sample",promptCache:"content-blocks"}]});
  const options={workspace,mode:"act",toolsEnabled:false,responseDetail:"compact"};
  const {sessionId}=await engine.run({...options,prompt:"First question."});
  await engine.run({...options,sessionId,prompt:"Second question."});
  const marked=text=>[{type:"text",text,cache_control:{type:"ephemeral"}}];
  for (const {messages} of calls) {
    assert.equal(messages[0].role,"system");
    const [guide,format] = messages[0].content;
    assert.deepEqual(guide,marked(engine.appMemoryGuide)[0]);
    assert.match(format.text.trimStart(),/^Answer concisely/);
    assert.equal(format.cache_control,undefined);
    assert.deepEqual(messages[1].content,marked("First question."));
  }
  assert.deepEqual(calls[1].messages.at(-1).content,marked("Second question."));
});

test("steering during the final report stays tool-free and a later user turn gets a fresh allowance",async t=>{
  let pending=[];
  const {engine,workspace,calls}=await fixture(t,(request,n)=>{
    if (n===1) return {tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'}}]};
    if (n===2) pending=[{id:"update",text:"Also mention the source."}];
    return {content:n===3 ? "The source was note.txt." : "Finished."};
  },{maxToolRounds:1});
  await fs.writeFile(path.join(workspace,"note.txt"),"Found.");
  const result=await engine.run({workspace,prompt:"Read the note.",steering:{pending:()=>pending,received(){pending=[];}}});
  assert.equal(result.text,"The source was note.txt.");
  assert.deepEqual(calls.map(request=>!!request.tools),[true,false,false]);
  assert.equal(calls[2].messages.at(-1).content,"Also mention the source.");
  await engine.run({workspace,sessionId:result.sessionId,prompt:"Continue."});
  assert.ok(calls[3].tools);
});

test("profiles bound the maximum tool rounds to whole numbers",()=>{
  const raw={version:1,connection:{baseURL:"http://localhost"},models:[{id:"sample"}],
    profiles:[{id:"main",pool:["sample"],rules:[]}],defaultProfile:"main"};
  for (const value of [0,65,1.5,"12",null]) assert.throws(()=>normalizeProfile({...raw,maxToolRounds:value}),/maxToolRounds/);
  for (const value of [1,64]) assert.equal(normalizeProfile({...raw,maxToolRounds:value}).maxToolRounds,value);
});

test("the handoff respects a declined spending increase and rejects extra tool calls",async t=>{
  for (const budgeted of [true,false]) await t.test(budgeted ? "spending limit" : "tool limit",async t=>{
    const {engine,workspace,calls}=await fixture(t,(_request,n)=>{
      const name=n===1 ? "read_file" : "write_file";
      const args=n===1 ? {path:"existing.txt"} : {path:"extra.txt",content:"unapproved"};
      return Response.json({choices:[{message:{tool_calls:[toolCall("call-"+n,name,args)]},finish_reason:"tool_calls"}],
        usage:{prompt_tokens:11,completion_tokens:2,cost_usd:1.1}});
    },{maxToolRounds:1,models:[{id:"sample",pricing:{currency:"USD",inputPerMillion:1,outputPerMillion:5}}]});
    await fs.writeFile(path.join(workspace,"existing.txt"),"observed");
    const scope=budgeted ? await engine.setConversationBudget({workspace,budget:{currency:"USD",amount:1}}) : {};
    let budgetPrompts=0,editPrompts=0;
    await assert.rejects(engine.run({workspace,sessionId:scope.sessionId,prompt:"Read the file.",
      approveBudget:()=>{budgetPrompts++;return false;},approveEdit:()=>{editPrompts++;return true;}}),
      budgeted ? {code:"BUDGET_REACHED"} : /unsupported tool use/);
    assert.equal(budgetPrompts,budgeted ? 1 : 0);
    assert.equal(calls.length,budgeted ? 1 : 2);
    assert.equal(editPrompts,0);
    await assert.rejects(fs.access(path.join(workspace,"extra.txt")),{code:"ENOENT"});
  });
});

test("side answers use the saved context and read tools; later prompts and summaries omit the entire exchange",async t => {
  const {engine,workspace,home,calls} = await fixture(t,(request,n) => {
    if (n===2) {
      assert.match(JSON.stringify(request.messages),/Main goal/);
      assert.ok(request.tools.some(tool=>tool.function.name==="read_file"));
      assert.ok(!request.tools.some(tool=>["write_file","save_memory","web_search"].includes(tool.function.name)));
      return {tool_calls:[{id:"denied",type:"function",function:{name:"write_file",arguments:JSON.stringify({path:"bad",content:"bad"})}}]};
    }
    if (n===3) {
      assert.match(request.messages.at(-1).content,/read-only/);
      return {content:"side-only reply"};
    }
    return {content:"Main response "+n};
  });
  const {sessionId} = await engine.run({workspace,prompt:"Main goal",mode:"act"});
  const side = await engine.run({workspace,sessionId,prompt:"side-only question",sideQuestion:true,
    approveEdit:()=>{throw Error("Side questions must never request edit approval");}});
  assert.equal(side.text,"side-only reply");
  assert.equal((await engine.sessionState({workspace,sessionId})).mode,"act");
  const entries = (await engine.conversationPage({workspace,sessionId})).entries;
  assert.deepEqual(entries.filter(row=>row.sideQuestion).map(row=>row.text),["side-only question","side-only reply"]);
  await assert.rejects(fs.access(path.join(workspace,"bad")),{code:"ENOENT"});
  await engine.run({workspace,sessionId,prompt:"Resume the goal"});
  await engine.compact({workspace,sessionId});
  await engine.run({workspace,sessionId,prompt:"Next step"});
  assert.doesNotMatch(JSON.stringify(calls.slice(3)),/side-only|Side questions allow/);
  assert.equal((await readManifest(home,workspace,sessionId)).ledger.length,calls.length);
});

test("side-question attachment receipts retain their parent index across repeated side exchanges",async t=>{
  const {engine,workspace} = await fixture(t,()=>({content:"Answer."}));
  const {sessionId} = await engine.run({workspace,prompt:"Start."});
  const session={workspace,sessionId};
  await engine.run({...session,prompt:"First aside.",sideQuestion:true});
  await fs.writeFile(path.join(workspace,"sample.txt"),"Attached text.");
  const selection=await engine.readSelection(workspace,"sample.txt",1,1);
  let receipt;
  const result=await engine.run({...session,prompt:"Second aside.",sideQuestion:true,attachments:[selection],
    onAttachmentReceipt:event=>{receipt=event;}});
  const {entries}=await engine.conversationPage(session);
  const attached=entries.find(entry=>entry.text.startsWith("Second aside."));
  assert.equal(attached.index,4);
  assert.equal(result.userMessageIndex,attached.index);
  assert.deepEqual((await engine.restartPoints({...session,includeIndices:true})).map(point=>point.index),[0]);
  assert.deepEqual(receipt,{index:attached.index,text:attached.text,attachments:attached.attachments});
  assert.equal(attached.attachments.promptLength,"Second aside.".length);
});

test("successive side questions keep their transcript positions and attachment receipts across reload", async t => {
  const {engine,workspace} = await fixture(t,()=>({content:"Answer"}));
  const first = await engine.run({workspace,prompt:"Main request"});
  const context = {workspace,sessionId:first.sessionId};
  const side = await engine.run({...context,prompt:"First question",sideQuestion:true});
  let receipt;
  const other = await engine.run({...context,prompt:"Second question",sideQuestion:true,
    attachments:[{name:"notes.txt",text:"A note"}],onAttachmentReceipt:entry=>{ receipt=entry; }});
  const last = await engine.run({...context,prompt:"Continue"});
  assert.deepEqual([first,side,other,last].map(row=>[row.userMessageIndex,row.replyIndex]),[[0,1],[2,3],[4,5],[6,7]]);
  assert.equal(receipt.index,4);
  const {entries} = await engine.conversationPage(context);
  assert.deepEqual(entries[4],{role:"user",sideQuestion:true,...receipt});
  for (const turn of [first,side,other,last]) {
    assert.ok(Number.isFinite(Date.parse(turn.lastTurn.endedAt)));
    assert.deepEqual(entries[turn.replyIndex].turnEnd,{outcome:"complete",endedAt:turn.lastTurn.endedAt});
    assert.deepEqual(entries[turn.replyIndex].memoryOutcome,turn.memoryOutcome);
  }
  assert.deepEqual((await engine.restartPoints({...context,includeIndices:true})).map(row=>row.index),[0,6]);
});

test("cancelling a main turn or side question preserves its end time in history",async t => {
  const {engine,workspace} = await fixture(t,()=>({content:"Answer"}));
  const {sessionId} = await engine.run({workspace,prompt:"Start."});
  for (const sideQuestion of [false,true]) {
    const controller = new AbortController();
    let end;
    await assert.rejects(engine.run({workspace,sessionId,prompt:"Stop this reply.",sideQuestion,
      signal:controller.signal,onActivity:event=>{if (event.phase==="generation") controller.abort();}}),error=>{
      end = error.lastTurn;
      return error.name === "AbortError";
    });
    assert.ok(Number.isFinite(Date.parse(end.endedAt)));
    const page = await engine.conversationPage({workspace,sessionId});
    assert.deepEqual(page.entries.at(-1).turnEnd,{outcome:"cancelled",endedAt:end.endedAt});
    assert.deepEqual(page.entries.at(-1).memoryOutcome.reasons,[sideQuestion ? "sideQuestion" : "interrupted"]);
  }
});

test("steering suppresses tools proposed before a correction, persists the correction and continues the same turn",async t => {
  let pending = [];
  const {engine,workspace,home,calls} = await fixture(t,(_request,n) => {
    if (n===1) {
      pending = [{id:"1",text:"Keep the file unchanged"}];
      return {tool_calls:[{id:"old",type:"function",function:{name:"write_file",arguments:JSON.stringify({path:"old",content:"bad"})}}]};
    }
    if (n===2) pending = [{id:"2",text:"Also mention the test"}];
    return {content:n===2 ? "File untouched." : "Test reported."};
  });
  const acknowledgements = [];
  const result = await engine.run({workspace,prompt:"Inspect the file",steering:{
    pending:()=>pending.slice(),received(items){acknowledgements.push(...items);pending=[];}
  },approveEdit:()=>{throw Error("The stale tool must be skipped");}});
  assert.equal(result.text,"Test reported.");
  assert.equal(calls.length,3);
  assert.match(calls[1].messages.at(-2).content,/Skipped/);
  assert.deepEqual(calls[1].messages.at(-1),{role:"user",content:"Keep the file unchanged"});
  assert.equal(calls[2].messages.at(-1).content,"Also mention the test");
  assert.equal(acknowledgements.length,2);
  await assert.rejects(fs.access(path.join(workspace,"old")),{code:"ENOENT"});
  const context = {workspace,sessionId:result.sessionId};
  const corrections = async () => (await engine.conversationPage({...context,before:7})).entries
    .filter(row=>row.steering).map(row=>row.text);
  assert.deepEqual(await corrections(),["Keep the file unchanged","Also mention the test"]);
  await withSession(home,workspace,result.sessionId,async (session,_root,save) => {
    session.messages.push(...Array.from({length:128},()=>({role:"assistant",content:"Later response"})));
    await save();
  });
  assert.ok((await readManifest(home,workspace,result.sessionId)).historyParts.messages.length);
  assert.deepEqual(await corrections(),["Keep the file unchanged","Also mention the test"]);
  const points=await engine.restartPoints({...context,includeIndices:true});
  assert.deepEqual(points.map(point=>point.index),[result.userMessageIndex]);
});

test("saved reports retain just this turn's observed completion reasons after later suggestions and ledger archival", async t => {
  const unexpected = "private provider detail";
  const badCall = toolCall("call","read_file",{path:"missing.txt"});
  const choices = [
    {message:{tool_calls:[badCall]},finish_reason:"tool_calls"},
    {message:{content:"Part one."},finish_reason:"length"},
    {message:{content:" Part two."},finish_reason:"stop"},
    {message:{content:"Try the next fixture."},finish_reason:unexpected},
    {message:{content:"New answer."}},
    {message:{tool_calls:[badCall]},finish_reason:"content_filter"},
  ];
  const {engine,workspace,home} = await fixture(t,(_request,n)=>Response.json({choices:[choices[n-1]]}));
  const {sessionId} = await engine.run({workspace,prompt:"Read the file and summarize."});
  const scope = {workspace,sessionId};
  const report = async () => {
    const {path:file} = await engine.reportConversation({...scope,description:"Check the stop reason."});
    return JSON.parse(await fs.readFile(file,"utf8"));
  };
  await engine.suggestPrompt({...scope,draft:"Check it."});
  await withSession(home,workspace,sessionId,async (session,_root,save) => {
    assert.deepEqual(session.ledger.map(row=>row.finishReason),["tool_calls","length","stop","other"]);
    assert.equal(session.ledger.at(-1).kind,"suggestion");
    assert.ok(!JSON.stringify(session).includes(unexpected));
    const suggestion = session.ledger.at(-1);
    while (session.ledger.length < 128) session.ledger.push({...suggestion});
    await save();
  });
  assert.ok((await readManifest(home,workspace,sessionId)).historyParts.ledger.length);
  const completed = await report();
  assert.equal(completed.lastOutcome,"complete");
  assert.deepEqual(completed.providerFinishReasons,["tool_calls","length","stop"]);
  await engine.run({...scope,prompt:"New question."});
  assert.deepEqual((await report()).providerFinishReasons,[null]);
  await assert.rejects(engine.run({...scope,prompt:"Look again."}),/did not finish its tool call/);
  const failed = await report();
  assert.equal(failed.lastOutcome,"failed");
  assert.deepEqual(failed.providerFinishReasons,["content_filter"]);
  const last = (await readManifest(home,workspace,sessionId)).ledger.at(-1);
  assert.equal(last.status,"failed");
  assert.equal(last.finishReason,"content_filter");
});
