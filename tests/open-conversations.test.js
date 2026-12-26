import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createEngine} from "../packages/engine/index.js";
import fixture from "./conversation-fixture.cjs";

test("the built-in conversation skill loads on use and obeys workspace availability and host capabilities",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-open-chats-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const workspace=path.join(tmp,"repo"),profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const profile=fixture.profile(80);
  delete profile.compaction;
  await fs.writeFile(profilePath,JSON.stringify(profile));
  const engine=await createEngine({profilePath,home:path.join(tmp,"private")});
  const tool="load_app_skill",name="open-conversations",marker="Use the live snapshot returned with this skill.";
  let snapshotReads=0,advertised,shouldInvoke=false,content;
  const listOpenConversations=()=>{
    snapshotReads++;
    return {scope:"this test window",titles:["Station 4","Station 4","New conversation"]};
  };
  t.mock.method(globalThis,"fetch",async (_url,{body})=>{
    const request=JSON.parse(body),last=request.messages.at(-1);
    let message={role:"assistant",content:"Done."};
    if (last.role==="tool") content=last.content;
    else {
      advertised=!!request.tools?.find(entry=>entry.function.name===tool)?.function.parameters.properties.name.enum.includes(name);
      assert.ok(!JSON.stringify(request).includes(marker));
      assert.ok(!JSON.stringify(request).includes("Station 4"));
      if (shouldInvoke && advertised)
        message={role:"assistant",content:null,tool_calls:[{id:"list-tabs",type:"function",function:{name:tool,arguments:JSON.stringify({name})}}]};
    }
    return Response.json({choices:[{message,finish_reason:message.tool_calls ? "tool_calls" : "stop"}]});
  });
  const options={workspace,listOpenConversations,mode:"ask",prompt:"Which chats are open?"};
  const items=await engine.customizationCatalog(options);
  assert.deepEqual(items.filter(item=>item.scope==="builtin" && item.onDemand && item.enabled).map(item=>item.name).sort(),
    ["Find a past decision","Manage background jobs","Open conversations","Scheduled follow-ups","Trace a memory"]);
  const skill=items.find(item=>item.scope==="builtin" && item.name==="Open conversations");
  assert.ok(skill?.enabled && skill.onDemand);
  const detailed=await engine.customizationCatalog({...options,includeSummary:true});
  const preview=detailed.find(item=>item.id===skill.id);
  assert.ok(preview.summary && preview.revision);
  assert.ok((await engine.customizationPreview({workspace,...preview})).includes(marker));
  await assert.rejects(engine.customizationPreview({workspace,...preview,revision:"stale"}),/Rescan/);
  const matching=detailed.filter(item=>item.onDemand).slice(0,2).map(item=>item.id);
  await engine.setCustomizationEnabled({workspace,kind:"skill",ids:matching,enabled:false});
  const changed=await engine.customizationCatalog(options);
  assert.deepEqual(changed,items.map(item=>matching.includes(item.id) ? {...item,enabled:false} : item));
  await engine.setCustomizationEnabled({workspace,kind:"skill",ids:matching,enabled:true});
  assert.equal(snapshotReads,0,"Catalog, preview and availability checks must not read live conversations");
  assert.ok(!(await engine.customizationCatalog({workspace})).some(item=>item.id===skill.id));
  const idle=await engine.run({...options,prompt:"Unrelated question"});
  assert.deepEqual(idle.loadedSkills,[]);
  assert.ok(advertised);
  assert.equal(snapshotReads,0);
  shouldInvoke=true;
  const events=[];
  const used=await engine.run({...options,onActivity:e=>events.push(e)});
  const {instructions,...snapshot}=JSON.parse(content);
  assert.ok(instructions.includes(marker));
  assert.deepEqual(snapshot,{scope:"this test window",count:3,titles:["Station 4","Station 4","New conversation"]});
  assert.deepEqual(used.loadedSkills.map(item=>item.id),[skill.id]);
  assert.ok(events.some(e=>e.phase==="skillsLoaded" && e.skills[0].id===skill.id));
  assert.equal(snapshotReads,1);
  const denied=await engine.run({...options,mode:"act",actPermissions:{read:false,edit:false,commands:false,mcp:false,web:false},
    approveRead:async proposal=>{
      assert.equal(proposal.tool,tool);
      assert.deepEqual(proposal.arguments,{name});
      return false;
    }});
  assert.match(content,/did not approve/);
  assert.deepEqual(denied.loadedSkills,[]);
  for (const override of [{listOpenConversations:undefined},{toolsEnabled:false}]) {
    await engine.run({...options,...override});
    assert.equal(advertised,false);
  }
  for (const id of [skill.id,undefined]) {
    await engine.setCustomizationEnabled({workspace,kind:"skill",id,enabled:false});
    await engine.run(options);
    assert.equal(advertised,false);
    await engine.setCustomizationEnabled({workspace,kind:"skill",id,enabled:true});
  }
  assert.equal(snapshotReads,1);
});
