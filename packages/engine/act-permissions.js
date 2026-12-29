import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const initial = Object.freeze({read:true, edit:false, commands:false, mcp:false, web:false, conversations:false});
const categories = Object.keys(initial);
const settingsFile = (home, workspace) => outsideWorkspace(path.join(home,"settings","act-permissions.json"),workspace);

export function checkedPermissions(value, previous) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !categories.includes(key)) ||
      !categories.every(key => Object.hasOwn(value,key) ? typeof value[key] === "boolean" : key === "web" || key === "conversations")) {
    throw new Error("Act permissions require a boolean for each action.");
  }
  // Five-action Full Automatic records inherit the new read grant. When an
  // older client edits settings, preserve grants it cannot display.
  const legacyFull = value.web === true && value.read && value.edit && value.commands && value.mcp;
  return {...value, web:value.web ?? previous?.web ?? false,
    conversations:value.conversations ?? previous?.conversations ?? legacyFull};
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
  const expected = checkedPermissions(previous,current);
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
    const next = checkedPermissions(permissions,current);
    Object.assign(data,next);
    return next;
  },"The default Act permission setting");
}
