import { createHash } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { resolve } from "node:path";

const repository = "https://github.com/LuigiGiaccari/CodeFactory";
const endpoint = "https://api.github.com/repos/LuigiGiaccari/CodeFactory/releases/latest";
const clients = new Map([
  ["desktop-windows", { name: v => `CodeFactory-Desktop-${v}-windows-x64.zip`, limit: 512 * 1024 ** 2 }],
  ["cli", { name: v => `CodeFactory-CLI-${v}.zip`, limit: 64 * 1024 ** 2 }],
  ["vscode", { name: v => `CodeFactory-Editor-${v}.vsix`, limit: 64 * 1024 ** 2 }],
]);
const numericVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function components(version) {
  const match = numericVersion.exec(version);
  if (!match || !match.slice(1).map(Number).every(Number.isSafeInteger)) throw new Error("Invalid release version.");
  return match.slice(1).map(Number);
}

function newerThanInstalled(version, installed) {
  // Published updates are stable. An installed prerelease precedes the stable version of the same number.
  const match = /^(\d+\.\d+\.\d+)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(installed);
  if (!match) throw new Error("Invalid installed version.");
  const current = components(match[1]);
  const latest = components(version);
  for (let i = 0; i < latest.length; ++i) {
    if (latest[i] !== current[i]) return latest[i] > current[i];
  }
  return Boolean(match[2]);
}

function validateAsset(version, asset, spec) {
  components(version);
  if (!asset || asset.name !== spec.name(version) ||
      asset.url !== `${repository}/releases/download/v${version}/${asset.name}` ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > spec.limit ||
      typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
    throw new Error("Invalid release asset address, size or SHA-256 digest.");
  }
}

function requestSignal(options, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
}

/** Look up the latest stable release without reading user settings or provider credentials. */
export async function checkUpdate(client, currentVersion, options = {}) {
  try {
    const spec = clients.get(client);
    if (!spec) throw new Error("Unknown update client.");
    const response = await (options.fetch ?? fetch)(endpoint, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "CodeFactory-Updater", "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error", credentials: "omit", signal: requestSignal(options, 15_000),
    });
    if (!response.ok) throw new Error(`Release service returned HTTP ${response.status}.`);
    const release = await response.json();
    if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string" || !release.tag_name.startsWith("v")) {
      throw new Error("The release service did not return a stable release.");
    }
    const version = release.tag_name.slice(1);
    const available = newerThanInstalled(version, currentVersion);
    const matches = release.assets?.filter(item => item.name === spec.name(version));
    if (matches?.length !== 1 || matches[0].state !== "uploaded") throw new Error("Release package is missing or incomplete.");
    const item = matches[0];
    const asset = { name: item.name, url: item.browser_download_url, size: item.size, sha256: /^sha256:([a-f0-9]{64})$/.exec(item.digest)?.[1] };
    validateAsset(version, asset, spec);
    return { available, version, releaseURL: `${repository}/releases/tag/v${version}`, asset };
  } catch (error) {
    throw new Error(`Cannot check for updates. ${error.message} Retry or contact your administrator.`, { cause: error });
  }
}

const downloadHosts = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
async function fetchPackage(url, options) {
  const signal = requestSignal(options, 180_000);
  for (let i = 0; i <= 4; i++) {
    const response = await (options.fetch ?? fetch)(url, { redirect: "manual", credentials: "omit", signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const target = response.headers.get("location");
    if (!target) throw new Error("Missing package redirect address.");
    const next = new URL(target, url);
    if (next.protocol !== "https:" || next.username || next.password || next.port || !downloadHosts.has(next.hostname)) {
      throw new Error("Unrecognized package download host.");
    }
    url = next.href;
  }
  throw new Error("Too many package redirects.");
}

/** Write into the caller's private staging directory. Never replace an existing file. */
export async function downloadUpdate(update, directory, options = {}) {
  let file, destination, complete = false;
  try {
    const { version, asset } = update;
    const spec = [...clients.values()].find(item => item.name(version) === asset?.name);
    if (!spec) throw new Error("Unknown release package.");
    validateAsset(version, asset, spec);
    destination = resolve(directory, asset.name);
    file = await open(destination, "wx", 0o600);
    const response = await fetchPackage(asset.url, options);
    if (response.status !== 200 || !response.body) throw new Error(`Package service returned HTTP ${response.status}.`);
    let bytes = 0;
    const hash = createHash("sha256");
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > asset.size) throw new Error("Package exceeds the expected size.");
      hash.update(chunk);
      await file.writeFile(chunk);
    }
    if (bytes !== asset.size || hash.digest("hex") !== asset.sha256) throw new Error("Package did not match its published size and SHA-256 digest.");
    await file.close();
    complete = true;
    return destination;
  } catch (error) {
    throw new Error(`Cannot download update. ${error.message} Retry or contact your administrator.`, { cause: error });
  } finally {
    if (file && !complete) {
      try { await file.close(); } finally { await unlink(destination); }
    }
  }
}
