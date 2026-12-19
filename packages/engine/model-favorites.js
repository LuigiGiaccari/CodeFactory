import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";

export function modelFavorites(home, models) {
  // Separate markers let two clients star different models without overwriting
  // each other's choices. Provider IDs can contain arbitrary path characters.
  const keys = new Map(models.map(({id}) => [id, createHash("sha256").update(id).digest("hex")]));
  const directory = workspace => outsideWorkspace(path.join(home, "model-favorites"), workspace);

  async function list(dir) {
    let names;
    try { names = new Set(await fs.readdir(dir)); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    const stars = await Promise.all([...keys].filter(([, key]) => names.has(key)).map(async ([id, key]) => {
      try {
        const stat = await fs.lstat(path.join(dir, key));
        if (stat.isFile()) return {id, time:stat.mtimeMs};
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }));
    return stars.filter(Boolean).sort((a, b) => a.time - b.time).map(star => star.id);
  }

  return {
    async favoriteModels({workspace} = {}) {
      return list(await directory(workspace));
    },
    async setModelFavorite({workspace, id, favorite}) {
      if (!keys.has(id) || typeof favorite !== "boolean") throw Error("Choose a configured model and a favorite state.");
      const dir = await directory(workspace);
      const marker = path.join(dir, keys.get(id));
      if (favorite) {
        await fs.mkdir(dir, {recursive:true, mode:0o700});
        try { await fs.writeFile(marker, "", {flag:"wx", mode:0o600}); }
        catch (error) { if (error.code !== "EEXIST") throw error; }
      } else {
        await fs.rm(marker, {force:true});
      }
      return list(dir);
    },
  };
}
