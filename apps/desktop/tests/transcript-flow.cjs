const assert = require("node:assert/strict");

module.exports = async function verifyTranscript(app, page) {
  const contentsId = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/index.html")).webContents.id);
  const emit = (...messages) => app.evaluate(({ webContents }, { contentsId, messages }) => {
    const target = webContents.fromId(contentsId);
    for (const message of messages) target.send("codefactory:response", message);
  }, {contentsId, messages});
  const code = 'const sample = "<button>literal text</button>";\r\n\r\n  log(sample);\r\n';
  const first = "### Example\n\nUse **bold** and `inline` text.\n\n- One\n- Two\n\n````js\r\n";
  const last = "````\r\n\nDone.";
  await emit({type:"clear"}, {type:"running"}, {type:"delta", text:first + code.slice(0, -1)});
  const body = page.locator('#chat [data-role="assistant"] .turn-body');
  const block = body.locator("pre code");
  await page.waitForFunction(text => document.querySelector("#chat pre code")?.textContent === text, code.slice(0, -1));
  // Split CRLF and the closing fence across token boundaries.
  await emit({type:"delta", text:"\n``"}, {type:"delta", text:last.slice(2)}, {type:"finished"});
  await body.getByText("Done.", {exact:true}).waitFor();
  assert.equal(await block.textContent(), code);
  assert.equal(await block.locator("button").count(), 0);
  assert.equal(await body.getByRole("heading", {name:"Example"}).count(), 1);
  assert.deepEqual(await body.locator("li").allTextContents(), ["One", "Two"]);
  assert.equal(await body.locator("p > strong").textContent(), "bold");
  assert.equal(await body.locator("p > code").textContent(), "inline");
  const rendered = await body.innerHTML();

  // Observe the production IPC call in the main process without changing the
  // interactive user's system clipboard during a packaged test run.
  await app.evaluate(({clipboard}) => {
    const saved = {original:clipboard.writeText};
    const observe = text => { saved.text = text; };
    clipboard.writeText = observe;
    if (clipboard.writeText !== observe) throw Error("Could not isolate clipboard for the transcript test.");
    globalThis.transcriptTestClipboard = saved;
  });
  try {
    await body.getByRole("button", {name:"Copy code"}).click();
    await body.getByText("Copied", {exact:true}).waitFor();
    assert.equal(await app.evaluate(() => globalThis.transcriptTestClipboard.text), code);
  } finally {
    await app.evaluate(({clipboard}) => {
      clipboard.writeText = globalThis.transcriptTestClipboard.original;
      delete globalThis.transcriptTestClipboard;
    });
  }
  const entry = {role:"assistant", text:first + code + last};
  const prompt = "Keep **this** prompt literal.";
  await emit({type:"clear"}, {type:"resumed", history:[{role:"user", text:prompt}, entry]});
  await page.locator('#chat [data-role="user"]').getByText(prompt, {exact:true}).waitFor();
  assert.equal(await body.innerHTML(), rendered);
  await emit({type:"historyPage", prepend:true, entries:[entry]});
  await page.waitForFunction(() => document.querySelectorAll("#chat .code-block").length === 2);
  assert.equal(await body.first().innerHTML(), rendered);
};
