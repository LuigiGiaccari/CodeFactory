import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {expandWorkflow,listWorkflows} from "../packages/engine/workflows.js";

test("workflows load plain workspace Markdown and preserve literal arguments",async t=>{
  const workspace=await fs.mkdtemp(path.join(os.tmpdir(),"cf-workflows-"));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  const directory=path.join(workspace,".codefactory","workflows");
  const expand=prompt=>expandWorkflow({workspace,prompt});
  assert.deepEqual(await listWorkflows({workspace}),[]);
  assert.equal(await expand("/missing"),null);
  await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(path.join(directory,"model.md"),"reserved");
  await fs.writeFile(path.join(directory,"review.md"),"Review $ARGUMENTS twice: $ARGUMENTS");
  await fs.writeFile(path.join(directory,"test.md"),"Run tests");
  assert.deepEqual(await listWorkflows({workspace}),["review","test"]);
  const args='"v1.2 rc2" $&';
  assert.equal((await expand("/review "+args)).draft,"Review "+args+" twice: "+args);
  assert.equal((await expand("/test "+args)).draft,"Run tests\n\n"+args);
  assert.equal(await expand("/model preferred test"),null);
  assert.equal(await expand("/../../outside"),null);
  await fs.writeFile(path.join(directory,"big.md"),Buffer.alloc(65537));
  await assert.rejects(expand("/big"),/64 KiB/);
  await fs.writeFile(path.join(directory,"review.md"),"$ARGUMENTS".repeat(1000));
  await assert.rejects(expand("/review "+"x".repeat(300)),/Shorten/);
});
