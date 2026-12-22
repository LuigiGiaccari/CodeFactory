import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readJson, updateFile } from "./private-json.js";
import { presetPriorities } from "./router.js";
import { subagentPolicy } from "./subagent-routing.js";

function checkedOrders(data) {
  const ids = list => Array.isArray(list) && list.every(id => typeof id === "string");
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      !Object.values(data).every(value => ids(value) || value && ids(value.priority) && ids(value.subagentPriority)))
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
      const saved = presetPriorities(orders,group.id);
      // The provider may have retired models or moved them to another preset.
      const priority = [...new Set(saved.priority.filter(id => pool.includes(id)))];
      const workers = subagentPolicy(config,group);
      const workerPool = workers ?? pool;
      const rule = group.rules.find(rule => rule.match?.worker === true);
      const workerDefaults = workers ?? [...new Set(rule?.prefer ?? catchAll?.prefer ?? [])].filter(id => workerPool.includes(id));
      const subagents = {pool:workerPool,defaultOrder:workerDefaults.length ? workerDefaults : workerPool,
        priority:[...new Set(saved.subagentPriority.filter(id => workerPool.includes(id)))]};
      return {id:group.id, ...(group.modelId !== undefined && {modelId:group.modelId}), pool, defaultOrder, priority, subagents};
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
      async saveRouterPriority({workspace,profile,priority,previousPriority,subagentPriority,previousSubagentPriority}) {
        return updateFile(await outsideWorkspace(file,workspace),{},data => {
          const current = settings(checkedOrders(data)).profiles.find(group => group.id === profile);
          if (!current) throw Error("Choose a configured routing preset.");
          function validate(order,previous,{pool,priority}) {
            if (!Array.isArray(order) || order.length > pool.length ||
                !order.every(id => pool.includes(id)) || new Set(order).size !== order.length)
              throw Error("Choose each preferred model once from this routing preset.");
            if (!Array.isArray(previous) || previous.length !== priority.length ||
                !priority.every((id,index) => previous[index] === id))
              throw Error("Router priority changed. Reload the settings and try again.");
          }
          validate(priority,previousPriority,current);
          if (subagentPriority !== undefined || previousSubagentPriority !== undefined)
            validate(subagentPriority,previousSubagentPriority,current.subagents);
          const workers = subagentPriority ?? current.subagents.priority;
          if (priority.length || workers.length) Object.defineProperty(data,profile,{
            value:workers.length ? {priority,subagentPriority:workers} : priority,enumerable:true,configurable:true});
          else delete data[profile];
          return settings(data);
        },"Router settings",2000);
      },
    },
  };
}
