import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {adoTools} from "../packages/engine/ado.js";
import {checkedConnection,saveConnection,listConnections,selectTarget} from "../packages/engine/ado-connections.js";
import {endpoint} from "../packages/engine/ado-transport.js";
import {inventory} from "../packages/engine/ado-attachments.js";
import {pullUrl} from "../packages/engine/pr-watchlist.js";

const project="Sample Project", repository="Example";
const collection="https://ado.example.invalid/tfs/Collection";
const repo={id:"repo-id",name:repository,project:{name:project,id:"project-id"},defaultBranch:"refs/heads/main"};
const fileId="b61eff2c-c97a-4a2d-babb-37c2766beadd";
const attached=collection+"/_apis/wit/attachments/"+fileId;
const pr={pullRequestId:23,title:"A change",repository:repo,lastMergeSourceCommit:{commitId:"a".repeat(40)},status:"active"};

async function setup(t,auth="pat") {
  const parent=await fs.mkdtemp(path.join(os.tmpdir(),"cf-ado-")), root=path.join(parent,"repo");
  await fs.mkdir(root);
  t.after(()=>fs.rm(parent,{force:true,recursive:true,maxRetries:3}));
  const connection=checkedConnection({name:"test",collection,auth,project,repository});
  const calls=[], reviews=[];
  let content=Buffer.from("example\0bytes"), item={id:5,rev:1,fields:{},relations:[]};
  const state={approve:true,loseQueue:false};
  let pull={...pr};
  const request=async(c,spec)=>{
    assert.equal(c.auth,auth);
    const url=endpoint(c,spec);
    assert.equal(url.origin,new URL(collection).origin);
    calls.push(spec);
    const route=decodeURIComponent(spec.path),{method="GET",body,query={}}=spec;
    const respond=data=>({data});
    if (route==="_apis/git/repositories/"+repository) return respond(repo);
    if (route.endsWith("/items")) {
      if (query.path) return respond({content:"Review checklist"});
      const paths={"/":[{path:"/.AzureDevOps",isFolder:true}],"/.AzureDevOps":[{path:"/.AzureDevOps/Pull_Request_Template.md"}]};
      return respond({value:paths[query.scopePath] || []});
    }
    if (route.endsWith("/pullrequests") && method==="POST") {pull={...pr,...body};return respond(pull);}
    if (route.endsWith("/pullrequests/23")) {
      if (method==="PATCH") pull={...pull,...body};
      return respond(pull);
    }
    if (route==="_apis/policy/evaluations") return respond({value:[{evaluationId:"e",status:"rejected",context:{buildId:82}}]});
    if (route.endsWith("/pullrequests/23/attachments/sample.bin")) {
      if (method==="POST") content=body;
      return respond(method==="POST" ? {fileName:"sample.bin"} : content);
    }
    if (route==="_apis/wit/attachments" && method==="POST") {content=body;return respond({url:attached});}
    if (route==="_apis/wit/attachments/"+fileId) return respond(content);
    if (route==="_apis/wit/workitems/5") {
      if (method==="PATCH" && body.at(-1).path==="/relations/-") item={...item,rev:2,relations:[{...body.at(-1).value,attributes:{name:"sample.bin"}}]};
      return respond(item);
    }
    if (route.startsWith("_apis/wit/wiql")) return respond({workItems:[{id:11},{id:12},{id:13}]});
    if (route.endsWith("/timeline")) return respond({records:[{name:"Build",result:"failed",log:{id:4}},{name:"Test",result:"skipped"}]});
    if (route.endsWith("/logs/4")) return respond("compiler error");
    if (route==="_apis/pipelines/7/runs" && state.loseQueue) throw Error("Connection interrupted.");
    return {data:{id:82,value:[]},cursor:"page2"};
  };
  const make=(act=true)=>adoTools([connection],{root,act,request,approve:proposal=>{reviews.push(proposal);return state.approve;}});
  const tools=make();
  return {root,parent,calls,reviews,state,connection,make,invoke:(name,a)=>tools.invoke(name,a)};
}

for (const auth of ["pat","windows"]) {
  test(auth+" uses the shared PR, build, item and attachment contracts",async t=>{
    const {invoke,calls,root,reviews}=await setup(t,auth);
    await invoke("ado_change_pr",{action:"create_pr",branch:"feature/demo",targetBranch:"main",title:"A change",draft:false});
    const post=calls.find(c=>c.method==="POST");
    assert.equal(post.body.description,"Review checklist");
    assert.equal(post.body.isDraft,false);
    assert.equal(reviews[0].url,new URL(collection+"/Sample%20Project/_apis/git/repositories/repo-id/pullrequests?api-version=7.1").href);
    assert.equal((await invoke("ado_pull_requests",{action:"pr_checks",id:23})).checks[0].buildId,82);
    for (const [action,args,body] of [["update_pr",{draft:true},{isDraft:true}],["abandon_pr",{},{status:"abandoned"}],
      ["complete_pr",{},{status:"completed",lastMergeSourceCommit:pr.lastMergeSourceCommit}]]) {
      await invoke("ado_change_pr",{action,id:23,...args});
      assert.deepEqual(calls.findLast(c=>c.method==="PATCH").body,body);
    }
    assert.equal((await invoke("ado_builds",{action:"timeline",id:82,failedOnly:true})).length,1);
    assert.equal(await invoke("ado_builds",{action:"log",id:82,logId:4,startLine:5}),"compiler error");
    assert.equal(calls.at(-1).query.endLine,204);
    for (const action of ["definitions","builds"]) {
      const result=await invoke("ado_builds",{action,top:2,cursor:"page1"});
      assert.equal(calls.at(-1).query.repositoryId,repo.id);
      assert.equal(result.cursor,"page2");
    }
    for (const action of ["get_build","logs","artifacts","test_runs","test_results"]) await invoke("ado_builds",{action,id:82});
    for (const [action,method] of [["queue_pipeline","POST"],["update_build","PATCH"],["delete_build","DELETE"]]) {
      await invoke("ado_change_build",{action,id:7,...(method==="PATCH" && {body:{status:"cancelling"}})});
      assert.equal(calls.at(-1).method,method);
    }
    const result=await invoke("ado_work_items",{action:"query_items",wiql:"SELECT [System.Id] FROM WorkItems",top:1,skip:1});
    assert.deepEqual(result.results,[{id:12}]);assert.equal(result.nextSkip,2);
    assert.equal((await invoke("ado_work_items",{action:"query_items",queryId:"saved",count:true})).count,3);
    await invoke("ado_change_item",{action:"create_item",itemType:"User Story",fields:{"System.Title":"Example"},validate:true});
    assert.equal(calls.at(-1).contentType,"application/json-patch+json");
    assert.equal(calls.at(-1).query.validateOnly,true);
    await invoke("ado_change_item",{action:"update_item",id:5,revision:1,fields:{"System.Title":"Updated"}});
    assert.deepEqual(calls.at(-1).body[0],{op:"test",path:"/rev",value:1});
    await invoke("ado_change_item",{action:"recycle_item",id:5});assert.equal(calls.at(-1).query.destroy,false);
    await invoke("ado_change_item",{action:"restore_item",id:5});assert.deepEqual(calls.at(-1).body,{isDeleted:false});
    const bytes=Buffer.from([0,44,255,1]);await fs.writeFile(path.join(root,"sample.bin"),bytes);
    for (const action of ["upload_pr_file","verify_pr_file"]) {
      const result=await invoke("ado_attachments",{action,id:23,file:"sample.bin"});assert.equal(result.verified,true);
    }
    await invoke("ado_attachments",{action:"upload_item_file",id:5,file:"sample.bin"});
    assert.equal((await invoke("ado_work_items",{action:"item_files",id:5}))[0].id,fileId);
    const downloads=await invoke("ado_attachments",{action:"download_item_files",id:5});
    assert.deepEqual(await fs.readFile(path.join(root,downloads.results[0].path)),bytes);
    assert.match((await invoke("ado_attachments",{action:"download_item_files",id:5})).results[0].error,/exists/);
  });
}

test("attachment inventory resolves relative inline image references and excludes other collections",()=>{
  const html='<img src="_apis/wit/attachments/'+fileId+'?fileName=plot.png&amp;download=true"><a href="https://other.invalid/_apis/wit/attachments/'+fileId+'">other</a>';
  assert.deepEqual(inventory({fields:{"System.Description":html}},collection),[{id:fileId,name:"plot.png"}]);
  assert.deepEqual(inventory({fields:{description:'<img src="/different/_apis/wit/attachments/'+fileId+'">'}},collection),[]);
});

test("restricts targets, raw routes, approvals and ambiguous writes",async t=>{
  const {root,connection,calls,make,invoke,state,parent}=await setup(t);
  const readonly=make(false);
  assert.ok(!readonly.definitions.some(d=>d.function.name==="ado_rest"));
  await assert.rejects(readonly.invoke("ado_change_build",{action:"delete_build",id:7}),/unavailable/);
  await assert.rejects(invoke("ado_work_items",{action:"delete_build",id:7}),/listed/);
  for (const invalid of ["https://other.invalid/_apis/test","_apis/../foo","_apis/%2f..","_apis/%252e%252e"]) {
    await assert.rejects(invoke("ado_rest",{action:"request",method:"GET",path:invalid}));
  }
  state.approve=false;
  await assert.rejects(invoke("ado_change_build",{action:"queue_pipeline",id:7}),/declined/);
  assert.equal(calls.length,0);
  state.approve=true;state.loseQueue=true;
  await assert.rejects(invoke("ado_change_build",{action:"queue_pipeline",id:7}),/did not confirm/);
  await assert.rejects(invoke("ado_change_build",{action:"queue_pipeline",id:7}),/uncertain/);
  assert.equal(calls.filter(c=>c.method==="POST").length,1);
  assert.equal(calls.at(-1).query.definitions,7);
  const link=collection+"/Sample%20Project/_git/Example/pullrequest/23";
  assert.equal(pullUrl(link+"?view=files"),link);
  await assert.rejects(selectTarget([connection],{pullUrl:link.replace("ado.example","other.example")},root),/match/);
  await assert.rejects(selectTarget([connection,{...connection,name:"other"}],{},root),/Select/);
  const home=path.join(parent,"settings");
  await saveConnection(home,root,{...connection,unknown:"discard-me"});
  await assert.rejects(saveConnection(home,root,{...connection,collection:"https://another.example",createOnly:true}),/already saved/);
  assert.deepEqual(await listConnections(home,root),[connection]);
  await assert.rejects(saveConnection(root,root,connection),/outside/);
  await saveConnection(home,root,{name:"test"},true);
  assert.deepEqual(await listConnections(home,root),[]);
});
