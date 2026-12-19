import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { modelFavorites } from "../packages/engine/model-favorites.js";

test("parallel clients can star provider IDs and see only their configured models", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cf-model-stars-"));
  t.after(() => fs.rm(tmp, {recursive:true, force:true}));
  const home = path.join(tmp, "user-data"), workspace = path.join(tmp, "workspace");
  const otherWorkspace = path.join(tmp, "other");
  await Promise.all([fs.mkdir(workspace), fs.mkdir(otherWorkspace)]);
  const models = [{id:"provider/a"}, {id:"../b"}];
  const first = modelFavorites(home, models), second = modelFavorites(home, models.slice(1));
  assert.deepEqual(await first.favoriteModels({workspace}), []);
  await Promise.all([
    first.setModelFavorite({workspace, id:"provider/a", favorite:true}),
    second.setModelFavorite({workspace:otherWorkspace, id:"../b", favorite:true}),
  ]);
  assert.deepEqual(new Set(await first.favoriteModels({workspace})), new Set(["provider/a", "../b"]));
  assert.deepEqual(await second.setModelFavorite({workspace, id:"../b", favorite:true}), ["../b"]);
  await second.setModelFavorite({workspace, id:"../b", favorite:false});
  assert.deepEqual(await second.setModelFavorite({workspace, id:"../b", favorite:false}), []);
  assert.deepEqual(await first.favoriteModels({workspace}), ["provider/a"]);
  await assert.rejects(second.setModelFavorite({workspace, id:"provider/a", favorite:true}), /configured model/);
  await assert.rejects(first.setModelFavorite({workspace, id:"provider/a", favorite:"false"}), /favorite state/);
  await assert.rejects(first.setModelFavorite({workspace:tmp, id:"provider/a", favorite:true}), /outside/);
  assert.deepEqual(await fs.readdir(workspace), []);
});
