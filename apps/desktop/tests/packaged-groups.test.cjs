const assert = require("node:assert/strict");
const test = require("node:test");
const runGroups = require("./packaged.cjs");

test("standalone packaged desktop runs all supported suites, while each job selects its suite", async () => {
  const calls = [];
  const suites = {core:async () => calls.push("core"), workflows:async () => calls.push("workflows")};
  await runGroups(undefined, suites);
  assert.deepEqual(calls, process.platform === "win32" ? ["core", "workflows"] : ["core"]);
  for (const group of ["core", "workflows"]) {
    calls.length = 0;
    await runGroups(group, suites);
    assert.deepEqual(calls, [group]);
  }
});

test("packaged desktop propagates suite failures and rejects an unknown job", async () => {
  const failure = new Error("failed assertion");
  const fail = async () => { throw failure; };
  await assert.rejects(runGroups(undefined, {core:fail, workflows:assert.fail}), failure);
  await assert.rejects(runGroups("workflows", {workflows:fail}), failure);
  await assert.rejects(runGroups("typo", {}), /Unknown packaged desktop test group/);
});
