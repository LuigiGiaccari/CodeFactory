import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setup } from "./package-fixture.js";
import sample from "../../../tests/attachment-fixture.cjs";

test("packaged run honors conversation read approval before sending a workspace screenshot to a vision model",async t=>{
  const {workspace,json,requests,profile,stream}=await setup(t);
  const root=await workspace("screenshots"), ctx=["--workspace",root];
  const config=JSON.parse(await fs.readFile(profile,"utf8"));
  config.models.push({id:"vision",images:true});
  config.profiles[0].pool.push("vision");
  await fs.writeFile(profile,JSON.stringify(config));
  await fs.writeFile(path.join(root,"rendered.png"),sample.png);
  const encoded=sample.png.toString("base64");
  stream.reply=body=>{
    const last=body.messages.at(-1);
    let message;
    if (last.content==="Inspect the rendered screenshot.") {
      message={role:"assistant",content:null,tool_calls:[{id:"rendered",type:"function",
        function:{name:"view_image",arguments:JSON.stringify({path:"rendered.png"})}}]};
    } else if (Array.isArray(last.content)) {
      assert.equal(body.model,"vision");
      assert.deepEqual(last.content[1],{type:"image_url",image_url:{url:"data:image/png;base64,"+encoded}});
      message={role:"assistant",content:"Received the rendered image."};
    } else message={role:"assistant",content:last.content};
    return {choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}]};
  };
  await json(["permissions",...ctx,"--auto-approve","none"]);
  const command=["run",...ctx,"--mode","act","--prompt","Inspect the rendered screenshot."];
  const denied=await json(command);
  assert.match(denied.text,/did not approve/);
  assert.ok(!JSON.stringify(requests).includes(encoded));
  const session=[...ctx,"--session",denied.sessionId];
  await json(["permissions",...session,"--auto-approve","read"]);
  const result=await json([...command,"--session",denied.sessionId]);
  assert.deepEqual(result.attempted,["standard","vision"]);
  assert.equal(result.text,"Received the rendered image.");
  const report=await json(["report",...session,"--description","Inspect image receipt.","--include-transcript"]);
  assert.ok(!(await fs.readFile(report.path,"utf8")).includes(encoded));
});

test("packaged CLI sends only chosen source and image, retries on a capable model and resumes from text history",async t=>{
  const {workspace,home,json,fail,requests,profile}=await setup(t);
  const root=await workspace("swatches");
  const ctx=["--workspace",root];
  const config=JSON.parse(await fs.readFile(profile,"utf8"));
  config.models.push({id:"vision",images:true});
  config.models.find(m=>m.id==="unavailable").images=true;
  config.profiles[0].pool=["standard","unavailable","vision"];
  await fs.writeFile(profile,JSON.stringify(config));
  await fs.writeFile(path.join(root,"swatch.js"),[sample.outside,sample.selected,sample.outside].join("\r\n"));
  await fs.writeFile(path.join(root,"sample.png"),sample.png);
  const run=["run",...ctx,"--prompt",sample.prompt,"--select","swatch.js:2-2","--image","sample.png"];
  await fail([...run,"--model","standard"],/image-capable model/);
  assert.equal(requests.length,0);
  const result=await json(run);
  assert.equal(result.text,sample.answer);
  assert.deepEqual(result.attempted,["unavailable","vision"]);
  assert.deepEqual(requests[0].messages,requests[1].messages);
  assert.equal(result.cost.calls,2);
  const session=[...ctx,"--session",result.sessionId];
  await json(["run",...session,"--prompt","resume"]);
  const previous=requests.at(-1).messages.find(m=>m.role==="user");
  assert.equal(typeof previous.content,"string");
  assert.match(previous.content,/swatch\.js:2-2/);
  assert.ok(!JSON.stringify(requests).includes(sample.outside));
  const report=await json(["report",...session,"--description","Check attachments.","--include-transcript"]);
  const local=await fs.readFile(report.path,"utf8");
  assert.ok(!local.includes("data:image") && !local.includes(sample.png.toString("base64")));
  const records=(await fs.readdir(path.join(home,"sessions"),{recursive:true})).filter(f=>f.endsWith(".json"));
  for (const file of records) assert.ok(!(await fs.readFile(path.join(home,"sessions",file),"utf8")).includes(sample.png.toString("base64")));
  await fail(["run",...ctx,"--prompt","bad range","--select","swatch.js:3-5"],/beyond the end/);
  await fs.writeFile(path.join(root,"bad.png"),"unrelated file");
  await fail(["run",...ctx,"--prompt","bad image","--image","bad.png"],/PNG, JPEG or WebP/);
  await fs.writeFile(path.join(root,"swatch.png"),sample.png);
  const imageOnly=await json(["run",...ctx,"--image","swatch.png","--model","vision"]);
  assert.equal(imageOnly.text,sample.imageOnlyAnswer);
});
