import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { collectRules, relativeRulePath } from "./rules.js";
import { workspaceCall, workspaceTools } from "./workspace.js";
import { withSession } from "./sessions.js";
import { projectRootPaths, workspaceStorageIdentity } from "./workspace-storage.js";

// Store the user's folder selection with the chat. A later addition to a
// project must not broaden an existing conversation's file access.
export async function selectedProjectRoots({home, preferencesHome, workspace, folders}) {
  const primary = await fs.realpath(workspace);
  const secondary = [];
  for (const folder of folders) {
    const root = await fs.realpath(folder);
    if (path.relative(folder,root) !== "" || !(await fs.stat(root)).isDirectory())
      throw Error("A selected project folder has moved. Select its new location.");
    await outsideWorkspace(preferencesHome,root);
    if (path.relative(primary,root) && !secondary.some(item => !path.relative(item,root))) secondary.push(root);
  }
  return secondary.map(folder => workspaceStorageIdentity(home,folder));
}

export async function createProjectConversation({home, preferencesHome, workspace, folders}) {
  const roots = await selectedProjectRoots({home,preferencesHome,workspace,folders});
  if (!roots.length) throw Error("Select at least one other project folder.");
  return withSession(home,workspace,undefined,async (session, _, save) => {
    session.projectRoots = roots;
    await save();
    return session.sessionId;
  },false,preferencesHome);
}

const underlying = new Map([["project_read","read_file"],["project_search","search_workspace"]]);
export function projectContext(identities = [],home,preferencesHome) {
  const roots = identities.length ? projectRootPaths(home,identities) : [];
  const labels = roots.map((root,i) => "repo" + (i + 1) + " (" + path.basename(root) + ")");
  const tools = roots.length ? Array.from(underlying,([name,base]) => {
    const {parameters,description} = workspaceTools.find(item => item.function.name === base).function;
    return {type:"function",function:{name,description:"Inspect a selected secondary repository. " + description,
      parameters:{...parameters,properties:{repository:{type:"string",enum:labels},...parameters.properties},
        required:["repository",...parameters.required]}}};
  }) : [];
  function target(call) {
    const args = JSON.parse(call.arguments);
    const index = labels.indexOf(args?.repository);
    if (index === -1) throw Error("Choose a secondary repository listed for this conversation.");
    if (path.relative(roots[index],projectRootPaths(home,[identities[index]])[0]) !== "")
      throw Error("The project folder moved during this turn. Retry in the reconnected folder.");
    return roots[index];
  }
  return {
    tools, target, handles:name => roots.length > 0 && underlying.has(name),
    prompt:roots.length ? "The primary workspace is the working directory for edits and commands. You may inspect these additional repositories with project_read and project_search: " +
      JSON.stringify(labels) + ". Use paths relative to that repository and its own revision when following a cross-repository call. Its instructions apply within that repository." : "",
    async invoke(call,config,signal) {
      const root = target(call);
      if (path.relative(root,await fs.realpath(root)) !== "") throw Error("The selected repository has moved.");
      await outsideWorkspace(preferencesHome,root);
      const {repository,...args} = JSON.parse(call.arguments);
      const base = underlying.get(call.name);
      const focus = relativeRulePath(base === "read_file" ? args.path : args.folder ?? ".");
      const text = await workspaceCall({name:base,arguments:JSON.stringify(args)},root,undefined,signal);
      const rules = await collectRules({config:{rules:{...config.rules,userFiles:[]}},root,paths:[focus],signal});
      const result = "Repository " + repository + "\n" + text;
      return {content:rules.prompt ? result + "\n\nInstructions for " + repository + ":\n" + rules.prompt : result,
        ...(rules.prompt && {persisted:result})};
    },
  };
}
