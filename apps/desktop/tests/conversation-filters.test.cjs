const assert = require("node:assert/strict");
const {test} = require("node:test");
const {matchesWorkspaceRule,filterConversationRows,conversationSearchTargets,groupActivity,conversationTitlePrefixes,
  compactTabTitles,tabCaptionOptions,sidebarCaptions,chatSearchPreviews,titlePieces,conversationStatus,reviewHitUnits,reviewLineExcerpts,reviewLineMatches,archiveBreadcrumbs} = require("../media/conversation-hierarchy.js");

test("short sidebar names agree with tabs and stay distinct across similar chats",()=>{
  const titles=["Review the east pier instrument inventory","Review the west pier instrument inventory","Verify pier maintenance records"];
  assert.deepEqual([...sidebarCaptions(titles).values()],["East pier","West pier","Maintenance"]);
  assert.equal(sidebarCaptions(["Review the east pier","East pier"]).size,0);
  assert.equal(sidebarCaptions(["Review the field measurements"]).get("Review the field measurements"),"Field measurements");
  assert.deepEqual([...sidebarCaptions(["Prepare the September report","Calibrate the tide gauges"]).values()],
    ["September report","Tide gauges"]);
  assert.equal(sidebarCaptions(["Prepare the September report","September report"]).size,0);
});

test("narrow libraries distinguish the suffix of longer requests",()=>{
  const titles=["Add a test for a late refund","Isolate refunds from the summary","Compare refunds with the prior quarter"];
  assert.deepEqual(titles.map(title=>sidebarCaptions(titles).get(title)),["Late refund","Summary","Prior quarter"]);
  assert.equal(sidebarCaptions(["Add a test for a late refund","Compare costs for a late refund"]).size,0);
});

test("shared previews retain their own passage destinations",()=>{
  const groups=Array.from({length:6},(_,index)=>({matches:[{index,snippet:{match:"partial refunds"}}]}));
  const previews=chatSearchPreviews(groups);
  assert.equal([...previews.values()].filter(item=>!item.shared).length,1);
  groups.forEach((group,i)=>assert.equal(previews.get(group).hit.index,i));
});

test("differences in line wrapping do not repeat a shared excerpt",()=>{
  const first={matches:[{snippet:{match:"Saved\n result"}}]};
  const second={matches:[{snippet:{match:"saved result "}}]};
  assert.ok(chatSearchPreviews([first,second]).get(second).shared);
});

test("shared search excerpts restart at changes of speaker, folder or intervening text",()=>{
  const row=(folder="east",role="user",match="tide")=>({folder,matches:[{role,snippet:{match}}]});
  const groups=[row(),row(),row("west"),row("west","assistant"),row(),row("east","user","wave"),row(),row()];
  const items=[...chatSearchPreviews(groups).values()];
  assert.deepEqual(items.map(item=>item.shared),[false,true,false,false,false,false,false,true]);
  assert.deepEqual(items.flatMap((item,i)=>item.startsRun ? [i] : []),[0,6]);
});

test("duplicate leading excerpts choose the first distinct hit without touching journal order",()=>{
  const match=(index,match)=>({index,snippet:{match}});
  const prompt=match(0,"Refunds"), reply=match(1,"Late refunds");
  const first={matches:[prompt,reply]}, second={matches:[match(2,"refunds")]};
  const previews=chatSearchPreviews([first,second,{matches:[]}]);
  assert.equal(previews.get(first).hit,reply);
  assert.equal(previews.get(second).repeated,true);
  assert.deepEqual(first.matches,[prompt,reply]);
});

test("review search keeps line boundaries and copies a matching line only once",()=>{
  const text="pier 1\r\nvalve\r\nvalve at pier 2 and pier 3";
  const single=reviewLineMatches(text,[/pier/gi],false);
  assert.deepEqual(single.hits.map(hit=>hit.start),[0,text.indexOf("pier 2"),text.indexOf("pier 3")]);
  assert.deepEqual(single.lines,["pier 1","valve at pier 2 and pier 3"]);
  assert.equal(reviewHitUnits(single.hits.length,single.lines.length)," occurrences in 2 lines");
  assert.equal(reviewHitUnits(2,1)," occurrences in 1 line");
  assert.equal(reviewHitUnits(2,2),"");
  const grouped=reviewLineMatches(text,[/pier/gi,/valve/gi],true);
  assert.deepEqual(reviewLineExcerpts(text,single.hits,true),[
    {number:1,text:"pier 1",index:0},{number:2,text:"valve"},{number:3,text:"valve at pier 2 and pier 3",index:1}
  ]);
  assert.deepEqual(reviewLineExcerpts(text,single.hits,false).map(line=>line.number),[1,3]);
  assert.deepEqual(grouped.lines,["valve at pier 2 and pier 3"]);
  assert.equal(grouped.hits[0].offset,text.indexOf("valve at"));
});
const {workspaceJumpEntries,workspaceJumpGroups} = require("../media/workspace-navigation.js");
const {alignDraftLines}=require("../media/drafts.js");

test("Jump lists saved rules with distinguishable scopes and the exact opening identity",()=>{
  const snapshot={projects:[{id:"north",name:"North pier",sessions:[]}],unassigned:[],archived:[]};
  const rules=[{id:"one",name:"Shift handoff",projectId:"north",status:"complete"},
    {id:"two",name:"Shift handoff 2",search:{scope:"archived",query:"cracked"}}];
  const filters=workspaceJumpEntries(snapshot,[],rules).filter(row=>row.kind==="filter");
  assert.deepEqual(filters.map(row=>row.row.id),["one","two"]);
  assert.ok(filters.every(row=>row.group==="Saved filters" && row.search.includes("handoff")));
  assert.match(filters[0].caption,/North pier/);
  assert.match(filters[1].caption,/Archived chats.*cracked/);
});

test("comparing drafts realigns after inserted lines and preserves blank lines",()=>{
  const a=Array.from({length:24},(_,i)=>"Gauge "+i+" ready");
  const b=a.map((line,i)=>i===19 || i===22 ? "Hold "+i : line);
  b.splice(1,0,"");
  const paired=alignDraftLines(a.join("\n"),b.join("\n"));
  assert.deepEqual(paired.filter(([left,right])=>left!==right),
    [[undefined,""],["Gauge 19 ready","Hold 19"],["Gauge 22 ready","Hold 22"]]);
  assert.deepEqual(alignDraftLines("a\n\nb\n","a\nb\n"),[["a","a"],["",undefined],["b","b"],["",""]]);
});

test("large draft comparisons keep the common suffix and both complete texts",()=>{
  const sides=["Header\n"+"first\n".repeat(1400)+"Tail","Header\n"+"second\n".repeat(1500)+"Tail"];
  const rows=alignDraftLines(...sides);
  assert.deepEqual(rows.at(-1),["Tail","Tail"]);
  sides.forEach((text,i)=>assert.equal(rows.map(row=>row[i]).filter(s=>s!==undefined).join("\n"),text));
});

test("saved title filters retain literal terms, folder scope, case and word boundaries",()=>{
  const row={title:"West station · inventory [1]",currentWorkspace:true};
  const rule={scope:"folder",title:"[1] West",titleWords:true,matchCase:true,wholeWord:true};
  assert.ok(matchesWorkspaceRule(row,rule));
  assert.ok(!matchesWorkspaceRule({...row,currentWorkspace:false},rule));
  assert.ok(!matchesWorkspaceRule({...row,title:"West 1"},rule));
  assert.ok(!matchesWorkspaceRule({...row,title:"west [1]"},rule));
  assert.ok(matchesWorkspaceRule({...row,title:"west [1]"},{...rule,matchCase:false}));
  assert.ok(!matchesWorkspaceRule({...row,title:"Westé [1]"},rule));
  assert.ok(!matchesWorkspaceRule(row,{...rule,titleWords:false}));
});

test("jump search separates failed, stopped and running outcomes from the titles",()=>{
  const unassigned=[{outcome:"failed"},{outcome:"cancelled"},{status:"Running",outcome:"failed"}]
    .map(row=>({...row,title:"Inventory",section:"Station"}));
  const entries=workspaceJumpEntries({projects:[],unassigned,archived:[]});
  assert.deepEqual(entries.map(row=>row.outcome),["failed","stopped","running"]);
  assert.deepEqual(entries.filter(row=>row.search.includes("station") && row.search.includes("failed")).map(row=>row.row),[unassigned[0]]);
});


test("compact tabs keep key nouns and never introduce competing names",()=>{
  const titles=["Review the east pier instrument inventory","Verify pier maintenance records","New conversation"];
  const compact=list=>[...compactTabTitles(list,conversationTitlePrefixes(list)).values()];
  assert.deepEqual(compact(titles),["East pier inventory","Pier maintenance"]);
  assert.deepEqual(compact([titles[0],"Verify the east pier instrument inventory"]),[]);
  assert.deepEqual(compact([titles[0],"East pier inventory"]),[]);
  assert.deepEqual(compact(["east pier inventory",titles[0]]),[]);
  assert.deepEqual(compact(["Check automated jobs never run","Verify users cannot edit shared templates"]),[]);
});

test("narrow tab captions retain unique words without ambiguous fallbacks",()=>{
  const titles=["Review the east pier instrument inventory","Verify pier maintenance records","New conversation"];
  const options=list=>tabCaptionOptions(list,compactTabTitles(list,conversationTitlePrefixes(list)));
  assert.deepEqual(options(titles).get(titles[0]),["East pier inventory","East pier","East","Inventory"]);
  assert.deepEqual(options(titles).get(titles[1]),["Pier maintenance","Maintenance"]);
  assert.deepEqual(options([...titles,"Maintenance notes"]).get(titles[1]),["Pier maintenance"]);
});

test("archived chats show the shortest unique folder suffix even with repeated folders",()=>{
  const paths=["D:\\work\\east\\pier","D:\\work\\west\\pier","D:\\work\\east\\pier","/work/reports"];
  assert.deepEqual([...archiveBreadcrumbs(paths.map(folder=>({folder}))).values()],["east / pier","west / pier","reports"]);
});

test("compact chat titles preserve distinguishing words and the original text",()=>{
  const titles=["east","west","north"].map(side=>"Review the "+side+" pier instrument inventory");
  const prefixes=conversationTitlePrefixes(titles);
  for (const [i,title] of titles.entries()) {
    const shared=prefixes.get(title), pieces=titlePieces(title.slice(shared.length));
    assert.equal(pieces[0],["east pier","west pier","north pier"][i]);
    assert.equal(shared+pieces.join(""),title);
  }
  const verbs=[titles[0],"Verify the east pier instrument inventory"];
  assert.deepEqual([...conversationTitlePrefixes(verbs).values()],["",""]);
  const word="界".repeat(90);
  assert.deepEqual(titlePieces(word),[word]);
  assert.equal(titlePieces("  Audit  pier — north  ").join(""),"  Audit  pier — north  ");
});

test("navigation can show waiting, failed and stopped independently of a draft",()=>{
  assert.deepEqual(conversationStatus({status:"Answer needed",running:true},false),["waiting","Answer needed"]);
  assert.deepEqual(conversationStatus({status:"Approval needed",running:true},false),["waiting","Approval needed"]);
  assert.deepEqual(conversationStatus({outcome:"failed",hasDraft:true},false),["failed","Failed"]);
  assert.deepEqual(conversationStatus({outcome:"cancelled"},false),["stopped","Stopped"]);
  assert.equal(conversationStatus({outcome:"complete",commandFailed:1},false)[0],"complete");
});

test("Jump includes first-turn decisions once before the journal has been saved",()=>{
  const saved={title:"Saved",sessionId:"s",status:"Approval needed"};
  const pending={windowId:42,projectId:"harbor",title:"New question",status:"Answer needed"};
  const entries=workspaceJumpEntries({projects:[{id:"harbor",name:"Harbor",sessions:[saved]}],unassigned:[],
    archived:[],active:[{...saved,windowId:39},pending,{windowId:45,status:"Open"}]});
  assert.deepEqual(entries.filter(entry=>entry.kind==="chat").map(entry=>entry.row),[saved,pending]);
  assert.equal(entries.at(-1).group,"Harbor");
});

test("jump headings coalesce adjacent chats only when their locations agree",()=>{
  const pier={folder:"/projects/East",title:"Pier"}, other={folder:"/projects/West",title:"Berth"};
  const entries = workspaceJumpEntries({projects:[{name:"Harbor",sessions:[pier,pier,other]}],unassigned:[],archived:[]});
  assert.deepEqual(workspaceJumpGroups(entries.slice(1,3)),[
    {heading:"Harbor / East",caption:""},{heading:"",caption:""}
  ]);
  assert.deepEqual(workspaceJumpGroups(entries),[
    {heading:"",caption:"Project"},{heading:"East",caption:""},
    {heading:"",caption:""},{heading:"Harbor",caption:"West"}
  ]);
  assert.deepEqual(workspaceJumpGroups([entries[1],entries[0],entries[2]]).map(entry=>entry.heading),["Harbor","",""]);
});

test("jump captions distinguish folders with a shared leaf and retain full paths for lookup",()=>{
  const folder = "D:\\work\\north\\pier";
  const entries = workspaceJumpEntries({projects:[{name:"Harbor",sessions:[
    {folder,title:"Logs"},{folder,title:"Follow up",treeLabel:"Release"},
    {folder:"D:\\work\\south\\pier",title:"Inventory"}
  ]}],unassigned:[{folder:"/tools/ship"}],archived:[{folder,projectName:"Harbor"}]});
  assert.deepEqual(entries.map(row=>row.caption),["Project","north\\pier","north\\pier · Release",
    "south\\pier","ship","Archived chat · north\\pier"]);
  assert.equal(entries[1].group,"Harbor");
  assert.ok(entries[1].search.includes(folder.toLowerCase()));
  assert.ok(entries[1].detail.includes(folder));
});

test("collapsed project counts separate pending approvals and answers from running or already reviewed failures",()=>{
  assert.deepEqual(groupActivity([{status:"Approval needed",running:true},{status:"Answer needed"},
    {status:"Running",unread:true,outcome:"failed"},{outcome:"failed",reviewed:true},{outcome:"failed",unread:"manual"}]),
    [["waiting",2],["running",1],["unread",2],["failed",1]]);
});

test("search follows the selected queue and review subfilter, preserving original locations",()=>{
  const north={projectId:"north",folder:"repo",treeId:"a",sessionId:"same"};
  const south={...north,projectId:"south"}, retry={...north,treeId:"b"};
  const saved=[{...north,outcome:"complete",sidebarProjectId:"south"},{...south,outcome:"failed",unread:"manual"},
    {...retry,status:"Approval needed",outcome:"complete"},{...north,sessionId:"seen",outcome:"complete",reviewed:true}];
  const active=[{...north,status:"Open"},{status:"Running"},saved[2]];
  const targets=(filter,selection)=>conversationSearchTargets(saved,active,filter,selection);
  assert.deepEqual(targets("unread"),[south]);
  assert.deepEqual(targets("review","all"),[retry,north,south]);
  assert.deepEqual(targets("review","approval"),[retry]);
  assert.deepEqual(targets("review","complete"),[north]);
  assert.deepEqual(targets("review","failed"),[south]);
  assert.deepEqual(targets("review","running"),[]);
});

test("Unread includes manually marked and reviewed chats without double-counting open conversations",()=>{
  const manual = {projectId:"north",sessionId:"same",unread:"manual",pinned:true};
  const reply = {projectId:"south",sessionId:"same",unread:true,reviewed:true,outcome:"complete"};
  const saved = [manual,reply,{sessionId:"read",outcome:"complete"}];
  const active = [{...reply,windowId:3},{status:"Approval needed",windowId:4}];
  assert.deepEqual(filterConversationRows(saved,active,"unread"),{rows:[manual,reply],unreadCount:2,next:manual});
  assert.deepEqual(filterConversationRows(saved,active).rows,[...saved,active[1]]);
});

test("Next unread skips the active chat, wraps, and can return to the sole remaining reply",()=>{
  const current = {sessionId:"current",currentWindow:true,unread:true};
  const other = {sessionId:"other",unread:true};
  const next = rows=>filterConversationRows(rows,[],"unread").next;
  assert.equal(next([current,other]),other);
  assert.equal(next([other,current]),other);
  assert.equal(next([current]),current);
  assert.equal(next([{sessionId:"not-reviewed",outcome:"complete"}]),undefined);
});

test("saved filters OR statuses, apply project and title, and return a matching chat just once",()=>{
  const rule={projectId:"quay",title:"WEST",status:"failed",statuses:["cancelled","unread"]};
  const rows=[
    {sessionId:"1",title:"West gate",outcome:"failed",unread:true},
    {sessionId:"2",title:"Stopped at west",outcome:"cancelled"},
    {sessionId:"3",title:"West gate",outcome:"cancelled",reviewed:true},
    {sessionId:"4",title:"East gate",outcome:"failed"}
  ];
  const {rows:all}=filterConversationRows(rows,[rows[0]]);
  assert.deepEqual(all.filter(item=>matchesWorkspaceRule(item,rule,"quay")).map(item=>item.sessionId),["1","2"]);
  assert.ok(!matchesWorkspaceRule(rows[0],rule,"other"));
  assert.ok(matchesWorkspaceRule(rows[2],{...rule,status:""},"quay"));
});

test("filed pending chats belong to the section review count even when pinned",()=>{
  const project={reviewGroup:true,projectId:"harbor"}, section={reviewGroup:true,section:"Handover"};
  const row={title:"West pier",outcome:"complete",section:"Handover",pinned:true};
  assert.ok(matchesWorkspaceRule(row,section,"harbor"));
  assert.ok(!matchesWorkspaceRule(row,project,"harbor"));
  assert.ok(matchesWorkspaceRule({...row,section:""},project,"harbor"));
  assert.ok(!matchesWorkspaceRule({...row,reviewed:true},section,"harbor"));
});

test("Jump indexes empty sections and combines filed section names with chat titles",()=>{
  const saved={title:"West pier",section:"Handover",folder:"/harbor",sessionId:"1"};
  const entries=workspaceJumpEntries({projects:[],unassigned:[saved],archived:[]},["Empty","Handover"]);
  assert.deepEqual(entries.filter(entry=>entry.kind==="section").map(entry=>entry.title),["Empty","Handover"]);
  assert.deepEqual(entries.filter(entry=>["handover","west"].every(word=>entry.search.includes(word))).map(entry=>entry.row),[saved]);
});

test("project review can include filed chats without pulling in unrelated projects or reviewed replies",()=>{
  const rule={projectId:"harbor",reviewGroup:true}, row={outcome:"complete",section:"Reports"};
  assert.equal(matchesWorkspaceRule(row,rule,"harbor"),false);
  rule.includeSections=true;
  assert.equal(matchesWorkspaceRule(row,rule,"harbor"),true);
  assert.equal(matchesWorkspaceRule(row,rule,"warehouse"),false);
  assert.equal(matchesWorkspaceRule({...row,reviewed:true},rule,"harbor"),false);
  assert.equal(matchesWorkspaceRule({...row,status:"Running"},rule,"harbor"),false);
});

test("saved filter equivalence ignores names and status order but retains scope and message criteria",()=>{
  const {savedFilterSignature:signature}=require("../media/workspace-navigation.js");
  const rule={name:"East",status:"failed",statuses:["complete"],projectId:"harbor"};
  assert.equal(signature(rule),signature({...rule,name:"West",status:"complete",statuses:["failed"]}));
  assert.notEqual(signature(rule),signature({...rule,scope:"inclusive"}));
  assert.notEqual(signature(rule),signature({...rule,projectId:"other"}));
  const search={query:"tide",scope:"all",flags:{wholeWord:true}};
  assert.notEqual(signature({search}),signature({search:{...search,match:"user"}}));
  assert.equal(signature({search}),signature({search:{...search,flags:{messageWords:false,wholeWord:true}}}));
});

test("Jump indexes actual review status and disambiguates only colliding names",()=>{
  const {workspaceJumpEntries}=require("../media/workspace-navigation.js");
  const sessions=[
    {sessionId:"aaaa9999",title:"Pier",outcome:"complete",currentWindow:true},
    {sessionId:"bbbb9999",title:"Pier",outcome:"failed",reviewed:true},
    {sessionId:"cccc9999",title:"Sea",outcome:"complete",status:"Running",openTab:{number:3}}
  ];
  const entries=workspaceJumpEntries({projects:[],unassigned:sessions,archived:[]});
  assert.match(entries[0].search,/needs review · ready for review.*current/);
  assert.doesNotMatch(entries[1].search,/ready for review/);
  assert.doesNotMatch(entries[2].search,/ready for review/);
  assert.match(entries[2].search,/open tab 3/);
  assert.notEqual(entries[0].distinction,entries[1].distinction);
  assert.equal(entries[2].distinction,undefined);
  assert.deepEqual([...sidebarCaptions(["Verify pier maintenance records","Investigate the pressure sensor"],true).values()],
    ["Maintenance records","Pressure sensor"]);
});

test("project ID expansion keeps padding, counts duplicates and never expands more than sixteen values",()=>{
  const {projectRecordList:parse}=require("../media/projects.js");
  assert.deepEqual(parse("009-011, 014, 010"),{range:true,ids:["009","010","011","014"],repeated:["010"]});
  assert.equal(parse("004, 007-005").reverse,"004, 005-007");
  const batch=parse("001-10000000000000000000000000000000000000000000000");
  assert.equal(batch.ids.length,16);
  assert.match(batch.rest,/^017-/);
  assert.equal(parse("12-14, report"),undefined);
  assert.equal(parse("23"),undefined);
});

test("Find only offers short shared-prefix numeric ranges",()=>{
  const {conversationAlternatives:options}=require("../media/find-ranges.js");
  assert.deepEqual(options("pier 007–009"),["pier 007","pier 008","pier 009"]);
  assert.equal(options("pier 007-001"),undefined);
  assert.equal(options("pier 01-45"),undefined);
  assert.equal(options('"pier 6-7"'),undefined);
  assert.deepEqual(options("pier 8 or 10"),["pier 8","pier 10"]);
});
