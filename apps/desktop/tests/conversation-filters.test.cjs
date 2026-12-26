const assert = require("node:assert/strict");
const {test} = require("node:test");
const {filterConversationRows,conversationSearchTargets,groupActivity} = require("../media/conversation-hierarchy.js");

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
