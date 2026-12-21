import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { findExecutable, toolEnvironment } from "./program.js";
import { git } from "./worktrees.js";

const exec = promisify(execFile);
const query = `query($owner:String!, $name:String!, $branch:String!, $states:[PullRequestState!], $after:String) {
  repository(owner:$owner, name:$name) {
    pullRequests(headRefName:$branch, states:$states, first:20, after:$after, orderBy:{field:UPDATED_AT,direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number state isDraft headRefOid headRepository { nameWithOwner }
        commits(last:1) { nodes { commit { oid statusCheckRollup {
          contexts(first:60) { totalCount nodes {
            ... on CheckRun { name status conclusion }
            ... on StatusContext { context state }
          } }
        } } } }
      }
    }
  }
}`;

export async function githubQuery(workspace, document, fields) {
  const exe = await findExecutable("gh",workspace,{outsideWorkspace:true});
  const args = ["api","graphql","--hostname","github.com","-f","query="+document,...fields];
  const {stdout} = await exec(exe,args,{cwd:path.dirname(exe),windowsHide:true,timeout:20000,
    maxBuffer:2*1024*1024,env:{...toolEnvironment(),GH_PROMPT_DISABLED:"1"}});
  return JSON.parse(stdout).data.repository;
}

async function lookup(workspace, owner, name, branch, {open,after}={}) {
  const fields=["-f","owner="+owner,"-f","name="+name,"-f","branch="+branch];
  if (open) fields.push("-f","states[]=OPEN");
  if (after) fields.push("-f","after="+after);
  const repository = await githubQuery(workspace,query,fields);
  return repository.pullRequests;
}

async function checkout(workspace) {
  // Read branch and commit together so a branch switch cannot mix them.
  const text = await git(workspace,["status","--branch","--porcelain=v2","--untracked-files=no","--ignore-submodules=all"],{timeout:10000});
  const localHead = /^# branch\.oid ([a-f0-9]{40,64})$/m.exec(text)?.[1];
  const branch = /^# branch\.head (.+)$/m.exec(text)?.[1]?.trim();
  return {branch:branch === "(detached)" ? undefined : branch,localHead};
}

export async function deliveryEvidence(workspace, readPulls = lookup) {
  let local;
  try { local = await checkout(workspace); }
  catch { return {notice:"Git checkout unavailable."}; }
  if (!local.branch || !local.localHead) return {...local,notice:"Select a branch with a commit to look up its pull request."};
  const origin = async () => (await git(workspace,["remote","get-url","origin"])).trim();
  const remote = await origin().catch(() => "");
  const match = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote);
  if (!match) return {...local,notice:"This checkout has no GitHub HTTPS origin."};
  const repository = match[1]+"/"+match[2];
  const fromOrigin = item => item.headRepository?.nameWithOwner.toLowerCase() === repository.toLowerCase();
  const isOpen = item => item.state === "OPEN" && fromOrigin(item);
  let pr, more;
  try {
    const args=[workspace,match[1],match[2],local.branch];
    const recent=await readPulls(...args);
    more=recent.pageInfo?.hasNextPage;
    pr=recent.nodes.find(isOpen);
    // Recent comments on closed PRs can push the active one off the first page.
    if (!pr && more) {
      const seen=new Set();
      let after;
      for (;;) {
        const page=await readPulls(...args,{open:true,after});
        pr=page.nodes.find(isOpen);
        if (pr || !page.pageInfo?.hasNextPage) break;
        after=page.pageInfo.endCursor;
        if (!after || seen.has(after)) throw Error("Incomplete open pull request list.");
        seen.add(after);
      }
    }
    pr ??= recent.nodes.find(fromOrigin);
  } catch { return {...local,repository,notice:"GitHub lookup unavailable. Check GitHub CLI sign-in and connectivity, then refresh."}; }
  const after = await checkout(workspace);
  if (after.localHead !== local.localHead || after.branch !== local.branch || await origin().catch(() => "") !== remote)
    return {notice:"The checkout changed during lookup. Refresh to inspect the current branch."};
  const snapshot = {...local,repository,checkedAt:new Date().toISOString()};
  if (!pr) return {...snapshot,notice:more
    ? "No matching pull request among the 20 most recently updated results." : "No pull request from this branch in the origin repository."};
  const tip = pr.commits.nodes[0]?.commit;
  const checks = tip?.oid === pr.headRefOid ? tip.statusCheckRollup?.contexts : undefined;
  return {...snapshot,number:pr.number,state:pr.isDraft && pr.state === "OPEN" ? "DRAFT" : pr.state,
    head:pr.headRefOid,checks:(checks?.nodes ?? []).map(check => ({name:check.name || check.context,
      state:check.conclusion || check.status || check.state})),totalChecks:checks?.totalCount ?? 0,
    ...(tip?.oid !== pr.headRefOid && {notice:"Checks could not be matched to the reported pull request head."})};
}
