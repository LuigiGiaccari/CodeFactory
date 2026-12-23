const assert = require("node:assert/strict");
const {test} = require("node:test");
const {filterConversationRows} = require("../media/conversation-hierarchy.js");

test("Unread includes manually marked and reviewed chats without double-counting open conversations",()=>{
  const manual = {projectId:"north",sessionId:"same",unread:"manual",pinned:true};
  const reply = {projectId:"south",sessionId:"same",unread:true,reviewed:true,outcome:"complete"};
  const saved = [manual,reply,{sessionId:"read",outcome:"complete"}];
  const active = [{...reply,windowId:3},{status:"Approval needed",windowId:4}];
  assert.deepEqual(filterConversationRows(saved,active,"unread"),{rows:[manual,reply],unreadCount:2,next:manual});
  assert.deepEqual(filterConversationRows(saved,active,"open").rows,active);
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
