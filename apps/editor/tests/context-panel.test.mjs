import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import {selection,turnAttachments} from "../../../packages/engine/attachments.js";
import {draftAttachmentStore} from "../../../packages/engine/draft-attachments.js";
import {replacementDiff} from "../../../packages/engine/review-diff.js";
import {attachmentSource} from "../../desktop/workspace-files.cjs";
import {contextPanel} from "../context-panel.mjs";
import {createChatHost} from "../host.mjs";

const actPermissions=async()=>({current:{read:true,edit:false,commands:false,mcp:false,web:false},
  defaults:{read:true,edit:false,commands:false,mcp:false,web:false}});

test("picked file repeats reuse a snapshot, two undos restore exact versions and order",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-picker-history-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const draftKey="ws.test", file=path.join(root,"water.txt"), posts=[];
  const panel=contextPanel({chooseBatchOverflow:true,imageDrafts:true},async()=>({turnAttachments}),
    (type,data)=>posts.push({type,...data}));
  await panel.selectDraft(draftKey,undefined,false,root);
  await fs.writeFile(file,"Level 10");
  await panel.addFiles([file,file]);
  const [{id:first}]=panel.references();
  assert.equal(panel.values().length,1);
  assert.deepEqual(posts.find(message=>message.type==="reusedAttachments").ids,[first]);
  await fs.writeFile(file,"Level 20");
  await panel.addFiles([file]);
  const [, {id:second}]=panel.references();
  await panel.handle({type:"compareSnapshots",draftKey,first,second},root);
  assert.deepEqual([posts.at(-1).left,posts.at(-1).right],["Level 10","Level 20"]);
  for (const id of [second,first]) await panel.handle({type:"removeAttachment",id},root);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id:second},root);
  assert.equal(panel.values().length,0,"older removals cannot be restored out of order");
  for (const id of [first,second]) await panel.handle({type:"undoAttachmentRemoval",draftKey,id},root);
  assert.deepEqual(panel.values().map(item=>item.text),["Level 10","Level 20"]);
  await panel.handle({type:"copyAttachment",draftKey,id:first},root);
  assert.deepEqual(panel.values().map(item=>item.text),["Level 10","Level 20","Level 10"]);
});

test("attachment choices restore one or all original snapshots after switching drafts",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-choice-history-")), root=path.join(tmp,"workspace");
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  await fs.mkdir(root);
  const panel=contextPanel({imageDrafts:true,draftAttachments:draftAttachmentStore(path.join(tmp,"saved"))},async()=>({turnAttachments}),()=>{});
  const draftKey="ws.test", files=["east","west","log"].map(name=>path.join(root,name+".txt"));
  await Promise.all(files.map((file,i)=>fs.writeFile(file,"Gauge "+i)));
  await panel.selectDraft(draftKey,undefined,false,root);
  await panel.addFiles(files);
  const [east,west,log]=panel.references().map(item=>item.id);
  const ids=()=>panel.references().map(item=>item.id);
  const drop={type:"removeAttachment",id:east,draftKey,choiceIds:[east,west]};
  await assert.rejects(panel.handle({...drop,choiceIds:[east,"gone"]},root),/changed/);
  assert.deepEqual(ids(),[east,west,log]);
  await panel.handle(drop,root);
  assert.deepEqual(ids(),[log]);
  await panel.selectDraft("ws.other",undefined,false,root);
  const undo={type:"undoAttachmentRemoval",draftKey,id:east};
  await panel.handle(undo,root);
  assert.deepEqual(ids(),[]);
  await panel.selectDraft(draftKey,undefined,false,root);
  await fs.writeFile(files[1],"Changed on disk");
  await panel.handle({...undo,one:west},root);
  assert.deepEqual(ids(),[west,log]);
  await panel.handle(undo,root);
  assert.deepEqual(ids(),[east,west,log]);
  assert.deepEqual(panel.values().map(item=>item.text),["Gauge 0","Gauge 1","Gauge 2"]);
  // A fresh snapshot of west supersedes only that part of the receipt.
  await panel.handle(drop,root);
  await panel.addFiles([files[1]]);
  await panel.handle(undo,root);
  assert.deepEqual(panel.values().map(item=>item.text),["Gauge 0","Gauge 2","Changed on disk"]);
  assert.ok(!ids().includes(west),"Do not revive the older file alongside the new one");
});

test("batch estimates use the serialized headings and escapes, stale tickets cannot read new files",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-input-estimate-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const posts=[], draftKey="ws.test", names=Array.from({length:9},(_,i)=>i+".txt");
  const files=names.map(name=>path.join(root,name));
  const panel=contextPanel({chooseBatchOverflow:true},async()=>({turnAttachments}),(type,data)=>posts.push({type,...data}));
  await panel.selectDraft(draftKey,undefined,false,root);
  await Promise.all(files.map((file,i)=>fs.writeFile(file,"Gauge "+i+' "yes"\n')));
  await panel.addFiles(files);
  const {token}=posts.at(-1), indices=[2,4,5];
  const estimate={type:"estimateBatch",request:1,token,indices,kept:[]};
  await panel.handle(estimate,root);
  const {after}=posts.at(-1);
  await panel.handle({type:"acceptBatch",token,indices},root);
  const {sections}=turnAttachments(panel.values());
  assert.deepEqual(after,sections.map(text=>(Buffer.byteLength(JSON.stringify(text))-2)/4));
  const before=posts.length;
  await panel.handle(estimate,root);
  assert.equal(posts.length,before);
});

test("duplicate attachment labels retain only the distinguishing workspace suffix across draft restores",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-attachment-origins-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace"), data=path.join(tmp,"data"), posts=[];
  const paths=["workspace/src/config.json","workspace/app/src/config.json","workspace/docs/config.json",
    "workspace/config.json","outside-private/config.json","outside-private/only.txt"].map(file=>path.join(tmp,file));
  for (const [i,file] of paths.entries()) {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,String(i));
  }
  const make=()=>contextPanel({draftAttachments:draftAttachmentStore(data)},async()=>{},(type,message)=>posts.push({type,...message}));
  let panel=make();
  await panel.selectDraft("ws.new",undefined,false,root);
  await panel.addFiles(paths);
  const expected=["./src/config.json","app/src/config.json","docs/config.json","./config.json","config.json (attachment 5)","only.txt"];
  const items=()=>posts.findLast(post=>post.type==="attached").items;
  assert.deepEqual(items().map(item=>item.label),expected);
  const draftDir=path.join(data,"draft-attachments",(await fs.readdir(path.join(data,"draft-attachments")))[0]);
  const manifest=await fs.readFile(path.join(draftDir,"items.json"),"utf8");
  assert.ok(!manifest.includes("outside-private") && !manifest.includes(tmp));
  panel=make();
  await panel.selectDraft("ws.new",undefined,false,root);
  panel.report();
  assert.deepEqual(items().map(item=>item.name),expected);
  assert.deepEqual(panel.receiptHeadings(),expected.map((label,i)=>i===5?null:"Attachment: "+label));
  await panel.handle({type:"attachmentPreview",id:items()[1].id},root);
  assert.equal(posts.at(-1).name,expected[1]);
  assert.equal(posts.at(-1).text,"1");
  assert.deepEqual(panel.values().map(item=>item.name),paths.map(file=>path.basename(file)));
  const entries=JSON.parse(manifest);
  delete entries[0].sourcePath; // Drafts created before source labels.
  entries[1].sourcePath="../outside-private/config.json";
  await fs.writeFile(path.join(draftDir,"items.json"),JSON.stringify(entries));
  const legacy=make();
  await legacy.selectDraft("ws.new",undefined,false,root);
  legacy.report();
  assert.deepEqual(items().slice(0,2).map(item=>item.name),["config.json (attachment 1)","config.json (attachment 2)"]);
  panel.report();
  for (const item of items().slice(1)) await panel.handle({type:"removeAttachment",id:item.id},root);
  assert.equal(items()[0].label,"config.json");
});

test("saved excerpt batches replace atomically and undo only their own snapshots",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-search-batch-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace"), data=path.join(tmp,"data"), posts=[];
  await fs.mkdir(root);
  const make=()=>contextPanel({draftAttachments:draftAttachmentStore(data)},async()=>{},(type,message)=>posts.push({type,...message}));
  const key="ws.new";
  const item=(line,batch)=>({kind:"selection",name:"result.js",text:"call "+line,startLine:line,endLine:line,
    sourceRange:{path:"result.js",startColumn:0,includeBreak:false,excerpt:{batch,lines:[line],padding:0,revision:"current"}}});
  let panel=make();
  await panel.selectDraft(key,undefined,false,root);
  await panel.add({kind:"text",name:"before",text:"before"});
  await panel.replaceExcerpts([item(8,"a"),item(21,"a")]);
  await panel.replaceExcerpts([item(1,"b")]);
  await panel.add({kind:"text",name:"after",text:"after"});
  const original=panel.references();
  assert.equal(original.some(ref=>ref.excerpt),false);
  const replacing={batch:"a",ids:original.slice(1,3).map(ref=>ref.id)};
  panel=make();
  await panel.selectDraft(key,undefined,false,root);
  panel.report();
  assert.deepEqual(posts.at(-1).items[1].excerpt.lines,[8]);
  await assert.rejects(panel.replaceExcerpts([],{...replacing,ids:[original[0].id]}),/excerpts changed/);
  await assert.rejects(panel.replaceExcerpts(Array(6).fill(item(8,"next")),replacing),/maximum eight/);
  assert.deepEqual(panel.references(),original);
  const combined={...item(8,"joined"),endLine:21,text:"all"};
  await panel.replaceExcerpts([combined],{...replacing,consolidate:true});
  assert.deepEqual(panel.values().map(item=>item.text),["before","all","call 1","after"]);
  const undo=posts.at(-1).undoRemoval;
  assert.ok(undo.batch);
  await panel.handle({type:"undoAttachmentRemoval",draftKey:key,id:undo.id},root);
  assert.deepEqual(panel.references(),original);
  await panel.replaceExcerpts([item(10,"next")],replacing);
  assert.deepEqual(panel.values().map(item=>item.text),["before","call 10","call 1","after"]);
  await assert.rejects(panel.replaceExcerpts([],replacing),/excerpts changed/);
  await panel.replaceExcerpts([],{batch:"next",ids:[panel.references()[1].id]});
  assert.deepEqual(panel.references().map(ref=>ref.id),[original[0].id,original[3].id,original[4].id]);
});

test("only complete reader selections expose local coverage and send references omit it",async()=>{
  const posts=[];
  const panel=contextPanel({},async()=>{},(type,message)=>posts.push({type,...message}));
  for (const startColumn of [0,1]) await panel.add({kind:"selection",name:"ship.js",text:"port\nship",startLine:5,endLine:6,
    sourceRange:{revision:"v1",path:"ship.js",repository:"east",startColumn}});
  const [whole,partial]=posts.at(-1).items;
  assert.deepEqual(whole.coverage,{revision:"v1",path:"ship.js",repository:"east",lines:[5,6]});
  assert.equal(partial.coverage,undefined);
  assert.ok(panel.references().every(ref=>!ref.coverage));
});

test("attachment previews preserve partial source columns without changing whole-line verification",async()=>{
  const posts=[];
  const panel=contextPanel({readAttachmentSource:async(_,item)=>({text:item.text})},
    async()=>{},(type,message)=>posts.push({type,...message}));
  for (const [text,columns] of [["port",{startColumn:13,endColumn:17}],["export const port = 17;",{}]]) {
    await panel.add({kind:"selection",name:"ship.js",text,startLine:2,endLine:2,
      sourceRange:{revision:"v1",path:"ship.js",repository:"east",startColumn:0,...columns}});
    const {id}=panel.references().at(-1);
    await panel.handle({type:"attachmentPreview",id});
    const {sourceLocation}=posts.find(post=>post.type==="attachmentPreview" && post.id===id);
    assert.equal(sourceLocation.startColumn,columns.startColumn);
    assert.equal(sourceLocation.endColumn,columns.endColumn);
    assert.equal(sourceLocation.repository,"east");
  }
});

test("background attachment checks report only source status and respect the exact revision kept",async()=>{
  const posts=[], draftKey="ws.saved";
  let text="second";
  const panel=contextPanel({async readAttachmentSource(workspace,item) {
    if (item.sourcePath==="gone.png") throw Error("missing");
    return {text};
  }},async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey);
  await panel.addAll([{kind:"text",name:"result",text:"first",sourcePath:"result"},
    {kind:"image",name:"gone.png",sourcePath:"gone.png",bytes:Buffer.of(1)},
    {kind:"text",name:"paste",text:"literal"}]);
  const [{id},gone]=panel.references();
  const check=async request=>{
    posts.length=0;
    await panel.checkSources({draftKey,request});
    return posts.find(item=>item.id===id);
  };
  assert.deepEqual(await check(1),{type:"attachmentChecked",draftKey,request:1,id,status:"changed"});
  assert.equal(posts.length,2);
  assert.deepEqual(posts.find(item=>item.id===gone.id),
    {type:"attachmentChecked",draftKey,request:1,id:gone.id,status:"unavailable"});
  posts.length=0;
  await panel.checkSources({draftKey,request:7,batch:true});
  assert.deepEqual(posts,[{type:"attachmentChecked",draftKey,request:7,
    results:[{id,status:"changed"},{id:gone.id,status:"unavailable"}]}]);
  await panel.handle({type:"attachmentPreview",id});
  const revision=posts.at(-1).revision;
  await panel.handle({type:"resolveAttachmentSource",id,revision,keep:true,request:5});
  assert.equal(posts.at(-1).resolvedId,id);
  assert.equal(posts.at(-1).resolvedRequest,5);
  assert.equal(posts.at(-1).keptRevision,revision);
  assert.equal((await check(2)).status,"kept");
  text="third";
  assert.equal((await check(3)).status,"changed");
  assert.equal(panel.values()[0].text,"first");
});

test("attachment preview compares lines only on request, preserving exact endings and the comparison bound",async()=>{
  const posts=[], draftKey="ws.saved";
  let current="a\r\nc\n", comparisons=0;
  const panel=contextPanel({
    readAttachmentSource:async()=>({text:current}),
    compareAttachment:(before,after)=>{ comparisons++;return replacementDiff(before,after); }
  },async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey);
  await panel.add({kind:"text",name:"result",text:"a\r\nb\nc",sourcePath:"result"});
  const [{id}]=panel.references();
  await panel.checkSources({draftKey,request:1});
  assert.equal(comparisons,0);
  await panel.handle({type:"attachmentPreview",id,request:2});
  assert.equal(comparisons,1);
  const {before,after,changes}=posts.at(-1).comparison;
  assert.equal(before.join(""),"a\r\nb\nc");
  assert.equal(after.join(""),current);
  assert.deepEqual(changes,[{oldStart:1,oldEnd:3,newStart:1,newEnd:2}]);
  current="\n".repeat(40001);
  await panel.handle({type:"resolveAttachmentSource",id,request:2,revision:posts.at(-1).revision});
  assert.equal(posts.at(-1).changedAgain,true);
  assert.equal(posts.at(-1).resolvedId,undefined);
  assert.match(posts.at(-1).comparison.notice,/40,000/);
  assert.equal(panel.values()[0].text,"a\r\nb\nc");
});

test("shortening a workspace file preserves its nested source through reload and refuses stale ranges",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-trim-source-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace"), file=path.join(root,"src","totals.txt"), draftKey="ws.saved", posts=[];
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,"heading\r\none\r\ntwo\nfooter");
  const reopen=async()=>{
    const panel=contextPanel({draftAttachments:draftAttachmentStore(path.join(tmp,"data")),readAttachmentSource:attachmentSource},
      async()=>({selection}),(type,message)=>posts.push({type,...message}));
    await panel.selectDraft(draftKey,undefined,false,root);
    return panel;
  };
  let panel=await reopen();
  await panel.addFiles([file]);
  const original=panel.references();
  const trim={type:"applyAttachmentLines",draftKey,id:original[0].id,startLine:2,endLine:3};
  await panel.handle({...trim,text:"untrusted",path:"other.txt"},root);
  const [{id,label}]=panel.references();
  assert.notEqual(id,trim.id);
  assert.equal(label,"totals.txt · lines 2–3");
  assert.throws(()=>panel.values(original),/unavailable/);
  panel=await reopen();
  const [item]=panel.values();
  assert.equal(item.text,"one\r\ntwo\n");
  assert.equal(item.sourcePath,"src/totals.txt");
  assert.deepEqual(item.sourceRange,{path:item.sourcePath,startColumn:0,includeBreak:true});
  await panel.checkSources({draftKey,request:1});
  assert.equal(posts.at(-1).status,"current");
  await panel.handle({...trim,id,startLine:1},root);
  assert.equal(posts.at(-1).type,"attachmentRangeError");
  await fs.writeFile(file,"heading\r\nedited\r\ntwo\nfooter");
  await panel.handle({...trim,id,endLine:2},root);
  assert.equal(posts.at(-1).type,"attachmentRangeError");
  assert.match(posts.at(-1).message,/source changed/);
  assert.equal(panel.references()[0].id,id);
  assert.deepEqual((await reopen()).values(),[item]);
});

test("overflow choices are tied to the original draft and Undo restores all eight original snapshots",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-attachment-overflow-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const draftKey="ws.test", posts=[];
  const files=Array.from({length:10},(_,i)=>path.join(root,"item-"+i+".txt"));
  await Promise.all(files.map((file,i)=>fs.writeFile(file,String(i))));
  const panel=contextPanel({chooseBatchOverflow:true},async()=>({}),(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey,undefined,false,root);
  await panel.addFiles(files.slice(0,8));
  const before=panel.references();
  await panel.addFiles(files.slice(8));
  const {token,room,existingTokens,incomingTokens}=posts.at(-1);
  assert.deepEqual(existingTokens,Array(8).fill(1));
  assert.deepEqual(incomingTokens,[1,1]);
  assert.equal(room,0);
  assert.deepEqual(panel.references(),before);
  await panel.handle({type:"acceptBatch",token,indices:[1],replacing:before[3].id},root);
  assert.equal(panel.values().length,8);
  assert.equal(panel.values().at(-1).text,"9");
  assert.deepEqual(posts.at(-1).omitted,["item-8.txt"]);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id:before[3].id},root);
  assert.deepEqual(panel.references(),before);
  await panel.addFiles(files.slice(8));
  const swap={type:"acceptBatch",token:posts.at(-1).token,indices:[1,0],replacements:[before[1].id,before[4].id]};
  await panel.handle(swap,root);
  assert.deepEqual(panel.values().map(item=>item.text),["0","2","3","5","6","7","9","8"]);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id:before[1].id},root);
  assert.deepEqual(panel.references(),before);
  await panel.addFiles(files.slice(8));
  await fs.unlink(files[8]);
  await assert.rejects(panel.handle({...swap,token:posts.at(-1).token},root));
  assert.deepEqual(panel.references(),before);
  await panel.addFiles(files.slice(8));
  const stale=posts.at(-1).token;
  await panel.selectDraft("ws.other",undefined,false,root);
  await panel.handle({type:"acceptBatch",token:stale,indices:[0]},root);
  assert.equal(panel.references().length,0);
});

test("search counts stay scoped to the draft and disjoint excerpts can share one slot",async()=>{
  const posts=[], draftKey="ws.test", root=os.tmpdir();
  const panel=contextPanel({},async()=>({selection}),(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey,undefined,false,root);
  await panel.add({name:"ship.txt",text:"port\nconfidential\nPORT\nlast"});
  await panel.addAll(Array.from({length:7},(_,i)=>({name:i+".txt",text:i ? "report." : "nothing"})));
  const before=panel.references(), id=before[0].id;
  const search={type:"searchAttachments",draftKey,request:12,query:"port"};
  await panel.handle({...search,draftKey:"ws.other"},root);
  assert.notEqual(posts.at(-1).type,"attachmentCounts");
  await panel.handle(search,root);
  const hits=posts.at(-1);
  assert.equal(hits.type,"attachmentCounts");
  assert.equal(hits.request,12);
  assert.deepEqual(hits.results.map(item=>item.count),[2,0,1,1,1,1,1,1]);
  assert.ok(!JSON.stringify(hits).includes("confidential"));
  await panel.handle({...search,word:true},root);
  assert.deepEqual(posts.at(-1).results.map(item=>item.count),[2,0,0,0,0,0,0,0]);
  await panel.handle({...search,word:true,matchCase:true},root);
  assert.deepEqual(posts.at(-1).results.map(item=>item.count),[1,0,0,0,0,0,0,0]);
  await panel.handle({...search,query:"."},root);
  assert.equal(posts.at(-1).results[0].count,0);
  const trim={type:"applyAttachmentLines",draftKey,id,ranges:[[1,1],[3,3]]};
  await panel.handle(trim,root);
  assert.equal(posts.at(-1).type,"attachmentRangeError");
  await panel.handle({...trim,combine:true},root);
  assert.equal(panel.values().length,8);
  assert.equal(panel.values()[0].text,"Lines 1–1\nport\n\nLines 3–3\nPORT\n");
  assert.equal(panel.values()[0].sourceRange,undefined);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id},root);
  assert.deepEqual(panel.references(),before);
});

test("nested trims retain original coordinates across save and isolate undo from other files",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-excerpts-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace");
  await fs.mkdir(root);
  const draftKey="ws.test", posts=[], store=draftAttachmentStore(path.join(tmp,"data"));
  const reopen=async()=>{
    const panel=contextPanel({draftAttachments:store},async()=>({selection}),(type,message)=>posts.push({type,...message}));
    await panel.selectDraft(draftKey,undefined,false,root);
    return panel;
  };
  const panel=await reopen();
  const text=Array.from({length:110},(_,i)=>"Gauge "+(i+1)).join("\r\n");
  await panel.add({kind:"text",name:"forecast.js",text,sourcePath:"east/forecast.js"});
  const original=panel.references()[0].id;
  const trim={type:"applyAttachmentLines",draftKey};
  await panel.handle({...trim,id:original,ranges:[[8,12],[96,100]],combine:true},root);
  const combined=panel.references()[0].id;
  const piece={...trim,id:combined,startLine:9,endLine:13};
  const restored=await reopen();
  assert.equal(restored.values()[0].excerptSource.path,"east/forecast.js");
  assert.deepEqual(restored.values()[0].excerptParts,[{at:2,start:8,end:12},{at:9,start:96,end:100}]);
  await panel.handle(piece,root);
  assert.equal(panel.references()[0].label,"forecast.js · lines 96–100");
  const short=panel.references()[0].id;
  await panel.add({kind:"text",name:"other.txt",text:"keep this"});
  const undo={type:"undoAttachmentTrim",id:short,draftKey};
  await panel.handle({...undo,draftKey:"ws.other"},root);
  assert.equal(panel.references()[0].id,short);
  await panel.handle(undo,root);
  assert.equal(panel.references()[0].id,combined);
  await panel.handle({...undo,id:combined},root);
  assert.equal(panel.references()[0].id,original);
  assert.deepEqual(panel.values().map(row=>row.text),[text,"keep this"]);
  await panel.handle({...trim,id:original,startLine:8,endLine:99},root);
  await panel.handle({...trim,id:panel.references()[0].id,startLine:90,endLine:99},root);
  await panel.handle({...undo,id:panel.references()[0].id,original:true},root);
  assert.deepEqual(panel.values().map(row=>row.text),[text,"keep this"]);
});

test("an external file trims the attached snapshot only and undo restores its original position and identity",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-trim-snapshot-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"workspace"), file=path.join(tmp,"external.txt"), draftKey="ws.new", posts=[];
  await fs.mkdir(root);
  await fs.writeFile(file,"a\rb\r\nc");
  const panel=contextPanel({readAttachmentSource:attachmentSource},async()=>({selection}),
    (type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey,undefined,false,root);
  await panel.add({name:"first",text:"first"});
  await panel.addFiles([file]);
  await panel.add({name:"last",text:"last"});
  const refs=panel.references(), id=refs[1].id;
  await fs.unlink(file);
  const trim={type:"applyAttachmentLines",draftKey,id,startLine:2,endLine:3};
  await panel.handle({...trim,draftKey:"ws.other"},root);
  assert.deepEqual(panel.references(),refs);
  await panel.handle(trim,root);
  assert.deepEqual(panel.values()[1],selection("external.txt",2,3,"b\r\nc"));
  assert.deepEqual(posts.at(-1).undoRemoval,{id,label:"external.txt",trimmed:true});
  const replacement=panel.references()[1].id;
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id},root);
  assert.equal(posts.at(-1).replacedId,replacement);
  assert.deepEqual(panel.references(),refs);
  assert.deepEqual(panel.values().map(item=>item.text),["first","a\rb\r\nc","last"]);
});

test("replacing one of eight files respects cancellation, preserves order and supports undo",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-replace-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,"replacement.txt"), draftKey="ws.test", posts=[];
  await fs.writeFile(file,"new snapshot");
  let confirmed=false;
  const panel=contextPanel({
    chooseAttachment:async()=>file,
    confirmAction:async()=>confirmed
  },async()=>({selection}),(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey,undefined,false,root);
  const original=Array.from({length:8},(_,i)=>({name:i+".txt",text:String(i)}));
  await panel.addAll(original);
  const refs=panel.references(), id=refs[3].id;
  const replace={type:"replaceDraftFile",draftKey,id};
  await panel.handle(replace,root);
  assert.deepEqual(panel.references(),refs);
  confirmed=true;
  await panel.handle({...replace,draftKey:"other"},root);
  assert.deepEqual(panel.references(),refs);
  await panel.handle(replace,root);
  assert.equal(posts.at(-1).reference,"@replacement.txt");
  assert.equal(panel.values()[3].sourcePath,"replacement.txt");
  assert.deepEqual(panel.values().map(item=>item.text),["0","1","2","new snapshot","4","5","6","7"]);
  await panel.handle({type:"undoAttachmentRemoval",draftKey,id},root);
  assert.deepEqual(panel.references(),refs);
  assert.deepEqual(panel.values(),original);
});

test("retry keeps trim undo only while the shortened attachment remains in the draft",async()=>{
  const draftKey="ws.saved", posts=[];
  const panel=contextPanel({},async()=>({selection}),(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey);
  await panel.addAll([{name:"notes",text:"first\nlast"},{name:"other",text:"other"}]);
  const [{id}]=panel.references();
  const trim={type:"applyAttachmentLines",draftKey,id,startLine:2,endLine:2};
  const undo={type:"undoAttachmentRemoval",draftKey,id};
  await panel.handle(trim);
  const [shortened,other]=panel.references();
  await panel.sentRetry([shortened,other],[shortened.id]);
  assert.equal(posts.at(-1).undoRemoval.id,id);
  await panel.handle(undo);
  assert.deepEqual(panel.values().map(item=>item.text),["first\nlast"]);
  await panel.handle(trim);
  await panel.sentRetry(panel.references());
  assert.equal(posts.at(-1).undoRemoval,undefined);
  await panel.handle(undo);
  assert.deepEqual(panel.values(),[]);
});

test("Git attachments persist scoped source metadata and accept only a reviewed revision",async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"cf-git-attachment-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const draftKey="ws.saved",posts=[],sourceDiff={repository:"other",subfolder:"apps/ui",kind:"staged",path:"a.js"};
  const snapshot=value=>({kind:"text",sourceDiff,name:"Diff · other/apps/ui/a.js · staged · -1 +1",
    text:"other/apps/ui/a.js (staged)\n@@ -1 +1 @@\n-old\n+"+value});
  let latest="second";
  const reopen=async()=>{
    const panel=contextPanel({draftAttachments:draftAttachmentStore(home),
      async readAttachmentSource(workspace,item){
        assert.deepEqual(item.sourceDiff,sourceDiff);
        return snapshot(latest);
      }},async()=>{},(type,message)=>posts.push({type,...message}));
    await panel.selectDraft(draftKey);
    return panel;
  };
  let panel=await reopen();
  await panel.add(snapshot("first"));
  const [{id}]=panel.references();
  assert.deepEqual(posts.findLast(post=>post.type==="attached").items[0].diffSource,
    {path:"apps/ui/a.js",repository:"other"});
  assert.equal(panel.references()[0].diffSource,undefined,"Tree metadata stays out of send and retry references");
  panel=await reopen();
  await panel.checkSources({draftKey,request:1});
  assert.deepEqual(posts.at(-1),{type:"attachmentChecked",draftKey,request:1,id,status:"changed",diff:true});
  await panel.handle({type:"attachmentPreview",id});
  const resolve=keep=>panel.handle({type:"resolveAttachmentSource",id,revision:posts.at(-1).revision,keep});
  await resolve(true);
  panel=await reopen();
  await panel.handle({type:"attachmentPreview",id});
  assert.equal(posts.at(-1).status,"kept");
  latest="third";
  await resolve(false);
  assert.ok(posts.at(-1).changedAgain);
  assert.equal(panel.values()[0].text,snapshot("first").text);
  await resolve(false);
  assert.notEqual(panel.references()[0].id,id);
  assert.equal(posts.at(-1).resolvedId,id);
  panel=await reopen();
  assert.deepEqual(panel.values()[0],snapshot("third"));
});

test("locating missing attachments preserves the original through cancel, invalid paths and a second edit",async()=>{
  let latest="copy";
  const posts=[];
  const panel=contextPanel({async readAttachmentSource(workspace,item){
    if (item.sourcePath==="old") throw Error("missing");
    assert.equal(item.sourcePath,"new/report.txt");
    return {text:latest};
  }},async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft("ws.saved");
  await panel.add({kind:"text",name:"old",text:"copy",sourcePath:"old"});
  const [{id}]=panel.references();
  const locate=(revision,path="new/report.txt")=>panel.handle({type:"resolveAttachmentSource",id,request:1,locate:path,revision});
  await locate(undefined,"../outside");
  assert.equal(posts.at(-1).invalidLocation,true);
  await locate();
  assert.equal(posts.at(-1).candidate,"new/report.txt");
  assert.equal(panel.values()[0].sourcePath,"old");
  latest="replacement";
  await locate(posts.at(-1).revision);
  assert.equal(posts.at(-1).changedAgain,true);
  assert.equal(panel.values()[0].text,"copy");
  await locate(posts.at(-1).revision);
  assert.equal(panel.values()[0].sourcePath,"new/report.txt");
  assert.equal(panel.values()[0].text,"replacement");
  assert.notEqual(panel.references()[0].id,id);
});

test("relinking to a duplicate requires naming the current peer attachment",async()=>{
  const posts=[];
  const panel=contextPanel({async readAttachmentSource(workspace,item){
    if (item.sourcePath==="old") throw Error("missing");
    return {text:"new text"};
  }},async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft("ws.saved");
  await panel.add({kind:"text",name:"old",text:"copy",sourcePath:"old"});
  await panel.add({kind:"text",name:"new",text:"same file",sourcePath:"new"});
  const [first,peer]=panel.references();
  const locate=(revision,keepBoth)=>panel.handle({type:"resolveAttachmentSource",id:first.id,locate:"new",revision,keepBoth});
  await locate();
  assert.equal(posts.at(-1).duplicate,peer.id);
  await locate(posts.at(-1).revision,"another-id");
  assert.equal(panel.values()[0].sourcePath,"old");
  await locate(posts.at(-1).revision,peer.id);
  assert.deepEqual(panel.values().map(item=>item.sourcePath),["new","new"]);
});

test("extending full line selections verifies the revision and restores prior ranges on undo",async()=>{
  const posts=[], key="ws.saved";
  const panel=contextPanel({},async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(key);
  const range=(startLine,endLine,revision)=>({kind:"selection",startLine,endLine,text:"some lines",name:"test",
    sourceRange:{path:"test",startColumn:0,excerpt:{revision,lines:[startLine],padding:0,batch:"sample"}}});
  await panel.add(range(5,30,"stable"));
  const [prior]=panel.references();
  const options={extend:[prior.id]};
  await assert.rejects(panel.replaceExcerpts([range(5,38,"changed")],options),/changed/);
  await assert.rejects(panel.replaceExcerpts([range(17,38,"stable")],options),/changed/);
  await panel.replaceExcerpts([range(5,38,"stable")],options);
  assert.equal(panel.values().length,1);
  assert.equal(panel.values()[0].endLine,38);
  await panel.handle({type:"undoAttachmentRemoval",draftKey:key,id:posts.at(-1).undoRemoval.id});
  assert.deepEqual(panel.references(),[prior]);
});

test("a slow attachment source cannot publish a warning into another draft",async()=>{
  let finish;
  const posts=[];
  const panel=contextPanel({readAttachmentSource:()=>new Promise(resolve=>{finish=resolve;})},
    async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft("ws.saved");
  await panel.add({kind:"text",name:"result",text:"first",sourcePath:"result"});
  await panel.checkSources({draftKey:"ws.other",request:1});
  assert.equal(finish,undefined);
  const pending=panel.checkSources({draftKey:"ws.saved",request:2});
  await panel.selectDraft("ws.other");
  finish({text:"second"});
  await pending;
  assert.ok(!posts.some(post=>post.type==="attachmentChecked"));
  await panel.add({kind:"text",name:"result",text:"first",sourcePath:"result"});
  const [{id}]=panel.references();
  const reading=panel.handle({type:"attachmentPreview",id,request:3});
  await panel.selectDraft("ws.last");
  finish({text:"third"});
  await reading;
  assert.ok(!posts.some(post=>post.type==="attachmentSource"));
});

test("attachment removal can only be undone on its originating draft and before its next attachment change",async()=>{
  let state;
  const panel=contextPanel({imageDrafts:true},async()=>{},(type,message)=>{if(type==="attached") state=message;});
  await panel.selectDraft("ws.new");
  await panel.add({name:"output",text:"saved excerpt"});
  const id=state.items[0].id;
  const undo={type:"undoAttachmentRemoval",id,draftKey:"ws.new"};
  await panel.handle({type:"removeAttachment",id});
  assert.equal(state.undoRemoval.id,id);
  await panel.handle({...undo,draftKey:"ws.other"});
  assert.deepEqual(panel.values(),[]);
  await panel.handle(undo);
  assert.equal(panel.values()[0].text,"saved excerpt");
  await panel.handle({type:"removeAttachment",id});
  await panel.selectDraft("ws.other");
  await panel.handle(undo);
  await panel.selectDraft("ws.new");
  await panel.handle(undo);
  assert.deepEqual(panel.values(),[]);
  await panel.add({name:"new output",text:"current excerpt"});
  await panel.handle({type:"removeAttachment",id:state.items[0].id});
  const previous=state.undoRemoval.id;
  await panel.sent();
  await panel.handle({...undo,id:previous});
  assert.deepEqual(panel.values(),[]);
});

test("parked drafts keep their own workspace, attachments and queue, and reject competing saves",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-parked-drafts-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const first=path.join(tmp,"first"),second=path.join(tmp,"second");
  await Promise.all([fs.mkdir(first),fs.mkdir(second)]);
  const store=draftAttachmentStore(path.join(tmp,"data")), key="workspace.saved", queued="workspace.next";
  const create=()=>contextPanel({savedTabDrafts:store},async()=>{},()=>{});
  const tab=create(), peer=create(), options={parkedWorkspace:first};
  for (const owner of [tab,peer]) {
    await owner.selectDraft(key,undefined,false,first);
    await owner.add({kind:"text",name:"details.txt",text:"A parked attachment"});
    await owner.selectDraft("another.saved",undefined,false,second);
    await owner.add({kind:"text",name:"current.txt",text:"Active workspace"});
  }
  await assert.rejects(tab.saveTab(key,{text:"wrong location"}),/conversation changed/);
  await tab.saveTab(key,{text:"parked"},key,undefined,options);
  await assert.rejects(peer.saveTab(key,{text:"conflict"},key,undefined,options),/Another draft was saved/);
  assert.equal(tab.values()[0].text,"Active workspace");
  const pending=JSON.stringify([{text:"A queued follow-up"}]);
  await tab.saveTab(queued,{text:"",pending},queued,undefined,options);
  const rows=await store.summaries(new Map([[queued,{workspace:first}]]),true);
  assert.equal(rows.get(queued).queued,true);
  const restored=create();
  assert.equal((await restored.selectDraft(key,undefined,false,first)).text,"parked");
  assert.equal(restored.values()[0].text,"A parked attachment");
  assert.equal((await restored.selectDraft(queued,undefined,false,first)).pending,pending);
  assert.deepEqual(restored.values(),[]);
});

test("overlapping saves publish one complete composer and a failed replacement retains the previous bytes",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-parallel-drafts-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const workspace=path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const store=draftAttachmentStore(path.join(tmp,"data")), key="workspace.saved";
  const create=()=>contextPanel({savedTabDrafts:store},async()=>{},()=>{});
  const tabs=[create(),create()];
  for (const [i,tab] of tabs.entries()) {
    await tab.selectDraft(key,undefined,false,workspace);
    await tab.add({kind:"text",name:"note.txt",text:"attachment "+i});
  }
  const saves=await Promise.allSettled(tabs.map((tab,i)=>tab.saveTab(key,{text:"draft "+i})));
  const winner=saves.findIndex(result=>result.status==="fulfilled");
  assert.notEqual(winner,-1);
  assert.match(saves[1-winner].reason.message,/Another draft was saved/);
  await assert.rejects(store.save(key,workspace,new Map(),new Map()),/newer saved tab draft/);
  const restored=create();
  assert.equal((await restored.selectDraft(key,undefined,false,workspace)).text,"draft "+winner);
  assert.equal(restored.values()[0].text,"attachment "+winner);
  await restored.add({name:"failed.txt",text:"Never published."});
  await assert.rejects(restored.saveTab(key,{text:"A".repeat(4*1024*1024)}),/too large/);
  const intact=create();
  assert.equal((await intact.selectDraft(key,undefined,false,workspace)).text,"draft "+winner);
  assert.deepEqual(intact.values(),[{kind:"text",name:"note.txt",text:"attachment "+winner}]);
});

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

test("permanently deleting a restored draft lets a reimported conversation save a new one",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-reimport-draft-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const workspace=path.join(tmp,"workspace"),key="workspace.saved";
  await fs.mkdir(workspace);
  const store=draftAttachmentStore(path.join(tmp,"data"));
  const panel=()=>contextPanel({savedTabDrafts:store},async()=>{},()=>{});
  const original=panel(),reopened=panel();
  await original.selectDraft(key,undefined,false,workspace);
  await original.saveTab(key,{text:"Original draft"});
  assert.equal((await reopened.selectDraft(key,undefined,false,workspace)).text,"Original draft");
  await store.save(key,workspace,new Map());
  await reopened.reset();
  await reopened.selectDraft("workspace.new",undefined,false,workspace);
  await reopened.selectDraft(key,undefined,false,workspace);
  await reopened.saveTab(key,{text:"New draft for the reimport"});
  assert.equal((await panel().selectDraft(key,undefined,false,workspace)).text,"New draft for the reimport");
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
  api.readAttachmentSource=async()=>({text:"changed"});
  await panel.handle({type:"attachSelection",snapshot:{name:"forged"}},root);
  const lines={type:"addLines",token:posts.at(-1).token,startLine:1,endLine:1,name:"forged"};
  await assert.rejects(panel.handle(lines,other),/Choose the source file again/);
  await panel.handle(lines,root);
  assert.equal(panel.values()[0].name,"picked.js");
  const range={path:"picked.js",startColumn:0,includeBreak:true};
  assert.deepEqual(panel.values()[0].sourceRange,range);
  await assert.rejects(panel.handle(lines,root),/Choose the source file again/);

  await panel.add({kind:"missing",originalKind:"selection",name:"old.js",startLine:2,endLine:4});
  await panel.handle({type:"reattach",id:panel.references()[1].id},root);
  assert.deepEqual(panel.values()[1].sourceRange,range);
  await panel.handle({type:"attachmentPreview",id:panel.references()[1].id},root);
  assert.equal(posts.at(-1).status,"changed");
});

async function inspectorHost(t,api,run) {
  const posts=[];
  const engine={actPermissions,models:()=>[],modelCatalog:()=>[],favoriteModels:async()=>[],sessions:async()=>[],run};
  const host=createChatHost({post:message=>posts.push(message),getWorkspace:async()=>path.resolve("project"),
    getProfile:async()=>undefined,createEngine:async()=>engine,...api});
  t.after(()=>host.cancel());
  await host.handle({type:"ready"});
  posts.length=0;
  const query=(request,ref)=>host.handle({type:"queryContext",query:{kind:"symbols",path:ref},request});
  return {host,posts,query};
}

test("a failed symbol query replies to its own inspector request and invalidates earlier matches", async t=>{
  const item={path:"ok.ts",label:"measure",line:1,column:1};
  const {host,posts,query}=await inspectorHost(t,{editorContext:{query:async(_workspace,{path:ref})=>{
    if (ref==="unavailable.ts") throw Error("The language provider timed out.");
    return {items:[item]};
  }}});
  await query(1,"ok.ts");
  const {token}=posts.at(-1);
  await query(2,"unavailable.ts");
  assert.deepEqual(posts.at(-1),{type:"contextResults",request:2,items:[],error:"The language provider timed out."});
  await host.handle({type:"attachContext",token,index:0});
  assert.match(posts.at(-1).message,/Search again/);
  await query(3,"ok.ts");
  assert.deepEqual(posts.at(-1).items,[item]);
  assert.equal(posts.at(-1).request,3);
  assert.notEqual(posts.at(-1).token,token);
});

test("an inspector search during a running turn gets an immediate scoped response",async t=>{
  let queries=0;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {host,posts,query}=await inspectorHost(t,{editorContext:{query:async()=>{queries++;return {items:[]};}}},async()=>{
    entered.resolve();
    await release.promise;
    return {sessionId:"conversation",text:"Done"};
  });
  const turn=host.handle({type:"run",prompt:"Work on the project"});
  try {
    await entered.promise;
    await query(1,"work.ts");
    const reply=posts.at(-1);
    assert.equal(reply.type,"contextResults");
    assert.equal(reply.request,1);
    assert.deepEqual(reply.items,[]);
    assert.match(reply.error,/current response/);
    assert.equal(queries,0);
    assert.ok(!posts.some(message=>message.type==="finished"));
  } finally {release.resolve();await turn;}
  await query(2,"work.ts");
  assert.equal(posts.at(-1).request,2);
  assert.equal(queries,1);
});

test("a queued inspector search cannot query the workspace selected after submission",async t=>{
  let workspace=path.resolve("first");
  const seen=[];
  const {host,posts,query}=await inspectorHost(t,{getWorkspace:async()=>workspace,
    chooseWorkspace:async()=>{workspace=path.resolve("second");return true;},
    editorContext:{query:async(root,{path:ref})=>{seen.push([root,ref]);return {items:[]};}}});
  const previousKey=host.selectionTarget();
  const switchWorkspace=host.handle({type:"chooseWorkspace"});
  await Promise.all([switchWorkspace,query(1,"first-workspace.ts")]);
  assert.deepEqual(seen,[]);
  assert.equal(posts.at(-1).type,"contextResults");
  assert.equal(posts.at(-1).request,1);
  assert.match(posts.at(-1).error,/changed/);
  await host.handle({type:"queryContext",conversationKey:previousKey,request:2,query:{kind:"symbols",path:"delayed.ts"}});
  assert.deepEqual(seen,[]);
  assert.equal(posts.at(-1).request,2);
  assert.match(posts.at(-1).error,/changed/);
  await query(3,"second-workspace.ts");
  assert.deepEqual(seen,[[path.resolve("second"),"second-workspace.ts"]]);
  assert.equal(posts.at(-1).request,3);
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

test("overflow shows distinct paths, verifies skipped files and keeps the replacement explicit",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-choose-skipped-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const posts=[], panel=contextPanel({chooseBatchOverflow:true},async()=>({}),(type,message)=>posts.push({type,...message}));
  await panel.selectDraft("ws.test",undefined,false,root);
  for (let n=0;n<7;n++) await panel.add({kind:"text",name:"slot-"+n,text:"original"});
  const files=[];
  for (const dir of ["east","west","north"]) {
    await fs.mkdir(path.join(root,dir));
    const file=path.join(root,dir,"config.json");
    await fs.writeFile(file,dir);
    files.push(file);
  }
  await panel.addFiles(files);
  const {token,items}=posts.at(-1);
  assert.deepEqual(posts.at(-1).files,["east/config.json","west/config.json","north/config.json"]);
  await panel.handle({type:"acceptBatch",token,indices:[1,0],replacing:items[0].id},root);
  assert.deepEqual(panel.values().slice(-2).map(item=>item.text),["west","east"]);
  const {retryToken,omitted}=posts.at(-1);
  assert.deepEqual(omitted,["north/config.json"]);
  await fs.writeFile(files[2],"different contents");
  await panel.handle({type:"reviewSkippedBatch",token:retryToken},root);
  assert.match(posts.at(-1).warnings[0],/Changed on disk/);
  const retry=posts.at(-1).token;
  await assert.rejects(panel.handle({type:"acceptBatch",token:retry,indices:[0],replacing:items[1].id},root),/changed files/);
  assert.equal(panel.values().length,8);
});

test("disjoint ranges keep source numbers and undo restores the entire snapshot",async()=>{
  const posts=[],panel=contextPanel({},async()=>({selection}),(type,message)=>posts.push({type,...message}));
  const draftKey="ws.test";
  await panel.selectDraft(draftKey);
  const original={kind:"text",name:"a.txt",text:"one\ntwo\nthree\nfour\nfive\n",sourcePath:"east/a.txt"};
  await panel.add(original);
  const {id}=panel.references()[0];
  const apply=ranges=>panel.handle({type:"applyAttachmentLines",draftKey,id,ranges});
  await apply([[2,3],[3,4]]);
  assert.equal(posts.at(-1).type,"attachmentRangeError");
  assert.deepEqual(panel.values(),[original]);
  await apply([[1,2],[5,5]]);
  assert.deepEqual(panel.values().map(a=>[a.startLine,a.endLine,a.text,a.sourcePath]),
    [[1,2,"one\ntwo\n","east/a.txt"],[5,5,"five\n","east/a.txt"]]);
  await panel.handle({type:"undoAttachmentRemoval",id,draftKey});
  assert.deepEqual(panel.values(),[original]);
});

test("a split pair of column matches requires a common destination and one undo restores both",async()=>{
  const posts=[],draftKey="ws.test";
  const pair={3:["gauge002","3.14"],27:["gauge026","1.26"],28:["gauge027","4.77"]};
  const panel=contextPanel({async readAttachmentSource(_,item,nearby){
    const column=item.sourceRange.startColumn===13 ? 0 : 1;
    if (nearby) {
      const target=column?3:28;
      return {matches:[target],context:{[target]:{text:"export const "+pair[target].join(" = "),offset:0}}};
    }
    return {text:pair[item.startLine][column]};
  }},async()=>{},(type,message)=>posts.push({type,...message}));
  await panel.selectDraft(draftKey);
  for (const [text,startColumn,endColumn] of [["gauge027",13,21],["3.14",24,28]]) {
    await panel.add({kind:"selection",name:"ship.js",text,startLine:27,endLine:27,
      sourceRange:{revision:"v1",path:"ship.js",startColumn,endColumn}});
  }
  const [{id}]=panel.references();
  await panel.handle({type:"attachmentPreview",id});
  const {group,revision}=posts.at(-1);
  assert.ok(group.paired);
  assert.equal(group.choices.some(item=>item.kind==="Follow"),false);
  const choice=group.choices.find(item=>item.rows[0]?.to===28);
  assert.deepEqual(choice.rows.map(row=>row.to),[28,28]);
  const accept=()=>panel.handle({type:"resolveAttachmentSource",id,revision,group:choice.token});
  pair[28][1]="7.33";
  await accept();
  assert.deepEqual(panel.values().map(item=>item.text),["gauge027","3.14"]);
  pair[28][1]="4.77";
  await accept();
  assert.deepEqual(panel.values().map(item=>[item.startLine,item.text]),[[28,"gauge027"],[28,"4.77"]]);
  const updated=posts.findLast(post=>post.type==="attached").items;
  assert.ok(updated.every(item=>item.groupUpdated));
  await panel.handle({type:"undoSourceUpdate",draftKey,id:updated[0].id});
  assert.deepEqual(panel.values().map(item=>[item.startLine,item.text]),[[27,"gauge027"],[27,"3.14"]]);
});
