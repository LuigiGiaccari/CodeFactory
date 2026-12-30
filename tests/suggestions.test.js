import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { estimateTokens } from "../packages/engine/context.js";
import { suggest } from "../packages/engine/suggestions.js";
import { createEngine } from "../packages/engine/index.js";
import { readManifest, readSession, withSession } from "../packages/engine/sessions.js";

const config = {
  connection:{baseURL:"http://localhost"},
  models:[{id:"first",maxInputTokens:850},{id:"second",maxInputTokens:600}],
  profiles:[{id:"main",pool:["first","second"],rules:[]}],defaultProfile:"main",
};

test("copyediting sends only the draft to each fallback model",async()=>{
  const commandOutput = ("\u0001界😀\n\"").repeat(3000);
  const session = {mode:"plan",messageOffset:9000,compaction:{summary:"Keep the fixture format."},
    messages:[{role:"user",content:"Use the current fixture."},
      ...Array.from({length:72},()=>({role:"tool",content:commandOutput})),
      {role:"assistant",content:"The remaining task is checking the fixture."}]};
  const inspected = [];
  const draft="Check it with the original fixture.";
  await suggest({config,session,input:{draft},clean:text=>text,trackedCall:async(kind,options)=>{
    assert.equal(kind,"suggestion");
    const data=JSON.parse(options.messages[1].content);
    inspected.push(options.model);
    assert.ok(estimateTokens(options.messages)<=config.models.find(model=>model.id===options.model).maxInputTokens);
    assert.deepEqual(data,{draft});
    if (options.model==="first") throw Object.assign(Error("busy"),{retryable:true});
    return {text:"Check the fixture and document the result."};
  }});
  assert.deepEqual(inspected,["first","second"]);
});

test("follow-ups use the visible exchange including an archived user, skip classification and accept no next step",async()=>{
  const user={role:"user",content:"Use the original sample file."};
  const session={mode:"ask",messageOffset:512,earlierUser:user,earlierUserIndex:380,
    messages:[{role:"tool",content:"private raw tool bytes"},{role:"assistant",content:"The sample passed."}]};
  const profile={...config,profiles:[{...config.profiles[0],classifier:{enabled:true,model:"first"}}]};
  let calls=0;
  const result=await suggest({config:profile,session,input:{followup:true},clean:t=>t,trackedCall:async(kind,options)=>{
    calls++;
    assert.equal(kind,"suggestion");
    assert.equal(options.tools,undefined);
    const payload=JSON.parse(options.messages[1].content);
    assert.deepEqual(payload.history.map(entry=>entry.message),[381,514]);
    assert.equal(payload.history[0].text,user.content);
    assert.ok(!JSON.stringify(options.messages).includes("private raw tool bytes"));
    return {text:JSON.stringify({suggestion:null})};
  }});
  assert.equal(calls,1);
  assert.equal(result.suggestion,"");
});

test("automatic follow-ups return a short, usable paragraph from the final structured response",async()=>{
  const session={messages:[{role:"assistant",content:"Which CSV case should we try next?"}]};
  const sentence='Test the quoted name "Doe, Jane" in catalog.v2.csv.';
  const final=JSON.stringify({suggestion:sentence});
  const candidate=JSON.stringify({suggestion:"Try an empty field instead."});
  const prefix="Two test cases remain available.";
  const cases=[
    {text:final,expected:sentence},
    {text:[prefix,candidate,"Final answer:",final].join("\n"),expected:sentence},
    {text:[prefix,candidate,"Final answer: "+final].join("\n"),expected:sentence},
    {text:["<think>",candidate,"</think>","```json",final,"```"].join("\n"),expected:sentence},
    {text:'{"suggestion":"请先测试空字段。"}',expected:"请先测试空字段。"},
    {text:"NO_SUGGESTION"},
    {text:prefix+" "+sentence},
    {text:"<think>\n"+candidate},
    {text:final+"\nFurther commentary."},
    {text:'{"suggestion":"Test the missing score."'},
    {text:JSON.stringify({suggestion:"Test the missing score. Then try the quoted name."}),expected:"Test the missing score. Then try the quoted name."},
    {text:JSON.stringify({suggestion:"Check column two. Preserve its header. Report mismatches."}),expected:"Check column two. Preserve its header. Report mismatches."},
    {text:JSON.stringify({suggestion:"Check column two. Preserve its header. Report mismatches. Publish it."})},
    {text:JSON.stringify({suggestion:"Continue. What should we do next?"})},
    {text:JSON.stringify({suggestion:"Test the missing score.\nQuoted names come later."})},
    {text:JSON.stringify({suggestion:"Try "+"each possible value ".repeat(100)+"next."})},
    {text:JSON.stringify({suggestion:sentence,explanation:prefix})},
    {text:final,finishReason:"length"},
    {text:final,finishReason:"content_filter"},
  ];
  for (const {text,expected="",finishReason="stop"} of cases) {
    let calls=0;
    const result=await suggest({config,session,input:{followup:true},clean:t=>t,trackedCall:async()=>{
      calls++;
      return {text,finishReason};
    }});
    assert.equal(result.suggestion,expected);
    assert.equal(calls,1);
  }
});

test("automatic ideas prefer a planning model in the eligible pool and report the model that answered after fallback",async()=>{
  const config={connection:{baseURL:"http://localhost"},models:["quick","plan","build"].map(id=>({id})),
    profiles:[{id:"pool",pool:["quick","build","plan"],sticky:true,rules:[]}],defaultProfile:"pool",
    routerModels:{planner:"plan",coder:"build"}};
  const session={mode:"ask",lastModel:"quick",messages:[{role:"user",content:"Use the catalog fixture."},
    {role:"assistant",content:"Only the second row is unchecked."}]};
  const calls=[];
  const answer=await suggest({config,session,input:{followup:true},clean:t=>t,trackedCall:async(_kind,request)=>{
    calls.push(request.model);
    if (request.model==="plan") throw Object.assign(Error("busy"),{retryable:true});
    return {text:JSON.stringify({suggestion:"Check the second catalog row."})};
  }});
  assert.deepEqual(calls,["plan","build"]);
  assert.equal(answer.model,"build");
  const pin=await suggest({config,session,input:{model:"quick",followup:true},clean:t=>t,trackedCall:async(_kind,request)=>{
    assert.equal(request.model,"quick");
    return {text:JSON.stringify({suggestion:null})};
  }});
  assert.equal(pin.model,"quick");
});

test("context for follow-ups preserves earlier user constraints and decisions while excluding command and private summaries",async()=>{
  const session={mode:"plan",compaction:{summary:"raw tool contents",evidence:{
    Goal:[{number:1,text:"Compare the two releases."}],Constraint:[{number:1,text:"Keep the old format."}],
    Decision:[{number:9,text:"Use the staging fixture."}],Open:[{number:12,text:"One row remains."}],
    Result:[{number:4,text:"private command output"}],
  }},messages:[{role:"user",content:"Keep working on the row."},{role:"assistant",content:"The staging row is still unchecked."}]};
  await suggest({config,session,input:{followup:true},clean:t=>t,trackedCall:async(_kind,request)=>{
    const data=JSON.parse(request.messages[1].content);
    assert.deepEqual(data.earlier.map(row=>row.kind),["Goal","Constraint","Decision","Open"]);
    assert.equal(data.earlier[1].text,"Keep the old format.");
    assert.doesNotMatch(JSON.stringify(request.messages),/private command output|raw tool contents/);
    return {text:JSON.stringify({suggestion:"Check the staging row against the old format."})};
  }});
});

test("manual rewrites retain the provider's complete multiline draft",async()=>{
  const rewrite="Review catalog.csv.\n\nReport empty scores and quoted names.";
  const result=await suggest({config,session:{messages:[]},input:{draft:"Review my CSV."},
    clean:t=>t,trackedCall:async()=>({text:rewrite})});
  assert.equal(result.suggestion,rewrite);
});

test("copyediting a follow-up skips model classification and preserves the exact conversation reference",async()=>{
  const id="01234567-89ab-4cde-8123-456789abcdef";
  const draft="PLease follow up on:\n"+id+"\nwe uergently need to cleanup fixture disk";
  const fixed="Please follow up on "+id+". We urgently need to clean up fixture disk space.";
  const profile={...config,profiles:[{...config.profiles[0],classifier:{enabled:true,model:"first"}}]};
  const rewrite=text=>suggest({config:profile,session:{messages:[]},input:{draft},clean:value=>value,
    trackedCall:async kind=>{assert.equal(kind,"suggestion");return {text};}});
  assert.equal((await rewrite(fixed)).suggestion,fixed);
  await assert.rejects(rewrite(fixed.replace(id,"the previous chat")),/changed a conversation reference/);
});

test("copyediting preserves complete message links and repeated references",async()=>{
  const link="codefactory://chat/01234567-89ab-4cde-8123-456789abcdef/2";
  const rewrite=(draft,text)=>suggest({config,session:{messages:[]},input:{draft},clean:value=>value,trackedCall:async()=>({text})});
  const fixed="Read [the reply]("+link+").";
  assert.equal((await rewrite("read "+link,fixed)).suggestion,fixed);
  for (const [draft,text] of [
    ["Read "+link,"Read "+link+"0."],
    [link+" then "+link,link],
    ["Review this.","Review "+link+"."],
    [link+" then "+link+"0",link+"0 then "+link],
  ]) await assert.rejects(rewrite(draft,text),/changed a conversation reference/);
});

test("copyediting never offers a truncated or declined response as a replacement draft",async()=>{
  for (const response of [{finishReason:"length"},{finishReason:"content_filter"},{receivedRefusal:true}]) {
    const calls=[];
    await assert.rejects(suggest({config,session:{messages:[]},input:{draft:"Check all the files."},clean:t=>t,
      trackedCall:async(_kind,{model})=>{
        calls.push(model);
        return {...response,text:"Check all the"};
      }}),/usable prompt suggestion/);
    assert.deepEqual(calls,response.finishReason==="length" ? ["first","second"] : ["first"]);
  }
});

test("copyediting rejects a rewrite that expands a short request into a plan",async()=>{
  await assert.rejects(suggest({config,session:{messages:[]},input:{draft:"fix teh typos"},clean:t=>t,
    trackedCall:async()=>({text:"Perform a detailed analysis. ".repeat(20)})}),/expanded the draft/);
});

test("an oversized draft is kept intact or rejected before a suggestion provider call",async()=>{
  const draft="\u0003".repeat(780);
  const profile={...config,profiles:[{...config.profiles[0],classifier:{enabled:true,model:"first",timeoutMs:1000}}]};
  let calls=0;
  await assert.rejects(suggest({config:profile,session:{mode:"act",messages:[]},input:{draft},clean:t=>t,
    trackedCall:()=>{calls++;throw Error("An oversized request was sent");}}),/available suggestion context/);
  assert.equal(calls,0);
});

test("manual prompt ideas work in a blank conversation and use visible context and a draft when available",async()=>{
  const requests=[];
  const propose = (session,draft) => suggest({config,session,input:{promptAction:"suggest",draft},clean:text=>text,
    trackedCall:async(kind,options)=>{
      assert.equal(kind,"suggestion");
      assert.equal(options.tools,undefined);
      assert.match(options.messages[0].content,/Propose one concise prompt/);
      requests.push(JSON.parse(options.messages[1].content));
      return {text:"Which check should I run first?"};
    }});
  const starter=await propose({mode:"ask",messages:[]},"");
  assert.equal(starter.suggestion,"Which check should I run first?");
  assert.deepEqual(requests[0],{mode:"ask",summary:"",history:[],draft:""});
  await propose({mode:"plan",compaction:{summary:"private raw output"},messages:[
    {role:"user",content:"Review CSV validation."},{role:"tool",content:"private raw output"},
    {role:"assistant",content:"The parser needs a fixture."}]},"Follow up on the parser.");
  assert.equal(requests[1].draft,"Follow up on the parser.");
  assert.deepEqual(requests[1].history.map(entry=>entry.role),["user","assistant"]);
  assert.ok(!JSON.stringify(requests).includes("private raw output"));
});

test("the complete suggestion context respects a routing profile's token multiplier",async()=>{
  const profile={...config,profiles:[{...config.profiles[0],contextMultiplier:2}]};
  const session={messages:[{role:"user",content:"Use the sample."},{role:"assistant",content:"result ".repeat(1200)}]};
  await suggest({config:profile,session,input:{draft:"Check it."},clean:t=>t,trackedCall:async(_kind,options)=>{
    assert.ok(estimateTokens(options.messages)*2<=850);
    return {text:"Check the sample."};
  }});
});

test("suggestions select recent evidence from an uncompacted archive and preserve absolute indices through retries",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-prompt-archive-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const home=path.join(tmp,"home"),workspace=path.join(tmp,"workspace"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const models=config.models.map((model,i)=>({...model,reasoning:{off:i===0
    ? {chat_template_kwargs:{enable_thinking:false}} : {reasoning_effort:"low"}}}));
  await fs.writeFile(profilePath,JSON.stringify({...config,models,version:1,connection:{baseURL:"http://localhost",stream:false}}));
  const messages=Array.from({length:8192},(_,i)=>({role:i%2?"assistant":"user",content:"Observation "+i}));
  messages[8190].content="Keep config.schema.json.";
  messages[8191].content="One check remains in the importer.";
  for (let i=0;i<4096;i++) messages.push(
    {role:"assistant",tool_calls:[{id:"r"+i,function:{name:"read_file",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"r"+i,content:"tool result "+i});
  const sessionId=await withSession(home,workspace,undefined,async(session,_root,save)=>{
    session.messages=messages;
    session.ledger=Array.from({length:129},()=>({kind:"completion",usage:{inputTokens:1,outputTokens:1}}));
    await save();
    return session.sessionId;
  });
  const initial=await readManifest(home,workspace,sessionId);
  assert.equal(initial.historyParts.messages.length,128);
  assert.equal(initial.messages.length,0);
  const engine=await createEngine({profilePath,home});
  const original=fs.readFile.bind(fs);
  let reads=0;
  t.mock.method(fs,"readFile",async(file,...args)=>{
    if (String(file).includes("history-parts")) reads++;
    return original(file,...args);
  });
  const calls=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    const request=JSON.parse(body);
    const {history,draft}=JSON.parse(request.messages[1].content);
    calls.push({model:request.model,history,reads,thinking:request.chat_template_kwargs?.enable_thinking,effort:request.reasoning_effort});
    const text="Check the importer.";
    const content=draft ? text : JSON.stringify({suggestion:text});
    return request.model==="first" ? new Response("",{status:503})
      : Response.json({choices:[{message:{content}}]});
  });
  async function check(followup,legacy=false) {
    calls.length=0; reads=0;
    const result=await engine.suggestPrompt({workspace,sessionId,draft:followup?undefined:"Check it.",followup});
    assert.equal(result.suggestion,"Check the importer.");
    assert.deepEqual(calls.map(call=>call.model),["first","second"]);
    assert.equal(calls[0].thinking,false);
    assert.equal(calls[1].effort,"low");
    assert.equal(calls[0].reads,calls[1].reads,"fallback reread the archive");
    if (!legacy) assert.ok(reads<=2,"suggestion read "+reads+" immutable parts");
    const history=calls[1].history;
    if (!followup) {
      assert.equal(history,undefined);
      return result.cost.calls;
    }
    assert.ok(history.some(m=>m.message===8191 && m.text===messages[8190].content));
    assert.ok(history.some(m=>m.message===8192 && m.text===messages[8191].content));
    if (followup) assert.ok(history.some(m=>m.message===1 && m.text===messages[0].content));
    assert.equal(history.some(m=>m.text==="tool result 4095"),!followup);
    return result.cost.calls;
  }
  assert.equal(await check(true),131);
  assert.equal(await check(false),133);
  const [workspaceKey]=await fs.readdir(path.join(home,"sessions"));
  const file=path.join(home,"sessions",workspaceKey,sessionId+".json");
  const manifest=await readManifest(home,workspace,sessionId);
  for (const part of manifest.historyParts.messages) {delete part.hasVisibleText;delete part.hasAssistantText;delete part.hasUser;}
  await fs.writeFile(file,JSON.stringify(manifest));
  assert.equal(await check(true,true),135);
  const full=await readSession(home,workspace,sessionId);
  assert.deepEqual(full.messages,messages);
  assert.equal(full.ledger.length,135);
  assert.equal(full.compaction,undefined);
  const saved=await readManifest(home,workspace,sessionId);
  assert.deepEqual(saved.historyParts.messages.map(p=>p.hash),initial.historyParts.messages.map(p=>p.hash));
  await withSession(home,workspace,sessionId,async(session,_root,save)=>{
    session.messages.push({role:"user",content:"Switch to the exporter."},{role:"assistant",content:"The exporter check is pending."});
    await save();
  });
  calls.length=0;
  await engine.suggestPrompt({workspace,sessionId,followup:true});
  assert.equal(calls.at(-1).history.at(-1).text,"The exporter check is pending.");
  assert.equal(calls.at(-1).history.at(-1).message,messages.length+2);
});
