import { findExecutable } from "./program.js";
import { McpStdio } from "./mcp-stdio.js";
import { privateRuleFilter } from "./rules.js";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const toolName = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value);

function definitions(servers) {
  if (!servers.length) return [];
  const server = {type:"string", enum:servers};
  return [
    {name:"list_mcp_tools", description:"List a configured server's tools and input schemas. Pass its nextCursor as cursor for the next page.",
      parameters:{type:"object", properties:{server, cursor:{type:"string"}}, required:["server"], additionalProperties:false}},
    {name:"use_mcp_tool", description:"Call a tool on a configured MCP server using its advertised input schema.",
      parameters:{type:"object", properties:{server, tool:{type:"string"}, arguments:{type:"object", additionalProperties:true}},
        required:["server","tool","arguments"], additionalProperties:false}}
  ].map(spec => ({type:"function", function:spec}));
}

function serverEnvironment(config) {
  const env = {...config.env};
  for (const [key, reference] of Object.entries(config.envFrom ?? {})) {
    if (process.env[reference] === undefined) throw new Error("A configured MCP environment variable is unavailable.");
    env[key] = process.env[reference];
  }
  return env;
}

async function connectionOptions(config, workspace, signal, approveLaunch) {
  signal?.throwIfAborted();
  const command = await findExecutable(config.command, workspace);
  const args = config.args ?? [];
  if (approveLaunch) await approveLaunch({command, args:[...args]});
  signal?.throwIfAborted();
  return {executable:command, args, workspace, extraEnv:serverEnvironment(config), timeoutMs:config.timeoutMs ?? 30000, signal};
}

function toolPage(result) {
  if (!Array.isArray(result?.tools) || (result.nextCursor !== undefined && typeof result.nextCursor !== "string"))
    throw new Error("Invalid MCP tool list.");
  const tools = result.tools.map(tool => {
    if (!toolName(tool?.name) || !object(tool.inputSchema)) throw new Error("Invalid MCP tool definition.");
    return {name:tool.name, description:typeof tool.description === "string" ? tool.description : "", inputSchema:tool.inputSchema};
  });
  return {tools, nextCursor:result.nextCursor};
}

function toolResult(result) {
  if (!Array.isArray(result?.content)) throw new Error("Invalid MCP tool result.");
  const text = result.content.map(part => {
    if (part.type === "text" && typeof part.text === "string") return part.text;
    if (part.type === "resource" && typeof part.resource?.text === "string") return part.resource.text;
    if (part.type === "resource_link" && typeof part.uri === "string") return part.uri;
    return "[Non-text MCP content omitted]";
  }).join("\n");
  return {isError:result.isError === true, text, structuredContent:result.structuredContent};
}

// A settings probe discovers metadata in a fresh session. Bound the total
// time, number of pages, and amount of server-controlled text sent to the UI.
export async function inspectMcpServer(config, workspace, signal) {
  const deadline = AbortSignal.timeout(config.timeoutMs ?? 30000);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let client;
  try {
    const options = await connectionOptions(config, workspace, active);
    active.throwIfAborted();
    client = new McpStdio(options);
    const tools = [];
    if (!await client.initialize({requireTools:false})) return {tools, truncated:false};

    const secrets = [...new Set(Object.values(options.extraEnv).filter(Boolean))].sort((a,b) => b.length-a.length);
    function display(value) {
      for (const secret of secrets) value = value.replaceAll(secret, "[redacted]");
      value = value.replace(/[\p{Cc}\p{Cf}]/gu, " ");
      return value.length <= 1024 ? value : value.slice(0, 1023) + "…";
    }
    const names = new Set(), cursors = new Set();
    let cursor;
    for (let pageNumber = 0; pageNumber < 64; pageNumber++) {
      const page = toolPage(await client.request("tools/list", {cursor}));
      for (const tool of page.tools) {
        if (names.has(tool.name)) continue;
        if (tools.length === 256) return {tools, truncated:true};
        names.add(tool.name);
        tools.push({name:display(tool.name), description:display(tool.description)});
      }
      cursor = page.nextCursor;
      if (cursor === undefined) return {tools, truncated:false};
      if (cursors.has(cursor)) throw new Error("The MCP server repeated a tool list cursor.");
      cursors.add(cursor);
    }
    return {tools, truncated:true};
  } catch (error) {
    if (signal?.aborted) throw new Error("MCP connection test cancelled.");
    if (deadline.aborted) throw new Error("MCP connection test timed out.");
    throw error;
  } finally {
    await client?.close();
  }
}

export function createMcpTools(servers = {}, {workspace, signal, approve}) {
  const configured = new Map(Object.entries(servers).filter(([, server]) => !server.disabled));
  const connections = new Map();
  const live = new Set();
  let closed = false;
  function checkActive() {
    signal?.throwIfAborted();
    if (closed) throw new Error("MCP connection closed.");
  }
  async function allow(proposal) {
    checkActive();
    if (await approve?.({...proposal, workspace}) !== true) throw new Error("The user did not approve the MCP " + proposal.kind + ".");
    checkActive();
  }
  async function connect(server, config) {
    const options = await connectionOptions(config, workspace, signal, launch => allow({kind:"connect", server, ...launch}));
    checkActive();
    const client = new McpStdio(options);
    live.add(client);
    try { await client.initialize(); }
    catch (error) {
      await client.close();
      live.delete(client);
      throw error;
    }
    const privateValues = Object.values(options.extraEnv).filter(Boolean);
    const mask = privateRuleFilter(privateValues, "[redacted]");
    const serialize = value => JSON.stringify(value, (key, part) => {
      if (typeof part === "string") return mask(part);
      if (!object(part) || !privateValues.length) return part;
      return Object.fromEntries(Object.entries(part).map(([name, item]) => [mask(name), item]));
    });
    return {client, serialize};
  }

  return {
    definitions:definitions([...configured.keys()]),
    async invoke(call) {
      checkActive();
      if (!["list_mcp_tools","use_mcp_tool"].includes(call.name)) throw new Error("Unknown MCP operation.");
      const input = JSON.parse(call.arguments);
      const server = input?.server;
      const config = configured.get(server);
      if (!config) throw new Error("Choose a configured MCP server.");
      const listing = call.name === "list_mcp_tools";
      const keys = listing ? ["server","cursor"] : ["server","tool","arguments"];
      if (Object.keys(input).some(key => !keys.includes(key)) ||
        (listing ? input.cursor !== undefined && typeof input.cursor !== "string" : !toolName(input.tool) || !object(input.arguments)))
        throw new Error("Invalid MCP tool arguments.");

      if (!connections.has(server)) {
        connections.set(server, connect(server, config).catch(error => { connections.delete(server); throw error; }));
      }
      const {client, serialize} = await connections.get(server);
      checkActive();
      if (listing) {
        const page = await client.request("tools/list", {cursor:input.cursor});
        return serialize(toolPage(page));
      }
      await allow({kind:"call", server, tool:input.tool, arguments:input.arguments});
      const result = await client.request("tools/call", {name:input.tool, arguments:input.arguments});
      const content = serialize(toolResult(result));
      const bytes = Buffer.from(content);
      return bytes.length <= 65536 ? content : bytes.subarray(0, 65536).toString() + "\n[MCP result truncated]";
    },
    async close() {
      closed = true;
      await Promise.all([...live].map(client => client.close()));
    }
  };
}
