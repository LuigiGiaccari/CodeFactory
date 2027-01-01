import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {workspaceCheckSources} from "./project-actions.js";

test("workspace check covers each source before filling the eight selected lines",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-guide-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,"README.md"),Array.from({length:12},(_,i)=>"npm test -- "+i).join("\n"));
  await fs.writeFile(path.join(root,"CONTRIBUTING.md"),"Tests\nbun test");
  const defaultSelection=await workspaceCheckSources(root);
  assert.equal(defaultSelection.length,8);
  assert.equal(defaultSelection[1].name,"CONTRIBUTING.md");
  assert.equal(defaultSelection[1].startLine,2);
  await fs.writeFile(path.join(root,"testing.txt"),"Windows\nRun the local harness");
  const {sources,excerpts}=await workspaceCheckSources(root,{preview:true,guide:"testing.txt",line:2});
  assert.equal(sources.length,7);
  assert.equal(excerpts.length,14);
  assert.equal(excerpts[0].text,"Run the local harness");
  await assert.rejects(workspaceCheckSources(root,{guide:"testing.txt",line:3}),/existing/);
  await assert.rejects(workspaceCheckSources(root,{guide:".env"}),/inside/);
  const outside=await workspaceCheckSources(root,{preview:true,guide:"../testing.txt"});
  assert.match(outside.sources.at(-1).status,/Unchecked/);
});
