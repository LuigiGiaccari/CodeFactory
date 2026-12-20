import { createHash } from "node:crypto";
import path from "node:path";

const canonical = value => process.platform === "win32" ? value.toLowerCase() : value;
const aliases = new Map();

// Desktop restores these project-scoped identities from its settings. File
// access still uses the selected physical directory; only private data is keyed here.
export function setWorkspaceStorageAliases(home, identities = {}) {
  const key = canonical(path.resolve(home));
  const entries = Object.entries(identities).map(([root,id]) => [canonical(root),id]);
  if (entries.length) aliases.set(key,new Map(entries));
  else aliases.delete(key);
}

export function workspaceStorageKey(home, root) {
  const identity = aliases.get(canonical(path.resolve(home)))?.get(canonical(root)) ?? root;
  return physicalStorageKey(identity);
}

export function physicalStorageKey(root) {
  return createHash("sha256").update(canonical(root)).digest("hex");
}
