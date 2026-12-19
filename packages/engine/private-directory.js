import fs from "node:fs/promises";
import path from "node:path";

async function realDestination(file) {
  try { return await fs.realpath(file); }
  catch (error) {
    if (error.code !== "ENOENT" || path.dirname(file)===file) throw error;
    return path.join(await realDestination(path.dirname(file)), path.basename(file));
  }
}

export async function outsideWorkspace(directory, workspace) {
  const root = await fs.realpath(workspace || process.cwd());
  const target = await realDestination(path.resolve(directory));
  const relative = path.relative(root, target);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    throw new Error("Choose a user data directory outside this workspace.");
  return target;
}
