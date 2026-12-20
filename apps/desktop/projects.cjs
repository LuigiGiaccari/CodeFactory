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
  return {...project,folders:[...project.folders,...additions.filter(dir => !project.folders.some(item => sameFolder(item,dir)))]};
}

async function availableFolder(project, requested) {
  if (requested !== undefined && !project.folders.includes(requested)) throw Error("Choose a folder in this project.");
  const candidates = requested !== undefined ? [requested] : new Set([project.lastFolder,...project.folders]);
  for (const dir of candidates) {
    if (dir && (await fs.stat(dir).catch(() => undefined))?.isDirectory()) return dir;
  }
  throw Error("Project folder unavailable.");
}

function projectHome(home,project) {
  return project ? path.join(home,"desktop","projects",project.id) : home;
}

function workspaceIdentity(project,root) {
  return project ? project.id + "\0" + root : root;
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

async function searchProjectSessions(project,home,query,signal,searchSessions,worktrees) {
  const rows = [], limit = 60;
  for (const folder of project.folders) {
    signal.throwIfAborted();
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
          if (rows.length === limit) return {rows,truncated:true};
          rows.push({...chat,...hit});
        }
      }
      if (found.truncated) return {rows,truncated:true};
    }
  }
  return {rows,truncated:false};
}

module.exports = {projectById, displayName, selectedFolders, createProject, extendProject, availableFolder, projectHome,
  workspaceIdentity, projectSessions, searchProjectSessions, sameFolder};
