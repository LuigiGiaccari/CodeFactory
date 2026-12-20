import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createMcpTools} from "../packages/engine/mcp.js";
import {McpStdio} from "../packages/engine/mcp-stdio.js";
import {normalizeProfile} from "../packages/engine/profile.js";

const script = fileURLToPath(new URL("./mcp-fixture.cjs", import.meta.url));
const call = (name, args) => ({name, arguments:JSON.stringify({server:"local", ...args})});
const list = cursor => call("list_mcp_tools", {cursor});
const invoke = tool => call("use_mcp_tool", {tool, arguments:{message:"fixture reply"}});

async function setup(t, approval, options = {}) {
  const workspace = await mkdtemp(join(tmpdir(), "cf-mcp-"));
  const log = join(workspace, "events");
  const signal = new AbortController();
  const config = {command:process.execPath, args:[script], env:{MCP_FIXTURE_LOG:log}, ...options};
  const api = createMcpTools({local:config}, {workspace, signal:signal.signal, approve:approval});
  t.after(async () => { await api.close(); await rm(workspace, {recursive:true, force:true, maxRetries:3}); });
  return {api, signal, log, workspace};
}

test("stdio MCP defers launch and tool calls until separately approved", async t => {
  const prompts = [];
  let connect = false, run = false;
  const previous = process.env.MCP_FIXTURE_UNRELATED, token = process.env.MCP_FIXTURE_TOKEN;
  process.env.MCP_FIXTURE_UNRELATED = "must stay private";
  process.env.MCP_FIXTURE_TOKEN = "private-fixture-value";
  t.after(() => {
    if (previous === undefined) delete process.env.MCP_FIXTURE_UNRELATED; else process.env.MCP_FIXTURE_UNRELATED = previous;
    if (token === undefined) delete process.env.MCP_FIXTURE_TOKEN; else process.env.MCP_FIXTURE_TOKEN = token;
  });
  const {api, log} = await setup(t, proposal => {
    prompts.push(proposal);
    return proposal.kind === "connect" ? connect : run;
  }, {envFrom:{MCP_FIXTURE_SECRET:"MCP_FIXTURE_TOKEN"}});

  assert.deepEqual(api.definitions.map(tool => tool.function.name), ["list_mcp_tools","use_mcp_tool"]);
  await assert.rejects(api.invoke(list()), /did not approve/);
  await assert.rejects(readFile(log), {code:"ENOENT"});
  connect = true;
  const page = JSON.parse(await api.invoke(list()));
  assert.equal(page.tools[0].name, "echo");
  assert.deepEqual(page.tools[0].inputSchema, {type:"object"});
  assert.equal(JSON.parse(await api.invoke(list(page.nextCursor))).tools[0].name, "second");
  await assert.rejects(api.invoke(invoke("echo")), /did not approve/);
  assert.doesNotMatch(await readFile(log,"utf8"), /tools\/call/);
  run = true;
  assert.deepEqual(JSON.parse(await api.invoke(invoke("echo"))), {isError:false,text:"fixture reply",
    structuredContent:{explicit:"[redacted]",inherited:"absent","[redacted]":1}});
  assert.deepEqual(prompts.map(p=>p.kind), ["connect","connect","call","call"]);
  assert.doesNotMatch(JSON.stringify(prompts), /private-fixture-value|MCP_FIXTURE_TOKEN/);
  assert.match(await readFile(log,"utf8"), /initialize\nnotifications\/initialized\ntools\/list/);
});

test("bounded MCP transport closes on cancellation and invalid or oversized input", async t => {
  const {api, signal} = await setup(t, () => true);
  await api.invoke(list());
  const pending = api.invoke(invoke("hang"));
  setImmediate(() => signal.abort());
  await assert.rejects(pending, /cancelled|aborted/i);
  await api.close();
  const second = await setup(t, () => true);
  assert.match(await second.api.invoke(invoke("large")), /\[MCP result truncated\]$/);
  await assert.rejects(second.api.invoke(invoke("oversized")), /exceeds/);
  await second.api.close();
});

test("unresponsive MCP tools time out", {timeout:45_000}, async t => {
  const workspace = await mkdtemp(join(tmpdir(), "cf-mcp-timeout-"));
  const log = join(workspace, "events");
  const client = new McpStdio({executable:process.execPath, args:[script], workspace,
    extraEnv:{MCP_FIXTURE_LOG:log}, timeoutMs:30_000});
  t.after(async () => { await client.close(); await rm(workspace, {recursive:true, force:true, maxRetries:3}); });
  await client.initialize();
  await client.request("tools/list", {});
  // The short deadline exercises the hung call after the real server is ready.
  client.timeoutMs = 2_000;
  await assert.rejects(client.request("tools/call", {name:"hang", arguments:{}}), /MCP request timed out/);
  assert.match(await readFile(log,"utf8"), /tools\/call/);
});

test("profile validates only supported stdio launch settings", () => {
  const base = {version:1,connection:{baseURL:"http://localhost:80"},models:[{id:"sample"}],
    profiles:[{id:"auto",pool:["sample"],rules:[]}],defaultProfile:"auto"};
  const valid = {command:"node",args:["example.cjs"],type:"stdio",envFrom:{TOKEN:"EXTERNAL_KEY"}};
  assert.doesNotThrow(() => normalizeProfile({...base,mcpServers:{local:valid}}));
  for (const change of [{type:"http"}, {timeoutMs:-1}, {command:""}, {args:["hidden\nflag"]},
    {envFrom:{TOKEN:"invalid key"}}, {env:{TOKEN:"duplicate"}}, {env:{CODEFACTORY_CHILD_STDIN:"1"}}]) {
    assert.throws(() => normalizeProfile({...base,mcpServers:{local:{...valid,...change}}}), /MCP/);
  }
  assert.deepEqual(createMcpTools({local:{...valid,disabled:true}}, {}).definitions, []);
});
