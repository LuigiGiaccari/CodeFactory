const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

// Exercise the exact host and engine loaded from the package. Dialog answers are
// scripted here so approval outcomes can be asserted without touching user data.
exports.verifyHostFlow = async function verifyHostFlow({ createEngine, createChatHost, dir }) {
  const locations = ["left","right"].map(name => path.join(dir,name));
  const config = path.join(dir,"profile.json");
  const invalid = path.join(dir,"invalid.json");
  const original = path.join(locations[0],"note.txt");
  for (const folder of locations) await fs.mkdir(folder,{recursive:true});
  await Promise.all([fs.writeFile(original,"original"),fs.writeFile(invalid,"{")]);
  const transcript = [];
  const server = http.createServer(async (req,res) => {
    let bytes = "";
    for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes);
    transcript.push(body);
    const prompt = body.messages.filter(msg => msg.role === "user").at(-1)?.content;
    if (prompt === "provider failure") { res.writeHead(503).end(); return; }
    let message = {role:"assistant",content:"Fixture reply."};
    if (prompt === "request a change" && body.messages.at(-1).role === "user") {
      message = {role:"assistant",content:null,tool_calls:[{id:"request-"+transcript.length,type:"function",
        function:{name:"write_file",arguments:JSON.stringify({path:"note.txt",content:"changed"})}}]};
    }
    if (prompt === "read the note" && body.messages.at(-1).role === "user") {
      message = {role:"assistant",content:null,tool_calls:[{id:"read-"+transcript.length,type:"function",
        function:{name:"read_file",arguments:JSON.stringify({path:"note.txt"})}}]};
    }
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message}],usage:{prompt_tokens:120,completion_tokens:10}}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    await fs.writeFile(config,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port,stream:false},
      models:[{id:"sample",pricing:{currency:"USD",inputPerMillion:1,outputPerMillion:2}}],
      defaultProfile:"standard",profiles:[{id:"standard",pool:["sample"],rules:[]}]}));
    const events=[];
    let profile=path.join(dir,"absent.json"), selected, workspace=locations[0], allow=false, approvals=0, publications=0;
    const engine = async options => {
      const instance=await createEngine({...options,home:path.join(dir,"data")});
      return {...instance,publishIssue:async () => { publications++; throw Error("Unexpected issue publication"); }};
    };
    const readApprovals=[];
    let copiedUsage,savedUsage;
    const firstEdit=Promise.withResolvers(),dismissEdit=Promise.withResolvers();
    const adapter={
      createEngine:engine,getWorkspace:()=>workspace,getProfile:()=>profile,post:event=>events.push(event),
      copyUsageSummary:text=>{copiedUsage=text;},saveUsageSummary:text=>{savedUsage=text;return "summary.md";},
      chooseWorkspace:async()=>true,chooseProfile:async()=>{if (!selected) return false;profile=selected;return true;},
      approve:async change=>{assert.equal(change.exists,true);assert.equal(change.content,"changed");approvals++; if (approvals===1) { firstEdit.resolve();await dismissEdit.promise; } return allow;},
      approveTool:async (title,proposal)=>{readApprovals.push({title,proposal});return false;},
      showReport:async file=>{assert.equal(path.extname(file),".json");},openIssue:async()=>{throw Error("Unexpected opening of an issue");},
    };
    let host=createChatHost(adapter);
    async function send(type,extra={}) {
      events.length=0; await host.handle({type,...extra}); return events;
    }
    const last=type=>events.filter(event=>event.type===type).at(-1);
    await send("ready"); assert.match(last("error").message,/Choose.*profile/i);
    await send("run",{prompt:"A plain text draft before setup"});
    assert.equal(last("sendFailed").prompt,"A plain text draft before setup");
    assert.equal(last("sendFailed").index,undefined);
    assert.match(last("error").message,/Choose.*profile/i);
    // The renderer can still show an image after the host has removed it.
    await send("run",{prompt:""});
    assert.equal(last("sendFailed").index,undefined);
    assert.equal(last("finished").outcome,"failed");
    assert.match(last("error").message,/attach an image/);
    selected=invalid;await send("setup");assert.match(last("error").message,/malformed JSON/);
    selected=config;await send("setup");assert.deepEqual(last("ready").models,["sample"]);
    assert.deepEqual(last("cost").cost.budget,{currency:"USD",amount:5});
    assert.equal(last("cost").cost.calls,0);
    assert.equal(last("ready").modelCatalog[0].priceTier,"paid");
    const initial=last("ready").actPermissions;
    const conversationKey=last("ready").conversationKey;
    const manual={read:false,edit:false,commands:false,mcp:false,web:false,conversations:false};
    assert.deepEqual(initial.current,{...manual,read:true});
    await send("setActPermissions",{conversationKey,scope:"conversation",previousPermissions:initial.current,permissions:{...initial.current,web:true}});
    const fourSwitches={read:true,edit:false,commands:false,mcp:false};
    await send("setActPermissions",{conversationKey,scope:"conversation",previousPermissions:fourSwitches,permissions:{...fourSwitches,read:false}});
    assert.deepEqual(last("actPermissions").current,{...manual,web:true});
    await send("setActPermissions",{conversationKey,scope:"conversation",previousPermissions:{...manual,web:true},permissions:manual,ticket:"save"});
    assert.deepEqual(last("actPermissions").current,manual);
    assert.equal(last("actPermissions").ticket,"save");
    await send("setActPermissions",{conversationKey,scope:"conversation",previousPermissions:initial.current,permissions:initial.current});
    assert.match(last("error").message,/permissions changed/i);
    await send("setModelFavorite",{id:"sample",favorite:true});
    assert.deepEqual(last("modelFavorites").favoriteModels,["sample"]);
    const firstRun=send("run",{prompt:"request a change"});
    try {
      await Promise.race([firstEdit.promise,firstRun.then(()=>{throw Error("Expected edit approval");})]);
      const runningKey=last("running").conversationKey;
      assert.equal(last("cost").cost.calls,1,"Show the first call's cost while waiting for edit approval");
      assert.equal(last("usageChanged").conversationKey,runningKey);
      await host.handle({type:"getRequestInsights",conversationKey:runningKey,ticket:1});
      const during=last("requestInsights");
      assert.ok(during.startedAt);
      assert.equal(during.cost.calls,1);
      assert.deepEqual(during.inferences.map(call=>call.index),[1]);
      await host.handle({type:"copyUsageSummary",conversationKey:runningKey,context:{model:"sample",estimatedTokens:42,contextWindow:32000,compactAt:26000}});
      assert.match(copiedUsage,/Provider calls: 1/);
      assert.match(copiedUsage,/Estimated context tokens: 42/);
      copiedUsage=undefined;
    } finally { dismissEdit.resolve();await firstRun; }
    assert.equal(approvals,1);assert.equal(await fs.readFile(original,"utf8"),"original");
    const sessionId=last("ready").sessionId;
    assert.ok(sessionId && last("cost").cost.display.includes("USD"));
    assert.deepEqual(last("ready").actPermissions.current,manual);
    const usageKey=last("ready").conversationKey;
    await send("copyUsageSummary",{conversationKey});
    assert.equal(copiedUsage,undefined);
    await send("copyUsageSummary",{conversationKey:usageKey});
    assert.equal(last("usageSummaryStatus").text,"Summary copied.");
    assert.match(copiedUsage,/Provider calls: 2/);
    assert.match(copiedUsage,/\| 2 \| sample \| completion/);
    assert.doesNotMatch(copiedUsage,/request a change|note\.txt/);
    await send("saveUsageSummary",{conversationKey:usageKey});
    assert.equal(last("usageSummaryStatus").text,"Summary saved to summary.md.");
    assert.equal(savedUsage,copiedUsage);
    await send("setActPermissions",{conversationKey,scope:"conversation",permissions:initial.current});
    assert.match(last("error").message,/current conversation/);
    await send("run",{prompt:"read the note",actPermissions:initial.current});
    assert.deepEqual(readApprovals.map(entry=>[entry.proposal.tool,entry.proposal.arguments]),[["read_file",{path:"note.txt"}]]);
    assert.match(transcript.at(-1).messages.at(-1).content,/did not approve/i);
    allow=true; await send("run",{prompt:"request a change"});
    assert.equal(approvals,2);assert.equal(await fs.readFile(original,"utf8"),"changed");
    await send("run",{prompt:"provider failure"});
    assert.equal(last("sendFailed").prompt,"provider failure");
    assert.match(last("error").message,/503/);assert.equal(last("ready").sessionId,sessionId);
    const failedIndex=last("sendFailed").index;
    const failedKey=last("ready").conversationKey;
    await send("issueReporting",{conversationKey:failedKey});
    assert.equal(last("issueReporting").enabled,false);
    await send("historyPage");
    assert.equal(last("historyPage").entries.find(entry=>entry.index===failedIndex)?.text,"provider failure");
    await send("report",{description:"Fixture failure.",conversationKey:failedKey,reviewIssue:true});
    assert.equal(last("issuePreview").title,"Fixture failure.");
    const report=JSON.parse(await fs.readFile(last("reported").path,"utf8"));
    assert.equal(report.lastOutcome,"failed");assert.equal(report.failure.httpStatus,503);
    assert.equal(report.sessionId,sessionId);assert.ok(report.cost.display.includes("USD"));assert.ok(!("transcript" in report));
    await send("previewIssue"); assert.ok(last("issuePreview").title);
    await send("new");await send("publishIssue",{confirmed:true});
    assert.match(last("error").message,/Preview the issue/);assert.equal(publications,0);
    // A closed editor tab creates a fresh host. Reopen, discover the existing
    // conversation and resume it through the same message handlers as the UI.
    host.cancel(); host=createChatHost(adapter);
    await send("ready"); assert.equal(last("ready").sessions[0].sessionId,sessionId);
    assert.deepEqual(last("ready").favoriteModels,["sample"]);
    await send("setModelFavorite",{id:"sample",favorite:false});
    await send("getModelFavorites");
    assert.deepEqual(last("modelFavorites").favoriteModels,[]);
    await send("resume",{sessionId});
    assert.ok(last("resumed").history.some(msg=>msg.role==="user" && msg.text==="request a change"));
    assert.ok(last("resumed").history.some(msg=>msg.role==="assistant" && msg.text==="Fixture reply."));
    assert.ok(last("resumed").history.every(msg=>["user","assistant"].includes(msg.role) && msg.text.trim()));
    assert.ok(last("cost").cost.display.includes("USD"));
    await send("inbox",{ticket:"mail-1"});
    assert.equal(last("inbox").ticket,"mail-1");
    await send("run",{prompt:"continue"});
    assert.ok(transcript.at(-1).messages.some(msg=>msg.role==="user" && msg.content==="request a change"));
    await send("report",{description:"Check retained conversation.",includeTranscript:true});
    const optedIn=JSON.parse(await fs.readFile(last("reported").path,"utf8"));
    assert.ok(optedIn.transcript.some(msg=>msg.text==="continue"));
    await send("previewIssue");assert.ok(last("issuePreview").body);
    workspace=locations[1];await send("chooseWorkspace");
    assert.deepEqual(last("ready").sessions,[]);
    await send("resume",{sessionId});assert.match(last("error").message,/current workspace/);
    await send("previewIssue");assert.match(last("error").message,/Save a local report/);
    await send("publishIssue",{confirmed:true});assert.equal(publications,0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
};
