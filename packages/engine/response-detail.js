import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

const instructions = new Map([
  ["default",""],
  ["compact","Answer concisely. Lead with the outcome, the most important evidence and any remaining blocker. For a small fix, one short paragraph can cover the change and verification. For a larger investigation, link directly to available reports, measurements and HTML pages with descriptive Markdown labels. Use only known paths or URLs. If the evidence exists only in the reply, put supporting tables or structured data after the summary under a descriptive heading. During tool use, give a brief public progress update when a finding changes the next step. Skip routine narration and recaps. Follow the user's requested detail and output format."],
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
