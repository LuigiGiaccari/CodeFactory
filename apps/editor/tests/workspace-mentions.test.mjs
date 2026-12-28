import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as workspaceMentions from "../../../packages/engine/workspace-mentions.js";
import {turnAttachments,selection} from "../../../packages/engine/attachments.js";
import {targetFile} from "../../../packages/engine/workspace.js";
import {contextPanel} from "../context-panel.mjs";
import language from "../language.cjs";

test("desktop line links resolve only the specified workspace path and range",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-line-links-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,"ship log.txt"),"alpha\nbeta\ngamma\n");
  for (const suffix of [":2-3","#L2-L3","#L2"]) {
    const [item]=await workspaceMentions.searchMentions(root,"ship log.txt"+suffix);
    const snapshot=await workspaceMentions.snapshotMention(root,item);
    assert.equal(snapshot.text.trim(),suffix==="#L2" ? "beta" : "beta\ngamma");
  }
  assert.deepEqual(await workspaceMentions.searchMentions(root,"log.txt#L2"),[]);
  await assert.rejects(workspaceMentions.searchMentions(root,"ship log.txt#L100"),/end of the file/);
  await assert.rejects(workspaceMentions.searchMentions(root,"ship log.txt:3-1"),/range/);
});

test("desktop offers clipped and overlapping excerpts and reuses an unchanged snapshot",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-mention-ranges-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"ship.txt");
  await fs.writeFile(file,"alpha\nbeta\ngamma\n");
  const posts=[];
  const panel=contextPanel({workspaceMentions,readAttachmentSource:()=>{}},()=>assert.fail(),(type,data)=>posts.push({type,...data}));
  await panel.selectDraft("ws.new",undefined,false,root);
  async function find(query) {
    await panel.findMentions({query,request:1,draftKey:"ws.new"},root);
    return posts.at(-1);
  }
  const pick=(result,index=0)=>panel.handle({type:"attachMention",index,token:result.token},root);
  const clipped=await find("ship.txt:2-8");
  assert.equal(clipped.items[0].endLine,3);
  assert.equal(clipped.items[0].clipped,true);
  await panel.handle({type:"previewMention",token:clipped.token,index:0},root);
  assert.equal(posts.at(-1).preview,"beta\ngamma\n");
  assert.equal(panel.values().length,0);
  await pick(await find("ship.txt:1-2"));
  const id=posts.at(-1).id;
  await pick(await find("ship.txt:1-2"));
  assert.equal(posts.at(-1).id,id);
  assert.equal(panel.values().length,1);
  const overlap=await find("ship.txt:2-3");
  assert.equal(overlap.items[1].combine,id);
  await pick(overlap,1);
  assert.deepEqual(panel.values().map(item=>item.text),["alpha\nbeta\ngamma\n"]);
  const stale=await find("ship.txt:1-2");
  await fs.writeFile(file,"alpha\nbeta\ngamma changed\n");
  await assert.rejects(pick(stale),/changed/);
  const fresh=await find("ship.txt:1-2");
  assert.equal(fresh.items.length,1,"Do not combine excerpts from different file revisions");
  await pick(fresh);
  assert.equal(panel.values().length,2);
});

test("mention choices are scoped to a draft and attach reviewable local snapshots",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-mentions-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for (const dir of ["src","test"]) {
    await fs.mkdir(path.join(root,dir));
    await fs.writeFile(path.join(root,dir,"readme.js"),"// "+dir+"\nfunction searchItems() {}\n");
  }
  const posts=[];
  const panel=contextPanel({workspaceMentions},()=>assert.fail("mention lookup contacted the model"),(type,data)=>posts.push({type,...data}));
  await panel.selectDraft("ws.new",undefined,false,root);
  const find=async query=>{
    await panel.findMentions({query,request:1,draftKey:"ws.new"},root);
    return posts.at(-1);
  };
  const files=await find("readme");
  assert.deepEqual(files.items.map(item=>item.path).sort(),["src/readme.js","test/readme.js"]);
  const symbols=await find("searchI");
  const attach=(found,index)=>panel.handle({type:"attachMention",index,token:found.token},root);
  await assert.rejects(attach(files,0),/Search again/);
  const index=symbols.items.findIndex(item=>item.path==="test/readme.js" && item.line===2 && item.label==="searchItems");
  await attach(symbols,index);
  const selected=posts.findLast(post=>post.type==="attached").items[0];
  await panel.handle({type:"attachmentPreview",id:selected.id},root);
  assert.match(posts.at(-1).text,/function searchItems/);
  const newer=await find("src/readme");
  await attach(newer,0);
  await fs.writeFile(path.join(root,"src/readme.js"),"Changed outside the draft.");
  assert.deepEqual(turnAttachments(panel.values()).sections,[
    "Selected code: test/readme.js:2-2\nfunction searchItems() {}\n",
    "Attachment: src/readme.js\n// src\nfunction searchItems() {}\n",
  ]);
  const previous=await find("readme");
  await panel.selectDraft("ws.other",undefined,false,root);
  await assert.rejects(attach(previous,0),/Search again/);
  assert.deepEqual(panel.values(),[]);
});

test("a failed VS Code symbol lookup leaves matching filename mentions available",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-mention-provider-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filename=path.join(root,"widget.ts");
  await fs.writeFile(filename,"saved contents");
  const vscode={workspace:{isTrusted:true,openTextDocument:async()=>({getText:()=>"unsaved contents"})},
    Uri:{file:fsPath=>({scheme:"file",fsPath})},
    commands:{executeCommand:async()=>{throw Error("Symbol index unavailable");}}};
  const editorContext=language.createEditorContext(vscode,targetFile,()=>undefined,selection);
  const posts=[];
  const panel=contextPanel({workspaceMentions,editorContext,canManageProfile:()=>true},()=>assert.fail(),
    (type,data)=>posts.push({type,...data}));
  await panel.selectDraft("ws.new",undefined,false,root);
  const find=query=>panel.findMentions({query,request:1,draftKey:"ws.new"},root);
  await find("widget");
  const found=posts.at(-1);
  assert.deepEqual(found.items,[{kind:"file",path:"widget.ts"}]);
  await panel.handle({type:"attachMention",index:0,token:found.token},root);
  assert.deepEqual(panel.values(),[{name:"widget.ts",text:"unsaved contents"}]);
  await find("unmatched");
  assert.match(posts.at(-1).error,/Symbol index unavailable/);
});

test("VS Code file and language-symbol mentions snapshot the current unsaved buffer",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-editor-mentions-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"main.ts");
  await fs.writeFile(file,"on disk");
  let buffer="export function dirtyWidget() {}";
  const uri={scheme:"file",fsPath:file};
  const doc={version:1,get lineCount(){return buffer.split("\n").length;},
    getText:()=>buffer,lineAt:i=>({text:buffer.split("\n")[i]})};
  const vscode={workspace:{isTrusted:true,openTextDocument:async()=>doc},Uri:{file:()=>uri},
    commands:{executeCommand:async(command,query)=>{
      assert.equal(command,"vscode.executeWorkspaceSymbolProvider");
      assert.equal(query,"dirty");
      const line=buffer.split("\n").findIndex(text=>text.startsWith("export function dirtyWidget"));
      return line<0 ? [] : [{name:"dirtyWidget",location:{uri,range:{start:{line,character:16},end:{line,character:27}}}}];
    }}};
  const adapter=language.createEditorContext(vscode,targetFile,()=>undefined,selection);
  const [symbol]=await workspaceMentions.searchMentions(root,"dirty",adapter);
  assert.equal(symbol.label,"dirtyWidget");
  const item=await workspaceMentions.snapshotMention(root,symbol,adapter);
  assert.deepEqual(item,{kind:"selection",name:"main.ts",startLine:1,endLine:1,text:buffer});
  const fileSnapshot=await workspaceMentions.snapshotMention(root,{kind:"file",path:"main.ts"},adapter);
  assert.equal(fileSnapshot.text,buffer);
  const declaration=buffer;
  buffer="// Unrelated line above the declaration\n"+declaration;
  doc.version++;
  await assert.rejects(workspaceMentions.snapshotMention(root,symbol,adapter),/document changed.*Search again/);
  const [moved]=await workspaceMentions.searchMentions(root,"dirty",adapter);
  assert.deepEqual(await workspaceMentions.snapshotMention(root,moved,adapter),
    {kind:"selection",name:"main.ts",startLine:2,endLine:2,text:declaration});
  buffer="// Unrelated line above the declaration\n// Deleted declaration";
  doc.version++;
  await assert.rejects(workspaceMentions.snapshotMention(root,moved,adapter),/document changed.*Search again/);
  vscode.workspace.isTrusted=false;
  await assert.rejects(workspaceMentions.snapshotMention(root,symbol,adapter),/trusted workspace/);
  await assert.rejects(workspaceMentions.snapshotMention(root,{kind:"file",path:"../outside"}),/outside/);
});

test("reconnecting a mention reuses only the selected unchanged file",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-mention-reconnect-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"ship.txt"), draftKey="ws.new", posts=[];
  const panel=contextPanel({workspaceMentions,readAttachmentSource:()=>{}},()=>assert.fail(),(type,data)=>posts.push({type,...data}));
  await panel.selectDraft(draftKey,undefined,false,root);
  async function pick(reconnect) {
    await panel.findMentions({query:"ship.txt",request:1,draftKey},root);
    await panel.handle({type:"attachMention",index:0,token:posts.at(-1).token,reconnect},root);
    return posts.at(-1).id;
  }
  await fs.writeFile(file,"Level 10");
  const id=await pick();
  assert.equal(await pick(id),id);
  assert.equal(panel.values().length,1);
  await fs.writeFile(file,"Level 20");
  assert.notEqual(await pick(id),id);
  assert.deepEqual(panel.values().map(item=>item.text),["Level 10","Level 20"]);
});
