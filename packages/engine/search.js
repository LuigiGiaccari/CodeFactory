import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const excluded = new Set(["node_modules", "dist", "build", "coverage", "target", "__pycache__"]);
const fileLimit = 512 * 1024;
const byteBudget = 32 * 1024 * 1024;
const entryBudget = 20000;

export const searchTool = {
  type: "function", function: { name: "search_workspace",
    description: "Search visible workspace files for literal text, or set mode to path to find filenames. Returns relative paths and, for text, line numbers and snippets. Narrow the query when results are truncated.",
    parameters: { type: "object", properties: { query: { type: "string" },
      mode: { type: "string", enum: ["text", "path"] } }, required: ["query"], additionalProperties: false } },
};

function excludedPart(name) {
  return name.startsWith(".") || excluded.has(name.toLowerCase());
}

async function inCheckout(root) {
  for (let dir = root; ; dir = path.dirname(dir)) {
    try { await fs.lstat(path.join(dir, ".git")); return true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (path.dirname(dir) === dir) return false;
  }
}

async function* candidates(root, signal) {
  if (await inCheckout(root)) {
    // Let Git interpret nested ignore rules and negations. Launch outside the
    // project so Windows cannot pick up a git.exe from the workspace cwd.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
    const searchPath = (process.env.PATH || "").split(path.delimiter).filter(path.isAbsolute);
    let git;
    for (const dir of searchPath) {
      const binary = path.join(dir, process.platform === "win32" ? "git.exe" : "git");
      try {
        const resolved = await fs.realpath(binary);
        const relative = path.relative(root, resolved);
        if (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep)) continue;
        await fs.access(resolved, fs.constants.X_OK);
        git = resolved;
        break;
      } catch (error) { if (!["ENOENT", "EACCES", "ENOTDIR"].includes(error.code)) throw error; }
    }
    if (!git) throw new Error("Install Git on PATH to search this checkout with its ignore rules.");
    let listing;
    try {
      listing = await exec(git, ["--no-optional-locks", "-C", root, "-c", "core.fsmonitor=false",
        "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
        { cwd: path.dirname(git), env, windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024, timeout: 10000 });
    } catch { signal?.throwIfAborted(); throw new Error("Git could not enumerate this checkout within the search limit."); }
    for (const name of new Set(listing.stdout.split("\0"))) {
      if (name && !name.split("/").some(excludedPart)) yield name;
    }
    return;
  }

  const dirs = [""];
  let entries = 0;
  while (dirs.length) {
    const dir = dirs.pop();
    const absolute = path.join(root, dir);
    if (path.relative(absolute, await fs.realpath(absolute)) !== "") continue;
    // Never descend into a separate checkout while searching its parent folder.
    if (dir && await fs.lstat(path.join(absolute, ".git")).then(() => true, error => {
      if (error.code !== "ENOENT") throw error;
      return false;
    })) continue;
    for await (const entry of await fs.opendir(absolute)) {
      signal?.throwIfAborted();
      if (++entries > entryBudget) { yield null; return; }
      if (excludedPart(entry.name) || entry.isSymbolicLink()) continue;
      const name = dir ? dir + "/" + entry.name : entry.name;
      if (entry.isDirectory()) dirs.push(name);
      else if (entry.isFile()) yield name;
    }
  }
}

export async function searchWorkspace({ query, mode = "text" }, root, signal) {
  signal?.throwIfAborted();
  if (typeof query !== "string" || !query.trim() || query.length > 256 || /[\0\r\n]/u.test(query))
    throw new Error("Use a single-line literal search of 1 to 256 characters.");
  if (mode !== "text" && mode !== "path") throw new Error("Choose text or path search.");
  const matches = [];
  let bytes = 0, entries = 0, truncated = false;
  const buffer = Buffer.allocUnsafe(fileLimit + 1);
  for await (const name of candidates(root, signal)) {
    signal?.throwIfAborted();
    if (!name || ++entries > entryBudget) { truncated = true; break; }
    if (mode === "path" && !name.toLowerCase().includes(query.toLowerCase())) continue;
    const file = path.resolve(root, name);
    try {
      const relative = path.relative(root, file);
      if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep) ||
          path.relative(file, await fs.realpath(file)) !== "") continue;
      const stat = await fs.lstat(file);
      if (!stat.isFile()) continue;
      if (mode === "path") matches.push({ path: name });
      else if (stat.size <= fileLimit) {
        if (bytes + stat.size > byteBudget) { truncated = true; break; }
        const handle = await fs.open(file, "r");
        let length = 0;
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev ||
              path.relative(file, await fs.realpath(file)) !== "") continue;
          while (length < buffer.length) {
            const read = await handle.read(buffer, length, buffer.length - length, length);
            if (!read.bytesRead) break;
            length += read.bytesRead;
          }
        } finally { await handle.close(); }
        bytes += length;
        const data = buffer.subarray(0, length);
        if (length > fileLimit || data.includes(0)) continue;
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { continue; }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const at = lines[i].indexOf(query);
          if (at < 0) continue;
          matches.push({ path: name, line: i + 1, text: lines[i].slice(Math.max(at - 80, 0), at + query.length + 80) });
          if (matches.length === 50) break;
        }
      }
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error;
    }
    if (matches.length === 50) { truncated = true; break; }
  }
  return JSON.stringify({ matches, truncated });
}
