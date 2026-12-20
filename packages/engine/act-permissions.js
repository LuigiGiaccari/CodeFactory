import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const initial = Object.freeze({read:true, edit:false, commands:false, mcp:false, web:false});
const categories = Object.keys(initial);
const settingsFile = (home, workspace) => outsideWorkspace(path.join(home,"settings","act-permissions.json"),workspace);

export function checkedPermissions(value, previousWeb = false) {
  // Four-switch clients never saw the Web grant. Preserve it when updating an
  // existing record; legacy stored records start with manual Web approval.
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !categories.includes(key)) ||
      !categories.every(key => Object.hasOwn(value,key) ? typeof value[key] === "boolean" : key === "web")) {
    throw new Error("Act permissions require a boolean for each of read, edit, commands, mcp and web.");
  }
  return {...value, web:Object.hasOwn(value,"web") ? value.web : previousWeb};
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
  const expected = checkedPermissions(previous,current.web);
  if (!categories.every(key => current[key] === expected[key])) throw new Error("Act permissions changed. Refresh and try again.");
}

export async function readActDefaults(home, workspace) {
  const file = await settingsFile(home,workspace);
  return checkedPermissions(await readJson(file,initial));
}

export async function writeActDefaults(home, workspace, permissions, previous) {
  const file = await settingsFile(home,workspace);
  return updateFile(file,{...initial},data => {
    const current = checkedPermissions(data);
    checkPreviousPermissions(current,previous);
    const next = checkedPermissions(permissions,current.web);
    Object.assign(data,next);
    return next;
  },"The default Act permission setting");
}
