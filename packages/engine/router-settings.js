import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";

function checkedOrders(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      !Object.values(data).every(ids => Array.isArray(ids) && ids.every(id => typeof id === "string")))
    throw Error("Invalid saved router priorities.");
  return data;
}

export function routerPreferences(home, profilePath, config) {
  const identity = process.platform === "win32" ? profilePath.toLowerCase() : profilePath;
  const key = createHash("sha256").update(identity).digest("hex");
  const file = path.resolve(home,"settings","routers",key + ".json");
  const selectionFile = path.resolve(home,"settings","routers",key + ".selection.json");

  function selected(data) {
    if (typeof data?.preset !== "string") throw Error("Invalid saved routing preset.");
    return data.preset;
  }

  function settings(orders) {
    const profiles = config.profiles.map(group => {
      const pool = [...new Set(group.pool)];
      const catchAll = group.rules.find(rule => Object.keys(rule.match ?? {}).length === 0);
      const defaults = [...new Set(catchAll?.prefer ?? [])].filter(id => pool.includes(id));
      const defaultOrder = defaults.length ? defaults : [...pool];
      const saved = Object.hasOwn(orders,group.id) ? orders[group.id] : [];
      // The provider may have retired models or moved them to another preset.
      const priority = [...new Set(saved.filter(id => pool.includes(id)))];
      return {id:group.id, ...(group.modelId !== undefined && {modelId:group.modelId}), pool, defaultOrder, priority};
    });
    return {defaultProfile:config.defaultProfile,profiles};
  }
  async function read(workspace) {
    try { await fs.access(file); }
    catch (error) { if (error.code === "ENOENT") return {}; throw error; }
    return checkedOrders(await readJson(await outsideWorkspace(file,workspace),{}));
  }
  async function suggestionModel({workspace,model,previousModel} = {}) {
    const target = await outsideWorkspace(selectionFile,workspace);
    if (model === undefined) return (await readJson(target,{})).suggestionModel ?? "";
    if (model !== "" && !config.models.some(entry=>entry.id===model)) throw Error("Choose an available suggestion model.");
    return updateFile(target,{preset:""},data=>{
      if ((data.suggestionModel ?? "") !== previousModel) throw Error("The suggestion model changed. Reload router settings.");
      data.suggestionModel = model;
      return model;
    },"Suggestion model",2000);
  }
  return {
    read,
    // Keep the existing synchronous engine.route() contract for local previews and the CLI.
    readSync() {
      try { return checkedOrders(JSON.parse(readFileSync(file,"utf8"))); }
      catch (error) { if (error.code === "ENOENT") return {}; throw error; }
    },
    actions:{
      suggestionModel,
      async routingPreset({workspace,preset,previousPreset} = {}) {
        const target = await outsideWorkspace(selectionFile,workspace);
        if (preset === undefined) return selected(await readJson(target,{preset:""}));
        if (preset !== "" && !config.profiles.some(group=>group.id === preset))
          throw Error("Choose an available routing preset.");
        return updateFile(target,{preset:""},data=>{
          if (selected(data) !== previousPreset) throw Error("Routing preset changed in another window. Select it again.");
          data.preset = preset;
          return preset;
        },"Routing preset",2000);
      },
      async routerSettings({workspace} = {}) { return settings(await read(workspace)); },
      async saveRouterPriority({workspace,profile,priority,previousPriority}) {
        return updateFile(await outsideWorkspace(file,workspace),{},data => {
          const current = settings(checkedOrders(data)).profiles.find(group => group.id === profile);
          if (!current) throw Error("Choose a configured routing preset.");
          if (!Array.isArray(priority) || priority.length > current.pool.length ||
              !priority.every(id => current.pool.includes(id)) || new Set(priority).size !== priority.length)
            throw Error("Choose each preferred model once from this routing preset.");
          if (!Array.isArray(previousPriority) || previousPriority.length !== current.priority.length ||
              !current.priority.every((id,index) => previousPriority[index] === id))
            throw Error("Router priority changed. Reload the settings and try again.");
          if (priority.length) Object.defineProperty(data,profile,{value:[...priority],enumerable:true,configurable:true});
          else delete data[profile];
          return settings(data);
        },"Router settings",2000);
      },
    },
  };
}
