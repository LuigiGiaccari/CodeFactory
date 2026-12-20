import { createHash } from "node:crypto";
import path from "node:path";

const canonical = value => process.platform === "win32" ? value.toLowerCase() : value;
const aliases = new Map();

// Desktop restores these project-scoped identities from its settings. File
// access still uses the selected physical directory; only private data is keyed here.
export function setWorkspaceStorageAliases(home, identities = {}) {
  const key = canonical(path.resolve(home));
  const entries = Object.entries(identities).map(([root,id]) => [canonical(root),{root,id}]);
  if (entries.length) aliases.set(key,new Map(entries));
  else aliases.delete(key);
}

export function workspaceStorageIdentity(home, root) {
  return aliases.get(canonical(path.resolve(home)))?.get(canonical(root))?.id ?? root;
}

export function projectRootPaths(home, identities = []) {
  const bindings = aliases.get(canonical(path.resolve(home)));
  const paths = new Map(Array.from(bindings?.values() || [],entry => [canonical(entry.id),entry.root]));
  return identities.map(identity => {
    const root = paths.get(canonical(identity)) ?? identity;
    if (!path.isAbsolute(root)) throw Error("Reconnect this conversation's project folder in Desktop.");
    return root;
  });
}

export function workspaceStorageKey(home, root) {
  return physicalStorageKey(workspaceStorageIdentity(home,root));
}

export function physicalStorageKey(root) {
  return createHash("sha256").update(canonical(root)).digest("hex");
}
