const fs = require("node:fs");
const {createInterface} = require("node:readline");
const send = message => process.stdout.write(JSON.stringify({jsonrpc:"2.0", ...message}) + "\n");
const log = event => fs.appendFileSync(process.env.MCP_FIXTURE_LOG, event + "\n");
const mode = process.argv[2];

log("start");
let initialized = false;
createInterface({input:process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!method) return;
  log(method);
  if (method === "initialize") {
    send({id, result:{protocolVersion:params.protocolVersion, capabilities:mode === "no-tools" ? {} : {tools:{}}, serverInfo:{name:"fixture",version:"1"}}});
    return;
  }
  if (method === "notifications/initialized") { initialized = true; return; }
  if (!initialized) { send({id, error:{code:-32600, message:"Not initialized"}}); return; }
  if (method === "tools/list") {
    if (mode === "hang") return;
    if (mode === "empty") return send({id,result:{tools:[]}});
    if (mode === "repeat") return send({id,result:{tools:[],nextCursor:"again"}});
    if (mode === "many") return send({id,result:{tools:Array.from({length:257}, (_,i) => ({name:"tool_"+i,inputSchema:{}}))}});
    if (mode === "private") {
      const {MCP_LITERAL, MCP_REFERENCED} = process.env;
      if (params.cursor !== undefined && params.cursor !== MCP_LITERAL)
        return send({id,error:{code:-32602,message:"Invalid cursor " + MCP_LITERAL}});
      return send({id,result:{tools:[{name:"tool_" + (params.cursor ? MCP_REFERENCED : MCP_LITERAL),
        description:MCP_LITERAL + " / " + MCP_REFERENCED,inputSchema:{type:"object"}}],
        nextCursor:params.cursor ? undefined : MCP_LITERAL}});
    }
    const tool = {name:params.cursor ? "second" : "echo", description:params.cursor ? "Second <em>result</em>" : "Synthetic tool", inputSchema:{type:"object"}};
    send({id,result:{tools:[tool],nextCursor:params.cursor ? undefined : "page2"}});
    return;
  }
  if (params.name === "hang") return;
  if (params.name === "large") { send({id,result:{content:[{type:"text",text:"x".repeat(220000)}]}}); return; }
  if (params.name === "oversized") { process.stdout.write("x".repeat(1024 * 1024 + 1)); return; }
  send({id,result:{content:[{type:"text",text:params.arguments.message}], structuredContent:{
    explicit:process.env.MCP_FIXTURE_SECRET, inherited:process.env.MCP_FIXTURE_UNRELATED || "absent",
    ...(process.env.MCP_FIXTURE_SECRET && {[process.env.MCP_FIXTURE_SECRET]:1})
  }}});
});
