import {segment} from "./ado-transport.js";

function object(value) {return value && typeof value==="object" && !Array.isArray(value);}

export async function itemOperation(api,a) {
  const base="_apis/wit/";
  const route=base+"workitems/"+a.id;
  const patchType={contentType:"application/json-patch+json"};
  if (a.action==="item_types") return (await api.get(base+"workitemtypes")).value.map(type=>({name:type.name,referenceName:type.referenceName}));
  if (a.action==="get_item") return api.get(route,{"$expand":"all"});
  if (a.action==="query_items") {
    if (!!a.queryId===!!a.wiql) throw Error("Choose one saved query ID or WIQL query.");
    const queryRoute=base+"wiql"+(a.queryId ? "/"+segment(a.queryId) : "");
    const top=a.top || 30,skip=a.skip || 0;
    const query=a.count ? {} : {"$top":skip+top+1};
    const result=await api.get(queryRoute,query,a.queryId ? {} : {method:"POST",body:{query:a.wiql}});
    const linked=Array.isArray(result.workItemRelations);
    const rows=linked ? result.workItemRelations : result.workItems;
    if (!Array.isArray(rows)) throw Error("Azure DevOps returned an incomplete query response.");
    if (a.count) return {count:linked ? new Set(rows.flatMap(r=>[r.source?.id,r.target?.id]).filter(Boolean)).size : rows.length,asOf:result.asOf};
    return {results:rows.slice(skip,skip+top),nextSkip:rows.length>skip+top ? skip+top : undefined,asOf:result.asOf};
  }
  if (a.action==="recycle_item") return api.write(route,"DELETE",undefined,{query:{destroy:false}});
  if (a.action==="restore_item") return api.write(base+"recyclebin/"+a.id,"PATCH",{isDeleted:false});
  const creating=a.action==="create_item";
  const ops=[];
  if (!creating) {
    if (!Number.isSafeInteger(a.revision) || a.revision<1) throw Error("Read the work item and supply its current revision.");
    ops.push({op:"test",path:"/rev",value:a.revision});
  }
  if (object(a.fields)) for (const [field,value] of Object.entries(a.fields)) {
    if (!/^[\w.-]+$/.test(field)) throw Error("Use work item field reference names.");
    ops.push({op:"add",path:"/fields/"+field,value});
  }
  if (!Object.keys(a.fields || {}).length) throw Error("Supply work item fields.");
  return api.write(creating ? base+"workitems/$"+segment(a.itemType) : route,creating ? "POST" : "PATCH",ops,
    {...patchType,query:{validateOnly:a.validate===true}});
}

export async function buildOperation(api,a) {
  const build="_apis/build/builds", path=build+"/"+a.id;
  const page={"$top":a.top||30,continuationToken:a.cursor};
  switch (a.action) {
    case "definitions":
    case "builds": {
      const repositoryId=api.repository && (await api.repo()).id;
      return api.page(a.action==="builds" ? build : "_apis/build/definitions",
        {...page,repositoryId:repositoryId || undefined,repositoryType:repositoryId ? "TfsGit" : undefined,
          ...(a.action==="builds" && {definitions:a.definitionId,branchName:a.branch,statusFilter:a.status})});
    }
    case "get_build": return api.get(path);
    case "timeline": {
      const timeline=await api.get(path+"/timeline");
      return (timeline.records||[]).filter(r=>!a.failedOnly || ["failed","canceled","succeededWithIssues","abandoned"].includes(r.result))
        .map(({id,parentId,name,state,result,log,issues})=>({id,parentId,name,state,result,logId:log?.id,issues}));
    }
    case "logs": return api.get(path+"/logs");
    case "log": {
      const start=a.startLine??0;
      const end=a.endLine??start+199;
      if (end<start || end-start>999) throw Error("Read up to 1000 log lines per request.");
      return api.get(path+"/logs/"+a.logId,{startLine:start,endLine:end},{text:true});
    }
    case "artifacts": return api.get(path+"/artifacts");
    case "test_runs": return api.page("_apis/test/runs",{buildUri:"vstfs:///Build/Build/"+a.id,"$top":a.top||30,"$skip":a.skip||0});
    case "test_results": return api.page("_apis/test/runs/"+a.id+"/results",{"$top":a.top||30,"$skip":a.skip||0,outcomes:a.status});
    case "queue_pipeline": {
      try { return await api.write("_apis/pipelines/"+a.id+"/runs","POST",a.body || {}); }
      catch (error) {
        if (!error.uncertain) throw error;
        // A queue request has no client-generated idempotency key. A recent run
        // is evidence for reconciliation, never proof that this request created it.
        const recent=await api.get(build,{definitions:a.id,"$top":5,queryOrder:"queueTimeDescending"}).catch(()=>null);
        const ids=recent?.value?.map(run=>run.id).filter(Number.isSafeInteger);
        throw Error(error.message+(ids?.length ? " Recent run IDs for this pipeline: "+ids.join(", ")+".":""));
      }
    }
    case "update_build": {
      if (!object(a.body) || !Object.keys(a.body).length) throw Error("Provide the build fields to update.");
      return api.write(path,"PATCH",a.body);
    }
    case "delete_build": return api.write(path,"DELETE");
    default: throw Error("Unknown build operation.");
  }
}
