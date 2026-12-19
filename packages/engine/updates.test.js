import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkUpdate, downloadUpdate } from "./updates.js";

const bytes = Buffer.from("sample release bytes");
const repository = "https://github.com/LuigiGiaccari/CodeFactory";
const name = "CodeFactory-CLI-1.10.0.zip";
const asset = {
  state: "uploaded", name, size: bytes.length,
  digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  browser_download_url: `${repository}/releases/download/v1.10.0/${name}`,
};
const release = { tag_name: "v1.10.0", draft: false, prerelease: false, assets: [asset] };
function check(version = "1.9.9", metadata = release) {
  return checkUpdate("cli", version, { fetch: async (url, opts) => {
    assert.equal(url, "https://api.github.com/repos/LuigiGiaccari/CodeFactory/releases/latest");
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.redirect, "error");
    assert.equal(new Headers(opts.headers).has("authorization"), false);
    return Response.json(metadata);
  } });
}
async function staging(t) {
  const dir = await mkdtemp(join(tmpdir(), "cf-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("stable release comparisons include the installed prerelease and never downgrade", async () => {
  for (const [installed, available] of [["1.9.9", true], ["1.10.0-rc.2", true], ["1.10.0", false], ["1.10.0+build", false], ["2.0.0-beta.1", false]]) {
    const update = await check(installed);
    assert.equal(update.available, available);
    assert.equal(update.releaseURL, repository + "/releases/tag/v1.10.0");
    assert.equal(update.asset.url, asset.browser_download_url);
  }
});

test("unavailable metadata and incomplete or unexpected releases give actionable errors", async () => {
  await assert.rejects(checkUpdate("cli", "1.2.3", { fetch: async () => new Response(null, { status: 404 }) }), /HTTP 404.*administrator/);
  for (const metadata of [
    { ...release, draft: true }, { ...release, prerelease: true }, { ...release, tag_name: "v1.10.0-rc.1" },
    { ...release, assets: [] }, { ...release, assets: [asset, asset] },
    ...[{ state: "new" }, { size: 2 ** 31 }, { digest: undefined }, { browser_download_url: "https://example.org/a" }]
      .map(change => ({ ...release, assets: [{ ...asset, ...change }] })),
  ]) await assert.rejects(check(undefined, metadata), /contact your administrator/);
});

test("download follows the release CDN and publishes only the expected bytes", async t => {
  const dir = await staging(t);
  const update = await check();
  const cdn = "https://release-assets.githubusercontent.com/download?ticket=sample";
  const calls = [];
  const fetch = async (url, opts) => {
    assert.equal(opts.credentials, "omit");
    calls.push(url);
    return calls.length === 1 ? Response.redirect(cdn, 302) : new Response(bytes);
  };
  const file = await downloadUpdate(update, dir, { fetch });
  assert.deepEqual(calls, [asset.browser_download_url, cdn]);
  assert.deepEqual(await readFile(file), bytes);
  await assert.rejects(downloadUpdate(update, dir, { fetch }), /EEXIST/);
  assert.deepEqual(await readFile(file), bytes);
});

test("failed downloads remove partial data and cannot redirect to another origin", async t => {
  const dir = await staging(t);
  const update = await check();
  for (const response of [
    new Response(bytes.subarray(2)), new Response(Buffer.alloc(bytes.length)),
    new Response(Buffer.alloc(bytes.length + 1)), new Response(null, { status: 403 }),
    Response.redirect("https://example.org/file", 302),
  ]) {
    await assert.rejects(downloadUpdate(update, dir, { fetch: async () => response }), /contact your administrator/);
    assert.deepEqual(await readdir(dir), []);
  }
  const untrusted = { ...update, asset: { ...update.asset, name: "../file.zip" } };
  await assert.rejects(downloadUpdate(untrusted, dir), /Unknown release package/);
});
