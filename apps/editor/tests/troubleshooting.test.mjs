import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEngine } from "../../../packages/engine/index.js";
import { publishIssue } from "../../../packages/engine/issues.js";
import { createChatHost } from "../host.mjs";

test("troubleshooting reads reopened failures and publishes or opens only the reviewed GitHub report",async t=>{
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-troubleshoot-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:4}));
  const home=path.join(tmp,"private"), workspace=path.join(tmp,"repo"), profilePath=path.join(tmp,"profile.json");
  await fs.mkdir(workspace);
  const config={version:1,connection:{baseURL:"http://localhost",stream:false},defaultProfile:"main",
    models:[{id:"private-model-id"}],profiles:[{id:"main",pool:["private-model-id"],rules:[]}],
    reporting:{githubRepository:"example/support"}};
  await fs.writeFile(profilePath,JSON.stringify(config));
  let outage=false,auth=true,uncertain=false,selected,events=[],opened=[],copied=[],revealed=[],attempts=0,onCopy;
  t.mock.method(globalThis,"fetch",async()=>outage ? new Response("synthetic private response",{status:503}) :
    Response.json({choices:[{message:{content:"Private reply."}}]}));
  const open=()=>createChatHost({
    getWorkspace:()=>workspace,getProfile:()=>profilePath,getSelectedSession:()=>selected,
    setSelectedSession:(_,id)=>{selected=id;},post:m=>events.push(m),
    openIssue:url=>opened.push(url),copyIssueBody:body=>{copied.push(body);onCopy?.();},showIssueAttachment:file=>revealed.push(file),
    createEngine:async()=>{
      const instance=await createEngine({profilePath,home});
      return {...instance,publishIssue:({reportId,previewId})=>publishIssue(home,config,reportId,previewId,async args=>{
        attempts++;
        const body=await fs.readFile(args[args.indexOf("--body-file")+1],"utf8");
        assert.equal(body,events.findLast(event=>event.type==="issuePreview").body);
        if (uncertain) throw Error("No response from GitHub.");
        if (!auth) throw Object.assign(Error("Sign in to GitHub."),{definitelyUnsent:true});
        return "https://github.com/example/support/issues/42";
      })};
    }
  });
  let host=open();
  t.after(()=>host.cancel());
  const last=type=>events.findLast(event=>event.type===type);
  const send=(type,fields={})=>host.handle({type,conversationKey:last("ready")?.conversationKey,...fields});
  await send("ready");
  await send("troubleshooting");
  assert.equal(last("troubleshooting").diagnostics,undefined);
  assert.equal(last("troubleshooting").repository,"example/support");
  await send("openDraftIssueForm",{repository:"different/repo"});
  assert.deepEqual(opened,[]);
  await send("openDraftIssueForm",{repository:"example/support"});
  assert.deepEqual(opened,["https://github.com/example/support/issues/new"]);
  await send("run",{prompt:"A private conversation."});
  await send("troubleshooting");
  assert.equal(last("troubleshooting").diagnostics.outcome,"complete");
  outage=true;
  await send("run",{prompt:"Another private prompt."});
  host.cancel();
  host=open();
  await send("ready");
  await send("troubleshooting");
  const {diagnostics}=last("troubleshooting");
  assert.equal(diagnostics.outcome,"failed");
  assert.equal(diagnostics.failure.httpStatus,503);
  assert.doesNotMatch(JSON.stringify(diagnostics),/private-model-id|private prompt|private response|Private reply/);
  await send("report",{description:"Troubleshoot HTTP 503.",reviewIssue:true});
  const inline=last("issuePreview");
  await send("prepareIssueAttachments",{previewId:inline.previewId});
  const preview=last("issuePreview");
  assert.ok(preview.attachments.length);
  const [file]=preview.attachments;
  assert.deepEqual(Object.keys(file).sort(),["bytes","name"]);
  await send("showIssueAttachment",{previewId:inline.previewId,name:file.name});
  await send("showIssueAttachment",{previewId:preview.previewId,name:"../private.json"});
  assert.deepEqual(revealed,[]);
  await send("showIssueAttachment",{previewId:preview.previewId,name:file.name});
  assert.equal((await fs.stat(revealed[0])).size,file.bytes);
  assert.doesNotMatch(preview.body,/private-model-id|private prompt|private response|Private reply/);
  assert.equal(attempts,0);
  auth=false;
  await send("publishIssue",{confirmed:true});
  assert.equal(last("issuePublishError").uncertain,false);
  await send("openReviewedIssueForm",{previewId:inline.previewId});
  assert.deepEqual(copied,[]);
  await send("openReviewedIssueForm",{previewId:preview.previewId});
  assert.equal(opened.at(-1),"https://github.com/example/support/issues/new");
  assert.deepEqual(copied,[preview.body]);
  auth=true;
  await send("publishIssue",{confirmed:true});
  assert.equal(last("issuePublished").url,"https://github.com/example/support/issues/42");
  await send("openIssue",{expectedUrl:last("issuePublished").url});
  assert.equal(opened.at(-1),last("issuePublished").url);
  await send("showIssueAttachment",{previewId:preview.previewId,name:file.name});
  assert.equal(revealed[1],revealed[0]);
  await send("report",{description:"Investigate another symptom.",reviewIssue:true});
  uncertain=true;
  await send("publishIssue",{confirmed:true});
  assert.equal(last("issuePublishError").uncertain,true);
  await send("openReviewedIssueForm",{previewId:last("issuePreview").previewId});
  assert.equal(opened.at(-1),"https://github.com/example/support/issues");
  assert.equal(copied.length,1);
  assert.equal(attempts,3);
  await send("report",{description:"Browser handoff interrupted.",reviewIssue:true});
  const openedBeforeClose=opened.length;
  onCopy=()=>host.cancel();
  await send("openReviewedIssueForm",{previewId:last("issuePreview").previewId});
  assert.equal(opened.length,openedBeforeClose);
});
