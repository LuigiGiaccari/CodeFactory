import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {setup} from "./package-fixture.js";

test("portable launcher activates a verified release and preserves existing user files", async t => {
  const {run, json, fail, version, extracted, archive, home, profile} = await setup(t);
  // The target bytes are the package under test. Change only the disposable
  // starting version to exercise the forward upgrade path on every patch.
  const manifest = path.join(extracted, "package.json");
  const old = JSON.parse(await fs.readFile(manifest, "utf8"));
  old.version = version + "-test";
  await fs.writeFile(manifest, JSON.stringify(old));
  const personal = path.join(extracted, "my notes.txt");
  await fs.writeFile(personal, "Keep these notes.");
  const originalProfile = await fs.readFile(profile, "utf8");
  const preload = path.join(home, "release.mjs");
  await fs.writeFile(preload, `
    import {readFile} from "node:fs/promises";
    import {createHash} from "node:crypto";
    const bytes = await readFile(process.env.QA_RELEASE_ZIP);
    const version = process.env.QA_RELEASE_VERSION;
    const name = "CodeFactory-CLI-" + version + ".zip";
    const url = "https://github.com/LuigiGiaccari/CodeFactory/releases/download/v" + version + "/" + name;
    const asset = {name, state: "uploaded", browser_download_url: url, size: bytes.length,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex")};
    globalThis.fetch = async endpoint => {
      if (String(endpoint).endsWith("/releases/latest"))
        return Response.json({draft: false, prerelease: false, tag_name: "v" + version, assets: [asset]});
      if (String(endpoint) !== url || process.env.QA_DOWNLOAD === "unexpected")
        throw new Error("Unexpected download.");
      return new Response(process.env.QA_DOWNLOAD === "damaged" ? Buffer.from("incomplete") : bytes);
    };
  `);
  const env = {NODE_OPTIONS: "--import=" + pathToFileURL(preload).href, QA_RELEASE_ZIP: archive, QA_RELEASE_VERSION: version};
  const checked = await json(["update"], {env: {...env, QA_DOWNLOAD: "unexpected"}});
  assert.equal(checked.available, true);
  assert.equal(checked.installed, false);
  await fail(["update", "--install"], /administrator/i, {env: {...env, QA_DOWNLOAD: "damaged"}});
  assert.equal((await run(["--version"])).out.trim(), old.version);
  const installed = await json(["update", "--install"], {env, timeout: 60000});
  assert.equal(installed.installed, true);
  assert.equal((await run(["--version"])).out.trim(), version);
  assert.equal((await json(["update", "--install"], {env: {...env, QA_DOWNLOAD: "unexpected"}})).available, false);
  assert.equal(await fs.readFile(personal, "utf8"), "Keep these notes.");
  assert.equal(await fs.readFile(profile, "utf8"), originalProfile);
  assert.equal((await fs.readdir(extracted)).some(name => name.startsWith(".codefactory-stage-")), false);
  const [major] = version.split(".");
  old.version = (Number(major) + 1) + ".0.0";
  await fs.writeFile(manifest, JSON.stringify(old));
  assert.equal((await run(["--version"])).out.trim(), old.version);
});
