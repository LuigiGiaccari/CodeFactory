const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { once } = require("node:events");
const { _electron } = require(process.env.CODEFACTORY_PLAYWRIGHT || "playwright");
const { openTools, clickTool } = require("../../editor/tests/conversation-tools.cjs");

async function main() {
  const executablePath = path.resolve(process.argv[2]);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codefactory-qa-"));
  const workspace = path.join(home, "workspace"),
    profile = path.join(home, "profile.json");
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk;
    const message = JSON.parse(input);
    requests.push(message);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (text) =>
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n");
    if (message.messages.at(-1).content === "wait") {
      send("pending");
      return;
    }
    send("sample ");
    send("answer");
    res.end("data: [DONE]\n\n");
  });
  let app;
  try {
    await Promise.all([fs.mkdir(workspace), fs.mkdir(path.join(home, "desktop"))]);
    await fs.writeFile(path.join(home, "desktop/settings.json"), JSON.stringify({ workspace }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await fs.writeFile(
      profile,
      JSON.stringify({
        version: 1,
        connection: { baseURL: "http://127.0.0.1:" + server.address().port + "/v1", stream: true },
        models: [{ id: "sample" }],
        profiles: [{ id: "default", pool: ["sample"], rules: [] }],
        defaultProfile: "default",
      }),
    );
    const env = { ...process.env, CODEFACTORY_HOME: home, CODEFACTORY_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath, env, timeout: 30000 });
    const page = await app.firstWindow();
    await page.locator("#models option[value=sample]").waitFor({ state: "attached", timeout: 12000 });
    await page.locator("#prompt").fill("hello");
    await page.locator("#send").click();
    await page.getByText("sample answer", { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector("#sessions").options.length === 2);
    await page.waitForFunction(() =>
      document.querySelector("#cost").textContent.startsWith("Conversation cost: "),
    );
    await clickTool(page, "#report");
    assert.equal(await page.locator("#includeTranscript").isChecked(), false);
    await page.locator("#description").fill("Review the displayed answer.");
    await page.getByRole("button", { name: "Save local report" }).click();
    await openTools(page);
    await page.locator("#showReport").waitFor();
    const reportFile = (await fs.readdir(path.join(home, "reports")))[0];
    const report = JSON.parse(await fs.readFile(path.join(home, "reports", reportFile), "utf8"));
    assert.ok(report.sessionId && report.cost && !Object.hasOwn(report, "transcript"));
    await page.locator("#previewIssue").click();
    await page.locator("#issueDialog[open]").waitFor();
    assert.ok(await page.locator("#issueTitle").inputValue());
    assert.ok(await page.locator("#issueBody").inputValue());
    await page.locator("#cancelIssue").click();
    const id = await page.locator("#sessions").inputValue();
    assert.ok(id);
    await require("./sidebar-flow.cjs")(app,page,workspace);
    await require("./selection-flow.cjs")(app,page,workspace,requests);
    await page.locator("#new").click();
    await page.locator('[data-session-id="'+id+'"]').click();
    await page.getByText("Conversation selected.", { exact: false }).waitFor();
    await page.locator("#prompt").fill("wait");
    await page.locator("#send").click();
    await page.getByText("pending", { exact: true }).waitFor();
    assert.equal(await page.locator("#send").isVisible(), false);
    assert.equal(await page.locator("#cancel").isVisible(), true);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert.equal(await page.locator("#cancel").isVisible(), false);
    assert.equal(await page.locator("#send").isVisible(), true);
    await require("./transcript-flow.cjs")(app,page);
    await require("./workbench-flow.cjs")(app,page);
    console.log(
      "Packaged desktop shows profile models and cost, streams, saves a local report without transcript, resumes and cancels.",
    );
    if (process.env.CODEFACTORY_QA_PRIVATE_PROFILE) {
      await app.close();
      app = await _electron.launch({ executablePath, timeout:30000,
        env: { ...env, CODEFACTORY_PROFILE:process.env.CODEFACTORY_QA_PRIVATE_PROFILE } });
      const privatePage=await app.firstWindow();
      await privatePage.waitForFunction(()=>document.querySelector("#models")?.options.length>1);
      console.log("The external private profile populated the packaged model selector. No live request was made.");
    }
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 4 });
  }
}
main().then(async () => {
  if (process.platform === "win32") await require("./packaged-workflows.cjs")();
}).catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
