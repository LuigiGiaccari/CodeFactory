import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {once} from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {createEngine} from "../packages/engine/index.js";

const blank = {name:"docs",command:"node",args:["path with spaces.js"],enabled:true,timeoutMs:30000,env:{},envFrom:{}};
const fixture = fileURLToPath(new URL("./mcp-fixture.cjs",import.meta.url));

function probeServer(mode) {
  return {command:process.execPath,args:mode ? [fixture,mode] : [fixture],env:{MCP_FIXTURE_LOG:"fixture.log"}};
}

async function setup(t, profileOptions={}, local=false) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-settings-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const workspace = path.join(tmp,"workspace");
  await fs.mkdir(workspace);
  const profilePath = path.join(local ? workspace : tmp,"profile.json");
  const home = path.join(tmp,"home");
  const raw = {version:1,connection:{baseURL:"http://localhost:1"},models:[{id:"sample"}],
    profiles:[{id:"main",pool:["sample"],rules:[]}],defaultProfile:"main",...profileOptions};
  await fs.writeFile(profilePath,JSON.stringify(raw,null,2));
  const open = () => createEngine({profilePath,home});
  return {profilePath,raw,open,workspace,engine:await open()};
}

test("editing the selected profile preserves secrets, other settings and existing literal argument boundaries",async t => {
  const existing = {command:"test", type:"stdio", env:{KEY:"private-token",OLD:"to-remove"},envFrom:{AUTH:"REF"}};
  const {engine,profilePath,open} = await setup(t,{mcpServers:{old:existing}});
  const old=await engine.mcpSettings();
  assert.deepEqual(old.servers[0].env,{KEY:null,OLD:null});
  assert.ok(!JSON.stringify(old).includes("private-token"));
  const big='"unrelated": 900719925474099312365,';
  const text=(await fs.readFile(profilePath,"utf8")).replace('  "version":','  '+big+'\r\n  "version":');
  await fs.writeFile(profilePath,"\uFEFF"+text);
  const renamed=await engine.saveMcpServer({originalName:"old",revision:old.revision,server:{
    ...old.servers[0],name:"__proto__",args:["a b","",'"test"'],env:{KEY:null,EMPTY:"",NEW:"new-value"}}});
  const savedText=await fs.readFile(profilePath,"utf8");
  assert.ok(savedText.startsWith("\uFEFF") && savedText.includes(big));
  const saved=JSON.parse(savedText.slice(1)).mcpServers;
  assert.deepEqual(Object.keys(saved),["__proto__"]);
  assert.deepEqual(saved.__proto__.env,{KEY:"private-token",EMPTY:"",NEW:"new-value"});
  assert.equal(saved.__proto__.type,"stdio");
  assert.deepEqual(saved.__proto__.args,["a b","",'"test"']);
  assert.deepEqual(saved.__proto__.envFrom,{AUTH:"REF"});
  assert.ok(!JSON.stringify(renamed).includes("new-value"));
  await assert.rejects(engine.setMcpServerEnabled({name:"__proto__",enabled:false,revision:old.revision}),/changed/);
  await assert.rejects(engine.saveMcpServer({revision:renamed.revision,server:{...blank,name:"__proto__"}}),/already uses/);
  const next=await engine.setMcpServerEnabled({name:"__proto__",enabled:false,revision:renamed.revision});
  const reopened=await open();
  assert.deepEqual(await reopened.mcpSettings(),next);
  assert.equal(next.servers[0].enabled,false);
  const before=await fs.readFile(profilePath,"utf8");
  for (const draft of [{...blank,args:["invisible\nvalue"]},{...blank,timeoutMs:0},{...blank,env:{MISSING:null}},
    {...blank,env:{KEY:"new"},envFrom:{KEY:"HOST"}}]) {
    await assert.rejects(engine.saveMcpServer({revision:next.revision,server:draft}));
  }
  assert.equal(await fs.readFile(profilePath,"utf8"),before);
  const added=await reopened.saveMcpServer({revision:next.revision,server:{...blank,name:"constructor"}});
  assert.deepEqual(added.servers.map(s=>s.name),["__proto__","constructor"]);
});

test("two windows cannot overwrite each other's changes to an MCP profile",async t=>{
  const {engine,open,profilePath} = await setup(t);
  const other=await open(), {revision}=await engine.mcpSettings();
  const outcomes=await Promise.allSettled([engine.saveMcpServer({revision,server:blank}),
    other.saveMcpServer({revision,server:{...blank,name:"second"}})]);
  assert.equal(outcomes.filter(item=>item.status==="fulfilled").length,1);
  const {servers}=await engine.mcpSettings();
  assert.equal(servers.length,1);
  assert.deepEqual((await fs.readdir(path.dirname(profilePath))).sort(),["profile.json","workspace"]);
});

test("profile settings retain file access restrictions on replacement",async t=>{
  const {engine,profilePath}=await setup(t);
  let permissions;
  if (process.platform==="win32") {
    const shell=path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
    const run=async script=>(await promisify(execFile)(shell,["-NoProfile","-NonInteractive","-Command",script],
      {windowsHide:true,env:{...process.env,CF_TEST_PROFILE:profilePath}})).stdout.trim();
    await run("$ErrorActionPreference='Stop'; $a=[IO.File]::GetAccessControl($env:CF_TEST_PROFILE); $a.SetAccessRuleProtection($true,$false); "+
      "$s=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s,'FullControl','Allow')); "+
      "[IO.File]::SetAccessControl($env:CF_TEST_PROFILE,$a)");
    permissions=()=>run("[IO.File]::GetAccessControl($env:CF_TEST_PROFILE).GetSecurityDescriptorSddlForm('Access')");
  } else {
    await fs.chmod(profilePath,0o640);
    permissions=async()=>(await fs.stat(profilePath)).mode & 0o777;
  }
  const previous=await permissions();
  await engine.saveMcpServer({revision:(await engine.mcpSettings()).revision,server:blank});
  assert.deepEqual(await permissions(),previous);
});

test("an open Act turn keeps its MCP snapshot, later turns and estimates see panel saves",async t=>{
  let seen=[], toggle, failure;
  const provider=http.createServer(async(req,res)=>{
    try {
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString());
      seen.push(body.tools.find(tool=>tool.function.name==="list_mcp_tools")?.function.parameters.properties.server.enum ?? []);
      let message={role:"assistant",content:"OK"};
      if (toggle) {
        await toggle();
        toggle=undefined;
        message={role:"assistant",tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"missing"}'}}]};
      }
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({choices:[{message}],usage:{prompt_tokens:2,completion_tokens:2}}));
    } catch (error) { failure=error; res.writeHead(500).end(); }
  });
  provider.listen(0,"127.0.0.1");
  await once(provider,"listening");
  t.after(()=>{provider.closeAllConnections();return new Promise(resolve=>provider.close(resolve));});
  const {engine,open,workspace}=await setup(t,{connection:{baseURL:"http://127.0.0.1:"+provider.address().port,stream:false}});
  const other=await open(), input={workspace,prompt:"Say OK",mode:"act"};
  const initial=await engine.estimateContext(input);
  const added=await other.saveMcpServer({revision:(await other.mcpSettings()).revision,server:blank});
  assert.ok((await engine.estimateContext(input)).toolTokens>initial.toolTokens);
  toggle=()=>other.setMcpServerEnabled({revision:added.revision,name:"docs",enabled:false});
  await engine.run(input);
  await engine.run(input);
  assert.ifError(failure);
  assert.deepEqual(seen,[["docs"],["docs"],[]]);
  assert.equal((await engine.estimateContext(input)).toolTokens,initial.toolTokens);
});

test("workspace-local profile snapshots update only on explicit panel saves",async t=>{
  const {engine,raw,open,workspace,profilePath}=await setup(t,{},true);
  const other=await open();
  const input={workspace,prompt:"estimate",mode:"act"};
  const initial=(await engine.estimateContext(input)).toolTokens;
  await fs.writeFile(profilePath,JSON.stringify({...raw,mcpServers:{modified:{command:"node"}}}));
  assert.equal((await engine.estimateContext(input)).toolTokens,initial);
  await other.saveMcpServer({revision:(await other.mcpSettings()).revision,originalName:"modified",server:blank});
  assert.ok((await engine.estimateContext(input)).toolTokens>initial);
});

test("testing a disabled server lists all pages without calling tools or changing the profile",async t=>{
  const {engine,profilePath,workspace}=await setup(t,{mcpServers:{docs:{...probeServer(),disabled:true}}});
  const before=await fs.readFile(profilePath,"utf8");
  const {revision}=await engine.mcpSettings();
  const result=await engine.testMcpConnection({name:"docs",workspace,revision});
  assert.deepEqual(result,{truncated:false,tools:[
    {name:"echo",description:"Synthetic tool"},{name:"second",description:"Second <em>result</em>"},
  ]});
  assert.deepEqual((await fs.readFile(path.join(workspace,"fixture.log"),"utf8")).trim().split("\n"),
    ["start","initialize","notifications/initialized","tools/list","tools/list"]);
  assert.equal(await fs.readFile(profilePath,"utf8"),before);
});

test("testing requires a current revision and a trusted workspace-local configuration",async t=>{
  const {engine,profilePath,raw,workspace}=await setup(t,{mcpServers:{docs:probeServer()}},true);
  const previous=await engine.mcpSettings();
  await fs.writeFile(profilePath,JSON.stringify({...raw,mcpServers:{docs:probeServer("empty")}}));
  const input={name:"docs",workspace,revision:previous.revision};
  await assert.rejects(engine.testMcpConnection(input),/changed/);
  const current=await engine.mcpSettings();
  await assert.rejects(engine.testMcpConnection({...input,revision:current.revision}),/outside the panel/);
  await assert.rejects(engine.testMcpConnection({...input,revision:current.revision,name:"constructor"}),/saved MCP/);
  await assert.rejects(fs.access(path.join(workspace,"fixture.log")),{code:"ENOENT"});
  const saved=await engine.saveMcpServer({revision:current.revision,originalName:"docs",server:current.servers[0]});
  assert.deepEqual(await engine.testMcpConnection({...input,revision:saved.revision}),{tools:[],truncated:false});
});

test("connection tests redact environment values while preserving opaque discovery cursors",async t=>{
  const reference="CODEFACTORY_MCP_PROBE_TEST_REFERENCE";
  const old=process.env[reference];
  process.env[reference]="private-test-ref";
  t.after(()=>{if (old === undefined) delete process.env[reference]; else process.env[reference]=old;});
  const server=probeServer("private");
  server.env.MCP_LITERAL="x7";
  server.envFrom={MCP_REFERENCED:reference};
  const {engine,workspace}=await setup(t,{mcpServers:{docs:server}});
  const result=await engine.testMcpConnection({name:"docs",workspace,revision:(await engine.mcpSettings()).revision});
  assert.deepEqual(result,{tools:Array(2).fill({name:"tool_[redacted]",description:"[redacted] / [redacted]"}),truncated:false});
});

test("discovery handles absent tools, catalogue limits and repeated cursors",async t=>{
  const modes=["no-tools","many","repeat"];
  const {engine,workspace}=await setup(t,{mcpServers:Object.fromEntries(modes.map(mode=>[mode,probeServer(mode)]))});
  const {revision}=await engine.mcpSettings();
  const probe=name=>engine.testMcpConnection({name,workspace,revision});
  assert.deepEqual(await probe("no-tools"),{tools:[],truncated:false});
  assert.ok(!(await fs.readFile(path.join(workspace,"fixture.log"),"utf8")).includes("tools/list"));
  const many=await probe("many");
  assert.equal(many.truncated,true);
  assert.deepEqual(many.tools.map(tool=>tool.name),Array.from({length:256},(_,i)=>"tool_"+i));
  await assert.rejects(probe("repeat"),/repeated/);
});

test("connection tests respect cancellation and the configured deadline",async t=>{
  const {engine,workspace}=await setup(t,{mcpServers:{cancel:probeServer("hang"),timeout:{...probeServer("hang"),timeoutMs:100}}});
  const {revision}=await engine.mcpSettings(), controller=new AbortController();
  const done=assert.rejects(engine.testMcpConnection({name:"cancel",workspace,revision,signal:controller.signal}),/cancelled/);
  try {
    const log=path.join(workspace,"fixture.log"), stop=Date.now()+15000;
    while (!(await fs.readFile(log,"utf8").catch(()=>"")).includes("tools/list")) {
      assert.ok(Date.now()<stop,"fixture should reach tools/list");
      await new Promise(resolve=>setTimeout(resolve,30));
    }
  } finally { controller.abort(); }
  await done;
  await assert.rejects(engine.testMcpConnection({name:"timeout",workspace,revision}),/timed out/);
});
