import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../../../packages/engine/index.js";
import { createChatHost } from "../host.mjs";
import hostFlow from "./host-flow.cjs";

test("chat host handles setup, write consent, failed runs, reporting and workspace-bound resume",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-editor-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await hostFlow.verifyHostFlow({createEngine,createChatHost,dir});
});
