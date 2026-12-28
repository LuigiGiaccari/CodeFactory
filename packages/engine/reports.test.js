import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {reportTranscript,writeReport} from "./reports.js";

test("local transcript previews show only sanitized report messages and expire when the text changes",async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"cf-report-preview-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const config={connection:{baseURL:"https://private.example.invalid/"},models:[]};
  const session={sessionId:"test",messages:[
    {role:"user",content:"Reproduce in "+home},
    {role:"tool",content:"internal output"},
    {role:"assistant",content:"Check private.example.invalid"},
  ]};
  const options={home,config,session,description:"Problem",includeTranscript:true};
  const {transcript,revision}=reportTranscript(options);
  assert.deepEqual(transcript.map(m=>m.role),["user","assistant"]);
  assert.ok(!transcript[0].text.includes(home));
  assert.ok(!transcript[1].text.includes("private.example.invalid"));
  assert.deepEqual(await fs.readdir(home),[]);
  const report=await writeReport({...options,transcriptRevision:revision});
  assert.deepEqual(JSON.parse(await fs.readFile(report.path,"utf8")).transcript,transcript);
  const subset=await writeReport({...options,transcriptRevision:revision,transcriptIndices:[1]});
  assert.deepEqual(JSON.parse(await fs.readFile(subset.path,"utf8")).transcript,[transcript[1]]);
  for (const transcriptIndices of [[],[-1],[2],[1,1],[1,0],["1"],null])
    await assert.rejects(writeReport({...options,transcriptRevision:revision,transcriptIndices}),/selected messages/);
  await assert.rejects(writeReport({...options,transcriptIndices:[0]}),/selected messages/);
  session.messages[0].content="Different request";
  await assert.rejects(writeReport({...options,transcriptRevision:revision}),/conversation changed/);
  const local=await writeReport({...options,includeTranscript:false});
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(local.path,"utf8")),"transcript"),false);
});
