import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import https from "node:https";
import tls from "node:tls";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { complete, retryOutputTokens } from "./transport.js";
import { safeTransportDiagnostics } from "./provider-details.js";

async function fixture(t, respond) {
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ url: req.url, headers: req.headers, payload: JSON.parse(Buffer.concat(chunks).toString()) });
    await respond(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", received };
}

const prompt = { model: "fixture-model", messages: [{ role: "user", content: "Hello" }] };
const packet = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const event = data => "data: " + JSON.stringify(data) + "\r\n\r\n";

test("continues after replaying a run_command rejected for malformed JSON", async t => {
  const id = "functions.run_command:53";
  const args = ' {"command": "powershell.exe", "args": ["-Command", "$t="$env:TEMP"; Write-Output $t"]} ';
  const failed = {role:"tool", tool_call_id:id, content:"Tool failed: Expected ',' or ']' after array element in JSON at position 57"};
  const messages = [...prompt.messages, {role:"assistant", toolCallModel:prompt.model, content:null,
    tool_calls:[{id, type:"function", function:{name:"run_command", arguments:args}}]}, failed];
  const {baseURL, received} = await fixture(t, res => {
    const history = received.at(-1).payload.messages;
    const call = history.at(-2).tool_calls[0];
    try { JSON.parse(call.function.arguments); }
    catch { res.writeHead(400).end(); return; }
    assert.equal(call.id, id);
    assert.deepEqual(history.at(-1), failed);
    res.end(JSON.stringify({choices:[{message:{content:"Recovered"}, finish_reason:"stop"}]}));
  });
  const tools = [{type:"function", function:{name:"run_command", parameters:{type:"object"}}}];
  const result = await complete({...prompt, messages, tools, connection:{baseURL, stream:false}});
  assert.equal(result.text, "Recovered");
  assert.equal(messages[1].tool_calls[0].function.arguments, args);
});

test("an explicit refusal is terminal even during a length cutoff or interrupted stream", async t => {
  const replies = [
    {content:null,refusal:"Declined."},
    {content:[{type:"refusal",refusal:"Declined."}]}
  ];
  const {baseURL} = await fixture(t,(res) => {
    const message = replies.shift();
    if (message) return res.end(JSON.stringify({choices:[{message,finish_reason:"length"}]}));
    res.setHeader("content-type","text/event-stream");
    res.end(event(packet({refusal:"Declined."})));
  });
  for (let i=0;i<2;i++) {
    const result = await complete({...prompt,connection:{baseURL,stream:false}});
    assert.equal(result.text,"Declined.");
    assert.equal(result.receivedRefusal,true);
    assert.equal(result.finishReason,"stop");
    assert.equal(result.providerFinishReason,"length");
  }
  await assert.rejects(complete({...prompt,connection:{baseURL,stream:true}}),
    error => error.receivedRefusal === true && !error.retryable && error.transportReason === "stream_ended");
});

test("structured upstream auth and policy rejections override retryable proxy statuses", async t => {
  for (const [code,flag] of [["invalid_api_key","credentialRejected"],["content_policy_violation","receivedRefusal"]]) {
    const body = {error:{status:503,code,message:"Maximum context length exceeded"}};
    for (const httpStatus of [503,200]) {
      const {baseURL} = await fixture(t,res => {
        res.writeHead(httpStatus,{"content-type":"application/json"});
        res.end(JSON.stringify(body));
      });
      await assert.rejects(complete({...prompt,connection:{baseURL,stream:false}}), error =>
        error[flag] === true && !error.retryable && !error.contextOverflow && error.providerDetails.code === code);
    }
  }
});

test("the recovery allowance uses measured output and respects the selected model's remaining capacity", () => {
  const usage = {inputTokens:120000, outputTokens:4096};
  assert.equal(retryOutputTokens({contextWindow:1000000}, usage, 121000), 8192);
  assert.equal(retryOutputTokens({maxOutputTokens:6000}, usage, 121000), 6000);
  assert.equal(retryOutputTokens({contextWindow:126000}, usage, 121000), 5000);
  assert.equal(retryOutputTokens({contextWindow:125000}, usage, 110000), 5000);
  assert.equal(retryOutputTokens({contextWindow:125000}, usage, 110070, 110000), 4930);
  assert.equal(retryOutputTokens({}, {outputTokens:32000}, 50000), 40192);
  for (const limit of [1000, 4096]) assert.equal(retryOutputTokens({maxOutputTokens:limit}, usage, 121000), limit);
  assert.equal(retryOutputTokens({contextWindow:122000}, usage, 121000), 1000);
  assert.equal(retryOutputTokens({contextWindow:121000}, usage, 121000), undefined);
  for (const outputTokens of [0, undefined, -1, 0.5, Infinity]) {
    assert.equal(retryOutputTokens({}, {outputTokens}, 10000), undefined);
  }
  assert.equal(retryOutputTokens({}, usage, NaN), undefined);
});

test("only an explicit retry allowance reaches the Chat Completions body", async t => {
  const {baseURL,received} = await fixture(t, res => res.end(JSON.stringify({choices:[{message:{content:"ok"}}]})));
  const request = {...prompt,connection:{baseURL,stream:false}};
  await complete(request);
  await complete({...request,outputTokenLimit:8192});
  assert.equal(Object.hasOwn(received[0].payload, "max_completion_tokens"), false);
  assert.equal(received[1].payload.max_completion_tokens, 8192);
  assert.equal(Object.hasOwn(received[1].payload, "max_tokens"), false);
  for (const outputTokenLimit of [0, -1, 3.5, "8192", Infinity]) {
    await assert.rejects(complete({...request,outputTokenLimit}), /Invalid completion token limit/);
  }
  assert.equal(received.length, 2);
});

test("empty output-limit completions expose their actual HTTP status in both formats", async t => {
  let stream;
  const usage = {completion_tokens:4096};
  const {baseURL} = await fixture(t, res => {
    res.statusCode = 201;
    if (stream) {
      res.setHeader("content-type","text/event-stream");
      res.end(event(packet({reasoning_content:"hidden"}, "max_tokens")) + event({choices:[],usage}) + "data: [DONE]\n\n");
    } else res.end(JSON.stringify({choices:[{message:{content:""},finish_reason:"length"}],usage}));
  });
  for (stream of [false,true]) {
    const result = await complete({...prompt,connection:{baseURL,stream},outputTokenLimit:8192});
    assert.equal(result.text, "");
    assert.equal(result.finishReason, "length");
    assert.equal(result.responseHttpStatus, 201);
    assert.equal(result.requestedOutputTokens, 8192);
    assert.equal(result.observedOutputTokens, 4096);
  }
});

test("imported output-limit diagnostics accept only whole token counts", () => {
  assert.deepEqual(safeTransportDiagnostics({requestedOutputTokens:8192,observedOutputTokens:0}),
    {requestedOutputTokens:8192,observedOutputTokens:0});
  for (const count of ["private text", -1, 0.1, Infinity, Number.MAX_SAFE_INTEGER+1]) {
    assert.deepEqual(safeTransportDiagnostics({requestedOutputTokens:count,observedOutputTokens:count}), {});
  }
  assert.deepEqual(safeTransportDiagnostics({requestedOutputTokens:0}), {});
});

test("JSON and streamed replies expose only the answer after a leading reasoning block", async t => {
  let content, stream;
  const {baseURL} = await fixture(t, res => {
    if (stream) {
      res.setHeader("content-type","text/event-stream");
      const chunks=stream==="whole" ? [content] : [...content];
      res.end(chunks.map(text => event(packet({content:text}))).join("") + "data: [DONE]\n\n");
    } else res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  for (stream of [false,true,"whole"]) {
    for (const [source,expected] of [
      [" \n<THINK>internal</THINK>\r\n<thinking>more</thinking>\nDone.","Done."],
      ["<thinking>İstanbul and İzmir</THINKING>const total = 42;","const total = 42;"],
      ["<think>unfinished",""], ["<","<"], ["  indented","  indented"],
      ["Example: <think>x</think>","Example: <think>x</think>"],
      ["```xml\n<think>literal</think>\n```","```xml\n<think>literal</think>\n```"],
    ]) {
      content=source;
      const chunks=[];
      const result=await complete({...prompt,connection:{baseURL,stream:Boolean(stream)},onText:text=>chunks.push(text)});
      assert.equal(chunks.join(""),expected);
      assert.equal(result.text,expected);
    }
  }
});

test("streams split UTF-8, mixed newlines and interleaved function calls by index", async t => {
  const reply = ": heartbeat\r\n\r\nevent: message\r\n" +
    event(packet({ content: "hi 🌲" })) +
    event(packet({ tool_calls: [
      { index: 1, id: "c2", type: "function", function: { name: "se", arguments: '{"q":' } },
      { index: 0, id: "c", type: "function", function: { name: "fi", arguments: "{" } }
    ] })) +
    event(packet({ tool_calls: [
      { index: 0, id: "1", function: { name: "rst", arguments: "}" } },
      { index: 1, function: { name: "cond", arguments: "1}" } }
    ] })) +
    // Both data lines are part of the same event. This uses bare CR framing.
    'data: {"choices":[\rdata: {"delta":{"content":[{"type":"text","text":"!"}]},"finish_reason":"tool_calls"}]}\r\r' +
    'data: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]';
  const tools = [{ type: "function", function: { name: "first", parameters: { type: "object" } } }];
  const { baseURL, received } = await fixture(t, async res => {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    const bytes = Buffer.from(reply);
    const split = bytes.indexOf(Buffer.from("🌲")) + 2;
    res.write(bytes.subarray(0, split));
    await tick();
    for (let i = split; i < bytes.length; i += 13) {
      res.write(bytes.subarray(i, i + 13));
      await tick();
    }
    res.end();
  });
  const pieces = [];
  const output = await complete({ ...prompt, connection: { baseURL }, tools,
    onText:(text,pendingToolDecision) => pieces.push({text,pendingToolDecision}) });
  assert.deepEqual(pieces, [{text:"hi 🌲",pendingToolDecision:true},{text:"!",pendingToolDecision:true}]);
  assert.deepEqual(output, {
    text: "hi 🌲!", toolCalls: [
      { id: "c1", name: "first", arguments: "{}" },
      { id: "c2", name: "second", arguments: '{"q":1}' }
    ], finishReason: "tool_calls", providerFinishReason:"tool_calls", usage: { totalTokens: 12 }
  });
  assert.equal(received[0].url, "/v1/chat/completions");
  assert.deepEqual(received[0].payload, { ...prompt, stream: true, tools, stream_options: { include_usage: true } });
  assert.equal(received[0].headers.authorization, undefined);
});

test("cache markers preserve multimodal input and leave one-off payloads reusable by other models", async t => {
  const { baseURL, received } = await fixture(t, res => res.end(JSON.stringify({choices:[{message:{content:"ok"}}]})));
  const image = {type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}};
  const messages = [{role:"system",content:"instructions"},
    {role:"user",content:[{type:"text",text:"describe"},image]}];
  const request = { ...prompt, connection:{baseURL,stream:false}, messages };
  await complete({...request,promptCache:"content-blocks"});
  await complete({...request,promptCache:"content-blocks",cacheHistory:false});
  await complete(request);
  const marker = {type:"ephemeral"};
  assert.deepEqual(received[0].payload.messages[1].content,[{type:"text",text:"describe",cache_control:marker},image]);
  assert.deepEqual(received[1].payload.messages[0].content,[{type:"text",text:"instructions",cache_control:marker}]);
  assert.deepEqual(received[1].payload.messages[1].content,messages[1].content);
  assert.deepEqual(received[2].payload.messages,messages);
  assert.equal(JSON.stringify(messages).includes("cache_control"),false);
});

test("foreign tool ID mappings respect parallel calls, reused IDs and native ID collisions", async t => {
  const {baseURL,received} = await fixture(t, res => res.end(JSON.stringify({choices:[{message:{content:"ok"}}]})));
  const call = id => ({id,type:"function",function:{name:"lookup",arguments:"{}"}});
  const batch = (...ids) => ({role:"assistant",content:null,toolCallModel:"first",tool_calls:ids.map(call)});
  const result = id => ({role:"tool",tool_call_id:id,content:"result"});
  const long = "x".repeat(65), foreign = "functions.lookup:0";
  const messages = [batch(foreign, long),result(long),result(foreign),batch(foreign,"cf_call_1"),result(foreign),result("cf_call_1")];
  const original = structuredClone(messages);
  const tools = [{type:"function",function:{name:"lookup",parameters:{type:"object"}}}];
  const request = {connection:{baseURL,stream:false},messages,tools};
  await complete({...request,model:"second",promptCache:"content-blocks"});
  await complete({...request,model:"first"});
  assert.deepEqual(messages,original);
  const wire = received[0].payload.messages;
  const ids = [...wire[0].tool_calls,...wire[3].tool_calls].map(c=>c.id);
  assert.ok(ids.every(id => /^[A-Za-z0-9_-]{1,64}$/.test(id)));
  assert.equal(new Set(ids).size,4);
  assert.equal(ids[3],"cf_call_1");
  assert.deepEqual(wire.filter(m => m.role==="tool").map(m=>m.tool_call_id),[ids[1],ids[0],ids[2],ids[3]]);
  assert.deepEqual(received[1].payload.messages.map(m=>m.tool_calls?.map(c=>c.id) ?? m.tool_call_id),
    [[foreign,long],long,foreign,[foreign,"cf_call_1"],foreign,"cf_call_1"]);
  for (const {payload} of received) assert.ok(payload.messages.every(m=>!Object.hasOwn(m,"toolCallModel")));
});

test("tool-disabled follow-ups preserve prior tool work as assistant history and the current user question", async t => {
  const {baseURL,received} = await fixture(t, res => res.end(JSON.stringify({choices:[{message:{content:"ok"}}]})));
  const lookup = file => ({id:"call-"+file,type:"function",function:{name:"lookup",arguments:JSON.stringify({file})}});
  const messages = [
    {role:"user",content:"Compare the files."},
    {role:"assistant",content:"Reading both files.",toolCallModel:"first",tool_calls:[lookup("one.txt"),lookup("two.txt")]},
    {role:"tool",tool_call_id:"call-one.txt",content:"Result from the first file"},
    {role:"tool",tool_call_id:"call-two.txt",content:"Result from the second file"},
    {role:"assistant",content:"The files differ."},
    {role:"user",content:"Which file mentioned the schedule?"},
  ];
  const original = structuredClone(messages);
  await complete({...prompt,connection:{baseURL,stream:false},messages,tools:[],promptCache:"content-blocks"});
  const {payload} = received[0];
  assert.equal(payload.tools,undefined);
  assert.deepEqual(messages,original);
  assert.ok(payload.messages.every(m=>!m.tool_calls && !m.tool_call_id && !m.toolCallModel));
  assert.deepEqual(payload.messages.map(m=>m.role),["user","assistant","user"]);
  const text = message => typeof message.content==="string" ? message.content : message.content.map(part=>part.text).join("\n");
  assert.equal(text(payload.messages[0]),messages[0].content);
  assert.equal(text(payload.messages.at(-1)),messages.at(-1).content);
  assert.deepEqual(payload.messages.at(-1).content.at(-1).cache_control,{type:"ephemeral"});
  const record=text(payload.messages[1]);
  for (const fragment of ["Reading both files.","lookup","one.txt","two.txt","Result from the first file","Result from the second file","The files differ."])
    assert.ok(record.includes(fragment),fragment);
});

test("transport failure diagnostics distinguish statusless gateway, protocol, and connection failures", async t => {
  const request = {...prompt,connection:{baseURL:"http://localhost",stream:true}};
  const sse = body => new Response(body,{headers:{"content-type":"text/event-stream"}});
  const visible = event(packet({content:"public prefix"}));
  const privateError = "private gateway response";
  let respond;
  t.mock.method(globalThis,"fetch",(_url,options)=>respond(options));
  const cases = [
    ["provider_error", () => sse(event({error:{message:privateError}})), false, 200],
    ["provider_error", () => sse(event({error:{code:400,message:privateError}})), false, 200, 400],
    ["http_error", () => Response.json({error:{message:privateError}},{status:503}), false, 503, 503],
    ["invalid_json", () => sse("data: "+privateError+"\n\n"), false, 200],
    ["invalid_response", () => Response.json({message:privateError}), false, 200],
    ["stream_ended", () => sse(visible), true, 200],
    ["stream_ended", () => sse(event(packet({reasoning_content:privateError}))), false, 200],
    ["connection_failed", () => { throw Error(privateError); }, false],
    ["tls_error", () => { throw Object.assign(Error(privateError),{code:"CERT_HAS_EXPIRED"}); }, false],
  ];
  for (const [reason,mock,emitted,responseStatus,upstreamStatus] of cases) {
    respond = mock;
    await assert.rejects(complete({...request,onText(){}}), error => {
      assert.equal(error.transportReason,reason);
      assert.equal(error.responseHttpStatus,responseStatus);
      assert.equal(error.status,upstreamStatus);
      assert.equal(error.visibleTextEmitted,emitted);
      assert.doesNotMatch(JSON.stringify(error)+error.message,/private gateway/);
      return true;
    });
  }
  respond = () => sse(visible+event(packet({tool_calls:[{index:0,id:"call",function:{name:"unexpected"}}]})));
  await assert.rejects(complete({...request,onText(){}}),{transportReason:"stream_ended",receivedToolCalls:true,visibleTextEmitted:true});
  respond = () => sse(visible);
  await assert.rejects(complete({...request,onText(){throw Error(privateError);}}),{transportReason:"response_callback"});

  respond = () => sse(new ReadableStream({pull(controller){controller.error(Error(privateError));}}));
  await assert.rejects(complete(request),{transportReason:"connection_lost",responseHttpStatus:200});
  respond = () => new Promise((_resolve,reject) => setTimeout(()=>reject(Error(privateError)),30));
  await assert.rejects(complete({...request,connection:{...request.connection,timeoutMs:5}}),{transportReason:"timeout",visibleTextEmitted:false});
});

test("uses a runtime credential and supports JSON, custom request paths and full endpoint URLs", async t => {
  const keyName = "CODEFACTORY_TRANSPORT_TEST_KEY";
  const prior = process.env[keyName];
  process.env[keyName] = "transport-fixture-only";
  t.after(() => { if (prior === undefined) delete process.env[keyName]; else process.env[keyName] = prior; });
  const { baseURL, received } = await fixture(t, res => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "yes" }] }, finish_reason: "stop" }] }));
  });
  const c = { baseURL, stream: false, headers: { "X-Tenant": "fixture" }, apiKeyEnv: keyName, chatPath: "custom/replies", authHeader: "X-Fixture-Key", authScheme: "" };
  assert.deepEqual(await complete({ ...prompt, connection: c }), { text: "yes", toolCalls: [], finishReason: "stop", providerFinishReason:"stop" });
  assert.equal(received[0].url, "/v1/custom/replies");
  assert.equal(received[0].headers["x-fixture-key"], "transport-fixture-only");
  assert.equal(received[0].headers["x-tenant"], "fixture");
  assert.equal(received[0].payload.stream, false);
  assert.equal(received[0].payload.stream_options, undefined);
  await complete({ ...prompt, connection: { baseURL: baseURL + "/chat/completions/", chatPath: "chat/completions", apiKeyEnv: keyName } });
  assert.equal(received[1].url, "/v1/chat/completions");
  assert.equal(received[1].headers.authorization, "Bearer transport-fixture-only");
});

test("delivers provider refusal text in JSON replies and streamed deltas", async t => {
  const refusal = "I can’t complete this request.";
  let format;
  const { baseURL } = await fixture(t, res => {
    if (format === "stream") {
      res.setHeader("content-type", "text/event-stream");
      res.end(event(packet({ refusal: "I can’t " })) +
        event(packet({ refusal: "complete this request." }, "stop")) + "data: [DONE]\n\n");
    } else {
      res.setHeader("content-type", "application/json");
      const message = format === "parts" ? { content: [{ type: "refusal", refusal }] } : { content: null, refusal };
      res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
    }
  });
  for (format of ["json", "parts", "stream"]) {
    const streaming = format === "stream";
    const pieces = [];
    const output = await complete({ ...prompt, connection: { baseURL, stream: streaming }, onText: text => pieces.push(text) });
    assert.equal(output.text, refusal);
    assert.deepEqual(pieces, streaming ? ["I can’t ", "complete this request."] : [refusal]);
  }
});

test("gateway stop labels are retained when mapped to completion behavior", async t => {
  let reason;
  const {baseURL} = await fixture(t, res => res.end(JSON.stringify({choices:[{message:{content:"Part"},finish_reason:reason}]})));
  for (const [label, expected] of [["max_tokens","length"], ["end_turn","stop"], ["stop_sequence","stop"]]) {
    reason = label;
    const answer = await complete({...prompt,connection:{baseURL,stream:false}});
    assert.equal(answer.finishReason,expected);
    assert.equal(answer.providerFinishReason,label);
  }
});

test("rejects unresolved credential references and cross-origin override paths before sending", async () => {
  for (const connection of [
    { baseURL: "http://127.0.0.1:1", apiKeyEnv: "CODEFACTORY_TRANSPORT_NEVER_CONFIGURED_FIXTURE" },
    { baseURL: "http://127.0.0.1:1", chatPath: "https://different.invalid/private" },
    { baseURL: "http://user:fixture-secret@127.0.0.1:1" }
  ]) {
    await assert.rejects(complete({ ...prompt, connection }), e => e.requestStarted === false && e.retryable === false && !e.message.includes("fixture-secret"));
  }
});

test("classifies provider statuses without including response bodies, headers or URLs", async t => {
  let code = 401;
  const { baseURL } = await fixture(t, res => { res.writeHead(code); res.end("private-fixture-body"); });
  for (const [status, retryable] of [[401, false], [403, false], [400, false], [429, true], [503, true]]) {
    code = status;
    await assert.rejects(complete({ ...prompt, connection: { baseURL } }), e => {
      assert.equal(e.status, status);
      assert.equal(e.requestStarted, true);
      assert.equal(e.retryable, retryable);
      assert.doesNotMatch(e.message, /private-fixture-body|127\.0\.0\.1/);
      return true;
    });
  }
});

test("an early stream end can fall back before text delivery and cannot replay a visible prefix", async t => {
  const { baseURL } = await fixture(t, res => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(event(packet({ content: "partial" })));
  });
  const request = { ...prompt, connection: { baseURL } };
  await assert.rejects(complete(request), e => e.retryable === true);
  const pieces = [];
  await assert.rejects(complete({ ...request, onText: x => pieces.push(x) }), e => e.retryable === false);
  assert.deepEqual(pieces, ["partial"]);
});

test("streamed model progress extends the timeout past the original deadline", {concurrency:true}, async t => {
  const cases = [
    ["visible text", {content:"v"}],
    ["refusal text", {refusal:"r"}],
    ["reasoning text", {reasoning_content:"internal"}],
    ["native tool arguments", {tool_calls:[{function:{arguments:" "}}]}],
  ];
  await Promise.all(cases.map(([label,delta]) => t.test(label, async t => {
    const {baseURL} = await fixture(t, res => {
      res.writeHead(200, {"content-type":"text/event-stream"});
      if (delta.tool_calls) res.write(event(packet({tool_calls:[{id:"lookup",function:{name:"lookup",arguments:"{}"}}]})));
      res.write(event(packet(delta)));
      let count = 0;
      const interval = setInterval(() => {
        res.write(event(packet(delta)));
        if (++count === 10) res.end(event(packet({content:"done"}, delta.tool_calls ? "tool_calls" : "stop")) + "data: [DONE]\n\n");
      }, 120);
      res.once("close", () => clearInterval(interval));
    });
    let text = "";
    const result = await complete({...prompt, connection:{baseURL,timeoutMs:800}, onText:chunk => { text += chunk; }});
    assert.equal(result.text, (delta.content ?? delta.refusal ?? "").repeat(11) + "done");
    assert.equal(text, result.text);
    if (delta.tool_calls) assert.equal(result.toolCalls[0].arguments, "{}" + " ".repeat(11));
  })));
});

test("heartbeats, usage-only packets and empty deltas do not keep a stalled answer alive", async t => {
  const {baseURL} = await fixture(t, res => {
    res.writeHead(200, {"content-type":"text/event-stream"});
    res.write(event(packet({content:"started"})));
    const noise = ": heartbeat\n\n" + event({choices:[],usage:{completion_tokens:1}}) +
      event(packet({role:"assistant",content:"",reasoning_content:"",tool_calls:[]}));
    let count = 0;
    const interval = setInterval(() => {
      res.write(noise);
      if (++count === 20) res.end(event(packet({content:"late"}, "stop")));
    }, 40);
    res.once("close", () => clearInterval(interval));
  });
  const chunks = [];
  await assert.rejects(complete({...prompt, connection:{baseURL,timeoutMs:300}, onText:chunk => chunks.push(chunk)}),
    {name:"ProviderError", transportReason:"timeout", retryable:false, visibleTextEmitted:true});
  assert.deepEqual(chunks, ["started"]);
});

test("user cancellation after streamed progress remains distinct from idle expiry", async t => {
  const {baseURL} = await fixture(t, res => {
    res.writeHead(200, {"content-type":"text/event-stream"});
    res.write(event(packet({content:"started"})));
  });
  const controller = new AbortController();
  await assert.rejects(complete({...prompt, connection:{baseURL,timeoutMs:5000}, signal:controller.signal,
    onText:() => controller.abort()}), {name:"AbortError", requestStarted:true, visibleTextEmitted:true});
});

test("a trickling JSON completion retains its absolute deadline", async t => {
  const {baseURL} = await fixture(t, res => {
    res.writeHead(200, {"content-type":"application/json"});
    res.write('{"choices":[{"message":{"content":"');
    let count = 0;
    const interval = setInterval(() => {
      res.write("x");
      if (++count === 20) res.end('"},"finish_reason":"stop"}]}');
    }, 40);
    res.once("close", () => clearInterval(interval));
  });
  await assert.rejects(complete({...prompt, connection:{baseURL,stream:false,timeoutMs:300}}),
    {name:"ProviderError", transportReason:"timeout", visibleTextEmitted:false});
});

test("distinguishes user cancellation from a provider timeout", async t => {
  const { baseURL } = await fixture(t, () => {});
  const stop = new AbortController();
  stop.abort(new Error("private-cancel-reason"));
  await assert.rejects(complete({ ...prompt, connection: { baseURL }, signal: stop.signal }),
    e => e.name === "AbortError" && !e.requestStarted && !e.retryable && !e.message.includes("private-cancel-reason"));
  await assert.rejects(complete({ ...prompt, connection: { baseURL, timeoutMs: 25 } }), e => e.retryable && /timed out/.test(e.message));
});

test("a dropped SSE trailer preserves completed choices, metering and explicit failures", async t => {
  const tool = {id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"note.txt"}'}};
  let response, body;
  const {baseURL} = await fixture(t,res => {
    response = res;
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.write(body);
  });
  for (const [reason,withTool,errorReason] of [
    ["stop",false], ["tool_calls",true], [null,true,"connection_lost"], ["length",true,"tool_output_truncated"],
    ["tool_calls",true,"provider_error"], ["tool_calls",true,"cancelled"],
  ]) {
    const controller = new AbortController();
    const delta = {content:"Observed.",...(withTool && {tool_calls:[tool]})};
    body = event(packet(delta,reason)) + event({choices:[],usage:{total_tokens:12}});
    if (errorReason === "provider_error") body += event({error:{code:"rate_limit_exceeded"}});
    const chunks = [];
    const reply = complete({...prompt,connection:{baseURL},signal:controller.signal,onText(text) {
      chunks.push(text);
      // The client has received the terminal packet: drop the connection at
      // this boundary without relying on a delay or sending the [DONE] marker.
      if (errorReason === "cancelled") controller.abort();
      response.destroy();
    }});
    if (errorReason) {
      await assert.rejects(reply,errorReason === "cancelled" ? {name:"AbortError"} : {transportReason:errorReason});
    } else {
      assert.deepEqual(await reply,{text:"Observed.",finishReason:reason,providerFinishReason:reason,
        toolCalls:withTool ? [{id:tool.id,...tool.function}] : [],usage:{totalTokens:12}});
    }
    assert.deepEqual(chunks,["Observed."]);
  }
});

test("recognizes in-stream errors and refuses incomplete or unsupported tool requests", async t => {
  let data;
  const { baseURL } = await fixture(t, res => {
    res.writeHead(200, { "content-type": "text/event-stream" }); res.end(event(data) + "data: [DONE]\n\n");
  });
  data = { error: { code: "rate_limit_exceeded", message: "private-fixture-message" } };
  await assert.rejects(complete({ ...prompt, connection: { baseURL } }), e => e.retryable && !e.message.includes("private-fixture-message"));
  for (const bad of [
    packet({ tool_calls: [{ index: 0, type: "custom" }] }),
    packet({ tool_calls: [{ index: 0, function: { name: "no_id" } }] }),
    packet({ tool_calls: [{ index: 0, id: "x", function: { name: "blocked", arguments: "{" } }] }, "content_filter"),
    packet({ tool_calls: [{ index: 0, id: "x", function: { arguments: 7 } }] }, "length"),
    packet({ tool_calls: [{ id: "x", function: "invalid" }] }, "length"),
    packet({ tool_calls: [null] }, "length"),
    packet({ tool_calls: [{}] }, "length")
  ]) {
    data = bad;
    await assert.rejects(complete({ ...prompt, connection: { baseURL } }), e =>
      e.transportReason === "invalid_response" && !e.retryable && /tool call/.test(e.message));
  }
});

test("a native output limit discards the whole unexecuted tool batch and retains the call diagnostics", async t => {
  const calls = [
    {index:0,id:"first",type:"function",function:{name:"write_file",arguments:'{"path":"private-fixture"}'}},
    {index:1,id:"second",type:"function",function:{name:"read_file",arguments:'{"path":'}},
  ];
  const usage = {prompt_tokens:120, completion_tokens:4096};
  const tools = ["write_file","read_file"].map(name => ({type:"function",function:{name,parameters:{type:"object"}}}));
  let stream, reason, content;
  const {baseURL} = await fixture(t, res => {
    if (stream) {
      res.writeHead(200, {"content-type":"text/event-stream"});
      res.end(event(packet({content,tool_calls:calls})) + event(packet({},reason)) +
        event({choices:[],usage}) + "data: [DONE]\n\n");
    } else {
      res.end(JSON.stringify({choices:[{message:{content,tool_calls:calls},finish_reason:reason}],usage}));
    }
  });
  for (stream of [false,true]) {
    for (reason of ["length","max_tokens"]) {
      for (content of [null,"I will look."]) {
        const seen = [];
        await assert.rejects(complete({...prompt,tools,connection:{baseURL,stream},onText:text=>seen.push(text)}), e => {
          assert.equal(e.transportReason,"tool_output_truncated");
          assert.equal(e.providerFinishReason,reason);
          assert.equal(e.receivedToolCalls,true);
          assert.equal(e.requestStarted,true);
          assert.equal(e.responseHttpStatus,200);
          assert.deepEqual(e.usage,{inputTokens:120,outputTokens:4096});
          assert.equal(e.visibleTextEmitted,Boolean(content));
          assert.equal(e.retryable,!content);
          assert.equal(e.toolCalls,undefined);
          assert.doesNotMatch(e.message,/private-fixture/);
          return true;
        });
        assert.equal(seen.join(""),content ?? "");
      }
    }
  }
  content = null;
  await assert.rejects(complete({...prompt,connection:{baseURL,stream}}), e =>
    e.receivedToolCalls && e.transportReason === "tool_output_truncated" && !e.retryable);
});

test("HTTP and in-band validation errors retain the rejected field and constraint without copying request data", async t => {
  let mode;
  const failure = {error:{type:"invalid_request_error", metadata:{raw:"private provider payload"},
    error:{code:"invalid_value", message:"messages[2].content[1].tool_use.id: String should match pattern. Input: private echoed value."}}};
  const {baseURL} = await fixture(t, res => {
    res.writeHead(mode === "http" ? 400 : 200, {"content-type":mode === "stream" ? "text/event-stream" : "application/json"});
    res.end(mode === "stream" ? event(failure) : JSON.stringify(failure));
  });
  for (mode of ["http", "json", "stream"]) {
    await assert.rejects(complete({...prompt, connection:{baseURL}}), error => {
      assert.deepEqual(error.providerDetails, {type:"invalid_request_error", code:"invalid_value",
        param:"messages.2.content.1.tool_use.id", reason:"The tool call ID does not match the provider's required format."});
      assert.equal(error.retryable, false);
      assert.doesNotMatch(JSON.stringify(error) + error.message, /private|Input:/);
      return true;
    });
  }
});

test("Bedrock's gateway rejection identifies the tool use field and the allowed ID characters", async t => {
  const message = "aws-bedrock error: The model returned the following errors: messages.1.content.0.tool_use.id: String should match pattern '^[a-zA-Z0-9_-]+$'";
  const {baseURL} = await fixture(t, res => {
    res.writeHead(400, {"content-type":"application/json"});
    res.end(JSON.stringify({status:"failure", message, error:{message, type:"APIError", code:"400"},
      error_origin_level:"api_error", provider:"aws-bedrock"}));
  });
  await assert.rejects(complete({...prompt, connection:{baseURL}}), error => {
    assert.deepEqual(error.providerDetails, {type:"APIError", code:"400", param:"messages.1.content.0.tool_use.id",
      reason:"The tool call ID must contain only letters, digits, underscores or hyphens."});
    return true;
  });
});

test("plain text and top-level gateway details pass through the same bounded diagnostic filter", async t => {
  const detail = "messages[2].tool_calls[0].id: String should match pattern. Input: private value.";
  let contentType, body;
  const {baseURL} = await fixture(t, res => {
    res.writeHead(400, {"content-type":contentType});
    res.end(body);
  });
  const constraint = {param:"messages.2.tool_calls.0.id", reason:"The tool call ID does not match the provider's required format."};
  for (const [mime, response, expected] of [
    ["text/plain; charset=UTF-8", detail, constraint],
    ["application/json", JSON.stringify({detail, error:{type:"APIError"}}), {...constraint, type:"APIError"}],
    ["text/plain", "private value", undefined],
    ["text/plain", detail + "x".repeat(65536), undefined],
    ["text/html", detail, undefined],
  ]) {
    contentType = mime;
    body = response;
    await assert.rejects(complete({...prompt, connection:{baseURL}}), error => {
      assert.deepEqual(error.providerDetails, expected);
      assert.doesNotMatch(JSON.stringify(error) + error.message, /private value/);
      return true;
    });
  }
});

test("unrecognized or oversized error details never copy private fields into failures", async t => {
  let failure;
  const {baseURL} = await fixture(t, res => {
    res.writeHead(400, {"content-type":"application/json"});
    res.end(JSON.stringify({error:failure}));
  });
  for (failure of [
    {code:"private_code", type:"private_type", param:"tools[1].private_field", message:"private message"},
    {code:"invalid_value", message:"x".repeat(65536)},
  ]) {
    await assert.rejects(complete({...prompt, connection:{baseURL}}), error => {
      assert.equal(error.providerDetails, undefined);
      assert.equal(error.status, 400);
      return true;
    });
  }
});

test("forwards only permitted model options and keeps the selected request and credentials intact", async t => {
  const { baseURL, received } = await fixture(t, res => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }));
  });
  const options = {
    reasoning_effort: "high", chat_template_kwargs: { enable_thinking: false, other: "ignored" },
    model: "different", messages: [], tools: [{ type: "custom" }], stream: false,
    headers: { Authorization: "synthetic-override" }, apiKeyEnv: "SHOULD_NEVER_BE_READ"
  };
  await complete({ ...prompt, connection: { baseURL }, options });
  assert.deepEqual(received[0].payload, {
    ...prompt, stream: true, stream_options: { include_usage: true }, reasoning_effort: "high", chat_template_kwargs: { enable_thinking: false }
  });
  assert.equal(received[0].headers.authorization, undefined);
  for (const invalid of [{ reasoning_effort: 7 }, { reasoning_effort: "high\r\n" }, { chat_template_kwargs: { enable_thinking: "yes" } }]) {
    await assert.rejects(complete({ ...prompt, connection: { baseURL }, options: invalid }), e => !e.retryable);
  }
  assert.equal(received.length, 1);
});

test("provider HTTPS verifies against the combined CA stores and preserves compressed streams without contacting a server",
  { skip: typeof tls.getCACertificates !== "function" }, async t => {
    const queried = [];
    t.mock.method(tls, "getCACertificates", type => {
      queried.push(type);
      return type === "default" ? ["default-ca", "extra-ca"] : ["system-ca", "default-ca"];
    });
    const requestBody = [], seenOptions = [];
    t.mock.method(https, "request", (_url, init, respond) => {
      seenOptions.push(init);
      const request = new EventEmitter();
      request.end = body => {
        requestBody.push(JSON.parse(body));
        const reply = event(packet({ content: "hello" }, "stop")) + "data: [DONE]\n\n";
        const incoming = Readable.from([gzipSync(reply)]);
        incoming.statusCode = 200;
        incoming.headers = { "content-type": "text/event-stream", "content-encoding": "gzip" };
        respond(incoming);
      };
      return request;
    });
    const result = await complete({ ...prompt, connection: { baseURL: "https://provider.invalid/v1" } });
    assert.deepEqual(result, { text: "hello", toolCalls: [], finishReason: "stop", providerFinishReason:"stop" });
    assert.deepEqual(queried, ["default", "system"]);
    assert.deepEqual(seenOptions[0].ca, ["default-ca", "extra-ca", "system-ca"]);
    assert.equal(seenOptions[0].rejectUnauthorized, true);
    assert.equal(seenOptions[0].method, "POST");
    assert.ok(seenOptions[0].signal instanceof AbortSignal);
    assert.deepEqual(requestBody, [{ ...prompt, stream: true, stream_options: { include_usage: true } }]);
  });

test("HTTPS certificate diagnostics omit peer values and keep verification failures terminal",
  { skip: typeof tls.getCACertificates !== "function" }, async t => {
    let code;
    t.mock.method(https, "request", () => {
      const request = new EventEmitter();
      request.end = () => request.emit("error", Object.assign(new Error("synthetic private peer"), { code }));
      return request;
    });
    for (const [failure, advice] of [["UNABLE_TO_VERIFY_LEAF_SIGNATURE", /approved system CA/], ["ERR_TLS_CERT_ALTNAME_INVALID", /failed verification/]]) {
      code = failure;
      await assert.rejects(complete({ ...prompt, connection: { baseURL: "https://provider.invalid/v1" } }), error => {
        assert.match(error.message, advice);
        assert.doesNotMatch(error.message, /synthetic private peer|provider\.invalid/);
        assert.equal(error.retryable, false);
        return true;
      });
    }
  });

test("embedded runtimes without access to the CA listing API keep the host's default fetch", async t => {
  if (typeof tls.getCACertificates === "function") {
    t.mock.method(tls, "getCACertificates", () => { throw new Error("unavailable"); });
  }
  const fallback = t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.redirect, "error");
    const response = { choices: [{ message: { content: "fallback" }, finish_reason: "stop" }] };
    return Response.json(response);
  });
  const result = await complete({ ...prompt, connection: { baseURL: "https://provider.invalid/v1" } });
  assert.equal(result.text, "fallback");
  assert.equal(fallback.mock.callCount(), 1);
});

test("merges cumulative stream usage snapshots once and allows disabling the request option", async t => {
  const {baseURL,received} = await fixture(t, res => {
    res.setHeader("content-type","text/event-stream");
    const first = {...packet({content:"answer"}), usage:{prompt_tokens:10, prompt_tokens_details:{cached_tokens:4}}};
    const last = {choices:[], usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,cost:0.125,cost_currency:"EUR"}};
    res.end(event(first) + event(packet({}, "stop")) + event(last) + "data: [DONE]\n\n");
  });
  const result = await complete({...prompt,connection:{baseURL,includeUsage:false}});
  assert.deepEqual(result.usage,{inputTokens:10,cachedInputTokens:4,outputTokens:5,totalTokens:15,actualCost:0.125,currency:"EUR"});
  assert.equal(received[0].payload.stream_options,undefined);
});

test("extracts JSON usage from a successful call or a dispatched provider failure", async t => {
  let success = true;
  const {baseURL} = await fixture(t, res => {
    res.setHeader("content-type","application/json");
    if (success) {
      res.end(JSON.stringify({choices:[{message:{content:"reply"},finish_reason:"stop"}],usage:{prompt_tokens:3,completion_tokens:1,cost:0}}));
    } else {
      res.statusCode = 502;
      res.end(JSON.stringify({error:{message:"private fixture",usage:{cost_usd:0.02}}}));
    }
  });
  const request = {...prompt,connection:{baseURL,stream:false,usageCurrency:"EUR"}};
  assert.deepEqual((await complete(request)).usage,{inputTokens:3,outputTokens:1,actualCost:0,currency:"EUR"});
  success = false;
  await assert.rejects(complete(request), e => {
    assert.equal(e.requestStarted,true);
    assert.deepEqual(e.usage,{actualCost:.02,currency:"USD"});
    assert.doesNotMatch(e.message,/private fixture/);
    return true;
  });
});

test("keeps billed usage from provider error envelopes in JSON and streams", async t => {
  const failure={error:{code:"server_error",usage:{cost_usd:0.02,completion_tokens:2}}};
  const {baseURL}=await fixture(t,res=>{
    const streaming=res.req.headers.accept.includes("text/event-stream");
    res.setHeader("content-type",streaming ? "text/event-stream" : "application/json");
    const partial={...packet({}),usage:{prompt_tokens:7}};
    res.end(streaming ? event(partial)+event(failure) : JSON.stringify(failure));
  });
  for (const streaming of [false,true]) {
    await assert.rejects(complete({...prompt,connection:{baseURL,stream:streaming}}),error=>{
      assert.equal(error.requestStarted,true);
      assert.equal(error.retryable,true);
      assert.deepEqual(error.usage,{...(streaming && {inputTokens:7}),outputTokens:2,actualCost:0.02,currency:"USD"});
      return true;
    });
  }
});

test("preserves observed usage if the caller cancels an active stream", async t => {
  const control = new AbortController();
  const {baseURL} = await fixture(t, res => {
    res.setHeader("content-type","text/event-stream");
    res.write(event({...packet({content:"first"}),usage:{prompt_tokens:6,completion_tokens:1}}));
  });
  await assert.rejects(complete({...prompt,connection:{baseURL},signal:control.signal,onText:() => control.abort()}), e => {
    assert.equal(e.name,"AbortError");
    assert.equal(e.requestStarted,true);
    assert.deepEqual(e.usage,{inputTokens:6,outputTokens:1});
    return true;
  });
});
