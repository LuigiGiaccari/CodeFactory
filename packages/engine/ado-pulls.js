import {git} from "./worktrees.js";
import {segment} from "./ado-transport.js";

const branchRef = branch => {
  if (typeof branch !== "string" || !branch.trim() || /[\x00-\x20~^:?*\\[]|\.\./.test(branch)) throw Error("Provide a Git branch name.");
  return branch.startsWith("refs/heads/") ? branch : "refs/heads/"+branch;
};

async function pullTemplate(api,target) {
  const repository=await api.repo();
  const version=repository.defaultBranch?.replace(/^refs\/heads\//,"");
  if (!version) throw Error("Repository default branch unavailable. Supply an explicit PR description.");
  const route=await api.repoPath()+"/items";
  const branch=target.replace(/^refs\/heads\//,"").split("/").slice(0,10);
  const folders=["/.azuredevops","/.vsts","/docs",""];
  const files=new Map();
  async function entries(dir) {
    if (!files.has(dir)) {
      let items=[];
      try {items=(await api.get(route,{scopePath:dir || "/",recursionLevel:"OneLevel","versionDescriptor.version":version})).value || [];}
      catch(error) {if (error.status!==404) throw error;}
      files.set(dir,items);
    }
    return files.get(dir);
  }
  async function find(dir,parts) {
    for (const part of parts.slice(0,-1)) {
      const match=(await entries(dir)).find(it=>it.isFolder && it.path.split("/").pop()?.toLowerCase()===part.toLowerCase());
      if (!match) return;
      dir=match.path;
    }
    const items=await entries(dir);
    for (const ext of [".md",".txt"]) {
      const file=items.find(it=>!it.isFolder && it.path.split("/").pop()?.toLowerCase()===parts.at(-1).toLowerCase()+ext);
      if (file) return (await api.get(route,{path:file.path,includeContent:true,"versionDescriptor.version":version})).content;
    }
  }
  const roots=await entries("");
  const dirs=folders.map(folder=>folder && roots.find(it=>it.isFolder && it.path.toLowerCase()===folder)?.path).filter(d=>d!==undefined);
  for (const folder of dirs) for (let depth=branch.length;depth>0;depth--) {
    const text=await find(folder,["pull_request_template","branches",...branch.slice(0,depth)]);
    if (text!==undefined) return text;
  }
  for (const folder of dirs) {
    const text=await find(folder,["pull_request_template"]);
    if (text!==undefined) return text;
  }
  return "";
}

export async function policies(api,pull) {
  const projectId=pull.repository?.project?.id || (await api.repo()).project?.id;
  if (!projectId) throw Error("Pull request project ID unavailable.");
  const checks=[];
  for (;;) {
    const page=await api.get("_apis/policy/evaluations",{artifactId:"vstfs:///CodeReview/CodeReviewId/"+projectId+"/"+pull.pullRequestId,
      "$top":100,"$skip":checks.length,"api-version":api.connection.version+"-preview.1"});
    for (const item of page.value || []) checks.push({id:item.evaluationId,name:item.configuration?.settings?.displayName ||
      item.configuration?.type?.displayName,status:item.status,buildId:item.context?.buildId});
    if (page.value?.length!==100) return checks;
    if (checks.length>=2000) throw Error("Too many policy evaluations to verify.");
  }
}

export function pullSummary(p,api) {
  const {pullRequestId,title,status,isDraft,sourceRefName,targetRefName,mergeStatus,lastMergeSourceCommit,description}=p;
  return {pullRequestId,title,status,isDraft,sourceRefName,targetRefName,mergeStatus,head:lastMergeSourceCommit?.commitId,description,
    url:api.connection.collection+"/"+segment(p.repository?.project?.name||api.project)+"/_git/"+
      segment(p.repository?.name||api.repository)+"/pullrequest/"+pullRequestId};
}

export async function pullOperation(api,a) {
  const route=await api.repoPath()+"/pullrequests";
  if (a.action==="list_prs" || a.action==="branch_prs") {
    let branch=a.branch;
    if (a.action==="branch_prs" && !branch) {
      if (!api.checkout) throw Error("Select an ADO checkout or provide the source branch.");
      branch=(await git(api.checkout,["symbolic-ref","--short","HEAD"],{signal:api.signal})).trim();
    }
    const page=await api.page(route,{"searchCriteria.status":a.status || "active","searchCriteria.sourceRefName":branch && branchRef(branch),
      "$top":a.top || 30,"$skip":a.skip || 0});
    return {...page,data:(page.data.value || []).map(p=>pullSummary(p,api))};
  }
  const id=a.id || api.pullId;
  if (a.action==="create_pr") {
    if (typeof a.title!=="string" || !a.title.trim() || typeof a.draft!=="boolean") throw Error("Supply an explicit PR title and draft state.");
    const sourceRefName=branchRef(a.branch),targetRefName=branchRef(a.targetBranch);
    const description=a.description ?? await pullTemplate(api,targetRefName);
    const body={title:a.title,description,isDraft:a.draft,sourceRefName,targetRefName};
    const created=await api.write(route,"POST",body);
    return verifyChange(api,route,created.pullRequestId,body);
  }
  if (!Number.isSafeInteger(id) || id<1) throw Error("Specify a pull request ID or URL.");
  const path=route+"/"+id;
  if (a.action==="get_pr" || a.action==="pr_checks") return checkedPull(api,path,a.action==="pr_checks");
  let body;
  if (a.action==="abandon_pr") body={status:"abandoned"};
  else if (a.action==="complete_pr") {
    const current=await api.get(path);
    if (!current.lastMergeSourceCommit?.commitId) throw Error("Current PR source commit unavailable.");
    body={status:"completed",lastMergeSourceCommit:{commitId:current.lastMergeSourceCommit.commitId}};
  } else {
    body=Object.fromEntries(Object.entries({title:a.title,description:a.description,isDraft:a.draft,
      targetRefName:a.targetBranch && branchRef(a.targetBranch)}).filter(([,v])=>v!==undefined));
    if (!Object.keys(body).length) throw Error("Choose a PR field to update.");
  }
  await api.write(path,"PATCH",body);
  return verifyChange(api,route,id,body);
}

async function verifyChange(api,route,id,expected) {
  let saved;
  try {saved=await checkedPull(api,route+"/"+id);}
  catch (error) {throw Error("Azure DevOps accepted the change to PR "+id+". Readback failed: "+error.message);}
  for (const field of ["title","isDraft","sourceRefName","targetRefName"]) {
    if (expected[field]!==undefined && saved[field]!==expected[field])
      throw Error("Azure DevOps accepted the change to PR "+id+" but its saved "+field+" differs. Inspect the PR before retrying.");
  }
  return saved;
}

async function checkedPull(api,path,checksOnly=false) {
  const pull=await api.get(path);
  const summary=pullSummary(pull,api);
  try {
    const checks=await policies(api,pull);
    return checksOnly ? {pullRequestId:pull.pullRequestId,head:summary.head,checks} : {...summary,checks};
  } catch (error) {
    api.signal?.throwIfAborted();
    return {...summary,checksUnavailable:error.message};
  }
}
