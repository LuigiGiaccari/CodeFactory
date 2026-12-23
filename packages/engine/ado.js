import {adoRequest,endpoint,segment} from "./ado-transport.js";
import {selectTarget,discoverTargets} from "./ado-connections.js";
import {itemOperation,buildOperation} from "./ado-operations.js";
import {pullOperation} from "./ado-pulls.js";
import {attachmentOperation} from "./ado-attachments.js";

const string={type:"string"}, bool={type:"boolean"}, object={type:"object"};
const number={type:"integer",minimum:1,maximum:2147483647}, offset={...number,minimum:0};
const fields={
  connection:string,project:string,repository:string,pullUrl:string,id:number,top:{...number,maximum:1000},
  skip:offset,cursor:string,status:string,branch:string,targetBranch:string,title:string,draft:bool,description:string,
  fields:object,itemType:string,revision:number,validate:bool,count:bool,queryId:string,wiql:string,
  directory:string,file:string,filename:string,attachment:string,definitionId:number,failedOnly:bool,logId:number,
  startLine:offset,endLine:offset,body:{},path:string,method:{type:"string",enum:["GET","POST","PUT","PATCH","DELETE"]},
  collectionScope:bool,query:object,contentType:{type:"string",enum:["application/json","application/json-patch+json"]},
};
const catalog=[
  ["ado_targets","Inspect configured connections, discover workspace checkouts, verify identity, or resolve repository metadata.",false,{
    connections:"",discover:"",identity:"",repository:"",repositories:"",
  }],
  ["ado_pull_requests","Read pull requests, their source head and policy checks. Policy buildId identifies a validation build. branch_prs defaults to the current branch.",false,{
    list_prs:"branch status top skip",branch_prs:"branch status top skip",get_pr:"id",pr_checks:"id",
  }],
  ["ado_change_pr","Create or change a pull request. Read back the saved PR and policy checks. Complete only on explicit request.",true,{
    create_pr:"!branch !targetBranch !title !draft description",update_pr:"id title draft description targetBranch",abandon_pr:"id",complete_pr:"id",
  }],
  ["ado_work_items","Read work item fields, types and saved or ad hoc WIQL queries. count requests an exact count within the server limit.",false,{
    item_types:"",get_item:"!id",query_items:"queryId wiql top skip count",item_files:"!id",
  }],
  ["ado_change_item","Set fields by reference name. Supply the revision you read for updates. validate checks fields without saving.",true,{
    create_item:"!itemType !fields validate",update_item:"!id !revision !fields validate",recycle_item:"!id",restore_item:"!id",
  }],
  ["ado_attachments","Transfer or verify a workspace file. Use an existing workspace directory for downloads. Omit attachment to download all files referenced by the work item.",true,{
    upload_pr_file:"id !file filename",verify_pr_file:"id !file filename",upload_item_file:"!id !file filename",download_item_files:"!id directory attachment",
  }],
  ["ado_builds","Inspect CI definitions, builds, timelines, bounded logs, artifacts and tests. id is build ID except for test_results, where it is test run ID.",false,{
    definitions:"top cursor",builds:"definitionId branch status top cursor",get_build:"!id",timeline:"!id failedOnly",
    logs:"!id",log:"!id !logId startLine endLine",artifacts:"!id",test_runs:"!id top skip",test_results:"!id top skip status",
  }],
  ["ado_change_build","Queue a pipeline by pipeline ID with optional run parameters, update a build, or delete a build.",true,{
    queue_pipeline:"!id body",update_build:"!id !body",delete_build:"!id",
  }],
  ["ado_rest","Review and call a documented Azure DevOps REST route relative to the configured collection or project. Pass query parameters separately.",true,{
    request:"!method !path collectionScope query body contentType",
  }],
];

const targetFields=["connection","project","repository","pullUrl"];
function definition([name,help,,actions]) {
  const keys=new Set(targetFields);
  const syntax=Object.entries(actions).map(([action,spec])=>{
    for (const arg of spec.split(" ").filter(Boolean)) keys.add(arg.replace(/^!/,""));
    return action+(spec ? "("+spec+")" : "");
  });
  return {type:"function",function:{name,description:help+" Actions (! means required): "+syntax.join(", ")+".",
    parameters:{type:"object",properties:{action:{type:"string",enum:Object.keys(actions)},...Object.fromEntries([...keys].map(k=>[k,fields[k]]))},
      required:["action"],additionalProperties:false}}};
}

function validate(actions,a) {
  if (!a || !Object.hasOwn(actions,a.action)) throw Error("Choose a listed Azure DevOps operation.");
  const params=actions[a.action].split(" ").filter(Boolean);
  for (const param of params.filter(p=>p.startsWith("!"))) if (a[param.slice(1)]===undefined)
    throw Error("Missing Azure DevOps argument "+param.slice(1)+".");
  const allowed=new Set([...targetFields,...params.map(p=>p.replace(/^!/,""))]);
  for (const [k,v] of Object.entries(a)) {
    if (k==="action") continue;
    if (!allowed.has(k)) throw Error("Unexpected Azure DevOps argument "+k+".");
    const {type,minimum,maximum}=fields[k];
    if ((type==="integer" && (!Number.isSafeInteger(v) || v<minimum || v>maximum)) ||
        (type && type!=="integer" && (typeof v!==type || v===null || Array.isArray(v))) ||
        (fields[k].enum && !fields[k].enum.includes(v))) throw Error("Invalid Azure DevOps argument "+k+".");
  }
}

export function adoTools(connections,{root,signal,act,approve,request=adoRequest}) {
  const groups=catalog.filter(([, ,write])=>connections.length && (!write || act));
  const uncertain=new Set();
  return {definitions:groups.map(definition),async invoke(name,a) {
    const group=groups.find(row=>row[0]===name);
    if (!group) throw Error("This Azure DevOps operation is unavailable in this mode.");
    validate(group[3],a);
    if (a.action==="connections") return connections.map(({name,collection,project,repository,auth})=>({name,collection,project,repository,auth}));
    if (a.action==="discover") return discoverTargets(root,connections,signal);
    const target=await selectTarget(connections,a,root,signal);
    const {connection,project,repository,pullId}=target;
    if (a.id && pullId && a.id!==pullId) throw Error("The ID and pull request URL disagree.");
    const page=(path,query={},options={})=>{
      signal?.throwIfAborted();
      return request(connection,{path,project,query,...options},signal);
    };
    const get=async(...args)=>(await page(...args)).data;
    const approval=async details=>{
      const allowed=await approve?.({workspace:root,connection:connection.name,collection:connection.collection,project,repository,...details});
      signal?.throwIfAborted();
      if (allowed!==true) throw Object.assign(Error("The user declined the Azure DevOps operation."),{declined:true});
    };
    let repoPromise;
    const repo=()=>{
      if (!repository) throw Error("Select an Azure DevOps repository.");
      return repoPromise ??= get("_apis/git/repositories/"+segment(repository));
    };
    const repoPath=async()=>"_apis/git/repositories/"+segment((await repo()).id);
    const pullPath=async id=>{
      if (!(id || pullId)) throw Error("Select a pull request.");
      return await repoPath()+"/pullrequests/"+(id || pullId);
    };
    const write=async(path,method,body,options={},file)=>{
      if (!act || !group[2]) throw Error("Changes require Act mode.");
      const spec={project,path,method,body,...options};
      const url=endpoint(connection,spec).href;
      const key=method+" "+url;
      if (uncertain.has(key)) throw Error("Earlier request outcome is uncertain. Inspect server state before making another change.");
      await approval({action:a.action,method,url,...(file ? {file} : {body})});
      try {return (await request(connection,spec,signal)).data;}
      catch(error) {
        if (error.status && error.status<500 && error.status!==408) throw error;
        uncertain.add(key);
        throw Object.assign(Error("Azure DevOps did not confirm "+a.action+". Inspect server state before retrying. "+error.message),
          {uncertain:true});
      }
    };
    const api={...target,root,signal,repo,repoPath,pullPath,page,get,write,approval};
    switch(name) {
      case "ado_targets":
        if (a.action==="repository") return repo();
        if (a.action==="repositories") return get("_apis/git/repositories");
        {const {authenticatedUser}=await get("_apis/connectionData",{"api-version":connection.version+"-preview.1"},{collection:true});
        return {connection:connection.name,identity:authenticatedUser?.providerDisplayName,id:authenticatedUser?.id,project,repository};}
      case "ado_pull_requests": case "ado_change_pr": return pullOperation(api,a);
      case "ado_work_items": case "ado_change_item":
        return a.action==="item_files" ? attachmentOperation(api,a) : itemOperation(api,a);
      case "ado_builds": case "ado_change_build": return buildOperation(api,a);
      case "ado_attachments": return attachmentOperation(api,a);
      case "ado_rest": return write(a.path,a.method,a.body,{collection:!!a.collectionScope,query:a.query,contentType:a.contentType});
    }
  }};
}

export function adoToolText(data) {
  const text=JSON.stringify(data) ?? "No response body.";
  return text.length<=32000 ? text : text.slice(0,32000)+"\n[Azure DevOps output truncated. Narrow the request or select another page.]";
}
