const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const launchCandidate = require("./launch-candidate.cjs");
const {openTab} = require("./conversation-tab.cjs");
const {setTimeout:delay} = require("node:timers/promises");

module.exports = async function closeDuringTurn(executablePath) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "cf-close-turn-"));
  const workspace = path.join(home, "workspace"), profile = path.join(home, "profile.json");
  const continued = [];
  const manualTurn = Promise.withResolvers();
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    response.writeHead(200, {"content-type":"text/event-stream"});
    const packet = JSON.parse(body);
    const prompts = packet.messages.filter(message=>message.role==="user").map(message=>message.content);
    if (String(prompts.at(-1)).startsWith("Continue the task interrupted by Desktop shutdown")) {
      continued.push(prompts);
      response.end('data: {"choices":[{"delta":{"content":"Recovered reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    if (String(packet.messages[0]?.content).startsWith("Suggest a single short next message")) {
      response.end('data: {"choices":[{"delta":{"content":"Review the result."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    response.write('data: {"choices":[{"delta":{"content":"waiting for close"}}]}\n\n');
    if (prompts.at(-1)==="Stop this one manually.") manualTurn.resolve();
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
    const peer = await openTab(app,()=>page.locator("#newConversationTab").click());
    await peer.locator("#modelList [data-model=fixture]").waitFor({state:"attached"});
    await peer.locator("#prompt").fill("Wait in the second tab.");
    await peer.locator("#send").click();
    await peer.locator("#chat").getByText("waiting for close",{exact:true}).waitFor({state:"attached"});

    const sessions = path.join(home, "sessions");
    const names = await fs.readdir(sessions, {recursive:true});
    const files = names.filter(name=>name.endsWith(".json.lock")).map(name=>path.join(sessions,name.slice(0,-5)));
    assert.equal(files.length,2);
    const journals = () => Promise.all(files.map(async file=>JSON.parse(await fs.readFile(file,"utf8"))));
    assert.ok((await journals()).every(row=>row.outcome==="in_progress"));
    const exit = app.waitForEvent("close", {timeout:30000});
    await app.evaluate(({BrowserWindow}) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 25); });
    await exit;
    app = undefined;
    assert.ok((await journals()).every(row=>row.outcome==="cancelled"));
    for (const file of files) await assert.rejects(fs.access(file+".lock"),{code:"ENOENT"});
    const settings = async () => JSON.parse(await fs.readFile(path.join(home,"desktop/settings.json"),"utf8"));
    const interruptedTurns = (await settings()).interruptedTurns;
    assert.equal(interruptedTurns.length,2);
    app = await launchCandidate({executablePath,env,timeout:30000});
    for (let until=Date.now()+30000; (await settings()).interruptedTurns.length && Date.now()<until;) await delay(100);
    assert.deepEqual((await settings()).interruptedTurns,[]);
    assert.ok((await journals()).every(row=>row.outcome==="complete" && row.messages.at(-1).content==="Recovered reply"));
    assert.equal(continued.length,2);
    for (const prompt of ["Wait for the window to close.","Wait in the second tab."])
      assert.equal(continued.filter(prompts=>JSON.stringify(prompts).includes(prompt)).length,1);
    const active = app.context().pages().at(-1);
    await active.locator("#prompt").fill("Stop this one manually.");
    await active.locator("#send").click();
    await Promise.race([manualTurn.promise,delay(10000,undefined,{ref:false}).then(()=>{throw Error("Manual turn did not reach provider");})]);
    await active.locator("#cancel").click();
    await app.close();
    app = undefined;
    assert.deepEqual((await settings()).interruptedTurns,[]);
    // Simulate an interrupted receipt cleanup after the conversations advanced.
    await fs.writeFile(path.join(home,"desktop/settings.json"),JSON.stringify({...await settings(),interruptedTurns}));
    app = await launchCandidate({executablePath,env,timeout:30000});
    for (let until=Date.now()+15000; (await settings()).interruptedTurns.length && Date.now()<until;) await delay(100);
    assert.deepEqual((await settings()).interruptedTurns,[]);
    assert.equal(continued.length,2);
    console.log("Two interrupted Desktop tabs resumed once in their own journals. A manually stopped turn stayed stopped.");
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
