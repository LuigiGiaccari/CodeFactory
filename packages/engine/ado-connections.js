import path from "node:path";
import fs from "node:fs/promises";
import {git} from "./worktrees.js";
import {outsideWorkspace} from "./private-directory.js";
import {readJson,updateFile} from "./private-json.js";
import {adoRequest,segment} from "./ado-transport.js";

function connectionName(name) {
  if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) throw Error("Choose a short connection name.");
  return name;
}

export function checkedConnection(input) {
  const name = connectionName(input.name);
  const url = new URL(input.collection);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw Error("Use an HTTPS collection URL without credentials, query or fragment.");
  for (const part of url.pathname.split("/").filter(Boolean)) segment(decodeURIComponent(part));
  const {auth, project="", repository="", patEnv="AZURE_DEVOPS_PAT", version="7.1"} = input;
  if (!["pat","windows"].includes(auth)) throw Error("Choose PAT or Windows integrated sign-in.");
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(patEnv)) throw Error("Supply the name of the PAT environment variable.");
  if (!/^\d{1,2}\.\d{1,2}$/.test(version)) throw Error("Choose a REST version such as 7.1.");
  if (project) segment(project);
  if (repository) segment(repository);
  if (repository && !project) throw Error("A default repository requires a project.");
  return {name,collection:url.href.replace(/\/+$/,""),auth,patEnv,version,project,repository};
}

const settingsPath = home => path.join(home,"ado-connections.json");
export async function listConnections(home,workspace) {
  const rows = await readJson(settingsPath(home),[]);
  if (!Array.isArray(rows)) throw Error("Invalid private Azure DevOps settings.");
  if (rows.length) await outsideWorkspace(settingsPath(home),workspace);
  return rows.map(checkedConnection);
}

export async function saveConnection(home,workspace,entry,remove=false) {
  const name = connectionName(entry.name);
  const next = remove ? null : checkedConnection(entry);
  const file = await outsideWorkspace(settingsPath(home),workspace);
  return updateFile(file,[],rows=>{
    const index = rows.findIndex(row=>row.name === name);
    if (!remove && index>=0 && entry.createOnly) throw Error("That connection name is already saved. Choose another name.");
    if (remove && index < 0) throw Error("Unknown Azure DevOps connection.");
    if (index >= 0) rows.splice(index,1);
    if (next) rows.push(next);
    return rows.map(checkedConnection);
  },"Azure DevOps connections",1000);
}

export function parseAdoUrl(input) {
  let url;
  try {url=new URL(input);} catch {return;}
  if (url.protocol !== "https:" || url.password) return;
  const match = /^(.*?)\/([^/]+)\/_git\/([^/]+)(?:\/pullrequest\/([1-9]\d*))?\/?$/i.exec(url.pathname);
  if (!match || Number(match[4]) > 2147483647) return;
  const [,prefix,project,repository,id] = match;
  try {
    const target = {collection:url.origin+prefix,project:decodeURIComponent(project),repository:decodeURIComponent(repository)};
    segment(target.project); segment(target.repository);
    return {...target,...(id && {pullId:Number(id)})};
  } catch {return;}
}

export async function checkoutTargets(root,signal) {
  let output;
  try { output=await git(root,["config","--get-regexp","^remote\\..*\\.url$"],{signal,maxBuffer:65536}); }
  catch {signal?.throwIfAborted(); return [];}
  const targets = new Map();
  for (const line of output.trim().split(/\r?\n/)) {
    const target = parseAdoUrl(line.slice(line.indexOf(" ")+1));
    if (target) targets.set(JSON.stringify(target).toLowerCase(),target);
  }
  return [...targets.values()];
}

export async function discoverTargets(root,connections,signal) {
  const results = [];
  const directories=[root],ignored=new Set(["node_modules","dist","target","build","vendor"]);
  let visited=0;
  while (visited<directories.length) {
    signal?.throwIfAborted();
    if (directories.length>2000) throw Error("Discovery exceeds 2000 directories. Choose a narrower workspace.");
    const dir=directories[visited++];
    const checkout=await fs.lstat(path.join(dir,".git")).then(()=>true,error=>{
      if (error.code==="ENOENT") return false;
      throw error;
    });
    if (checkout) {
      for (const target of await checkoutTargets(dir,signal)) {
        const names=connections.filter(c=>same(c.collection,target.collection)).map(c=>c.name);
        if (names.length) results.push({checkout:path.relative(root,dir)||".",connections:names,...target});
      }
      continue;
    }
    for (const entry of await fs.readdir(dir,{withFileTypes:true})) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith(".") && !ignored.has(entry.name))
        directories.push(path.join(dir,entry.name));
    }
  }
  return results;
}

const same = (a,b) => a.toLowerCase() === b.toLowerCase();
export async function selectTarget(connections,args,root,signal) {
  let candidates = connections.filter(c=>!args.connection || c.name === args.connection);
  const link = args.pullUrl && parseAdoUrl(args.pullUrl);
  if (args.pullUrl && !link?.pullId) throw Error("Use an HTTPS Azure DevOps pull request URL.");
  let remotes = link ? [link] : await checkoutTargets(root,signal);
  if (!remotes.length && !args.project && !args.repository && !args.connection &&
      !await fs.lstat(path.join(root,".git")).then(()=>true,()=>false))
    remotes=await discoverTargets(root,candidates,signal);
  let matches = [];
  for (const c of candidates) for (const target of remotes) {
    if ((!args.connection && candidates.length>1) && ((c.project && !same(c.project,target.project)) ||
        (c.repository && !same(c.repository,target.repository)))) continue;
    if (same(c.collection,target.collection) && (!args.project || same(args.project,target.project)) &&
        (!args.repository || same(args.repository,target.repository))) matches.push({c,target});
  }
  if (link && !matches.length) throw Error("The pull request URL does not match the selected connection and target.");
  if (!matches.length && remotes.length && !args.connection && !args.project && !args.repository)
    throw Error("The checkout does not match a configured Azure DevOps connection. Select an explicit target.");
  if (matches.length > 1) throw Error("Several Azure DevOps targets match. Select a connection, project and repository.");
  if (matches.length) candidates=[matches[0].c];
  if (candidates.length !== 1) throw Error("Select an Azure DevOps connection by name.");
  const connection = candidates[0], remote = matches[0]?.target;
  const project = args.project || remote?.project || connection.project;
  const repository = args.repository || remote?.repository || (same(project,connection.project) ? connection.repository : "");
  if (project) segment(project);
  if (repository) segment(repository);
  return {connection,project,repository,pullId:link?.pullId,checkout:!link && remote ? path.resolve(root,remote.checkout || ".") : undefined};
}

export async function testConnection(connection,signal,request=adoRequest) {
  const {data} = await request(connection,{collection:true,path:"_apis/connectionData",
    query:{"api-version":connection.version+"-preview.1"}},signal);
  if (!data?.authenticatedUser?.id || /^0+-0+-0+-0+-0+$/.test(data.authenticatedUser.id))
    throw Error("Azure DevOps did not confirm an authenticated identity.");
  return {connection:connection.name,identity:data.authenticatedUser.providerDisplayName || data.authenticatedUser.id};
}
