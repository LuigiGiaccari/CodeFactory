import {createHash} from "node:crypto";
import {constants} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {relativeRulePath} from "../../packages/engine/rules.js";

async function snapshot(root, directory) {
  const entries = new Map();
  const buffer = Buffer.allocUnsafe(128 * 1024);
  async function visit(file) {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) return;
    if (path.relative(file, await fs.realpath(file)) !== "") return;
    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(file)).sort()) {
        if (name.toLowerCase() !== ".git") await visit(path.join(file, name));
      }
      return;
    }
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw Error("Artifact changed before it could be read: " + file);
      const hash = createHash("sha256");
      let size = 0;
      while (true) {
        const {bytesRead} = await handle.read(buffer);
        if (!bytesRead) break;
        size += bytesRead;
        hash.update(buffer.subarray(0,bytesRead));
      }
      const after = await handle.stat();
      if (opened.size !== size || after.size !== size || after.mtimeMs !== opened.mtimeMs)
        throw Error("Artifact changed while being read: " + file);
      const name = path.relative(root,file).split(path.sep).join("/");
      entries.set(name,{path:name,size,sha256:hash.digest("hex")});
    } finally { await handle.close(); }
  }
  let current = root;
  for (const part of directory.split("/")) {
    current = path.join(current,part);
    const stat = await fs.lstat(current).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!stat) return entries; // The run can create the requested directory.
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(current,await fs.realpath(current)) !== "")
      throw Error("Choose an artifact directory inside the workspace without symbolic links.");
  }
  await visit(current);
  return entries;
}

export async function trackArtifacts(workspace, requested) {
  const root = await fs.realpath(workspace || process.cwd());
  const directory = relativeRulePath(requested);
  if (process.platform === "win32" && directory !== "." && directory.split("/").some(part => /[. ]$/.test(part)))
    throw Error("Use an unambiguous workspace-relative artifact directory.");
  const before = await snapshot(root,directory);
  return async () => {
    const after = await snapshot(root,directory);
    return [...after.values()].filter(item => item.sha256 !== before.get(item.path)?.sha256);
  };
}
