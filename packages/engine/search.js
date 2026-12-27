import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { findExecutable, toolEnvironment } from "./program.js";
import { validText } from "./text-file.js";

const exec = promisify(execFile);
const excluded = new Set(["node_modules", "dist", "build", "coverage", "target", "__pycache__"]);
const fileLimit = 512 * 1024;
const selectedFileLimit = 8 * 1024 * 1024;
const byteBudget = 32 * 1024 * 1024;
const entryBudget = 20000;
const matchLimit = 50;

export const searchTool = {
  type: "function", function: { name: "search_workspace",
    description: "Search visible workspace files for literal text, or use path mode to find filenames. Exact names rank first. Narrow truncated results with folder or fileGlob.",
    parameters: { type: "object", properties: { query: { type: "string" },
      mode: { type: "string", enum: ["text", "path"] },
      folder: { type: "string", description: "Workspace-relative folder to search recursively." },
      fileGlob: { type: "string", description: "Case-insensitive filename pattern, e.g. *.test.js. * matches any characters and ? matches one." }
    }, required: ["query"], additionalProperties: false } },
};

export function excludedPart(name) {
  return name.startsWith(".") || excluded.has(name.toLowerCase());
}

async function inCheckout(root) {
  for (let dir = root; ; dir = path.dirname(dir)) {
    try { await fs.lstat(path.join(dir, ".git")); return true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (path.dirname(dir) === dir) return false;
  }
}

export class MissingSearchFolder extends Error {}

async function searchFolder(root, folder) {
  if (typeof folder !== "string" || folder.length > 1024 || /^[\\/]|[:\p{Cc}]/u.test(folder))
    throw new Error("Choose a visible, workspace-relative search folder.");
  const parts = folder.split(/[\\/]/).filter(part => part && part !== ".");
  let directory = root;
  for (const part of parts) {
    if (excludedPart(part)) throw new Error("Choose a visible, workspace-relative search folder.");
    directory = path.join(directory, part);
    const stat = await fs.lstat(directory).catch(error => {
      if (error.code === "ENOENT") throw new MissingSearchFolder("Search folder not found in this workspace.");
      throw error;
    });
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, await fs.realpath(directory)) !== "")
      throw new Error("Choose a regular workspace folder without symbolic links.");
    try { await fs.lstat(path.join(directory, ".git")); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    throw new Error("Open the nested checkout as its own workspace to search it.");
  }
  return parts.join("/");
}

// Match a basename without translating a user pattern to a backtracking regex.
export function filenameFilter(pattern) {
  if (pattern === undefined) return () => true;
  if (typeof pattern !== "string" || !pattern.trim() || pattern.length > 256 || /[\\/:\p{Cc}]/u.test(pattern))
    throw new Error("Use a filename glob of 1 to 256 characters without a directory. Set folder separately.");
  const glob = Array.from(pattern.toLowerCase());
  return name => {
    const chars = Array.from(path.posix.basename(name).toLowerCase());
    let pos = 0, token = 0, star = -1, restart = 0;
    while (pos < chars.length) {
      if (glob[token] === "*") { star = token++; restart = pos; }
      else if (glob[token] === "?" || glob[token] === chars[pos]) { token++; pos++; }
      else if (star >= 0) { token = star + 1; pos = ++restart; }
      else return false;
    }
    while (glob[token] === "*") token++;
    return token === glob.length;
  };
}

async function* candidates(root, folder, signal, selectedPath) {
  if (await inCheckout(root)) {
    // Let Git interpret nested ignore rules and negations. Launch outside the
    // project so Windows cannot pick up a git.exe from the workspace cwd.
    let git;
    try { git = await findExecutable("git", root, { outsideWorkspace: true }); }
    catch { throw new Error("Install Git on PATH to search this checkout with its ignore rules."); }
    let listing;
    try {
      listing = await exec(git, ["--no-optional-locks", "--literal-pathspecs", "-C", root, "-c", "core.fsmonitor=false",
        "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", selectedPath || folder || "."],
        { cwd: path.dirname(git), env: toolEnvironment(), windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024, timeout: 10000 });
    } catch { signal?.throwIfAborted(); throw new Error("Git could not enumerate this checkout within the search limit."); }
    for (const name of new Set(listing.stdout.split("\0"))) {
      if (name && (!selectedPath || name === selectedPath) && !name.split("/").some(excludedPart)) yield name;
    }
    return;
  }

  if (selectedPath) { yield selectedPath; return; }
  const dirs = [folder];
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

export async function searchWorkspace({ query, mode = "text", folder = ".", fileGlob }, root, signal, {previewLocations = false, selectedPath, pageSize = matchLimit, cursor, matchCase = true, wholeWord = false} = {}) {
  signal?.throwIfAborted();
  if (typeof query !== "string" || !query.trim() || query.length > 256 || /[\0\r\n]/u.test(query))
    throw new Error("Use a single-line literal search of 1 to 256 characters.");
  if (mode !== "text" && mode !== "path") throw new Error("Choose text or path search.");
  const patterns=previewLocations && typeof fileGlob==="string" && fileGlob.includes(",") ?
    fileGlob.split(",").map(token=>token.trim()) : [fileGlob];
  if (patterns.length>1 && (fileGlob.length>256 || patterns.includes("")))
    throw Error("Separate filename patterns with commas, for example *.js, *.ts. Remove empty patterns.");
  const ignore=pattern=>previewLocations && typeof pattern==="string" && pattern.startsWith("!");
  if (previewLocations && patterns.includes("!")) throw Error("Enter a filename pattern after ! to exclude files.");
  const excludedPaths=[];
  const exclusions=patterns.filter(ignore).map(pattern=>{
    const value=pattern.slice(1).replaceAll("\\","/");
    if (!value.includes("/")) return filenameFilter(value);
    const parts=value.split("/");
    if (value.length>256 || parts.some(p=>!p || p==="." || p===".."))
      throw Error("Use a workspace-relative exclusion such as !east/urgent.js.");
    const tests=parts.map(filenameFilter);
    return path=>{
      const segments=path.split("/");
      if (segments.length!==tests.length || !tests.every((match,i)=>match(segments[i]))) return false;
      if (excludedPaths.length<10) excludedPaths.push(path);
      return true;
    };
  });
  const matchers=patterns.filter(pattern=>!ignore(pattern)).map(filenameFilter);
  const includeFile=name=>(!matchers.length || matchers.some(match=>match(name))) && !exclusions.some(match=>match(name));
  if (selectedPath !== undefined && (!previewLocations || mode !== "text" || typeof selectedPath !== "string" ||
      selectedPath.split("/").some(part => !part || excludedPart(part) || /[\\:\p{Cc}]/u.test(part))))
    throw new Error("Choose a visible file in the current workspace.");
  const scope = await searchFolder(root, selectedPath ? path.posix.dirname(selectedPath) : folder);
  // Both Git and the directory walker return slash-delimited relative names.
  const pathQuery = query.split(path.sep).join("/");
  const lowerQuery = (pathQuery.replace(/^(?:\.\/)+/,"") || pathQuery).toLowerCase();
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const pattern = wholeWord ? "(?<![$\\p{ID_Continue}])" + literal + "(?![$\\p{ID_Continue}])" : literal;
  const matcher = new RegExp(pattern,matchCase ? "gu" : "giu");
  // Only rank identifiers or qualified identifiers. Other queries stay literal.
  const isSymbol = /^[$_\p{ID_Start}][$\p{ID_Continue}]*(?:(?:\.|::)[$_\p{ID_Start}][$\p{ID_Continue}]*)*$/u.test(query);
  const exactSymbol = mode === "text" && isSymbol
    ? new RegExp("(?<![$\\p{ID_Continue}])" + query.replace(/[.$]/g, "\\$&") + "(?![$\\p{ID_Continue}])", "u")
    : null;
  const groups = [[], [], []];
  let totalMatches = 0;
  function add(rank, match) {
    totalMatches++;
    if (groups[rank].length < matchLimit) groups[rank].push(match);
  }
  const full = () => groups[0].length === matchLimit && totalMatches > matchLimit;
  let bytes = cursor?.bytesBeforeFile || 0, entries = 0, truncated = false, nextCursor;
  let resuming = Boolean(cursor);
  const changed = () => Error("The search results changed. Search again.");
  const limit = selectedPath ? selectedFileLimit : fileLimit;
  const buffer = Buffer.allocUnsafe(limit + 1);
  const skippedPaths = [];
  let skippedCount = 0, searchedFile = false, throughLine = 0, byteLimited = false, limitReason;
  for await (const name of candidates(root, scope, signal, selectedPath)) {
    signal?.throwIfAborted();
    if (!name || ++entries > entryBudget) { truncated = true; limitReason = "entry"; break; }
    if (resuming && name !== cursor.path) continue;
    if (!includeFile(name) || mode === "path" && !name.toLowerCase().includes(lowerQuery)) continue;
    const file = path.resolve(root, name);
    try {
      const relative = path.relative(root, file);
      if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep) ||
          path.relative(file, await fs.realpath(file)) !== "") continue;
      const stat = await fs.lstat(file);
      // Match the desktop preview's fileRevision so excerpts can be checked against the search.
      const revision = [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(":");
      if (resuming && revision !== cursor.revision) throw changed();
      if (!stat.isFile() || (previewLocations && stat.nlink !== 1)) continue;
      if (mode === "path") {
        const base = path.posix.basename(name).toLowerCase();
        const exact = base === lowerQuery || name.toLowerCase() === lowerQuery;
        const stem = path.posix.parse(base).name === lowerQuery;
        add(exact ? 0 : stem ? 1 : 2, { path: name });
      }
      else if (selectedPath || stat.size <= fileLimit) {
        if (!selectedPath && bytes + stat.size > byteBudget) { truncated = true; limitReason = "bytes"; break; }
        const handle = await fs.open(file, "r");
        let length = 0;
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || (previewLocations && opened.nlink !== 1) || opened.ino !== stat.ino || opened.dev !== stat.dev ||
              path.relative(file, await fs.realpath(file)) !== "") continue;
          while (length < buffer.length && length < opened.size) {
            signal?.throwIfAborted();
            const read = await handle.read(buffer, length, Math.min(64 * 1024, buffer.length - length), length);
            if (!read.bytesRead) break;
            length += read.bytesRead;
          }
          const current = await handle.stat();
          if (current.size !== opened.size || current.ctimeMs !== opened.ctimeMs ||
              previewLocations && (current.nlink !== 1 || path.relative(file, await fs.realpath(file)) !== "")) {
            if (selectedPath) throw new Error("The file changed during the search. Search again.");
            continue;
          }
        } finally { await handle.close(); }
        bytes += length;
        if (length > limit && !selectedPath) { skippedCount++; continue; }
        byteLimited = length > limit;
        const data = buffer.subarray(0, Math.min(length, limit));
        if (data.includes(0)) continue;
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(data,{stream:byteLimited}); } catch { continue; }
        if (previewLocations && !validText(text)) continue;
        searchedFile = true;
        // Stop at the last complete line of a bounded prefix. Iterate without
        // allocating an array of millions of empty lines for newline-heavy files.
        const resume = resuming ? cursor : undefined;
        resuming = false;
        let start = resume?.lineStart || 0, number = resume ? resume.line - 1 : 0;
        const endings = /\r\n|[\r\n]/g;
        endings.lastIndex = start;
        while (start < text.length) {
          const lineStart = start;
          const ending = endings.exec(text);
          if (!ending && byteLimited) break;
          const line = text.slice(start,ending?.index ?? text.length);
          start = ending ? endings.lastIndex : text.length;
          number++;
          if (selectedPath && number % 16384 === 0) {
            await new Promise(resolve => setImmediate(resolve));
            signal?.throwIfAborted();
          }
          if (selectedPath) throughLine = number;
          matcher.lastIndex = resume?.line === number ? resume.offset : 0;
          let occurrence = matcher.exec(line);
          if (!occurrence) continue;
          // Only complete, bounded lines can be offered for recovery after a
          // file changes. Include a little adjacent context for disambiguation.
          const anchor=previewLocations && line.length<=512 ? {
            text:line,
            before:text.slice(Math.max(0,lineStart-66),lineStart).replace(/\r?\n$|\r$/,"").split(/\r\n?|\n/).at(-1).slice(-64),
            after:text.slice(start,start+64).split(/\r\n?|\n/)[0]
          } : undefined;
          const whole = !previewLocations && exactSymbol?.exec(line);
          do {
            const at = whole ? whole.index : occurrence.index;
            if (previewLocations && totalMatches === pageSize) {
              nextCursor = {path:name,line:number,lineStart,offset:at,revision,bytesBeforeFile:bytes-length};
              break;
            }
            const snippetStart = Math.max(at - 80, 0);
            const match = { path: name, line: number, text: line.slice(snippetStart, at + query.length + 80) };
            if (previewLocations) Object.assign(match,{column:at+1,snippetOffset:at-snippetStart,revision,anchor});
            add(!previewLocations && exactSymbol && !whole ? 1 : 0, match);
            if (!previewLocations || full()) break;
            occurrence = matcher.exec(line);
          } while (occurrence);
          if (nextCursor || full()) break;
        }
      } else if (previewLocations) {
        skippedCount++;
        if (skippedPaths.length < 50) skippedPaths.push(name);
      }
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error;
    }
    if (nextCursor || full()) break;
  }
  if (resuming) throw changed();
  if (selectedPath && !searchedFile) throw new Error("Choose a visible, non-ignored UTF-8 workspace file without aliases.");
  return JSON.stringify({ matches: groups.flat().slice(0, matchLimit), truncated: truncated || Boolean(nextCursor) || totalMatches > matchLimit || byteLimited,
    ...(nextCursor ? {nextCursor} : {}),
    ...(excludedPaths.length ? {excludedPaths} : {}),
    ...(previewLocations && skippedCount ? {skippedCount,skippedPaths} : {}),
    ...(previewLocations && limitReason ? {limitReason} : {}),
    ...(selectedPath ? {throughLine,byteLimited} : {}) });
}
