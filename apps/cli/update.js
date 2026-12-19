import {execFile} from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {promisify} from "node:util";
import {checkUpdate, downloadUpdate} from "../../packages/engine/updates.js";

const exec = promisify(execFile);

async function extract(zip, destination, signal) {
  const options = {signal, windowsHide: true, timeout: 60000};
  if (process.platform === "win32") {
    const shell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
      "[IO.Compression.ZipFile]::ExtractToDirectory($env:CODEFACTORY_ZIP,$env:CODEFACTORY_DEST)";
    await exec(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      ...options, env: {...process.env, CODEFACTORY_ZIP: zip, CODEFACTORY_DEST: destination},
    });
  } else {
    await exec("/usr/bin/unzip", ["-q", zip, "-d", destination], options);
  }
}

export async function updateCLI({ currentVersion, install = false, signal }) {
  const release = await checkUpdate("cli", currentVersion, {signal});
  const result = {currentVersion, version: release.version, available: release.available, installed: false, releaseURL: release.releaseURL};
  if (!release.available || !install) return result;
  const launcher = path.resolve(process.argv[1]);
  if (path.basename(launcher) !== "codefactory-launch.cjs")
    throw new Error("Run update --install using the launcher from an extracted CodeFactory CLI release.");
  const root = path.dirname(launcher);
  let staging;
  try {
    staging = await fs.mkdtemp(path.join(root, ".codefactory-stage-"));
    const archive = await downloadUpdate(release, staging, {signal});
    const runtime = path.join(staging, "runtime");
    await fs.mkdir(runtime);
    await extract(archive, runtime, signal);
    const manifest = JSON.parse(await fs.readFile(path.join(runtime, "package.json"), "utf8"));
    if (manifest.name !== "codefactory" || manifest.version !== release.version)
      throw new Error("The CLI package version differs from the release.");
    const {stdout} = await exec(process.execPath, [path.join(runtime, "apps/cli/main.js"), "--version"],
      {windowsHide: true, signal, timeout: 15000});
    if (stdout.trim() !== release.version) throw new Error("The updated CLI failed its startup check.");
    // Both directories live on the same volume. Other CLI processes see either
    // the old runtime or this complete, tested directory, never a partial copy.
    const destination = path.join(root, ".codefactory-version-" + release.version);
    try { await fs.rename(runtime, destination); }
    catch (error) {
      // Another updater may have finished downloading the same version first.
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) ||
          !(await fs.lstat(destination).catch(() => null))?.isDirectory()) throw error;
      const {stdout: installedVersion} = await exec(process.execPath, [launcher, "--version"], {windowsHide: true, signal, timeout: 15000});
      if (installedVersion.trim() !== release.version) throw error;
    }
    return {...result, installed: true};
  } catch (error) {
    throw new Error("CLI update failed. Contact your administrator if it persists. " + error.message);
  } finally {
    if (staging) await fs.rm(staging, {recursive: true, force: true});
  }
}
