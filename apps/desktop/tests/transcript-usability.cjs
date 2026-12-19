const assert = require("node:assert/strict");

const prompt = "Show the transcript formatting fixture";
const code = 'const tag = "<img src=x>";\nconsole.log(tag);\n';
const list = Array.from({length: 90}, (_, index) => "- Result " + (index + 1)).join("\n");
let sendMore, finish;

exports.respond = function respond(request, send, response) {
  if (request.messages.at(-1)?.content !== prompt) return false;
  send("## Test results\n\n``");
  send("`js\n" + code + "```\n\n" + list + "\n");
  sendMore = () => send("1. Check the output\n2. Compare results\n");
  finish = () => {
    send("### Finished");
    response.end("data: [DONE]\n\n");
  };
  return true;
};

exports.verify = async function verify({ page }) {
  await page.locator("#new").click();
  await page.locator("#prompt").fill(prompt);
  await page.locator("#send").click();
  const chat = page.locator("#chat");
  const last = chat.locator("article").last();
  const jump = page.locator("#jumpLatest");
  try {
    await last.getByText("Result 90", {exact: true}).waitFor();
    assert.equal(await last.getByRole("heading", {name: "Test results"}).count(), 1);
    assert.equal(await last.locator("ul > li").count(), 90);
    assert.equal(await last.locator("pre code").textContent(), code);
    assert.equal(await last.locator("img").count(), 0);
    assert.ok(await chat.evaluate(element => element.scrollTop > 0));
    await chat.evaluate(element => { element.scrollTop = 0; });
    await jump.waitFor();
    sendMore();
    await last.locator("ol > li").last().waitFor({state: "attached"});
    assert.equal(await chat.evaluate(element => element.scrollTop), 0);
    await jump.click();
    assert.ok(await chat.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight <= 2));
  } finally { finish?.(); }
  await last.getByRole("heading", {name: "Finished"}).waitFor();
  await page.waitForFunction(() => !document.querySelector("#send").disabled && document.querySelector("#sessions").value);
  const id = await page.locator("#sessions").inputValue();
  await page.locator("#new").click();
  await page.locator('[data-session-id="' + id + '"]').click();
  await last.getByRole("heading", {name: "Finished"}).waitFor();
  assert.equal(await last.locator("ul > li").count(), 90);
  assert.equal(await last.locator("pre code").textContent(), code);
  // Capture the clipboard call without changing the workstation's clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {configurable: true, value: {
      writeText: async text => { document.querySelector("#chat").dataset.testCopied = text; },
    }});
  });
  try {
    await last.getByRole("button", {name: "Copy code"}).click();
    assert.equal(await chat.getAttribute("data-test-copied"), code);
  } finally {
    await page.evaluate(() => {
      delete navigator.clipboard;
      delete document.querySelector("#chat").dataset.testCopied;
    });
  }
  console.log("Desktop formats streaming and restored replies, copies code, and respects the reader's scroll position.");
};
