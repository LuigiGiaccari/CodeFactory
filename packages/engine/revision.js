import path from "node:path";
import { git } from "./worktrees.js";
import { excludedPart, filenameFilter } from "./search.js";
import { readBounds, textLimit, validText } from "./text-file.js";

const hash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const searchLimit = 50;

function relativePath(value, folder = false) {
  if (typeof value !== "string" || !value.trim() || /[:\p{Cc}]/u.test(value) || /^[\\/]/.test(value))
    throw Error("Choose a relative path inside the selected workspace.");
  const parts = value.split(/[\\/]/).filter(part => part && part !== ".");
  if ((!folder && !parts.length) || parts.some(part => part === ".." || part.toLowerCase() === ".git" || (folder && excludedPart(part))))
    throw Error("Choose a relative path inside the selected workspace.");
  return parts.join("/") || ".";
}

async function readBlob(run, commit, args) {
  const file = relativePath(args.path);
  const range = readBounds(args);
  const entry = await run(["ls-tree","-l","-z",commit,"--",file]);
  const metadata = /^(?:100644|100755) blob ([a-f0-9]+) +(\d+)\t/.exec(entry);
  if (!metadata || entry.slice(metadata[0].length) !== file + "\0")
    throw Error("No regular file at that path in the requested Git revision.");
  const size = Number(metadata[2]);
  if (!range && size > textLimit) throw Error("File exceeds the full-text limit. Use startLine and endLine.");
  if (size > 64 * 1024 * 1024) throw Error("Revision reads support blobs up to 64 MiB.");
  const bytes = await run(["cat-file","blob",metadata[1]],{binary:true,maxBuffer:Math.max(size,1)});
  let text;
  try { text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes); }
  catch { throw Error("Select a valid UTF-8 text file."); }
  if (!validText(text)) throw Error("Select a UTF-8 text file without binary content.");
  if (range) {
    let number = 1, start = 0, end = 0;
    const endings = /\r\n|[\r\n]/g;
    while (number <= range.last) {
      if (number === range.first) start = end;
      const ending = endings.exec(text);
      if (!ending) { end = text.length; break; }
      end = endings.lastIndex;
      if (end === text.length) break;
      number++;
    }
    if (number < range.first) throw Error("Range starts beyond the end of the file.");
    text = text.slice(start,end);
    if (Buffer.byteLength(text) > textLimit) throw Error("Choose a smaller line range (up to 512 KiB).");
  }
  return "Git " + commit + " " + file + "\n" + text;
}

async function searchTree(run, commit, {query,mode = "text",folder = ".",fileGlob}) {
  if (typeof query !== "string" || !query.trim() || query.length > 256 || /[\0\r\n]/.test(query))
    throw Error("Use a single-line literal search of 1 to 256 characters.");
  if (!["text","path"].includes(mode)) throw Error("Choose text or path search.");
  const scope = relativePath(folder,true), include = filenameFilter(fileGlob);
  const visible = file => !file.split("/").some(excludedPart) && include(file);
  const matches = [];
  let truncated = false;
  if (mode === "path") {
    const listing = await run(["ls-tree","-r","-z",commit,"--",scope]);
    const needle = query.replaceAll("\\","/").toLowerCase();
    const ranked = [[],[],[]];
    let count = 0;
    for (const entry of listing.split("\0")) {
      const match = /^100(?:644|755) blob [a-f0-9]+\t(.+)$/s.exec(entry);
      if (!match || !visible(match[1])) continue;
      const file = match[1].toLowerCase();
      if (!file.includes(needle)) continue;
      const base = path.posix.parse(file);
      const group = ranked[file === needle || base.base === needle ? 0 : base.name === needle ? 1 : 2];
      if (group.length < searchLimit) group.push({path:match[1]});
      count++;
    }
    matches.push(...ranked.flat().slice(0,searchLimit));
    truncated = count > searchLimit;
  } else {
    let output;
    try {
      output = await run(["-c","grep.fullName=false","grep","--no-color","--no-heading","--no-break","--no-column",
        "--no-recurse-submodules","--no-textconv","-n","-z","-I","-F","-e",query,commit,"--",scope]);
    } catch (error) {
      if (error.code !== 1) throw error;
      output = "";
    }
    for (const row of output.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)) {
      if (!row[1].startsWith(commit + ":")) continue;
      const file = row[1].slice(commit.length+1), line = row[3].replace(/\r$/,"");
      if (!visible(file) || !validText(line)) continue;
      if (matches.length === searchLimit) { truncated = true; break; }
      const at = line.indexOf(query);
      matches.push({path:file,line:Number(row[2]),text:line.slice(Math.max(0,at-80),at+query.length+80)});
    }
  }
  return JSON.stringify({commit,matches,truncated});
}

export async function inspectRevision(name,args,root,signal) {
  const ref = args.revision;
  if (typeof ref !== "string" || !ref || ref.length > 256 || /^[-/]|[\s\p{Cc}:~^?*\\[]/u.test(ref) ||
      ref.includes("..") || ref.includes("@{"))
    throw Error("Choose a local Git branch, tag or commit such as origin/stage.");
  const run = async (argv,options) => {
    signal?.throwIfAborted();
    try {
      return await git(root,["--literal-pathspecs",...argv],{signal,maxBuffer:8*1024*1024,
        env:{GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:""},...options});
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw Error("Too many results. Narrow the search folder or query.");
      throw error;
    }
  };
  if ((await run(["rev-parse","--is-inside-work-tree"])).trim() !== "true") throw Error("Select a Git working tree.");
  let commit;
  try { commit = (await run(["rev-parse","--verify","--end-of-options",ref+"^{commit}"])).trim(); }
  catch (error) {
    if (error.code === 128) throw Error("Git revision is unavailable locally. Check the name or fetch it with an authorized command.");
    throw error;
  }
  if (!hash.test(commit)) throw Error("Could not resolve a single Git commit.");
  return name === "read_file" ? readBlob(run,commit,args) : searchTree(run,commit,args);
}
