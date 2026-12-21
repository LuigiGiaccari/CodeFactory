const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const launchCandidate = require("./launch-candidate.cjs");

module.exports = async function closeDuringTurn(executablePath) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "cf-close-turn-"));
  const workspace = path.join(home, "workspace"), profile = path.join(home, "profile.json");
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* consume the synthetic prompt */ }
    response.writeHead(200, {"content-type":"text/event-stream"});
    response.write('data: {"choices":[{"delta":{"content":"waiting for close"}}]}\n\n');
  });
  let app;
  try {
    await Promise.all([fs.mkdir(workspace), fs.mkdir(path.join(home, "desktop"))]);
    await fs.writeFile(path.join(home, "desktop/settings.json"), JSON.stringify({workspace}));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await fs.writeFile(profile, JSON.stringify({
      version:1, connection:{baseURL:"http://127.0.0.1:" + server.address().port + "/v1",stream:true},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"default",pool:["fixture"],rules:[]}],defaultProfile:"default",
    }));
    const env = {...process.env, CODEFACTORY_HOME:home, CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchCandidate({executablePath,env,timeout:30000});
    const page = await app.firstWindow();
    await page.locator("#modelList [data-model=fixture]").waitFor({state:"attached"});
    await page.locator("#prompt").fill("Wait for the window to close.");
    await page.locator("#send").click();
    await page.locator("#chat").getByText("waiting for close", {exact:true}).waitFor({state:"attached"});

    const sessions = path.join(home, "sessions");
    const names = await fs.readdir(sessions, {recursive:true});
    const [journal] = names.filter(name => name.endsWith(".json.lock"));
    assert.ok(journal, "Streaming turn should own a journal lock");
    const lock = path.join(sessions, journal);
    const file = lock.slice(0, -".lock".length);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).outcome, "in_progress");
    const exit = app.waitForEvent("close", {timeout:30000});
    await app.evaluate(({BrowserWindow}) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 25); });
    await exit;
    app = undefined;
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).outcome, "cancelled");
    await assert.rejects(fs.access(lock), {code:"ENOENT"});
    console.log("Closing the installed Desktop during a stream saved the cancelled outcome and released the session lock.");
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(home, {recursive:true,force:true,maxRetries:4});
  }
};

if (require.main === module) module.exports(path.resolve(process.argv[2])).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
