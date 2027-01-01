import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { findExecutable, toolEnvironment } from "./program.js";
import { outsideWorkspace } from "./private-directory.js";
import { listSessions } from "./sessions.js";
import { withFileLock } from "./private-json.js";
import { physicalStorageKey, workspaceStorageKey } from "./workspace-storage.js";

import { targetFile } from "./workspace.js";
import { privatePath } from "./private-path.js";

const exec = promisify(execFile);
const registry = home => path.join(home, "task-worktrees");
const idPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const same = (left, right) => path.relative(left, right) === "";
function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

async function records(home) {
  let names;
  try { names = await fs.readdir(registry(home)); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return Promise.all(names.filter(n => n.endsWith(".json") && idPattern.test(n.slice(0,-5)))
    .map(async name => JSON.parse(await fs.readFile(path.join(registry(home), name), "utf8"))));
}

async function locked(home, id, action) {
  const file = path.join(registry(home), id + ".lock");
  let handle;
  try { handle = await fs.open(file, "wx", 0o600); }
  catch (error) { if (error.code === "EEXIST") throw new Error("The worktree is busy with another operation or conversation."); throw error; }
  try {
    for (const name of (await fs.readdir(registry(home))).filter(n=>n.startsWith(id+".run-"))) {
      const owner = Number(name.split(".run-")[1].split("-")[0]);
      try { process.kill(owner,0); }
      catch (error) {
        if (error.code === "ESRCH") { await fs.rm(path.join(registry(home),name),{force:true}); continue; }
      }
      throw new Error("The worktree is busy with an active conversation or job.");
    }
    return await action();
  } finally { await handle.close(); await fs.unlink(file); }
}

export async function reserveWorktreeRun(home, workspace, pid, token) {
  if (!Number.isSafeInteger(pid) || pid<=0 || !idPattern.test(token)) throw Error("Invalid worktree lease owner.");
  const root = await fs.realpath(workspace || process.cwd());
  const tree = (await records(home)).find(t => contains(t.path, root));
  if (!tree) return;
  const lease = path.join(registry(home),tree.id+".run-"+pid+"-"+token);
  // The launcher and its detached worker can claim the same job lease in either order.
  try { await fs.writeFile(lease,String(pid),{flag:"wx",mode:0o600}); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  return {tree,lease};
}

export async function withWorktreeRun(home, workspace, run, token=randomUUID()) {
  const reserved = await reserveWorktreeRun(home,workspace,process.pid,token);
  if (!reserved) return run();
  const {tree,lease} = reserved;
  try {
    try { await fs.stat(path.join(registry(home),tree.id+".lock")); throw Error("The worktree is busy with another operation."); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    await verifyTree(tree);
    return await run();
  } finally { await fs.rm(lease,{force:true}); }
}

async function preserveHistory(home, tree) {
  const from = workspaceStorageKey(home,await fs.realpath(tree.workspace));
  const to = workspaceStorageKey(home,await fs.realpath(tree.sourceWorkspace));
  // Session writers replace files by rename. Linking the completed records
  // preserves their metadata and makes the handoff atomic, even on a retry.
  async function linkFile(source, target, added) {
    if (!(await fs.lstat(source)).isFile()) throw new Error("Cannot transfer a non-file conversation record.");
    try { await fs.link(source, target); added.push(target); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!(await fs.readFile(source)).equals(await fs.readFile(target))) throw new Error("A different conversation already exists in the source workspace.");
    }
  }
  const names = async dir => {
    try { return await fs.readdir(dir); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  };
  const sessionDir = path.join(home,"sessions",from);
  const sourceSessions = path.join(home,"sessions",to);
  const sessions = await names(sessionDir);
  if (sessions.some(n => n.endsWith(".lock"))) throw new Error("A conversation in this worktree is busy.");
  async function transferRecords(id, added) {
    const jobs=path.join(home,"jobs",from,id);
    for (const job of (await names(jobs)).filter(n=>idPattern.test(n))) {
      const target=path.join(home,"jobs",to,id,job);
      for (const part of (await names(path.join(jobs,job))).filter(n=>["request.json","state.json","retained.log"].includes(n))) {
        await fs.mkdir(target,{recursive:true,mode:0o700});
        await linkFile(path.join(jobs,job,part),path.join(target,part),added);
      }
    }
    const inbox = path.join(home,"mail",from,id), movedInbox = path.join(home,"mail",to,id);
    for (const note of (await names(inbox)).filter(n => /^\d{13}-[a-f\d-]{36}\.json$/.test(n))) {
      await fs.mkdir(movedInbox,{recursive:true,mode:0o700});
      await linkFile(path.join(inbox,note),path.join(movedInbox,note),added);
    }
    const planDir = path.join(home,"plans",from,id), sourcePlans = path.join(home,"plans",to,id);
    for (const plan of await names(planDir)) {
      await fs.mkdir(sourcePlans,{recursive:true,mode:0o700});
      await linkFile(path.join(planDir,plan),path.join(sourcePlans,plan),added);
    }
    const preferenceNames=new RegExp("^"+id+"\\.(title|pin|archived|reviewed|sidebar|issue-reporting|followup(?:-\\d+)?)$");
    for (const preference of sessions.filter(name=>preferenceNames.test(name)))
      await linkFile(path.join(sessionDir,preference),path.join(sourceSessions,preference),added);
  }
  for (const name of sessions.filter(n => n.endsWith(".json") && idPattern.test(n.slice(0,-5)))) {
    const source=path.join(sessionDir,name), target=path.join(sourceSessions,name);
    await fs.mkdir(sourceSessions,{recursive:true,mode:0o700});
    await withFileLock(target,"Conversation",async()=>{
      // The same import can independently acquire the same ID in two workspaces.
      // Only a hard link from an earlier handoff identifies a completed transfer.
      const existing = await fs.lstat(target,{bigint:true}).catch(error=>{ if (error.code!=="ENOENT") throw error; });
      if (existing) {
        const owner=await fs.lstat(source,{bigint:true});
        if (existing.dev!==owner.dev || existing.ino!==owner.ino)
          throw Error("A different conversation already exists in the source workspace.");
      }
      const added=[];
      try {
        await transferRecords(name.slice(0,-5),added);
        if (!existing) await linkFile(source,target,added);
      } catch (error) {
        // A failed handoff must not leave project notes or reporting consent
        // behind for a future, independently imported chat with the same ID.
        for (const file of added.reverse()) await fs.unlink(file);
        throw error;
      }
    });
  }
}

export async function git(root, args, options = {}) {
  const exe = await findExecutable("git", root, {outsideWorkspace:true});
  const env = {...toolEnvironment(), GIT_TERMINAL_PROMPT:"0", ...options.env};
  try {
    const {stdout} = await exec(exe, ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args],
      {cwd:path.dirname(exe), env, windowsHide:true, encoding:options.binary ? "buffer" : "utf8",
        maxBuffer:options.maxBuffer ?? 64*1024*1024, timeout:options.timeout ?? 30000,signal:options.signal});
    return stdout;
  } catch (error) {
    // Surface Git's actionable diagnostic without exposing remote credentials.
    const msg = String(error.stderr || "Git operation failed.").trim().replace(/https?:\/\/[^\s/@]+@/gi,"https://");
    throw Object.assign(new Error(msg), {code:error.code});
  }
}

async function inspectRepository(workspace) {
  const sourceWorkspace = await fs.realpath(workspace || process.cwd());
  const root = await fs.realpath((await git(sourceWorkspace, ["rev-parse","--show-toplevel"])).trim());
  const base = (await git(root, ["rev-parse","--verify","HEAD^{commit}"])).trim();
  const sourceBranch = (await git(root, ["rev-parse","--abbrev-ref","HEAD"])).trim();
  return {root, sourceWorkspace, base, sourceBranch};
}

async function resolveWorktreeBase(repo,baseRef) {
  if (typeof baseRef !== "string" || !baseRef.trim() || /[\p{Cc}]/u.test(baseRef)) throw new Error("Choose a valid Git base reference.");
  if (baseRef==="HEAD") return repo.base;
  try { return (await git(repo.root,["rev-parse","--verify","--end-of-options",baseRef+"^{commit}"])).trim(); }
  catch {
    if (/^HEAD(?:~\d*|\^\d*)+$/.test(baseRef)) {
      const first=await git(repo.root,["rev-list","--parents","-n","1","HEAD"]);
      if (!first.trim().includes(" ")) throw Error("HEAD has no parent in this checkout. Use HEAD to start at the current commit.");
      throw Error("The requested ancestor is unavailable in this checkout. Try HEAD or a closer ancestor.");
    }
    const remotes=(await git(repo.root,["remote"])).trim();
    throw new Error("The selected base reference has no local commit. "+
      (remotes && !/[\^~:]/.test(baseRef) ? "Fetch remote branches before selecting them." : "Choose a local branch or HEAD."));
  }
}

// Preview and creation derive the same branch and directory. A short suffix is
// the only client-supplied component besides the title, never a path or ref.
async function treeDestination(root,config,title,suffix=randomUUID().slice(0,8)) {
  if (typeof suffix!=="string" || !/^[a-f0-9]{8}$/.test(suffix)) throw Error("Refresh the worktree destination.");
  const slug=s=>String(s).toLowerCase().replace(/[^a-z0-9-]+/g,"-").slice(0,40).replace(/^-+|-+$/g,"");
  const prefix=slug(config.worktrees?.branchPrefix || os.userInfo().username) || "task";
  const leaf=(slug(title) || "task")+"-"+suffix;
  const branch=prefix+"/"+leaf;
  const first=(await git(root,["worktree","list","--porcelain","-z"])).split("\0",1)[0];
  const primary=await fs.realpath(first.slice("worktree ".length));
  const parent=config.worktrees?.root ?
    path.join(path.resolve(config.worktrees.root),path.basename(primary)) : primary+".worktrees";
  const resolved=await fs.realpath(parent).catch(error=>{if(error.code==="ENOENT") return parent;throw error;});
  if (contains(root,resolved) || contains(primary,resolved)) throw new Error("Choose a worktree directory outside the source checkout.");
  const destination=path.join(resolved,leaf);
  const exists=await fs.lstat(destination).catch(error=>{if(error.code!=="ENOENT") throw error;});
  if (exists) throw Error("Worktree folder already exists: "+destination+". Change the title.");
  const taken=await git(root,["show-ref","--verify","--quiet","refs/heads/"+branch]).then(()=>true,error=>{
    if (error.code===1) return false;
    throw error;
  });
  if (taken) throw Error("Branch "+branch+" already exists. Change the title.");
  return {primary,parent,leaf,branch,destination,suffix};
}

async function verifyTree(tree) {
  const registered = (await git(tree.root, ["worktree","list","--porcelain","-z"])).split("\0\0");
  if (!registered.some(block => {
    const fields = block.split("\0");
    const dir = fields[0]?.slice("worktree ".length);
    return fields[0]?.startsWith("worktree ") && same(dir, tree.path) && fields.includes("branch refs/heads/" + tree.branch);
  })) throw new Error("The registered worktree has moved, switched branches or been removed.");
  if (!same(tree.path, await fs.realpath(tree.path))) throw new Error("The worktree path has changed.");
}

const nulPaths = output => output.split("\0").filter(Boolean);

async function changedPaths(tree) {
  const [tracked,untracked]=await Promise.all([
    git(tree.path,["diff","--name-only","--no-renames","-z",tree.base,"--"]),
    git(tree.path,["ls-files","--others","--exclude-standard","-z"]),
  ]);
  return new Set([...nulPaths(tracked),...nulPaths(untracked)]);
}

async function overlapPatch(tree,file,details) {
  const patch=await git(tree.path,["--literal-pathspecs","diff","--no-ext-diff","--no-textconv","--no-color",
    "--no-renames","-U0",tree.base,"--",file],{maxBuffer:512*1024});
  // An insertion occupies the gap between two original lines. Use a doubled
  // coordinate so adjacent replacements can remain disjoint.
  const ranges=[...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)].map(match=>{
    const start=Number(match[1]),size=Number(match[2] ?? 1);
    return size ? [2*start,2*(start+size-1)] : [2*start+1,2*start+1];
  });
  if(!details) return {ranges};
  if(privatePath(file)) return {ranges,reason:"Protected path"};
  try {
    const target=await targetFile(tree.path,file,{literalGitPath:true});
    if(!target.stat || target.stat.nlink!==1 || target.stat.size>96*1024) return {ranges,reason:"Missing, linked or over 96 KiB"};
    const bytes=await fs.readFile(target.file);
    if(bytes.includes(0) || bytes.length>96*1024) return {ranges,reason:"Binary or oversized file"};
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    return {ranges,view:patch ? patch.slice(0,20000) : text.slice(0,20000),truncated:(patch || text).length>20000,
      fingerprint:createHash("sha256").update(bytes).digest("hex")};
  } catch {return {ranges,reason:"Text unavailable"};}
}
// Both patches are consumed by git apply, which strips one path component.
const diffOptions = ["--no-ext-diff","--no-textconv","--no-renames","--binary","--full-index",
  "--src-prefix=a/","--dst-prefix=b/","--no-color"];

async function removalPreview(tree) {
  const head=(await git(tree.path,["rev-parse","HEAD"])).trim();
  const status=nulPaths(await git(tree.path,["status","--porcelain=v1","-z","--no-renames","--ignored","--untracked-files=all","--ignore-submodules=none"]));
  const files=status.map(entry=>entry.slice(3));
  const fingerprint=createHash("sha256").update(head).update(JSON.stringify(status));
  fingerprint.update(await git(tree.path,["diff","--cached","--raw","--no-abbrev","--no-renames","-z"]));
  for (const name of files) {
    try {
      const stat=await fs.lstat(path.join(tree.path,name),{bigint:true});
      fingerprint.update([name,stat.ino,stat.size,stat.mode,stat.ctimeNs,stat.mtimeNs].join("\0"));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return {dirty:status.length>0,removalFiles:files,removalRevision:fingerprint.digest("hex")};
}

async function apply(tree,onProgress) {
  if ((await git(tree.root, ["rev-parse","--abbrev-ref","HEAD"])).trim() !== tree.sourceBranch)
    throw new Error("Switch the original checkout back to its starting branch before applying.");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cf-worktree-"));
  try {
    const index = {env:{GIT_INDEX_FILE:path.join(tmp,"task-index")}};
    await git(tree.path, ["read-tree","HEAD"], index);
    await git(tree.path, ["add","-A","--","."], index);
    const taskTree = (await git(tree.path, ["write-tree"], index)).trim();
    await onProgress?.("Checking for overlapping changes in the primary workspace…");
    const paths = nulPaths(await git(tree.root, ["diff","--name-only","--no-renames","-z",tree.base,taskTree]));
    if (!paths.length) return {...tree,applied:false};
    // These read-only queries retain Git's configured submodule handling. Finish all
    // three before releasing the worktree lock, including when a query fails.
    const dirty = await Promise.allSettled([
      git(tree.root, ["diff","--no-renames","--name-only","-z","HEAD"]),
      git(tree.root, ["diff","--no-renames","--cached","--name-only","-z"]),
      git(tree.root, ["ls-files","--others","--exclude-standard","-z"]),
    ]);
    const comparable = p => process.platform === "win32" ? p.toLowerCase() : p;
    const occupied = new Set();
    for (const result of dirty) {
      if (result.status === "rejected") throw result.reason;
      for (const name of nulPaths(result.value)) occupied.add(comparable(name));
    }
    if (paths.some(p => occupied.has(comparable(p)))) throw new Error("The task overlaps uncommitted changes in the original checkout.");
    const patch = path.join(tmp, "task.patch");
    await fs.writeFile(patch, await git(tree.root, ["diff",...diffOptions,tree.base,taskTree], {binary:true}));
    const head = (await git(tree.root, ["rev-parse","HEAD"])).trim();
    if (head !== tree.base) {
      await onProgress?.("Merging changes with the current primary commit…");
      // Merge a diverged checkout in a disposable index so conflicts never reach the user's files.
      const target = {env:{GIT_INDEX_FILE:path.join(tmp,"target-index")}};
      await git(tree.root, ["read-tree",head], target);
      await git(tree.root, ["apply","--cached","--3way","--whitespace=nowarn",patch], target);
      const combined = (await git(tree.root, ["write-tree"], target)).trim();
      const merged = await git(tree.root, ["diff",...diffOptions,head,combined], {binary:true});
      if (!merged.length) return {...tree,applied:false};
      await fs.writeFile(patch, merged);
    }
    await onProgress?.("Checking and staging changes in the primary workspace…");
    await git(tree.root, ["apply","--check","--index","--whitespace=nowarn",patch]);
    await git(tree.root, ["apply","--index","--whitespace=nowarn",patch]);
    return {...tree,applied:true};
  } finally { await fs.rm(tmp, {recursive:true,force:true}); }
}

async function publication(tree, action) {
  const remote = (await git(tree.root, ["remote","get-url","--push","origin"])).trim();
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote);
  if (!match) throw new Error("Publishing requires a GitHub HTTPS origin.");
  const repo = match[1] + "/" + match[2];
  const exe = await findExecutable("gh",tree.path,{outsideWorkspace:true});
  const gh = async (...argv) => (await exec(exe,argv,{cwd:path.dirname(exe),windowsHide:true,timeout:60000,
    env:{...toolEnvironment(),GH_PROMPT_DISABLED:"1"}})).stdout.trim();
  const base = await gh("repo","view",repo,"--json","defaultBranchRef","--jq",".defaultBranchRef.name");
  if (!base) throw new Error("Cannot determine the remote default branch.");
  const existingUrl = await gh("pr","list","--repo",repo,"--head",tree.branch,"--base",base,"--state","open","--json","url","--jq",".[0].url // empty");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-publish-"));
  try {
    const index={env:{GIT_INDEX_FILE:path.join(tmp,"index")}};
    const head=(await git(tree.path,["rev-parse","HEAD"])).trim();
    await git(tree.path,["read-tree",head],index);
    await git(tree.path,["add","-A","--","."],index);
    const snapshot=(await git(tree.path,["write-tree"],index)).trim();
    const files=nulPaths(await git(tree.path,["diff","--name-only","--no-renames","-z",tree.base,snapshot]));
    const revision=createHash("sha256").update(JSON.stringify([repo,base,existingUrl,head,snapshot])).digest("hex");
    const preview={repository:repo,base,branch:tree.branch,files,existingUrl,revision};
    return action ? await action({preview,gh,index,snapshot,head,remote}) : preview;
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}

async function publish(tree, {title,body="",confirmed,previewRevision}) {
  if (confirmed !== true) throw new Error("Confirm the commit, push and pull request first.");
  if (typeof title !== "string" || !title.trim() || title.length > 200 || /[\r\n]/.test(title) ||
      title.includes(tree.branch) || title.includes(tree.branch.split("/")[0] + "/"))
    throw new Error("Supply a descriptive pull request title without a branch prefix.");
  if (typeof body !== "string") throw new Error("Invalid pull request body.");
  return publication(tree,async ({preview,gh,index,snapshot,head,remote}) => {
    if (previewRevision && previewRevision !== preview.revision) throw new Error("The proposed publication changed. Review it again.");
    if (!preview.files.length && head === tree.base) throw new Error("The task has no changes to propose.");
    if (snapshot !== (await git(tree.path,["rev-parse","HEAD^{tree}"])).trim()) {
      await git(tree.path, ["add","-A","--","."]);
      if ((await git(tree.path,["write-tree"])).trim() !== snapshot) throw new Error("Files changed during publication. Review them again.");
      await git(tree.path, ["commit","-m",title],index);
    }
    const tip=(await git(tree.path,["rev-parse","HEAD"])).trim();
    if ((await git(tree.path,["rev-parse",tip+"^{tree}"])).trim() !== snapshot) throw new Error("The commit changed. Review it again.");
    await git(tree.path,["push",remote,tip+":refs/heads/"+tree.branch],{timeout:120000});
    const url=preview.existingUrl || await gh("pr","create","--repo",preview.repository,"--base",preview.base,
      "--head",tree.branch,"--title",title,"--body",body,"--draft=false");
    const actual=JSON.parse(await gh("pr","view",url,"--json","title,isDraft,headRefOid,url"));
    if (actual.headRefOid!==tip || (!preview.existingUrl && (actual.isDraft || actual.title!==title)))
      throw new Error("The published pull request differs from the requested state. Inspect it on GitHub.");
    return {branch:tree.branch,url:actual.url,title:actual.title,isDraft:actual.isDraft};
  });
}

export function worktreeActions({home, config={}, now=Date.now}) {
  const sourceKeyOf = tree => tree.sourceStorageKey ?? physicalStorageKey(tree.sourceWorkspace);
  async function selected({workspace,id}, action) {
    if (!idPattern.test(id)) throw new Error("Choose a managed worktree.");
    const current = await fs.realpath(workspace || process.cwd());
    return locked(home, id, async () => {
      const tree = JSON.parse(await fs.readFile(path.join(registry(home),id+".json"),"utf8"));
      if (!same(tree.workspace,current)) {
        if (sourceKeyOf(tree) !== workspaceStorageKey(home,current)) throw new Error("The worktree belongs to another workspace.");
        if (!same(tree.sourceWorkspace,current)) throw new Error("The task worktree is still registered to " + tree.sourceWorkspace + ". Its conversation remains available in Projects.");
      }
      await verifyTree(tree);
      return action(tree);
    });
  }
  async function remove(tree,input) {
    if ((await records(home)).some(other=>other.id!==tree.id && contains(tree.path,other.root)))
      throw new Error("Remove dependent task worktrees before their source checkout.");
    // Git normally permits removal of ignored files. Ask before discarding
    // any data, including build products which may be the only local copy.
    const check = await removalPreview(tree);
    if (input.removalRevision && input.removalRevision!==check.removalRevision) throw new Error("The worktree changed during confirmation. Review removal again.");
    if (check.dirty && input.discard !== true) throw Object.assign(new Error("The worktree has local files or changes. Confirm discard to remove them."),{code:"WORKTREE_DIRTY"});
    const tip = (await git(tree.path,["rev-parse","HEAD"])).trim();
    let merged = true;
    try { await git(tree.root,["merge-base","--is-ancestor",tip,"HEAD"]); }
    catch (error) { if (error.code !== 1) throw error; merged = false; }
    if (input.onlyMerged && !merged) throw new Error("The branch has unmerged commits.");
    await preserveHistory(home,tree);
    if ((await removalPreview(tree)).removalRevision !== check.removalRevision)
      throw new Error("The worktree changed during removal. Review it again.");
    await git(tree.root, ["worktree","remove",...(input.discard === true ? ["--force"] : []),tree.path]);
    await fs.unlink(path.join(registry(home),tree.id+".json"));
    if (merged || input.deleteBranch === true) {
      await git(tree.root,["update-ref","-d","refs/heads/"+tree.branch,tip]);
      await git(tree.root,["config","--local","--unset","branch."+tree.branch+".codefactoryWorktree"]).catch(error => {
        if (error.code !== 5) throw error;
      });
    }
    return {...tree,removed:true,branchKept:!merged && input.deleteBranch !== true};
  }
  return {
    async cleanupWorktrees({openWorkspaces=[]}={}) {
      const keepDays = config.worktrees?.keepDays ?? 7;
      const result = {removed:[],skipped:0};
      if (!Number.isSafeInteger(keepDays) || keepDays < 0) throw new Error("Choose a nonnegative worktree retention in days.");
      if (keepDays === 0) return result;
      const entries = await records(home);
      if (!entries.length) return result;
      const date = new Date(now()).toISOString().slice(0,10);
      const stamp = path.join(registry(home),"cleanup-"+date+".stamp");
      try { await fs.writeFile(stamp,"",{flag:"wx",mode:0o600}); }
      catch (error) { if (error.code === "EEXIST") return result; throw error; }
      for (const old of await fs.readdir(registry(home))) {
        if (/^cleanup-\d{4}-\d\d-\d\d\.stamp$/.test(old) && old < path.basename(stamp)) await fs.rm(path.join(registry(home),old),{force:true});
      }
      const open = await Promise.all(openWorkspaces.map(dir => fs.realpath(dir)));
      const cutoff = now() - keepDays * 86400000;
      const retained = tree => !tree.createdAt || tree.createdAt > cutoff || open.some(dir=>contains(tree.path,dir));
      for (const entry of entries) {
        try {
          // A maintenance lock would reject foreground Apply and conversation turns even on a checkout we must keep.
          if (retained(entry)) { result.skipped++; continue; }
          const removed = await selected({workspace:entry.sourceWorkspace,id:entry.id},async tree => {
            if (retained(tree)) return false;
            const marker = (await git(tree.root,["config","--local","--get","branch."+tree.branch+".codefactoryWorktree"])).trim();
            if (marker !== tree.id || contains(tree.path,tree.root)) return false;
            let incomplete = false;
            const sessions = await listSessions(home,tree.workspace,undefined,false,undefined,{
              includeArchived:true,onInvalidSession:() => { incomplete = true; }
            });
            if (incomplete) return false;
            const last = Math.max(tree.createdAt,...sessions.map(s=>Date.parse(s.updatedAt)));
            if (!Number.isFinite(last) || last > cutoff) return false;
            await remove(tree,{onlyMerged:true});
            return true;
          });
          if (removed) result.removed.push(entry.id);
          else result.skipped++;
        } catch { result.skipped++; } // Unavailable, busy, changed or no longer owned.
      }
      return result;
    },
    async checkoutRoot({workspace}) {
      try { return (await git(workspace,["rev-parse","--show-toplevel"])).trim(); }
      catch { return workspace; }
    },
    async checkoutBranch({workspace}) {
      try {
        return (await git(workspace,["symbolic-ref","--short","HEAD"])).trim();
      } catch {
        const commit=await git(workspace,["rev-parse","--short","HEAD"]).catch(()=>undefined);
        return commit ? "Detached at "+commit.trim() : undefined;
      }
    },
    async worktrees({workspace}) {
      const current = await fs.realpath(workspace || process.cwd());
      const sourceKey = workspaceStorageKey(home,current);
      return (await records(home)).filter(t =>
        same(t.workspace,current) || sourceKeyOf(t) === sourceKey);
    },
    async worktreeBase({workspace,baseRef=config.worktrees?.baseRef ?? "HEAD",details=false,title,suffix}) {
      const root=(await git(workspace,["rev-parse","--show-toplevel"])).trim();
      const head=(await git(root,["rev-parse","--verify","HEAD^{commit}"]).catch(()=>"")).trim();
      const result={baseRef};
      if (details) {
        const [changes,refs]=await Promise.all([
          git(root,["status","--porcelain=v1","-z","--no-renames","--untracked-files=all"]),
          git(root,["for-each-ref","--sort=-committerdate","--format=%(refname:short)%00%(objectname:short)%00%(subject)","refs/heads"])
        ]);
        result.staged=result.unstaged=result.untracked=0;
        result.sources=[];
        const local=await fs.realpath(workspace);
        function add(kind,file) {
          result[kind]++;
          const absolute=path.resolve(root,file);
          if (contains(local,absolute)) result.sources.push({kind,path:path.relative(local,absolute).split(path.sep).join("/")});
        }
        for (const entry of nulPaths(changes)) {
          const file=entry.slice(3);
          if (entry.startsWith("??")) add("untracked",file);
          else {
            if (entry[0]!==" ") add("staged",file);
            if (entry[1]!==" ") add("unstaged",file);
          }
        }
        result.branches=refs.split("\n").filter(Boolean).map(line=>{
          const [name,sha,subject]=line.split("\0");
          return {name,sha,subject:subject.slice(0,100)};
        });
      }
      if (!head) return {...result,initialCommitRequired:true,error:"Make an initial commit in the primary checkout before creating a worktree."};
      try {
        result.base=await resolveWorktreeBase({root,base:head},baseRef);
        if (typeof title==="string") {
          const dest=await treeDestination(root,config,title,suffix);
          result.destination={branch:dest.branch,path:dest.destination,suffix:dest.suffix};
        }
        result.subject=(await git(root,["log","-1","--format=%s",result.base])).trim().slice(0,120);
        return result;
      } catch (error) { return {...result,error:error.message}; }
    },
    async createWorktree({workspace,title="Task",baseRef=config.worktrees?.baseRef ?? "HEAD",expectedBase,suffix}) {
      const repo = await inspectRepository(workspace);
      repo.base=await resolveWorktreeBase(repo,baseRef);
      if (expectedBase!==undefined && repo.base!==expectedBase) throw new Error("The base commit changed. Refresh the preview before creating a worktree.");
      await outsideWorkspace(home,repo.root);
      const id=randomUUID();
      const {branch,parent,primary,leaf}=await treeDestination(repo.root,config,title,suffix ?? id.slice(0,8));
      await fs.mkdir(parent,{recursive:true});
      const dir = path.join(await fs.realpath(parent),leaf);
      if (contains(repo.root,dir) || contains(primary,dir)) throw new Error("Choose a worktree directory outside the source checkout.");
      if (contains(dir,await fs.realpath(home).catch(() => path.resolve(home)))) throw new Error("Choose an external user data directory.");
      await fs.mkdir(registry(home),{recursive:true,mode:0o700});
      const record = {...repo,id,branch,baseRef,createdAt:now(),path:dir,workspace:path.join(dir,path.relative(repo.root,repo.sourceWorkspace)),
        sourceStorageKey:workspaceStorageKey(home,repo.sourceWorkspace)};
      await git(repo.root, ["worktree","add","-b",branch,dir,repo.base]);
      try {
        try {
          await fs.access(path.join(dir,".gitmodules"));
          await git(dir,["-c","url.https://github.com/.insteadOf=git@github.com:",
            "-c","url.https://github.com/.insteadOf=ssh://git@github.com/",
            "submodule","update","--init","--recursive"],{timeout:120000});
        } catch (error) { if(error.code !== "ENOENT") throw error; }
        await fs.access(record.workspace);
        await git(repo.root,["config","--local","branch."+branch+".codefactoryWorktree",id]);
        const draft = path.join(registry(home),id+".tmp");
        try {
          await fs.writeFile(draft,JSON.stringify(record),{flag:"wx",mode:0o600});
          await fs.rename(draft,path.join(registry(home),id+".json"));
        } finally { await fs.rm(draft,{force:true}); }
      } catch (error) {
        await git(repo.root, ["worktree","remove","--force",dir]);
        await git(repo.root, ["branch","-D",branch]);
        throw error;
      }
      return record;
    },
    async worktreeOverlaps({workspace,id,details=false,primary=false}) {
      const current=await fs.realpath(workspace);
      const trees=(await records(home)).filter(t=>same(t.sourceWorkspace,current) || same(t.workspace,current));
      const tree=trees.find(item=>item.id===id);
      if (!tree) throw Error("Select a managed worktree.");
      await verifyTree(tree);
      const own=await changedPaths(tree),overlaps=[],unavailable=[];
      const peers=(await records(home)).filter(t=>same(t.root,tree.root) && t.id!==id);
      if(primary) peers.splice(0,peers.length,{path:tree.root,base:tree.base,branch:"Primary checkout"});
      let checked=0;
      for (const peer of peers) {
        try {
          if(!primary) await verifyTree(peer);
          const files=await changedPaths(peer);
          const shared=[...own].filter(file=>files.has(file));
          if (!shared.length) {checked++;continue;}
          const chats=primary ? [] : await listSessions(home,peer.workspace,undefined,false,undefined,{includeDrafts:true});
          for (const file of shared) {
            let kind="Shared path · inspect manually";
            let comparison;
            const show=details && overlaps.length<32;
            if(tree.base===peer.base || show) {
              const [left,right]=await Promise.all([overlapPatch(tree,file,show),overlapPatch(peer,file,show)]);
              const reason=left.reason || right.reason || (tree.base!==peer.base ? "Different base commits" :
                (!left.ranges.length || !right.ranges.length) ? "No comparable original lines · new file or metadata change" : "");
              if(tree.base===peer.base && left.ranges.length && right.ranges.length) {
                kind=left.ranges.some(([a,b])=>right.ranges.some(([c,d])=>a<=d && c<=b)) ? "Overlapping lines" : "Separate hunks";
                if(show && !reason && left.fingerprint && left.fingerprint===right.fingerprint && left.view===right.view && !left.truncated && !right.truncated)
                  kind="Matching edits";
              }
              if(show) comparison={left,right,reason};
            }
            overlaps.push({file,kind,branch:peer.branch,...(details && {comparison}),chats:chats.map(({sessionId,title})=>({sessionId,title}))});
          }
          checked++;
        } catch {unavailable.push(peer.branch);}
      }
      return {overlaps,unavailable,...(details && {checked,primary,checkedAt:Date.now()})};
    },
    inspectWorktree: input => selected(input,async tree => {
      const tracked=nulPaths(await git(tree.path,["diff","--name-only","--no-renames","-z",tree.base]));
      const pending=nulPaths(await git(tree.path,["diff","--cached","--name-only","--no-renames","-z","HEAD"]));
      const untracked=nulPaths(await git(tree.path,["ls-files","--others","--exclude-standard","-z"]));
      const files=[...new Set([...tracked,...pending,...untracked])].sort();
      return {...tree,files,changed:Boolean(files.length),...(input.purpose === "apply" ? {} : await removalPreview(tree))};
    }),
    applyWorktree: input => selected(input,tree => apply(tree,input.onProgress)),
    previewWorktree: input => selected(input,tree => publication(tree)),
    publishWorktree: input => selected(input,tree => publish(tree,input)),
    removeWorktree: input => selected(input,tree => remove(tree,input)),
  };
}
