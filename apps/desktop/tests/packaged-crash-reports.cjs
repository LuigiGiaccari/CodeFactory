const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const launchCandidate = require("./launch-candidate.cjs");

const repository = "crash-test/fixture";
const secret = "sample-sensitive-header-value";
const issueUrl = "https://github.com/" + repository + "/issues/17";

async function reviewWindow(app) {
  const chat = await app.firstWindow();
  const review = app.windows().find(page => page !== chat) || await app.waitForEvent("window");
  await review.waitForURL(/\/media\/crash-review\.html$/);
  await review.locator("#heading").filter({ hasText:/stopped working|closed unexpectedly/ }).waitFor();
  return review;
}

async function installFakeGitHub(app) {
  await app.evaluate((_electron, issueUrl) => {
    const childProcess = process.getBuiltinModule("node:child_process");
    const fs = process.getBuiltinModule("node:fs");
    const { PassThrough } = process.getBuiltinModule("node:stream");
    const { EventEmitter } = process.getBuiltinModule("node:events");
    const spawn = childProcess.spawn;
    globalThis.crashTestSubmissions = [];
    childProcess.spawn = function(command, args, options) {
      if (command !== "gh") return spawn.call(this, command, args, options);
      const body = fs.readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
      globalThis.crashTestSubmissions.push({ args: args.slice(0, -1), body });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      setImmediate(() => {
        child.stdout.end(issueUrl + "\n");
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    };
    process.getBuiltinModule("node:module").syncBuiltinESMExports();
  }, issueUrl);
}

async function quitNormally(app) {
  const exited = once(app.process(), "exit");
  await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 25); });
  const [code] = await exited;
  assert.equal(code, 0, "Desktop did not quit cleanly");
}

async function closeReview(page, button) {
  const closed = page.waitForEvent("close", {timeout:10000});
  try { await page.locator(button).click(); }
  catch (error) {
    // Electron can destroy the modal before Playwright acknowledges the click.
    if (!page.isClosed()) throw error;
  }
  await closed;
}

async function main() {
  if (!process.argv[2]) throw Error("Pass the path to the packaged Desktop executable.");
  const executablePath = path.resolve(process.argv[2]);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "cf-crash-ui-"));
  const data = path.join(home, "desktop"), root = path.join(data, "crashes");
  const reports = path.join(root, "reports"), marker = path.join(root, "active-run.json");
  const workspace = path.join(home, "workspace"), profile = path.join(home, "profile.json");
  const emptyPath = path.join(home, "empty-bin");
  const env = { ...process.env, CODEFACTORY_HOME:home, CODEFACTORY_PROFILE:profile, GH_CONFIG_DIR:home };
  // The fake is installed only in the review process. Keep a real gh binary
  // off the path for every launch, including failures before mock setup.
  for (const key of Object.keys(env)) {
    if (/^(path|gh_token|github_token|electron_run_as_node)$/i.test(key)) delete env[key];
  }
  env.PATH = emptyPath;
  const launch = () => launchCandidate({ executablePath, env, timeout:30000 });
  const json = async file => JSON.parse(await fs.readFile(file, "utf8"));
  const names = async () => (await fs.readdir(reports)).filter(name => /^[a-f\d-]{36}\.json$/.test(name));
  const expectMissing = file => assert.rejects(fs.access(file), { code:"ENOENT" });
  let app;
  try {
    await Promise.all([data, workspace, emptyPath].map(dir => fs.mkdir(dir)));
    await fs.writeFile(profile, JSON.stringify({
      version:1, connection:{ baseURL:"http://127.0.0.1:9/v1", headers:{ "X-Test-Key":secret } },
      models:[{ id:"fixture" }], profiles:[{ id:"default", pool:["fixture"], rules:[] }],
      defaultProfile:"default", reporting:{ githubRepository:repository },
    }));
    await fs.writeFile(path.join(data, "settings.json"), JSON.stringify({ profile, workspace }));

    app = await launch();
    assert.deepEqual(await names(), []);
    const reason = await app.evaluate(async ({ BrowserWindow }) => {
      const chat = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/media/index.html"));
      if (!chat) throw Error("The disposable chat window could not be found.");
      const gone = new Promise(resolve => chat.webContents.once("render-process-gone", (_event, details) => resolve(details.reason)));
      chat.webContents.forcefullyCrashRenderer();
      return gone;
    });
    const rendererFiles = await names();
    assert.equal(rendererFiles.length, 1);
    const [rendererFile] = rendererFiles;
    const renderer = await json(path.join(reports, rendererFile));
    assert.equal(renderer.processType, "renderer");
    assert.equal(renderer.reason, reason);
    await quitNormally(app);
    app = undefined;
    await expectMissing(marker);

    app = await launch();
    await installFakeGitHub(app);
    const review = await reviewWindow(app);
    assert.equal(await review.locator("#publish").isVisible(), false);
    await review.locator("#description").fill("Opening the chat. " + secret);
    await review.locator("#preview").click();
    await review.locator("#publish").waitFor();
    assert.equal(await review.locator("#repository").textContent(), "github.com/" + repository);
    const title = await review.locator("#issue-title").textContent();
    const body = await review.locator("#issue-body").textContent();
    assert.ok(body.includes(renderer.reportId));
    assert.ok(body.includes("Opening the chat."));
    assert.ok(!body.includes(secret));
    assert.deepEqual(await app.evaluate(() => globalThis.crashTestSubmissions), []);
    await expectMissing(path.join(reports, renderer.reportId + ".submission.json"));
    await review.locator("#publish").click();
    await review.locator("#done").waitFor();
    assert.equal(await review.locator("#issue-url").textContent(), issueUrl);
    assert.deepEqual(await app.evaluate(() => globalThis.crashTestSubmissions), [{
      args:["issue", "create", "--repo", "github.com/" + repository, "--title", title, "--body-file"], body,
    }]);
    await closeReview(review, "#done");
    console.log("PASS a crashed chat renderer produced a reviewed, redacted issue with the exact confirmed contents.");

    // Terminate only the Electron instance launched in the disposable home.
    const exited = once(app.process(), "exit");
    await app.evaluate(({ app }, expected) => {
      const path = process.getBuiltinModule("node:path");
      if (path.resolve(app.getPath("userData")) !== expected) throw Error("Unexpected Desktop data directory");
      // Playwright may expose the launcher's PID on Windows. The disposable
      // Electron main process terminates itself after returning this reply.
      setTimeout(() => process.kill(process.pid, "SIGKILL"), 25);
    }, path.resolve(data));
    await exited;
    app = undefined;
    const interrupted = await json(marker);

    // The restarted app has neither a conversation nor a configured provider.
    delete env.CODEFACTORY_PROFILE;
    env.LOCALAPPDATA = home;
    env.XDG_CONFIG_HOME = home;
    await fs.writeFile(path.join(data, "settings.json"), "{}");
    app = await launch();
    const unknownReview = await reviewWindow(app);
    await unknownReview.getByText(/cause is unknown/).waitFor();
    const mainReport = await json(path.join(reports, interrupted.reportId + ".json"));
    assert.equal(mainReport.processType, "main");
    assert.equal(mainReport.reason, "unexpected-shutdown");
    assert.equal((await names()).length, 2);
    await unknownReview.locator("#preview").click();
    await unknownReview.locator("#publish").waitFor();
    assert.equal(await unknownReview.locator("#repository").textContent(), "github.com/LuigiGiaccari/CodeFactory");
    await unknownReview.locator("#back").click();
    await unknownReview.locator("#description").fill("Rebooted during the night.");
    await closeReview(unknownReview, "#later");
    await quitNormally(app);
    app = undefined;

    app = await launch();
    assert.equal(app.windows().length, 1, "The same report prompted again before the reminder was due");
    await quitNormally(app);
    app = undefined;

    await fs.writeFile(path.join(reports, interrupted.reportId + ".deferred"), JSON.stringify({ remindAfter: Date.now() - 1 }));
    app = await launch();
    const deferred = await reviewWindow(app);
    assert.equal(JSON.parse(await deferred.locator("#diagnostics").textContent()).reportId, interrupted.reportId);
    assert.equal(await deferred.locator("#description").inputValue(), "Rebooted during the night.");
    const closedReview = deferred.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/media/crash-review.html")).close();
    });
    await closedReview;
    await expectMissing(path.join(reports, interrupted.reportId + ".submission.json"));
    assert.equal((await json(path.join(reports, interrupted.reportId + ".json"))).description, "Rebooted during the night.");
    await quitNormally(app);
    app = undefined;
    await expectMissing(marker);

    app = await launch();
    assert.equal((await names()).length, 2);
    for (const name of await names()) await fs.access(path.join(reports, name.replace(/\.json$/, ".kept")));
    assert.equal(app.windows().length, 1, "A kept or submitted report was prompted again");
    await quitNormally(app);
    app = undefined;
    await expectMissing(marker);
    console.log("PASS a deferred report returned after a week and closing it stopped further startup prompts.");

    app = await launch();
    const fatalExit = once(app.process(), "exit", {signal:AbortSignal.timeout(15000)});
    await app.evaluate(() => { setTimeout(() => { throw Error("synthetic private exception message"); }, 25); });
    await fatalExit;
    app = undefined;
    app = await launch();
    const fatalReview = await reviewWindow(app);
    const diagnostics = await fatalReview.locator("#diagnostics").textContent();
    assert.equal(JSON.parse(diagnostics).reason, "uncaught-exception");
    assert.ok(!diagnostics.includes("synthetic private exception message"));
    assert.equal((await names()).length, 3);
    await fatalReview.locator("#description").fill("Keep this report on my machine.");
    await closeReview(fatalReview, "#keep");
    assert.equal((await json(path.join(reports, JSON.parse(diagnostics).reportId + ".json"))).description, "Keep this report on my machine.");
    await quitNormally(app);
    app = undefined;
    console.log("PASS a fatal JavaScript exception produced one main-process report without its raw message.");
  } finally {
    if (app && app.process().exitCode === null && app.process().signalCode === null) await app.close();
    await fs.rm(home, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
