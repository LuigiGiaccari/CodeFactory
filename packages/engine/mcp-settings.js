import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { normalizeProfile } from "./profile.js";
import { inspectMcpServer } from "./mcp.js";
import { withFileLock } from "./private-json.js";
import { replaceProfile } from "./replace-profile.js";

const revisionKey = randomBytes(32);
const published = new Map(); // Only revision tokens from deliberate in-process settings saves.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function revision(file, map) {
  return createHmac("sha256", revisionKey).update(file).update("\0").update(JSON.stringify(map)).digest("hex");
}

function settings(file, map) {
  return {revision:revision(file,map), servers:Object.entries(map).map(([name,s]) => ({
    name, command:s.command, args:[...(s.args ?? [])], enabled:!s.disabled, timeoutMs:s.timeoutMs ?? 30000,
    env:Object.fromEntries(Object.keys(s.env ?? {}).map(key => [key,null])), envFrom:{...s.envFrom},
  }))};
}

function readRaw(text) {
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/,"")); }
  catch { throw new Error("Invalid profile: malformed JSON"); }
  normalizeProfile(raw);
  return raw;
}

// Splice just this top-level property in the already validated JSON. This
// keeps unrelated settings byte-for-byte, including numbers outside JS precision.
function writeMap(text, map) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = text.includes("\n") ? (text.match(/\n([ \t]+)"/)?.[1] ?? "  ") : "";
  const encoded = JSON.stringify(map,null,indent).replaceAll("\n",newline + indent);
  let depth = 0, foundKey = false, start, end;
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
    const word = token[0];
    if (word === "{" || word === "[") {
      if (foundKey) { start = token.index; end = undefined; foundKey = false; }
      depth++;
    } else if (word === "}" || word === "]") {
      depth--;
      if (depth === 1 && start !== undefined && end === undefined) end = token.index + 1;
    } else if (depth === 1) {
      foundKey = JSON.parse(word) === "mcpServers" && /^\s*:/.test(text.slice(token.index + word.length));
    }
  }
  if (start !== undefined) return text.slice(0,start) + encoded + text.slice(end);
  const opening = text.indexOf("{") + 1;
  const addition = (indent ? newline + indent : "") + '"mcpServers":' + (indent ? " " : "") + encoded + ",";
  return text.slice(0,opening) + addition + text.slice(opening);
}

function applyEdit(map, originalName, draft) {
  if (!record(draft) || typeof draft.name !== "string" || typeof draft.enabled !== "boolean" ||
      !Array.isArray(draft.args) || !record(draft.env) || !record(draft.envFrom) || !Number.isSafeInteger(draft.timeoutMs))
    throw new Error("Provide a complete MCP server configuration.");
  if (originalName !== undefined && (typeof originalName !== "string" || !Object.hasOwn(map,originalName)))
    throw new Error("The selected MCP server no longer exists. Reload the server list.");
  if (draft.name !== originalName && Object.hasOwn(map,draft.name)) throw new Error("An MCP server already uses that name.");
  const original = originalName === undefined ? undefined : map[originalName];
  const env = Object.fromEntries(Object.entries(draft.env).map(([key,value]) => {
    if (value !== null) return [key,value];
    if (!Object.hasOwn(original?.env ?? {},key)) throw new Error("Enter a value for the new environment variable.");
    return [key,original.env[key]];
  }));
  const entry = {command:draft.command, args:[...draft.args], disabled:!draft.enabled, timeoutMs:draft.timeoutMs,
    ...(original?.type && {type:original.type}), ...(Object.keys(env).length && {env}),
    ...(Object.keys(draft.envFrom).length && {envFrom:{...draft.envFrom}})};
  if (originalName !== undefined && draft.name !== originalName) delete map[originalName];
  Object.defineProperty(map,draft.name,{value:entry,enumerable:true,writable:true,configurable:true});
}

export function mcpProfileSettings(file, config) {
  let trusted = config.mcpServers ?? {};
  let observed = published.get(file);
  const read = () => fs.readFile(file,"utf8");

  async function edit(expected, change) {
    return withFileLock(file,"The MCP profile",async () => {
      const text = await read();
      const raw = readRaw(text);
      const map = raw.mcpServers ?? {};
      if (expected !== revision(file,map)) throw new Error("MCP settings changed. Reload the server list before saving.");
      change(map);
      normalizeProfile({...raw,mcpServers:map});
      await replaceProfile(file,text,writeMap(text,map));
      trusted = map;
      observed = revision(file,map);
      published.set(file,observed);
      return settings(file,map);
    });
  }

  async function forWorkspace(root, savedMap) {
    const rel = path.relative(root,file);
    const local = !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
    const latest = published.get(file);
    // Workspace tools can edit a workspace-local profile. Keep the
    // snapshot chosen by the user until a settings panel publishes a change.
    if (local && observed === latest) return {...config,mcpServers:trusted};
    const map = savedMap ?? readRaw(await read()).mcpServers ?? {};
    if (!local) return {...config,mcpServers:map};
    if (revision(file,map) === latest) trusted = map;
    observed = latest;
    return {...config,mcpServers:trusted};
  }

  return {
    actions:{
      async mcpSettings() { return settings(file,readRaw(await read()).mcpServers ?? {}); },
      async testMcpConnection({revision:expected,name,workspace,signal}) {
        if (typeof workspace !== "string" || !workspace) throw new Error("Choose a workspace before testing an MCP server.");
        const root = await fs.realpath(workspace);
        if (!(await fs.stat(root)).isDirectory()) throw new Error("Choose a workspace directory before testing an MCP server.");
        const map = readRaw(await read()).mcpServers ?? {};
        if (expected !== revision(file,map)) throw new Error("MCP settings changed. Reload the server list before testing.");
        if (typeof name !== "string" || !Object.hasOwn(map,name)) throw new Error("Choose a saved MCP server to test.");
        const effective = await forWorkspace(root,map);
        if (effective.mcpServers !== map && revision(file,effective.mcpServers) !== expected)
          throw new Error("Workspace MCP settings changed outside the panel. Review and save the server before testing.");
        return inspectMcpServer(map[name],root,signal);
      },
      saveMcpServer({revision,originalName,server}) { return edit(revision,map => applyEdit(map,originalName,server)); },
      setMcpServerEnabled({revision,name,enabled}) {
        return edit(revision,map => {
          if (typeof name !== "string" || !Object.hasOwn(map,name) || typeof enabled !== "boolean")
            throw new Error("Choose an existing server and an enabled state.");
          map[name].disabled = !enabled;
        });
      },
    },
    forWorkspace,
  };
}
