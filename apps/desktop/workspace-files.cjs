const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { randomUUID } = require("node:crypto");
const {fileURLToPath} = require("node:url");
const path = require("node:path");

const previewLimit = 64 * 1024;
const entryLimit = 500;
const scanLimit = 4096;
const cursors = new Map();
const cursorLifetime = 10 * 60 * 1000;

function allowedName(name) {
  if (!name || name === "." || name === ".." || name.toLowerCase() === ".git") return false;
  if (/[:/\\\p{Cc}]/u.test(name)) return false;
  // Win32 also accepts trailing dots/spaces and device names as path aliases.
  return process.platform !== "win32" ||
    !(/[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name));
}

async function locate(workspace, ref, directory) {
  if (typeof workspace !== "string" || !path.isAbsolute(workspace)) throw Error("Choose a workspace first.");
  if (typeof ref !== "string" || ref.length > 32768 || (!directory && !ref) ||
      (ref && !ref.split("/").every(allowedName))) throw Error("Choose a path inside the current workspace.");
  const root = await fs.realpath(workspace);
  if (root.split(path.sep).some(name => name.toLowerCase() === ".git")) throw Error("Git metadata is unavailable in the file tree.");
  const file = path.join(root, ref);
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || path.relative(file, await fs.realpath(file)) !== "")
    throw Error("Linked paths are unavailable in the file tree.");
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
    throw Error(directory ? "Choose a workspace folder." : "Choose a regular workspace file without aliases.");
  return {file, stat};
}

function readableError(error, missing = "The workspace path no longer exists. Refresh the file tree.") {
  if (["ENOENT", "ENOTDIR", "ESTALE"].includes(error.code)) return Error(missing);
  if (["EPERM", "EACCES"].includes(error.code)) return Error("Permission denied reading this workspace path.");
  if (error.code) return Error("Could not read the workspace path.");
  return error;
}

// Discover normal checkouts, without following a .git link or gitfile to metadata
// outside the selected folder. Never invoke Git in every folder in a workspace.
async function repositoryMarker(folder) {
  const marker = path.join(folder,".git");
  const stat = await fs.lstat(marker).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return "absent";
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(marker,await fs.realpath(marker)))
    return "linked";
  return (await fs.lstat(path.join(marker,"HEAD"))).isFile() ? "repository" : "invalid";
}

async function discoverDiffRepositories(workspace,signal) {
  const repositories = [], parents = [""];
  let scanned = 0, folders = 0, limited = false;
  // Breadth first so a large build folder cannot hide its siblings.
  scan: for (const parent of parents) {
    let dir;
    try { dir = await fs.opendir((await locate(workspace,parent,true)).file); }
    catch (error) {
      if (!parent) throw readableError(error);
      continue;
    }
    for await (const entry of dir) {
      signal?.throwIfAborted();
      if (++scanned > scanLimit) { limited = true; break scan; }
      if (!entry.isDirectory() || entry.isSymbolicLink() || !allowedName(entry.name)) continue;
      if (++folders > entryLimit) { limited = true; break scan; }
      const ref = parent ? parent+"/"+entry.name : entry.name;
      try {
        const {file} = await locate(workspace,ref,true);
        const marker = await repositoryMarker(file);
        if (marker === "repository") repositories.push(ref);
        else if (marker === "absent" && !parent) parents.push(ref);
      } catch { /* Skip inaccessible entries and folders removed during the scan. */ }
    }
  }
  return {repositories:repositories.sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})),limited};
}

async function diffRepositoryRoot(workspace,ref) {
  if (typeof ref !== "string" || !ref || ref.split("/").length > 2)
    throw Error("Choose a repository inside the current folder.");
  try {
    const {file} = await locate(workspace,ref,true);
    if (await repositoryMarker(file) === "repository") return file;
  } catch (error) { throw readableError(error); }
  throw Error("The selected repository is unavailable. Refresh file diffs.");
}

function takeCursor(token) {
  const held = cursors.get(token);
  if (!held) return;
  cursors.delete(token);
  clearTimeout(held.timer);
  return held.page;
}

function expireCursor(token) {
  const page = takeCursor(token);
  if (page) void page.dir.close().catch(() => {});
}

function retainPage(page) {
  // Keep the OS directory iterator so loading later pages never enumerates an
  // earlier page again. Abandoned panels release their handles automatically.
  if (cursors.size >= 32) expireCursor(cursors.keys().next().value);
  const token = randomUUID();
  const timer = setTimeout(expireCursor,cursorLifetime,token);
  timer.unref();
  cursors.set(token,{page,timer});
  return token;
}

function sameDirectory(page, current) {
  const a = page.stat, b = current.stat;
  return path.relative(page.file,current.file) === "" && a.dev === b.dev && a.ino === b.ino &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function listDirectory(workspace, ref = "", cursor) {
  let page, nextCursor;
  try {
    if (cursor != null) {
      const held = cursors.get(cursor);
      if (!held || held.page.workspace !== workspace || held.page.ref !== ref)
        throw Error("This folder page expired. Refresh the file tree.");
      page = takeCursor(cursor);
    }
    const current = await locate(workspace,ref,true);
    if (page && !sameDirectory(page,current)) throw Error("The folder changed. Refresh the file tree.");
    if (!page) page = {...current,workspace,ref,dir:await fs.opendir(current.file)};
    const entries = [];
    if (page.next) {
      entries.push(page.next);
      page.next = undefined;
    }
    let done = false;
    for (let seen = 0; seen < scanLimit; seen++) {
      const entry = await page.dir.read();
      if (!entry) { done = true; break; }
      if (!allowedName(entry.name) || entry.isSymbolicLink() || !(entry.isDirectory() || entry.isFile())) continue;
      const item = {name:entry.name, path:ref ? ref + "/" + entry.name : entry.name,
        kind:entry.isDirectory() ? "directory" : "file"};
      if (entries.length === entryLimit) { page.next = item; break; }
      entries.push(item);
    }
    if (!sameDirectory(page,await locate(workspace,ref,true)))
      throw Error("The folder changed while reading. Refresh the file tree.");
    entries.sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name,undefined,{numeric:true}));
    nextCursor = done ? null : retainPage(page);
    return {path:ref, entries, truncated:!done, nextCursor};
  } catch (error) { throw readableError(error); }
  finally { if (page && !nextCursor) await page.dir.close(); }
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs && b.isFile() && b.nlink === 1;
}

function quickFileQuery(input) {
  if (typeof input !== "string" || input.length > 32768) throw Error("Enter a valid filename or path.");
  let query = input.trim().replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
  // Explorer's Copy as path surrounds the filename with double quotes.
  const quoted = /^"([^"]+)"(:.*)?$/s.exec(query);
  if (quoted && path.isAbsolute(quoted[1])) query = quoted[1] + (quoted[2] || "");
  if (!query) return {name:""};
  // The drive colon belongs to the path. Only trailing fields describe a location.
  const [,name,number,end,column] = /^([a-z]:\/[^:]*|[^:]*)(?::([^:-]*)(?:-([^:]*))?)?(?::(.*))?$/is.exec(query);
  const positive = value => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
  if (number !== undefined && (!positive(number) || Number(number) > Number.MAX_SAFE_INTEGER-128))
    throw Error("Enter a positive line number after the colon.");
  if (end !== undefined && (!positive(end) || Number(end)<Number(number) || Number(end)-Number(number)>=256 || column!==undefined))
    throw Error("Use path:13-14 for a range of up to 256 lines, with the last line at or after the first.");
  if (column !== undefined && !positive(column))
    throw Error("Enter a positive column number after the second colon.");
  if (name.split("/").includes("..") || /^\/\/[?.]\//.test(name)) throw Error("Choose a file inside the current workspace or a chat folder.");
  const absolute = path.isAbsolute(name);
  if (!absolute && (name.length>256 || !name || !name.replace(/\/$/,"").split("/").every(allowedName)))
    throw Error("Enter a workspace-relative filename or path of up to 256 characters.");
  const location = {line:number === undefined ? undefined : Number(number), ...(column !== undefined && {column:Number(column)}),
    ...(end !== undefined && {endLine:Number(end)})};
  return {name,absolute,location};
}

function relativeToFolder(root,file) {
  const relative=path.relative(root,file);
  return relative && !path.isAbsolute(relative) && relative.split(path.sep).every(allowedName) ? relative.split(path.sep).join("/") : undefined;
}

async function findFiles(workspace, input, searchWorkspace, signal) {
  const {name,absolute,location}=quickFileQuery(input);
  if (!name) return {paths:[],truncated:false};
  if (absolute) {
    const ref=relativeToFolder(workspace,name);
    if (!ref) throw Error("This path is outside the current workspace or available chat folders.");
    signal?.throwIfAborted();
    const item=await locate(workspace,ref,false).catch(error=>{throw readableError(error,"No file exists at this workspace path.");});
    const matchPath=path.relative(await fs.realpath(workspace),await fs.realpath(item.file)).split(path.sep).join("/");
    return {paths:[matchPath],matchPath,...location,truncated:false};
  }
  const root = (await locate(workspace,"",true)).file;
  signal?.throwIfAborted();
  // An exact path is usable even for an ignored file or a very large project.
  const exact = await locate(root,name,false).then(
    async ({file}) => path.relative(root,await fs.realpath(file)).split(path.sep).join("/"),() => undefined);
  if (exact && name.includes("/")) return {paths:[exact],...location,truncated:false};
  let listing;
  try { listing = await searchWorkspace({query:name,mode:"path"},root,signal); }
  catch (error) {
    signal?.throwIfAborted();
    if (exact) return {paths:[exact],...location,truncated:true};
    throw error;
  }
  const {matches,truncated} = JSON.parse(listing);
  const paths = exact ? [exact] : [];
  for (const match of matches) {
    signal?.throwIfAborted();
    // The workspace tree and preview additionally exclude aliases and device names.
    if (paths.includes(match.path) || !await locate(root,match.path,false).then(() => true,() => false)) continue;
    paths.push(match.path);
  }
  return {paths,...location,truncated};
}

async function findText(workspace, query, searchWorkspace, signal, selectedPath, {folder,fileGlob,matchCase,wholeWord} = {}, cursor, pageSize) {
  if (query === "") return {matches:[],truncated:false};
  const root = (await locate(workspace,"",true)).file;
  if (selectedPath !== undefined) await locate(root,selectedPath,false);
  const result = JSON.parse(await searchWorkspace({query,mode:"text",folder,fileGlob},root,signal,{previewLocations:true,selectedPath,cursor,pageSize,matchCase,wholeWord}));
  // Enforce the preview's path restrictions before displaying snippets.
  const allowed = new Set();
  for (const ref of new Set([...result.matches.map(match => match.path),...(result.skippedPaths || []),...(result.excludedPaths || [])])) {
    signal?.throwIfAborted();
    if (await locate(root,ref,false).then(() => true,() => false)) allowed.add(ref);
  }
  if (result.excludedPaths) result.excludedPaths=result.excludedPaths.filter(ref=>allowed.has(ref));
  if (result.skippedPaths) result.skippedPaths = result.skippedPaths.filter(ref => allowed.has(ref));
  return {...result,matches:result.matches.filter(match => allowed.has(match.path))};
}

// Only the primary and the conversation's saved read roots are passed here.
// Paths sent by the renderer must match an entry before any filesystem access.
function searchRepositories(workspace,secondary = []) {
  const roots = [workspace,...secondary];
  const parts = roots.map(root => {
    const segments = root.replaceAll("\\","/").split("/").filter(Boolean).map(part => {
      if (/^[A-Za-z]:$/.test(part)) return "Drive " + part[0].toUpperCase();
      return part.replace(/[:\p{Cc}]/gu,"_").replace(/^\.git$/i,"git directory");
    });
    return segments.length ? segments : ["Filesystem root"];
  });
  const labels = new Set();
  return roots.map((root,i) => {
    let depth = 1;
    while (depth < parts[i].length && parts.some((other,j) =>
      i !== j && other.slice(-depth).join("/").toLowerCase() === parts[i].slice(-depth).join("/").toLowerCase())) depth++;
    const base = parts[i].slice(-depth).join("/");
    let repositoryLabel = base;
    for (let suffix=2; labels.has(repositoryLabel.toLowerCase()); suffix++) repositoryLabel = base+" ("+suffix+")";
    labels.add(repositoryLabel.toLowerCase());
    return {repository:i ? root : "",repositoryLabel};
  });
}

async function findInRepositories(request,folders,searchWorkspace,signal,checkRoot,cursor) {
  const text = request.action === "findText", all = request.allRepositories === true;
  let selected = all ? folders : folders.filter(item => item.repository === (request.repository || ""));
  if (!selected.length || (all && (request.repository || request.selectedPath)))
    throw Error("Choose a search folder from this conversation.");
  // A copied reference identifies its chat folder by display label, never by
  // a machine-specific absolute path. Resolve it only against permitted roots.
  const qualified = !text && typeof request.query==="string" && /^([^:]+)::(.+)$/.exec(request.query);
  const input = qualified ? qualified[2] : request.query;
  const query=text ? undefined : quickFileQuery(input);
  if (qualified) {
    selected=folders.filter(item=>item.repositoryLabel===qualified[1]);
    if (!selected.length || query.absolute) throw Error("Choose a relative path in an available chat folder.");
  }
  if (query?.absolute) {
    // An absolute path names its own repository. Prefer the innermost allowed root.
    const owner=folders.filter(item=>relativeToFolder(item.root,query.name)).sort((a,b)=>b.root.length-a.root.length)[0];
    if (!owner) throw Error("This path is outside the current workspace or available chat folders.");
    selected=[owner];
  }
  const combined = {matches:[],files:[],skippedFiles:[],skippedCount:0,truncated:false,unavailable:[]};
  const start = cursor ? selected.findIndex(item => item.repository === cursor.repository) : 0;
  if (start < 0) throw Error("A chat folder changed. Search again.");
  for (const {root,repository,repositoryLabel} of selected.slice(start)) {
    signal.throwIfAborted();
    const tag = {repository,repositoryLabel};
    try {
      if (repository) await checkRoot(root);
    } catch (error) {
      if (!all) throw error;
      combined.unavailable.push(repositoryLabel);
      continue;
    }
    let found;
    try {
      found = text ? await findText(root,request.query,searchWorkspace,signal,request.selectedPath,request,
        repository === cursor?.repository ? cursor.position : undefined,50-combined.matches.length) :
        await findFiles(root,input,searchWorkspace,signal);
    } catch (error) {
      if (all && (error.code === "ENOENT" || error.message === "Search folder not found in this workspace.")) continue;
      throw error;
    }
    if (repository) await checkRoot(root);
    if (text) {
      combined.matches.push(...found.matches.map(match => ({...match,...tag})));
      combined.skippedFiles.push(...(found.skippedPaths || []).map(path => ({path,...tag})));
      if (found.excludedPaths?.length)
        combined.excludedPaths=[...(combined.excludedPaths || []),...found.excludedPaths.map(ref=>repositoryLabel+" / "+ref)].slice(0,10);
      combined.skippedCount += found.skippedCount || 0;
      if (found.nextCursor) combined.nextCursor = {repository,position:found.nextCursor};
      if (!all) Object.assign(combined,{throughLine:found.throughLine,byteLimited:found.byteLimited,limitReason:found.limitReason});
    } else {
      combined.files.push(...found.paths.map(path => ({path,...tag})));
      combined.line = found.line;
      if (found.endLine !== undefined) combined.endLine=found.endLine;
      if (qualified) combined.matchPath=query.name;
      if (found.matchPath) combined.matchPath=found.matchPath;
      if (found.column !== undefined) combined.column = found.column;
    }
    combined.truncated ||= found.truncated;
    if (combined.nextCursor) break;
  }
  return combined;
}

async function resolveLocations(workspace, paths) {
  if (!Array.isArray(paths) || paths.length > 128) throw Error("Invalid source locations.");
  const resolved = [];
  for (const raw of new Set(paths)) {
    if (typeof raw !== "string" || !raw || raw.length > 4096) continue;
    try {
      let file = raw;
      if (raw.startsWith("file://")) {
        const url = new URL(raw);
        if (url.search || url.hash) continue;
        file = fileURLToPath(url);
      }
      file = file.replaceAll("\\","/");
      if (file.split("/").includes("..")) continue;
      const ref = path.isAbsolute(file) ? path.relative(workspace,file).split(path.sep).join("/") : file.replace(/^\.\//,"");
      await locate(workspace,ref,false);
      resolved.push([raw,ref]);
    } catch { /* Missing and out-of-workspace locations stay ordinary log text. */ }
  }
  return resolved;
}

const fileRevision = stat => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(":");

async function previewStillCurrent(workspace,preview) {
  const {stat}=await locate(workspace,preview.path,false);
  return fileRevision(stat)===preview.revision;
}

async function previewBytes(workspace, ref, file, stat, limit) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const changed = () => Error("The file changed while reading. Open it again.");
    if (!sameFile(stat, await handle.stat())) throw changed();
    const bytes = Buffer.alloc(Math.min(stat.size, limit));
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw changed();
      offset += bytesRead;
    }
    const current = await locate(workspace, ref, false);
    if (path.relative(file, current.file) !== "" || !sameFile(stat, current.stat) || !sameFile(stat, await handle.stat()))
      throw changed();
    return bytes;
  } finally { await handle.close(); }
}

const documentLimit = 16 * 1024 * 1024;
const imageTypes = new Map(Object.entries({
  ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif",
  ".webp":"image/webp", ".svg":"image/svg+xml", ".avif":"image/avif", ".bmp":"image/bmp", ".ico":"image/x-icon",
}));

function displayKind(ref) {
  if (imageTypes.has(path.extname(ref).toLowerCase())) return "image";
  if (/\.(md|markdown|mdown|mkd)$/i.test(ref)) return "markdown";
  if (/\.html?$/i.test(ref)) return "html";
}

async function previewForDisplay(root, ref, atLine, readTextPage, page) {
  const kind = displayKind(ref);
  if (kind !== "image" || /\.svg$/i.test(ref)) {
    const preview = await previewFile(root,ref,atLine,readTextPage,page);
    if ((kind === "html" || kind === "image") && preview.size > documentLimit)
      preview.rangeNotice = "Rendered previews support files up to 16 MiB. Showing source.";
    return preview;
  }
  try {
    const {stat} = await locate(root,ref,false);
    if (stat.size > documentLimit) throw Error("Image previews support files up to 16 MiB.");
    return {path:ref, revision:fileRevision(stat), size:stat.size};
  } catch (error) { throw readableError(error); }
}

// A workspace document can load local styles and pictures. A confirmed external
// file grants access only to that file.
function displayDocument(root, preview, includeAssets) {
  const kind = displayKind(preview.path);
  if (!kind || kind !== "markdown" && preview.size > documentLimit) return;
  const id = randomUUID();
  const url = "cf-preview://" + id + "/" + preview.path.split("/").map(encodeURIComponent).join("/");
  return {id, root, ref:preview.path, revision:preview.revision, includeAssets, display:{kind,url}};
}

async function documentResponse(document, url) {
  const ref = url.pathname.slice(1).split("/").map(decodeURIComponent).join("/");
  const primary = document.ref === ref;
  const ext = path.extname(ref).toLowerCase();
  const type = primary && document.display.kind === "html" ? "text/html; charset=utf-8" :
    imageTypes.get(ext) || (ext === ".css" && !primary && "text/css; charset=utf-8");
  if (!type || !primary && !document.includeAssets) return new Response(null,{status:404});
  const {file,stat} = await locate(document.root,ref,false);
  if (primary && fileRevision(stat) !== document.revision) return new Response("File changed. Reopen the preview.",{status:409});
  if (stat.size > documentLimit) return new Response(null,{status:413});
  const bytes = await previewBytes(document.root,ref,file,stat,documentLimit);
  const origin = "cf-preview://" + document.id;
  return new Response(bytes,{headers:{
    "Content-Type":type, "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
    "Referrer-Policy":"no-referrer",
    "Content-Security-Policy":"sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; "+
      "style-src 'unsafe-inline' "+origin+"; img-src data: "+origin,
  }});
}

async function previewFile(workspace, ref, atLine, readTextPage, page) {
  try {
    const {file, stat} = await locate(workspace, ref, false);
    const revision = fileRevision(stat);
    // History pages describe a particular file version. A replaced or shortened
    // file can be read from its beginning even if the old page no longer exists.
    if (page?.revision && page.revision !== revision) { page = undefined; atLine = undefined; }
    if (atLine !== undefined && (!Number.isSafeInteger(atLine) || atLine < 1))
      throw Error("Choose a valid line in this file.");
    if (page !== undefined && (!Number.isSafeInteger(page?.startLine) || !Number.isSafeInteger(page?.endLine) ||
        page.startLine < 1 || page.endLine < page.startLine || page.endLine - page.startLine >= 256))
      throw Error("Choose a preview range of up to 256 lines.");
    let rangeNotice;
    if (readTextPage && stat.size > previewLimit) {
      // Reuse the engine's bounded range reader so a change beyond the first
      // 64 KiB is visible without loading the complete file into the renderer.
      const firstLine = page?.startLine ?? Math.max(1,(atLine ?? 1)-20);
      try {
        let start = firstLine;
        let range;
        try {
          range = await readTextPage(file,stat,{startLine:start,endLine:page?.endLine ?? start+127,alignEnd:page?.alignEnd === true});
        } catch (error) {
          if (page || !atLine || start === atLine || !/selected text exceeds/.test(error.message)) throw error;
        }
        if (!range || !page && atLine && range.hasNext && range.lastLine < atLine) {
          start = atLine;
          range = await readTextPage(file,stat,{startLine:start,endLine:start+127});
        }
        const {text,lastLine,hasNext} = range;
        const current = await locate(workspace,ref,false);
        if (!sameFile(stat,current.stat)) throw Error("The file changed while reading. Open it again.");
        start = range.firstLine ?? start;
        return {path:ref,text,firstLine:start,lastLine,hasNext,size:stat.size,revision,
          truncated:start > 1 || hasNext};
      } catch (error) {
        // The current file may be shorter, or its lines too large to preview.
        // The ordinary file preview remains available in either case.
        if (page?.refresh && /Range starts beyond the end of the file/.test(error.message)) {
          const beginning = await previewFile(workspace,ref,undefined,readTextPage);
          return {...beginning,rangeNotice:"The previous page no longer exists. Showing the beginning of the file."};
        }
        if (page && /selected text exceeds/.test(error.message))
          throw Error("Line " + (page.alignEnd ? page.endLine : firstLine) + " exceeds the 512 KiB preview limit. Use Find file to open another line.");
        if (page || !/Range starts beyond|range is beyond|selected text exceeds/.test(error.message)) throw error;
        rangeNotice = error.message;
        if (atLine) return {...await previewFile(workspace,ref,undefined,readTextPage),rangeNotice};
      }
    }
    const bytes = await previewBytes(workspace, ref, file, stat, previewLimit);
    const truncated = bytes.length < stat.size;
    let text;
    try {
      // A bounded preview may stop partway through the next UTF-8 character.
      text = new TextDecoder("utf-8",{fatal:true}).decode(bytes,{stream:truncated});
    } catch { throw Error("Preview is available for UTF-8 text files only."); }
    if (/[\x00-\x08\x0e-\x1f\x7f]/u.test(text)) throw Error("Preview is available for UTF-8 text files only.");
    return {path:ref, text, revision, size:stat.size, truncated,...(rangeNotice ? {rangeNotice} : {})};
  } catch (error) { throw readableError(error, "This file no longer exists in the workspace."); }
}

// A partial preview is never a full file comparison. Read a requested range
// through the same bounded reader as Files, retaining its absolute line numbers.
async function compareFiles(request,folders,checkRoot,replacementDiff,readTextPage) {
  async function read(source,side) {
    const entry=folders.find(folder=>folder.repository===source?.repository);
    if (!entry || typeof source?.path!=="string") throw Error("Choose a file in this conversation.");
    if (entry.repository) await checkRoot(entry.root);
    const range=source.range;
    const page=range && {startLine:range.startLine,endLine:range.endLine};
    const preview=await previewFile(entry.root,source.path,undefined,page ? readTextPage : undefined,page).catch(error=>{
      const end=error.message.match(/Range starts beyond the end of the file \((\d+) lines\)/)?.[1];
      if (end) throw Error(side+" range starts beyond the end of "+source.path+" (last line "+end+").");
      if (/no longer exists in the workspace/.test(error.message)) throw Error(side+" file missing · "+source.path+". "+error.message);
      throw error;
    });
    if (!page) {
      if (preview.truncated) throw Error(source.path+" exceeds 64 KiB. Choose line ranges to compare.");
      return {text:preview.text,revision:preview.revision};
    }
    if (preview.truncated && (!preview.firstLine || preview.hasNext && preview.lastLine<page.endLine))
      throw Error("Choose fewer lines in "+source.path+" to fit the 512 KiB preview limit.");
    const lines=preview.text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
    const first=page.startLine-(preview.firstLine || 1);
    const selected=lines.slice(first,first+page.endLine-page.startLine+1);
    if (!selected.length) throw Error(side+" range starts beyond the end of "+source.path+" (last line "+lines.length+").");
    const more=!!preview.hasNext || first+selected.length<lines.length;
    if (range.terminalRevision) {
      if (preview.revision!==range.terminalRevision || more) throw Error(source.path+" changed. Compare the ranges again.");
      return {text:"",revision:preview.revision,more:false,range:{...page,empty:true}};
    }
    return {text:selected.join(""),revision:preview.revision,more,
      range:{startLine:page.startLine,endLine:page.startLine+selected.length-1}};
  }
  const [before,after]=await Promise.all([read(request.before,"Before"),read(request.after,"After")]);
  // Compare normalized keys but retain the raw rows for rendering and navigation.
  const normalize=text=>{
    if (request.ignoreEndings) text=text.replace(/\r\n?/g,"\n");
    if (request.ignoreTrailing) text=text.replace(/[ \t]+(?=[\r\n]|$)/g,"");
    return text;
  };
  let left=normalize(before.text), right=normalize(after.text);
  // Add only the missing terminator to a nonempty unterminated line. Stripping
  // a terminator from both files would also erase an extra blank record.
  if (request.ignoreFinal && !before.more && !after.more) {
    const ending=/(\r\n|\r|\n)$/;
    if (left && !ending.test(left) && ending.test(right)) left+=right.match(ending)[0];
    else if (right && !ending.test(right) && ending.test(left)) right+=left.match(ending)[0];
  }
  const diff=replacementDiff(left,right);
  // Identical ranges still need their unchanged context for All lines search.
  if (!diff.notice && (!diff.changes.length || request.ignoreEndings || request.ignoreTrailing || request.ignoreFinal)) {
    diff.before=before.text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
    diff.after=after.text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
  }
  return {...diff,more:[before.more,after.more],beforeRange:before.range,afterRange:after.range,
    revisions:[before.revision,after.revision]};
}

// Re-read full lines through the same bounded, alias-safe preview used by Files.
// Never use a search snippet or renderer-provided text as attachment content.
async function searchExcerpt(root,range,readTextPage,selectionFromPreview,repositoryLabel) {
  const {path:ref,repository,revision,startLine,endLine}=range;
  const preview=await previewFile(root,ref,undefined,readTextPage,{startLine,endLine});
  if (!revision || preview.revision!==revision)
    throw Error(ref+" changed since the search. Search again to review the latest text.");
  const lines=preview.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g);
  const first=startLine-(preview.firstLine || 1);
  if (!lines[first] || (preview.hasNext && preview.lastLine<endLine))
    throw Error("Choose fewer lines in "+ref+".");
  const text=lines.slice(first,first+endLine-startLine+1).join("");
  const name=repositoryLabel ? repositoryLabel+"/"+ref : ref;
  let start=0, end=text.length;
  // A text search match already carries a column. Only explicit endpoints
  // request a partial excerpt instead of the full matching lines.
  if (range.endColumn!==undefined) {
    const {column,endColumn}=range;
    const final=lines[first+endLine-startLine];
    if (!Number.isSafeInteger(column) || !Number.isSafeInteger(endColumn) ||
        column<1 || endColumn<1 || !final || column>lines[first].replace(/[\r\n]+$/,"").length ||
        endColumn>final.replace(/[\r\n]+$/,"").length || (startLine===endLine && column>endColumn))
      throw Error("Check the selected columns.");
    start=column-1;
    end=text.length-final.length+endColumn;
  }
  const excerpt=selectionFromPreview(name,text,start,end,startLine);
  excerpt.sourceRange=attachmentRange({path:ref,repository,text},start,end);
  return excerpt;
}

// Count regular files without reading their contents or following links. A
// partial inventory must be labelled as such, including on unreadable paths.
async function trashContents(workspace,ref) {
  const paths=[], folders=[ref];
  let scanned=0,partial=false;
  while (folders.length) {
    const folder=folders.pop();
    try {
      const {file}=await locate(workspace,folder,true);
      for await (const entry of await fs.opendir(file)) {
        if (++scanned>500) return {paths,partial:true};
        if (!allowedName(entry.name) || entry.isSymbolicLink()) {partial=true;continue;}
        const relative=folder+"/"+entry.name;
        if (entry.isDirectory()) folders.push(relative);
        else if (entry.isFile()) paths.push(relative);
        else partial=true;
      }
    } catch {partial=true;}
  }
  return {paths,partial};
}

async function statIfPresent(destination) {
  try {return await fs.lstat(destination);}
  catch (error) {if (error.code!=="ENOENT") throw error;}
}

async function nestedFile(workspace,parent,parts,request) {
  const folders=[];
  let ref=parent,missing=false;
  for (const name of parts.slice(0,-1)) {
    const {file}=missing ? {} : await locate(workspace,ref,true);
    ref=path.posix.join(ref,name);
    if (!missing && await statIfPresent(path.join(file,name))) await locate(workspace,ref,true);
    else {folders.push(ref);missing=true;}
  }
  if (!missing && await statIfPresent(path.join((await locate(workspace,ref,true)).file,parts.at(-1))))
    throw Error("A file or folder with that name already exists.");
  if (request.checkOnly) return {folders};
  if (JSON.stringify(request.folders)!==JSON.stringify(folders)) throw Error("The destination changed. Check the folders again.");
  for (const folder of folders) {
    const dir=path.posix.dirname(folder);
    const {file}=await locate(workspace,dir==="."?"":dir,true);
    await fs.mkdir(path.join(file,path.posix.basename(folder)));
  }
  const {file}=await locate(workspace,ref,true);
  await fs.writeFile(path.join(file,parts.at(-1)),"",{flag:"wx"});
}

async function treeOperation(workspace, request, services) {
  const {command, ref, directory, source, name} = request;
  if (request.checkOnly && !["newFile","newFolder","rename","move","copy"].includes(command))
    throw Error("Choose a destination to check.");
  const item = await locate(workspace, ref, directory === true);
  const parent = directory ? item.file : path.dirname(item.file);
  if (command === "reveal") return services.reveal(item.file);
  if (command === "terminal") return services.terminal(parent);
  if (command === "attach") return services.attach(item.file);
  if (command === "path" || command === "relative") return services.copyText(command === "path" ? item.file : ref || ".");
  if (request.repository) throw Error("Chat folders are read-only.");
  if (command==="inspectTrash" && ref) return directory ? trashContents(workspace,ref) : {paths:[ref],partial:false};
  if (command === "delete" && ref) return services.trash(item.file);
  if (command==="newFile" && typeof name==="string" && /[\\/]/.test(name)) {
    const parts=name.split(/[\\/]/);
    if (parts.length>32 || !parts.every(allowedName)) throw Error("Enter a valid file path inside the selected folder.");
    const root=directory ? ref : ref.split("/").slice(0,-1).join("/");
    return nestedFile(workspace,root,parts,request);
  }
  if (typeof name !== "string" || !allowedName(name)) throw Error("Enter a valid file or folder name.");
  const destination = path.join(command === "rename" ? path.dirname(item.file) : parent, name);
  const existing=await statIfPresent(destination);
  const recase=existing && command==="rename" && process.platform==="win32" && destination!==item.file &&
    destination.toLowerCase()===item.file.toLowerCase() && !existing.isSymbolicLink() &&
    existing.dev===item.stat.dev && existing.ino===item.stat.ino;
  if (existing && !recase) {
    if (command==="rename" && request.checkOnly && request.suggestRename) {
      const ext=directory ? "" : path.extname(name), stem=name.slice(0,name.length-ext.length);
      for (let i=2;i<=101;i++) {
        const alternative=stem+"-"+i+ext;
        if (allowedName(alternative) && !await statIfPresent(path.join(path.dirname(item.file),alternative))) return {alternative};
      }
    }
    if (command==="copy" && request.checkOnly && request.suggestCopy) {
      const extension=source?.directory ? "" : path.extname(name);
      const stem=name.slice(0,name.length-extension.length);
      for (let i=1;i<=100;i++) {
        const suggestion=stem+"-copy"+(i===1?"":"-"+i)+extension;
        if (!await statIfPresent(path.join(parent,suggestion))) return {suggestion};
      }
    }
    throw Error("A file or folder with that name already exists.");
  }
  // A dialog preview checks the same destination as the eventual operation.
  // Never rely on a successful preview when committing a later request.
  if (request.checkOnly && ["newFile","newFolder","rename"].includes(command)) return;
  if (command === "newFile") return fs.writeFile(destination, "", {flag:"wx"});
  if (command === "newFolder") return fs.mkdir(destination);
  async function relocate(original,from) {
    await fs.rename(original.file,destination);
    const folder = command === "rename" || !directory ? path.posix.dirname(ref) : ref;
    const change = {from,to:path.posix.join(folder,name),directory:original.stat.isDirectory()};
    // Renaming may update ctime. Only carry selections forward for the exact
    // revision we moved, never for a file edited since the preview was opened.
    if (!change.directory) {
      const after = await fs.lstat(destination).catch(()=>undefined);
      if (after && ["dev","ino","size","mtimeMs"].every(key=>original.stat[key]===after[key])) {
        change.before = fileRevision(original.stat);
        change.after = fileRevision(after);
      }
    }
    return change;
  }
  if (command === "rename" && ref) return relocate(item,ref);
  if (!["copy","move"].includes(command) || !source?.ref) throw Error("Choose a file or folder to paste.");
  const original = await locate(workspace,source.ref,source.directory === true);
  const relative = path.relative(original.file,destination);
  if (!relative || (!relative.startsWith(".."+path.sep) && relative !== ".." && !path.isAbsolute(relative)))
    throw Error("Choose a destination outside the copied folder.");
  if (request.checkOnly) return;
  if (command === "move") return relocate(original,source.ref);
  await fs.cp(original.file,destination,{recursive:true,force:false,errorOnExist:true,
    filter: async file => {
      const child = path.relative(original.file,file);
      if (child) await locate(workspace,source.ref+"/"+child.split(path.sep).join("/"),(await fs.lstat(file)).isDirectory());
      return true;
    }});
}

// Preview offsets refer to the raw text. Preserve partial lines and whether
// the selection ended at the last character or included its line break.
function attachmentRange({path,repository,text},start,end) {
  const column=offset=>offset===0 ? 0 : offset-1-Math.max(text.lastIndexOf("\n",offset-1),text.lastIndexOf("\r",offset-1));
  const includeBreak=/[\r\n]/.test(text[end-1]);
  return {path,repository,startColumn:column(start),includeBreak,
    endColumn:includeBreak || end===text.length || /[\r\n]/.test(text[end]) ? undefined : column(end)};
}

async function attachmentSource(workspace,item,readTextPage,readImage,nearby=false) {
  const range=item.sourceRange;
  const ref=range?.path || item.sourcePath;
  if (item.kind==="image") {
    const {file,stat}=await locate(workspace,ref,false);
    const image=await readImage(file);
    if (!sameFile(stat,(await locate(workspace,ref,false)).stat)) throw Error("Image changed while reading.");
    return image;
  }
  const page=range && {startLine:item.startLine,endLine:item.endLine};
  if (nearby && page) {
    if (page.endLine-page.startLine>205) return {matches:[]};
    page.startLine=Math.max(1,page.startLine-25);
    page.endLine+=25;
  }
  const preview=await previewFile(workspace,ref,undefined,readTextPage,page);
  if (!range) {
    if (preview.size>64000) throw Error("File exceeds the attachment limit.");
    return {text:preview.text};
  }
  const lines=preview.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g);
  const first=item.startLine-(preview.firstLine || 1), last=item.endLine-(preview.firstLine || 1);
  if (nearby) {
    const matches=[];
    for (let i=Math.max(0,first-25);i<=first+25 && lines[i+last-first];i++) {
      const row=lines[i+last-first], content=row.replace(/[\r\n]+$/,"");
      if (range.startColumn>lines[i].replace(/[\r\n]+$/,"").length || range.endColumn>content.length) continue;
      const text=(lines.slice(i,i+last-first).join("")+(range.includeBreak ? row : content.slice(0,range.endColumn))).slice(range.startColumn);
      if (text===item.text) matches.push(i+(preview.firstLine||1));
    }
    // Only the explicit preview needs source context. Bound even a single very long line.
    const context={};
    for (const line of matches) {
      const row=lines[line-(preview.firstLine||1)].replace(/[\r\n]+$/,"");
      const offset=Math.max(0,(range.startColumn||0)-256);
      context[line]={offset,text:row.slice(offset,offset+4096)};
    }
    return {matches,context};
  }
  const selected=lines.slice(first,last+1);
  if (first<0 || !lines[last] || selected.length!==item.endLine-item.startLine+1)
    throw Error("Selection no longer exists.");
  const finalLine=selected.at(-1), content=finalLine.replace(/(?:\r\n|\r|\n)$/,"");
  const firstLength=selected[0].replace(/[\r\n]+$/,"").length;
  if (range.startColumn>firstLength || range.endColumn>content.length ||
      first===last && range.startColumn>0 && range.startColumn===firstLength) {
    const changed=range.startColumn>=firstLength && range.startColumn>0;
    throw Object.assign(Error("Selection no longer fits the source lines."),{
      shortened:{line:changed?item.startLine:item.endLine,length:changed?firstLength:content.length}
    });
  }
  selected[selected.length-1]=range.includeBreak ? finalLine : content.slice(0,range.endColumn);
  const text=selected.join("").slice(range.startColumn);
  if (!text || !text.isWellFormed() || Buffer.byteLength(text)>64*1024) throw Error("Select the text again.");
  return {text};
}

module.exports = {previewForDisplay,displayDocument,documentResponse,treeOperation,listDirectory, previewFile, previewStillCurrent, compareFiles, findFiles, findText, resolveLocations, searchRepositories,findInRepositories,searchExcerpt,
  attachmentRange,attachmentSource,discoverDiffRepositories,diffRepositoryRoot};
