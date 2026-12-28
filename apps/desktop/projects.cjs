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
  if (!project.folders.includes(source)) throw Error("The project folder changed. Reopen Folders from its project in Chats.");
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
  if (requested !== undefined) throw Error("Project folder unavailable. Choose Folders from its project in Chats to locate it.");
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

async function conversationSearchPage(locations,query,signal,searchSessions,cursor,archivedOnly=false,matchIn="all",filters={}) {
  const groups = [];
  let remaining = 60, outsideTables=0;
  const start = cursor ? locations.findIndex(location => location.home === cursor.home && location.workspace === cursor.workspace) : 0;
  if (start < 0) throw Error("The search location changed. Search again.");
  for (let index = start; index < locations.length; index++) {
    signal.throwIfAborted();
    const {home,workspace,includeSession,...location} = locations[index];
    let found;
    try {
      found = await searchSessions(home,workspace,query,signal,{...filters,limit:remaining,paged:true,archivedOnly,includeSession,matchIn,
        cursor:index === start ? cursor?.within : undefined});
    } catch (error) { if (disconnected(error)) continue; throw error; }
    outsideTables+=found.outsideTables || 0;
    for (const group of found.groups) {
      groups.push({...group,...location});
      remaining -= Number(!!group.titleMatch) + group.matches.length;
    }
    if (found.truncated) return {groups,nextCursor:{home,workspace,within:found.nextCursor}};
  }
  return {groups,...(outsideTables && {outsideTables})};
}

async function searchProjectSessions(project,home,query,signal,searchSessions,worktrees,scope,cursor,catalog,flags) {
  const rows = [];
  const {locations,missing} = catalog || await projectLocations(project,worktrees);
  if (scope != null && (!locations.some(location=>location.folder === scope.folder) ||
      (scope.treeId != null && !locations.some(location => location.folder === scope.folder && location.treeId === scope.treeId))))
    throw Error("That search location is unavailable. Choose another folder or worktree.");
  const selected = locations.filter(location => !scope || (location.folder === scope.folder && (!scope.treeId || location.treeId === scope.treeId)));
  const page = await conversationSearchPage(selected.map(location=>({home,...location})),query,signal,searchSessions,cursor,flags?.archivedOnly===true,flags?.matchIn ?? "all",flags);
  for (const {titleMatch,matches,...chat} of page.groups) {
    if (titleMatch) rows.push({...chat,snippet:titleMatch});
    for (const hit of matches) rows.push({...chat,...hit});
  }
  return {rows,...(page.outsideTables && {outsideTables:page.outsideTables}),locations:publicLocations(locations),missing,truncated:!!page.nextCursor,nextCursor:page.nextCursor};
}

function publicLocations(locations) {
  const seen = new Set();
  return locations.filter(location=>{
    const key = JSON.stringify([location.folder,location.treeId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({folder,treeId,treeLabel})=>({folder,treeId,treeLabel}));
}

// Filing changes where a conversation is listed. Its navigation target always
// identifies the project and workspace that own its journal and permissions.
function filedProjectHistory(groups,id,includeArchived=false) {
  const sessions = [], locations = [];
  const projectIds = new Set(groups.map(group=>group.id));
  for (const group of groups) {
    const includeSession = row => (projectIds.has(row.sidebarProjectId) ? row.sidebarProjectId : group.id) === id;
    const filed = group.sessions.filter(row=>(includeArchived || !row.archived) && includeSession(row));
    sessions.push(...filed.filter(row=>!row.archived).map(row=>({...row,projectId:group.id})));
    const foreign = new Set(filed.map(row=>row.physical));
    for (const {physical,...location} of group.locations) {
      if (group.id === id || foreign.has(physical)) locations.push({...location,projectId:group.id,home:group.home,includeSession});
    }
  }
  sessions.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  return {sessions,locations,missing:groups.find(group=>group.id === id)?.missing || []};
}

module.exports = {projectById, displayName, selectedFolders, createProject, extendProject, availableFolder, projectHome, filedProjectHistory, publicLocations,
  workspaceIdentity, projectLocations, projectSessions, conversationSearchPage, searchProjectSessions, sameFolder, unavailableFolders, reconnectProjectFolder,
  removeProjectFolder, undoProjectFolderRemoval};
