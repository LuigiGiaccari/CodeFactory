import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const instructions = new Map([
  ["default",""],
  ["compact","Answer concisely. For a small fix use a short paragraph describing the result and verification. For a larger investigation or PR, group the findings, checks and outstanding issues when that helps. During tool use, give a brief public progress update when a finding changes the next step. Skip routine narration and recaps. Give more detail when requested."],
  ["detailed","Give a detailed answer with relevant context, evidence, and examples when they help."],
]);

export function detailInstruction(value = "default") {
  if (!instructions.has(value)) throw Error("Choose Compact, Default or Detailed response detail.");
  return instructions.get(value);
}

export async function responseDetail(home, workspace, value) {
  const file = await outsideWorkspace(path.join(home,"preferences","response-detail.json"),workspace);
  if (value === undefined) {
    const saved = await readJson(file,{value:"compact"});
    return instructions.has(saved?.value) ? saved.value : "compact";
  }
  detailInstruction(value);
  await updateFile(file,{value:"compact"},settings => { settings.value=value; },"Response detail",3000);
  return value;
}
