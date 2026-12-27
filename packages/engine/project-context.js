import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { collectRules, relativeRulePath } from "./rules.js";
import { workspaceCall, workspaceTools } from "./workspace.js";
import { withSession } from "./sessions.js";
import { projectRootPaths, workspaceStorageIdentity } from "./workspace-storage.js";
import { excerpt } from "./continuity.js";
import { MissingSearchFolder } from "./search.js";
import { git } from "./worktrees.js";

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

// Only infer a single ref from the user's own request. When comparing refs the
// model must choose one explicitly for the repository it is inspecting.
export function requestedRevision(prompt, localRefs) {
  const words = new Set((prompt.match(/[^\s`'"()<>,;:!?]+/g) ?? []).map(word=>word.replace(/\.$/,"")));
  const candidates = new Set();
  for (const ref of localRefs.trim().split(/\r?\n/).filter(Boolean)) {
    const short = ref.replace(/^refs\/(?:heads|remotes|tags)\//,"");
    if (words.has(ref)) candidates.add(ref);
    if (words.has(short)) candidates.add(short);
  }
  for (const word of words) {
    if (/^(?:refs\/|origin\/)/.test(word) || /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(word)) candidates.add(word);
  }
  for (const match of prompt.matchAll(/\bcommit\s+[`'"]?([\da-f]{7,64})\b/gi)) candidates.add(match[1]);
  if (candidates.size !== 1) return;
  const [ref] = candidates;
  if (/[\/\d]/.test(ref) || /^[a-f\d]{7,64}$/i.test(ref)) return ref;
  // A local branch such as "main" can also be an ordinary word in a request.
  const named = prompt.matchAll(/(?:\b(?:branch|tag|revision|commit|at|on|against|from)\s+|[`'"])([^\s`'"()<>,;:!?]+)/gi);
  if (Array.from(named,match=>match[1].replace(/\.$/,"")).includes(ref)) return ref;
}

async function recoveryRevision(prompt,root,signal) {
  if (!prompt) return;
  try {
    const refs = await git(root,["for-each-ref","--format=%(refname)","refs/heads","refs/remotes","refs/tags"],{signal});
    return requestedRevision(prompt,refs);
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code !== 128) throw error;
  }
}

async function recoveredSource(repository, {commit,matches}, {inspect,canRead}, signal) {
  if (!matches.length) return {content:"No matches. Broaden the search at this commit before proposing an implementation."};
  if (!canRead) return {content:"This agent can search but cannot open source. Identify this limitation when reporting findings."};
  const live = [], saved = [];
  const paths = new Set();
  for (const match of matches) {
    if (paths.has(match.path)) continue;
    paths.add(match.path);
    const line = match.line ?? 1;
    const startLine = Math.max(1,line-8), endLine = line+16;
    const location = `${match.path} (requested lines ${startLine}–${endLine})\n`;
    let source;
    try {
      source = await inspect("project_read",{repository,revision:commit,path:match.path,startLine,endLine});
    } catch (error) {
      signal?.throwIfAborted();
      source = {content:"Source read failed: " + error.message + ". Select a readable match before relying on this result."};
    }
    const body = source.persisted ?? source.content;
    const preview = location + excerpt(body,1600);
    // Keep path-scoped instructions intact and out of the saved tool transcript.
    live.push(preview + source.content.slice(body.length));
    saved.push(preview);
    if (paths.size >= 2 || source.readDeclined) break;
  }
  return {content:live.join("\n"),persisted:saved.join("\n")};
}

export function projectContext(identities = [],home,preferencesHome) {
  const roots = identities.length ? projectRootPaths(home,identities) : [];
  const labels = roots.map((root,i) => "repo" + (i + 1) + " (" + path.basename(root) + ")");
  const missingFolders = new Set();
  let evidenceVersion = 0;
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
    get evidenceVersion() { return evidenceVersion; },
    prompt:roots.length ? "The primary workspace is the working directory for edits and commands. You may inspect these additional repositories with project_read and project_search: " +
      JSON.stringify(labels) + ". Use paths relative to that repository and its own revision when following a cross-repository call. Its instructions apply within that repository." : "",
    async invoke(call,config,signal,recovery) {
      const root = target(call);
      if (path.relative(root,await fs.realpath(root)) !== "") throw Error("The selected repository has moved.");
      await outsideWorkspace(preferencesHome,root);
      const {repository,...args} = JSON.parse(call.arguments);
      const base = underlying.get(call.name);
      const focus = relativeRulePath(base === "read_file" ? args.path : args.folder ?? ".");
      const folderKey = JSON.stringify([repository,focus]);
      let text;
      try {
        text = await workspaceCall({name:base,arguments:JSON.stringify(args)},root,undefined,signal);
      } catch (error) {
        if (error instanceof MissingSearchFolder && base === "search_workspace" && args.revision === undefined && recovery) {
          missingFolders.add(folderKey);
          evidenceVersion++;
          // Use only local refs in this repository. A path in an attachment or
          // a branch mentioned by another conversation cannot select a revision.
          const revision = await recoveryRevision(recovery.prompt,root,signal);
          if (!revision) throw Error("Folder missing in the secondary working tree. Retry project_search with the user's intended revision, then read the matching implementation at the resolved commit.");
          return recovery.inspect("project_search",{repository,...args,revision});
        }
        throw error;
      }
      const rules = await collectRules({config:{rules:{...config.rules,userFiles:[]}},root,paths:[focus],signal});
      const result = "Repository " + repository + "\n" + text;
      const content = rules.prompt ? result + "\n\nInstructions for " + repository + ":\n" + rules.prompt : result;
      if (base === "search_workspace" && args.revision && recovery && missingFolders.has(folderKey)) {
        const search = JSON.parse(text);
        const source = await recoveredSource(repository,search,recovery,signal);
        evidenceVersion++;
        const summary = `Folder missing in the working tree. Searched ${repository} at ${args.revision} (${search.commit}).\n` +
          "Before proposing a change, trace relevant hits to the implementation and its consumers. Verify existing mechanisms and label any remaining hypothesis.\n";
        return {content:summary + source.content + "\n" + content,persisted:summary + (source.persisted ?? source.content) + "\n" + result};
      }
      return {content,...(rules.prompt && {persisted:result})};
    },
  };
}
