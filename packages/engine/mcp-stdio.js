import { killGroup, startProcess } from "./command.js";
import { productVersion } from "./reports.js";

const frameLimit = 1024 * 1024;
const versions = ["2025-11-25","2025-06-18","2025-03-26","2024-11-05"];

// Keep one JSON-RPC endpoint alive across discovery and tool calls in a turn.
export class McpStdio {
  constructor({executable, args, workspace, extraEnv, timeoutMs, signal}) {
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.child = startProcess(executable, args, workspace, {monitorOwner:true, pipeInput:true, extraEnv});
    this.child.stderr.resume();
    this.child.stdin.on("error", () => this.fail("MCP server closed its input."));
    this.child.on("error", () => this.fail("Could not start the configured MCP server."));
    this.closed = new Promise(resolve => this.child.once("close", resolve));
    if (process.platform !== "win32") this.child.once("exit", () => killGroup(this.child));
    this.child.once("close", () => {
      this.ended = true;
      this.fail("MCP server disconnected.");
      signal?.removeEventListener("abort", cancel);
    });
    const cancel = () => this.fail("MCP request cancelled.");
    signal?.addEventListener("abort", cancel, {once:true});
    let segments = [], length = 0;
    this.child.stdout.on("data", chunk => {
      let start = 0;
      while (start < chunk.length && !this.failure) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        length += end - start;
        if (length > frameLimit) return this.fail("MCP message exceeds 1 MiB.");
        segments.push(chunk.subarray(start, end));
        if (newline < 0) return;
        try { this.receive(JSON.parse(Buffer.concat(segments, length).toString("utf8"))); }
        catch { return this.fail("Invalid MCP JSON-RPC response."); }
        segments = [];
        length = 0;
        start = newline + 1;
      }
    });
  }

  fail(message) {
    if (this.failure) return;
    this.failure = new Error(message);
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(this.failure);
    }
    this.pending.clear();
    if (!this.ended) killGroup(this.child);
  }

  send(message) {
    if (this.failure) throw this.failure;
    const body = JSON.stringify({jsonrpc:"2.0", ...message}) + "\n";
    if (Buffer.byteLength(body) + this.child.stdin.writableLength > frameLimit) {
      this.fail("MCP request exceeds 1 MiB.");
      throw this.failure;
    }
    this.child.stdin.write(body);
  }

  receive(message) {
    if (message?.jsonrpc !== "2.0") throw new Error();
    if (typeof message.method === "string") {
      if (message.id !== undefined) {
        const reply = message.method === "ping" ? {result:{}} :
          {error:{code:-32601, message:"Unsupported client method"}};
        this.send({id:message.id, ...reply});
      }
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error || !Object.hasOwn(message, "result")) waiter.reject(new Error("MCP server rejected " + waiter.method + "."));
    else waiter.resolve(message.result);
  }

  request(method, params) {
    if (this.failure) throw this.failure;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail("MCP request timed out."), this.timeoutMs);
      this.pending.set(id, {resolve, reject, timer, method});
      try { this.send({id, method, params}); }
      catch { this.fail("Could not write to the MCP server."); }
    });
  }

  async initialize({requireTools=true} = {}) {
    const info = await this.request("initialize", {
      protocolVersion:versions[0], capabilities:{}, clientInfo:{name:"CodeFactory", version:productVersion}
    });
    if (!versions.includes(info?.protocolVersion)) throw new Error("Unsupported MCP protocol version.");
    if (!info.capabilities || typeof info.capabilities !== "object" || Array.isArray(info.capabilities))
      throw new Error("Invalid MCP capabilities.");
    const hasTools = Object.hasOwn(info.capabilities, "tools");
    if (hasTools && (!info.capabilities.tools || typeof info.capabilities.tools !== "object" || Array.isArray(info.capabilities.tools)))
      throw new Error("Invalid MCP tools capability.");
    if (requireTools && !hasTools) throw new Error("MCP server does not offer tools.");
    this.send({method:"notifications/initialized"});
    return hasTools;
  }

  async close() {
    if (this.ended) return;
    this.child.stdin.end();
    const timer = setTimeout(() => this.fail("MCP connection closed."), 500);
    try { await this.closed; } finally { clearTimeout(timer); }
  }
}
