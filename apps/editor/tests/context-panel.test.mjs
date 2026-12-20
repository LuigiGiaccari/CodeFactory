import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import {draftAttachmentStore} from "../../../packages/engine/draft-attachments.js";
import {contextPanel} from "../context-panel.mjs";
import {createChatHost} from "../host.mjs";

const actPermissions=async()=>({current:{read:true,edit:false,commands:false,mcp:false,web:false},
  defaults:{read:true,edit:false,commands:false,mcp:false,web:false}});

test("durable drafts adopt New once, preserve selected code across chats and erase sent snapshots",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-draft-context-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace"), data=path.join(tmp,"data");
  await fs.mkdir(root);
  const createPanel=()=>contextPanel({draftAttachments:draftAttachmentStore(data)},async()=>{},()=>{});
  const panel=createPanel();
  const selection={kind:"selection",name:"build.js",startLine:42,endLine:42,text:"return value;"};
  await panel.selectDraft("ws.new",undefined,false,root);
  await panel.add(selection);
  // The host adopts New when a failed first send returns a saved session ID.
  await panel.selectDraft("ws.first","ws.new",false,root);
  await panel.selectDraft("ws.new",undefined,false,root);
  assert.deepEqual(panel.values(),[]);
  await panel.add({kind:"text",name:"Web selection",text:"A new question"});
  const restored=createPanel();
  await restored.selectDraft("ws.first",undefined,false,root);
  assert.deepEqual(restored.values(),[selection]);
  await restored.sent();
  await restored.selectDraft("ws.new",undefined,false,root);
  assert.equal(restored.values()[0].text,"A new question");
  await restored.selectDraft("ws.first",undefined,false,root);
  assert.deepEqual(restored.values(),[]);
  assert.equal((await fs.readdir(path.join(data,"draft-attachments"))).length,1);
});

test("attachment actions use only the results and file chosen in the active workspace",async()=>{
  const root=path.resolve("project"), other=path.resolve("other"), posts=[], opened=[];
  const item={path:"src/main.js",line:2,column:3,label:"calculate"};
  const engine={readSelection:async(workspace,name,startLine,endLine)=>{
    assert.equal(workspace,root);
    return {kind:"selection",name,text:"picked",startLine,endLine};
  }};
  const api={editorContext:{query:async()=>({items:[item]}),open:async(...args)=>opened.push(args)}};
  const panel=contextPanel(api,async()=>engine,(type,data)=>posts.push({type,...data}));
  const query={type:"queryContext",query:{kind:"symbols"}};
  await panel.handle(query,root);
  const first=posts.at(-1).token;
  await panel.handle(query,root);
  const token=posts.at(-1).token;
  const open={type:"openContext",token,index:0,path:"forged.js"};
  await assert.rejects(panel.handle({...open,token:first},root),/Search again/);
  await assert.rejects(panel.handle(open,other),/Search again/);
  await panel.handle(open,root);
  assert.deepEqual(opened,[[root,item]]);
  await panel.handle({...open,type:"attachContext"},root);
  assert.match(panel.values()[0].text,/src\/main\.js:2:3/);
  panel.reset();
  await assert.rejects(panel.handle(open,root),/Search again/);
  assert.deepEqual(panel.values(),[]);

  delete api.editorContext;
  api.chooseSelectionFile=async()=>path.join(root,"picked.js");
  await panel.handle({type:"attachSelection",snapshot:{name:"forged"}},root);
  const lines={type:"addLines",token:posts.at(-1).token,startLine:1,endLine:1,name:"forged"};
  await assert.rejects(panel.handle(lines,other),/Choose the source file again/);
  await panel.handle(lines,root);
  assert.equal(panel.values()[0].name,"picked.js");
  await assert.rejects(panel.handle(lines,root),/Choose the source file again/);
});

test("a cold editor panel recovers its native selection and sends it only on an explicit message",async t=>{
  const root=path.resolve("project"), posts=[], runs=[];
  const engine={actPermissions, models:()=>[], modelCatalog:()=>[], favoriteModels:async()=>[], sessions:async()=>[], run:async input=>{
    runs.push(input);
    return {sessionId:"conversation",text:"done"};
  }};
  const host=createChatHost({post:message=>posts.push(message),getWorkspace:async()=>root,
    getProfile:async()=>undefined,createEngine:async()=>engine});
  t.after(()=>host.cancel());
  const selection={kind:"selection",name:"work.js",text:"only this",startLine:2,endLine:2};
  await host.handle({type:"ready"});
  await host.attachSelection(selection,root);
  posts.length=0;
  await host.handle({type:"ready"});
  assert.equal(posts.find(message=>message.type==="attached").items[0].name,"work.js");
  const plan=host.handle({type:"executePlan"});
  assert.throws(()=>host.attachSelection(selection,root),/current response/);
  await plan;
  await host.handle({type:"run",prompt:"Use the selection"});
  assert.deepEqual(runs.map(input=>input.attachments),[[],[selection]]);
  await host.handle({type:"ready"});
  assert.deepEqual(posts.filter(message=>message.type==="attached").at(-1).items,[]);
});

test("native selection actions are bound to a single draft, including queued switches and the next turn",async t=>{
  const root=path.resolve("project"), runs=[];
  const engine={actPermissions,models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],run:async input=>{
    runs.push(input);
    return {sessionId:"same-conversation",text:"done"};
  }};
  const host=createChatHost({post:()=>{},getWorkspace:async()=>root,getProfile:async()=>undefined,createEngine:async()=>engine});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  const old=host.selectionTarget();
  const excerpt={kind:"text",name:"Web selection",text:"one passage"};
  const change=host.handle({type:"new"});
  const image={kind:"image",name:"Screenshot.png",bytes:new Uint8Array(8)};
  await Promise.all([
    assert.rejects(host.attachDroppedFiles([path.join(root,"notes.txt")],old),/conversation changed/i),
    assert.rejects(host.attachPastedImages([image],old),/conversation changed/i),
    assert.rejects(host.attachSelection(excerpt,root,old),/conversation changed/i),
    change,
  ]);
  const current=host.selectionTarget();
  assert.notEqual(current,old);
  await assert.rejects(host.attachSelection(excerpt,path.resolve("other"),current),/conversation changed/i);
  const staged=host.attachSelection(excerpt,root,current);
  const turn=host.handle({type:"run",prompt:"Use the excerpt."});
  assert.throws(()=>host.attachDroppedFiles([path.join(root,"notes.txt")],current),/current response/);
  assert.throws(()=>host.attachPastedImages([image],current),/current response/);
  await Promise.all([staged,turn]);
  assert.deepEqual(runs[0].attachments,[excerpt]);
  await assert.rejects(host.attachSelection(excerpt,root,current),/conversation changed/i);
  const next=host.selectionTarget();
  for (let i=0;i<8;i++) await host.attachSelection(excerpt,root,next);
  await assert.rejects(host.attachSelection(excerpt,root,next),/maximum eight/);
});
