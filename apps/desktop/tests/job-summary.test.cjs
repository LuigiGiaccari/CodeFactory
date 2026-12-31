const test=require("node:test");
const assert=require("node:assert/strict");
const {jobCommandLabel,jobCommandPreviews,jobSummary}=require("../media/job-monitor.js");

test("a single shell job leads with the operation while retaining quoted arguments",()=>{
  const detail="-LiteralPath 'D:\\Project Files' -Recurse";
  const job={command:"pwsh.exe",args:["-NoProfile","-Command","Get-ChildItem "+detail]};
  assert.deepEqual(jobCommandLabel(job),{operation:"Get-ChildItem",detail});
  assert.deepEqual(jobCommandLabel({command:"C:\\bin\\check.exe",args:["east"]}),{operation:"check.exe",detail:"east"});
});

test("sibling commands show the differing path without changing literal arguments",()=>{
  const jobs=["americas","emea","apac"].map(region=>({
    turnStart:0,id:region,command:"powershell.exe",
    args:["-NoProfile","-Command",'Get-ChildItem -LiteralPath "reports/month-end/'+region+'" -File | Measure-Object -Property Length -Sum']
  }));
  const saved=structuredClone(jobs);
  const previews=jobCommandPreviews(jobs);
  for (const {id} of jobs) {
    assert.deepEqual(previews.get(id),{operation:"Get-ChildItem",detail:"…/"+id+" …",path:["reports/month-end/",id,""]});
  }
  assert.deepEqual(jobs,saved);
  assert.equal(jobCommandPreviews([jobs[0],{...jobs[1],turnStart:1}]).size,0);
  assert.equal(jobCommandPreviews([jobs[0],{...jobs[0],id:"copy"}]).size,0);
});

test("differentiates Windows drives and arguments with overlapping word boundaries",()=>{
  const jobs=["C","D"].map(id=>({
    id,turnStart:3,command:"pwsh",args:["-c","Get-ChildItem -LiteralPath '"+id+":\\exports\\month-end'"]
  }));
  const previews=jobCommandPreviews(jobs);
  assert.equal(previews.get("C").detail,"…C: …");
  assert.deepEqual(previews.get("C").path,["","C:","\\exports\\month-end"]);
  assert.equal(previews.get("D").detail,"…D: …");
  const checks=["one","one-one"].map(id=>({id,turnStart:3,command:"node",args:["reconciliation.cjs",id,"--format=summary"]}));
  assert.equal(jobCommandPreviews(checks).get("one-one").detail,"…one-one …");
  assert.equal(jobCommandPreviews(checks).get("one-one").path,undefined);
});

test("sibling paths retain shared parent and leaf but omit switches and pipeline",()=>{
  const jobs=["west","east"].map(id=>({
    id,turnStart:3,command:"pwsh",args:["-c","Get-ChildItem -LiteralPath 'D:\\Station data\\"+id+"\\2026\\final run' -File | Measure-Object"]
  }));
  const previews=jobCommandPreviews(jobs);
  for (const {id} of jobs) assert.deepEqual(previews.get(id).path,["D:\\Station data\\",id,"\\2026\\final run"]);
});

test("a successful sibling cannot hide the failed job or an active worker",()=>{
  const passed={turnStart:4,state:"succeeded"}, failed={turnStart:4,state:"failed"};
  const oldFailure={turnStart:1,state:"failed"}, worker={turnStart:2,state:"starting"};
  const finished=jobSummary([passed,failed,passed,oldFailure]);
  assert.equal(finished.item,failed);
  assert.equal(finished.label,"1 failed · 2 passed");
  assert.equal(finished.compact,"1 failed · 3 jobs");
  const mixed=jobSummary([passed,failed,worker]);
  assert.equal(mixed.item,failed);
  assert.equal(mixed.compact,"1 failed · 1 running");
  assert.equal(mixed.label,"1 failed · 1 running · 1 passed");
  assert.equal(jobSummary([passed,worker]).item,worker);
  assert.equal(jobSummary([passed,oldFailure]).item,passed);
});

test("manual job history stays separate and the latest completion remains available",()=>{
  const first={state:"failed",updatedAt:"2026-01-03"};
  const second={state:"succeeded",updatedAt:"2026-01-02"};
  assert.deepEqual(jobSummary([second,first]),{item:first});
  assert.deepEqual(jobSummary([]),{});
  assert.deepEqual(jobSummary([{state:"running"},first]),{item:{state:"running"}});
});
