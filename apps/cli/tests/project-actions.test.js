import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {setup} from "./package-fixture.js";

test("packaged project actions require literal approval, preserve the checkout and keep retry output",async t=>{
  const {workspace,home,json,fail,requests}=await setup(t);
  const first=await workspace("first checkout"), other=await workspace("other checkout");
  const command={command:"node",args:["setup.cjs","space in arg",""],folder:"build tools"};
  const manifest={setup:command,actions:{Test:{command:"node",args:["--version"]}}};
  for (const root of [first,other]) {
    await fs.mkdir(path.join(root,".codefactory"));
    await fs.writeFile(path.join(root,".codefactory","actions.json"),JSON.stringify(manifest));
    const folder=path.join(root,"build tools");
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,"setup.cjs"),[
      "const fs=require('node:fs');",
      "console.log(JSON.stringify([process.cwd(),...process.argv.slice(2)]));",
      "if (!fs.existsSync('retry.txt')) {fs.writeFileSync('retry.txt','');process.exitCode=3;}",
    ].join("\n"));
  }
  const list=await json(["job","actions","--workspace",other]);
  assert.deepEqual(list.map(item=>item.name),["Setup","Test"]);
  const start=["job","action","--workspace",other,"--title","Setup"];
  await fail(start,/approve/);
  await fail([...start,"--mode","ask"],/Act mode/);
  const approval=path.join(home,"approval.json");
  await fs.writeFile(path.join(first,".codefactory","actions.json"),JSON.stringify({actions:{Missing:{command:"missing-test-binary",args:[]}}}));
  await fs.writeFile(approval,JSON.stringify([{command:"missing-test-binary",args:[]}]));
  const missing=["job","action","--workspace",first,"--title","Missing","--command-approvals",approval];
  for (let attempt=0;attempt<2;attempt++) await fail(missing,/Executable unavailable/);
  const records=await fs.readdir(path.join(home,"sessions"),{recursive:true});
  assert.deepEqual(records.filter(name=>name.endsWith(".json")),[],"failed launches left hidden conversation records");
  await fs.writeFile(approval,JSON.stringify([{command:command.command,args:command.args}]));
  let session;
  for (const expected of ["failed","succeeded"]) {
    const result=await json([...start,...(session?["--session",session]:[]),"--command-approvals",approval]);
    session=result.sessionId;
    let output;
    for (let attempt=0;attempt<30;attempt++) {
      output=await json(["job","output","--workspace",other,"--session",session,"--id",result.job.id]);
      if (!["starting","running"].includes(output.state)) break;
      await delay(50);
    }
    assert.equal(output.state,expected,output.error);
    assert.deepEqual(JSON.parse(output.output.trim()),[await fs.realpath(path.join(other,"build tools")),"space in arg",""]);
  }
  await assert.rejects(fs.stat(path.join(first,"build tools","retry.txt")),{code:"ENOENT"});
  const jobs=await json(["job","list","--workspace",other,"--session",session]);
  assert.deepEqual(jobs.map(job=>job.state),["succeeded","failed"]);
  assert.equal(requests.length,0);
});
