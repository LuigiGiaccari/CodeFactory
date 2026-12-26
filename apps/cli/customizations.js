import { terminalValue } from "./permissions.js";

export async function resourceCommand(engine,command,action,values) {
  const workspace=values.workspace || process.cwd(), kind=command==="skills" ? "skill" : "agent";
  if (Object.keys(values).some(key=>!["workspace","config","worktree","json","all","id"].includes(key)))
    throw Error("Use resource commands with --workspace, --worktree, --config, --id, --all or --json.");
  if (action==="list") {
    if (values.all || values.id!==undefined) throw Error("Use --id or --all with on or off.");
    const items=(await engine.customizationCatalog({workspace})).filter(item=>item.kind===kind);
    if (values.json) return JSON.stringify(items);
    return items.map(item=>[
      terminalValue(item.id),terminalValue(item.name),item.problem ? terminalValue(item.problem) : item.enabled ? "on" : "off",
      "~"+item.tokens+" tokens",...(item.onDemand ? ["on demand"] : []),
    ].join("\t")).join("\n") || "No "+command+" found.";
  }
  if (!["on","off"].includes(action)) throw Error("Choose "+command+" list, on or off.");
  if (Boolean(values.all)===(values.id!==undefined)) throw Error("Choose one catalog entry with --id or the entire group with --all.");
  const result=await engine.setCustomizationEnabled({workspace,kind,id:values.id,enabled:action==="on"});
  return values.json ? JSON.stringify(result) : (values.all ? "All "+command : terminalValue(values.id))+" "+action+".";
}

export function cliCustomizations(command,values) {
  if (values.agent===undefined && !values.skill && !values["clear-customizations"]) return;
  if (!["run","chat","execute-plan"].includes(command)) throw Error("Select skills and an agent with run, chat or execute-plan.");
  if (values["clear-customizations"] && (values.agent!==undefined || values.skill))
    throw Error("Use --clear-customizations by itself to reset the selection.");
  if (values.agent==="" || values.skill?.includes("")) throw Error("Choose a catalog ID with --agent or --skill.");
  return {agent:values.agent ?? "",skills:values.skill ?? []};
}
