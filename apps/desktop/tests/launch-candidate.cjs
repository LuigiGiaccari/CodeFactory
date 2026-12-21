const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {_electron} = require(process.env.CODEFACTORY_PLAYWRIGHT || "playwright");
const {version} = require("../package.json");

module.exports = async function launchCandidate(options) {
  if (process.platform === "win32") {
    // A successful installation receipt skips the live release check at this
    // startup. The updater consumes it, so each disposable relaunch needs one.
    const data = path.join(options.env.CODEFACTORY_HOME,"desktop");
    await fs.mkdir(data,{recursive:true});
    await fs.writeFile(path.join(data,"update-result.json"),JSON.stringify({ok:true,version}));
  }
  const app = await _electron.launch(options);
  try {
    const page = await app.firstWindow();
    const build = page.locator("#aboutDialog");
    await build.waitFor({state:"attached"});
    assert.equal(await page.evaluate(()=>window.codefactory.currentVersion),version,"Installed desktop version changed");
    if (options.env.CODEFACTORY_QA_EXPECTED_COMMIT)
      assert.equal(await build.getAttribute("data-commit"),options.env.CODEFACTORY_QA_EXPECTED_COMMIT,"Installed desktop commit changed");
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
};
