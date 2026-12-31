import assert from "node:assert/strict";
import {execFile, spawn} from "node:child_process";
import {once} from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import repair from "../../../tests/repair-fixture.cjs";
import conversation from "../../../tests/conversation-fixture.cjs";
import catalog from "../../../tests/scoped-edit-fixture.cjs";
import quality from "../../../tests/quality-fixture.cjs";
import restart from "../../../tests/restart-fixture.cjs";
import attachments from "../../../tests/attachment-fixture.cjs";

const exec = promisify(execFile);
const project = fileURLToPath(new URL("../../../", import.meta.url));
const windows = process.platform === "win32";
const usage = {prompt_tokens:1000, completion_tokens:100, prompt_tokens_details:{cached_tokens:250}};

function frame(delta, reason = null) {
  return "data: " + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + "\n\n";
}

function provider(requests, stream) {
  return http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    if (body.model==="unavailable" && Array.isArray(body.messages.at(-1)?.content)) {
      res.writeHead(503).end();return;
    }
    let completion;
    try { completion = await stream.reply?.(body) || attachments.reply(body) || restart.reply(body) || quality.reply(body) || catalog.reply(body) || conversation.reply(body) || repair.reply(body); }
    catch {
      res.writeHead(400, {"content-type": "application/json"});
      res.end(JSON.stringify({error: {message: "Unexpected repair tool trace."}}));
      return;
    }
    if (completion) {
      res.writeHead(200, {"content-type": "application/json"});
      res.end(JSON.stringify(completion));
      return;
    }
    const prompt = body.messages.filter(m => m.role === "user").at(-1)?.content;
    if (prompt==="Wait for the other conversation." && stream.hold) await stream.hold();
    if (prompt === "provider failure" || body.model === "unavailable") {
      res.writeHead(503,{"content-type":"application/json"});
      res.end(JSON.stringify({error:{message:"synthetic-private-diagnostic"}}));
      return;
    }
    if (prompt === "stream") {
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write(frame({content:"first "}));
      const finish = () => {
        stream.sentTail = true;
        res.end(frame({content:"second"},"stop") + "data: " + JSON.stringify({choices:[],usage}) + "\n\ndata: [DONE]\n\n");
      };
      // Handle a buffering regression without deadlocking the test.
      const timer = setTimeout(finish, 3000);
      stream.finish = () => { clearTimeout(timer); if (!stream.sentTail) finish(); };
      res.once("close",()=>clearTimeout(timer));
      return;
    }
    const last = body.messages.at(-1);
    let message = {role:"assistant",content:"fixture answer"}, reason = "stop";
    if (last.role === "tool") {
      message.content = last.content;
    } else if (prompt === "inspect ADO connections") {
      message = {role:"assistant",content:null,tool_calls:[{id:"fixture-ado",type:"function",
        function:{name:"ado_targets",arguments:JSON.stringify({action:"connections"})}}]};
      reason = "tool_calls";
    } else if (prompt === "review web search") {
      message = {role:"assistant",content:null,tool_calls:[{id:"fixture-web-search",type:"function",
        function:{name:"web_search",arguments:JSON.stringify({query:"fixture search terms"})}}]};
      reason = "tool_calls";
    } else if (prompt === "review read" || prompt === "review MCP") {
      const read = prompt === "review read";
      const args = read ? {path:"note.txt"} : {server:"local",tool:"echo",arguments:{message:"MCP fixture reply"}};
      message = {role:"assistant",content:null,tool_calls:[{id:"fixture-access",type:"function",
        function:{name:read ? "read_file" : "use_mcp_tool",arguments:JSON.stringify(args)}}]};
      reason = "tool_calls";
    } else if (prompt === "request edit" || prompt === "ignore disabled tools") {
      message = {role:"assistant",content:null,tool_calls:[{id:"fixture-edit",type:"function",
        function:{name:"write_file",arguments:JSON.stringify({path:"note.txt",content:"approved fixture content\n"})}}]};
      reason = "tool_calls";
    } else if (prompt === "resume") {
      message.content = "continued";
    }
    const metering = prompt === "resume" ? {...usage,cost:0.004,cost_currency:"EUR"} : usage;
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message,finish_reason:reason}],usage:metering}));
  });
}

async function stageArchive(directory, extracted) {
  const python = process.env.CODEFACTORY_TEST_PYTHON || (windows ? "py" : "python3");
  const prefix = windows && python === "py" ? ["-3"] : [];
  const archive = process.env.CODEFACTORY_TEST_CLI_ARCHIVE ? path.resolve(process.env.CODEFACTORY_TEST_CLI_ARCHIVE) : path.join(directory,"CLI.zip");
  if (!process.env.CODEFACTORY_TEST_CLI_ARCHIVE) {
    await exec(python,[...prefix,path.join(project,"scripts/package-cli.py"),"--output",archive]);
  }
  // Python's ZIP extractor discards POSIX modes. Restore the launcher's
  // archived execute bit exactly as a mode-preserving extractor would.
  await exec(python,[...prefix,"-c",[
    "import os, sys, zipfile",
    "from pathlib import Path",
    "with zipfile.ZipFile(sys.argv[1]) as z:",
    " assert z.testzip() is None",
    " mode = z.getinfo('codefactory').external_attr >> 16",
    " assert mode & 0o111",
    " z.extractall(sys.argv[2])",
    " if os.name != 'nt': (Path(sys.argv[2]) / 'codefactory').chmod(mode & 0o777)",
  ].join("\n"),archive,extracted]);
  return archive;
}

export async function setup(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-cli-"));
  const requests = [], stream = {};
  const server = provider(requests,stream);
  t.after(async () => {
    // A locked launcher can make removal fail on Windows. Close the listener
    // first so a cleanup error cannot leave the test worker running.
    if (server.listening) await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});
  });
  const extracted = path.join(tmp,"installed CLI"), bin = path.join(tmp,"bin"), profile = path.join(tmp,"fixture profile.json");
  const home = path.join(tmp,"isolated home");
  await Promise.all([extracted,bin,home].map(directory => fs.mkdir(directory)));
  const archive = await stageArchive(tmp,extracted);
  // Only Node and the launcher helper are available to children. There is no
  // GitHub CLI in their PATH and they receive no parent credentials or config.
  const node = path.join(bin,windows ? "node.exe" : "node");
  if (windows) {
    try { await fs.link(process.execPath,node); } catch { await fs.copyFile(process.execPath,node); }
  } else {
    await fs.symlink(process.execPath,node);
    const dirname = await fs.realpath("/usr/bin/dirname").catch(() => fs.realpath("/bin/dirname"));
    await fs.symlink(dirname,path.join(bin,"dirname"));
  }
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const pricing = {currency:"USD",inputPerMillion:2,cacheReadPerMillion:.5,outputPerMillion:5};
  await fs.writeFile(profile,JSON.stringify({
    version:1,connection:{baseURL:"http://127.0.0.1:" + server.address().port + "/v1",timeoutMs:8000},
    defaultProfile:"default",models:[{id:"standard",pricing},{id:"unavailable"}],
    profiles:[{id:"default",pool:["standard"],rules:[]},{id:"fallback",pool:["unavailable","standard"],rules:[]}],
    reporting:{githubRepository:"example/fixture-reports"}
  }));
  const env = {PATH:bin,HOME:home,USERPROFILE:home,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile,GH_CONFIG_DIR:home,
    TMPDIR:tmp,TMP:tmp,TEMP:tmp};
  for (const key of ["SystemRoot","SystemDrive","ComSpec","PATHEXT","WINDIR","LANG","LC_ALL"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  function run(args,{input = "",onStdout,cancelAtPrompt,chatLines,env:overrides,timeout=15000} = {}) {
    return new Promise((resolve,reject) => {
      const exe = windows ? process.env.ComSpec : path.join(extracted,"codefactory");
      const childArgs = windows ? ["/d","/c","codefactory.cmd",...args] : args;
      const child = spawn(exe,childArgs,{cwd:extracted,env:{...env,...overrides},stdio:["pipe","pipe","pipe"],windowsHide:true,timeout});
      let out = "", err = "", promptOffset = 0, line = 0;
      child.stdout.setEncoding("utf8").on("data",chunk => { out += chunk; onStdout?.(out); });
      child.stderr.setEncoding("utf8").on("data",chunk => {
        err += chunk;
        if (chatLines && line < chatLines.length) {
          const prompt = err.indexOf("> ",promptOffset);
          if (prompt >= 0) {
            promptOffset = prompt + 2;
            child.stdin.write(chatLines[line++] + "\n");
          }
        }
        if (cancelAtPrompt && err.includes(cancelAtPrompt)) {
          cancelAtPrompt = undefined;
          child.stdin.end("\x03");
        }
      });
      child.once("error",reject);
      child.once("close",(code,signal) => {
        if (child.killed) return reject(Error("Packaged CLI timed out after "+timeout+" ms ("+signal+")."));
        resolve({code,signal,out,err});
      });
      child.stdin.on("error",error => { if (error.code !== "EPIPE") reject(error); });
      if (!cancelAtPrompt && !chatLines) child.stdin.end(input);
    });
  }
  async function json(args,options) {
    const result = await run([...args,"--json"],options);
    assert.equal(result.code,0,result.err);
    assert.equal(result.out.trimEnd().split(/\r?\n/).length,1,"expected one JSON record on stdout");
    return JSON.parse(result.out);
  }
  async function fail(args,message,options) {
    const result = await run(args,options);
    assert.equal(result.code,1,result.out);
    assert.equal(result.out,"");
    assert.match(result.err,message);
    assert.doesNotMatch(result.err,/\n\s+at (?:file:|node:|\w+ \()/);
    return result;
  }
  async function workspace(label) {
    const dir = path.join(tmp,label);
    await fs.mkdir(dir);
    return dir;
  }
  return {run,json,fail,workspace,requests,stream,profile,home,extracted,archive,
    version:JSON.parse(await fs.readFile(path.join(extracted,"package.json"),"utf8")).version};
}
