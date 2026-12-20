import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const initial = Object.freeze({read:true, edit:false, commands:false, mcp:false});
const categories = Object.keys(initial);
const settingsFile = (home, workspace) => outsideWorkspace(path.join(home,"settings","act-permissions.json"),workspace);

export function checkedPermissions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== categories.length ||
      !categories.every(key => Object.hasOwn(value,key) && typeof value[key] === "boolean")) {
    throw new Error("Act permissions require a boolean for each of read, edit, commands and mcp.");
  }
  return {...value};
}

export function sessionPermissions(session) {
  return checkedPermissions(session.actPermissions === undefined ? initial : session.actPermissions);
}

export function applyDraftPermissions(session, input) {
  if (input.actPermissions === undefined) return;
  if (input.sessionId) throw new Error("Change an existing conversation's Act permissions using its permission settings.");
  session.actPermissions = checkedPermissions(input.actPermissions);
}

export function checkPreviousPermissions(current, previous) {
  if (previous === undefined) return;
  const expected = checkedPermissions(previous);
  if (!categories.every(key => current[key] === expected[key])) throw new Error("Act permissions changed. Refresh and try again.");
}

export async function readActDefaults(home, workspace) {
  const file = await settingsFile(home,workspace);
  return checkedPermissions(await readJson(file,initial));
}

export async function writeActDefaults(home, workspace, permissions, previous) {
  const file = await settingsFile(home,workspace);
  return updateFile(file,{...initial},data => {
    checkPreviousPermissions(checkedPermissions(data),previous);
    Object.assign(data,permissions);
    return {...data};
  },"The default Act permission setting");
}
