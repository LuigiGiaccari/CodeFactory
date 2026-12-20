import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { createEngine, readImage, readSelection } from "../packages/engine/index.js";
import { selectionFromPreview, turnAttachments } from "../packages/engine/attachments.js";
import fixture from "./attachment-fixture.cjs";

async function temporary(t) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-attachment-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  return tmp;
}

test("user-chosen static images are bounded and checked against their container",async t=>{
  const root=await temporary(t);
  const jpeg="/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCKgKR//9k=";
  const webp="UklGRioAAABXRUJQVlA4IB4AAAAwAQCdASoDAAIAAUAmJYwAA3AA/vv/Kf3Sfqe3AAA=";
  const lossless="UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAAAdQiVoUpf+BiOh/AAA=";
  for (const [name,bytes,width,height,mime] of [
    ["swatch.png",fixture.png,2,1,"image/png"],["swatch.jpg",Buffer.from(jpeg,"base64"),3,2,"image/jpeg"],
    ["swatch.webp",Buffer.from(webp,"base64"),3,2,"image/webp"],["lossless.webp",Buffer.from(lossless,"base64"),3,2,"image/webp"],
  ]) {
    const file=path.join(root,name);
    await fs.writeFile(file,bytes);
    const item=await readImage(file);
    assert.deepEqual([item.name,item.width,item.height,item.mimeType],[name,width,height,mime]);
    assert.deepEqual(item.bytes,bytes);
    assert.throws(()=>turnAttachments([{...item,bytes:bytes.subarray(0,-1)}]),/intact/);
  }
  assert.throws(()=>turnAttachments([{kind:"image",name:"bad.jpeg",bytes:fixture.png}]),/matching/);
  assert.throws(()=>turnAttachments([{kind:"image",name:"big.png",bytes:Buffer.alloc(4*1024*1024+1)}]),/4 MiB/);
  assert.throws(()=>turnAttachments(Array(9).fill({kind:"image",name:"swatch.png",bytes:fixture.png})),/eight/);
  assert.throws(()=>turnAttachments([{kind:"selection",name:"../outside",text:"x",startLine:1,endLine:1}]),/relative workspace path/);
});

test("a bounded selection preserves exact line endings, rejects aliases, and excludes its neighbors",async t=>{
  const root=await temporary(t);
  const outside=path.join(root,"other"),project=path.join(root,"workspace");
  await fs.mkdir(project);
  await fs.writeFile(outside,"external");await fs.link(outside,path.join(project,"alias"));
  await assert.rejects(readSelection(project,"alias",1,1),/aliases/);
  await assert.rejects(readSelection(project,"../other",1,1),/outside/);
  const file=path.join(project,"code.js");
  await fs.writeFile(file,"before\r\nline one\r\nline two\nafter");
  assert.equal((await readSelection(project,"code.js",2,3)).text,"line one\r\nline two\n");
  await assert.rejects(readSelection(project,"code.js",4,5),/beyond/);
  await assert.rejects(readSelection(project,"code.js",1,257),/256/);
});

test("preview offsets select exact UTF-16 spans and report inclusive source lines",()=>{
  const source="outside\r\nleft 🔵\tA\r\nB right\nend";
  const start=source.indexOf("🔵"), last=source.indexOf("B")+1;
  const cut=(a,b)=>selectionFromPreview("src/tool.js",source,a,b);
  assert.deepEqual(cut(start,last),{kind:"selection",name:"src/tool.js",startLine:2,endLine:3,text:"🔵\tA\r\nB"});
  assert.equal(cut(start,last-1).endLine,2);
  assert.throws(()=>cut(start,last-2),/line ending/);
  assert.throws(()=>cut(start+1,last),/UTF-8/);
  for (const [a,b] of [[start,start],[-1,last],[start,Infinity],[0,source.length+1],[1.5,last]])
    assert.throws(()=>cut(a,b),/Highlight/);
});

test("images survive tool calls and context compaction; editor diagnostics follow the approved edit",async t=>{
  const tmp=await temporary(t),root=path.join(tmp,"project"),home=path.join(tmp,"state"),file=path.join(root,"note.txt");
  await fs.mkdir(root);
  const requests=[],encoded=fixture.png.toString("base64");
  const server=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString());requests.push(body);
    const tool=(name,args)=>({content:null,tool_calls:[{type:"function",id:"tool-"+requests.length,function:{name,arguments:JSON.stringify(args)}}]});
    const message=requests.length===1 ? tool("editor_context",{kind:"diagnostics"}) :
      requests.length===2 ? tool("write_file",{path:"note.txt",content:"fix"}) : {content:"Reviewed "+encoded};
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({choices:[{message:{role:"assistant",...message},finish_reason:message.tool_calls?"tool_calls":"stop"}]}));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const profilePath=path.join(tmp,"profile.json");
  await fs.writeFile(profilePath,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
    models:[{id:"sample",images:true}],profiles:[{id:"standard",pool:["sample"],rules:[]}],defaultProfile:"standard",
    compaction:{strategy:"basic",inputTokens:2048,threshold:0.9}}));
  const engine=await createEngine({profilePath,home});
  const events=[];
  const editorTools={definitions:[{type:"function",function:{name:"editor_context",parameters:{type:"object"}}}],
    invoke:async(call,{workspace})=>{assert.equal(workspace,root);return "Existing diagnostics\n".repeat(900);},
    beforeEdit:async(name)=>{events.push(name);await assert.rejects(fs.stat(file),{code:"ENOENT"});return [];},
    afterEdit:async(name,baseline)=>{events.push(name);assert.deepEqual(baseline,[]);assert.equal(await fs.readFile(file,"utf8"),"fix");return "New diagnostic";}};
  let receipt;
  const result=await engine.run({workspace:root,editorTools,approveEdit:async()=>{events.push("approved");return true;},prompt:"Inspect",
    onAttachmentReceipt:entry=>{receipt=entry;},
    attachmentHeadings:[null,"Image: review-folder/swatch.png (2×1)"],
    attachments:[{kind:"selection",name:"code.js",text:"password=private-value",startLine:1,endLine:1},{kind:"image",name:"swatch.png",bytes:fixture.png}]});
  assert.deepEqual(events,["approved","note.txt","note.txt"]);
  assert.ok(result.compactionCount>0);
  assert.ok(requests.at(-1).messages.some(m=>typeof m.content==="string" && m.content.startsWith("Earlier conversation summary:")));
  for (const request of requests) {
    assert.ok(request.tools.some(t=>t.function.name==="editor_context"));
    assert.ok(request.messages.some(m=>Array.isArray(m.content) && m.content[1]?.image_url?.url.endsWith(encoded)));
  }
  assert.match(requests.at(-1).messages.at(-1).content,/Wrote note.txt\nNew diagnostic/);
  const history=await engine.conversationHistory({workspace:root,sessionId:result.sessionId});
  const page=await engine.conversationPage({workspace:root,sessionId:result.sessionId,before:1,limit:1});
  assert.deepEqual(page.entries,[{role:"user",...receipt}]);
  assert.equal(receipt.text,history[0].text);
  assert.equal(receipt.attachments.promptLength,"Inspect".length);
  assert.deepEqual(receipt.attachments.headings,[null,"Image: review-folder/swatch.png (2×1)"]);
  const [selectionLength,imageLength]=receipt.attachments.sectionLengths;
  const selectionStart="Inspect\n\n".length;
  assert.equal(receipt.text.slice(selectionStart,selectionStart+selectionLength),"Selected code: code.js:1-1\npassword=[redacted]");
  const imageStart=selectionStart+selectionLength+2;
  assert.equal(receipt.text.slice(imageStart,imageStart+imageLength),"Image: swatch.png (2×1)");
  assert.doesNotMatch(JSON.stringify(history),/private-value|data:image/);
  assert.ok(!JSON.stringify(history).includes(encoded));
  await engine.run({workspace:root,prompt:"Next turn",toolsEnabled:false,editorTools,sessionId:result.sessionId});
  assert.ok(!requests.at(-1).tools?.length);
  assert.ok(requests.at(-1).messages.every(m=>!Array.isArray(m.content)));
  assert.doesNotMatch(JSON.stringify(requests),/review-folder/);
});
