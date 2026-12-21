// All three packaged clients repair the same project through their normal entry points.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { afterFileChange } = require("./changed-file-fixture.cjs");

const prompt = "Repair the failing total test.";
const denied = "Command declined.";
const success = "Repair verified.";
const source = "src/total.cjs";
const broken = "exports.total = (left, right) => left - right;\n";
const fixed = broken.replace("left - right", "left + right");
const testCommand = { command: "node", args: ["--test", "total.test.cjs"] };
const testSource = [
  'const test = require("node:test");',
  'const assert = require("node:assert/strict");',
  'const { total } = require("./src/total.cjs");',
  'require("node:fs").appendFileSync(".test-runs", "run\\n");',
  'test("adds the two totals", () => assert.equal(total(5, 2), 7));',
  "",
].join("\n");

async function seed(root) {
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, source), broken);
  await fs.writeFile(path.join(root, "total.test.cjs"), testSource);
}

function commandResult(text, passed) {
  const result = JSON.parse(text);
  if (passed) assert.equal(result.exitCode, 0);
  else assert.ok(Number.isInteger(result.exitCode) && result.exitCode !== 0);
  assert.match(result.stdout + result.stderr, /adds the two totals/);
}

function tool(name, args, index) {
  return { role: "assistant", content: null, tool_calls: [{ id: "repair-" + index, type: "function",
    function: { name, arguments: JSON.stringify(args) } }] };
}

function reply(body) {
  const start = body.messages.findLastIndex(message => message.role === "user");
  const task = body.messages[start]?.content;
  if (task !== prompt && task !== afterFileChange(prompt,source)) return null;
  const last = body.messages.at(-1);
  const previous = last.content;
  let message;
  // The model can see a compacted projection even though the saved journal
  // contains every step. Respond to the actual tool call that just completed.
  if (last.role === "user") message = tool("search_workspace", { query: "exports.total" }, 1);
  else if (last.tool_call_id === "repair-1") {
    assert.doesNotMatch(previous,/^Tool failed:/,"search_workspace returned: "+previous);
    const hit = JSON.parse(previous).matches.find(match => match.text.includes("exports.total"));
    assert.equal(hit.path, source);
    message = tool("read_file", { path: hit.path }, 2);
  } else if (last.tool_call_id === "repair-2") {
    assert.equal(previous, broken);
    message = tool("run_command", testCommand, 3);
  } else if (["repair-3","repair-5"].includes(last.tool_call_id) && /did not approve/.test(previous)) {
    message = { role: "assistant", content: denied };
  } else if (last.tool_call_id === "repair-3") {
    commandResult(previous, false);
    message = tool("write_file", { path: source, content: fixed }, 4);
  } else if (last.tool_call_id === "repair-4") {
    assert.equal(previous, "Wrote " + source);
    message = tool("run_command", testCommand, 5);
  } else {
    assert.equal(last.tool_call_id, "repair-5");
    commandResult(previous, true);
    message = { role: "assistant", content: success };
  }
  return { choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 4, completion_tokens: 2 } };
}

function assertHistory(messages) {
  const start = messages.findLastIndex(m => m.role === "user" && m.content === prompt);
  assert.ok(start >= 0);
  const trace = messages.slice(start);
  assert.deepEqual(trace.flatMap(m => (m.tool_calls || []).map(c => c.function.name)),
    ["search_workspace", "read_file", "run_command", "write_file", "run_command"]);
  const results = trace.filter(m => m.role === "tool");
  commandResult(results[2].content, false);
  commandResult(results[4].content, true);
  assert.ok(trace.some(m => m.role === "assistant" && m.content === success));
}

async function verify(root) {
  assert.equal(await fs.readFile(path.join(root, source), "utf8"), fixed);
  assert.equal(await fs.readFile(path.join(root, ".test-runs"), "utf8"), "run\nrun\n");
  await promisify(execFile)("node", testCommand.args, { cwd: root, windowsHide: true, timeout: 10000 });
}

module.exports = { prompt, denied, success, source, testCommand, seed, reply, assertHistory, verify };
