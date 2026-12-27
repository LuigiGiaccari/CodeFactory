const assert = require("node:assert/strict");
const {test} = require("node:test");
const {filterConversationRows,conversationSearchTargets,groupActivity} = require("../media/conversation-hierarchy.js");
const {workspaceJumpEntries,workspaceJumpGroups} = require("../media/workspace-navigation.js");

test("jump headings coalesce adjacent chats only when their locations agree",()=>{
  const pier={folder:"/projects/East",title:"Pier"}, other={folder:"/projects/West",title:"Berth"};
  const entries = workspaceJumpEntries({projects:[{name:"Harbor",sessions:[pier,pier,other]}],unassigned:[],archived:[]});
  assert.deepEqual(workspaceJumpGroups(entries.slice(1,3)),[
    {heading:"Harbor / East",caption:""},{heading:"",caption:""}
  ]);
  assert.deepEqual(workspaceJumpGroups(entries).map(entry=>entry.caption),["Project","East","East","West"]);
  assert.deepEqual(workspaceJumpGroups([entries[1],entries[0],entries[2]]).map(entry=>entry.heading),["Harbor","","Harbor"]);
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
