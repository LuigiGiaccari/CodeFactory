
const test=require("node:test");
const assert=require("node:assert/strict");
const {commandSteps,mailBytes,mailCutPoint,jobSplitPlan,jobOptionPair,splitJobCommand,reconcilePlan,planTasks}=require("../../editor/media/actions.js");

test("plan recovery preserves both independent changes and repeated lines",()=>{
  const base="check\nprepare\ncheck\nrecord\ncheck\n";
  const review=reconcilePlan(base,base.replace("prepare","replace"),base.replace("record","save"));
  assert.equal(review.merged(),"check\nreplace\ncheck\nsave\ncheck\n");
  assert.equal(review.spans.length,2);
  assert.equal(reconcilePlan("a\r\nb","new\na\nb","a\nb\nlast").merged(),"new\na\nb\nlast");
});

test("plan recovery requires decisions for overlapping changes and deduplicates identical edits",()=>{
  const review=reconcilePlan("A\nB\nC","1\nB\n3","i\nB\niii");
  assert.equal(review.merged(),undefined);
  review.spans[0].use="mine";
  assert.equal(review.merged(),undefined);
  review.spans[1].use="disk";
  assert.equal(review.merged(),"1\nB\niii");
  assert.equal(reconcilePlan("A","A\nB","A\nB").merged(),"A\nB");
  assert.equal(reconcilePlan("A","A\nB","A\nC").merged(),undefined);
  assert.equal(reconcilePlan("A\nB","A","A\nC").merged(),undefined);
});

test("checklist editing uses exact marker offsets and skips fenced examples",()=>{
  const text="  - [X] 🏁\n~~~md\n- [ ] example\n~~~\n* [ ] Review";
  const tasks=planTasks(text);
  assert.deepEqual(tasks.map(t=>t.title),["🏁","Review"]);
  assert.deepEqual(tasks.map(t=>text[t.at]),["X"," "]);
});

test("program splitting preserves literal spaced paths, empty arguments and metacharacters",()=>{
  const parsed=splitJobCommand('"C:\\Program Files\\Node\\node.exe" build.js --name "Test run" "" $PATH');
  assert.deepEqual(parsed,{command:"C:\\Program Files\\Node\\node.exe",args:["build.js","--name","Test run","","$PATH"]});
  assert.equal(splitJobCommand('node "unfinished'),undefined);
  assert.equal(splitJobCommand('"only one word"'),undefined);
});

test("mail byte counter matches engine limits, including emoji and malformed surrogate pairs",()=>{
  for (const text of ["", "é".repeat(2048), "🔍 mail", "日", "\ud800"]) assert.equal(mailBytes(text),Buffer.byteLength(text));
});

test("a provisional plan choice stays reversible without committing the other side",()=>{
  const review=reconcilePlan("A\nB\nC","1\nB\n3","i\nB\niii");
  review.spans[0].use="disk";
  assert.equal(review.merged(true),"i\nB\n3");
  assert.equal(review.merged(),undefined);
  review.spans[1].use="mine";
  review.spans[0].use="mine";
  assert.equal(review.merged(),"1\nB\n3");
  assert.ok(review.spans.every(s=>s.conflict));
});

test("split recognizes unquoted Windows application paths before treating spaces as separators",()=>{
  const program="C:\\Program Files\\Example Co\\test.exe";
  assert.equal(splitJobCommand(program),undefined);
  assert.deepEqual(splitJobCommand(program+' --file "a b"'),{command:program,args:["--file","a b"]});
});

test("adjacent plan replacements allow mixed choices but unequal blocks stay together",()=>{
  const review=reconcilePlan("noon\nresults","9 am\nboth","11 am\nall");
  assert.equal(review.spans.length,2);
  review.spans[0].use="disk";
  assert.equal(review.merged(),undefined);
  assert.equal(review.merged(true),"11 am\nboth");
  review.spans[1].use="mine";
  assert.equal(review.merged(),"11 am\nboth");
  assert.equal(reconcilePlan("a\nb","one","i\nii").spans.length,1);
});

test("repeated checklist titles keep distinct sections and ignore fenced headings",()=>{
  const rows=planTasks("# First\n- [x] Check\n~~~\n## Skip\n~~~\n- [ ] Verify\n# Last\n- [ ] Check",true);
  assert.deepEqual(rows.map(row=>row.section.title),["First","First","Last"]);
  assert.deepEqual(rows[0].section.tasks,rows.slice(0,2).map(row=>row.at));
  assert.deepEqual(rows[2].section.tasks,[rows[2].at]);
});

test("option decisions preserve forwarded arguments and never cross a source boundary",()=>{
  function resolve(pasted,existing,choice){
    const [{signature}]=jobSplitPlan(pasted,existing).conflicts;
    return jobSplitPlan(pasted,existing,new Map([[signature,choice]])).words.map(w=>w.token);
  }
  assert.deepEqual(resolve(["script","--mode","live","--","--mode","rehearsal"],["--mode","draft"],"old"),
    ["script","--mode","draft","--","--mode","rehearsal"]);
  assert.deepEqual(resolve(["--verbose"],["input","--verbose"],"old"),["input","--verbose"]);
  assert.deepEqual(resolve(["script","--x","-4"],["--x","-9"],"new"),["script","--x","-4"]);
  assert.deepEqual(resolve(["--x","-.5","--x=-8","--x","-2e5"],[],"1"),["--x=-8"]);
  assert.equal(jobOptionPair(["--","--x","3"],1),false);
  assert.equal(jobOptionPair(["-a","-b"],0),false);
  assert.equal(jobOptionPair(["-a","-0.8E-4"],0),true);
  assert.deepEqual(jobSplitPlan(["--mode","a","--","--mode","b"],[]).conflicts,[]);
});

test("reusing a job choice requires matching values and sources",()=>{
  const flags=["--speed","1","--speed","2"];
  const [{signature}]=jobSplitPlan(flags,[]).conflicts;
  const saved=new Map([[signature,"1"]]);
  assert.equal(jobSplitPlan(flags,[],saved).words.length,2);
  assert.equal(jobSplitPlan([...flags.slice(0,3),"3"],[],saved).words.length,4);
  assert.equal(jobSplitPlan(flags.slice(0,2),flags.slice(2),saved).words.length,4);
});

test("message overflow starts at an intact grapheme within the UTF-8 limit",()=>{
  for(const [text,cut] of [["⚓".repeat(1390),1365],["a".repeat(4095)+"e\u0301",4095],
    ["a".repeat(4092)+"👋🏽",4092],["a".repeat(4092)+"😀",4094],["",0]]) {
    assert.equal(mailCutPoint(text),cut);
    assert.ok(mailBytes(text.slice(0,cut))<=4096);
  }
});

test("a repeated option follows its chosen value across reordering but flags a replacement",()=>{
  const [{signature}]=jobSplitPlan(["--mode","fast","--mode","dry"],[]).conflicts;
  const prior=new Map([[signature,"1"]]);
  const moved=jobSplitPlan(["--mode","dry","--mode","fast"],[],prior);
  assert.deepEqual(moved.words.map(w=>w.token),["--mode","dry"]);
  assert.equal(moved.conflicts[0].reconsider,false);
  assert.equal(jobSplitPlan(["--mode","live","--mode","fast"],[],prior).conflicts[0].reconsider,true);
});

test("command choices keep quoted separators intact",()=>{
  assert.deepEqual(commandSteps('node "a && b" && npm run test\r\ngit status'),
    ['node "a && b"',"npm run test","git status"]);
  assert.deepEqual(commandSteps('node "unfinished && npm run test'),[]);
});
