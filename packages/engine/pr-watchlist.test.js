import test from "node:test";
import assert from "node:assert/strict";
import {createPullWatchlist,pullUrl,readWatchedPull} from "./pr-watchlist.js";

const url = "https://github.com/acme/ui/pull/42", other = "https://github.com/beta/engine/pull/9";
const head = "a".repeat(40), secondHead = "b".repeat(40);
function page(checks,{oid=head,tip=oid,cursor,title="Change"}={}) {
  return {pullRequest:{title,headRefOid:oid,state:"OPEN",isDraft:false,mergeable:"MERGEABLE",
    commits:{nodes:[{commit:{oid:tip,statusCheckRollup:{contexts:{nodes:checks,pageInfo:{hasNextPage:!!cursor,endCursor:cursor}}}}}]}}};
}
test("a PR watch validates its identity and assembles all checks for one head",async()=>{
  for (const bad of [null,"https://other.example/a/b/pull/1","https://github.com/a/../pull/1",
    "https://github.com/acme/repo/pull/0","https://github.com/acme/repo/pull/2147483648"])
    assert.throws(()=>pullUrl(bad));
  assert.equal(pullUrl(" HTTPS://github.com/Acme/UI/pull/42/ "),url);
  const uses=[];
  const snap = await readWatchedPull(url,"/repo",async (_root,_query,fields)=>{
    uses.push(fields);
    return uses.length===1 ? page([{id:"check",name:"build",status:"COMPLETED",conclusion:"FAILURE",
      detailsUrl:"https://ci.example/runs/618"}],{cursor:"next"}) : page([{id:"context",context:"lint",state:"SUCCESS",
      targetUrl:"file:///bad"}]);
  });
  assert.ok(uses[0].includes("number=42") && uses[1].includes("cursor=next"));
  assert.equal(snap.head,head);
  assert.deepEqual(snap.checks,[{id:"check",name:"build",state:"FAILURE",url:"https://ci.example/runs/618"},
    {id:"context",name:"lint",state:"SUCCESS",url:undefined}]);
  await assert.rejects(readWatchedPull(url,"/repo",()=>page([],{tip:secondHead})),/head changed/);
  let count=0;
  await assert.rejects(readWatchedPull(url,"/repo",()=>++count===1 ? page([],{cursor:"p2"}) : page([],{oid:secondHead})),/head changed/);
});
test("pins across repositories preserve successful snapshots and deduplicate failure notifications after restart",async()=>{
  let saved=[], clock=0, offline=false;
  const alerts=[], rows=new Map();
  const status=(state,mergeable="MERGEABLE",oid=head)=>({title:"Change",head:oid,state:"OPEN",mergeable,
    checks:[{id:"build-1",name:"build",state,url:"https://ci.example/run/1"}]});
  rows.set(url,status("SUCCESS"));
  rows.set(other,status("FAILURE","CONFLICTING"));
  const start=()=>createPullWatchlist({initial:saved,read:async key=>{
    if (offline && key===other) throw Error("offline");
    return rows.get(key);
  },save:async pins=>{saved=structuredClone(pins);},now:()=>String(++clock),
    notify:(key,messages)=>alerts.push([key,messages])});
  let watches=start();
  await Promise.all([watches.pin(url),watches.pin(other)]);
  assert.deepEqual(alerts,[[other,["build · FAILURE","Merge conflict"]]]);
  const stamp=watches.list().find(row=>row.url===other).checkedAt;
  offline=true;
  watches=start();
  await watches.refresh();
  assert.equal(watches.list().find(row=>row.url===other).checkedAt,stamp);
  assert.equal(watches.list().find(row=>row.url===other).snapshot.checks[0].state,"FAILURE");
  assert.equal(watches.list().find(row=>row.url===other).error,"offline");
  offline=false;
  rows.set(other,status("FAILURE","UNKNOWN"));
  await watches.refresh();
  rows.set(other,status("FAILURE","CONFLICTING"));
  await watches.refresh();
  assert.equal(alerts.length,1);
  rows.set(other,status("SUCCESS"));
  await watches.refresh();
  rows.set(other,status("FAILURE","CONFLICTING"));
  await watches.refresh();
  assert.equal(alerts.length,2);
  rows.set(other,status("FAILURE","CONFLICTING",secondHead));
  await watches.refresh();
  assert.equal(alerts.length,3);
  assert.equal(saved.find(row=>row.url===other).snapshot.head,secondHead);
  await watches.remove(other);
  assert.deepEqual(start().list().map(row=>row.url),[url]);
});
test("overlapping refreshes share a lookup and an unpinned PR cannot return on late completion",async()=>{
  const ready=Promise.withResolvers(), answer=Promise.withResolvers();
  let calls=0;
  const watches=createPullWatchlist({save:async()=>{},read:()=>{calls++;ready.resolve();return answer.promise;}});
  const pin=watches.pin(url);
  await ready.promise;
  const refresh=watches.refresh();
  await watches.remove(url);
  answer.resolve({checks:[],head,mergeable:"MERGEABLE",state:"OPEN"});
  await Promise.all([pin,refresh]);
  assert.equal(calls,1);
  assert.deepEqual(watches.list(),[]);
});
