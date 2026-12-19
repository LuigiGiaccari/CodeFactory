import fs from "node:fs/promises";
import path from "node:path";

const windows = process.platform === "win32";

// Keep ordinary tool discovery, OS paths and locale. Provider credentials and
// runtime startup options from the host are never copied wholesale to children.
export function toolEnvironment() {
  const allowed = new Set([
    "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TMP", "TEMP",
    "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "HOMEDRIVE", "HOMEPATH", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  ]);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(windows ? key.toUpperCase() : key)));
}

export async function findExecutable(command, root, { outsideWorkspace = false } = {}) {
  const explicit = path.isAbsolute(command) || command.includes("/") || (windows && command.includes("\\"));
  const directories = explicit ? [root] : (process.env.PATH || "").split(path.delimiter).filter(dir => path.isAbsolute(dir));
  const filename = windows && !path.extname(command) ? command + ".exe" : command;
  if (windows && !/\.(?:exe|com)$/i.test(filename))
    throw new Error("Choose a native executable. Scripts require an explicit interpreter.");
  for (const dir of directories) {
    const candidate = path.resolve(dir, filename);
    try {
      if (!(await fs.stat(candidate)).isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      if (outsideWorkspace) {
        const resolved = await fs.realpath(candidate);
        const relative = path.relative(root, resolved);
        if (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep)) continue;
        return resolved;
      }
      return candidate;
    } catch (error) {
      if (!["EACCES", "ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  throw new Error("Executable unavailable. Check your PATH or supply an executable path.");
}
