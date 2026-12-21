import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const instructions = new Map([
  ["default",""],
  ["compact","Answer concisely. Lead with the result or the next action. Include the evidence, errors, and qualifications the user needs. Skip process narration, repeated summaries, and recaps of the prompt. Give more detail when the user asks for it."],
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
