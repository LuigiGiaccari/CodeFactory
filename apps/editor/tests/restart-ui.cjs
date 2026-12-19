const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const fixture=require("../../../tests/restart-fixture.cjs");
const { clickTool } = require("./conversation-tools.cjs");

// Both installed GUI clients exercise the same visible controls and fixture.
exports.verify=async function verify(frame,{workspace,send,reply,approveEdit,fresh,selectSession=id=>frame.locator("#sessions").selectOption(id)}) {
  const file=path.join(workspace,fixture.path);
  await fs.writeFile(file,fixture.before,{flag:"wx"});
  await fresh();
  await send(fixture.first);
  await reply(fixture.firstReply);
  await approveEdit(()=>send(fixture.prompt),fixture.after);
  await reply(fixture.editedReply);
  assert.equal(await fs.readFile(file,"utf8"),fixture.after);
  const sessions=frame.locator("#sessions");
  const source=await sessions.inputValue();
  assert.ok(source);
  async function review() {
    await clickTool(frame,"#restart");
    await frame.locator("#restartDialog[open]").waitFor();
    await frame.locator("#restartTurn").selectOption("2");
    await frame.waitForFunction(()=>document.querySelector("#restoreDiff").textContent.includes("+Initial workflow."));
    assert.match(await frame.locator("#restoreDiff").innerText(),/-Revised workflow/);
  }
  async function fork(control) {
    await frame.locator(control).click();
    await frame.waitForFunction(({id,draft})=>!document.querySelector("#restartDialog").open &&
      document.querySelector("#prompt").value===draft && document.querySelector("#sessions").value &&
      document.querySelector("#sessions").value!==id,{id:source,draft:fixture.prompt});
    assert.ok(await frame.locator("#chat").getByText(fixture.firstReply,{exact:true}).isVisible());
    assert.equal(await frame.locator("#chat").getByText(fixture.prompt,{exact:true}).count(),0);
    return sessions.inputValue();
  }
  async function sourceAgain() {
    await selectSession(source);
    await frame.locator("#chat").getByText(fixture.editedReply,{exact:true}).waitFor();
    assert.equal(await sessions.inputValue(),source);
  }
  await review();
  await frame.locator("#closeRestart").click();
  assert.equal(await sessions.inputValue(),source);
  assert.equal(await fs.readFile(file,"utf8"),fixture.after);
  await review();
  const kept=await fork("#forkKeep");
  assert.equal(await fs.readFile(file,"utf8"),fixture.after);
  await sourceAgain();
  await review();
  const restored=await fork("#forkRestore");
  assert.notEqual(kept,restored);
  assert.deepEqual(await fs.readFile(file),Buffer.from(fixture.before));
  await sourceAgain();
};
