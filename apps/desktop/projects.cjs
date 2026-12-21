const fs = require("node:fs/promises");
const path = require("node:path");
const {randomUUID} = require("node:crypto");

const sameFolder = (a,b) => path.relative(a,b) === "";

function projectById(settings, id) {
  const project = settings.projects?.find(item => item.id === id);
  if (!project || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
    throw Error("Choose a saved project.");
  return project;
}

function displayName(name) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100 || /[\x00-\x1f]/.test(name))
    throw Error("Enter a project name of up to 100 characters.");
  return name.trim();
}

async function selectedFolders(paths) {
  const folders = [];
  for (const selection of paths) {
    const dir = await fs.realpath(selection);
    if (!(await fs.stat(dir)).isDirectory()) throw Error("Choose a folder for the project.");
    if (!folders.some(item => sameFolder(item,dir))) folders.push(dir);
  }
  if (!folders.length) throw Error("Choose at least one folder for the project.");
  return folders;
}

function createProject(name, folders) {
  return {id:randomUUID(), name:displayName(name), folders, lastFolder:folders[0]};
}

function extendProject(project, additions) {
  const folders = [...project.folders], identities = {...project.folderIdentities};
  for (const dir of additions) {
    if (folders.some(item => sameFolder(item,dir))) continue;
    // A different folder can later appear at a reconnected folder's old path.
    if (!identities[dir] && Object.values(identities).some(id => path.isAbsolute(id) && sameFolder(dir,id))) identities[dir] = randomUUID();
    folders.push(dir);
  }
  const updated = {...project,folders,...(Object.keys(identities).length && {folderIdentities:identities})};
  if (updated.removedFolder && folders.some(dir=>sameFolder(dir,updated.removedFolder.path))) delete updated.removedFolder;
  return updated;
}

function removeProjectFolder(project, folder) {
  const index = project.folders.indexOf(folder);
  if (index < 0) throw Error("That folder is no longer in this project.");
  const folders = project.folders.filter(dir => dir !== folder);
  return {...project, folders, lastFolder:project.lastFolder === folder ? folders[0] : project.lastFolder,
    removedFolder:{path:folder,index,token:randomUUID()}};
}

function undoProjectFolderRemoval(project, token) {
  const removed = project.removedFolder;
  if (!removed || removed.token !== token || project.folders.includes(removed.path))
    throw Error("The project folders changed. Check the current folder list.");
  const {removedFolder,...restored} = project;
  restored.folders = [...project.folders];
  restored.folders.splice(removed.index,0,removed.path);
  return restored;
}

function reconnectProjectFolder(project, source, destination) {
  if (!project.folders.includes(source)) throw Error("The project folder changed. Reopen Projects.");
  if (project.folders.some(dir => sameFolder(dir,destination))) throw Error("That folder is already in this project.");
  const identities = {...project.folderIdentities};
  identities[destination] = identities[source] ?? source;
  delete identities[source];
  return {...project,folders:project.folders.map(dir => dir === source ? destination : dir),
    lastFolder:project.lastFolder === source ? destination : project.lastFolder,folderIdentities:identities};
}

async function unavailableFolders(project) {
  const folders = await Promise.all(project.folders.map(async dir =>
    (await fs.stat(dir).catch(() => undefined))?.isDirectory() ? null : dir));
  return folders.filter(Boolean);
}

async function availableFolder(project, requested) {
  if (requested !== undefined && !project.folders.includes(requested)) throw Error("Choose a folder in this project.");
  const candidates = requested !== undefined ? [requested] : new Set([project.lastFolder,...project.folders].filter(dir=>project.folders.includes(dir)));
  for (const dir of candidates) {
    if (dir && (await fs.stat(dir).catch(() => undefined))?.isDirectory()) return dir;
  }
  if (requested !== undefined) throw Error("Project folder unavailable. Open Projects to locate the folder.");
}

function projectHome(home,project) {
  return project ? path.join(home,"desktop","projects",project.id) : home;
}

function workspaceIdentity(project,root) {
  return project ? project.id + "\0" + (project.folderIdentities?.[root] ?? root ?? "") : root;
}

const disconnected = error => ["ENOENT","ENOTDIR","EACCES","EPERM"].includes(error.code);

async function projectLocations(project,worktrees) {
  const missing = await unavailableFolders(project);
  const folders = await Promise.all(project.folders.filter(folder => !missing.includes(folder)).map(async folder => {
    try {
      const trees = await worktrees({workspace:folder});
      return [{folder,workspace:folder},...trees.map(tree => ({folder,workspace:tree.workspace,treeId:tree.id,
        treeLabel:tree.branch || tree.title || path.basename(tree.workspace)}))];
    } catch (error) {
      if (disconnected(error)) return [];
      throw error;
    }
  }));
  return {locations:folders.flat(),missing};
}

async function projectSessions(project, home, listSessions, worktrees, locations) {
  locations ??= (await projectLocations(project,worktrees)).locations;
  const rows = await Promise.all(locations.map(async ({workspace,...scope}) => {
    try { return (await listSessions(home,workspace)).map(item => ({...item,...scope})); }
    catch (error) { if (disconnected(error)) return []; throw error; }
  }));
  return rows.flat().sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
}

function attentionItems(saved,live) {
  const active = new Set(live.map(row => row.sessionId).filter(Boolean));
  const states = {complete:"Ready for review",failed:"Failed",cancelled:"Stopped"};
  const items = saved.filter(row => states[row.outcome] && !row.reviewed && !active.has(row.sessionId))
    .map(row => ({...row,status:states[row.outcome]}));
  const order = {"Approval needed":0,"Answer needed":0,"Failed":1,"Stopped":2,"Ready for review":3,"Running":4};
  return [...items,...live].sort((a,b) => order[a.status]-order[b.status] || b.updatedAt.localeCompare(a.updatedAt));
}

async function searchProjectSessions(project,home,query,signal,searchSessions,worktrees,scope) {
  const rows = [], limit = 60;
  const {locations,missing} = await projectLocations(project,worktrees);
  if (scope != null && (!project.folders.includes(scope.folder) ||
      (scope.treeId != null && !locations.some(location => location.folder === scope.folder && location.treeId === scope.treeId))))
    throw Error("That search location is unavailable. Choose another folder or worktree.");
  for (const {workspace,...location} of locations) {
    signal.throwIfAborted();
    if (scope && (location.folder !== scope.folder || (scope.treeId && location.treeId !== scope.treeId))) continue;
    let found;
    try { found = await searchSessions(home,workspace,query,signal); }
    catch (error) { if (disconnected(error)) continue; throw error; }
    for (const group of found.groups) {
      const chat = {...location,sessionId:group.sessionId,title:group.title};
      const hits = group.titleMatch ? [{snippet:group.titleMatch},...group.matches] : group.matches;
      for (const hit of hits) {
        if (rows.length === limit) return {rows,locations,missing,truncated:true};
        rows.push({...chat,...hit});
      }
    }
    if (found.truncated) return {rows,locations,missing,truncated:true};
  }
  return {rows,locations,missing,truncated:false};
}

module.exports = {projectById, displayName, selectedFolders, createProject, extendProject, availableFolder, projectHome,
  workspaceIdentity, projectLocations, projectSessions, searchProjectSessions, sameFolder, attentionItems, unavailableFolders, reconnectProjectFolder,
  removeProjectFolder, undoProjectFolderRemoval};
