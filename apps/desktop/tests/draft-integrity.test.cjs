const {test}=require("node:test");
const assert=require("node:assert/strict");
const {alignDraftLines,mixDraftLines}=require("../media/drafts.js");
const {promptCaseText,rebaseSkippedMatches}=require("../media/transcript-find.js");
const {readScheduleClocks,minutes,matchesAgendaRun}=require("../media/workspace-schedules.js");

test("a new instruction before an edited instruction remains an independent merge decision",()=>{
  const a="Heading\nGauge 01 - ship\nGauge 02 - ship\n\nDone";
  const b="Heading\nCheck certificate\nGauge 01 - hold\nGauge 02 - hold\n\nDone";
  const pair=alignDraftLines(a,b);
  assert.deepEqual(pair.slice(1,4),[
    [undefined,"Check certificate"],["Gauge 01 - ship","Gauge 01 - hold"],["Gauge 02 - ship","Gauge 02 - hold"]
  ]);
  assert.equal(mixDraftLines(pair,new Map([[2,1]])),a.replace("01 - ship","01 - hold"));
  assert.deepEqual(alignDraftLines(b,a),pair.map(([x,y])=>[y,x]));
});

test("choosing one side reproduces the source through repeated, empty and large replacement blocks",()=>{
  for (const [left,right] of [
    ["\na\nb\n\na\n","\na\na\nc\n\nb\n"],
    ["start\nnew\nmore\n\n","start\n\n"],
    ["aa\n".repeat(1400),"bb\n".repeat(1800)]
  ]) {
    const pair=alignDraftLines(left,right);
    assert.equal(mixDraftLines(pair,new Map()),left);
    assert.equal(mixDraftLines(pair,new Map(pair.map((_,i)=>[i,1]))),right);
  }
});

test("changing case preserves later unchecked offsets using each actual UTF-16 replacement length",()=>{
  const words=["SHIP","Ship","ship","sHiP"];
  const edits=words.map((word,i)=>({start:5*i,edit:promptCaseText(word,"straße")}));
  assert.deepEqual(edits.map(e=>e.edit),["STRASSE","Straße","straße","straße"]);
  assert.deepEqual(rebaseSkippedMatches([20,5],[edits[0],edits[2]],4),[8,25]);
  assert.deepEqual(rebaseSkippedMatches([10,12,15],[edits[2]],4),[17]);
  assert.deepEqual(rebaseSkippedMatches([0,5,10],[{start:5,edit:""}],4),[0,6]);
});

test("typed ranges preserve words and recognize local, overnight, and noon boundaries",()=>{
  for (const separator of ["-"," – "," "]) {
    const {phrase,clocks}=readScheduleClocks("east dock 23:30"+separator+"00:05");
    assert.equal(phrase,"east dock");
    assert.deepEqual(clocks.map(minutes),[1410,5]);
  }
  assert.deepEqual(readScheduleClocks("12:00 am-12:15 pm").clocks.map(minutes),[0,735]);
  assert.equal(readScheduleClocks("memo10:05 10:05").phrase,"memo10:05");
  assert.deepEqual(readScheduleClocks("09:00-10:00",true),{phrase:"09:00-10:00",clocks:[]});
  assert.equal(readScheduleClocks("25:10").clocks.length,0);
});

test("an occurrence uses the effective message for that run and keeps numeric title tokens distinct",()=>{
  const row={title:"Bay 10",label:"Operations",location:"North dock 1",prompt:"Inspect pumps",
    series:{prompt:"Inspect valves"}};
  const matches=(prompt,phrase)=>matchesAgendaRun(row,prompt,phrase.split(" "),phrase);
  assert.equal(matches(undefined,"valves"),true);
  assert.equal(matches(undefined,"pumps"),false);
  assert.equal(matches("Inspect pumps","pumps"),true);
  assert.equal(matches("Inspect pumps","valves"),false);
  assert.equal(matches("Inspect pumps","bay 1"),false);
  assert.equal(matches("Inspect pumps","bay 10 pumps"),true);
});

test("schedule filters keep second boundaries, natural ranges and both halves of an ambiguous clock",()=>{
  const {timeRange,inWindow}=require("../media/workspace-schedules.js");
  const {clocks,phrase}=readScheduleClocks("pier 9:00 to 10:00 pm");
  assert.equal(phrase,"pier");
  assert.deepEqual(timeRange(clocks),{lo:21*3600,hi:22*3600+59,other:9*3600});
  assert.equal(timeRange(clocks,true).lo,9*3600);
  const {lo,hi}=timeRange(readScheduleClocks("11:59:55 pm–00:00:04").clocks);
  assert.deepEqual([lo,hi],[86395,4]);
  assert.deepEqual([86394,86395,0,4,5].map(t=>inWindow(t,lo,hi)),[false,true,true,true,false]);
});

test("draft matches in inline examples and fenced blocks can be protected without moving prose offsets",()=>{
  const {outsidePromptCode}=require("../media/transcript-find.js");
  const source="gate `gate_07` ``a `gate` b``\n~~~text\ngate\n~~~\ngate 2\n```js\ngate";
  const hits=[...source.matchAll(/gate/g)].map(m=>({start:m.index}));
  assert.deepEqual(outsidePromptCode(source,hits,4),[hits[0],hits[4]]);
});

test("explicit clock choices preserve the remaining search and leave literal queries untouched",()=>{
  for (const join of [",",", "," or "]) {
    const source="check 9:20"+join+"10:05";
    const parsed=readScheduleClocks(source);
    assert.equal(parsed.list,true);
    assert.equal(parsed.phrase,"check");
    assert.deepEqual(parsed.clocks.map(minutes),[560,605]);
    assert.deepEqual(readScheduleClocks(source,true),{phrase:source,clocks:[]});
  }
  assert.deepEqual(readScheduleClocks("09:20,10:05,11:30").clocks.map(minutes),[560,605,690]);
  for (const phrase of ["north or south 9:20 10:05","9:20-10:05","9:20 or 10:05:99"])
    assert.ok(!readScheduleClocks(phrase).list);
});

test("protected prose spans distinguish labels, destinations, links, code, quoted lines and attached paths",()=>{
  const {outsidePromptCode,promptProtectedRanges}=require("../media/transcript-find.js");
  const source="[gate](docs/gate.md) https://gate.org?q=gate\n> > gate\n    gate = active\n@gate.js";
  const hits=[...source.matchAll(/gate/g)].map(({index})=>({start:index,source:index}));
  const references=promptProtectedRanges(source,hits,4,new Map([[{token:"@gate.js"},source.indexOf("@gate")]]));
  assert.equal(hits[0].destination,undefined);
  assert.ok(hits[1].destination);
  assert.deepEqual(references.urls[0].hits,[hits[2],hits[3]]);
  assert.ok(hits[4].quoted);
  assert.deepEqual(outsidePromptCode(source,hits,4),hits.filter(hit=>hit!==hits[5]));
  assert.deepEqual(references.paths[0].hits,[hits[6]]);
});
