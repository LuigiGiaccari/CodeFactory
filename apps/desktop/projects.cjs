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
    if (Object.values(identities).some(id => path.isAbsolute(id) && sameFolder(dir,id))) identities[dir] = randomUUID();
    folders.push(dir);
  }
  return {...project,folders,...(Object.keys(identities).length && {folderIdentities:identities})};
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

async function projectSessions(project, home, listSessions, worktrees) {
  const rows = await Promise.all(project.folders.map(async folder => {
    try {
      const trees = await worktrees({workspace:folder});
      const groups = await Promise.all([{workspace:folder},...trees].map(async tree => {
        try {
          const sessions = await listSessions(home,tree.workspace);
          return sessions.map(item => ({...item,folder,...(tree.id && {treeId:tree.id})}));
        } catch (error) {
          if (disconnected(error)) return [];
          throw error;
        }
      }));
      return groups.flat();
    } catch (error) {
      // Other roots remain browsable while a project folder is disconnected.
      if (disconnected(error)) return [];
      throw error;
    }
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

async function searchProjectSessions(project,home,query,signal,searchSessions,worktrees) {
  const rows = [], limit = 60;
  const missing = await unavailableFolders(project);
  for (const folder of project.folders) {
    signal.throwIfAborted();
    if (missing.includes(folder)) continue;
    let trees;
    try { trees = await worktrees({workspace:folder}); }
    catch (error) { if (disconnected(error)) continue; throw error; }
    for (const tree of [{workspace:folder},...trees]) {
      let found;
      try { found = await searchSessions(home,tree.workspace,query,signal); }
      catch (error) { if (disconnected(error)) continue; throw error; }
      for (const group of found.groups) {
        const chat = {folder,sessionId:group.sessionId,title:group.title,...(tree.id && {treeId:tree.id})};
        const hits = group.titleMatch ? [{snippet:group.titleMatch},...group.matches] : group.matches;
        for (const hit of hits) {
          if (rows.length === limit) return {rows,missing,truncated:true};
          rows.push({...chat,...hit});
        }
      }
      if (found.truncated) return {rows,missing,truncated:true};
    }
  }
  return {rows,missing,truncated:false};
}

module.exports = {projectById, displayName, selectedFolders, createProject, extendProject, availableFolder, projectHome,
  workspaceIdentity, projectSessions, searchProjectSessions, sameFolder, attentionItems, unavailableFolders, reconnectProjectFolder};
