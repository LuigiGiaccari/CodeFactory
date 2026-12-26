import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../../../packages/engine/index.js";
import { customizationCatalog,customizationPreview,setCustomizationEnabled,selectedInstructions } from "../../../packages/engine/customizations.js";
import { createChatHost } from "../host.mjs";

test("the customization picker and Apply agree on long headers and unusable definitions",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-catalog-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(tmp,"repo"), folder=path.join(workspace,".github","skills");
  await fs.mkdir(folder,{recursive:true});
  const body="Use the compatibility checklist.";
  await fs.writeFile(path.join(folder,"valid.md"),"---\nname: Long header\nmetadata:\n  note: "+"x".repeat(9000)+"\n---\n"+body);
  await fs.writeFile(path.join(folder,"large.md"),"x".repeat(65537));
  await fs.writeFile(path.join(folder,"empty.md"),"---\nname: Empty body\n---\n");
  const items=await customizationCatalog({workspace,personal:tmp});
  const item=name=>items.find(entry=>entry.source===".github/skills/"+name+".md");
  const apply=name=>selectedInstructions(workspace,{skills:[item(name).id]},tmp);
  assert.equal(item("valid").disabled,false);
  assert.equal(item("valid").name,"Long header");
  assert.ok((await apply("valid")).prompt.includes(body));
  for (const name of ["large","empty"]) {
    assert.equal(item(name).disabled,true);
    await assert.rejects(apply(name),/empty|64 KiB/);
  }
});

test("composer applies chosen definitions, restores them per chat and allows removing a missing selection",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-picker-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(tmp,"repo"), home=path.join(tmp,"data"), profilePath=path.join(tmp,"profile.json");
  async function write(source,body) {
    const file=path.join(workspace,source);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,body);
    return file;
  }
  const agent=".github/agents/qa/reviewer.agent.md", skill=".agents/skills/check/SKILL.md";
  await write(agent,"---\nname: Project reviewer\ndescription: Check tests\n---\nUse the issue checklist.");
  const selectedFile=await write(skill,"Check the color palette.");
  await write(".codefactory/skills/extra.md","This unselected skill must stay out.");
  await write(".codefactory/skills/disabled.md","---\ndisabled: true\n---\nSkip this.");
  const restricted=".github/agents/limited.yaml";
  await write(restricted,"---\nname: Audit\nmodelId: custom\n---\nAudit the changes.");
  const options=await customizationCatalog({workspace,personal:tmp});
  assert.equal(options.find(option=>option.source===agent).name,"Project reviewer");
  assert.equal(options.find(option=>option.source===skill).name,"check");
  assert.equal(options.find(option=>option.source.endsWith("disabled.md")).disabled,true);
  assert.equal(options.find(option=>option.source===restricted).disabled,true);
  await assert.rejects(selectedInstructions(workspace,{agent:"workspace:"+restricted}),/Unsupported frontmatter field: modelId/);
  await assert.rejects(selectedInstructions(workspace,{agent:"workspace:.github/agents/../../private.md"}),/Choose an entry/);
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://localhost",stream:false},
    defaultProfile:"default",models:[{id:"sample"}],profiles:[{id:"default",pool:["sample"],rules:[]}]}));
  const calls=[],events=[];
  t.mock.method(globalThis,"fetch",async(_url,{body})=>{
    calls.push(JSON.parse(body));
    return Response.json({choices:[{message:{content:"Ready."}}]});
  });
  const engine=await createEngine({profilePath,home});
  const host=createChatHost({createEngine:()=>engine,getWorkspace:()=>workspace,getProfile:()=>profilePath,post:e=>events.push(e)});
  t.after(()=>host.cancel());
  const last=type=>events.findLast(event=>event.type===type);
  const send=(type,fields)=>host.handle({type,conversationKey:last("ready")?.conversationKey,...fields});
  await send("ready");
  await send("getCustomizations");
  assert.ok(last("customizations").items.some(item=>item.source===skill));
  const selection={agent:"workspace:"+agent,skills:["workspace:"+skill]};
  await send("setCustomizations",{selection});
  const prompt="Check this change.";
  await send("setCustomizationEnabled",{kind:"skill",enabled:false});
  assert.equal(last("customizations").availabilityChanged,true);
  assert.equal(last("customizations").items.find(item=>item.source===skill).enabled,false);
  assert.equal(last("customizations").items.find(item=>item.source===agent).enabled,true);
  await send("setCustomizationEnabled",{kind:"skill",id:selection.skills[0],enabled:true,conversationKey:"previous-chat"});
  await send("run",{prompt:"Check only the agent."});
  assert.doesNotMatch(calls.at(-1).messages[0].content,/Check the color palette/);
  assert.equal(last("skillsLoaded"),undefined);
  await send("setCustomizationEnabled",{kind:"skill",id:selection.skills[0],enabled:true});
  const activeSkill=last("customizations").items.find(item=>item.source===skill);
  assert.equal(activeSkill.enabled,true);
  assert.ok(activeSkill.tokens>0);
  await send("estimateContext",{prompt,ticket:1});
  const selectedTokens=last("contextEstimate").estimatedTokens;
  assert.ok(last("contextEstimate").breakdown.find(row=>row.label==="Skills & agents").tokens>0);
  await send("run",{prompt});
  assert.deepEqual(last("skillsLoaded"),{type:"skillsLoaded",conversationKey:last("running").conversationKey,
    skills:[{id:activeSkill.id,name:activeSkill.name,tokens:activeSkill.tokens}]});
  assert.ok(events.indexOf(last("skillsLoaded"))<events.indexOf(last("delta")));
  const saved=last("ready").sessionId;
  assert.deepEqual(last("ready").customizations,selection);
  const system=calls.at(-1).messages.find(message=>message.role==="system").content;
  assert.match(system,/Use the issue checklist/);
  assert.match(system,/Check the color palette/);
  assert.doesNotMatch(system,/unselected skill/);
  await send("new");
  assert.equal(last("ready").customizations,undefined);
  await send("estimateContext",{prompt,ticket:2});
  assert.ok(selectedTokens>last("contextEstimate").estimatedTokens);
  await send("resume",{sessionId:saved});
  assert.deepEqual(last("ready").customizations,selection);
  await fs.unlink(selectedFile);
  const callsBefore=calls.length;
  await send("run",{prompt:"Continue"});
  assert.equal(calls.length,callsBefore);
  assert.match(last("sendFailed").problem,/Skills & agents/);
  await send("setCustomizations",{selection:{agent:"",skills:[]}});
  await send("run",{prompt:"Continue"});
  assert.doesNotMatch(calls.at(-1).messages[0].content,/Use the issue checklist|Check the color palette/);
});

test("a reviewed skill subset changes together and stale previews require a rescan",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-match-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const workspace=path.join(root,"project"), preferencesHome=path.join(root,"preferences");
  const folder=path.join(workspace,".codefactory","skills");
  await fs.mkdir(folder,{recursive:true});
  for (const name of ["one","two","three"]) await fs.writeFile(path.join(folder,name+".md"),"Inspect "+name);
  const options={workspace,preferencesHome,personal:root};
  const scan=()=>customizationCatalog({...options,includeSummary:true});
  const [first,other,last]=await scan();
  assert.equal(first.summary,"Inspect one");
  assert.equal((await customizationCatalog(options))[0].summary,undefined);
  assert.equal(await customizationPreview({workspace,...first}),"Inspect one");
  await fs.writeFile(path.join(folder,"one.md"),"Inspect two");
  await assert.rejects(customizationPreview({workspace,...first}),/Rescan/);
  const disable=ids=>setCustomizationEnabled(preferencesHome,{workspace,kind:"skill",ids,enabled:false});
  await assert.rejects(disable([first.id,"workspace:.codefactory/skills/missing.md"]),/Missing/);
  assert.ok((await scan()).every(item=>item.enabled));
  await disable([first.id,last.id]);
  assert.deepEqual((await scan()).filter(item=>item.enabled).map(item=>item.id),[other.id]);
});
